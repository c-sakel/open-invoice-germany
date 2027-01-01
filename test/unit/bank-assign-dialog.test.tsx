/**
 * Zuordnungsdialog, Zuordnungsliste, Saldo-Abgleich, Eigenbeleg-Formular und Liste fehlender Belege (reine Darstellung und
 * Eingabemodell; Server-Actions sind gemockt). Keine Datenbank.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("@/app/bankabgleich/accounting-actions", () => ({
  loadAssignContextAction: async () => ({ ok: true, data: { restCents: 0, allocatedCents: 0, moneyAccountMissing: false, categories: [], counterparts: [] } }),
  assignAction: async () => ({ ok: true, data: { assignments: 1, restCents: 0, status: "MATCHED", replayed: false } }),
  undoAssignmentAction: async () => ({ ok: true, data: { status: "OPEN", shifted: false, replayed: false } }),
  linkReceiptAction: async () => ({ ok: true, data: { mode: "BANK", replayed: false } }),
  searchIncomingAction: async () => ({ ok: true, data: [] }),
  acceptProposalsAction: async () => ({ ok: true, data: [] }),
  createRuleFromLearnedAction: async () => ({ ok: true, data: { ruleId: "r9" } }),
  ownReceiptAction: async () => ({ ok: true, data: { incomingInvoiceId: "x", reference: "EB-1", replayed: false, linked: true, linkProblem: null } }),
}));
vi.mock("@/app/bankabgleich/actions", () => ({
  confirmMatchAction: async () => ({ ok: true, data: { payments: 1 } }),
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
  it("draftToLine: Kursdifferenz nur bei Fremdwährung, mit Bestätigung und höchstens 20 %", () => {
    const usd = { key: "a", kind: "RECEIPT" as const, amountInput: "18,99", incomingInvoiceId: "i1", receiptTarget: "INCOMING_PAID" as const, fxOpenCents: 1845, fxSettled: true };
    expect(view.fxGapCents(usd)).toBe(-54);
    expect(view.draftToLine(usd)).toEqual({ ok: true, cents: 1899, line: { target: "INCOMING_PAID", incomingInvoiceId: "i1", amountCents: 1899, fxSettled: true } });
    expect(view.draftToLine({ ...usd, receiptTarget: "INCOMING_PAYMENT" })).toMatchObject({ line: { amountCents: 1899, skontoCents: 0, fxSettled: true } });
    for (const over of [{ fxSettled: false }, { fxOpenCents: undefined }, { amountInput: "18,45" }, { amountInput: "10,00" }]) {
      const r = view.draftToLine({ ...usd, ...over });
      expect(r.ok && "fxSettled" in r.line).toBe(false);
    }
  });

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

describe("Zuordnungsdialog (Klickweg: bank-table-dialog.test.tsx)", () => {
  it("beginnt mit der Frage und allen Antworten, mit Rest und Idempotenz-Feld, ohne Buchen-Knopf", () => {
    const html = dialog(row());
    expect(html).toContain("Wofür war die Zahlung?");
    expect(html).toContain("Davon noch offen: 100,00");
    expect(html).toMatch(/<input type="hidden"[^>]*name="idempotencyKey"/);
    for (const label of ["Beleg vorhanden", "Kategorie ohne Beleg", "Privat", "Steuer", "Zwischen eigenen Konten", "Barkasse"]) expect(html).toContain(`>${label}<`);
    expect(html).not.toContain("Jetzt buchen");
    expect(dialog(row(), { catalog: { ...catalog, cashBooks: [] } })).not.toContain(">Barkasse<");
  });

  it("Überzuordnung: Hinweis und gesperrter Knopf; Rest wird angezeigt", () => {
    const over = dialog(row(), { initialLines: [{ key: "a", kind: "CATEGORY", amountInput: "150,00", categoryKey: "BANKGEBUEHREN" }] });
    expect(over).toContain("übersteigt den freien Betrag");
    expect(over).toMatch(/disabled=""[^>]*>Jetzt buchen/);
    const ok = dialog(row(), { initialLines: [{ key: "a", kind: "CATEGORY", amountInput: "40,00", categoryKey: "BANKGEBUEHREN" }] });
    expect(ok).not.toContain("übersteigt den freien Betrag");
    expect(ok).toContain("Bleibt offen: 60,00");
  });

  it("Zeilenart zur Kategorie-Richtung", () => {
    expect(view.assignKindForDirection("PRIVATE")).toBe("PRIVATE");
    expect(view.assignKindForDirection("TAX")).toBe("TAX");
    expect(view.assignKindForDirection("ASSET")).toBe("CATEGORY");
  });

  it("Rückgabe eigener Zahlung: nur Umbuchung", () => {
    const html = dialog(row({ kind: "OWN_RETURN", direction: "CRDT", allocatedCents: 0 }));
    expect(html).toContain("Zwischen eigenen Konten");
    expect(html).not.toContain("Beleg vorhanden");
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

  it("Steuer im Klartext statt als Schlüssel, ohne Kategorie kein doppelter Name", () => {
    const html = renderToStaticMarkup(<BankAssignmentList row={row({ assignments: [{ ...assignments[0]!, taxCode: "NO_VST" }, assignments[1]!] })} onDone={() => {}} />);
    expect(html).toContain("Kategorie: Bankgebühren, ohne Vorsteuer");
    expect(html).not.toContain("NO_VST");
    expect(html).not.toContain(`${view.assignTargetLabel("CASH")}: ${view.assignTargetLabel("CASH")}`);
  });

  it("ohne Zuordnungen nichts", () => {
    expect(renderToStaticMarkup(<BankAssignmentList row={row()} onDone={() => {}} />)).toBe("");
  });
});

describe("Tabelle", () => {
  const counts = { REVIEW: 0, OPEN: 1, DONE: 0, ALL: 1 };
  const table = (rows: Row[], accounting: Parameters<typeof BankTransactionTable>[0]["accounting"]) =>
    renderToStaticMarkup(<BankTransactionTable rows={rows} tab="OPEN" counts={counts} page={1} pageCount={1} accounting={accounting} />);

  const category = (over: object) => ({ kind: "CATEGORY", level: "SURE", acceptable: true, fingerprint: "f".repeat(64), notes: [], source: "RULE", ruleName: "Zinsen", reason: null, categoryName: "Zinserträge", taxCode: null, ...over }) as NonNullable<Row["proposal"]>;

  it("AUS: keine Richtung, kein Zuordnungsdialog, Knopf bleibt „Zuordnen“", () => {
    const html = table([row({ direction: "CRDT", allocatedCents: 0 })], null);
    expect(html).not.toContain(">Ändern<");
    expect(html).not.toContain('aria-label="Richtung"');
    expect(html).not.toContain("Wofür war die Zahlung?");
    expect(html).toContain(">Zuordnen<");
  });

  it("AN: Richtung mit Links, Rechnungsweg nur beim Eingang, Vorschlag der Regel", () => {
    const credit = table([row({ direction: "CRDT", allocatedCents: 0, proposal: category({}) })], { catalog, direction: "DBIT" });
    expect(credit).toContain('aria-label="Richtung"');
    expect(credit).toContain('href="/bankabgleich?tab=OPEN&amp;dir=CRDT"');
    expect(credit).toContain('href="/bankabgleich?tab=REVIEW&amp;dir=DBIT"');
    expect(credit).toContain("Kunde hat bezahlt");
    expect(credit).toContain(">Ändern<");
    expect(credit).toContain("Regel „Zinsen“");
    expect(credit).not.toContain("Regel daraus anlegen");
    expect(table([row()], { catalog, direction: "ALL" })).not.toContain("Kunde hat bezahlt");
  });

  it("AN: gelernter Vorschlag mit „Regel daraus anlegen“, nur bei offenen Umsätzen", () => {
    const proposal = category({ source: "LEARNED", ruleName: null, categoryName: "Software", reason: "wie beim letzten Umsatz mit dieser IBAN" });
    const html = table([row({ proposal })], { catalog, direction: "DBIT" });
    expect(html).toContain("Wie beim letzten Umsatz mit dieser IBAN<");
    // „Regel daraus anlegen“ steht im Menue der Zeile (Klick: bank-table-dialog.test.tsx).
    expect(html).toContain("Mehr zu Lieferant Muster");
    expect(table([row({ proposal, status: "MATCHED" })], { catalog, direction: "DBIT" })).not.toContain("Regel daraus anlegen");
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

  it("schon eingetragene Zahlung: Hinweis mit Grund statt Rechnungsweg; verbunden auch ohne Buchhaltung sichtbar", () => {
    const open = row({ direction: "CRDT", allocatedCents: 0, recorded: { label: "Bestellung 1042, Rechnung RE-7", text: "Der Monat ist schon abgeschlossen." } });
    const html = table([open], { catalog, direction: "ALL" });
    expect(html).toContain("Schon eingetragen: Bestellung 1042, Rechnung RE-7");
    expect(html).toContain("Der Monat ist schon abgeschlossen.");
    expect(html).not.toContain("Kein Vorschlag");
    expect(html).not.toContain("Kunde hat bezahlt");
    expect(table([open], null)).not.toContain(">Zuordnen<");
    const assignments = [{ id: "a1", target: "RECORDED", amountCents: 2380, categoryKey: null, categoryName: null, taxCode: null, incomingInvoiceId: null, counterpartTransactionId: null, text: "Bestellung 1042", undone: false, createdAt: "2472-05-11T10:00:00.000Z" }];
    const linked = table([row({ direction: "CRDT", status: "MATCHED", assignments })], null);
    expect(linked.match(/Schon eingetragen: Bestellung 1042/g)?.length).toBe(1);
    expect(linked).toContain("Verbindung lösen");
  });

  it("Rückgabe eigener Zahlung wird nie einer Kundenrechnung zugeordnet", () => {
    const html = table([row({ kind: "OWN_RETURN", direction: "CRDT", allocatedCents: 0 })], { catalog, direction: "ALL" });
    expect(html).toContain("Rückgabe einer eigenen Zahlung");
    expect(html).not.toContain("Kunde hat bezahlt");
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
