CREATE TABLE public.expense_categories (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  name text NOT NULL CHECK (char_length(btrim(name)) > 0)
);

ALTER TABLE public.expense_categories ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.expense_items
  ADD COLUMN category_id uuid REFERENCES public.expense_categories(id),
  ADD COLUMN settlement_recipient_id uuid REFERENCES public.group_members(id),
  ADD CONSTRAINT expense_items_settlement_shape CHECK (
    settlement_recipient_id IS NULL OR (
      parent_item_id IS NULL AND NOT is_receipt AND NOT is_payer_allocation
      AND paid_by_member_id IS NOT NULL
      AND paid_by_member_id <> settlement_recipient_id
      AND amount_cents > 0
    )
  );

CREATE FUNCTION public.validate_settlement_item()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF NEW.settlement_recipient_id IS NOT NULL AND (
    NEW.is_receipt OR NEW.parent_item_id IS NOT NULL OR NEW.is_payer_allocation OR
    NEW.paid_by_member_id IS NULL
  ) THEN
    RAISE EXCEPTION 'A settlement payment cannot be converted into a receipt or split.';
  END IF;
  IF NEW.settlement_recipient_id IS NOT NULL AND (
    NOT EXISTS (
      SELECT 1 FROM public.expense_lists l
      JOIN public.group_members gm ON gm.group_id = l.group_id
      WHERE l.id = NEW.list_id AND gm.id = NEW.settlement_recipient_id
        AND gm.membership_status <> 'removed'
    ) OR EXISTS (
      SELECT 1 FROM public.expense_items child WHERE child.parent_item_id = NEW.id
    )
  ) THEN
    RAISE EXCEPTION 'The settlement recipient must be an available group member and the item cannot have children.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER validate_settlement_item
BEFORE INSERT OR UPDATE ON public.expense_items
FOR EACH ROW EXECUTE FUNCTION public.validate_settlement_item();

CREATE FUNCTION public.prevent_removing_settlement_member()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF NEW.membership_status = 'removed' AND OLD.membership_status <> 'removed'
     AND EXISTS (
       SELECT 1 FROM public.expense_items e
       JOIN public.expense_lists l ON l.id = e.list_id
       WHERE l.status = 'open' AND e.settlement_recipient_id IS NOT NULL
         AND (e.paid_by_member_id = OLD.id OR e.settlement_recipient_id = OLD.id)
     ) THEN
    RAISE EXCEPTION 'A member involved in an open settlement payment cannot be removed.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER prevent_removing_settlement_member
BEFORE UPDATE OF membership_status ON public.group_members
FOR EACH ROW EXECUTE FUNCTION public.prevent_removing_settlement_member();

CREATE FUNCTION public.prevent_settlement_transfer()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.expense_items
    WHERE id = NEW.source_item_id AND settlement_recipient_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Settlement payments cannot be transferred between lists.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER prevent_settlement_transfer
BEFORE INSERT ON public.expense_item_transfer_pairs
FOR EACH ROW EXECUTE FUNCTION public.prevent_settlement_transfer();

CREATE FUNCTION public.create_settlement_item(
  p_list_id uuid, p_name text, p_amount_cents bigint, p_paid_by_member_id uuid,
  p_recipient_id uuid, p_item_date timestamptz DEFAULT NULL
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_item_id uuid;
BEGIN
  IF p_paid_by_member_id IS NULL OR p_recipient_id IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'A settlement requires a payer, recipient and positive amount.';
  END IF;
  v_item_id := public.create_expense_item(
    p_list_id, p_name, p_amount_cents, p_paid_by_member_id, p_item_date
  );
  UPDATE public.expense_items SET settlement_recipient_id = p_recipient_id WHERE id = v_item_id;
  INSERT INTO public.item_split (item_id, split_rule, updated_at)
  VALUES (v_item_id, '{"mode":"equal"}'::jsonb, pg_catalog.now());
  RETURN v_item_id;
END;
$$;

CREATE FUNCTION public.update_settlement_item(
  p_item_id uuid, p_name text, p_amount_cents integer, p_paid_by_member_id uuid,
  p_recipient_id uuid, p_is_receipt boolean, p_split_rule jsonb,
  p_item_date timestamptz, p_comment text
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_item public.expense_items%ROWTYPE;
  v_group_id uuid;
  v_status text;
BEGIN
  SELECT * INTO v_item FROM public.expense_items WHERE id = p_item_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Item not found.'; END IF;
  SELECT group_id, status INTO v_group_id, v_status
  FROM public.expense_lists WHERE id = v_item.list_id;
  PERFORM public.assert_expense_item_write(
    v_group_id, v_status, 'edit', p_name, p_amount_cents, coalesce(p_paid_by_member_id, v_item.paid_by_member_id)
  );
  IF v_item.parent_item_id IS NOT NULL OR v_item.is_payer_allocation THEN
    RAISE EXCEPTION 'A sub-item cannot be a settlement payment.';
  END IF;
  IF p_recipient_id IS NOT NULL AND (
    p_is_receipt OR p_amount_cents <= 0 OR p_paid_by_member_id IS NULL OR
    EXISTS (SELECT 1 FROM public.expense_items WHERE parent_item_id = p_item_id)
  ) THEN
    RAISE EXCEPTION 'A settlement requires a payer, recipient and positive amount, without sub-items.';
  END IF;

  UPDATE public.expense_items SET settlement_recipient_id = NULL WHERE id = p_item_id;
  PERFORM public.update_expense_item_hierarchical(
    p_item_id, p_name, p_amount_cents, p_paid_by_member_id,
    CASE WHEN p_recipient_id IS NULL THEN p_split_rule ELSE NULL END,
    p_is_receipt, p_item_date, false, coalesce(p_comment, '')
  );
  UPDATE public.expense_items SET settlement_recipient_id = p_recipient_id WHERE id = p_item_id;
END;
$$;

NOTIFY pgrst, 'reload schema';
