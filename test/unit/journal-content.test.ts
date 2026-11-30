/**
 * Journal-Inhalt: kanonische Form und SHA-256 (Kopf ohne id, mit Erfassungszeit, Zeilen nach lineNo ohne id). Testjahr 2423.
 */
import { describe, expect, it } from "vitest";
import { berlinMidnight } from "@/lib/berlin-time";
import { journalContent, journalContentSha256, type JournalContentHead, type JournalContentLine } from "@/domain/accounting/journal/content";

const DAY = berlinMidnight(2423, 2, 1);

const head: JournalContentHead = {
  orgId: "org-1",
  fiscalYear: 2423,
  seq: 7,
  documentDate: DAY,
  bookingDate: DAY,
  text: "Rechnung RE-7",
  origin: "INVOICE",
  originId: "inv-7",
  originKey: "INVOICE:inv-7#0",
  reversesEntryId: null,
  reason: null,
  actor: "tester",
  createdAt: new Date("2423-02-01T09:15:30.123Z"),
};

function lineOf(lineNo: number, over: Partial<JournalContentLine> = {}): JournalContentLine {
  return {
    lineNo,
    ledgerAccountId: `acc-${lineNo}`,
    accountNumber: 1000 + lineNo,
    side: lineNo === 1 ? "D" : "C",
    amountCents: lineNo === 1 ? 200 : 100,
    taxCode: null,
    vatKz: null,
    vatBaseCents: null,
    categoryKey: null,
    euerKey: null,
    deductibleBasisPoints: 10000,
    settlesEntryId: null,
    customerId: null,
    text: null,
    ...over,
  };
}

const lines = [lineOf(1), lineOf(2), lineOf(3)];

describe("journalContent", () => {
  it("SHA-256 als 64 Hex-Zeichen, deterministisch", () => {
    const a = journalContentSha256(head, lines);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(journalContentSha256(head, lines)).toBe(a);
  });

  it("unabhaengig von Schluesselreihenfolge und Zeilenreihenfolge im Array", () => {
    const reorderedHead = Object.fromEntries(Object.entries(head).reverse()) as unknown as JournalContentHead;
    const reorderedLines = [lines[2], lines[0], lines[1]].map((l) => Object.fromEntries(Object.entries(l).reverse()) as unknown as JournalContentLine);
    expect(journalContentSha256(reorderedHead, reorderedLines)).toBe(journalContentSha256(head, lines));
  });

  it("id, entryId und contentSha256 der Datenbankzeilen fliessen nicht ein", () => {
    const dbHead = { ...head, id: "e-1", updatedAt: new Date(), contentSha256: "x".repeat(64) };
    const dbLines = lines.map((l) => ({ ...l, id: `l-${l.lineNo}`, entryId: "e-1", orgId: "org-1" }));
    expect(journalContentSha256(dbHead, dbLines)).toBe(journalContentSha256(head, lines));
    expect(journalContent(dbHead, dbLines)).not.toContain("e-1");
  });

  it("undefined und null sind gleichwertig", () => {
    const withUndefined = lines.map((l) => ({ ...l, taxCode: undefined }));
    expect(journalContentSha256(head, withUndefined)).toBe(journalContentSha256(head, lines));
  });

  it("jede fachliche Aenderung aendert den Wert", () => {
    const base = journalContentSha256(head, lines);
    expect(journalContentSha256({ ...head, seq: 8 }, lines)).not.toBe(base);
    expect(journalContentSha256({ ...head, bookingDate: berlinMidnight(2423, 2, 2) }, lines)).not.toBe(base);
    expect(journalContentSha256({ ...head, actor: "andere" }, lines)).not.toBe(base);
    // Zurückdatierte Erfassungszeit ändert den Hash (Zeitgerechtheit prüfbar).
    expect(journalContentSha256({ ...head, createdAt: new Date("2423-01-31T09:15:30.123Z") }, lines)).not.toBe(base);
    expect(journalContentSha256(head, [lineOf(1, { amountCents: 201 }), lines[1], lines[2]])).not.toBe(base);
    expect(journalContentSha256(head, [lineOf(1, { side: "C" }), lines[1], lines[2]])).not.toBe(base);
    expect(journalContentSha256(head, [lineOf(1, { euerKey: "BE_UMSATZ_STPFL" }), lines[1], lines[2]])).not.toBe(base);
    expect(journalContentSha256(head, lines.slice(0, 2))).not.toBe(base);
  });
});
