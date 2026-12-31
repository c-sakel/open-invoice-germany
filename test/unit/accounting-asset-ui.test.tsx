/**
 * Oberfläche Anlagen, AfA-Lauf, Wertabgabe und Meldeeinstellungen (rein): Methodenvorschlag nach Betrag, Altbestand-Eingabe (P8),
 * Texte, Hervorhebung von Auslassungsgründen, feste Hinweise, Komponenten ohne Datenbank.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { DepreciationPreview } from "@/domain/accounting/asset/depreciation-run";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/app/actions/accounting-asset", () => {
  const no = async () => ({ ok: false, error: "x" });
  return {
    createAssetAction: no,
    disposeAssetAction: no,
    cancelAssetAction: no,
    runDepreciationAction: no,
    reverseDepreciationAction: no,
    bookWithdrawalAction: no,
    setFiscalYearVatAction: no,
    setZmPeriodAction: no,
    extendChartAction: no,
  };
});

const ui = await import("@/components/accounting/asset/asset-ui");
const { AssetTable } = await import("@/components/accounting/asset/AssetTable");
const { AssetForm } = await import("@/components/accounting/asset/AssetForm");
const { AssetDisposeDialog, AssetCancelButton } = await import("@/components/accounting/asset/AssetDisposeDialog");
const { DepreciationPreview: PreviewView } = await import("@/components/accounting/asset/DepreciationPreview");
const { AssetCandidates } = await import("@/components/accounting/asset/AssetCandidates");
const { WithdrawalForm } = await import("@/components/accounting/asset/WithdrawalForm");
const { ReportSettingsPanel } = await import("@/components/accounting/ReportSettingsPanel");

describe("Methodenvorschlag nach Betrag", () => {
  it("bis 250,00 GWG, bis 800,00 GWG oder Sammelposten, bis 1.000,00 Sammelposten, darüber linear", () => {
    expect(ui.suggestMethod(25_000)).toMatchObject({ method: "GWG", allowed: ["GWG", "LINEAR"] });
    expect(ui.suggestMethod(25_001)).toMatchObject({ method: "GWG", allowed: ["GWG", "POOL", "LINEAR"] });
    expect(ui.suggestMethod(80_000)).toMatchObject({ method: "GWG", allowed: ["GWG", "POOL", "LINEAR"] });
    expect(ui.suggestMethod(80_001)).toMatchObject({ method: "POOL", allowed: ["POOL", "LINEAR"] });
    expect(ui.suggestMethod(100_000)).toMatchObject({ method: "POOL", allowed: ["POOL", "LINEAR"] });
    expect(ui.suggestMethod(100_001)).toMatchObject({ method: "LINEAR", allowed: ["LINEAR"] });
  });
  it("Grenzen als Text mit den Konstanten", () => {
    expect(ui.METHOD_LIMITS_TEXT).toContain("800,00");
    expect(ui.METHOD_LIMITS_TEXT).toContain("250,00");
    expect(ui.METHOD_LIMITS_TEXT).toContain("1.000,00");
  });
});

describe("Altbestand (Ruling P8): Restmonate-Grenze", () => {
  it("Nutzungsdauer minus verstrichene Monate; Beispiel Kauf 05/2024, 60 Monate, Übernahme 09/2026 -> 32", () => {
    expect(ui.maxRemainingMonths("2024-05-10", "2026-09", 60)).toBe(32);
    expect(ui.maxRemainingMonths("2026-09-01", "2026-09", 36)).toBe(36);
  });
});

const base = { name: "Notebook Muster", group: "OFFICE", method: "LINEAR", usefulLife: "36", accountId: "acc1", acquisitionDate: "2489-03-10", cost: "1.200,00" } as const;

describe("Eingabe aus dem Formular", () => {
  it("von Hand: Cent aus dem Betrag, Nutzungsdauer nur bei linear", () => {
    const r = ui.buildAssetInput({ ...base, source: "MANUAL", lineId: "", takeoverMonth: "", openingBookValue: "", openingRemainingMonths: "" }, "k-12345678", "2489-01-01");
    expect(r).toEqual({
      ok: true,
      input: { source: "MANUAL", name: "Notebook Muster", group: "OFFICE", method: "LINEAR", usefulLifeMonths: 36, acquisitionDate: "2489-03-10", costCents: 120_000, ledgerAccountId: "acc1", idempotencyKey: "k-12345678" },
    });
    const gwg = ui.buildAssetInput({ ...base, method: "GWG", source: "MANUAL", lineId: "", takeoverMonth: "", openingBookValue: "", openingRemainingMonths: "", cost: "500,00" }, "k-12345678", "2489-01-01");
    expect(gwg.ok && "usefulLifeMonths" in (gwg.input as object)).toBe(false);
  });
  it("aus Kandidat: nur Zeile, optional abweichender Anschaffungstag", () => {
    const r = ui.buildAssetInput({ ...base, source: "LINE", lineId: "line1", takeoverMonth: "", openingBookValue: "", openingRemainingMonths: "", cost: "", accountId: "", acquisitionDate: "" }, "k-12345678", "2489-01-01");
    expect(r).toEqual({ ok: true, input: { source: "LINE", acquisitionLineId: "line1", name: "Notebook Muster", group: "OFFICE", method: "LINEAR", usefulLifeMonths: 36, idempotencyKey: "k-12345678" } });
  });
  it("Altbestand: echtes Kaufdatum und echte AK, Restbuchwert, Übernahmemonat, Restmonate", () => {
    const r = ui.buildAssetInput(
      { ...base, source: "OPENING", lineId: "", takeoverMonth: "2489-01", openingBookValue: "400,00", openingRemainingMonths: "10", acquisitionDate: "2487-05-10", usefulLife: "60", cost: "1.200,00" },
      "k-12345678",
      "2489-01-01",
    );
    expect(r).toEqual({
      ok: true,
      input: {
        source: "OPENING",
        name: "Notebook Muster",
        group: "OFFICE",
        method: "LINEAR",
        usefulLifeMonths: 60,
        acquisitionDate: "2487-05-10",
        costCents: 120_000,
        openingBookValueCents: 40_000,
        takeoverMonth: "2489-01",
        openingRemainingMonths: 10,
        ledgerAccountId: "acc1",
        idempotencyKey: "k-12345678",
      },
    });
  });
  it("Altbestand: Restmonate über der Grenze und Restbuchwert über den AK werden mit festem Text abgelehnt", () => {
    const st = { ...base, source: "OPENING" as const, lineId: "", takeoverMonth: "2489-01", openingBookValue: "400,00", openingRemainingMonths: "41", acquisitionDate: "2487-05-10", usefulLife: "60", cost: "1.200,00" };
    expect(ui.buildAssetInput(st, "k-12345678", "2489-01-01")).toEqual({ ok: false, error: "Restmonate: höchstens 40 (Nutzungsdauer abzüglich der Monate seit der Anschaffung)." });
    expect(ui.buildAssetInput({ ...st, openingRemainingMonths: "10", openingBookValue: "1.300,00" }, "k-12345678", "2489-01-01")).toEqual({ ok: false, error: "Restbuchwert: höchstens die Anschaffungskosten." });
  });
  it("mehrdeutiger oder fehlender Betrag wird nie geraten", () => {
    for (const cost of ["", "1.234", "abc", "0"]) {
      const r = ui.buildAssetInput({ ...base, source: "MANUAL", lineId: "", takeoverMonth: "", openingBookValue: "", openingRemainingMonths: "", cost }, "k-12345678", "2489-01-01");
      expect(r.ok).toBe(false);
    }
  });
});

describe("Wertabgabe: Steuer-Vorschau", () => {
  it("Half-Up auf Cent, ohne Satz null", () => {
    expect(ui.withdrawalTaxCents(10_000, 1900)).toBe(1900);
    expect(ui.withdrawalTaxCents(1_234, 1900)).toBe(234);
    expect(ui.withdrawalTaxCents(50, 700)).toBe(4);
    expect(ui.withdrawalTaxCents(10_000, null)).toBe(0);
  });
  it("Hinweis: keine 1-%-Automatik", () => {
    expect(ui.WITHDRAWAL_NOTICE).toContain("keine 1-%-Automatik");
  });
});

const preview: DepreciationPreview = {
  year: 2489,
  bookingDate: "2489-12-31",
  count: 1,
  totalCents: 33_333,
  candidates: [],
  credits: [],
  blockers: ["PRIOR_YEAR_MISSING"],
  previewHash: "a".repeat(64),
  items: [
    { assetId: "a1", number: 1, name: "Notebook Muster", method: "LINEAR", group: "OFFICE", amountCents: 33_333, debitAccount: 4830, creditAccount: 420, generation: 0, reason: null },
    { assetId: "a2", number: 2, name: "Altgerät Muster", method: "LINEAR", group: "OFFICE", amountCents: 10_000, debitAccount: null, creditAccount: null, generation: null, reason: "PRIOR_YEAR_MISSING" },
    { assetId: "a3", number: 3, name: "Stuhl Muster", method: "GWG", group: "OFFICE", amountCents: 9_000, debitAccount: null, creditAccount: null, generation: null, reason: "ACCOUNT_MISSING" },
  ],
};

describe("AfA-Vorschau", () => {
  it("Auslassungsgründe stehen im Klartext und sind hervorgehoben; Hash im versteckten Feld", () => {
    const html = renderToStaticMarkup(<PreviewView preview={preview} initialKey="k-12345678" enabled booked={[]} reopenHint="Dezember des Jahres erst wieder öffnen" />);
    expect(html).toContain("Altgerät Muster");
    expect(html).toContain(ui.SKIP_REASON_TEXT.PRIOR_YEAR_MISSING);
    expect(html).toContain(ui.SKIP_REASON_TEXT.ACCOUNT_MISSING);
    expect(html).toContain('data-skipped="true"');
    expect(html).toContain(`name="previewHash" value="${"a".repeat(64)}"`);
    expect(html).toContain("333,33");
  });
  it("Bestätigung vor dem Buchen nennt Jahr, Anzahl, Summe und Buchungstag", () => {
    expect(ui.runConfirmText(2489, 1, 33_333, "2489-12-31")).toMatch(/^AfA 2489 für 1 Anlagegüter, zusammen 333,33.*zum 31\.12\.2489 buchen\?/);
    const html = renderToStaticMarkup(<PreviewView preview={preview} initialKey="k-12345678" enabled booked={[]} reopenHint="x" />);
    expect(html).toContain("<dialog");
    expect(html).toContain("zum 31.12.2489 buchen?");
  });
  it("kein Lauf ohne zu buchende Güter oder bei ausgeschalteter Buchhaltung", () => {
    const none = { ...preview, count: 0, totalCents: 0, items: preview.items.slice(1) };
    expect(renderToStaticMarkup(<PreviewView preview={none} initialKey="k-12345678" enabled booked={[]} reopenHint="x" />)).toMatch(/<button[^>]*disabled[^>]*>AfA buchen/);
    expect(renderToStaticMarkup(<PreviewView preview={preview} initialKey="k-12345678" enabled={false} booked={[]} reopenHint="x" />)).toMatch(/<button[^>]*disabled[^>]*>AfA buchen/);
  });
  it("gebuchte AfA je Gut mit Storno (Hinweis zum Dezember), abgegangene Güter ohne Knopf", () => {
    const html = renderToStaticMarkup(
      <PreviewView
        preview={preview}
        initialKey="k-12345678"
        enabled
        booked={[
          { eventId: "e1", assetId: "a1", number: 1, name: "Notebook Muster", amountCents: 33_333, reversible: true },
          { eventId: "e2", assetId: "a9", number: 9, name: "Verkauft Muster", amountCents: 100, reversible: false },
        ]}
        reopenHint="Dezember des Jahres erst wieder öffnen"
      />,
    );
    expect(html).toContain("Dezember des Jahres erst wieder öffnen");
    expect(html.match(/AfA stornieren/g)).toHaveLength(1);
    expect(html).toContain(ui.NOT_REVERSIBLE_TEXT);
  });
});

describe("Komponenten", () => {
  const item = { id: "a1", number: 1, name: "Notebook Muster", inventoryNo: null, group: "OFFICE", method: "LINEAR", source: "MANUAL", acquisitionDate: "2489-03-10", costCents: 120_000, accountNumber: 420, status: "ACTIVE", bookValueCents: 100_000 } as const;
  it("Anlagenliste mit Nr., Gruppe, Methode, AK, Buchwert, Status", () => {
    const html = renderToStaticMarkup(<AssetTable items={[item]} />);
    for (const t of ["Notebook Muster", "Büro", "Linear", "1.200,00", "1.000,00", "Aktiv"]) expect(html).toContain(t);
    expect(html).toContain('href="/buchhaltung/anlagen/a1"');
  });
  it("Formular: Vorerfassungshinweis, drei Quellen, Grenzen angezeigt, Altbestand-Felder", () => {
    const html = renderToStaticMarkup(<AssetForm accounts={[{ id: "acc1", number: 420, name: "Büroeinrichtung" }]} candidates={[]} presetLineId={null} today="2489-06-01" bookkeepingStart="2489-01-01" initialKey="k-12345678" enabled />);
    expect(html).toContain(ui.METHOD_LIMITS_TEXT);
    for (const t of ["Aus Buchung", "Von Hand", "Altbestand", "Restbuchwert", "Übernahmemonat", "Restmonate", "Kaufdatum"]) expect(html).toContain(t);
  });
  it("Vorbelegung: Kandidatenwechsel baut das Formular neu auf (key an der Seite)", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/app/buchhaltung/anlagen/page.tsx", "utf8")).toContain('<AssetForm key={presetLineId ?? "neu"}');
  });
  it("Kandidatenliste verlinkt je Zeile auf das Formular; leer -> Hinweis", () => {
    const c = { lineId: "l1", journalEntryId: "j1", fiscalYear: 2489, seq: 3, origin: "BANK", documentDate: "2489-03-01", bookingDate: "2489-03-02", accountNumber: 420, amountCents: 99_900, categoryKey: "ANLAGE_BUEROEINRICHTUNG", text: "Schreibtisch Muster" };
    const html = renderToStaticMarkup(<AssetCandidates candidates={[c]} />);
    expect(html).toContain("Schreibtisch Muster");
    expect(html).toContain("kandidat=l1");
    expect(renderToStaticMarkup(<AssetCandidates candidates={[]} />)).toContain("Keine Buchungszeilen");
  });
  it("Abgang und Storno mit Pflichtbegründung", () => {
    expect(renderToStaticMarkup(<AssetDisposeDialog assetId="a1" today="2489-06-01" initialKey="k-12345678" enabled />)).toContain("Begründung");
    expect(renderToStaticMarkup(<AssetCancelButton assetId="a1" initialKey="k-12345678" enabled />)).toContain("Anlagegut stornieren");
    // Abgang und Storno sind endgültig: Bestätigungsdialog (danger) mit Hinweis.
    expect(renderToStaticMarkup(<AssetDisposeDialog assetId="a1" today="2489-06-01" initialKey="k-12345678" enabled />)).toContain("kann nicht zurückgenommen werden");
    expect(renderToStaticMarkup(<AssetCancelButton assetId="a1" initialKey="k-12345678" enabled />)).toContain("kann nicht zurückgenommen werden");
  });
  it("Wertabgabe-Formular: Kategorien, Hinweis und Vorerfassung", () => {
    const html = renderToStaticMarkup(<WithdrawalForm categories={[{ key: "WERTABGABE_WAREN_19", name: "Wertabgabe Waren 19 %", rateBasisPoints: 1900 }]} today="2489-06-01" initialKey="k-12345678" enabled />);
    expect(html).toContain("Wertabgabe Waren 19 %");
    expect(html).toContain(ui.WITHDRAWAL_NOTICE);
    expect(html).toContain(ui.ACCOUNTING_DISCLAIMER);
  });
  it("Meldeeinstellungen: Jahr, Zeitraum, Dauerfrist, ZM, Kontenplan", () => {
    const html = renderToStaticMarkup(
      <ReportSettingsPanel
        enabled
        initialKey="k-12345678"
        initial={{
          zmPeriod: null,
          years: [{ year: 2489, vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 50_000, locked: true, fromSettings: { vatPeriod: false, permanentExtension: false }, suggestion: { cents: 60_000, line8Cents: 660_000 }, suggestionMissing: null, roundingNote: "Rundung des Elftels amtlich nicht belegt; Cent abgeschnitten", required: true }],
        }}
      />,
    );
    for (const t of ["Umsatzsteuer je Jahr", "2489", "Dauerfristverlängerung", "Sondervorauszahlung", "Vorschlag", "Begründung", "Zusammenfassende Meldung", "Neue Standardkonten übernehmen"]) expect(html).toContain(t);
    // Nach der Sperre sind Zeitraum und Dauerfrist nicht mehr änderbar.
    expect(html).toMatch(/<select[^>]*disabled/);
  });
});
