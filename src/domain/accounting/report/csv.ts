/**
 * CSV der Berichte (Bildschirm-Export, kein Prüfer-Export): EÜR (Zeilen + Aufriss), USt-VA, Anlagenverzeichnis samt AVEÜR,
 * GWG-Verzeichnis, Kurzauswertung und die Prüfansicht der ZM. Rein: Berichtsobjekt → Text.
 *
 * Format wie `reporting/csv.ts` (gemeinsamer Schreiber `export/csv-writer.ts`): Semikolon, CRLF, deutsche Dezimalzahlen
 * (Cent als `12,34`), ohne BOM (den setzt der Aufrufer über `CSV_BOM`). Jede Textzelle und jede Kopfzelle läuft durch den
 * Formelschutz (`'` vor `=`, `+`, `-`, `@` …); Zahlen werden aus Integer-Cent formatiert, nie per Float. Tage sind Berliner
 * Kalendertage (`TT.MM.JJJJ`). Jede Datei beginnt mit Kopfzeilen (Satzart KOPF): fester Text der Vorerfassung, Warnung bei
 * PARTIAL, Rundungshinweis (Richtung amtlich nicht belegt), Prüfsumme der Werte. Die CSV der ZM für das BZSt-Portal bleibt
 * `zm/csv.ts`; hier nur die Prüfansicht mit allen Hinweisen.
 */
import { col, csvTable } from "@/domain/export/csv-writer";
import { berlinDateKey } from "@/lib/berlin-time";
import type { AssetRegister, AveuerValueLine, GwgRegisterRow, RegisterRow } from "../asset/register";
import { isClassifiedBasis } from "./euer/compute";
import { CLASSIFICATION_BASIS } from "./euer/lines-2026";
import type { EuerReport } from "./euer/report";
import type { SummaryReport } from "./summary";
import type { VatReturnReport } from "./vat/report";
import { ZM_SERVICES_QUARTER_MONTH, type ZmReport } from "./zm/report";

const MONTHS = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"] as const;

/** `JJJJ-MM-TT` → `TT.MM.JJJJ`; alles andere unverändert. */
export function isoDayDe(iso: string | null): string | null {
  if (iso === null) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

/** Wirkung eines Aufrisses ist Haben-positiv (Einnahmen +, Ausgaben −); die Zeilen zeigen die Vordruckwerte (positiv). */
export const EUER_CSV_BREAKDOWN_NOTE = "Aufriss: Haben-positiv (Einnahmen +, Ausgaben −); Zeilen: Werte wie im Vordruck";

// ---------------------------------------------------------------- EÜR

interface EuerCsvRow {
  satzart: "KOPF" | "ZEILE" | "AUFRISS" | "KLAERPOSTEN" | "HINWEIS" | "SUMME";
  zeile: number | null;
  spalte: string | null;
  kennzahl: number | null;
  bezeichnung: string | null;
  buchung: string | null;
  buchungstag: string | null;
  herkunft: string | null;
  kategorie: string | null;
  betrag: number | null;
  hinweis: string | null;
}

const euerRow = (r: Partial<EuerCsvRow> & Pick<EuerCsvRow, "satzart">): EuerCsvRow => ({
  zeile: null, spalte: null, kennzahl: null, bezeichnung: null, buchung: null, buchungstag: null, herkunft: null, kategorie: null, betrag: null, hinweis: null, ...r,
});

const COLUMN_TEXT: Readonly<Record<string, string>> = { ABZ: "abziehbar", NICHT_ABZ: "nicht abziehbar" };

function joinHints(hints: readonly (string | null)[]): string | null {
  const present = hints.filter((h): h is string => h !== null);
  return present.length === 0 ? null : present.join("; ");
}

export function euerCsv(report: EuerReport): string {
  const rows: EuerCsvRow[] = [];
  rows.push(euerRow({ satzart: "KOPF", bezeichnung: report.header.disclaimer }));
  if (report.header.partialWarning !== null) rows.push(euerRow({ satzart: "KOPF", bezeichnung: report.header.partialWarning }));
  rows.push(euerRow({ satzart: "KOPF", bezeichnung: `Berichtsjahr ${report.year}, Formularjahr ${report.formYear}${report.formAvailable ? "" : " (Formulartabelle fehlt, Werte je EÜR-Schlüssel)"}` }));
  for (const n of report.notices) if (n.code === "FORM_YEAR_PENDING") rows.push(euerRow({ satzart: "KOPF", bezeichnung: n.text }));
  rows.push(euerRow({ satzart: "KOPF", bezeichnung: report.header.rounding.note, hinweis: report.header.rounding.verified ? null : "Rundung nicht amtlich belegt" }));
  rows.push(euerRow({ satzart: "KOPF", bezeichnung: report.complete ? "vollständig" : "unvollständig, Klärposten offen" }));
  rows.push(euerRow({ satzart: "KOPF", bezeichnung: EUER_CSV_BREAKDOWN_NOTE }));
  rows.push(euerRow({ satzart: "KOPF", bezeichnung: `Prüfsumme der Werte (SHA-256): ${report.valuesSha256}` }));
  for (const l of report.lines) {
    rows.push(
      euerRow({
        satzart: "ZEILE",
        zeile: l.line,
        spalte: l.column === null ? null : (COLUMN_TEXT[l.column] ?? l.column),
        kennzahl: l.kz,
        bezeichnung: l.text ?? l.euerKey ?? l.lineKey,
        betrag: l.formCents ?? l.amountCents,
        hinweis: joinHints([l.verified === false ? "Zeilenzuordnung nicht verifiziert" : null, isClassifiedBasis(l.basis) ? CLASSIFICATION_BASIS : null]),
      }),
    );
    for (const b of l.breakdown) {
      rows.push(
        euerRow({
          satzart: "AUFRISS",
          zeile: l.line,
          spalte: l.column === null ? null : (COLUMN_TEXT[l.column] ?? l.column),
          bezeichnung: b.settled === null ? null : `Beleg ${b.settled.journalNumber} (${b.settled.origin})`,
          buchung: b.journalNumber,
          buchungstag: isoDayDe(b.bookingDate),
          herkunft: b.origin,
          kategorie: b.categoryKey,
          betrag: b.amountCents,
          hinweis: b.yearShifted ? "Jahr nach 10-Tage-Regel bestätigt" : null,
        }),
      );
    }
  }
  for (const c of report.clarifications) rows.push(euerRow({ satzart: "KLAERPOSTEN", bezeichnung: c.text, betrag: c.amountCents, hinweis: c.code }));
  for (const n of report.notices) rows.push(euerRow({ satzart: "HINWEIS", bezeichnung: n.text, hinweis: n.code }));
  const sums: [string, number | null][] = [
    ["Summe Betriebseinnahmen", report.totals.incomeCents],
    ["Summe abziehbare Betriebsausgaben", report.totals.expensesCents],
    ["Summe nicht abziehbare Betriebsausgaben", report.totals.notDeductibleCents],
    ["Überschuss (vorläufig)", report.totals.surplusCents],
    ["Entnahmen", report.totals.withdrawalsCents],
    ["Einlagen", report.totals.depositsCents],
  ];
  for (const [bezeichnung, betrag] of sums) rows.push(euerRow({ satzart: "SUMME", bezeichnung, betrag }));
  return csvTable<EuerCsvRow>(
    [
      col("Satzart", "text", (r) => r.satzart),
      col("Zeile", "int", (r) => r.zeile),
      col("Spalte", "text", (r) => r.spalte),
      col("Kennzahl", "int", (r) => r.kennzahl),
      col("Bezeichnung", "text", (r) => r.bezeichnung),
      col("Buchung", "text", (r) => r.buchung),
      col("Buchungstag", "text", (r) => r.buchungstag),
      col("Herkunft", "text", (r) => r.herkunft),
      col("Kategorie", "text", (r) => r.kategorie),
      col("Betrag", "cents", (r) => r.betrag),
      col("Hinweis", "text", (r) => r.hinweis),
    ],
    rows,
  );
}

// ---------------------------------------------------------------- USt-VA

interface VatCsvRow {
  satzart: "KOPF" | "ZEILE" | "KENNZAHL" | "HINWEIS" | "KLAERPOSTEN";
  zeile: number | null;
  kennzahl: number | null;
  steuerKennzahl: number | null;
  bezeichnung: string | null;
  basisCents: number | null;
  basisEuro: number | null;
  steuerCents: number | null;
  hinweis: string | null;
}

const vatRow = (r: Partial<VatCsvRow> & Pick<VatCsvRow, "satzart">): VatCsvRow => ({
  zeile: null, kennzahl: null, steuerKennzahl: null, bezeichnung: null, basisCents: null, basisEuro: null, steuerCents: null, hinweis: null, ...r,
});

export function vatReturnCsv(report: VatReturnReport): string {
  const rows: VatCsvRow[] = [];
  rows.push(vatRow({ satzart: "KOPF", bezeichnung: report.header.disclaimer }));
  if (report.header.partialWarning !== null) rows.push(vatRow({ satzart: "KOPF", bezeichnung: report.header.partialWarning }));
  rows.push(
    vatRow({
      satzart: "KOPF",
      bezeichnung: `Voranmeldungszeitraum ${isoDayDe(report.from)} bis ${isoDayDe(report.to)} (${report.vatPeriod === "MONTH" ? "monatlich" : "vierteljährlich"}${report.permanentExtension ? ", Dauerfristverlängerung" : ""}), Versteuerung ${report.taxation === "IST" ? "nach vereinnahmten Entgelten" : "nach vereinbarten Entgelten"}, Formularjahr ${report.formYear}`,
    }),
  );
  for (const n of report.notices) if (n.code === "FORM_UNVERIFIED") rows.push(vatRow({ satzart: "KOPF", bezeichnung: n.text }));
  rows.push(vatRow({ satzart: "KOPF", bezeichnung: `Fällig am ${isoDayDe(report.due)}: ${report.dueNote}` }));
  rows.push(vatRow({ satzart: "KOPF", bezeichnung: report.rounding.note, hinweis: report.rounding.verified ? null : "Rundung nicht amtlich belegt" }));
  rows.push(vatRow({ satzart: "KOPF", bezeichnung: report.complete ? "vollständig" : "unvollständig, Klärposten offen" }));
  rows.push(vatRow({ satzart: "KOPF", bezeichnung: `Prüfsumme der Werte (SHA-256): ${report.valuesSha256}` }));
  for (const l of report.lines) {
    rows.push(
      vatRow({
        satzart: "ZEILE",
        zeile: l.line,
        kennzahl: l.kz,
        steuerKennzahl: l.taxKz,
        bezeichnung: l.heading === null ? l.text : `${l.heading}: ${l.text}`,
        basisCents: l.baseCents,
        basisEuro: l.baseEuro,
        steuerCents: l.taxCents,
        hinweis: l.notReported ? (l.note ?? "bewusst nicht ausgewiesen") : l.verified ? l.note : (l.note ?? "Zeilenzuordnung nicht verifiziert"),
      }),
    );
  }
  for (const k of report.kz) rows.push(vatRow({ satzart: "KENNZAHL", kennzahl: k.kz, basisCents: k.baseCents, steuerCents: k.taxCents }));
  for (const n of report.notices) {
    const detail = [n.kz !== undefined ? `Kz ${n.kz}` : null, n.invoiceNumber !== undefined ? `Rechnung ${n.invoiceNumber}` : null, n.targetPeriod !== undefined ? `zu melden in ${n.targetPeriod}` : null]
      .filter((x): x is string => x !== null)
      .join(", ");
    rows.push(vatRow({ satzart: "HINWEIS", kennzahl: n.kz ?? null, bezeichnung: n.text, hinweis: detail === "" ? n.code : `${n.code}: ${detail}` }));
  }
  for (const c of report.clarifications) rows.push(vatRow({ satzart: "KLAERPOSTEN", kennzahl: c.kz, bezeichnung: c.text, hinweis: c.code }));
  return csvTable<VatCsvRow>(
    [
      col("Satzart", "text", (r) => r.satzart),
      col("Zeile", "int", (r) => r.zeile),
      col("Kennzahl", "int", (r) => r.kennzahl),
      col("Kennzahl Steuer", "int", (r) => r.steuerKennzahl),
      col("Bezeichnung", "text", (r) => r.bezeichnung),
      col("Bemessungsgrundlage", "cents", (r) => r.basisCents),
      col("Bemessungsgrundlage Formular (volle Euro)", "int", (r) => r.basisEuro),
      col("Steuer", "cents", (r) => r.steuerCents),
      col("Hinweis", "text", (r) => r.hinweis),
    ],
    rows,
  );
}

// ---------------------------------------------------------------- ZM (Prüfansicht)

/** Feste Texte der ZM-Hinweise (die Portal-CSV kann sie nicht tragen). */
export const ZM_NOTICE_TEXT: Readonly<Record<ZmReport["notices"][number]["code"], string>> = {
  INVOICE_AFTER_FOLLOWING_MONTH:
    "Rechnung nach Ende des auf die Lieferung folgenden Monats ausgestellt; die Lieferung ist spätestens für den Zeitraum zu melden, in dem dieser Folgemonat endet (§ 18a Abs. 8 UStG).",
  SERVICE_DATE_MISSING: "Zeitpunkt der Ausführung der sonstigen Leistung fehlt; als Meldezeitraum gilt der Monat des Rechnungsdatums, bitte prüfen.",
  [ZM_SERVICES_QUARTER_MONTH]:
    "Monatsmeldung: sonstige Leistungen gehören in den letzten Monat des Quartals; monatlich nur nach Anzeige beim BZSt (§ 18a Abs. 2 und 3 UStG).",
  SMALL_BUSINESS_NO_ZM: "Kleinunternehmer: keine Zusammenfassende Meldung.",
};

interface ZmCsvRow {
  satzart: "KOPF" | "ZEILE" | "KLAERPOSTEN" | "WARNUNG" | "HINWEIS";
  vatId: string | null;
  art: string | null;
  betragCents: number | null;
  betragEuro: number | null;
  bezeichnung: string | null;
  hinweis: string | null;
}

const zmRow = (r: Partial<ZmCsvRow> & Pick<ZmCsvRow, "satzart">): ZmCsvRow => ({ vatId: null, art: null, betragCents: null, betragEuro: null, bezeichnung: null, hinweis: null, ...r });

const ZM_CLARIFY_TEXT: Readonly<Record<string, string>> = {
  MISSING: "USt-IdNr. des Kunden fehlt",
  INVALID: "USt-IdNr. des Kunden ungültig",
  NO_INVOICE: "Rechnung zur Buchung nicht gefunden",
};

export function zmOverviewCsv(report: ZmReport): string {
  const rows: ZmCsvRow[] = [];
  rows.push(zmRow({ satzart: "KOPF", bezeichnung: `Meldezeitraum ${report.year} ${report.period}, Fälligkeit ${isoDayDe(berlinDateKey(report.due))}` }));
  rows.push(
    zmRow({
      satzart: "KOPF",
      bezeichnung: `Beträge in vollen Euro (Rundung: ${report.rounding.mode === "TRUNCATE" ? "Cent abgeschnitten" : report.rounding.mode})`,
      hinweis: report.rounding.verified ? null : "Rundungsrichtung amtlich nicht belegt",
    }),
  );
  rows.push(zmRow({ satzart: "KOPF", bezeichnung: report.complete ? "Zeitraum abgelaufen" : "Zeitraum noch nicht abgelaufen, Werte können sich ändern" }));
  rows.push(zmRow({ satzart: "KOPF", bezeichnung: `Prüfsumme der Werte (SHA-256): ${report.valuesSha256}` }));
  for (const r of report.rows) rows.push(zmRow({ satzart: "ZEILE", vatId: r.vatId, art: r.kind, betragCents: r.cents, betragEuro: r.euro }));
  for (const c of report.clarify) {
    rows.push(
      zmRow({
        satzart: "KLAERPOSTEN",
        art: c.kind,
        betragCents: c.cents,
        bezeichnung: ZM_CLARIFY_TEXT[c.reason] ?? c.reason,
        hinweis: c.invoiceNumber === null ? c.code : `${c.code}: Rechnung ${c.invoiceNumber}`,
      }),
    );
  }
  for (const w of report.warnings) {
    rows.push(
      zmRow({
        satzart: "WARNUNG",
        bezeichnung:
          w.reason === "CURRENT_QUARTER"
            ? "Die Grenze für vierteljährliche Meldung ist im laufenden Quartal überschritten; ab dem Überschreitungsmonat gilt die monatliche Meldung."
            : "Die Grenze für vierteljährliche Meldung war in einem der vier vorangegangenen Quartale überschritten; monatliche Meldung prüfen.",
        hinweis: w.code,
      }),
    );
  }
  for (const n of report.notices) rows.push(zmRow({ satzart: "HINWEIS", bezeichnung: ZM_NOTICE_TEXT[n.code], hinweis: n.invoiceNumber === null ? n.code : `${n.code}: Rechnung ${n.invoiceNumber}` }));
  return csvTable<ZmCsvRow>(
    [
      col("Satzart", "text", (r) => r.satzart),
      col("USt-IdNr.", "text", (r) => r.vatId),
      col("Art", "text", (r) => r.art),
      col("Betrag", "cents", (r) => r.betragCents),
      col("Betrag volle Euro", "int", (r) => r.betragEuro),
      col("Bezeichnung", "text", (r) => r.bezeichnung),
      col("Hinweis", "text", (r) => r.hinweis),
    ],
    rows,
  );
}

// ---------------------------------------------------------------- Anlagen

const DISPOSAL_TEXT: Readonly<Record<string, string>> = { SALE: "Verkauf", SCRAP: "Verschrottung" };

export function assetRegisterCsv(register: AssetRegister): string {
  return csvTable<RegisterRow>(
    [
      col("Nr", "int", (r) => r.number),
      col("Bezeichnung", "text", (r) => r.name),
      col("Inventarnummer", "text", (r) => r.inventoryNo),
      col("Gruppe", "text", (r) => r.group),
      col("Methode", "text", (r) => r.method),
      col("Quelle", "text", (r) => r.source),
      col("Anschaffung", "text", (r) => isoDayDe(r.acquisitionDate)),
      col("Anschaffungskosten", "cents", (r) => r.costCents),
      col("Übernahme (Altbestand)", "text", (r) => isoDayDe(r.openingDate)),
      col("Restbuchwert bei Übernahme", "cents", (r) => r.openingBookValueCents),
      col("Konto", "int", (r) => r.accountNumber),
      col("Sammelposten Jahr", "int", (r) => r.poolYear),
      col("Buchwert Jahresbeginn", "cents", (r) => r.bookValueStartCents),
      col("Zugang", "cents", (r) => r.additionsCents),
      col("AfA gebucht", "cents", (r) => r.depreciationCents),
      col("AfA geplant", "cents", (r) => r.plannedDepreciationCents),
      col("Abgang Restbuchwert", "cents", (r) => r.disposalCents),
      col("Buchwert Jahresende", "cents", (r) => r.bookValueEndCents),
      col("Abgang am", "text", (r) => (r.disposal === null ? null : isoDayDe(r.disposal.date))),
      col("Abgangsart", "text", (r) => (r.disposal?.kind == null ? null : (DISPOSAL_TEXT[r.disposal.kind] ?? r.disposal.kind))),
      col("Hinweis", "text", (r) => r.hint?.text ?? null),
    ],
    register.assets,
  );
}

export function aveuerCsv(register: AssetRegister): string {
  const lines: readonly AveuerValueLine[] = register.aveuer ?? [];
  return csvTable<AveuerValueLine>(
    [
      col("Zeile", "int", (r) => r.line),
      col("Kennzahl", "int", (r) => r.kz),
      col("Bezeichnung", "text", (r) => r.text),
      col("Gruppe", "text", (r) => r.group),
      col("Sammelposten Jahr (Vordruck)", "int", (r) => r.formPoolYear),
      col("Wert", "cents", (r) => r.valueCents),
      col("Hinweis", "text", (r) => (r.verified ? register.formNote : "Zeilenzuordnung nicht verifiziert")),
    ],
    lines,
  );
}

export function gwgRegisterCsv(register: AssetRegister): string {
  return csvTable<GwgRegisterRow>(
    [
      col("Quelle", "text", (r) => (r.source === "ASSET" ? "Anlagegut" : "Journalbuchung")),
      col("Tag", "text", (r) => isoDayDe(r.date)),
      col("Anschaffungskosten", "cents", (r) => r.costCents),
      col("Konto", "int", (r) => r.accountNumber),
      col("Anlage Nr", "int", (r) => r.assetNumber),
      col("Bezeichnung", "text", (r) => r.name),
      col("Buchungstext", "text", (r) => r.text),
    ],
    register.gwg,
  );
}

// ---------------------------------------------------------------- Kurzauswertung

interface SummaryCsvRow {
  satzart: "KOPF" | "ZEILE" | "SUMME";
  richtung: string | null;
  kategorie: string | null;
  bezeichnung: string | null;
  zeile: number | null;
  months: readonly number[] | null;
  summe: number | null;
  vorjahr: number | null;
}

const summaryRow = (r: Partial<SummaryCsvRow> & Pick<SummaryCsvRow, "satzart">): SummaryCsvRow => ({
  richtung: null, kategorie: null, bezeichnung: null, zeile: null, months: null, summe: null, vorjahr: null, ...r,
});

export function summaryCsv(report: SummaryReport): string {
  const rows: SummaryCsvRow[] = [];
  rows.push(summaryRow({ satzart: "KOPF", bezeichnung: report.header.disclaimer }));
  if (report.header.partialWarning !== null) rows.push(summaryRow({ satzart: "KOPF", bezeichnung: report.header.partialWarning }));
  rows.push(summaryRow({ satzart: "KOPF", bezeichnung: report.header.note }));
  rows.push(summaryRow({ satzart: "KOPF", bezeichnung: `Jahr ${report.year}, Formularjahr ${report.formYear}${report.previous === null ? ", ohne Vorjahr" : `, Vorjahr ${report.previous.year}`}` }));
  if (report.header.formNote !== null) rows.push(summaryRow({ satzart: "KOPF", bezeichnung: report.header.formNote }));
  rows.push(summaryRow({ satzart: "KOPF", bezeichnung: report.header.complete ? "vollständig" : "unvollständig, Klärposten offen" }));
  for (const r of report.rows) {
    rows.push(
      summaryRow({
        satzart: "ZEILE",
        richtung: r.direction === "INCOME" ? "Einnahmen" : "Ausgaben",
        kategorie: r.categoryKey,
        bezeichnung: r.label ?? r.euerKey,
        zeile: r.line,
        months: r.monthsCents,
        summe: r.totalCents,
        vorjahr: r.previousTotalCents,
      }),
    );
  }
  rows.push(summaryRow({ satzart: "SUMME", richtung: "Einnahmen", bezeichnung: "Summe Einnahmen", months: report.monthly.incomeCents, summe: report.totals.incomeCents, vorjahr: report.previous?.incomeCents ?? null }));
  rows.push(summaryRow({ satzart: "SUMME", richtung: "Ausgaben", bezeichnung: "Summe Ausgaben", months: report.monthly.expensesCents, summe: report.totals.expensesCents, vorjahr: report.previous?.expensesCents ?? null }));
  rows.push(summaryRow({ satzart: "SUMME", richtung: "Ergebnis", bezeichnung: "Vorläufiges Ergebnis", months: report.monthly.resultCents, summe: report.totals.resultCents, vorjahr: report.previous?.resultCents ?? null }));
  return csvTable<SummaryCsvRow>(
    [
      col("Satzart", "text", (r) => r.satzart),
      col("Richtung", "text", (r) => r.richtung),
      col("Kategorie", "text", (r) => r.kategorie),
      col("Bezeichnung", "text", (r) => r.bezeichnung),
      col("Zeile", "int", (r) => r.zeile),
      ...MONTHS.map((m, i) => col(m, "cents", (r: SummaryCsvRow) => r.months?.[i] ?? null)),
      col("Summe", "cents", (r) => r.summe),
      col("Vorjahr", "cents", (r) => r.vorjahr),
    ],
    rows,
  );
}
