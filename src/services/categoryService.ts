import { getSupabaseClient } from "@/lib/supabase"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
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
  if (
    !Array.isArray(data) ||
    !data.every(
      (row) =>
        isRecord(row) &&
        typeof row.id === "string" &&
        typeof row.name === "string"
    )
  ) {
    throw new Error(
      "Supabase hat Kategorien in einem unerwarteten Format geliefert."
    )
  }

  return Object.fromEntries(
    data.map((row) => [row.id as string, (row.name as string).trim()])
  )
}
