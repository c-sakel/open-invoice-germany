import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { maskIban } from "@/lib/iban";
import { formatCents } from "@/lib/money";
import { NAV_GROUPS } from "@/lib/nav";
import type { BankMatchRow, BankTransactionRow } from "@/domain/bank/list";
import type { BankProposal } from "@/domain/accounting/bank/proposal";
import type { Suggestion } from "@/domain/bank/match";
import type { ReturnSuggestion } from "@/domain/bank/return";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/bankabgleich/accounting-actions", () => ({
  loadAssignContextAction: async () => ({ ok: false, error: "x" }),
  assignAction: async () => ({ ok: false, error: "x" }),
  undoAssignmentAction: async () => ({ ok: false, error: "x" }),
  acceptProposalsAction: async () => ({ ok: false, error: "x" }),
  undoAcceptedAction: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/app/bankabgleich/actions", () => ({
  confirmMatchAction: async () => ({ ok: true, data: { payments: 1 } }),
  ignoreAction: async () => ({ ok: true, data: { status: "IGNORED" } }),
  reopenAction: async () => ({ ok: true, data: { status: "OPEN" } }),
  returnAction: async () => ({ ok: true, data: { feeCents: 0, partial: false } }),
  undoAction: async () => ({ ok: true, data: { status: "OPEN" } }),
  searchInvoicesAction: async () => ({ ok: true, data: [] }),
}));

const { BankImportResult } = await import("@/components/bank/BankImportResult");
const { BankTransactionTable, BankBulkResult } = await import("@/components/bank/BankTransactionTable");
const { BankMatchDialog } = await import("@/components/bank/BankMatchDialog");
const { selectable, preselected, exceedsRest, describeReturnResult, toBankRowView } = await import("@/components/bank/bank-view");

const RAW_IBAN = "DE89370400440532013000";

function txRow(over: Partial<BankTransactionRow> = {}): BankTransactionRow {
  return {
    id: "ckbank000000000000000001",
    importId: "ckimport00000000000000001",
    accountIban: "DE02120300000000202051",
    bookingDate: new Date("2026-11-10T00:00:00.000Z"),
    valueDate: null,
    amountCents: 123456,
    currency: "EUR",
    direction: "CRDT",
    counterpartyName: "Beispiel GmbH",
    counterpartyIban: RAW_IBAN,
    remittance: "RE-50001",
    endToEndId: null,
    bankTxCode: null,
    returnReason: null,
    status: "OPEN",
    allocatedCents: 0,
    ignoredReason: null,
    ignoredAt: null,
    createdAt: new Date("2026-11-11T00:00:00.000Z"),
    ...over,
  };
}

function suggestion(over: Partial<Suggestion> = {}): Suggestion {
  return {
    allocations: [{ invoiceId: "ckinv0000000000000000001", number: "RE-50001", amountCents: 123456, applySkonto: false }],
    score: 130,
    confidence: "SICHER",
    reasons: ["NUMBER", "AMOUNT"],
    restCents: 0,
    ...over,
  };
}

function view(over: Partial<BankTransactionRow> = {}, s: Suggestion[] = [], matches: BankMatchRow[] = [], ret: ReturnSuggestion[] = []) {
  return toBankRowView(txRow(over), matches, s, ret);
}

const counts = { REVIEW: 2, OPEN: 3, DONE: 2, ALL: 5 };

/** Kundenrechnung als Vorschlag, wie ihn der Server ohne Buchhaltung liefert. */
const proposal = (over: Partial<Extract<BankProposal, { kind: "INVOICE" }>> = {}): BankProposal => ({
  kind: "INVOICE", level: "SURE", acceptable: true, fingerprint: "f".repeat(64), notes: [], invoices: [{ number: "RE-50001", amountCents: 123456, applySkonto: false, customerName: "Beispiel GmbH" }], reasons: ["NUMBER", "AMOUNT"], ...over,
});

function table(rows: ReturnType<typeof view>[], tab: "OPEN" | "DONE" = "OPEN") {
  return renderToStaticMarkup(<BankTransactionTable rows={rows} tab={tab} counts={counts} page={1} pageCount={1} />);
}

describe("Importergebnis", () => {
  const base = {
    status: "preview" as const,
    importId: null,
    format: "CAMT053",
    schemaVersion: "camt.053.001.08",
    accountIban: "DE02 **** 2051",
    entryCount: 9,
    importedCount: 5,
    duplicateCount: 2,
    doubtfulCount: 0,
    doubtful: [],
    skippedCount: 2,
    skippedReasons: { OUTGOING: 1, NOT_BOOKED: 1 },
    returnCount: 1,
    warnings: ["UNKNOWN_ACCOUNT", "NON_EUR", "RETURNS"],
    duplicateOf: null,
    supplement: null,
  };

  it("zeigt neu, Duplikate, verworfen, Warnungen und Verwerfungsgruende", () => {
    const html = renderToStaticMarkup(<BankImportResult result={base} />);
    expect(html).toContain("Vorschau");
    expect(html).toMatch(/>5<\/span> neu/);
    expect(html).toMatch(/>2<\/span> Duplikate/);
    expect(html).toMatch(/>2<\/span> verworfen/);
    expect(html).toContain("nicht bekannt");
    expect(html).toContain("Fremdwährung");
    expect(html).toContain("Rückbuchung prüfen");
    expect(html).toContain("1 × Belastungen");
    expect(html).toContain("1 × nicht gebuchte Umsätze");
  });

  it("nennt zweifelhafte Umsätze mit Tag, Betrag, Empfänger und was damit geschah", () => {
    const row = { bookingDate: "2457-03-02", amountCents: 2000, currency: "EUR", direction: "DBIT" as const, counterpartyName: "Müller", knownCounterpartyName: "Mueller", imported: false };
    const html = renderToStaticMarkup(<BankImportResult result={{ ...base, doubtfulCount: 3, doubtful: [row, { ...row, counterpartyName: null, imported: true }] }} />);
    expect(html).toContain("02.03.2457");
    expect(html).toContain(formatCents(-2000, "EUR"));
    expect(html).toContain("Müller (vorhanden: Mueller): übersprungen, gilt als bereits bekannt");
    expect(html).toContain("ohne Gegenpartei (vorhanden: Mueller): übernommen, mögliche Dublette");
    expect(html).toContain("und 1 weitere");
  });

  it("CSV: nennt die Bank und zeigt die ersten gelesenen Umsätze", () => {
    const sample = [{ bookingDate: "2031-05-04", amountCents: 1234, currency: "EUR", direction: "DBIT" as const, counterpartyName: "Beispiel AG", remittance: "Miete" }];
    const html = renderToStaticMarkup(<BankImportResult result={{ ...base, format: "CSV", schemaVersion: "volksbank", warnings: ["ACCOUNT_WITHOUT_IBAN"], sample }} />);
    expect(html).toContain("CSV (Volksbank)");
    expect(html).toContain("04.05.2031");
    expect(html).toMatch(/−12,34/);
    expect(html).toContain("XP40PAYPALEUR0000001");
  });

  it("weist auf eine bereits importierte Datei hin", () => {
    const html = renderToStaticMarkup(<BankImportResult result={{ ...base, warnings: [], duplicateOf: { importId: "x", importedAt: "2026-11-01T10:00:00.000Z", supplementPossible: false } }} />);
    expect(html).toContain("bereits importiert");
  });
});

describe("Umsatzliste", () => {
  it("zeigt Reiter, deutschen Betrag, maskierte IBAN und Vorschlag mit Begruendung", () => {
    const html = table([{ ...view({}, [suggestion()]), proposal: proposal() }]);
    for (const label of ["Vorschlag prüfen (2)", "Offen (3)", "Erledigt (2)", "Alle (5)"]) expect(html).toContain(label);
    expect(html).toContain(formatCents(123456, "EUR"));
    expect(html).toContain("1.234,56");
    expect(html).not.toContain(RAW_IBAN);
    expect(html).toContain(maskIban(RAW_IBAN));
    expect(html).toContain("Rechnung RE-50001 von Beispiel GmbH");
    expect(html).toContain("Rechnungsnummer im Verwendungszweck");
    expect(html).toContain("Betrag passt");
    expect(html).toContain(">Annehmen<");
    // Betraege lassen sich verbergen.
    expect(html).toMatch(/class="tabular[^"]*"[^>]*>\+1\.234,56/);
  });

  it("zeigt Skonto im Vorschlag und in der Begruendung", () => {
    const html = table([{ ...view(), proposal: proposal({ level: "CHECK", reasons: ["SKONTO"], invoices: [{ number: "RE-50001", amountCents: 100, applySkonto: true, customerName: null }] }) }]);
    expect(html).toContain("RE-50001 mit Skonto-Abzug");
    expect(html).toContain("Bitte prüfen");
  });

  it("Sammeluebernahme nur bei sicheren Vorschlaegen", () => {
    expect(table([{ ...view(), proposal: proposal() }])).toContain("1 sichere Zahlung annehmen");
    expect(table([1, 2].map((n) => ({ ...view({ id: `ck${n}` }), proposal: proposal({ fingerprint: String(n).repeat(64) }) })))).toContain("Alle 2 sicheren annehmen");
    expect(table([view({}, [])])).not.toContain("sicheren annehmen");
    expect(table([{ ...view(), proposal: proposal({ level: "CHECK" }) }])).not.toContain("sicheren annehmen");
  });

  it("Unsicheres und Rueckbuchungen sind nie waehlbar, Vorschlaege ohne Beleg nie vorausgewaehlt", () => {
    const sure = { ...view(), proposal: proposal() };
    expect([selectable(sure), preselected(sure)]).toEqual([true, true]);
    expect(selectable({ ...view(), proposal: proposal({ level: "CHECK" }) })).toBe(false);
    expect(selectable({ ...view(), proposal: proposal({ acceptable: false }) })).toBe(false);
    const noReceipt = { ...view(), proposal: proposal({ notes: ["RECEIPT_MISSING"] }) };
    expect([selectable(noReceipt), preselected(noReceipt)]).toEqual([true, false]);
    const ret = { ...view({ status: "RETURN", direction: "DBIT" }), proposal: proposal() };
    expect(selectable(ret)).toBe(false);
    expect(table([ret])).not.toMatch(/annehmen/i);
  });

  it("Rueckbuchung: Hinweis, Gegenbuchen nur bei Belastung, Erledigen mit Grund", () => {
    const rs: ReturnSuggestion = { paymentId: "ckpay0000000000000000001", invoiceId: "ckinv0000000000000000001", number: "RE-50001", amountCents: 5000, reason: "NUMBER" };
    const dbit = table([view({ status: "RETURN", direction: "DBIT", returnReason: "MS03" }, [], [], [rs])]);
    expect(dbit).toContain("Rückbuchung prüfen");
    expect(dbit).toContain("Gegenbuchen");
    expect(dbit).toContain("Erledigen mit Grund");
    expect(dbit).toContain("MS03");
    expect(dbit).toContain("RE-50001");
    const crdt = table([view({ status: "RETURN", direction: "CRDT" })]);
    expect(crdt).toContain("Rückbuchung prüfen");
    expect(crdt).toContain("Erledigen mit Grund");
    expect(crdt).not.toContain(">Gegenbuchen<");
  });

  it("RETURN_DONE zeigt Grund bzw. gegengebucht", () => {
    expect(table([view({ status: "RETURN_DONE", ignoredReason: "Bank informiert" })])).toContain("Rückbuchung erledigt: Bank informiert");
    expect(table([view({ status: "RETURN_DONE", direction: "DBIT" })])).toContain("Rückbuchung gegengebucht");
  });

  it("zugeordneter Umsatz bietet Zuruecknehmen je Zahlung, zurueckgenommene nicht", () => {
    const m = (id: string, kind: string, refMatchId: string | null): BankMatchRow => ({
      id,
      invoiceId: "ckinv0000000000000000001",
      paymentId: "ckpay0000000000000000001",
      amountCents: 5000,
      kind,
      refMatchId,
      reason: null,
      confirmedBy: "u",
      confirmedAt: new Date("2026-11-11T00:00:00.000Z"),
      invoice: { number: "RE-50001" },
    });
    const active = table([view({ status: "MATCHED", allocatedCents: 5000 }, [], [m("ckm1", "PAYMENT", null)])]);
    expect(active).toContain("Zurücknehmen RE-50001");
    const undone = table([view({ status: "OPEN" }, [], [m("ckm1", "PAYMENT", null), m("ckm2", "UNDO", "ckm1")])]);
    expect(undone).not.toContain("Zurücknehmen");
    const reversedByReturn = table([view({ status: "MATCHED" }, [], [m("ckm1", "PAYMENT", null), m("ckm3", "REVERSAL", "ckm1")])]);
    expect(reversedByReturn).not.toContain("Zurücknehmen");
    const partial = table([view({ status: "PARTIAL" }, [], [m("ckm1", "PAYMENT", null), { ...m("ckm4", "UNDO", "ckm1"), amountCents: 2000 }])]);
    expect(partial).toContain("Zurücknehmen RE-50001");
  });
});

describe("Sammeluebernahme Ergebnis", () => {
  it("nennt Anzahl und je Zeile den Ausgang, Gescheitertes zuerst", () => {
    const html = renderToStaticMarkup(
      <BankBulkResult results={[{ id: "a", label: "Beispiel GmbH, 10,00 €", error: null }, { id: "b", label: "Muster AG, 20,00 €", error: "Der Monat ist geschlossen." }]} />,
    ).replace(/<\/?span[^>]*>/g, "");
    expect(html).toContain("1 von 2 Zahlungen gebucht. 1 nicht gebucht:");
    expect(html).toContain("Muster AG, 20,00 €: Der Monat ist geschlossen.");
    expect(html.indexOf("Muster AG, 20,00 €: Der Monat ist geschlossen.")).toBeLessThan(html.indexOf("Beispiel GmbH, 10,00 €: gebucht"));
    expect(html).toContain("Muster AG");
  });
});

describe("Gegenbuchung Ergebnis", () => {
  it("meldet Rueckgabegebuehr und Teil-Gegenbuchung", () => {
    const lines = describeReturnResult({ feeCents: 350, partial: true }, "EUR", formatCents);
    expect(lines.join(" ")).toContain("Rückgabegebühr der Bank: 3,50");
    expect(lines.join(" ")).toContain("(wird nicht gebucht)");
    expect(lines.join(" ")).toContain("Nur ein Teil der Zahlung");
    expect(describeReturnResult({ feeCents: 0, partial: false }, "EUR", formatCents)).toEqual(["Gegenbuchung gebucht."]);
  });
});

describe("Zuordnungsdialog", () => {
  it("zeigt den freien Rest und warnt bei Summe ueber dem Rest", () => {
    const row = view({ amountCents: 10000, allocatedCents: 2500, status: "PARTIAL" });
    const ok = renderToStaticMarkup(<BankMatchDialog row={row} onConfirm={async () => null} initialLines={[{ invoiceId: "ckinv0000000000000000001", number: "RE-50001", amountInput: "75,00", applySkonto: false }]} />);
    expect(ok).toContain("Frei: 75,00");
    expect(ok).not.toContain("übersteigt den freien Betrag");
    const over = renderToStaticMarkup(<BankMatchDialog row={row} onConfirm={async () => null} initialLines={[{ invoiceId: "ckinv0000000000000000001", number: "RE-50001", amountInput: "75,01", applySkonto: false }]} />);
    expect(over).toContain("übersteigt den freien Betrag");
    expect(over).toMatch(/disabled=""[^>]*>Zuordnung bestätigen/);
    expect(exceedsRest([5000, 2501], 7500)).toBe(true);
    expect(exceedsRest([5000, 2500], 7500)).toBe(false);
  });
});

describe("Navigation und Rechnungsansicht", () => {
  it("Der Bankabgleich ist die Hauptseite des Bereichs „Bank“", () => {
    const bank = NAV_GROUPS.find((g) => g.key === "bank")!;
    expect([bank.href, bank.label, bank.items[0]?.href]).toEqual(["/bankabgleich", "Bank", "/bankabgleich"]);
  });

  it("Zahlungen mit provider BANK zeigen Bankabgleich", () => {
    const card = readFileSync(path.resolve(__dirname, "../../src/app/rechnungen/[id]/_parts/InvoiceStatusCard.tsx"), "utf8");
    expect(card).toMatch(/p\.provider === "BANK"[\s\S]{0,200}Bankabgleich/);
  });
});

describe("Nachlese und Saldenwarnung", () => {
  const base = {
    status: "preview" as const,
    importId: null,
    format: "CAMT053",
    schemaVersion: "08",
    accountIban: "DE89 **** 3000",
    importedCount: 1,
    duplicateCount: 0,
    doubtfulCount: 0,
    doubtful: [],
    skippedCount: 0,
    skippedReasons: {},
    returnCount: 0,
    warnings: ["BALANCE_OUT_OF_RANGE"],
    duplicateOf: null,
    supplement: { debits: 3, credits: 0, ownReturns: 1 },
  };

  it("Vorschau der Nachlese je Richtung und Warnung zu verworfenen Salden", () => {
    const html = renderToStaticMarkup(<BankImportResult result={base as never} />);
    expect(html).toContain("Nachlese:");
    expect(html).toContain("Belastungen (Ausgänge)");
    expect(html).toContain("Gutschriften (Eingänge)");
    expect(html).toContain("Rückgaben eigener Zahlungen");
    expect(html).toContain("außerhalb des zulässigen Bereichs");
  });

  it("ohne Nachlese keine Nachlese-Zeile; Duplikat mit Hinweis auf die Nachlese", () => {
    const plain = renderToStaticMarkup(<BankImportResult result={{ ...base, supplement: null, warnings: [] } as never} />);
    expect(plain).not.toContain("Nachlese:");
    const dup = renderToStaticMarkup(<BankImportResult result={{ ...base, supplement: null, warnings: [], duplicateOf: { importId: "i", importedAt: null, supplementPossible: true } } as never} />);
    expect(dup).toContain("trägt sie nach");
  });
});
