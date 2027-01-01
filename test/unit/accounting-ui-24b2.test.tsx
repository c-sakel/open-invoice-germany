/** Oberfläche Buchhaltung 24b2: reine Hilfen, Klärliste, Perioden, Handbuchung, Storno-Knopf, Zeitnähe. */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { JournalEntryView } from "@/domain/accounting/journal/read";
import type { TimelinessView } from "@/domain/accounting/timeliness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/actions/accounting", () => {
  const no = async () => ({ ok: false, error: "x" });
  return {
    runPostingNowAction: no,
    retryClarifyAction: no,
    addMissingAccountAction: no,
    bookNextOpenMonthAction: no,
    resolveTaskManuallyAction: no,
    previewIstCreditAction: no,
    confirmIstCreditAction: no,
    dismissTaskAction: no,
    closePeriodAction: no,
    reopenPeriodAction: no,
    handOverPeriodAction: no,
    createManualEntryAction: no,
    reverseEntryAction: no,
    loadClarifyCountAction: async () => ({ enabled: false, count: 0 }),
  };
});

const { RoleProvider } = await import("@/components/auth/RoleProvider");
const ui = await import("@/components/accounting/accounting-ui");
const { ClarifyList } = await import("@/components/accounting/ClarifyList");
const { PeriodTable } = await import("@/components/accounting/PeriodTable");
const { ManualEntryForm } = await import("@/components/accounting/ManualEntryForm");
const { ManualLinesEditor } = await import("@/components/accounting/ManualLinesEditor");
const { TimelinessCard } = await import("@/components/accounting/TimelinessCard");
const { JournalTable } = await import("@/components/accounting/JournalTable");

describe("reine Hilfen", () => {
  it("Steuerschlüssel nach Richtung: Einnahme nur Ausgangsschlüssel, Ausgabe nur Eingangsschlüssel (auch § 13b/ig. Erwerb), nie EUSt", () => {
    const inCodes = ui.taxCodesForFlow("IN").map((t) => t.code);
    const outCodes = ui.taxCodesForFlow("OUT").map((t) => t.code);
    expect(inCodes).toContain("UST19");
    expect(inCodes).not.toContain("VST19");
    expect(outCodes).toContain("VST19");
    expect(outCodes).not.toContain("UST19");
    for (const c of ["RC13B_EU", "RC13B_OTHER", "IGE19", "IGE7"]) expect(outCodes).toContain(c);
    expect(outCodes).not.toContain("EUST");
  });

  it("Summenprüfung: Soll gleich Haben, ungültige Beträge zählen 0", () => {
    expect(ui.lineBalance([{ side: "D", amount: "119,00" }, { side: "C", amount: "100,00" }, { side: "C", amount: "19" }])).toEqual({ debitCents: 11900, creditCents: 11900, diffCents: 0, balanced: true });
    expect(ui.lineBalance([{ side: "D", amount: "10,00" }, { side: "C", amount: "abc" }])).toMatchObject({ diffCents: 1000, balanced: false });
    expect(ui.lineBalance([]).balanced).toBe(false);
  });

  it("Zeilen der Handauflösung: leere Zeilen übersprungen, Fehler als Hinweis, nur ausgeglichen", () => {
    const rows = [
      { account: "1400", side: "D" as const, amount: "119,00", taxCode: "" },
      { account: "8400", side: "C" as const, amount: "100,00", taxCode: "UST19" },
      { account: "1776", side: "C" as const, amount: "19,00", taxCode: "" },
      { account: "", side: "D" as const, amount: "", taxCode: "" },
    ];
    const ok = ui.buildResolveLines(rows);
    expect(ok).toEqual({
      ok: true,
      lines: [
        { accountNumber: 1400, side: "D", amountCents: 11900 },
        { accountNumber: 8400, side: "C", amountCents: 10000, taxCode: "UST19" },
        { accountNumber: 1776, side: "C", amountCents: 1900 },
      ],
    });
    expect(ui.buildResolveLines(rows.slice(0, 2))).toEqual({ ok: false, error: "Soll und Haben sind nicht ausgeglichen." });
    expect(ui.buildResolveLines([rows[0]])).toEqual({ ok: false, error: "Mindestens zwei Zeilen angeben." });
    expect(ui.buildResolveLines([{ ...rows[0], account: "x" }, rows[1]]).ok).toBe(false);
  });

  it("Bemessungsgrundlage: Vorzeichen zur Seite, Pflicht bei Umsatzsteuerkonto, nur mit Steuerschlüssel; Ausgleich wird übernommen", () => {
    const accs = [{ number: 1776, systemKey: "VAT_OUT_19" }, { number: 1778, systemKey: "VAT_OUT_NOT_DUE_19" }];
    const d = { account: "1400", side: "D" as const, amount: "119,00", taxCode: "", settles: "e1" };
    const c = { account: "1776", side: "C" as const, amount: "19,00", taxCode: "UST19" };
    expect(ui.buildResolveLines([d, { ...c, side: "D" as const, base: "100,00" }, { account: "8400", side: "C" as const, amount: "138,00", taxCode: "" }], accs)).toMatchObject({ ok: true, lines: [{ settlesEntryId: "e1" }, { vatBaseCents: -10000 }, {}] });
    expect(ui.buildResolveLines([{ account: "1400", side: "D", amount: "119,00", taxCode: "" }, { ...c, base: "100,00" }, { account: "8400", side: "C", amount: "100,00", taxCode: "" }], accs)).toMatchObject({ ok: true, lines: [{}, { vatBaseCents: 10000 }, {}] });
    expect(ui.buildResolveLines([d, c], accs)).toEqual({ ok: false, error: "Umsatzsteuerzeile: Bemessungsgrundlage (Nettobetrag) angeben." });
    expect(ui.buildResolveLines([d, { ...c, account: "1778" }], accs)).toEqual({ ok: false, error: "Soll und Haben sind nicht ausgeglichen." });
    expect(ui.buildResolveLines([d, { ...c, taxCode: "", base: "1,00" }], accs)).toEqual({ ok: false, error: "Bemessungsgrundlage nur zusammen mit einem Steuerschlüssel angeben." });
    expect(ui.requiresVatBase("VAT_OUT_NOT_DUE_19")).toBe(false);
    expect(ui.requiresVatBase("VAT_OUT_19")).toBe(true);
  });

  it("Storno nur bei Handbuchung, Import oder von Hand gelöster Aufgabe; nie bei Gegenbuchung oder bereits storniert", () => {
    const e = { origin: "MANUAL", reversesEntryId: null, reversedById: null };
    expect(ui.canReverseEntry(e, false)).toBe(true);
    expect(ui.canReverseEntry({ ...e, origin: "IMPORT" }, false)).toBe(true);
    expect(ui.canReverseEntry({ ...e, origin: "INVOICE" }, false)).toBe(false);
    expect(ui.canReverseEntry({ ...e, origin: "INVOICE" }, true)).toBe(true);
    expect(ui.canReverseEntry({ ...e, reversesEntryId: "x" }, true)).toBe(false);
    expect(ui.canReverseEntry({ ...e, reversedById: "x" }, true)).toBe(false);
  });

  it("Fehlertexte: feste Texte, Zähler der offenen Aufgaben, geänderte Vorschau", () => {
    expect(ui.accountingErrorMessage("PERIOD_OPEN_TASKS", ["OPEN_TASKS:2", "BLOCKED_TASKS:1"])).toContain("2 offene und 1 blockierte");
    expect(ui.accountingErrorMessage("PERIOD_OPEN_TASKS", ["freitext 4711"])).toBe(ui.accountingErrorText("PERIOD_OPEN_TASKS"));
    expect(ui.accountingErrorMessage("VALIDATION", ["PREVIEW_CHANGED"])).toContain("hat sich geändert");
    expect(ui.accountingErrorMessage("VALIDATION", ["Geheim 4711"])).toBe(ui.accountingErrorText("VALIDATION"));
  });

  it("Monatsstatus", () => {
    const p = { status: "OPEN" as const, handedOver: false, supplementOpen: false };
    expect(ui.periodStatusLabel(p)).toBe("Offen");
    expect(ui.periodStatusLabel({ ...p, status: "CLOSED" })).toBe("Geschlossen");
    expect(ui.periodStatusLabel({ ...p, status: "CLOSED", handedOver: true })).toBe("An Kanzlei übergeben");
    expect(ui.periodStatusLabel({ ...p, handedOver: true, supplementOpen: true })).toBe("Nachtrag offen");
  });
});

function row(over: Partial<import("@/components/accounting/accounting-ui").ClarifyRowDto> = {}): import("@/components/accounting/accounting-ui").ClarifyRowDto {
  return {
    id: "t1",
    origin: "INVOICE",
    status: "BLOCKED",
    reasonCode: "MANUAL_REQUIRED",
    reasonText: "Nicht automatisch buchbar, von Hand buchen",
    hint: "Hinweis fest",
    actions: ["RESOLVE_MANUALLY", "DISMISS", "RETRY"],
    attempts: 1,
    ageDays: 12,
    retryAfter: null,
    source: { kind: "INVOICE", number: "RE-1", day: "2026-03-04", amountCents: 11900 },
    ...over,
  };
}

describe("Klärliste", () => {
  const accounts = [{ number: 1400, name: "Forderungen" }];
  it("Zeile mit Text, Quelle, Alter und den Aktionen des Grundes; Filter je Grund; Hinweis", () => {
    const html = renderToStaticMarkup(
      <ClarifyList rows={[row(), row({ id: "t2", reasonCode: "PERIOD_CLOSED", reasonText: "Monat geschlossen", actions: ["BOOK_NEXT_OPEN_MONTH", "RETRY"], source: { kind: "PAYMENT", number: "RE-2", day: "2026-03-05", amountCents: 500 } })]} counts={{ total: 2, pending: 0, byReason: { MANUAL_REQUIRED: 1, PERIOD_CLOSED: 1 } }} reason={null} accounts={accounts} enabled />,
    );
    expect(html).toContain("Vorerfassung, verbindlich ist die Buchführung der Kanzlei.");
    expect(html).toContain("Nicht automatisch buchbar, von Hand buchen");
    expect(html).toContain("RE-1");
    expect(html).toContain("04.03.2026");
    expect(html).toContain("119,00");
    expect(html).toContain("12 Tage");
    expect(html).toContain("Von Hand buchen");
    expect(html).toContain("Erledigen ohne Buchung");
    expect(html).toContain("Im nächsten offenen Monat buchen");
    expect(html).toContain("Alle erneut versuchen");
    expect(html).toContain("reason=PERIOD_CLOSED");
  });

  it("fehlende Zuordnung verweist auf die Kontenzuordnung statt Konto anzulegen; fehlendes Steuerkonto bietet Konto nachtragen", () => {
    const map = renderToStaticMarkup(<ClarifyList rows={[row({ reasonCode: "MISSING_MAPPING", actions: ["ADD_ACCOUNT", "RETRY"] })]} counts={{ total: 1, pending: 0, byReason: { MISSING_MAPPING: 1 } }} reason={null} accounts={accounts} enabled />);
    expect(map).toContain("Kontenzuordnung öffnen");
    expect(map).toContain("/einstellungen/datev");
    expect(map).not.toContain("Konto nachtragen");
    const tax = renderToStaticMarkup(<ClarifyList rows={[row({ reasonCode: "MISSING_TAX_ACCOUNT", actions: ["ADD_ACCOUNT", "RETRY"] })]} counts={{ total: 1, pending: 0, byReason: { MISSING_TAX_ACCOUNT: 1 } }} reason={null} accounts={accounts} systemGaps={[{ systemKey: "VAT_OUT_19", name: "Umsatzsteuer 19 %", kind: "TAX" }]} enabled />);
    expect(tax).toContain("Konto nachtragen");
    expect(tax).not.toContain("Kontenzuordnung öffnen");
  });

  it("Konto nachtragen, Kontenzuordnung und One-Stop-Shop bietet die Liste nur dem Inhaber an, sonst steht dort, wer hilft", () => {
    const view = (role: "INHABER" | "MITARBEIT", reasonCode: string, actions: ("ADD_ACCOUNT" | "SET_OSS" | "RETRY")[]) =>
      renderToStaticMarkup(
        <RoleProvider role={role}>
          <ClarifyList rows={[row({ reasonCode, actions })]} counts={{ total: 1, pending: 0, byReason: { [reasonCode]: 1 } }} reason={null} accounts={accounts} enabled />
        </RoleProvider>,
      );
    for (const [reason, action, text] of [["MISSING_TAX_ACCOUNT", "ADD_ACCOUNT", "Konto nachtragen"], ["MISSING_MAPPING", "ADD_ACCOUNT", "Kontenzuordnung öffnen"], ["OSS_START_MISSING", "SET_OSS", "#oss"]] as const) {
      expect(view("INHABER", reason, [action, "RETRY"])).toContain(text);
      const other = view("MITARBEIT", reason, [action, "RETRY"]);
      expect(other).not.toContain(text);
      expect(other).toContain("Das richtet der Inhaber ein.");
      expect(other).toContain("Erneut versuchen");
    }
  });

  it("offene Aufgabe ohne Aktion; leere Liste mit Hinweis; ausgeschaltet gesperrt", () => {
    const pending = renderToStaticMarkup(<ClarifyList rows={[row({ status: "PENDING", reasonCode: null, reasonText: null, hint: null, actions: [] })]} counts={{ total: 1, pending: 1, byReason: {} }} reason={null} accounts={accounts} enabled />);
    expect(pending).toContain("Wartet auf den nächsten Buchungslauf");
    expect(pending).not.toContain("Erneut versuchen");
    const empty = renderToStaticMarkup(<ClarifyList rows={[]} counts={{ total: 0, pending: 0, byReason: {} }} reason={null} accounts={accounts} enabled />);
    expect(empty).toContain("Nichts zu klären");
    const off = renderToStaticMarkup(<ClarifyList rows={[row()]} counts={{ total: 1, pending: 0, byReason: { MANUAL_REQUIRED: 1 } }} reason={null} accounts={accounts} enabled={false} />);
    expect(off).toContain("nicht eingeschaltet");
  });
});

describe("Perioden", () => {
  const base = { handedOver: false, handedOverDay: null, supplementOpen: false, reopenReason: null, openTasks: 0, blockedTasks: 0, unbookedDocuments: 0, openBankTransactions: 0, ignoredBankTransactions: 0, missingReceipts: 0, assetCandidates: 0 };
  it("Monate mit Status, offenen Aufgaben (Link Klären), ungebuchten Belegen, Aktionen je Zustand", () => {
    const html = renderToStaticMarkup(
      <PeriodTable
        year={2026}
        rows={[
          { ...base, year: 2026, month: 1, status: "CLOSED" },
          { ...base, year: 2026, month: 2, status: "CLOSED", handedOver: true, handedOverDay: "2026-03-05" },
          { ...base, year: 2026, month: 3, status: "OPEN", supplementOpen: true, reopenReason: "Beleg fehlte", openTasks: 2, blockedTasks: 1, unbookedDocuments: 4 },
          { ...base, year: 2026, month: 4, status: "OPEN" },
        ]}
        enabled
      />,
    );
    expect(html).toContain("Januar");
    expect(html).toContain("Geschlossen");
    expect(html).toContain("An Kanzlei übergeben");
    expect(html).toContain("05.03.2026");
    expect(html).toContain("Nachtrag offen");
    expect(html).toContain("/buchhaltung/klaeren");
    expect(html).toContain("4 ungebucht");
    expect(html).toContain("Wieder öffnen");
    expect(html).toContain("An Kanzlei übergeben</button>");
    expect(html).toContain("Schließen");
    expect(html).toContain("Vorerfassung, verbindlich ist die Buchführung der Kanzlei.");
  });
});

describe("Handbuchung", () => {
  const categories = [
    { key: "PRIVATENTNAHME", name: "Privatentnahme", direction: "PRIVATE", defaultTaxCode: null },
    { key: "PRIVATEINLAGE", name: "Privateinlage", direction: "PRIVATE", defaultTaxCode: null },
    { key: "BUEROBEDARF", name: "Bürobedarf", direction: "EXPENSE", defaultTaxCode: "VST19" },
  ];
  const accounts = [
    { number: 1000, name: "Kasse", kind: "MONEY" },
    { number: 1200, name: "Bank", kind: "MONEY" },
    { number: 4930, name: "Bürobedarf", kind: "EXPENSE" },
  ];
  it("Idempotenz-Id im versteckten Feld, Schnellwahl Privat, beide Modi, Hinweis", () => {
    const html = renderToStaticMarkup(<ManualEntryForm categories={categories} accounts={accounts} today="2026-05-10" initialKey="11111111-2222-3333-4444-555555555555" />);
    expect(html).toContain('type="hidden"');
    expect(html).toContain('value="11111111-2222-3333-4444-555555555555"');
    expect(html).toContain("Privatentnahme");
    expect(html).toContain("Privateinlage");
    expect(html).toContain("Kategorie");
    expect(html).toContain("Kontenpaar");
    expect(html).toContain('role="combobox"');
    expect(html).toContain("2026-05-10");
    expect(html).toContain("Vorerfassung, verbindlich ist die Buchführung der Kanzlei.");
  });

  it("Zeileneditor: Basisfeld nur bei Steuerschlüssel, Ausgleichsauswahl nur mit Optionen", () => {
    const rows = [{ account: "1400", side: "D" as const, amount: "119,00", taxCode: "" }, { account: "1776", side: "C" as const, amount: "19,00", taxCode: "UST19" }];
    const html = renderToStaticMarkup(<ManualLinesEditor rows={rows} onChange={() => {}} accounts={[{ number: 1776, name: "USt 19", systemKey: "VAT_OUT_19" }]} settleOptions={[{ id: "e1", label: "Rechnungsbuchung 3/2026" }]} />);
    expect(html).toContain("Bemessungsgrundlage Zeile 2");
    expect(html).not.toContain("Bemessungsgrundlage Zeile 1");
    expect(html).toContain("Pflicht bei Umsatzsteuerzeilen");
    expect(html).toContain("Rechnungsbuchung 3/2026");
    expect(renderToStaticMarkup(<ManualLinesEditor rows={rows} onChange={() => {}} accounts={[]} />)).not.toContain("Gleicht aus");
  });

  it("Zeileneditor zeigt die Summenprüfung", () => {
    const html = renderToStaticMarkup(<ManualLinesEditor rows={[{ account: "1400", side: "D", amount: "119,00", taxCode: "" }, { account: "8400", side: "C", amount: "100,00", taxCode: "UST19" }]} onChange={() => {}} accounts={[{ number: 1400, name: "Forderungen" }]} />);
    expect(html).toContain("Soll 119,00");
    expect(html).toContain("Haben 100,00");
    expect(html).toContain("Differenz 19,00");
    expect(html).toContain("Forderungen");
  });
});

function entry(over: Partial<JournalEntryView> = {}): JournalEntryView {
  return {
    id: "e1", fiscalYear: 2026, seq: 7, documentDate: new Date("2026-03-01T23:00:00.000Z"), bookingDate: new Date("2026-03-01T23:00:00.000Z"),
    text: "Handbuchung", origin: "MANUAL", originId: null, reversesEntryId: null, reversedById: null, reason: "Grund", actor: "u", contentSha256: "a".repeat(64),
    createdAt: new Date("2026-03-02T08:00:00.000Z"), totalCents: 5000,
    lines: [{ lineNo: 1, accountNumber: 1200, side: "D", amountCents: 5000, taxCode: null, vatKz: null, vatBaseCents: null }, { lineNo: 2, accountNumber: 1800, side: "C", amountCents: 5000, taxCode: null, vatKz: null, vatBaseCents: null }],
    ...over,
  } as JournalEntryView;
}

describe("Journal: Storno-Knopf", () => {
  it("nur bei erlaubter Herkunft", () => {
    const props = { accountNames: new Map<number, string>(), paymentInvoiceIds: new Map<string, string>() };
    expect(renderToStaticMarkup(<JournalTable entries={[entry()]} {...props} reversibleIds={new Set(["e1"])} />)).toContain("Gegenbuchen");
    expect(renderToStaticMarkup(<JournalTable entries={[entry({ origin: "INVOICE", originId: "i1" })]} {...props} reversibleIds={new Set()} />)).not.toContain("Gegenbuchen");
    expect(renderToStaticMarkup(<JournalTable entries={[entry({ reversedById: "e2" })]} {...props} reversibleIds={new Set(["e1"])} />)).not.toContain("Gegenbuchen");
    expect(renderToStaticMarkup(<JournalTable entries={[entry()]} {...props} />)).not.toContain("Gegenbuchen");
  });
});

describe("Zeitnähe", () => {
  const view = (over: Partial<TimelinessView> = {}): TimelinessView => ({
    enabled: true,
    days: 10,
    unbookedDocuments: { count: 3, oldest: [{ id: "a", date: new Date("2026-03-01T10:00:00.000Z"), amountCents: 11900 }] },
    openTasks: { count: 1, oldest: [{ id: "b", date: new Date("2026-03-02T10:00:00.000Z"), amountCents: null }] },
    openBankTransactions: { count: 0, oldest: [] },
    bankDays: 10,
    cashNotCurrent: [],
    negativeCashDays: { count: 0, books: [] },
    ...over,
  });
  it("Zahlen und ältester Eintrag, Links; ohne Befund oder ausgeschaltet nichts", () => {
    const html = renderToStaticMarkup(<TimelinessCard view={view()} />);
    expect(html).toContain("3 Belege");
    expect(html).toContain("1 Buchungsaufgabe");
    expect(html).toContain("10 Tage");
    expect(html).toContain("01.03.2026");
    expect(html).toContain("119,00");
    expect(html).toContain("/eingang");
    expect(html).toContain("/buchhaltung/klaeren");
    expect(html).toContain("keine Sperre");
    expect(renderToStaticMarkup(<TimelinessCard view={view({ unbookedDocuments: { count: 0, oldest: [] }, openTasks: { count: 0, oldest: [] } })} />)).toBe("");
    expect(renderToStaticMarkup(<TimelinessCard view={view({ enabled: false })} />)).toBe("");
  });
});

describe("Final-Fix FC", () => {
  it("Konto nachtragen: bei unbekanntem Konto nie Systemkonten, nur bei fehlendem Steuerkonto", () => {
    const gaps = [{ systemKey: "INPUT_VAT_IGE_19", name: "Vorsteuer ig. Erwerb 19 %" }];
    expect(ui.systemGapsForReason("UNKNOWN_ACCOUNT", gaps)).toEqual([]);
    expect(ui.systemGapsForReason("MISSING_TAX_ACCOUNT", gaps)).toEqual(gaps);
    expect(ui.systemGapsForReason(null, gaps)).toEqual([]);
  });

  it("Bemessungsgrundlage nur bei Umsatzsteuer- und Erlöszeilen; an Vorsteuer/Aufwand abgelehnt", () => {
    expect(ui.allowsVatBase({ systemKey: "VAT_OUT_19", kind: "TAX" })).toBe(true);
    expect(ui.allowsVatBase({ systemKey: "VAT_OUT_NOT_DUE_19", kind: "TAX" })).toBe(false);
    expect(ui.allowsVatBase({ systemKey: null, kind: "REVENUE" })).toBe(true);
    expect(ui.allowsVatBase({ systemKey: "INPUT_VAT_19", kind: "TAX" })).toBe(false);
    expect(ui.allowsVatBase({ systemKey: null, kind: "EXPENSE" })).toBe(false);
    const r = ui.buildResolveLines([{ account: "4930", side: "D", amount: "119,00", taxCode: "VST19", base: "100,00" }], [{ number: 4930, systemKey: null, kind: "EXPENSE" }]);
    expect(r.ok).toBe(false);
  });

  it("eine Steuerschlüssel-Tabelle; § 13b ohne Drittland-Text", async () => {
    const inc = await import("@/components/incoming/incoming-accounting-ui");
    expect(inc.taxCodeLabel("VST0")).toBe(ui.TAX_CODE_LABEL.VST0);
    expect(inc.taxCodeLabel("XYZ")).toBe("XYZ");
    expect(inc.taxCodeLabel("RC13B_OTHER")).toBe("Steuerschuldnerschaft des Leistungsempfängers (§ 13b)");
    expect(inc.taxCodeLabel("RC13B_OTHER")).not.toContain("Drittland");
  });
});

