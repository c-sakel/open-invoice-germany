/**
 * Pruefer-Export nach § 147 Abs. 6 AO (Z3-Zugriff, Phase 16a): ZIP mit CSV-Tabellen, `index.xml`
 * (GDPdU-Beschreibung), DTD, Kettenpruefung und den archivierten Belegen (PDF + UBL).
 *
 * - Umfang: alle festgeschriebenen Rechnungen der Organisation mit Belegdatum im Zeitraum.
 * - Belege kommen ausschliesslich ueber `getArchivedInvoiceFile` (archiviert bei Bedarf, Quelle
 *   SCHEDULER; Manipulation => Abbruch). Interne Notizen werden nie gelesen (explizite `select`s).
 * - Speicher: Belege je einzeln, das Aenderungsprotokoll als Datenstrom; die uebrigen Tabellen
 *   sind durch `maxInvoices` begrenzt (Standard 20.000).
 */
import { createReadStream, createWriteStream, type WriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, type Writable } from "node:stream";
import { dbInternal } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { ZipWriter } from "@/lib/zip/writer";
import { getArchivedInvoiceFile } from "@/domain/invoice/archive-read";
import { getIncomingFile } from "@/domain/incoming/files";
import { AUDIT_EXPORT_MAX_INCOMING, AUDIT_EXPORT_MAX_INCOMING_BYTES, AUDIT_EXPORT_PER_MINUTE } from "@/domain/incoming/limits";
import { effectiveHeader, hasSeparateXml, incomingStem, INCOMING_EXPORT_SELECT, originalExtension, separateXmlFileName } from "@/domain/incoming/export-rows";
import { berlinDayEnd, berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { buyerSnapshotSchema } from "@/schemas";
import {
  csvHeader,
  csvRow,
  formatCentsDe,
  formatDateDe,
  formatDateTimeDe,
  formatMilliCentsDe,
  formatMilliDe,
  type CsvColumn,
  type CsvValue,
} from "./export-csv";
import { buildIndexXml, GDPDU_DTD, GDPDU_DTD_FILENAME } from "./gdpdu/index-xml";

export const AUDIT_EXPORT_MAX_INVOICES = 20000;
/** Hoechstzahl Journalbuchungen je Export (Buchungsdatum im Zeitraum). */
export const AUDIT_EXPORT_MAX_JOURNAL = 200000;
const JOURNAL_PAGE = 300;
const INVOICE_PAGE = 500;
const CHANGELOG_PAGE = 1000;
const MIB = 1024 * 1024;

export class AuditExportTooLargeError extends Error {
  readonly status = 413;
  constructor(count: number, max: number, what = "Belege") {
    super(`Der Zeitraum umfasst ${count} ${what} (Grenze ${max}). Bitte den Zeitraum verkleinern.`);
    this.name = "AuditExportTooLargeError";
  }
}

/**
 * Hoechstzahl noch nicht archivierter Belege im Zeitraum, die ein Export synchron archiviert.
 * Darueber (z. B. vor Abschluss des Backfills nach dem ersten Deploy) wird mit 409 abgelehnt,
 * statt minutenlang im HTTP-Request zu rendern (Proxy-Timeout).
 */
export const AUDIT_EXPORT_MAX_PENDING = 200;

export class AuditExportPendingError extends Error {
  readonly status = 409;
  readonly pending: number;
  constructor(pending: number, max: number) {
    super(
      `Für den Zeitraum sind noch ${pending} Belege nicht archiviert (Grenze ${max}). ` +
        "Der nächtliche Archiv-Nachlauf holt das nach — bitte nach Abschluss erneut exportieren oder den Zeitraum verkleinern.",
    );
    this.name = "AuditExportPendingError";
    this.pending = pending;
  }
}

const t = (name: string): CsvColumn => ({ name, type: "text" });
const amount = (name: string): CsvColumn => ({ name, type: "amount" });
const date = (name: string): CsvColumn => ({ name, type: "date" });

const INVOICE_COLUMNS: readonly CsvColumn[] = [
  t("beleg"), t("art"), t("status"), t("steuerschema"), t("waehrung"), date("belegdatum"), date("lieferdatum"), date("faelligkeit"),
  amount("netto"), amount("steuer"), amount("brutto"), amount("bezahlt"), amount("zahlbetrag"), t("storniert_durch"), t("korrigiert_beleg"), t("xml_format"), t("festgeschrieben_am"),
  // Leistungszeitraum (BG-14; Abo-Rechnungen tragen kein Lieferdatum): Endspalten, Bestandsspalten unveraendert.
  date("leistung_von"), date("leistung_bis"),
];
const LINE_COLUMNS: readonly CsvColumn[] = [
  t("beleg"), { name: "position", type: "int" }, t("positionsart"), t("artikelnummer"), t("beschreibung"), { name: "menge", type: "quantity" }, t("einheit"),
  amount("einzelpreis_netto"), { name: "steuersatz", type: "int" }, t("steuerkategorie"), { name: "rabatt_promille", type: "int" }, amount("rabatt_betrag"), amount("zeilensumme_netto"),
  // Phase 18f: ungerundeter Einzelpreis (5 Nachkommastellen), leer bei Cent-Preisen; Endspalte, Bestandsspalten unveraendert.
  { name: "einzelpreis_exakt", type: "amount5" },
];
const PAYMENT_COLUMNS: readonly CsvColumn[] = [
  t("beleg"), t("zahlung_id"), t("art"), amount("betrag"), date("datum"), t("methode"), t("referenz"), t("skonto"), t("korrigiert_zahlung"), t("grund"), t("erfasst_von"), t("anbieter"), t("erfasst_am"),
];
const DUNNING_COLUMNS: readonly CsvColumn[] = [
  t("beleg"), t("mahnnummer"), { name: "stufe", type: "int" }, date("gesendet"), date("faellig"), amount("zinsen"), amount("mahngebuehr"), amount("zusatzkosten"), amount("pauschale"), t("pdf_sha256"), t("erstellt_von"),
];
const CUSTOMER_COLUMNS: readonly CsvColumn[] = [
  t("beleg"), t("kunde_id"), t("kundennummer"), t("name"), t("ansprechpartner"), t("anschrift1"), t("anschrift2"), t("plz"), t("ort"), t("land"), t("ust_id"), t("email"), t("leitweg_id"),
];
const CHANGELOG_COLUMNS: readonly CsvColumn[] = [
  { name: "id", type: "int" }, { name: "at", type: "text" }, t("entity"), t("entity_id"), t("action"), t("actor"), t("prev_hash"), t("hash"), t("diff"),
];
const ARCHIVE_COLUMNS: readonly CsvColumn[] = [t("beleg"), t("kind"), t("sha256"), t("source"), t("created_at")];

const INCOMING_COLUMNS: readonly CsvColumn[] = [
  t("eingang_id"), { name: "eingang_am", type: "datetime" }, t("kanal"), t("datei_im_export"), t("original_dateiname"), t("mime"), { name: "groesse", type: "int" }, t("sha256"), t("xml_sha256"),
  t("art"), t("syntax"), t("profil"), t("e_rechnung"), t("typcode"), t("nummer"), date("rechnungsdatum"), date("faellig"), t("waehrung"), amount("netto"), amount("steuer"), amount("brutto"),
  amount("zahlbetrag"), t("lieferant"), t("lieferant_ust_id"), t("lieferant_steuernummer"), t("pruefstatus"), t("status"), t("kontakt_id"), t("hand_kopfdaten"),
  { name: "geprueft_am", type: "datetime" }, t("geprueft_von"), { name: "freigegeben_am", type: "datetime" }, t("freigegeben_von"), { name: "abgelehnt_am", type: "datetime" }, t("abgelehnt_von"),
  t("ablehnungsgrund"), { name: "bezahlt_markiert_am", type: "datetime" }, t("dublette_von"), t("belegtyp"),
];

const int = (name: string): CsvColumn => ({ name, type: "int" });
const dt = (name: string): CsvColumn => ({ name, type: "datetime" });

// Buchhaltung (nur wenn Journalbuchungen existieren). Eine Buchung wird ueber jahr + nr benannt.
const JOURNAL_COLUMNS: readonly CsvColumn[] = [
  int("nr"), int("jahr"), date("belegdatum"), date("buchungsdatum"), t("text"), t("herkunft"), t("herkunfts_id"), t("storno_von"), t("grund"), t("sha256"), t("akteur"), dt("erfasst_am"),
];
const JOURNAL_LINE_COLUMNS: readonly CsvColumn[] = [
  int("jahr"), int("nr"), int("zeile"), int("konto"), t("seite"), amount("betrag"), t("steuerschluessel"), t("kennzahl"), amount("bemessungsgrundlage"), t("kategorie"), t("euer_schluessel"),
  int("abzug_basispunkte"), t("ausgleich_von"), t("kunde_id"), t("text"),
];
const ACCOUNT_COLUMNS: readonly CsvColumn[] = [
  int("nummer"), t("bezeichnung"), t("art"), t("systemschluessel"), t("steuerschluessel"), t("euer_schluessel"), t("system"), t("archiviert"),
];
const CATEGORY_COLUMNS: readonly CsvColumn[] = [
  t("schluessel"), t("bezeichnung"), t("richtung"), int("konto"), t("steuerschluessel"), int("abzug_basispunkte"), t("beleg_pflicht"), t("wiederkehrend"), t("system"), t("archiviert"),
];
const ALLOCATION_COLUMNS: readonly CsvColumn[] = [
  t("eingang_id"), int("zeile"), t("kategorie"), amount("netto"), t("steuerschluessel"), amount("steuer"), t("text"), t("quelle"), t("buchung"), t("geaendert_von"), dt("geaendert_am"),
];
const INCOMING_PAYMENT_COLUMNS: readonly CsvColumn[] = [
  t("zahlung_id"), t("eingang_id"), amount("betrag"), amount("skonto"), date("gezahlt_am"), int("geldkonto"), t("storno_von"), t("buchung"), t("erfasst_von"), dt("erfasst_am"),
];
const PERIOD_COLUMNS: readonly CsvColumn[] = [
  int("jahr"), int("monat"), t("status"), dt("geschlossen_am"), t("geschlossen_von"), dt("wiedergeoeffnet_am"), t("wiedergeoeffnet_von"), t("grund_wiedereroeffnung"),
  dt("uebergeben_am"), t("uebergeben_von"), t("nachtrag_offen"),
];

type TableDef = { file: string; name: string; description: string; columns: readonly CsvColumn[] };

const JOURNAL_TABLES: readonly TableDef[] = [
  { file: "journal.csv", name: "Journal", description: "Journalbuchungen mit Buchungsdatum im Zeitraum (lueckenlos je Geschaeftsjahr nummeriert, unveraenderlich); Stornobuchungen verweisen auf die stornierte Buchung; grund = Pflichtbegruendung bei Handbuchung, Storno und Klaerung von Hand", columns: JOURNAL_COLUMNS },
  { file: "journalzeilen.csv", name: "Journalzeilen", description: "Soll-/Habenzeilen der Journalbuchungen (Betrag positiv, Seite D oder C; Summe Soll = Summe Haben je Buchung)", columns: JOURNAL_LINE_COLUMNS },
  { file: "konten.csv", name: "Konten", description: "Kontenplan der Firma (Sachkonten)", columns: ACCOUNT_COLUMNS },
  { file: "kategorien.csv", name: "Buchungskategorien", description: "Buchungskategorien mit Konto und Steuerschluessel (aktueller Stand; Buchungen tragen ihren Snapshot)", columns: CATEGORY_COLUMNS },
  { file: "kontierung.csv", name: "Kontierung Eingangsbelege", description: "Kontierung gebuchter Eingangsbelege (Buchungsdatum im Zeitraum)", columns: ALLOCATION_COLUMNS },
  { file: "eingang_zahlungen.csv", name: "Zahlungen Eingangsbelege", description: "Zahlungen und Rueckbuchungen zu Eingangsbelegen (Buchungsdatum im Zeitraum)", columns: INCOMING_PAYMENT_COLUMNS },
  { file: "perioden.csv", name: "Buchungsperioden", description: "Geschlossene, wieder geoeffnete und uebergebene Buchungsmonate im Zeitraum", columns: PERIOD_COLUMNS },
];

const TABLES: readonly TableDef[] = [
  { file: "rechnungen.csv", name: "Rechnungen", description: "Festgeschriebene Rechnungen, Gutschriften und Korrekturen des Zeitraums", columns: INVOICE_COLUMNS },
  { file: "positionen.csv", name: "Positionen", description: "Belegpositionen", columns: LINE_COLUMNS },
  { file: "zahlungen.csv", name: "Zahlungen", description: "Zahlungen und Gegenbuchungen (art PAYMENT/REVERSAL)", columns: PAYMENT_COLUMNS },
  { file: "mahnungen.csv", name: "Mahnungen", description: "Erstellte Mahnungen", columns: DUNNING_COLUMNS },
  { file: "kunden.csv", name: "Kunden", description: "Kundendaten wie am Beleg festgehalten (Snapshot)", columns: CUSTOMER_COLUMNS },
  { file: "aenderungsprotokoll.csv", name: "Aenderungsprotokoll", description: "Hash-verkettetes Aenderungsprotokoll des Zeitraums", columns: CHANGELOG_COLUMNS },
  { file: "archiv.csv", name: "Belegarchiv", description: "Archivierte Belegdateien mit SHA-256", columns: ARCHIVE_COLUMNS },
  { file: "eingangsrechnungen.csv", name: "Eingangsrechnungen", description: "Empfangene Rechnungen (Eingangsdatum im Zeitraum), Originale im Ordner eingang/", columns: INCOMING_COLUMNS },
];

/** Schreibt CSV-Zeilen gepuffert in eine Temp-Datei (Speicher bleibt unabhaengig von der Belegzahl flach). */
class CsvSink {
  private readonly stream: WriteStream;
  private pending = "";
  private failure: Error | null = null;

  constructor(readonly filePath: string, header: string) {
    this.stream = createWriteStream(filePath);
    this.stream.on("error", (e: Error) => {
      this.failure = e;
    });
    this.pending = header;
  }

  async add(line: string): Promise<void> {
    this.pending += line;
    if (this.pending.length >= 65536) await this.flush();
  }

  private async flush(): Promise<void> {
    if (this.failure) throw this.failure;
    if (this.pending === "") return;
    const chunk = this.pending;
    this.pending = "";
    if (!this.stream.write(chunk, "utf8")) {
      await new Promise<void>((resolve) => {
        const done = () => {
          this.stream.off("drain", done);
          this.stream.off("close", done);
          this.stream.off("error", done);
          resolve();
        };
        this.stream.once("drain", done);
        this.stream.once("close", done);
        this.stream.once("error", done);
      });
    }
    if (this.failure) throw this.failure;
  }

  async close(): Promise<void> {
    await this.flush();
    await new Promise<void>((resolve) => {
      this.stream.once("error", () => resolve());
      this.stream.end(() => resolve());
    });
    if (this.failure) throw this.failure;
  }

  destroy(): void {
    this.stream.destroy();
  }
}

const README = [
  "Pruefer-Export (Z3-Datentraegerueberlassung, Paragraph 147 Abs. 6 AO)",
  "",
  "Die CSV-Dateien nicht in einer Tabellenkalkulation mit Formelauswertung oeffnen;",
  "sie sind fuer Pruefsoftware (IDEA) ueber index.xml vorgesehen. Inhalte sind unveraendert",
  "aus den Belegen uebernommen (keine Neutralisierung von Formelzeichen).",
  "",
  "belege/<nr>.xml ist immer die archivierte XRechnung (UBL), auch bei ZUGFeRD-Belegen; deren",
  "CII steckt eingebettet im PDF, ihr SHA-256 steht in archiv.csv.",
  "",
  "eingang/ enthaelt die unveraendert abgelegten Originale empfangener Rechnungen (Eingangsdatum im",
  "Zeitraum, Berliner Kalendertage); eingangsrechnungen.csv nennt Datei, SHA-256 und Kopfdaten. Bei",
  "Hybrid-Rechnungen liegt die ausgelesene XML daneben (gleicher Name wie die Originaldatei, Endung",
  ".xml; heisst die Originaldatei selbst .xml, endet der Name auf .einvoice.xml). Die Werte in eingangsrechnungen.csv sind unveraendert uebernommen (ohne Formelschutz).",
  "Die letzte Spalte belegtyp nennt den Belegtyp (INVOICE, RECEIPT, CREDIT_NOTE, OWN_RECEIPT, OTHER).",
  "Interne Notizen sind nie enthalten.",
  "",
  "Sind Journalbuchungen vorhanden, liegen journal.csv und journalzeilen.csv (Buchungsdatum im Zeitraum), konten.csv,",
  "kategorien.csv, kontierung.csv, eingang_zahlungen.csv und perioden.csv bei. Eine Buchung wird ueber jahr + nr benannt;",
  "je Buchung ist die Summe der Soll-Zeilen gleich der Summe der Haben-Zeilen. Die Spalte grund in journal.csv nennt die",
  "Pflichtbegruendung (Handbuchung, Storno, Buchung von Hand bei der Klaerung). Die Spalte sha256 ist die interne",
  "Pruefsumme der Buchung (gebildet ueber interne Ids); die Unveraenderlichkeit belegt kettenpruefung.txt.",
  "",
  "Datumsspalten (Beleg-, Liefer-, Faelligkeits-, Zahlungs-, Mahn- und Buchungsdatum) sind Berliner Kalendertage; der",
  "Zeitraum der Rechnungen gilt ebenso nach Berliner Kalendertagen. Zeitstempel (Spalten ..._am, at) stehen in UTC.",
  "",
  "Die amtliche GDPdU-DTD (Version 01.09.2004) ist mitgeliefert (gdpdu-01-09-2004.dtd).",
  "",
].join("\r\n");

function fileStem(number: string): string {
  return number.replace(/[^A-Za-z0-9._-]/g, "_");
}

/** Eindeutiger Dateiname je Beleg (RE/1 und RE_1 kollidieren sonst); bei Kollision Suffix mit gekuerzter Beleg-ID. */
export function uniqueFileStem(number: string, id: string, used: Set<string>): string {
  let stem = fileStem(number);
  if (used.has(stem.toLowerCase())) stem = `${stem}-${id.slice(0, 8)}`;
  while (used.has(stem.toLowerCase())) stem += "_";
  used.add(stem.toLowerCase());
  return stem;
}

function parseBuyer(json: string | null) {
  if (!json) return null;
  try {
    const parsed = buyerSnapshotSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Datumsspalten als Berliner Kalendertag. Richtig fuer alle Speicherformen: UTC-Mitternacht (Tag bleibt), Berliner
 * Mitternacht (Tag bleibt) und echte Zeitpunkte (z. B. Festschreiben um 00:30 Berliner Zeit = dieser Berliner Tag).
 */
function formatBerlinDayDe(v: Date): string {
  const p = berlinParts(v);
  return `${String(p.day).padStart(2, "0")}.${String(p.month).padStart(2, "0")}.${p.year}`;
}

const d = (v: Date | null): string | null => (v ? formatBerlinDayDe(v) : null);

const entryRef = (e: { fiscalYear: number; seq: number } | null): string | null => (e ? `${e.fiscalYear}-${e.seq}` : null);
const yn = (v: boolean): string => (v ? "ja" : "nein");

/** Schreibt Journal, Journalzeilen, Konten, Kategorien, Kontierung, Eingangszahlungen und Perioden (seitenweise, Speicher flach). */
async function writeJournalTables(
  orgId: string,
  bookingWhere: { orgId: string; bookingDate: { gte: Date; lte: Date } },
  add: (file: string, values: CsvValue[]) => Promise<void>,
): Promise<void> {
  let cursor: string | undefined;
  for (;;) {
    const page = await dbInternal.journalEntry.findMany({
      where: bookingWhere,
      orderBy: [{ fiscalYear: "asc" }, { seq: "asc" }],
      take: JOURNAL_PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true, fiscalYear: true, seq: true, documentDate: true, bookingDate: true, text: true, origin: true, originId: true, reason: true, contentSha256: true, actor: true, createdAt: true,
        reversesEntry: { select: { fiscalYear: true, seq: true } },
        lines: {
          orderBy: { lineNo: "asc" },
          select: {
            lineNo: true, accountNumber: true, side: true, amountCents: true, taxCode: true, vatKz: true, vatBaseCents: true, categoryKey: true, euerKey: true,
            deductibleBasisPoints: true, customerId: true, text: true, settlesEntry: { select: { fiscalYear: true, seq: true } },
          },
        },
      },
    });
    if (page.length === 0) break;
    cursor = page[page.length - 1].id;
    for (const e of page) {
      await add("journal.csv", [
        e.seq, e.fiscalYear, formatBerlinDayDe(e.documentDate), formatBerlinDayDe(e.bookingDate), e.text, e.origin, e.originId, entryRef(e.reversesEntry), e.reason, e.contentSha256, e.actor,
        formatDateTimeDe(e.createdAt),
      ]);
      for (const l of e.lines) {
        await add("journalzeilen.csv", [
          e.fiscalYear, e.seq, l.lineNo, l.accountNumber, l.side, formatCentsDe(l.amountCents), l.taxCode, l.vatKz,
          l.vatBaseCents === null ? null : formatCentsDe(l.vatBaseCents), l.categoryKey, l.euerKey, l.deductibleBasisPoints, entryRef(l.settlesEntry), l.customerId, l.text,
        ]);
      }
    }
    if (page.length < JOURNAL_PAGE) break;
  }

  for (const a of await dbInternal.ledgerAccount.findMany({
    where: { orgId },
    orderBy: { number: "asc" },
    select: { number: true, name: true, kind: true, systemKey: true, defaultTaxCode: true, euerKey: true, system: true, archived: true },
  })) {
    await add("konten.csv", [a.number, a.name, a.kind, a.systemKey, a.defaultTaxCode, a.euerKey, yn(a.system), yn(a.archived)]);
  }
  for (const c of await dbInternal.bookingCategory.findMany({
    where: { orgId },
    orderBy: { key: "asc" },
    select: {
      key: true, name: true, direction: true, defaultTaxCode: true, deductibleBasisPoints: true, receiptRequired: true, recurring: true, system: true, archived: true,
      ledgerAccount: { select: { number: true } },
    },
  })) {
    await add("kategorien.csv", [
      c.key, c.name, c.direction, c.ledgerAccount?.number ?? null, c.defaultTaxCode, c.deductibleBasisPoints, yn(c.receiptRequired), yn(c.recurring), yn(c.system), yn(c.archived),
    ]);
  }

  let allocCursor: string | undefined;
  for (;;) {
    const page = await dbInternal.incomingAllocation.findMany({
      where: { orgId, incomingInvoice: { bookedEntry: { is: { bookingDate: bookingWhere.bookingDate } } } },
      orderBy: [
        { incomingInvoice: { bookedEntry: { fiscalYear: "asc" } } },
        { incomingInvoice: { bookedEntry: { seq: "asc" } } },
        { incomingInvoiceId: "asc" },
        { lineNo: "asc" },
        { id: "asc" },
      ],
      take: 500,
      ...(allocCursor ? { cursor: { id: allocCursor }, skip: 1 } : {}),
      select: {
        id: true, incomingInvoiceId: true, lineNo: true, categoryKey: true, netCents: true, taxCode: true, taxCents: true, text: true, source: true, updatedBy: true, updatedAt: true,
        incomingInvoice: { select: { bookedEntry: { select: { fiscalYear: true, seq: true } } } },
      },
    });
    if (page.length === 0) break;
    allocCursor = page[page.length - 1].id;
    for (const r of page) {
      await add("kontierung.csv", [
        r.incomingInvoiceId, r.lineNo, r.categoryKey, formatCentsDe(r.netCents), r.taxCode, formatCentsDe(r.taxCents), r.text, r.source, entryRef(r.incomingInvoice.bookedEntry),
        r.updatedBy, formatDateTimeDe(r.updatedAt),
      ]);
    }
    if (page.length < 500) break;
  }

  let payCursor: string | undefined;
  for (;;) {
    const page = await dbInternal.incomingPayment.findMany({
      where: { orgId, journalEntry: { bookingDate: bookingWhere.bookingDate } },
      orderBy: [{ journalEntry: { fiscalYear: "asc" } }, { journalEntry: { seq: "asc" } }, { id: "asc" }],
      take: 500,
      ...(payCursor ? { cursor: { id: payCursor }, skip: 1 } : {}),
      select: {
        id: true, incomingInvoiceId: true, amountCents: true, skontoCents: true, paidAt: true, moneyAccountNumber: true, reversesPaymentId: true, createdBy: true, createdAt: true,
        journalEntry: { select: { fiscalYear: true, seq: true } },
      },
    });
    if (page.length === 0) break;
    payCursor = page[page.length - 1].id;
    for (const p of page) {
      await add("eingang_zahlungen.csv", [
        p.id, p.incomingInvoiceId, formatCentsDe(p.amountCents), formatCentsDe(p.skontoCents), formatBerlinDayDe(p.paidAt), p.moneyAccountNumber, p.reversesPaymentId,
        entryRef(p.journalEntry), p.createdBy, formatDateTimeDe(p.createdAt),
      ]);
    }
    if (page.length < 500) break;
  }

  // Monate in Berliner Zeit, passend zum Buchungsdatum-Filter.
  const fromDay = berlinParts(bookingWhere.bookingDate.gte);
  const toDay = berlinParts(bookingWhere.bookingDate.lte);
  const fromKey = fromDay.year * 12 + (fromDay.month - 1);
  const toKey = toDay.year * 12 + (toDay.month - 1);
  const periods = await dbInternal.accountingPeriod.findMany({
    where: { orgId, year: { gte: Math.floor(fromKey / 12), lte: Math.floor(toKey / 12) } },
    orderBy: [{ year: "asc" }, { month: "asc" }],
    select: {
      year: true, month: true, status: true, closedAt: true, closedBy: true, reopenedAt: true, reopenedBy: true, reopenReason: true, handedOverAt: true, handedOverBy: true,
      supplementOpen: true,
    },
  });
  for (const p of periods) {
    const key = p.year * 12 + (p.month - 1);
    if (key < fromKey || key > toKey) continue;
    await add("perioden.csv", [
      p.year, p.month, p.status, p.closedAt ? formatDateTimeDe(p.closedAt) : null, p.closedBy, p.reopenedAt ? formatDateTimeDe(p.reopenedAt) : null, p.reopenedBy, p.reopenReason,
      p.handedOverAt ? formatDateTimeDe(p.handedOverAt) : null, p.handedOverBy, yn(p.supplementOpen),
    ]);
  }
}

export async function buildAuditExport(
  orgId: string,
  range: { from: Date; to: Date },
  out: Writable,
  opts: { maxInvoices?: number; maxPending?: number; maxIncoming?: number; maxIncomingBytes?: number; maxJournal?: number } = {},
): Promise<{ invoices: number }> {
  const max = opts.maxInvoices ?? AUDIT_EXPORT_MAX_INVOICES;
  const maxPending = opts.maxPending ?? AUDIT_EXPORT_MAX_PENDING;
  // Belegdatum als Berliner Kalendertag (die Zeitraumgrenzen sind Kalendertage als UTC-Datum).
  const where = {
    orgId,
    status: { not: "DRAFT" },
    number: { not: null },
    issueDate: { gte: berlinMidnight(range.from.getUTCFullYear(), range.from.getUTCMonth() + 1, range.from.getUTCDate()), lte: berlinDayEnd(range.to) },
  };
  const count = await dbInternal.invoice.count({ where });
  if (count > max) throw new AuditExportTooLargeError(count, max);
  const pending = await dbInternal.invoice.count({ where: { ...where, archivedDocuments: { none: {} } } });
  if (pending > maxPending) throw new AuditExportPendingError(pending, maxPending);
  // Eingangsrechnungen: Eingangsdatum als Berliner Kalendertag (die Zeitraumgrenzen sind UTC-Tage).
  const incomingWhere = {
    orgId,
    receivedAt: {
      gte: berlinMidnight(range.from.getUTCFullYear(), range.from.getUTCMonth() + 1, range.from.getUTCDate()),
      lte: berlinDayEnd(range.to),
    },
  };
  const incomingCount = await dbInternal.incomingInvoice.count({ where: incomingWhere });
  const maxIncoming = opts.maxIncoming ?? AUDIT_EXPORT_MAX_INCOMING;
  if (incomingCount > maxIncoming) throw new AuditExportTooLargeError(incomingCount, maxIncoming, "Eingangsrechnungen");
  const incomingBytes = (await dbInternal.incomingInvoice.aggregate({ where: incomingWhere, _sum: { originalSize: true } }))._sum.originalSize ?? 0;
  const maxIncomingBytes = opts.maxIncomingBytes ?? AUDIT_EXPORT_MAX_INCOMING_BYTES;
  if (incomingBytes > maxIncomingBytes) {
    throw new AuditExportTooLargeError(Math.ceil(incomingBytes / MIB), Math.floor(maxIncomingBytes / MIB), "MB Originaldateien der Eingangsrechnungen");
  }

  // Buchhaltung: Journal-Dateien nur, wenn die Firma Buchungen hat (Zeitraum = Buchungsdatum, Berliner Kalendertage).
  const bookingWhere = {
    orgId,
    bookingDate: {
      gte: berlinMidnight(range.from.getUTCFullYear(), range.from.getUTCMonth() + 1, range.from.getUTCDate()),
      lte: berlinDayEnd(range.to),
    },
  };
  const withJournal = (await dbInternal.journalEntry.count({ where: { orgId } })) > 0;
  if (withJournal) {
    const journalCount = await dbInternal.journalEntry.count({ where: bookingWhere });
    const maxJournal = opts.maxJournal ?? AUDIT_EXPORT_MAX_JOURNAL;
    if (journalCount > maxJournal) throw new AuditExportTooLargeError(journalCount, maxJournal, "Journalbuchungen");
  }
  const tables: readonly TableDef[] = withJournal ? [...TABLES, ...JOURNAL_TABLES] : TABLES;

  const org = await dbInternal.organization.findUnique({ where: { id: orgId }, select: { legalName: true, city: true } });
  const zip = new ZipWriter(out);
  const workDir = await mkdtemp(path.join(os.tmpdir(), "oig-audit-csv-"));
  const sinks: Record<string, CsvSink> = {};
  try {
  for (const tbl of tables) {
    if (tbl.file !== "aenderungsprotokoll.csv") sinks[tbl.file] = new CsvSink(path.join(workDir, tbl.file), csvHeader(tbl.columns));
  }
  const add = (file: string, values: CsvValue[]) => sinks[file].add(csvRow(values));
  const usedStems = new Set<string>();

  let cursor: string | undefined;
  for (;;) {
    const page = await dbInternal.invoice.findMany({
      where,
      orderBy: { id: "asc" },
      take: INVOICE_PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true, number: true, type: true, status: true, taxScheme: true, currency: true, issueDate: true, deliveryDate: true, deliveryStart: true, deliveryEnd: true, dueDate: true,
        netTotalCents: true, taxTotalCents: true, grossTotalCents: true, paidAmountCents: true, payableCents: true, finalizedAt: true,
        reversedByInvoiceId: true, correctsInvoiceId: true, xmlFormat: true, customerId: true, buyerSnapshotJson: true,
        lines: {
          orderBy: { position: "asc" },
          select: {
            position: true, lineType: true, articleNumber: true, description: true, quantityMilli: true, unit: true, unitNetPriceCents: true, unitNetPriceMilliCents: true,
            taxRate: true, taxCategory: true, discountPermille: true, discountCents: true, lineNetCents: true,
          },
        },
        payments: {
          orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }],
          select: {
            id: true, kind: true, amountCents: true, paidAt: true, method: true, reference: true, isSkonto: true, reversesPaymentId: true, reason: true,
            createdBy: true, provider: true, createdAt: true,
          },
        },
        dunnings: {
          orderBy: { level: "asc" },
          select: {
            number: true, level: true, sentAt: true, dueDate: true, interestAmountCents: true, feeCents: true, lateFeeCents: true, flatFee40Cents: true,
            pdfSha256: true, createdBy: true,
          },
        },
      },
    });
    if (page.length === 0) break;
    cursor = page[page.length - 1].id;

    // Belege zuerst: archiviert bei Bedarf (Quelle SCHEDULER) und liefert nur Archivbytes.
    for (const inv of page) {
      const stem = uniqueFileStem(inv.number ?? inv.id, inv.id, usedStems);
      await zip.addFile(`belege/${stem}.pdf`, await getArchivedInvoiceFile(orgId, inv.id, "PDF", { source: "SCHEDULER" }));
      await zip.addFile(`belege/${stem}.xml`, await getArchivedInvoiceFile(orgId, inv.id, "UBL", { source: "SCHEDULER" }));
    }

    const refIds = [...new Set(page.flatMap((i) => [i.reversedByInvoiceId, i.correctsInvoiceId]).filter((x): x is string => x !== null))];
    const refNumbers = new Map(
      (await dbInternal.invoice.findMany({ where: { orgId, id: { in: refIds } }, select: { id: true, number: true } })).map((r) => [r.id, r.number]),
    );
    const archived = await dbInternal.archivedDocument.findMany({
      where: { invoiceId: { in: page.map((i) => i.id) } },
      orderBy: [{ invoiceId: "asc" }, { kind: "asc" }],
      select: { invoiceId: true, kind: true, sha256: true, source: true, createdAt: true },
    });
    const numberOf = new Map(page.map((i) => [i.id, i.number ?? i.id]));

    for (const inv of page) {
      const nr = inv.number ?? inv.id;
      await add("rechnungen.csv", [
        nr, inv.type, inv.status, inv.taxScheme, inv.currency, formatBerlinDayDe(inv.issueDate), d(inv.deliveryDate), d(inv.dueDate),
        formatCentsDe(inv.netTotalCents), formatCentsDe(inv.taxTotalCents), formatCentsDe(inv.grossTotalCents), formatCentsDe(inv.paidAmountCents),
        formatCentsDe(inv.payableCents ?? inv.grossTotalCents),
        inv.reversedByInvoiceId ? (refNumbers.get(inv.reversedByInvoiceId) ?? null) : null,
        inv.correctsInvoiceId ? (refNumbers.get(inv.correctsInvoiceId) ?? null) : null,
        inv.xmlFormat, inv.finalizedAt ? formatDateTimeDe(inv.finalizedAt) : null,
        d(inv.deliveryStart), d(inv.deliveryEnd),
      ]);
      for (const l of inv.lines) {
        await add("positionen.csv", [
          nr, l.position, l.lineType, l.articleNumber, l.description, formatMilliDe(l.quantityMilli), l.unit, formatCentsDe(l.unitNetPriceCents),
          l.taxRate, l.taxCategory, l.discountPermille, formatCentsDe(l.discountCents), formatCentsDe(l.lineNetCents),
          l.unitNetPriceMilliCents === null ? null : formatMilliCentsDe(l.unitNetPriceMilliCents),
        ]);
      }
      for (const p of inv.payments) {
        await add("zahlungen.csv", [
          nr, p.id, p.kind, formatCentsDe(p.amountCents), formatBerlinDayDe(p.paidAt), p.method, p.reference, p.isSkonto ? "ja" : "nein", p.reversesPaymentId, p.reason,
          p.createdBy, p.provider, formatDateTimeDe(p.createdAt),
        ]);
      }
      for (const m of inv.dunnings) {
        await add("mahnungen.csv", [
          nr, m.number, m.level, formatBerlinDayDe(m.sentAt), d(m.dueDate), formatCentsDe(m.interestAmountCents), formatCentsDe(m.feeCents), formatCentsDe(m.lateFeeCents),
          formatCentsDe(m.flatFee40Cents), m.pdfSha256, m.createdBy,
        ]);
      }
      const b = parseBuyer(inv.buyerSnapshotJson);
      if (b) {
        await add("kunden.csv", [
          nr, inv.customerId, b.customerNumber ?? null, b.name, b.contactName, b.addressLine1, b.addressLine2, b.postalCode, b.city, b.countryCode, b.vatId, b.email, b.leitwegId,
        ]);
      }
    }
    for (const a of archived) {
      await add("archiv.csv", [numberOf.get(a.invoiceId) ?? a.invoiceId, a.kind, a.sha256, a.source, formatDateTimeDe(a.createdAt)]);
    }
    if (page.length < INVOICE_PAGE) break;
  }

  // Eingangsrechnungen: Originale (und ausgelesene XML bei Hybriden) ueber die hash-geprueften Lesepfade.
  const usedIncoming = new Set<string>();
  let incomingCursor: string | undefined;
  for (;;) {
    const page = await dbInternal.incomingInvoice.findMany({
      where: incomingWhere,
      orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
      take: 200,
      ...(incomingCursor ? { cursor: { id: incomingCursor }, skip: 1 } : {}),
      select: INCOMING_EXPORT_SELECT,
    });
    if (page.length === 0) break;
    incomingCursor = page[page.length - 1].id;
    for (const r of page) {
      const head = effectiveHeader(r);
      const stem = incomingStem(r, head, usedIncoming);
      const ext = originalExtension(r);
      const rel = `eingang/${stem}.${ext}`;
      await zip.addFile(rel, (await getIncomingFile(orgId, r.id, "original")).bytes);
      if (hasSeparateXml(r)) await zip.addFile(`eingang/${separateXmlFileName(stem, ext)}`, (await getIncomingFile(orgId, r.id, "xml")).bytes);
      await add("eingangsrechnungen.csv", [
        r.id, formatDateTimeDe(r.receivedAt), r.channel, rel, r.originalFileName, r.originalMime, r.originalSize, r.originalSha256, r.xmlSha256,
        r.kind, r.syntax, r.profile, r.isEInvoice ? "ja" : "nein", r.typeCode, head.number, d(head.issueDate), d(head.dueAt), head.currency,
        r.netCents === null ? null : formatCentsDe(r.netCents), r.taxCents === null ? null : formatCentsDe(r.taxCents),
        head.grossCents === null ? null : formatCentsDe(head.grossCents), head.payableCents === null ? null : formatCentsDe(head.payableCents),
        head.supplierName, r.supplierVatId, r.supplierTaxNumber, r.validationStatus, r.status, r.supplierContactId, head.manual ? "ja" : "nein",
        r.checkedAt ? formatDateTimeDe(r.checkedAt) : null, r.checkedBy, r.approvedAt ? formatDateTimeDe(r.approvedAt) : null, r.approvedBy,
        r.rejectedAt ? formatDateTimeDe(r.rejectedAt) : null, r.rejectedBy, r.rejectReason, r.paidMarkedAt ? formatDateTimeDe(r.paidMarkedAt) : null,
        r.duplicateOf ? (r.duplicateOf.number ?? r.duplicateOf.id) : null, r.docType,
      ]);
    }
    if (page.length < 200) break;
  }

  if (withJournal) await writeJournalTables(orgId, bookingWhere, add);

  // Kettenpruefung NACH dem Archivieren (die Archivierung schreibt ChangeLog-Eintraege).
  const chain = await verifyOrgChain(orgId, "EXPORT");
  const chainText = [
    "Pruefung der Hash-Kette des Aenderungsprotokolls",
    `Geprueft am: ${formatDateTimeDe(chain.checkedAt)} UTC`,
    `Ergebnis: ${chain.valid ? "GUELTIG" : "UNTERBROCHEN"}`,
    `Eintraege der Organisation: ${chain.entries}`,
    `Erster fehlerhafter Eintrag (id): ${chain.brokenEntryId ?? "-"}`,
    `Letzter Hash: ${chain.lastHash || "-"}`,
    `Dauer: ${chain.durationMs} ms`,
    "",
  ].join("\r\n");

  await zip.addFile("liesmich.txt", Buffer.from(README, "utf8"));
  for (const tbl of tables) {
    if (tbl.file === "aenderungsprotokoll.csv") continue;
    await sinks[tbl.file].close();
    await zip.addFile(tbl.file, createReadStream(sinks[tbl.file].filePath));
  }
  await zip.addFile("kettenpruefung.txt", Buffer.from(chainText, "utf8"));

  async function* changeLogRows(): AsyncGenerator<string> {
    yield csvHeader(CHANGELOG_COLUMNS);
    let lastId = 0;
    for (;;) {
      const rows = await dbInternal.changeLog.findMany({
        where: { orgId, at: { gte: range.from, lte: range.to }, id: { gt: lastId } },
        orderBy: { id: "asc" },
        take: CHANGELOG_PAGE,
        select: { id: true, at: true, entity: true, entityId: true, action: true, actor: true, prevHash: true, hash: true, diffJson: true },
      });
      if (rows.length === 0) return;
      let chunk = "";
      for (const r of rows) {
        const cells: CsvValue[] = [r.id, formatDateTimeDe(r.at), r.entity, r.entityId, r.action, r.actor, r.prevHash, r.hash, r.diffJson];
        chunk += csvRow(cells);
      }
      yield chunk;
      lastId = rows[rows.length - 1].id;
      if (rows.length < CHANGELOG_PAGE) return;
    }
  }
  await zip.addFile("aenderungsprotokoll.csv", Readable.from(changeLogRows()));

  await zip.addFile(GDPDU_DTD_FILENAME, Buffer.from(GDPDU_DTD, "utf8"));
  await zip.addFile(
    "index.xml",
    Buffer.from(
      buildIndexXml({
        supplierName: org?.legalName ?? "",
        supplierLocation: org?.city ?? "",
        comment: `Pruefer-Export ${formatDateDe(range.from)} bis ${formatDateDe(range.to)}`,
        tables,
      }),
      "utf8",
    ),
  );
  await zip.finish();
  return { invoices: count };
  } finally {
    for (const sink of Object.values(sinks)) sink.destroy();
    await rm(workDir, { recursive: true, force: true });
  }
}

/**
 * Baut den Export in eine temporaere Datei (Fehler wie Archivmanipulation oder zu grosser
 * Zeitraum treten so VOR dem ersten Byte der HTTP-Antwort auf) und liefert den Pfad.
 * Der Aufrufer loescht die Datei nach dem Senden.
 */
export async function buildAuditExportFile(
  orgId: string,
  range: { from: Date; to: Date },
  opts: { maxInvoices?: number; maxPending?: number; maxIncoming?: number; maxIncomingBytes?: number; maxJournal?: number } = {},
): Promise<{ path: string; invoices: number }> {
  rateLimit(`audit-export:${orgId}`, { limit: AUDIT_EXPORT_PER_MINUTE, windowMs: 60_000 });
  const dir = await mkdtemp(path.join(os.tmpdir(), "oig-audit-export-"));
  const file = path.join(dir, "export.zip");
  try {
    const out = createWriteStream(file);
    out.on("error", () => undefined); // Fehler erfasst der ZipWriter; hier nur gegen uncaught 'error' absichern
    try {
      const { invoices } = await buildAuditExport(orgId, range, out, opts);
      return { path: file, invoices };
    } catch (e) {
      out.destroy();
      throw e;
    }
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
}

export async function removeAuditExportFile(file: string): Promise<void> {
  await rm(path.dirname(file), { recursive: true, force: true });
}
