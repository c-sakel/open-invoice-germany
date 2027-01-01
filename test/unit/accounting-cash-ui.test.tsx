/**
 * Oberfläche Kasse, Geldkonten und Bankregeln (rein): Texte, Richtungsauswahl, Zähler, Komponenten ohne Datenbank.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { bankCashErrorMessage, cashFlowsFor, categoriesForFlow, ruleHitReasonText, RULE_OUTCOME_LABEL, AUTO_BOOK_HINT } from "@/components/accounting/bank-cash-ui";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }), usePathname: () => "/buchhaltung/kasse" }));
vi.mock("@/app/actions/accounting-cash", () => ({
  createCashBookAction: vi.fn(),
  archiveCashBookAction: vi.fn(),
  addCashEntryAction: vi.fn(),
  reverseCashEntryAction: vi.fn(),
  countCashAction: vi.fn(),
  loadMissingReceiptsCountAction: vi.fn(),
}));
vi.mock("@/app/actions/accounting-bank-settings", () => ({
  setLedgerIbanAction: vi.fn(),
  createBankRuleAction: vi.fn(),
  updateBankRuleAction: vi.fn(),
  archiveBankRuleAction: vi.fn(),
  setRuleAutoBookAction: vi.fn(),
}));

const { CashBookTable } = await import("@/components/accounting/cash/CashBookTable");
const { CashEntryForm } = await import("@/components/accounting/cash/CashEntryForm");
const { CashCountForm } = await import("@/components/accounting/cash/CashCountForm");
const { CashDesk } = await import("@/components/accounting/cash/CashDesk");
const { StartCashCard } = await import("@/components/accounting/cash/StartCashCard");
const { MoneyAccountTable } = await import("@/components/accounting/bank/MoneyAccountTable");
const { BankRuleForm } = await import("@/components/accounting/bank/BankRuleForm");
const { BankRuleHits } = await import("@/components/accounting/bank/BankRuleHits");
const { TimelinessCard } = await import("@/components/accounting/TimelinessCard");
const { PeriodTable } = await import("@/components/accounting/PeriodTable");

const categories = [
  { key: "BUEROBEDARF", name: "Bürobedarf", direction: "EXPENSE", defaultTaxCode: "VST19" },
  { key: "ERLOES_19", name: "Erlöse 19 %", direction: "INCOME", defaultTaxCode: "UST19" },
  { key: "PRIVATENTNAHME", name: "Privatentnahme", direction: "PRIVATE", defaultTaxCode: null },
  { key: "PRIVATEINLAGE", name: "Privateinlage", direction: "PRIVATE", defaultTaxCode: null },
  { key: "ANLAGE", name: "Anlage", direction: "ASSET", defaultTaxCode: "VST19" },
  { key: "UMBUCHUNG", name: "Umbuchung", direction: "TRANSFER", defaultTaxCode: null },
];

describe("Texte und Auswahl", () => {
  it("Fehlertexte der Kasse", () => {
    expect(bankCashErrorMessage("CASH_NOT_EMPTY")).toMatch(/Bestand 0,00 EUR/);
    expect(bankCashErrorMessage("CASH_ACCOUNT_MISMATCH")).toMatch(/DATEV/);
    expect(bankCashErrorMessage("CASH_NEGATIVE", ["DAY:2473-03-02"])).toBe("So viel Geld war am 02.03.2473 laut Kassenbuch nicht in der Kasse. Prüf den Betrag und ob vorher eine Einnahme fehlt.");
    expect(bankCashErrorMessage("CASH_NEGATIVE")).toBe("Der Kassenbestand würde negativ.");
    expect(bankCashErrorMessage("VALIDATION", ["NAME_IN_USE"])).toBe("Der Name ist schon vergeben.");
  });

  it("Richtung je Kategorie: Anlagenkäufe nur hinaus, Umbuchungen nicht über die Kasse", () => {
    expect(cashFlowsFor(categories[0]!)).toEqual(["OUT"]);
    expect(cashFlowsFor(categories[1]!)).toEqual(["IN"]);
    expect(cashFlowsFor(categories[2]!)).toEqual(["OUT"]);
    expect(cashFlowsFor(categories[3]!)).toEqual(["IN"]);
    expect(cashFlowsFor(categories[4]!)).toEqual(["OUT"]);
    expect(cashFlowsFor(categories[5]!)).toEqual([]);
    expect(categoriesForFlow(categories, "IN").map((c) => c.key)).toEqual(["ERLOES_19", "PRIVATEINLAGE"]);
    expect(categoriesForFlow(categories, "OUT").map((c) => c.key)).toEqual(["BUEROBEDARF", "PRIVATENTNAHME", "ANLAGE"]);
  });

  it("Trefferprotokoll: Klartext statt Rohcode, auch für unbekannte Codes", () => {
    expect(ruleHitReasonText(null)).toBeNull();
    expect(ruleHitReasonText("MONEY_ACCOUNT_MISSING")).toBe("Für das Bankkonto ist kein Geldkonto hinterlegt.");
    expect(ruleHitReasonText("OVER_LIMIT")).toMatch(/Obergrenze/);
    const unknown = ruleHitReasonText("GIBT_ES_NICHT");
    expect(unknown).toBe("Nicht automatisch gebucht.");
    expect(RULE_OUTCOME_LABEL.AUTO_BOOKED).toBe("Automatisch gebucht");
    expect(AUTO_BOOK_HINT).toMatch(/Beleg/);
  });
});

describe("Kassenbuch-Komponenten", () => {
  const row = (over: Partial<Parameters<typeof CashBookTable>[0]["rows"][number]> = {}) => ({
    day: "2473-03-01",
    journalEntryId: "j1",
    journalNumber: "2473/1",
    cashNumber: 1,
    kind: "CATEGORY",
    origin: "CASH",
    text: "Porto",
    inCents: 0,
    outCents: 1_500,
    balanceCents: 8_500,
    receipt: null,
    negativeDay: false,
    cashEntryId: "c1",
    reversed: false,
    ...over,
  });

  it("Tabelle: Nr., Tag, Text, Ein/Aus, Bestand, Beleg; Storno nur bei stornierbaren Zeilen und eingeschalteter Buchhaltung", () => {
    const rows = [row(), row({ cashNumber: 2, cashEntryId: "c2", kind: "REVERSAL", text: "Storno zu Kassenbucheintrag Nr. 1" }), row({ cashNumber: 3, cashEntryId: "c3", reversed: true }), row({ cashNumber: null, kind: null, cashEntryId: null, origin: "PAYMENT" })];
    const html = renderToStaticMarkup(<CashBookTable cashBookId="b1" rows={rows} openingCents={10_000} closingCents={8_500} enabled />);
    expect(html).toContain("15,00");
    expect(html).toContain("85,00");
    expect(html).toContain("01.03.2473");
    // Nur Eintrag 1 laesst sich stornieren: je ein Knopf in der Tabelle und in der Handyansicht.
    expect(html.match(/aria-label="Eintrag \d+ stornieren"/g)).toEqual(['aria-label="Eintrag 1 stornieren"', 'aria-label="Eintrag 1 stornieren"']);
    expect(html).toContain("storniert");
    const disabled = renderToStaticMarkup(<CashBookTable cashBookId="b1" rows={rows} openingCents={0} closingCents={0} enabled={false} />);
    expect(disabled).toMatch(/<button[^>]*disabled=""[^>]*>Stornieren/);
  });

  const key = "11111111-2222-4333-8444-555555555555";
  const shared = { cashBookId: "b1", categories, today: "2473-06-01", enabled: true } as const;

  it("Aufteilung steht unter dem Eintrag", () => {
    const html = renderToStaticMarkup(<CashBookTable cashBookId="b1" rows={[row({ parts: [{ category: "Bürobedarf", amountCents: 1_000 }, { category: "Anlage", amountCents: 500 }] })]} openingCents={0} closingCents={0} enabled />);
    expect(html).toContain("Bürobedarf: 10,00");
    expect(html).toContain("Anlage: 5,00");
  });

  it("Kopf: Bestand und die zwei großen Knöpfe; ohne Buchhaltung nur der Bestand", () => {
    const html = renderToStaticMarkup(<CashDesk {...shared} balanceCents={12_345} countText="Noch nie gezählt" receipts={[]} />);
    expect(html).toContain("123,45");
    for (const t of ["Einnahme", "Ausgabe", "Geld zur Bank bringen", "Geld von der Bank holen", "Kasse zählen"]) expect(html).toContain(t);
    const off = renderToStaticMarkup(<CashDesk {...shared} enabled={false} balanceCents={12_345} countText="" receipts={[]} />);
    expect(off).toContain("123,45");
    expect(off).not.toContain("<button");
  });

  it("Eintragsformular: Kategorien nach Richtung, Steuersatz in Alltagssprache, Idempotenz-Id im versteckten Feld, Aufteilen", () => {
    const html = renderToStaticMarkup(<CashEntryForm {...shared} flow="OUT" initialKey={key} />);
    expect(html).toContain(`value="${key}"`);
    expect(html).toContain(">19 %</option>");
    expect(html).toContain("Auf mehrere Kategorien aufteilen");
    expect(html).toContain("Wofür hast du das Geld ausgegeben?");
    expect(renderToStaticMarkup(<CashEntryForm {...shared} flow="IN" initialKey={key} />)).toContain("Wofür hast du das Geld bekommen?");
  });

  it("Zählung: Betrag, einzeln zählen, kein Steuersatz", () => {
    const html = renderToStaticMarkup(<CashCountForm {...shared} initialKey={key} bookBalanceCents={12_300} onDone={() => undefined} onCancel={() => undefined} />);
    expect(html).toContain("So viel Geld liegt in der Kasse");
    expect(html).toContain("Scheine und Münzen einzeln zählen");
    expect(html).not.toMatch(/Steuer/);
  });

  it("Einrichtung in einem Schritt: ein Betrag, ein Knopf", () => {
    const html = renderToStaticMarkup(<StartCashCard initialKey={key} enabled />);
    expect(html).toContain("So viel Geld liegt jetzt in der Kasse");
    expect((html.match(/<button/g) ?? []).length).toBe(1);
  });
});

describe("Einstellungen: Geldkonten und Bankregeln", () => {
  it("Geldkonten: IBAN gesperrt nach Buchung, Kassenkonto ohne IBAN, nicht zugeordnete IBANs", () => {
    const html = renderToStaticMarkup(
      <MoneyAccountTable
        enabled
        accounts={[
          { number: 1200, name: "Bank", kind: "MONEY", systemKey: "BANK", archived: false, ibanMasked: "DE89 **** 3000", isCash: false, hasLines: true },
          { number: 1210, name: "Zweitkonto", kind: "MONEY", systemKey: null, archived: false, ibanMasked: null, isCash: false, hasLines: false },
          { number: 1000, name: "Kasse", kind: "MONEY", systemKey: "CASH", archived: false, ibanMasked: null, isCash: true, hasLines: false },
        ]}
        unassigned={[{ ibanMasked: "DE02 **** 2051", rows: 7 }]}
      />,
    );
    expect(html).toContain("DE89 **** 3000");
    expect(html).toContain("gesperrt");
    expect(html).toContain("DE02 **** 2051");
    expect(html).toContain("7");
    expect((html.match(/>IBAN zuordnen</g) ?? []).length).toBe(1);
  });

  it("Regelformular: Autobuchung ist nicht Teil des Formulars", () => {
    const html = renderToStaticMarkup(<BankRuleForm categories={categories} initialKey="11111111-2222-4333-8444-555555555555" enabled />);
    expect(html).toContain("Kategorie");
    expect(html).not.toMatch(/Autobuchung|automatisch buchen/i);
  });

  it("Trefferprotokoll: Regelname, Ausgang, Klartextgrund", () => {
    const html = renderToStaticMarkup(
      <BankRuleHits
        rules={[{ id: "r1", name: "Kontoführung" }]}
        hits={[
          { id: "h1", ruleId: "r1", outcome: "AUTO_SKIPPED", reasonCode: "MONEY_ACCOUNT_MISSING", day: "2473-05-02" },
          { id: "h2", ruleId: "r1", outcome: "AUTO_BOOKED", reasonCode: null, day: "2473-05-03" },
        ]}
      />,
    );
    expect(html).toContain("Kontoführung");
    expect(html).toContain("Für das Bankkonto ist kein Geldkonto hinterlegt.");
    expect(html).not.toContain("MONEY_ACCOUNT_MISSING");
    expect(html).toContain("Automatisch gebucht");
  });
});

describe("Zeitnähe und Perioden", () => {
  const base = {
    enabled: true,
    days: 10,
    unbookedDocuments: { count: 0, oldest: [] },
    openTasks: { count: 0, oldest: [] },
    openBankTransactions: { count: 0, oldest: [] },
    bankDays: 10,
    cashNotCurrent: [],
    negativeCashDays: { count: 0, books: [] },
  };

  it("zeigt offene Bankumsätze, nicht aktuelle Kassen und negative Kassentage", () => {
    const html = renderToStaticMarkup(
      <TimelinessCard
        view={{
          ...base,
          openBankTransactions: { count: 3, oldest: [{ id: "t1", date: new Date("2473-05-01T00:00:00.000Z"), amountCents: -4_900 }] },
          cashNotCurrent: [{ cashBookId: "b1", name: "Ladenkasse", lastEntryDate: "2473-05-20", ageDays: 12 }],
          negativeCashDays: { count: 2, books: [{ cashBookId: "b1", name: "Ladenkasse", days: ["2473-05-03", "2473-05-04"] }] },
        }}
      />,
    );
    expect(html).toContain("3 Bankumsätze");
    expect(html).toContain("/bankabgleich");
    expect(html).toContain("Ladenkasse");
    expect(html).toContain("12 Tage");
    expect(html).toContain("negativ");
    expect(html).toContain("03.05.2473");
  });

  it("ohne Befund nichts", () => {
    expect(renderToStaticMarkup(<TimelinessCard view={base} />)).toBe("");
  });

  it("Perioden: Hinweise zu offenen Bankumsätzen und fehlenden Belegen", () => {
    const html = renderToStaticMarkup(
      <PeriodTable
        year={2473}
        enabled
        rows={[{ year: 2473, month: 3, status: "OPEN", handedOver: false, handedOverDay: null, supplementOpen: false, reopenReason: null, openTasks: 0, blockedTasks: 0, unbookedDocuments: 0, openBankTransactions: 4, ignoredBankTransactions: 0, missingReceipts: 2, assetCandidates: 0 }]}
      />,
    );
    expect(html).toContain("4 offene Bankumsätze");
    expect(html).toContain("2 Belege fehlen");
    expect(html).toContain("/bankabgleich");
    expect(html).toContain("/buchhaltung/belege-fehlen");
  });
});
