CREATE TABLE public.expense_item_categories (
  item_id uuid NOT NULL REFERENCES public.expense_items(id) ON DELETE CASCADE,
  category_id uuid NOT NULL REFERENCES public.expense_categories(id) ON DELETE CASCADE,
  assignment_origin text NOT NULL DEFAULT 'manual'
    CHECK (assignment_origin IN ('manual', 'automatic')),
  PRIMARY KEY (item_id, category_id)
);

CREATE TABLE public.group_expense_categories (
  group_id uuid NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  category_id uuid NOT NULL REFERENCES public.expense_categories(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, category_id)
);

CREATE TABLE public.expense_category_assignment_terms (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  category_id uuid NOT NULL REFERENCES public.expense_categories(id) ON DELETE CASCADE,
  term text NOT NULL CHECK (
    char_length(btrim(term)) BETWEEN 1 AND 120
    AND position(',' IN term) = 0
    AND term = btrim(term)
  ),
  UNIQUE (group_id, category_id, term)
);

CREATE UNIQUE INDEX expense_category_assignment_terms_normalized_unique
  ON public.expense_category_assignment_terms (
    group_id,
    category_id,
    pg_catalog.lower(term)
  );

INSERT INTO public.expense_item_categories (item_id, category_id, assignment_origin)
SELECT id, category_id, 'manual'
FROM public.expense_items
WHERE category_id IS NOT NULL
ON CONFLICT DO NOTHING;

ALTER TABLE public.expense_item_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_expense_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expense_category_assignment_terms ENABLE ROW LEVEL SECURITY;

CREATE POLICY expense_item_categories_read
  ON public.expense_item_categories
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.expense_items ei
      JOIN public.expense_lists el ON el.id = ei.list_id
      WHERE ei.id = expense_item_categories.item_id
        AND public.is_group_member(el.group_id)
    )
  );

CREATE POLICY group_expense_categories_read
  ON public.group_expense_categories
  FOR SELECT TO authenticated
  USING (public.is_group_member(group_expense_categories.group_id));

CREATE POLICY expense_category_assignment_terms_read
  ON public.expense_category_assignment_terms
  FOR SELECT TO authenticated
  USING (public.is_group_member(expense_category_assignment_terms.group_id));

CREATE FUNCTION public.recategorize_expense_item_tree(p_root_item_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NULL;
END;
$$;

CREATE FUNCTION public.set_expense_item_categories(
  p_item_id uuid,
  p_category_ids uuid[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_group_id uuid;
  v_status text;
  v_category_ids uuid[];
BEGIN
  SELECT el.group_id, el.status
    INTO v_group_id, v_status
  FROM public.expense_items ei
  JOIN public.expense_lists el ON el.id = ei.list_id
  WHERE ei.id = p_item_id;

  IF NOT FOUND
     OR v_status <> 'open'
     OR NOT EXISTS (
       SELECT 1
       FROM public.group_members gm
       JOIN public.groups g ON g.id = gm.group_id
       WHERE gm.group_id = v_group_id
         AND gm.user_id = auth.uid()
         AND gm.membership_status <> 'removed'
         AND g.archived_at IS NULL
         AND (gm.role = 'admin' OR gm.can_create_items OR gm.can_edit_items)
     ) THEN
    RAISE EXCEPTION 'You are not allowed to edit item categories.';
  END IF;

  SELECT pg_catalog.array_agg(DISTINCT ids.category_id)
    INTO v_category_ids
  FROM pg_catalog.unnest(coalesce(p_category_ids, ARRAY[]::uuid[])) ids(category_id);

  IF coalesce(pg_catalog.cardinality(v_category_ids), 0) > (
    SELECT count(*) FROM public.expense_categories WHERE id = ANY(v_category_ids)
  ) THEN
    RAISE EXCEPTION 'An item category does not exist.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.group_expense_categories
    WHERE group_id = v_group_id
  ) AND EXISTS (
    SELECT 1 FROM pg_catalog.unnest(coalesce(v_category_ids, ARRAY[]::uuid[])) ids(category_id)
    WHERE NOT EXISTS (
      SELECT 1 FROM public.group_expense_categories gec
      WHERE gec.group_id = v_group_id AND gec.category_id = ids.category_id
    )
  ) THEN
    RAISE EXCEPTION 'An item category is not enabled for this group.';
  END IF;

  DELETE FROM public.expense_item_categories WHERE item_id = p_item_id;
  INSERT INTO public.expense_item_categories (item_id, category_id, assignment_origin)
  SELECT p_item_id, ids.category_id, 'manual'
  FROM pg_catalog.unnest(coalesce(v_category_ids, ARRAY[]::uuid[])) ids(category_id);

  PERFORM public.recategorize_expense_item_tree(p_item_id);
END;
$$;

CREATE FUNCTION public.set_group_expense_categories(
  p_group_id uuid,
  p_category_ids uuid[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_category_ids uuid[];
BEGIN
  IF NOT public.is_group_admin(p_group_id) THEN
    RAISE EXCEPTION 'You are not allowed to edit group categories.';
  END IF;

  SELECT pg_catalog.array_agg(DISTINCT ids.category_id)
    INTO v_category_ids
  FROM pg_catalog.unnest(coalesce(p_category_ids, ARRAY[]::uuid[])) ids(category_id);

  IF coalesce(pg_catalog.cardinality(v_category_ids), 0) > (
    SELECT count(*) FROM public.expense_categories WHERE id = ANY(v_category_ids)
  ) THEN
    RAISE EXCEPTION 'A group category does not exist.';
  END IF;

  DELETE FROM public.group_expense_categories WHERE group_id = p_group_id;
  INSERT INTO public.group_expense_categories (group_id, category_id)
  SELECT p_group_id, ids.category_id
  FROM pg_catalog.unnest(coalesce(v_category_ids, ARRAY[]::uuid[])) ids(category_id);

  PERFORM public.recategorize_expense_item_tree(ei.id)
  FROM public.expense_items ei
  JOIN public.expense_lists el ON el.id = ei.list_id
  WHERE el.group_id = p_group_id AND ei.parent_item_id IS NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.recategorize_expense_item_tree(p_root_item_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  WITH RECURSIVE descendants AS (
    SELECT id FROM public.expense_items WHERE id = p_root_item_id
    UNION ALL
    SELECT child.id
    FROM public.expense_items child
    JOIN descendants parent ON child.parent_item_id = parent.id
  )
  DELETE FROM public.expense_item_categories eic
  USING descendants
  WHERE eic.item_id = descendants.id
    AND eic.assignment_origin = 'automatic';

  WITH RECURSIVE
    descendants AS (
      SELECT id, list_id, parent_item_id, name
      FROM public.expense_items
      WHERE id = p_root_item_id
      UNION ALL
      SELECT child.id, child.list_id, child.parent_item_id, child.name
      FROM public.expense_items child
      JOIN descendants parent ON child.parent_item_id = parent.id
    ),
    matching_categories AS (
      SELECT descendants.id AS item_id, terms.category_id
      FROM descendants
      JOIN public.expense_lists item_list ON item_list.id = descendants.list_id
      JOIN public.expense_category_assignment_terms terms
        ON terms.group_id = item_list.group_id
      JOIN (
        WITH RECURSIVE ancestors AS (
          SELECT id, parent_item_id, id AS source_item_id, name
          FROM public.expense_items
          UNION ALL
          SELECT ancestors.id, parent.parent_item_id, parent.id, parent.name
          FROM ancestors
          JOIN public.expense_items parent ON parent.id = ancestors.parent_item_id
        )
        SELECT id AS item_id, name
        FROM ancestors
      ) ancestor ON ancestor.item_id = descendants.id
      WHERE pg_catalog.strpos(
        pg_catalog.lower(ancestor.name),
        pg_catalog.lower(terms.term)
      ) > 0
        AND (
          NOT EXISTS (
            SELECT 1 FROM public.group_expense_categories gec
            WHERE gec.group_id = item_list.group_id
          )
          OR EXISTS (
            SELECT 1 FROM public.group_expense_categories gec
            WHERE gec.group_id = item_list.group_id
              AND gec.category_id = terms.category_id
          )
        )
    ),
    inherited_categories AS (
      SELECT descendants.id AS item_id, parent_categories.category_id
      FROM descendants
      JOIN (
        WITH RECURSIVE ancestors AS (
          SELECT id, parent_item_id, id AS source_item_id
          FROM public.expense_items
          UNION ALL
          SELECT ancestors.id, parent.parent_item_id, parent.id
          FROM ancestors
          JOIN public.expense_items parent ON parent.id = ancestors.parent_item_id
        )
        SELECT ancestors.id AS item_id, eic.category_id
        FROM ancestors
        JOIN public.expense_item_categories eic
          ON eic.item_id = ancestors.source_item_id
         AND eic.assignment_origin = 'manual'
      ) parent_categories ON parent_categories.item_id = descendants.id
    )
  INSERT INTO public.expense_item_categories (
    item_id, category_id, assignment_origin
  )
  SELECT item_id, category_id, 'automatic'
  FROM (
    SELECT * FROM matching_categories
    UNION
    SELECT * FROM inherited_categories
  ) assignments
  ON CONFLICT (item_id, category_id) DO NOTHING;
END;
$$;

CREATE FUNCTION public.refresh_expense_item_categories()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.recategorize_expense_item_tree(NEW.id);
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.refresh_expense_item_categories_from_assignment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_item_id uuid;
BEGIN
  v_item_id := coalesce(NEW.item_id, OLD.item_id);
  IF (TG_OP = 'INSERT' AND NEW.assignment_origin = 'manual')
     OR (TG_OP = 'DELETE' AND OLD.assignment_origin = 'manual') THEN
    PERFORM public.recategorize_expense_item_tree(v_item_id);
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER refresh_expense_item_categories
AFTER INSERT OR UPDATE OF name, parent_item_id, list_id ON public.expense_items
FOR EACH ROW EXECUTE FUNCTION public.refresh_expense_item_categories();

CREATE TRIGGER refresh_categories_after_manual_assignment
AFTER INSERT OR DELETE ON public.expense_item_categories
FOR EACH ROW EXECUTE FUNCTION public.refresh_expense_item_categories_from_assignment();

CREATE FUNCTION public.add_expense_category_assignment_term(
  p_group_id uuid,
  p_category_id uuid,
  p_term text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_term text := pg_catalog.btrim(coalesce(p_term, ''));
  v_id uuid;
BEGIN
  IF NOT public.is_group_admin(p_group_id) THEN
    RAISE EXCEPTION 'You are not allowed to edit category assignment terms.';
  END IF;
  IF char_length(v_term) NOT BETWEEN 1 AND 120 OR position(',' IN v_term) > 0 THEN
    RAISE EXCEPTION 'A category assignment term must be one non-empty word or phrase without commas.';
  END IF;

  INSERT INTO public.expense_category_assignment_terms (group_id, category_id, term)
  VALUES (p_group_id, p_category_id, v_term)
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT id INTO v_id
    FROM public.expense_category_assignment_terms
    WHERE group_id = p_group_id
      AND category_id = p_category_id
      AND lower(term) = lower(v_term);
  END IF;

  PERFORM public.recategorize_expense_item_tree(ei.id)
  FROM public.expense_items ei
  JOIN public.expense_lists el ON el.id = ei.list_id
  WHERE el.group_id = p_group_id AND ei.parent_item_id IS NULL;

  RETURN v_id;
END;
$$;

CREATE FUNCTION public.delete_expense_category_assignment_term(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_group_id uuid;
BEGIN
  SELECT group_id INTO v_group_id
  FROM public.expense_category_assignment_terms
  WHERE id = p_id;

  IF v_group_id IS NULL OR NOT public.is_group_admin(v_group_id) THEN
    RAISE EXCEPTION 'You are not allowed to edit category assignment terms.';
  END IF;

  DELETE FROM public.expense_category_assignment_terms WHERE id = p_id;
  PERFORM public.recategorize_expense_item_tree(ei.id)
  FROM public.expense_items ei
  JOIN public.expense_lists el ON el.id = ei.list_id
  WHERE el.group_id = v_group_id AND ei.parent_item_id IS NULL;
END;
$$;

ALTER TABLE public.expense_items DROP COLUMN category_id;

SELECT public.recategorize_expense_item_tree(ei.id)
FROM public.expense_items ei
WHERE ei.parent_item_id IS NULL;

NOTIFY pgrst, 'reload schema';
