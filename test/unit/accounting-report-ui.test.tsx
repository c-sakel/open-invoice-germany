/**
 * Oberfläche Auswertungen (rein, ohne Datenbank): Texte, Eingabe der Meldung (Formularjahr nur bei USt-VA und EÜR),
 * Zeitraum-Vorbelegung, Komponenten mit festen Daten (ZM-CSV bei Klärposten gesperrt, ungeprüft-Markierung, Aufriss,
 * Abweichung, Bestätigungsdialog mit Hash im versteckten Feld, Periodenhinweis Anlagenkäufe).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { EuerReport } from "@/domain/accounting/report/euer/report";
import type { VatReturnReport } from "@/domain/accounting/report/vat/report";
import type { ZmReport } from "@/domain/accounting/report/zm/report";
import type { ReportDeviation } from "@/domain/accounting/report/snapshot";
import { buildMarkInput, defaultPeriod, eur, euroWhole, journalHref, periodKeyFor, periodLabel, periodsOf } from "@/components/accounting/report/report-ui";
import { reportErrorMessage } from "@/components/accounting/report/report-core";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }), usePathname: () => "/buchhaltung/auswertungen" }));
vi.mock("@/app/actions/accounting-report", () => ({ markReportSubmittedAction: vi.fn(), decideTenDayAction: vi.fn() }));
vi.mock("@/app/actions/accounting", () => ({ closePeriodAction: vi.fn(), handOverPeriodAction: vi.fn(), reopenPeriodAction: vi.fn() }));

const { EuerTable } = await import("@/components/accounting/report/EuerTable");
const { VatReturnTable } = await import("@/components/accounting/report/VatReturnTable");
const { ZmTable } = await import("@/components/accounting/report/ZmTable");
const { DeviationTable } = await import("@/components/accounting/report/DeviationTable");
const { SnapshotPanel } = await import("@/components/accounting/report/SnapshotPanel");
const { TenDayList } = await import("@/components/accounting/report/TenDayList");
const { PeriodTable } = await import("@/components/accounting/PeriodTable");
const { ReportHeader } = await import("@/components/accounting/report/ReportHeader");

const HASH = "ab".repeat(32);

describe("Texte und Eingabe", () => {
  it("Fehlertexte: SNAPSHOT_STATE je Grund fest, Formularjahr verständlich, unbekannter Grund allgemein", () => {
    expect(reportErrorMessage("SNAPSHOT_STATE", ["PERIOD_NOT_ENDED"])).toBe("Der Zeitraum ist noch nicht abgelaufen; die Meldung kann erst danach als übermittelt markiert werden.");
    expect(reportErrorMessage("SNAPSHOT_STATE", ["CLARIFY"])).toBe("Die Meldung hat Klärposten; bitte zuerst klären.");
    expect(reportErrorMessage("SNAPSHOT_STATE", ["NOTHING_TO_REPORT"])).toBe("Für diesen Zeitraum ist nichts anzumelden.");
    expect(reportErrorMessage("SNAPSHOT_STATE", ["PERIOD_BEFORE_START"])).toBe("Der Zeitraum liegt vollständig vor dem Beginn der Buchführung.");
    expect(reportErrorMessage("SNAPSHOT_STATE", ["geheim: Kunde Müller"])).toBe("Die Meldung kann in diesem Zustand nicht als übermittelt markiert werden.");
    expect(reportErrorMessage("FORM_YEAR_MISSING")).toMatch(/Formularjahr.*Formulartabelle.*2026/);
    expect(reportErrorMessage("PREVIEW_CHANGED")).toMatch(/neu laden/);
  });

  it("Meldung: Formularjahr nur bei USt-VA und EÜR, Zeitraumschlüssel je Art, Bestätigung immer", () => {
    const base = { year: 2026, formYear: 2026, valuesSha256: HASH, idempotencyKey: "key-12345678" };
    expect(buildMarkInput({ ...base, kind: "EUER", period: null })).toEqual({ kind: "EUER", year: 2026, periodKey: "YEAR", formYear: 2026, valuesSha256: HASH, confirm: true, idempotencyKey: "key-12345678" });
    expect(buildMarkInput({ ...base, kind: "USTVA", period: "Q1" })).toMatchObject({ periodKey: "Q1", formYear: 2026, confirm: true });
    expect(buildMarkInput({ ...base, kind: "ZM", period: "03" })).not.toHaveProperty("formYear");
    expect(buildMarkInput({ ...base, kind: "SVZ", period: null })).toMatchObject({ periodKey: "SVZ" });
    expect(buildMarkInput({ ...base, kind: "SVZ", period: null })).not.toHaveProperty("formYear");
    expect(buildMarkInput({ ...base, kind: "EUER", period: null, formYear: null })).not.toHaveProperty("formYear");
    expect(periodKeyFor("USTVA", "07")).toBe("07");
  });

  it("Zeiträume und Vorbelegung", () => {
    expect(periodsOf("QUARTER")).toEqual(["Q1", "Q2", "Q3", "Q4"]);
    expect(periodsOf("MONTH")).toHaveLength(12);
    expect(defaultPeriod("MONTH", 2026, { year: 2026, month: 5 })).toBe("04");
    expect(defaultPeriod("QUARTER", 2026, { year: 2026, month: 5 })).toBe("Q1");
    expect(defaultPeriod("QUARTER", 2026, { year: 2026, month: 2 })).toBe("Q1");
    expect(defaultPeriod("MONTH", 2025, { year: 2026, month: 5 })).toBe("12");
    expect(defaultPeriod("QUARTER", 2027, { year: 2026, month: 5 })).toBe("Q1");
    expect(periodLabel("Q2")).toBe("2. Quartal");
    expect(periodLabel("03")).toBe("März");
    expect(journalHref("2026-03-15")).toBe("/buchhaltung/journal?year=2026&month=3");
  });

  it("Beträge: Cent mit zwei Stellen, volle Euro ohne Cent", () => {
    expect(eur(123456).replace(/\s/g, " ")).toBe("1.234,56 €");
    expect(euroWhole(1234).replace(/\s/g, " ")).toBe("1.234 €");
    expect(eur(-5)).toContain("0,05");
  });
});

function euerReport(over: Partial<EuerReport> = {}): EuerReport {
  return {
    year: 2026,
    formYear: 2026,
    formAvailable: true,
    header: { disclaimer: "Vorerfassung, verbindlich ist die Buchführung der Kanzlei", partialWarning: null, partial: false, complete: true, formYear: 2026, formAvailable: true, taxation: "SOLL", rounding: { mode: "CENT", verified: true, note: "n" } },
    lines: [
      {
        lineKey: "Z24:ABZ",
        kind: "LINE",
        line: 24,
        column: "ABZ",
        kz: 280,
        text: "Bürobedarf",
        section: "BA",
        verified: false,
        basis: "Klassifikation, durch die Kanzlei zu bestätigen",
        euerKey: null,
        amountCents: -11_900,
        formCents: 11_900,
        breakdown: [
          { entryId: "e1", journalNumber: "2026-7", bookingDate: "2026-03-10", origin: "BANK", originId: null, settledEntryId: null, settled: null, lineIds: [], categoryKey: "BUEROBEDARF", euerKey: null, amountCents: -11_900, source: "DIRECT", redistributed: false, yearShifted: false },
        ],
      },
    ],
    totals: { incomeCents: 0, expensesCents: 11_900, notDeductibleCents: 0, surplusCents: -11_900, withdrawalsCents: 0, depositsCents: 0 },
    neutral: { amountCents: 0, breakdown: [] },
    clarifications: [],
    notices: [],
    complete: true,
    values: {},
    valuesSha256: HASH,
    ...over,
  };
}

describe("EÜR", () => {
  it("Zeile mit Kennzahl, Betrag, ungeprüft-Markierung, Basis und Aufriss mit Link zur Buchung", () => {
    const html = renderToStaticMarkup(<EuerTable report={euerReport()} />);
    expect(html).toContain("Bürobedarf");
    expect(html).toContain("280");
    expect(html).toContain("ungeprüft");
    expect(html).toContain("Klassifikation, durch die Kanzlei zu bestätigen");
    expect(html).toContain("Aufriss (1)");
    expect(html).toContain('href="/buchhaltung/journal?year=2026&amp;month=3"');
    expect(html).toContain("2026-7");
    expect(html).toContain("Überschuss");
  });

  it("Klärposten mit Aufriss; ohne Formulartabelle nur Werte je Schlüssel", () => {
    const withClarify = euerReport({
      complete: false,
      clarifications: [{ code: "OVERPAID", text: "Zahlung übersteigt den offenen Posten der ausgeglichenen Buchung", amountCents: 500, count: 1, breakdown: euerReport().lines[0]?.breakdown ?? [] }],
    });
    const html = renderToStaticMarkup(<EuerTable report={withClarify} />);
    expect(html).toContain("Klärposten");
    expect(html).toContain('data-clarify="OVERPAID"');
    const keys = euerReport({
      formAvailable: false,
      lines: [{ lineKey: "S:BA_BUERO", kind: "KEY", line: null, column: null, kz: null, text: null, section: null, verified: null, basis: null, euerKey: "BA_BUERO", amountCents: -100, formCents: null, breakdown: [] }],
      totals: { incomeCents: 0, expensesCents: 0, notDeductibleCents: 0, surplusCents: null, withdrawalsCents: 0, depositsCents: 0 },
    });
    const h2 = renderToStaticMarkup(<EuerTable report={keys} />);
    expect(h2).toContain("Werte je EÜR-Schlüssel");
    expect(h2).toContain("BA_BUERO");
    expect(h2).not.toContain("Ergebnis");
  });
});

describe("Kopf", () => {
  it("Vorerfassungshinweis, PARTIAL-Warnkopf, Unvollständig-Hinweis, Hinweise", () => {
    const html = renderToStaticMarkup(
      <ReportHeader title="Anlage EÜR 2026" disclaimer="Vorerfassung, verbindlich ist die Buchführung der Kanzlei" partialWarning="unvollständig, nicht zur Abgabe" meta="Berichtsjahr 2026" complete={false} notices={[{ code: "TEN_DAY_OPEN", text: "Bitte prüfen" }]} />,
    );
    expect(html).toContain("Vorerfassung, verbindlich ist die Buchführung der Kanzlei");
    expect(html).toContain("unvollständig, nicht zur Abgabe");
    expect(html).toContain("offene Klärposten");
    expect(html).toContain('data-notice="TEN_DAY_OPEN"');
    expect(html).toContain("Drucken");
  });
});

function vatReport(over: Partial<VatReturnReport> = {}): VatReturnReport {
  return {
    year: 2026,
    period: "Q1",
    formYear: 2026,
    vatPeriod: "QUARTER",
    permanentExtension: false,
    taxation: "SOLL",
    partial: false,
    header: { disclaimer: "Vorerfassung, verbindlich ist die Buchführung der Kanzlei", partialWarning: null },
    from: "2026-01-01",
    to: "2026-03-31",
    due: "2026-04-10",
    dueNote: "Landesfeiertage nicht berücksichtigt",
    kz: [],
    lines: [
      { line: 11, kind: "BASE_TAX", kz: 81, taxKz: null, text: "Umsätze 19 %", heading: "Steuerpflichtige Umsätze", baseCents: 100_050, baseEuro: 1000, taxCents: 19_010, notReported: false, note: null, verified: true },
      { line: 23, kind: "BASE", kz: 48, taxKz: null, text: "Umsätze nach § 19", heading: "Steuerpflichtige Umsätze", baseCents: null, baseEuro: null, taxCents: null, notReported: true, note: null, verified: false },
    ],
    kz39Cents: 0,
    kz83Cents: 19_010,
    rounding: { base: "TRUNCATE", verified: false, note: "n" },
    notices: [{ code: "INVOICE_AFTER_FOLLOWING_MONTH", text: "Rechnung nach dem Folgemonat", kz: 41, invoiceNumber: "RE-1", targetPeriod: "2026-Q1" }],
    clarifications: [{ code: "KZ_NOT_IN_FORM", text: "Kennzahl nicht in der Formulartabelle, Buchung prüfen", kz: 99, journalEntryId: "j1" }],
    complete: false,
    values: {},
    valuesSha256: HASH,
    ...over,
  };
}

describe("USt-VA", () => {
  it("Formularwert in vollen Euro mit Cent darunter, Steuer in Cent, Fälligkeit, Kz 39/83, ungeprüft, nicht ausgewiesen", () => {
    const html = renderToStaticMarkup(<VatReturnTable report={vatReport()} />);
    expect(html).toContain("1.000 €");
    expect(html.replace(/ /g, " ")).toContain("(1.000,50 €)");
    expect(html.replace(/ /g, " ")).toContain("190,10 €");
    expect(html).toContain("10.04.2026");
    expect(html).toContain('data-kz="39"');
    expect(html).toContain('data-kz="83"');
    expect(html).toContain("Steuerpflichtige Umsätze");
    expect(html).toContain("ungeprüft");
    expect(html).toContain("nicht ausgewiesen");
    expect(html).toContain("zu melden in 2026-Q1");
    expect(html).toContain('data-clarify="KZ_NOT_IN_FORM"');
  });

  it("Klärposten-Link zeigt auf den ganzen Zeitraum (Quartal = ganzes Jahr, Monat = der Monat)", () => {
    expect(renderToStaticMarkup(<VatReturnTable report={vatReport()} />)).toContain('href="/buchhaltung/journal?year=2026"');
    expect(renderToStaticMarkup(<VatReturnTable report={vatReport({ period: "02", vatPeriod: "MONTH" })} />)).toContain('href="/buchhaltung/journal?year=2026&amp;month=2"');
  });

  it("ohne Formulartabelle: Summen je Kennzahl, Kz 39/83 entfallen", () => {
    const html = renderToStaticMarkup(<VatReturnTable report={vatReport({ lines: [], kz: [{ kz: 81, baseCents: 1000, taxCents: 190 }], kz39Cents: null, kz83Cents: null })} />);
    expect(html).toContain("Summen je Kennzahl");
    expect(html).not.toContain('data-kz="83"');
  });
});

function zmReport(over: Partial<ZmReport> = {}): ZmReport {
  return {
    year: 2026,
    period: "Q1",
    zmPeriod: "QUARTER",
    from: new Date("2025-12-31T23:00:00.000Z"),
    to: new Date("2026-03-31T22:00:00.000Z"),
    due: new Date("2026-04-25T00:00:00.000Z"),
    complete: true,
    smallBusiness: false,
    rounding: { mode: "TRUNCATE", verified: false },
    rows: [{ vatId: "FR12345678901", countryCode: "FR", kind: "L", cents: 100_050, euro: 1000 }],
    clarify: [],
    warnings: [],
    notices: [{ code: "SERVICE_DATE_MISSING", invoiceNumber: "RE-2" }],
    values: {},
    valuesSha256: HASH,
    ...over,
  };
}

describe("ZM", () => {
  it("Zeilen in vollen Euro, Rundungshinweis (nicht belegt), Hinweise je Rechnung, CSV-Link", () => {
    const html = renderToStaticMarkup(<ZmTable report={zmReport()} csvHref="/x/csv?year=2026&period=Q1" csvBlockedText={null} />);
    expect(html).toContain("FR12345678901");
    expect(html).toContain("1.000 €");
    expect(html).toContain('data-notice="ROUNDING_UNVERIFIED"');
    expect(html).toContain("Zeitpunkt der Ausführung der sonstigen Leistung fehlt");
    expect(html).toContain("Rechnung RE-2");
    expect(html).toContain('href="/x/csv?year=2026&amp;period=Q1"');
    expect(html).toContain('href="/x/csv?year=2026&amp;period=Q1&amp;ansicht=pruef"');
    const sHtml = renderToStaticMarkup(<ZmTable report={zmReport({ rows: [{ vatId: "FR12345678901", countryCode: "FR", kind: "S", cents: 100_050, euro: 1000 }] })} csvHref="/x/csv?year=2026&period=Q1" csvBlockedText={null} />);
    expect(sHtml).toContain("§ 3a Abs. 2 UStG");
    expect(sHtml).not.toContain("§ 18b");
    expect(html).not.toContain("data-csv-blocked");
    expect(html).toContain("25.04.2026");
  });

  it("Klärposten sperren den CSV-Knopf (kein Link, deaktiviert, fester Text)", () => {
    const html = renderToStaticMarkup(
      <ZmTable
        report={zmReport({ clarify: [{ code: "ZM_VAT_ID_MISSING", reason: "MISSING", kind: "L", cents: 500, invoiceNumber: "RE-3" }] })}
        csvHref="/x/csv?year=2026&period=Q1"
        csvBlockedText="Gesperrt: Es gibt Klärposten (fehlende oder ungültige USt-IdNr.). Bitte zuerst klären."
      />,
    );
    expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*>CSV für das BZSt-Portal herunterladen/);
    expect(html).not.toMatch(/<a[^>]*>CSV für das BZSt-Portal herunterladen/);
    expect(html).toContain("data-csv-blocked");
    expect(html).toContain("USt-IdNr. des Kunden fehlt");
    expect(html).toContain("Rechnung RE-3");
  });

  it("Monatswarnung als Warnung mit Fälligkeit", () => {
    const html = renderToStaticMarkup(
      <ZmTable report={zmReport({ warnings: [{ code: "ZM_MONTHLY_REQUIRED", reason: "CURRENT_QUARTER", month: 2, priorYear: null, priorQuarter: null, due: new Date("2026-03-25T00:00:00.000Z") }] })} csvHref="/x" csvBlockedText={null} />,
    );
    expect(html).toContain('data-warning="CURRENT_QUARTER"');
    expect(html).toContain("25.03.2026");
  });
});

function deviation(over: Partial<ReportDeviation> = {}): ReportDeviation {
  return {
    kind: "USTVA",
    year: 2026,
    periodKey: "Q1",
    snapshot: { id: "s1", kind: "USTVA", year: 2026, periodKey: "Q1", formVersion: "2026", values: {}, valuesSha256: HASH, sourceSha256: HASH, partial: false, corrected: false, supersedesId: null, supersededById: null, note: null, createdBy: "u", createdAt: "2026-04-01T08:00:00.000Z" },
    current: { values: {}, valuesSha256: HASH, sourceSha256: HASH, partial: false, formVersion: "2026", blocked: false, blockReason: null },
    sourceChanged: true,
    stateChanged: false,
    correctionNeeded: true,
    notice: { code: "CORRECTION_NEEDED", text: "berichtigte Meldung nötig" },
    differences: [
      { key: "Z11.Kz81", snapshotCents: 100_000, currentCents: 120_050, diffCents: 20_050, unit: "EURO", formDiff: 200, affectsForm: true, line: 11, column: null, kz: 81, vatId: null, zmKind: null, euerKey: null, clarification: null },
      { key: "Z11.Steuer", snapshotCents: 1900, currentCents: 1905, diffCents: 5, unit: "CENT", formDiff: 5, affectsForm: true, line: 11, column: "Steuer", kz: null, vatId: null, zmKind: null, euerKey: null, clarification: null },
    ],
    ...over,
  };
}

describe("Abweichung", () => {
  it("berichtigte Meldung nötig, je Wert Zeile/Kz und Differenz im Vordruck (Euro bzw. Cent)", () => {
    const html = renderToStaticMarkup(<DeviationTable deviation={deviation()} />);
    expect(html).toContain("data-correction-needed");
    expect(html).toContain("berichtigte Meldung nötig");
    expect(html).toContain("Zeile 11, Kz 81");
    expect(html).toContain("Zeile 11, Steuer");
    expect(html.replace(/ /g, " ")).toContain("200 €");
  });

  it("nur Cent ohne Vordruckwirkung: Hinweis statt Berichtigung", () => {
    const d = deviation({
      correctionNeeded: false,
      notice: { code: "CENT_ONLY", text: "Centabweichung ohne Auswirkung auf den Vordruck" },
      differences: [{ key: "Z11.Kz81", snapshotCents: 100_000, currentCents: 100_050, diffCents: 50, unit: "EURO", formDiff: 0, affectsForm: false, line: 11, column: null, kz: 81, vatId: null, zmKind: null, euerKey: null, clarification: null }],
    });
    const html = renderToStaticMarkup(<DeviationTable deviation={d} />);
    expect(html).not.toContain("data-correction-needed");
    expect(html).toContain("data-cent-only");
    expect(html).toContain("ohne Wirkung");
  });

  it("ohne Meldung nichts", () => {
    expect(renderToStaticMarkup(<DeviationTable deviation={deviation({ snapshot: null })} />)).toBe("");
  });
});

describe("Meldung festhalten", () => {
  const base = { kind: "USTVA" as const, year: 2026, period: "Q1", formYear: 2026, valuesSha256: HASH, enabled: true, correctionNeeded: false, snapshots: [] };

  it("markierbar ohne Sperrtext", () => {
    const html = renderToStaticMarkup(<SnapshotPanel {...base} blockText={null} />);
    expect(html).not.toContain('type="hidden"');
    expect(html).not.toMatch(/<button type="submit"[^>]*\sdisabled=""/);
    expect(html).toContain("Als übermittelt markieren</button>");
    expect(html).toContain("Noch nicht als übermittelt markiert");
  });

  it("gesperrt mit festem Text; Berichtigung beschriftet; Dialog trägt den Vorerfassungshinweis", () => {
    const blocked = renderToStaticMarkup(<SnapshotPanel {...base} blockText="Der Zeitraum ist noch nicht abgelaufen; die Meldung kann erst danach als übermittelt markiert werden." />);
    expect(blocked).toMatch(/<button type="submit"[^>]*\sdisabled=""/);
    expect(blocked).toContain("data-block");
    const corr = renderToStaticMarkup(
      <SnapshotPanel {...base} blockText={null} correctionNeeded snapshots={[{ id: "s1", createdAt: "2026-04-01T08:00:00.000Z", corrected: false, formVersion: "2026", partial: false, valuesSha256: HASH }]} />,
    );
    expect(corr).toContain("Berichtigte Meldung als übermittelt markieren");
    expect(corr).toContain("Erstmeldung");
    expect(corr).toContain("Vorerfassung, verbindlich ist die Buchführung der Kanzlei.");
  });

  it("ZM und SVZ ohne Formularjahr-Feld; deaktiviert bei ausgeschalteter Buchhaltung", () => {
    const zm = renderToStaticMarkup(<SnapshotPanel {...base} kind="ZM" formYear={null} blockText={null} enabled={false} />);
    expect(zm).toMatch(/<button type="submit"[^>]*\sdisabled=""/);
  });
});

describe("10-Tage-Regel", () => {
  const row = {
    entryId: "e1",
    journalNumber: "2026-9",
    bookingDate: "2027-01-10",
    bookingYear: 2027,
    origin: "BANK",
    amountCents: -30_000,
    categoryKeys: ["UST_ZAHLUNG"],
    allowedTargetYear: 2026,
    window: { from: "2026-12-22", to: "2027-01-10" },
    suggestion: { targetYear: 2026, dueDate: "2027-01-10", basis: "CATEGORY" as const },
    decision: null,
  };

  it("Vorschlag, Fälligkeitstag vorbelegt und Pflicht, Bestätigen", () => {
    const html = renderToStaticMarkup(<TenDayList rows={[row]} enabled />);
    expect(html).toContain("2026-9");
    expect(html).toContain("Fälligkeitstag (Pflicht)");
    expect(html).toContain('value="2027-01-10"');
    expect(html).toContain("Bestätigen (Jahr 2026)");
    expect(html).toContain("Fälligkeit laut Kategorie");
    expect(html).toContain("Nicht bestätigt");
  });

  it("bestätigte Zuordnung mit Widerruf; leere Liste; gesperrt bei AUS", () => {
    const html = renderToStaticMarkup(<TenDayList rows={[{ ...row, decision: { targetYear: 2026, dueDate: "2027-01-10" } }]} enabled />);
    expect(html).toContain("Bestätigt: Zahlung gehört zum Jahr 2026");
    expect(html).toContain("Widerrufen");
    expect(renderToStaticMarkup(<TenDayList rows={[]} enabled />)).toContain("Keine Zahlungen im Fenster");
    expect(renderToStaticMarkup(<TenDayList rows={[row]} enabled={false} />)).toMatch(/<button[^>]*\sdisabled=""/);
  });
});

describe("Periodenhinweis Anlagenkäufe", () => {
  const rowDto = { year: 2026, month: 3, status: "OPEN" as const, handedOver: false, handedOverDay: null, supplementOpen: false, reopenReason: null, openTasks: 0, blockedTasks: 0, unbookedDocuments: 0, openBankTransactions: 0, ignoredBankTransactions: 0, missingReceipts: 0 };

  it("zeigt Anlagenkäufe ohne Anlagegut mit Link, sonst keine Hinweise", () => {
    const html = renderToStaticMarkup(<PeriodTable year={2026} rows={[{ ...rowDto, assetCandidates: 2 }]} enabled />);
    expect(html).toContain("2 Anlagenkäufe ohne Anlagegut");
    expect(html).toContain('href="/buchhaltung/anlagen"');
    expect(html).not.toContain("keine Hinweise");
    expect(renderToStaticMarkup(<PeriodTable year={2026} rows={[{ ...rowDto, assetCandidates: 0 }]} enabled />)).toContain("keine Hinweise");
    expect(renderToStaticMarkup(<PeriodTable year={2026} rows={[{ ...rowDto, assetCandidates: 1, ignoredBankTransactions: 3 }]} enabled />)).toContain("3 ignorierte Umsätze");
  });
});
