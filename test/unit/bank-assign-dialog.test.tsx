/**
 * Zuordnungsdialog, Zuordnungsliste, Saldo-Abgleich, Eigenbeleg-Formular und Liste fehlender Belege (reine Darstellung und
 * Eingabemodell; Server-Actions sind gemockt). Keine Datenbank.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/bankabgleich/accounting-actions", () => ({
  loadAssignContextAction: async () => ({ ok: true, data: { restCents: 0, allocatedCents: 0, moneyAccountMissing: false, categories: [], counterparts: [] } }),
  assignAction: async () => ({ ok: true, data: { assignments: 1, restCents: 0, status: "MATCHED", replayed: false } }),
  undoAssignmentAction: async () => ({ ok: true, data: { status: "OPEN", shifted: false, replayed: false } }),
  linkReceiptAction: async () => ({ ok: true, data: { mode: "BANK", replayed: false } }),
  createRuleFromLearnedAction: async () => ({ ok: true, data: { ruleId: "r9" } }),
  ownReceiptAction: async () => ({ ok: true, data: { incomingInvoiceId: "x", reference: "EB-1", replayed: false, linked: true, linkProblem: null } }),
}));
vi.mock("@/app/bankabgleich/actions", () => ({
  confirmMatchAction: async () => ({ ok: true, data: { payments: 1 } }),
  confirmUnambiguousAction: async () => ({ ok: true, data: { confirmed: 0, skipped: [], truncated: false, remaining: 0 } }),
  ignoreAction: async () => ({ ok: true, data: { status: "IGNORED" } }),
  reopenAction: async () => ({ ok: true, data: { status: "OPEN" } }),
  returnAction: async () => ({ ok: true, data: { feeCents: 0, partial: false } }),
  undoAction: async () => ({ ok: true, data: { status: "OPEN" } }),
  searchInvoicesAction: async () => ({ ok: true, data: [] }),
}));

const { BankAssignDialog } = await import("@/components/bank/BankAssignDialog");
const { BankAssignmentList } = await import("@/components/bank/BankAssignmentList");
const { BalanceCheckCard } = await import("@/components/bank/BalanceCheckCard");
const { OwnReceiptForm } = await import("@/components/bank/OwnReceiptForm");
const { MissingReceiptsList } = await import("@/components/bank/MissingReceiptsList");
const { BankTransactionTable } = await import("@/components/bank/BankTransactionTable");
const view = await import("@/components/bank/bank-view");

type Row = import("@/components/bank/bank-view").BankRowView;
type Catalog = import("@/components/bank/bank-accounting-core").BankCatalogDto;

const catalog: Catalog = {
  enabled: true,
  cashBooks: [{ id: "cb1", name: "Ladenkasse" }],
  taxCodes: [
    { code: "VST19", side: "IN", rateBasisPoints: 1900 },
    { code: "UST19", side: "OUT", rateBasisPoints: 1900 },
  ],
};

function row(over: Partial<Row> = {}): Row {
  return {
    id: "tx1",
    bookingDate: "2472-05-10T00:00:00.000Z",
    amountCents: 12000,
    currency: "EUR",
    direction: "DBIT",
    counterpartyName: "Lieferant Muster",
    counterpartyIban: "DE89 **** 3000",
    remittance: "RE-2001",
    endToEndId: null,
    returnReason: null,
    status: "OPEN",
    allocatedCents: 2000,
    ignoredReason: null,
    matches: [],
    suggestions: [],
    returnSuggestions: [],
    payoutHint: null,
    kind: "REGULAR",
    debitSuggestions: [],
    ruleSuggestion: null,
    assignments: [],
    ...over,
  };
}

const dialog = (r: Row, extra: Partial<Parameters<typeof BankAssignDialog>[0]> = {}) =>
  renderToStaticMarkup(<BankAssignDialog row={r} catalog={catalog} onDone={() => {}} {...extra} />);

describe("Eingabemodell", () => {
  it("draftToLine: Beträge nur über parseDecimalInput, Fehler mit festem Text", () => {
    expect(view.draftToLine({ key: "a", kind: "CATEGORY", amountInput: "12,50", categoryKey: "BANKGEBUEHREN" })).toEqual({
      ok: true,
      cents: 1250,
      line: { target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 1250 },
    });
    expect(view.draftToLine({ key: "a", kind: "CATEGORY", amountInput: "abc", categoryKey: "X" })).toEqual({ ok: false, error: "Bitte einen Betrag größer 0 eingeben." });
    expect(view.draftToLine({ key: "a", kind: "CATEGORY", amountInput: "0", categoryKey: "X" }).ok).toBe(false);
    expect(view.draftToLine({ key: "a", kind: "CATEGORY", amountInput: "5", categoryKey: "" })).toEqual({ ok: false, error: "Bitte eine Kategorie wählen." });
    expect(view.draftToLine({ key: "a", kind: "CASH", amountInput: "5" })).toEqual({ ok: false, error: "Bitte ein Kassenbuch wählen." });
    expect(view.draftToLine({ key: "a", kind: "RECEIPT", amountInput: "5" })).toEqual({ ok: false, error: "Bitte einen Beleg wählen." });
    expect(view.draftToLine({ key: "a", kind: "CASH", amountInput: "5", cashBookId: "cb1" })).toMatchObject({ ok: true, line: { target: "CASH", cashBookId: "cb1", amountCents: 500 } });
  });

  it("Beleg: Zahlung mit Skonto, bezahlt gebucht ohne Skonto; Umbuchung mit Gegenumsatz; Steuerschlüssel nur bei Kategorie", () => {
    expect(view.draftToLine({ key: "a", kind: "RECEIPT", amountInput: "98,00", incomingInvoiceId: "i1", receiptTarget: "INCOMING_PAYMENT", skontoInput: "2,00" })).toMatchObject({
      ok: true,
      line: { target: "INCOMING_PAYMENT", incomingInvoiceId: "i1", amountCents: 9800, skontoCents: 200 },
    });
    expect(view.draftToLine({ key: "a", kind: "RECEIPT", amountInput: "98,00", incomingInvoiceId: "i1", receiptTarget: "INCOMING_PAYMENT", skontoInput: "x" }).ok).toBe(false);
    expect(view.draftToLine({ key: "a", kind: "RECEIPT", amountInput: "98,00", incomingInvoiceId: "i1", receiptTarget: "INCOMING_PAID" })).toMatchObject({ line: { target: "INCOMING_PAID", amountCents: 9800 } });
    expect(view.draftToLine({ key: "a", kind: "TRANSFER", amountInput: "5", categoryKey: "UMBUCHUNG", counterpartTransactionId: "t2" })).toMatchObject({
      line: { target: "CATEGORY", categoryKey: "UMBUCHUNG", counterpartTransactionId: "t2" },
    });
    expect(view.draftToLine({ key: "a", kind: "CATEGORY", amountInput: "5", categoryKey: "BUEROBEDARF", taxCode: "VST7" })).toMatchObject({ line: { taxCode: "VST7" } });
  });

  it("Rest nach den Zeilen und Kategorie-Richtungen je Art", () => {
    expect(view.restAfter(10000, [{ key: "a", kind: "CATEGORY", amountInput: "40,00" }, { key: "b", kind: "CASH", amountInput: "60,00" }])).toBe(0);
    expect(view.restAfter(10000, [{ key: "a", kind: "CATEGORY", amountInput: "100,01" }])).toBe(-1);
    expect(view.restAfter(10000, [{ key: "a", kind: "CATEGORY", amountInput: "kaputt" }])).toBe(10000);
    expect(view.categoryDirectionsFor("CATEGORY")).toEqual(["INCOME", "EXPENSE", "ASSET"]);
    expect(view.categoryDirectionsFor("PRIVATE")).toEqual(["PRIVATE"]);
    expect(view.categoryDirectionsFor("TAX")).toEqual(["TAX"]);
    expect(view.categoryDirectionsFor("TRANSFER")).toEqual(["TRANSFER"]);
    expect(view.assignKindsFor({ kind: "OWN_RETURN" })).toEqual(["TRANSFER"]);
    expect(view.assignKindsFor({ kind: "REGULAR" })).toHaveLength(6);
  });

  it("Texte: Saldenwarnung, fehlendes Geldkonto, fester Hinweis", () => {
    expect(view.IMPORT_WARNING_LABELS.BALANCE_OUT_OF_RANGE).toContain("außerhalb des zulässigen Bereichs");
    expect(view.MISSING_BANK_LINK_TEXT).toContain("kein Geldkonto");
    expect(view.BANK_DISCLAIMER).toBe("Vorerfassung, verbindlich ist die Buchführung der Kanzlei.");
  });
});

describe("Zuordnungsdialog", () => {
  it("zeigt Rest, Idempotenz-Feld, alle Zeilenarten und die Beleg-Auswahl", () => {
    const html = dialog(
      row({
        debitSuggestions: [{ incomingInvoiceId: "i1", target: "INCOMING_PAYMENT", number: "ER-77", supplierName: "Lieferant Muster", paymentCents: 9800, skontoCents: 200, openCents: 10000, reasons: ["NUMBER", "SKONTO"] }],
      }),
    );
    expect(html).toContain("Frei: ");
    expect(html).toContain("100,00");
    expect(html).toMatch(/<input type="hidden"[^>]*name="idempotencyKey"/);
    for (const label of ["Beleg (Eingangsrechnung)", "Kategorie", "Privat", "Steuer", "Umbuchung (Gegenumsatz)", "Kasse"]) expect(html).toContain(label);
    expect(html).toContain("ER-77");
    expect(html).toContain("Belegnummer im Verwendungszweck");
    expect(html).toContain("Skonto-Abzug");
    expect(html).toContain("Zuordnung buchen");
  });

  it("Regel-Vorschlag ist markiert; ohne Vorschlag eine leere Kategoriezeile", () => {
    const withRule = dialog(row({ ruleSuggestion: { ruleId: "r1", ruleName: "Bankgebühren", categoryKey: "BANKGEBUEHREN", categoryName: "Bankgebühren", taxCode: null, autoBook: false } }));
    expect(withRule).toContain("Vorschlag der Regel „Bankgebühren“");
    expect(withRule).toContain("Gebucht wird erst nach Ihrer Bestätigung.");
  });

  it("gelernter Vorschlag belegt Art, Kategorie und Schlüssel vor; Regel und Beleg gehen vor", () => {
    const learned = { categoryKey: "SOFTWARE", categoryName: "Software und Lizenzen", categoryDirection: "EXPENSE", taxCode: "VST19", reason: "wie bei den letzten 3 Umsätzen mit dieser IBAN" };
    const html = dialog(row({ learnedSuggestion: learned }));
    expect(html).toContain("Vorschlag: Kategorie Software und Lizenzen, wie bei den letzten 3 Umsätzen mit dieser IBAN. Gebucht wird erst nach Ihrer Bestätigung.");
    expect(html).toMatch(/<option value="VST19" selected="">/);
    expect(dialog(row({ learnedSuggestion: { ...learned, categoryDirection: "PRIVATE", taxCode: null } }))).toMatch(/<option value="PRIVATE" selected="">/);
    expect(view.assignKindForDirection("TAX")).toBe("TAX");
    expect(view.assignKindForDirection("ASSET")).toBe("CATEGORY");
  });

  it("Überzuordnung: Hinweis und gesperrter Bestätigen-Knopf; Rest wird angezeigt", () => {
    const over = dialog(row(), { initialLines: [{ key: "a", kind: "CATEGORY", amountInput: "150,00", categoryKey: "BANKGEBUEHREN" }] });
    expect(over).toContain("übersteigt den freien Betrag");
    expect(over).toMatch(/disabled=""[^>]*>Zuordnung buchen/);
    const ok = dialog(row(), { initialLines: [{ key: "a", kind: "CATEGORY", amountInput: "40,00", categoryKey: "BANKGEBUEHREN" }] });
    expect(ok).not.toContain("übersteigt den freien Betrag");
    expect(ok).toContain("Rest 60,00");
  });

  it("Rückgabe eigener Zahlung: nur Umbuchung, Knopf „Rückgabe zuordnen“", () => {
    const html = dialog(row({ kind: "OWN_RETURN", direction: "CRDT", allocatedCents: 0 }));
    expect(html).toContain("Rückgabe zuordnen");
    expect(html).toContain("Umbuchung (Gegenumsatz)");
    expect(html).not.toContain("Beleg (Eingangsrechnung)");
    expect(html).not.toContain(">Privat<");
  });

  it("fehlendes Geldkonto: fester Hinweis", () => {
    const html = dialog(row(), { initialContext: { restCents: 10000, allocatedCents: 2000, moneyAccountMissing: true, categories: [], counterparts: [] } });
    expect(html).toContain("kein Geldkonto hinterlegt");
  });
});

describe("Zuordnungsliste", () => {
  const assignments = [
    { id: "a1", target: "CATEGORY", amountCents: 4900, categoryKey: "BANKGEBUEHREN", categoryName: "Bankgebühren", taxCode: null, incomingInvoiceId: null, counterpartTransactionId: null, text: null, undone: false, createdAt: "2472-05-11T10:00:00.000Z" },
    { id: "a2", target: "CASH", amountCents: 1000, categoryKey: null, categoryName: null, taxCode: null, incomingInvoiceId: null, counterpartTransactionId: null, text: "Abhebung", undone: true, createdAt: "2472-05-12T10:00:00.000Z" },
  ];

  it("Rücknahme nur bei aktiven Zuordnungen, zurückgenommene durchgestrichen", () => {
    const html = renderToStaticMarkup(<BankAssignmentList row={row({ assignments })} onDone={() => {}} />);
    expect(html).toContain("Bankgebühren");
    expect(html).toContain("49,00");
    expect(html.match(/Zurücknehmen/g)?.length).toBeGreaterThanOrEqual(1);
    expect(html).toContain("zurückgenommen");
    expect(html).toContain("line-through");
    expect(html).toContain("mindestens 10 Zeichen");
  });

  it("ohne Zuordnungen nichts", () => {
    expect(renderToStaticMarkup(<BankAssignmentList row={row()} onDone={() => {}} />)).toBe("");
  });
});

describe("Tabelle", () => {
  const counts = { OPEN: 1, PARTIAL: 0, MATCHED: 0, IGNORED: 0, RETURN: 0 };
  const table = (rows: Row[], accounting: Parameters<typeof BankTransactionTable>[0]["accounting"]) =>
    renderToStaticMarkup(<BankTransactionTable rows={rows} tab="OPEN" counts={counts} page={1} pageCount={1} accounting={accounting} />);

  it("AUS: keine Richtung, kein Zuordnungsdialog, Knopf bleibt „Zuordnen“", () => {
    const html = table([row({ direction: "CRDT", allocatedCents: 0 })], null);
    expect(html).not.toContain("Anders zuordnen");
    expect(html).not.toContain('aria-label="Richtung"');
    expect(html).not.toContain("Rechnung zuordnen");
    expect(html).toContain(">Zuordnen<");
  });

  it("AN: Richtung mit Links, Rechnung zuordnen + Anders zuordnen, Belegvorschlag, Regelmarke", () => {
    const html = table(
      [
        row({
          direction: "CRDT",
          allocatedCents: 0,
          ruleSuggestion: { ruleId: "r1", ruleName: "Zinsen", categoryKey: "ZINSERTRAG", categoryName: "Zinserträge", taxCode: null, autoBook: false },
        }),
        row({
          id: "tx2",
          debitSuggestions: [{ incomingInvoiceId: "i1", target: "INCOMING_PAID", number: "ER-5", supplierName: "Lieferant Muster", paymentCents: 12000, skontoCents: 0, openCents: 12000, reasons: ["AMOUNT"] }],
        }),
      ],
      { catalog, direction: "DBIT" },
    );
    expect(html).toContain('aria-label="Richtung"');
    expect(html).toContain('href="/bankabgleich?tab=OPEN&amp;dir=CRDT"');
    expect(html).toContain('href="/bankabgleich?tab=PARTIAL&amp;dir=DBIT"');
    expect(html).toContain("Rechnung zuordnen");
    expect(html).toContain("Anders zuordnen");
    expect(html).toContain("Beleg-Vorschlag: ER-5");
    expect(html).toContain("schlägt Kategorie Zinserträge vor");
    expect(html).not.toContain("Regel daraus anlegen");
  });

  it("AN: gelernter Vorschlag mit „Regel daraus anlegen“, nur bei offenen Umsätzen", () => {
    const learnedSuggestion = { categoryKey: "SOFTWARE", categoryName: "Software", categoryDirection: "EXPENSE", taxCode: null, reason: "wie beim letzten Umsatz mit dieser IBAN" };
    const html = table([row({ learnedSuggestion })], { catalog, direction: "DBIT" });
    expect(html).toContain("Kategorie Software, wie beim letzten Umsatz mit dieser IBAN.");
    expect(html).toContain("Regel daraus anlegen");
    expect(table([row({ learnedSuggestion, status: "MATCHED" })], { catalog, direction: "DBIT" })).not.toContain("Regel daraus anlegen");
  });

  it("AN: Ignorieren verlangt einen festen Grund; AUS: Bestandsdialog ohne Grund-Auswahl", () => {
    const an = table([row({ direction: "DBIT", allocatedCents: 0 })], { catalog, direction: "DBIT" });
    expect(an).toContain("Doppelt erfasst");
    expect(an).toContain("Privatvorgänge bitte als Privat zuordnen");
    expect(an).not.toContain("Privatumsatz");
    expect(an).toContain("Periodenschluss");
    const aus = table([row({ direction: "DBIT", allocatedCents: 0 })], null);
    expect(aus).not.toContain("Doppelt erfasst");
  });

  it("Rückgabe eigener Zahlung wird nie einer Kundenrechnung zugeordnet", () => {
    const html = table([row({ kind: "OWN_RETURN", direction: "CRDT", allocatedCents: 0 })], { catalog, direction: "ALL" });
    expect(html).toContain("Rückgabe einer eigenen Zahlung");
    expect(html).not.toContain("Rechnung zuordnen");
    expect(html).not.toContain(">Zuordnen<");
    expect(html).toContain("Rückgabe zuordnen");
  });
});

describe("Saldo-Abgleich", () => {
  const check = {
    asOf: "2472-06-01",
    accounts: [
      {
        accountNumber: 1200,
        accountName: "Bank",
        ibanMasked: "DE89 **** 3000",
        latest: { date: "2472-05-31", code: "CLBD" as const, statementCents: 100000, journalCents: 99510, differenceCents: -490 },
        differenceCents: -490,
        firstDeviationDate: "2472-05-10",
        openTransactions: { count: 2, restCents: -490 },
        openTransit: { count: 1, cents: 300 },
        status: "DEVIATION" as const,
      },
      { accountNumber: 1210, accountName: "Zweitkonto", ibanMasked: "DE02 **** 2051", latest: null, differenceCents: 0, firstDeviationDate: null, openTransactions: { count: 0, restCents: 0 }, openTransit: { count: 0, cents: 0 }, status: "NO_STATEMENT" as const },
    ],
    unassignedIbans: ["DE02 **** 1065"],
  };

  it("zeigt Salden, Differenz, Erklärung und Konten ohne Geldkonto", () => {
    const html = renderToStaticMarkup(<BalanceCheckCard check={check} />);
    expect(html).toContain("Abweichung");
    expect(html).toContain("Schlusssaldo");
    expect(html).toContain("1.000,00");
    expect(html).toContain("-4,90");
    expect(html).toContain("Erster abweichender Tag: 10.5.2472");
    expect(html).toContain("Umbuchungen ohne Gegenumsatz: 1");
    expect(html).toContain("kein Saldo");
    expect(html).toContain("kein Geldkonto hinterlegt");
    expect(html).toContain("DE02 **** 1065");
  });
});

describe("Belege fehlen", () => {
  const missing = {
    source: "BANK" as const,
    id: "asg1",
    transactionId: "tx1",
    cashBookId: null,
    day: "2472-05-20",
    direction: "OUT" as const,
    amountCents: 5950,
    counterparty: "Papierhandel Muster",
    categoryKey: "BUEROBEDARF",
    categoryName: "Bürobedarf",
    ageDays: 12,
    suggestions: [{ incomingInvoiceId: "i1", number: "ER-9", supplierName: "Papierhandel Muster", issueDate: "2472-05-19", grossCents: 5950, score: 90, reasons: ["AMOUNT"] }],
  };

  it("Liste mit Vorschlag, Verknüpfen und Eigenbeleg; leere Liste mit Hinweis", () => {
    const html = renderToStaticMarkup(<MissingReceiptsList rows={[missing]} nextCursor="abc" />);
    expect(html).toContain("Bürobedarf");
    expect(html).toContain("Seit 12 Tagen ohne Beleg.");
    expect(html).toContain("ER-9");
    expect(html).toContain("Verknüpfen");
    expect(html).toContain("Eigenbeleg erstellen");
    expect(html).toContain("cursor=abc");
    expect(renderToStaticMarkup(<MissingReceiptsList rows={[]} nextCursor={null} />)).toContain("liegt ein Beleg vor");
  });

  it("Einnahmen ohne Eigenbeleg-Knopf", () => {
    const html = renderToStaticMarkup(<MissingReceiptsList rows={[{ ...missing, direction: "IN", suggestions: [] }]} nextCursor={null} />);
    expect(html).not.toContain("Eigenbeleg erstellen");
    expect(html).toContain("Kein passender Beleg");
  });

  it("Eigenbeleg-Formular: Betrag der Buchung fest, Pflichtfelder, Idempotenz-Feld", () => {
    const html = renderToStaticMarkup(
      <OwnReceiptForm
        target={{ source: "BANK", id: "asg1", day: "2472-05-20", amountCents: 5950, counterparty: "Papierhandel Muster", categoryKey: "BUEROBEDARF" }}
        onDone={() => {}}
      />,
    );
    expect(html).toContain('name="idempotencyKey"');
    expect(html).toContain('aria-readonly="true"');
    expect(html).toContain("59,50");
    expect(html).toContain("Papierhandel Muster");
    expect(html).toContain("mindestens 10 Zeichen");
    expect(html).toMatch(/disabled=""[^>]*>Eigenbeleg erstellen und verknüpfen/);
    // Eigenbeleg ohne Vorsteuer: weder Steuerschluessel- noch Kategorie-Auswahl, fester Hinweis.
    expect(html).not.toContain("Steuerschlüssel");
    expect(html).not.toContain("VST19");
    expect(html).not.toContain("<select");
    expect(html).toContain("berechtigt nicht zum Vorsteuerabzug");
  });
});
