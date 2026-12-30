import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  buildExpenseListPdfEntries,
  buildExpenseListPdfRows,
  createExpenseListPdf,
  formatSettlementCalculation,
} from "./expenseListPdf"
import { buildItemNodes } from "./itemHierarchy"
import type { ExpenseItem, GroupMember } from "@/types/group"

const pdf = vi.hoisted(() => ({
  text: vi.fn(),
  addPage: vi.fn(),
  output: vi.fn(() => new Blob(["pdf"], { type: "application/pdf" })),
  setProperties: vi.fn(),
}))

vi.mock("jspdf", () => ({
  jsPDF: class {
    internal = { pageSize: { getWidth: () => 210, getHeight: () => 80 } }
    text = pdf.text
    addPage = pdf.addPage
    output = pdf.output
    setProperties = pdf.setProperties
    setFont() {}
    setFontSize() {}
    setTextColor() {}
    setFillColor() {}
    setDrawColor() {}
    rect() {}
    line() {}
    setPage() {}
    getNumberOfPages() {
      return 1
    }
    getTextWidth(text: string) {
      return text.length
    }
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
})

function member(id: string, displayName: string): GroupMember {
  return {
    id,
    displayName,
    userId: null,
    email: null,
    role: "member",
    membershipStatus: "active",
    canCreateItems: false,
    canEditItems: false,
    canDeleteItems: false,
    canEditSplits: false,
    canCloseLists: false,
  }
}

function item(
  values: Partial<ExpenseItem> &
    Pick<ExpenseItem, "id" | "name" | "amountCents" | "item_date">
): ExpenseItem {
  return {
    listId: "list",
    paidByMemberId: "anna",
    isPayerAllocation: false,
    isReceipt: false,
    processingStatus: "completed",
    parentItemId: null,
    comment: null,
    createdAt: "2026-01-01T12:00:00Z",
    ...values,
  }
}

const members = [member("anna", "Anna"), member("ben", "Ben")]

describe("buildExpenseListPdfEntries", () => {
  it.each(["date", "alphabetical", "category"] as const)(
    "zeigt eine fehlende Kategorie im %s-Bericht als Bindestrich",
    (sort) => {
      const rows = buildExpenseListPdfRows({
        nodes: buildItemNodes([
          item({ id: "expense", name: "Einkauf", amountCents: 100, item_date: "2026-01-01" }),
        ]),
        members,
        rules: {},
        groupDefaultSplitRule: { mode: "equal" },
        sort,
      })
      expect(rows[0].category).toBe("-")
      if (sort === "category") {
        expect(buildExpenseListPdfEntries(rows, sort)).toContainEqual(
          expect.objectContaining({ kind: "subtotal", label: "Zwischensumme -", amountCents: 100 })
        )
      }
    }
  )

  it("gruppiert Bons nach den Kategorien ihrer Unterpositionen ohne die Positionen doppelt zu addieren", () => {
    const rows = buildExpenseListPdfRows({
      nodes: buildItemNodes([
        item({
          id: "receipt",
          name: "Supermarkt",
          amountCents: 1000,
          item_date: "2026-01-03",
          isReceipt: true,
          categoryId: "groceries",
        }),
        item({
          id: "food",
          name: "Brot",
          amountCents: 400,
          item_date: "2026-01-03",
          parentItemId: "receipt",
          categoryId: "food",
        }),
        item({
          id: "household",
          name: "Reiniger",
          amountCents: 350,
          item_date: "2026-01-03",
          parentItemId: "receipt",
          categoryId: "household",
        }),
      ]),
      members,
      rules: {
        food: { mode: "complete", memberId: "anna" },
        household: { mode: "complete", memberId: "ben" },
      },
      groupDefaultSplitRule: { mode: "equal" },
      categoryNamesById: {
        groceries: "Lebensmittel",
        food: "Essen",
        household: "Haushalt",
      },
      sort: "category",
    })

    expect(rows.map((row) => [row.name, row.category, row.amountCents])).toEqual([
      ["Supermarkt: Brot", "Essen", 400],
      ["Supermarkt: Reiniger", "Haushalt", 350],
      ["Supermarkt", "Lebensmittel", 250],
    ])
    const subtotals = buildExpenseListPdfEntries(rows, "category").filter(
      (entry) => entry.kind === "subtotal"
    )
    expect(subtotals.map((entry) => [entry.label, entry.amountCents])).toEqual([
      ["Zwischensumme Essen", 400],
      ["Zwischensumme Haushalt", 350],
      ["Zwischensumme Lebensmittel", 250],
    ])
    expect(rows.reduce((sum, row) => sum + row.amountCents, 0)).toBe(1000)
  })

  it("zeigt mehrere Kategorien kommagetrennt an und summiert jede Position nur einmal", () => {
    const rows = buildExpenseListPdfRows({
      nodes: buildItemNodes([
        item({
          id: "multi",
          name: "Gemischt",
          amountCents: 900,
          item_date: "2026-01-03",
          categoryIds: ["food", "household"],
        }),
      ]),
      members,
      rules: {},
      groupDefaultSplitRule: { mode: "equal" },
      categoryNamesById: { food: "Essen", household: "Haushalt" },
      sort: "category",
    })

    expect(rows).toHaveLength(1)
    expect(rows[0].category).toBe("Essen, Haushalt")
    expect(
      buildExpenseListPdfEntries(rows, "category")
        .filter((entry) => entry.kind === "subtotal")
        .map((entry) => [entry.label, entry.amountCents])
    ).toEqual([["Zwischensumme Essen, Haushalt", 900]])
  })

  it("zeigt Ausgleiche im Kategoriebericht nur als Kategorie ohne Zwischensumme", () => {
    const rows = buildExpenseListPdfRows({
      nodes: buildItemNodes([
        item({
          id: "expense",
          name: "Einkauf",
          amountCents: 600,
          item_date: "2026-01-01",
          categoryId: "food",
        }),
        item({
          id: "settlement",
          name: "Zahlung",
          amountCents: 200,
          item_date: "2026-01-02",
          settlementRecipientId: "ben",
        }),
      ]),
      members,
      rules: {},
      groupDefaultSplitRule: { mode: "equal" },
      categoryNamesById: { food: "Essen" },
      sort: "category",
    })

    expect(rows.find((row) => row.id === "settlement")).toMatchObject({
      category: "Ausgleich",
      includeInTotals: false,
    })
    const entries = buildExpenseListPdfEntries(rows, "category")
    expect(
      entries
        .filter((entry) => entry.kind === "subtotal")
        .map((entry) => [entry.label, entry.amountCents])
    ).toEqual([
      ["Zwischensumme Ausgleich", 0],
      ["Zwischensumme Essen", 600],
    ])
  })

  it("zeigt Ausgleichszahlungen im PDF ohne sie zu Zwischensummen zu addieren", () => {
    const rows = buildExpenseListPdfRows({
      nodes: buildItemNodes([
        item({ id: "expense", name: "Einkauf", amountCents: 60000, item_date: "2026-01-01" }),
        item({ id: "payment", name: "Zahlung", amountCents: 20000, item_date: "2026-01-01", settlementRecipientId: "ben" }),
      ]),
      members, rules: {}, groupDefaultSplitRule: { mode: "equal" }, sort: "date",
    })
    expect(rows.find((row) => row.id === "payment")).toMatchObject({
      includeInTotals: false, name: "Zahlung (Ausgleich an Ben)",
    })
    const subtotals = buildExpenseListPdfEntries(rows, "date").filter((entry) => entry.kind === "subtotal")
    expect(subtotals.map((entry) => entry.amountCents)).toEqual([60000])
  })

  it("zeichnet Zwischensummen auch bei Seitenumbrüchen und behält die Gesamtsumme bei", async () => {
    const blob = await createExpenseListPdf({
      group: {
        id: "group",
        name: "Gruppe",
        sortNr: 0,
        memberCount: 2,
        currentUserIsAdmin: true,
        archivedAt: null,
      },
      list: {
        id: "list",
        groupId: "group",
        name: "Liste",
        status: "open",
        createdAt: "2026-01-01",
        completedAt: null,
        paidAt: null,
      },
      nodes: buildItemNodes(
        Array.from({ length: 10 }, (_, i) =>
          item({
            id: String(i),
            name: `Position ${i}`,
            amountCents: 100,
            item_date: "2026-01-01",
          })
        )
      ),
      members,
      rules: null,
      groupDefaultSplitRule: { mode: "equal" },
      sort: "alphabetical",
    })
    const texts = pdf.text.mock.calls.map(([text]) =>
      Array.isArray(text) ? text.join(" ") : text
    )
    expect(texts).toContain("Zwischensumme übrige Positionen (10)")
    expect(texts).toContain("Summe")
    expect(texts.filter((text) => text === "10,00 €")).toHaveLength(3)
    expect(pdf.addPage).toHaveBeenCalled()
    expect(pdf.setProperties).toHaveBeenCalledWith({ title: "Liste-alphabetisch" })
    expect(pdf.output).toHaveBeenCalledWith("blob")
    expect(blob.type).toBe("application/pdf")
  })

  it("bildet ISO-Wochensummen über den Jahreswechsel ohne Unterpositionen doppelt zu zählen", () => {
    const nodes = buildItemNodes([
      item({
        id: "a",
        name: "Bon",
        amountCents: 1000,
        item_date: "2020-12-31",
        isReceipt: true,
      }),
      item({
        id: "child",
        name: "Kaffee",
        amountCents: 400,
        item_date: "2021-01-02",
        parentItemId: "a",
      }),
      item({
        id: "b",
        name: "Brot",
        amountCents: 200,
        item_date: "2021-01-03",
      }),
      item({
        id: "c",
        name: "Milch",
        amountCents: 300,
        item_date: "2021-01-04",
      }),
    ])
    const rows = buildExpenseListPdfRows({
      nodes,
      members,
      rules: { child: { mode: "complete", memberId: "anna" } },
      groupDefaultSplitRule: { mode: "equal" },
      sort: "date",
    })
    const entries = buildExpenseListPdfEntries(rows, "date")
    expect(
      entries.map((entry) =>
        entry.kind === "item" ? entry.row.id : entry.label
      )
    ).toEqual([
      "a",
      "child",
      "b",
      "Zwischensumme KW 53/2020",
      "c",
      "Zwischensumme KW 01/2021",
    ])
    const subtotals = entries.filter((entry) => entry.kind === "subtotal")
    expect(subtotals.map((entry) => entry.amountCents)).toEqual([1200, 300])
    expect(subtotals[0].sharesByMemberId.get("anna")).toBe(800)
    expect(subtotals[0].sharesByMemberId.get("ben")).toBe(400)
  })

  it("summiert Namen ab fünf Positionen unabhängig von Großschreibung und übrige in Zehnerblöcken", () => {
    const items = [
      ...Array.from({ length: 5 }, (_, i) =>
        item({
          id: `lidl${i}`,
          name: i % 2 ? "LIDL" : "Lidl",
          amountCents: 100,
          item_date: "2026-01-01",
        })
      ),
      ...Array.from({ length: 4 }, (_, i) =>
        item({
          id: `aldi${i}`,
          name: "Aldi",
          amountCents: 200,
          item_date: "2026-01-01",
        })
      ),
      ...Array.from({ length: 7 }, (_, i) =>
        item({
          id: `z${i}`,
          name: `Z${i}`,
          amountCents: 300,
          item_date: "2026-01-01",
        })
      ),
    ]
    const rows = buildExpenseListPdfRows({
      nodes: buildItemNodes(items),
      members,
      rules: null,
      groupDefaultSplitRule: { mode: "equal" },
      sort: "alphabetical",
    })
    const entries = buildExpenseListPdfEntries(rows, "alphabetical")
    const subtotals = entries.filter((entry) => entry.kind === "subtotal")
    expect(
      subtotals.map(({ label, amountCents }) => [label, amountCents])
    ).toEqual([
      ["Zwischensumme Lidl", 500],
      ["Zwischensumme übrige Positionen (10)", 2600],
      ["Zwischensumme übrige Positionen (1)", 300],
    ])
    expect(subtotals[1].sharesByMemberId.get("anna")).toBe(1300)
    expect(subtotals[1].sharesByMemberId.get("ben")).toBe(1300)
    expect(entries.filter((entry) => entry.kind === "item")).toHaveLength(16)
    expect(buildExpenseListPdfEntries([], "alphabetical")).toEqual([])
  })

  it("meldet ungültige Datumsangaben statt eine falsche Kalenderwoche auszugeben", () => {
    const rows = buildExpenseListPdfRows({
      nodes: buildItemNodes([
        item({ id: "a", name: "A", amountCents: 100, item_date: "2026-02-30" }),
      ]),
      members,
      rules: null,
      groupDefaultSplitRule: { mode: "equal" },
      sort: "date",
    })
    expect(() => buildExpenseListPdfEntries(rows, "date")).toThrow(
      "Ungültiges Positionsdatum"
    )
  })
})

describe("buildExpenseListPdfRows", () => {
  it("zeigt die Saldo-Berechnung mit eindeutigen Vorzeichen", () => {
    expect(formatSettlementCalculation(1200, 850)).toBe(
      "12,00 € - 8,50 € = +3,50 €"
    )
    expect(formatSettlementCalculation(200, 700)).toBe(
      "2,00 € - 7,00 € = -5,00 €"
    )
    expect(formatSettlementCalculation(500, 500)).toBe(
      "5,00 € - 5,00 € = 0,00 €"
    )
  })

  it("bildet Hauptpositionen ab und sortiert das älteste Datum zuerst", () => {
    const nodes = buildItemNodes([
      item({
        id: "older",
        name: "Zelt",
        amountCents: 1000,
        item_date: "2026-01-01",
      }),
      item({
        id: "newer",
        name: "Brot",
        amountCents: 500,
        item_date: "2026-01-03",
      }),
    ])

    const rows = buildExpenseListPdfRows({
      nodes,
      members,
      rules: null,
      groupDefaultSplitRule: { mode: "equal" },
      sort: "date",
    })

    expect(rows.map((row) => row.id)).toEqual(["older", "newer"])
  })

  it("sortiert Hauptpositionen alphabetisch", () => {
    const nodes = buildItemNodes([
      item({
        id: "zelt",
        name: "Zelt",
        amountCents: 1000,
        item_date: "2026-01-01",
      }),
      item({
        id: "apfel",
        name: "apfel",
        amountCents: 500,
        item_date: "2026-01-03",
      }),
    ])

    const rows = buildExpenseListPdfRows({
      nodes,
      members,
      rules: null,
      groupDefaultSplitRule: { mode: "equal" },
      sort: "alphabetical",
    })

    expect(rows.map((row) => row.name)).toEqual(["apfel", "Zelt"])
  })

  it("aggregiert Bon-Rest und Unterpositionen nach Mitgliederanteil", () => {
    const nodes = buildItemNodes([
      item({
        id: "receipt",
        name: "Supermarkt",
        amountCents: 1000,
        item_date: "2026-01-03",
        isReceipt: true,
      }),
      item({
        id: "child",
        name: "Kaffee",
        amountCents: 400,
        item_date: "2026-01-03",
        parentItemId: "receipt",
      }),
    ])

    const [row] = buildExpenseListPdfRows({
      nodes,
      members,
      rules: {
        child: { mode: "complete", memberId: "anna" },
      },
      groupDefaultSplitRule: { mode: "equal" },
      sort: "date",
    })

    expect(row.id).toBe("receipt")
    expect(row.sharesByMemberId.get("anna")).toBe(700)
    expect(row.sharesByMemberId.get("ben")).toBe(300)
    expect(
      [...row.sharesByMemberId.values()].reduce((sum, value) => sum + value, 0)
    ).toBe(1000)
  })

  it("weist Zahler-Ausgleichspositionen im PDF als Details aus", () => {
    const nodes = buildItemNodes([
      item({
        id: "receipt",
        name: "Supermarkt",
        amountCents: 1000,
        item_date: "2026-01-03",
        isReceipt: true,
      }),
      item({
        id: "child",
        name: "Kaffee",
        amountCents: 1000,
        item_date: "2026-01-03",
        parentItemId: "receipt",
      }),
      item({
        id: "allocation",
        name: "Ausgleich",
        amountCents: -200,
        item_date: "2026-01-03",
        parentItemId: "receipt",
        isPayerAllocation: true,
      }),
    ])

    const [row, detailRow] = buildExpenseListPdfRows({
      nodes,
      members,
      rules: null,
      groupDefaultSplitRule: { mode: "equal" },
      sort: "date",
    })

    expect(row.amountCents).toBe(1000)
    expect(detailRow).toMatchObject({
      id: "allocation",
      parentId: "receipt",
      amountCents: -200,
      includeInTotals: false,
    })
    expect(row.sharesByMemberId).toEqual(
      new Map([
        ["anna", 500],
        ["ben", 500],
      ])
    )
  })

  it("listet abweichend aufgeteilte Unterpositionen unter der Hauptposition auf", () => {
    const nodes = buildItemNodes([
      item({
        id: "receipt",
        name: "Supermarkt",
        amountCents: 1000,
        item_date: "2026-01-03",
        isReceipt: true,
      }),
      item({
        id: "child",
        name: "Kaffee Anna",
        amountCents: 400,
        item_date: "2026-01-03",
        parentItemId: "receipt",
      }),
    ])

    const rows = buildExpenseListPdfRows({
      nodes,
      members,
      rules: {
        child: { mode: "complete", memberId: "anna" },
      },
      groupDefaultSplitRule: { mode: "equal" },
      sort: "date",
    })

    expect(rows.map((row) => row.id)).toEqual(["receipt", "child"])
    expect(rows[1]).toMatchObject({
      parentId: "receipt",
      includeInTotals: false,
    })
    expect(rows[1].sharesByMemberId.get("anna")).toBe(400)
    expect(rows[1].sharesByMemberId.get("ben")).toBe(0)
  })

  it("listet einen abweichenden Zahler bei gleicher Aufteilung auf", () => {
    const nodes = buildItemNodes([
      item({
        id: "receipt",
        name: "Supermarkt",
        amountCents: 1000,
        item_date: "2026-01-03",
        isReceipt: true,
      }),
      item({
        id: "child",
        name: "Brot",
        amountCents: 400,
        item_date: "2026-01-03",
        parentItemId: "receipt",
        paidByMemberId: "ben",
      }),
    ])

    const rows = buildExpenseListPdfRows({
      nodes,
      members,
      rules: null,
      groupDefaultSplitRule: { mode: "equal" },
      sort: "date",
    })

    expect(rows.map((row) => row.id)).toEqual(["receipt", "child"])
    expect(rows[1].payerId).toBe("ben")
  })

  it("blendet Unterpositionen mit gleichem Zahler und gleicher Aufteilung aus", () => {
    const nodes = buildItemNodes([
      item({
        id: "receipt",
        name: "Supermarkt",
        amountCents: 1000,
        item_date: "2026-01-03",
        isReceipt: true,
      }),
      item({
        id: "child",
        name: "Brot",
        amountCents: 400,
        item_date: "2026-01-03",
        parentItemId: "receipt",
      }),
    ])

    const rows = buildExpenseListPdfRows({
      nodes,
      members,
      rules: null,
      groupDefaultSplitRule: { mode: "equal" },
      sort: "date",
    })

    expect(rows.map((row) => row.id)).toEqual(["receipt"])
  })
})
