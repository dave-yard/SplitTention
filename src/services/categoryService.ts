import { getSupabaseClient } from "@/lib/supabase"

export interface ExpenseCategory {
  id: string
  name: string
}

export interface ExpenseCategoryAssignmentTerm {
  id: string
  groupId: string
  categoryId: string
  term: string
}

export interface GroupCategorySettings {
  categories: ExpenseCategory[]
  availableCategoryIds: string[]
  hasExplicitAvailability: boolean
  terms: ExpenseCategoryAssignmentTerm[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function readCategory(value: unknown): ExpenseCategory {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.name !== "string"
  ) {
    throw new Error(
      "Supabase hat Kategorien in einem unerwarteten Format geliefert."
    )
  }
  return { id: value.id, name: value.name.trim() }
}

export async function getExpenseCategories(): Promise<ExpenseCategory[]> {
  const { data, error } = await getSupabaseClient()
    .from("expense_categories")
    .select("id, name")
    .order("name")

  if (error) throw error
  if (!Array.isArray(data)) {
    throw new Error(
      "Supabase hat Kategorien in einem unerwarteten Format geliefert."
    )
  }
  return data.map(readCategory)
}

export async function getExpenseCategoryNames(
  categoryIds: Iterable<string | null | undefined>
): Promise<Record<string, string>> {
  const ids = [...new Set([...categoryIds].filter((id): id is string => !!id))]
  if (ids.length === 0) return {}

  const { data, error } = await getSupabaseClient()
    .from("expense_categories")
    .select("id, name")
    .in("id", ids)

  if (error) throw error
  if (!Array.isArray(data)) {
    throw new Error(
      "Supabase hat Kategorien in einem unerwarteten Format geliefert."
    )
  }
  return Object.fromEntries(data.map(readCategory).map(({ id, name }) => [id, name]))
}

export async function getExpenseItemCategoryIds(
  itemIds: string[]
): Promise<Record<string, string[]>> {
  const ids = [...new Set(itemIds)]
  if (ids.length === 0) return {}

  const { data, error } = await getSupabaseClient()
    .from("expense_item_categories")
    .select("item_id, category_id")
    .in("item_id", ids)

  if (error) throw error
  if (
    !Array.isArray(data) ||
    !data.every(
      (row) =>
        isRecord(row) &&
        typeof row.item_id === "string" &&
        typeof row.category_id === "string"
    )
  ) {
    throw new Error(
      "Supabase hat Positionskategorien in einem unerwarteten Format geliefert."
    )
  }

  const result: Record<string, Set<string>> = Object.fromEntries(
    ids.map((id) => [id, new Set<string>()])
  )
  for (const row of data) {
    result[row.item_id as string]?.add(row.category_id as string)
  }
  return Object.fromEntries(
    Object.entries(result).map(([id, values]) => [id, [...values]])
  )
}

export async function setExpenseItemCategoryIds(
  itemId: string,
  categoryIds: string[]
): Promise<void> {
  const { error } = await getSupabaseClient().rpc(
    "set_expense_item_categories",
    { p_item_id: itemId, p_category_ids: categoryIds }
  )
  if (error) throw error
}

export async function getGroupCategorySettings(
  groupId: string
): Promise<GroupCategorySettings> {
  const client = getSupabaseClient()
  const [categoriesResult, availabilityResult, termsResult] = await Promise.all([
    client.from("expense_categories").select("id, name").order("name"),
    client
      .from("group_expense_categories")
      .select("category_id")
      .eq("group_id", groupId),
    client
      .from("expense_category_assignment_terms")
      .select("id, group_id, category_id, term")
      .eq("group_id", groupId)
      .order("term"),
  ])

  if (categoriesResult.error) throw categoriesResult.error
  if (availabilityResult.error) throw availabilityResult.error
  if (termsResult.error) throw termsResult.error
  if (
    !Array.isArray(categoriesResult.data) ||
    !Array.isArray(availabilityResult.data) ||
    !Array.isArray(termsResult.data)
  ) {
    throw new Error("Die Kategorien der Gruppe konnten nicht geladen werden.")
  }

  const categories = categoriesResult.data.map(readCategory)
  const configuredIds = availabilityResult.data.map((row) => {
    if (!isRecord(row) || typeof row.category_id !== "string") {
      throw new Error("Die Kategorien der Gruppe sind ungültig.")
    }
    return row.category_id
  })
  const terms = termsResult.data.map((row) => {
    if (
      !isRecord(row) ||
      typeof row.id !== "string" ||
      typeof row.group_id !== "string" ||
      typeof row.category_id !== "string" ||
      typeof row.term !== "string"
    ) {
      throw new Error("Die automatischen Kategorien sind ungültig.")
    }
    return {
      id: row.id,
      groupId: row.group_id,
      categoryId: row.category_id,
      term: row.term,
    }
  })

  return {
    categories,
    availableCategoryIds:
      configuredIds.length > 0 ? configuredIds : categories.map(({ id }) => id),
    hasExplicitAvailability: configuredIds.length > 0,
    terms,
  }
}

export async function setGroupCategoryIds(
  groupId: string,
  categoryIds: string[]
): Promise<void> {
  const { error } = await getSupabaseClient().rpc(
    "set_group_expense_categories",
    { p_group_id: groupId, p_category_ids: categoryIds }
  )
  if (error) throw error
}

export async function addGroupCategoryAssignmentTerm(
  groupId: string,
  categoryId: string,
  term: string
): Promise<void> {
  const { error } = await getSupabaseClient().rpc(
    "add_expense_category_assignment_term",
    { p_group_id: groupId, p_category_id: categoryId, p_term: term }
  )
  if (error) throw error
}

export async function deleteGroupCategoryAssignmentTerm(
  termId: string
): Promise<void> {
  const { error } = await getSupabaseClient().rpc(
    "delete_expense_category_assignment_term",
    { p_id: termId }
  )
  if (error) throw error
}
