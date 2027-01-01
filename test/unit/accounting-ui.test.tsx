/** Buchhaltungs-Oberfläche: reine Hilfen, Assistent (Schritt 1), Journalansicht, Warnkopf, Statuskarte. */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { JournalEntryView } from "@/domain/accounting/journal/read";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/actions/accounting", () => ({
  previewAccountingSetupAction: async () => ({ ok: false, error: "x" }),
  completeAccountingSetupAction: async () => ({ ok: false, error: "x" }),
  setAccountingEnabledAction: async () => ({ ok: false, error: "x" }),
  createYearLikeLastAction: async () => ({ ok: false, error: "x" }),
  setTaxationAction: async () => ({ ok: false, error: "x" }),
  confirmFiscalYearCompleteAction: async () => ({ ok: false, error: "x" }),
  runPostingNowAction: async () => ({ ok: false, error: "x" }),
  runBackfillAction: async () => ({ ok: false, error: "x" }),
}));

const ui = await import("@/components/accounting/accounting-ui");
const { SetupWizard } = await import("@/components/accounting/SetupWizard");
const { AccountingSettingsPanel } = await import("@/components/accounting/AccountingSettingsPanel");
const { JournalTable, PartialYearWarnings } = await import("@/components/accounting/JournalTable");
const { PostingStatusCard } = await import("@/components/accounting/PostingStatusCard");

function entry(over: Partial<JournalEntryView> = {}): JournalEntryView {
  return {
    id: "e1",
    fiscalYear: 2026,
    seq: 7,
    documentDate: new Date("2026-03-01T23:00:00.000Z"),
    bookingDate: new Date("2026-03-01T23:00:00.000Z"),
    text: "Rechnung RE-1",
    origin: "INVOICE",
    originId: "inv1",
    reversesEntryId: null,
    reversedById: null,
    reason: null,
    actor: "system",
    contentSha256: "a".repeat(64),
    createdAt: new Date("2026-03-02T08:00:00.000Z"),
    totalCents: 11900,
    lines: [
      { lineNo: 1, accountNumber: 1400, side: "D", amountCents: 11900, taxCode: null, vatKz: null, vatBaseCents: null, categoryKey: null, euerKey: null, deductibleBasisPoints: 10000, settlesEntryId: null, customerId: null, text: null },
      { lineNo: 2, accountNumber: 8400, side: "C", amountCents: 10000, taxCode: "UST19", vatKz: "81", vatBaseCents: 10000, categoryKey: null, euerKey: null, deductibleBasisPoints: 10000, settlesEntryId: null, customerId: null, text: null },
      { lineNo: 3, accountNumber: 1776, side: "C", amountCents: 1900, taxCode: null, vatKz: null, vatBaseCents: null, categoryKey: null, euerKey: null, deductibleBasisPoints: 10000, settlesEntryId: null, customerId: null, text: null },
    ],
    ...over,
  };
}

describe("accounting-ui Hilfen", () => {
  it("Texte: Hinweis Vorerfassung und gesperrtes Einschalten", () => {
    expect(ui.ACCOUNTING_DISCLAIMER).toContain("Vorerfassung, verbindlich ist die Buchführung der Kanzlei");
    expect(ui.ENABLE_LOCKED_TEXT).toContain("hat das Einschalten der Buchhaltung gesperrt");
  });
  it("Herkunftslink: Rechnung direkt, Zahlung über Rechnung, sonst keiner", () => {
    const pay = new Map([["p1", "inv9"]]);
    expect(ui.originHref("INVOICE", "inv1", pay)).toBe("/rechnungen/inv1");
    expect(ui.originHref("PAYMENT", "p1", pay)).toBe("/rechnungen/inv9");
    expect(ui.originHref("TAX_TRANSFER", "p1", pay)).toBe("/rechnungen/inv9");
    expect(ui.originHref("PAYMENT", "unbekannt", pay)).toBeNull();
    expect(ui.originHref("MANUAL", null, pay)).toBeNull();
  });
  it("Betragseingabe: deutsche Schreibweise, mehrdeutig/negativ abgelehnt", () => {
    expect(ui.parseEuroInput("1.234,56")).toBe(123456);
    expect(ui.parseEuroInput("10")).toBe(1000);
    expect(ui.parseEuroInput("1.234")).toBeNull();
    expect(ui.parseEuroInput("-5")).toBeNull();
    expect(ui.parseEuroInput("")).toBeNull();
  });
  it("buildSetupInput: Pflichtwahl Versteuerung, Teiljahr, Konten, Anfangsbestand", () => {
    const gaps = { system: [{ systemKey: "TRANSIT", name: "Geldtransit", kind: "ASSET" as const }], optional: [], datev: [{ number: 4400, kind: "REVENUE" as const }] };
    const base: import("@/components/accounting/accounting-ui").WizardState = {
      chart: "SKR03",
      start: "2026-09-18",
      years: { 2026: { taxation: "", completeness: "COMPLETE" } },
      vatPeriod: "QUARTER",
      permanentExtension: false,
      creditorMode: "COLLECTIVE",
      accounts: {},
      openings: [{ account: "1200", side: "D", amount: "1.000,00" }, { account: "", side: "D", amount: "" }],
    };
    expect(ui.buildSetupInput(base, gaps, 2026)).toMatchObject({ ok: false, error: expect.stringContaining("Versteuerung") });
    const withTax = { ...base, years: { 2026: { taxation: "IST" as const, completeness: "COMPLETE" as const } } };
    expect(ui.buildSetupInput(withTax, gaps, 2026)).toMatchObject({ ok: false, error: expect.stringContaining("Geldtransit") });
    const full = { ...withTax, accounts: { [ui.sysKey("TRANSIT")]: { number: "1590", name: "Geldtransit" }, [ui.datevKey(4400)]: { number: "4400", name: "Erlöse" } } };
    const r = ui.buildSetupInput(full, gaps, 2026);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.input.years).toEqual([{ year: 2026, taxation: "IST", completeness: "PARTIAL" }]);
      expect(r.input.missingAccounts).toEqual([
        { systemKey: "TRANSIT", number: 1590, name: "Geldtransit" },
        { number: 4400, name: "Erlöse", kind: "REVENUE" },
      ]);
      expect(r.input.openingBalances).toEqual([{ accountNumber: 1200, cents: 100000, side: "D" }]);
    }
    expect(ui.buildSetupInput({ ...full, openings: [{ account: "1200", side: "D", amount: "abc" }] }, gaps, 2026)).toMatchObject({ ok: false });
  });
});

describe("Assistent und Einstellungen", () => {
  it("zeigt den Assistenten mit Hinweis, Schritten und gesperrtem Rahmen aus DATEV", () => {
    const html = renderToStaticMarkup(<SetupWizard datevChart="SKR04" currentYear={2026} today="2026-11-30" />);
    expect(html).toContain("Vorerfassung, verbindlich ist die Buchführung der Kanzlei");
    for (const s of ["Kontenrahmen", "Beginn und Geschäftsjahre", "Umsatzsteuer", "Pflichtkonten", "Anfangsbestände", "Zusammenfassung"]) expect(html).toContain(s);
    expect(html).toContain("aus den DATEV-Einstellungen übernommen");
    expect(html).toContain("Weiter");
  });

  const view = {
    setUp: true, enabled: false, chart: "SKR03" as const, bookkeepingStart: "2026-09-18", firstBookingDay: null as string | null, vatPeriod: "QUARTER" as const, permanentExtension: false,
    creditorMode: "COLLECTIVE" as const,
    years: [{ year: 2026, taxation: "SOLL" as const, completeness: "PARTIAL" as const, completenessConfirmedAt: null, completenessReason: null, taxationLocked: false }],
    missingAccountCount: 0, tasks: { PENDING: 0, POSTED: 0, BLOCKED: 0, SKIPPED: 0 }, canEnable: false, canEnableReason: "ENABLE_LOCKED" as const,
    suggestion: { year: 2027, taxation: "SOLL" as const }, datevChart: "SKR03" as const,
  };
  it("Beginn änderbar, solange vor der ersten Buchung noch Platz ist", () => {
    expect(renderToStaticMarkup(<AccountingSettingsPanel initial={view} />)).toMatch(/18\.09\.2026<button[^>]*>Ändern/);
    expect(renderToStaticMarkup(<AccountingSettingsPanel initial={{ ...view, firstBookingDay: "2026-09-20" }} />)).toContain("Ändern");
    expect(renderToStaticMarkup(<AccountingSettingsPanel initial={{ ...view, firstBookingDay: "2026-09-18", years: view.years.map((y) => ({ ...y, taxationLocked: true })) }} />)).not.toContain("Ändern");
  });

  it("Nach der Einrichtung lässt sich der Schalter ohne DATEV-Bestätigung bedienen", () => {
    const html = renderToStaticMarkup(<AccountingSettingsPanel initial={{ ...view, canEnable: true, canEnableReason: null }} />);
    expect(html).toContain('role="switch"');
    expect(html).not.toMatch(/role="switch"[^>]* disabled=""/);
    expect(html).not.toContain("Erst die DATEV");
  });

  it("Schalter gesperrt mit Sperrtext, Knopf Bestand aufbauen gesperrt, Folgejahr anlegbar", () => {
    const html = renderToStaticMarkup(<AccountingSettingsPanel initial={view} />);
    expect(html).toContain("hat das Einschalten der Buchhaltung gesperrt");
    expect(html).toMatch(/role="switch"[^>]* disabled=""/);
    expect(html).toContain("Bestand aufbauen");
    expect(html).toContain("2027 anlegen, alles wie 2026");
    expect(html).toContain("Als vollständig bestätigen");
    expect(html).toContain("18.09.2026");
  });
});

describe("Journal", () => {
  it("listet Buchung mit Nummer, Datum (Berliner Tag), Herkunft, Link, Betrag und Zeilen; ohne Bearbeitung", () => {
    const html = renderToStaticMarkup(<JournalTable entries={[entry()]} accountNames={new Map([[1400, "Forderungen"]])} paymentInvoiceIds={new Map()} />);
    expect(html).toContain("7/2026");
    expect(html).toContain("02.03.2026");
    expect(html).toContain("Rechnung RE-1");
    expect(html).toContain('href="/rechnungen/inv1"');
    expect(html).toContain("119,00");
    expect(html).toContain("Forderungen");
    expect(html).toContain("Soll");
    expect(html).toContain("Haben");
    expect(html).toContain("UST19 (Kz 81)");
    expect(html).not.toMatch(/<form|<input|<button/);
  });
  it("Storno und storniert werden markiert; leere Liste zeigt Hinweis", () => {
    expect(renderToStaticMarkup(<JournalTable entries={[entry({ reversesEntryId: "x" })]} accountNames={new Map()} paymentInvoiceIds={new Map()} />)).toContain("Storno");
    expect(renderToStaticMarkup(<JournalTable entries={[]} accountNames={new Map()} paymentInvoiceIds={new Map()} />)).toContain("Keine Buchungen");
  });
  it("PARTIAL-Jahr: Warnkopf unvollständig", () => {
    const html = renderToStaticMarkup(<PartialYearWarnings years={[2026]} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Das Jahr 2026 ist unvollständig");
    expect(renderToStaticMarkup(<PartialYearWarnings years={[]} />)).toBe("");
  });
  it("Statuskarte: Zähler, blockierter Grund, Knopf nur bei eingeschalteter Buchhaltung", () => {
    const blockedTasks = [{ id: "t1", origin: "INVOICE", reasonText: "Kontenzuordnung fehlt", attempts: 2 }];
    const on = renderToStaticMarkup(<PostingStatusCard enabled pending={3} blocked={1} blockedTasks={blockedTasks} />);
    expect(on).toContain("Jetzt buchen");
    expect(on).toContain("Kontenzuordnung fehlt");
    expect(on).not.toMatch(/ disabled=""[^>]*>Jetzt buchen/);
    const off = renderToStaticMarkup(<PostingStatusCard enabled={false} pending={0} blocked={0} blockedTasks={[]} />);
    expect(off).toMatch(/disabled=""[^>]*>Jetzt buchen/);
    expect(off).toContain("ausgeschaltet");
  });
});
