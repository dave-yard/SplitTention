CREATE OR REPLACE FUNCTION public.save_item_split_rule(p_item_id uuid, p_split_rule jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  target_group_id uuid;
  target_amount_cents bigint;
BEGIN
  SELECT el.group_id, ei.amount_cents
  INTO target_group_id, target_amount_cents
  FROM public.expense_items ei
  JOIN public.expense_lists el ON el.id = ei.list_id
  WHERE ei.id = p_item_id
  FOR UPDATE OF ei;

  IF target_group_id IS NULL THEN
    RAISE EXCEPTION 'The item does not exist.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.group_members gm
    WHERE gm.group_id = target_group_id
      AND gm.user_id = auth.uid()
      AND (gm.role = 'admin' OR gm.can_edit_splits)
  ) THEN
    RAISE EXCEPTION 'You are not allowed to edit item splits.';
  END IF;

  PERFORM public.validate_split_rule(target_group_id, p_split_rule, target_amount_cents);

  INSERT INTO public.item_split (item_id, split_rule, updated_at)
  VALUES (p_item_id, p_split_rule, pg_catalog.now())
  ON CONFLICT (item_id) DO UPDATE
  SET split_rule = excluded.split_rule, updated_at = excluded.updated_at;

  IF p_split_rule ->> 'mode' = 'complete' THEN
    INSERT INTO public.item_split (item_id, split_rule, updated_at)
    SELECT child.id, p_split_rule, pg_catalog.now()
    FROM public.expense_items parent
    JOIN public.expense_items child ON child.parent_item_id = parent.id
    WHERE parent.id = p_item_id
      AND parent.parent_item_id IS NULL
      AND parent.is_receipt
      AND NOT child.is_payer_allocation
    ON CONFLICT (item_id) DO UPDATE
    SET split_rule = excluded.split_rule, updated_at = excluded.updated_at;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_expense_item_hierarchical(
  p_list_id uuid, p_name text, p_amount_cents bigint, p_paid_by_member_id uuid,
  p_split_rule jsonb DEFAULT NULL::jsonb, p_is_receipt boolean DEFAULT false,
  p_parent_item_id uuid DEFAULT NULL::uuid,
  p_item_date timestamp with time zone DEFAULT NULL::timestamp with time zone
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  new_item_id uuid;
  target_group_id uuid;
  effective_payer_id uuid;
  parent_split_rule jsonb;
BEGIN
  IF p_paid_by_member_id IS NULL
     AND (NOT coalesce(p_is_receipt, false) OR p_parent_item_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Only a top-level receipt may omit the payer.';
  END IF;

  effective_payer_id := p_paid_by_member_id;
  IF effective_payer_id IS NULL THEN
    SELECT l.group_id INTO target_group_id
    FROM public.expense_lists AS l
    WHERE l.id = p_list_id;

    IF target_group_id IS NULL THEN
      RAISE EXCEPTION 'The expense list does not exist.';
    END IF;

    SELECT gm.id INTO effective_payer_id
    FROM public.group_members AS gm
    WHERE gm.group_id = target_group_id
      AND gm.user_id = auth.uid()
      AND gm.membership_status <> 'removed'
    ORDER BY (gm.membership_status = 'active') DESC, gm.sort_nr, gm.id::text
    LIMIT 1;

    IF effective_payer_id IS NULL THEN
      RAISE EXCEPTION 'The current user must be a group member to be set as payer.';
    END IF;
  END IF;

  IF p_parent_item_id IS NOT NULL THEN
    PERFORM 1 FROM public.expense_items
    WHERE id = p_parent_item_id AND list_id = p_list_id
    FOR UPDATE;
  END IF;

  new_item_id := public.create_expense_item_with_split(
    p_list_id, p_name, p_amount_cents, effective_payer_id, p_split_rule, p_item_date
  );

  PERFORM public.apply_item_hierarchy(
    new_item_id, p_list_id, p_is_receipt, p_parent_item_id
  );

  IF p_parent_item_id IS NOT NULL AND p_split_rule IS NULL THEN
    SELECT split_rule INTO parent_split_rule
    FROM public.item_split
    WHERE item_id = p_parent_item_id AND split_rule ->> 'mode' = 'complete';

    IF parent_split_rule IS NOT NULL THEN
      SELECT group_id INTO target_group_id
      FROM public.expense_lists WHERE id = p_list_id;
      PERFORM public.validate_split_rule(target_group_id, parent_split_rule, p_amount_cents);
      UPDATE public.item_split
      SET split_rule = parent_split_rule, updated_at = pg_catalog.now()
      WHERE item_id = new_item_id;
    END IF;
  END IF;

  PERFORM public.reconcile_receipt_payer_allocations(
    coalesce(p_parent_item_id, new_item_id)
  );

  RETURN new_item_id;
END;
$function$;

NOTIFY pgrst, 'reload schema';
