BEGIN;

CREATE OR REPLACE FUNCTION public.update_expense_item_with_split(
  p_item_id uuid, p_name text, p_amount_cents integer, p_paid_by_member_id uuid,
  p_split_rule jsonb DEFAULT NULL, p_item_date timestamptz DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  target_group_id uuid;
BEGIN
  SELECT el.group_id INTO target_group_id
  FROM public.expense_items ei
  JOIN public.expense_lists el ON el.id = ei.list_id
  WHERE ei.id = p_item_id;

  IF target_group_id IS NULL THEN
    RAISE EXCEPTION 'The item does not exist.';
  END IF;

  IF p_split_rule IS NOT NULL THEN
    PERFORM public.validate_split_rule(target_group_id, p_split_rule, p_amount_cents);
  END IF;

  PERFORM public.update_expense_item(
    p_item_id, p_name, p_amount_cents, p_paid_by_member_id, p_item_date
  );
  IF p_split_rule IS NOT NULL THEN
    PERFORM public.save_item_split_rule(p_item_id, p_split_rule);
  END IF;
END;
$$;

CREATE FUNCTION public.create_expense_item_dialog(
  p_list_id uuid, p_name text, p_amount_cents bigint, p_paid_by_member_id uuid,
  p_split_rule jsonb, p_is_receipt boolean, p_recipient_id uuid,
  p_item_date timestamptz, p_comment text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_item_id uuid;
BEGIN
  IF char_length(coalesce(p_comment, '')) > 2000 THEN
    RAISE EXCEPTION 'The item comment must not exceed 2000 characters.';
  END IF;
  IF p_paid_by_member_id IS NULL THEN
    RAISE EXCEPTION 'Choose a payer for the new item.';
  END IF;
  IF p_recipient_id IS NOT NULL THEN
    IF p_is_receipt OR p_split_rule IS NOT NULL THEN
      RAISE EXCEPTION 'A settlement payment cannot be a receipt or have a split.';
    END IF;
    v_item_id := public.create_settlement_item(
      p_list_id, p_name, p_amount_cents, p_paid_by_member_id, p_recipient_id, p_item_date
    );
  ELSE
    v_item_id := public.create_expense_item_hierarchical(
      p_list_id, p_name, p_amount_cents, p_paid_by_member_id, p_split_rule,
      p_is_receipt, NULL, p_item_date
    );
  END IF;
  UPDATE public.expense_items
  SET comment = nullif(btrim(coalesce(p_comment, '')), '')
  WHERE id = v_item_id;
  RETURN v_item_id;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
