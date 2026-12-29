CREATE POLICY expense_categories_read
  ON public.expense_categories
  FOR SELECT
  TO authenticated
  USING (true);
