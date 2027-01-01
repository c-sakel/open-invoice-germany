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
import { formatRate } from "@/domain/fx/decimal";
import { createReadStream, createWriteStream, type WriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, type Writable } from "node:stream";
import { dbInternal } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { formatTaxRate } from "@/lib/tax-rate";
import { ZipWriter } from "@/lib/zip/writer";
import { getArchivedInvoiceFile } from "@/domain/invoice/archive-read";
import { getIncomingFile } from "@/domain/incoming/files";
import { readArchiveFile, sha256Hex } from "@/lib/archive/storage";
import { AUDIT_EXPORT_MAX_INCOMING, AUDIT_EXPORT_MAX_INCOMING_BYTES, AUDIT_EXPORT_PER_MINUTE } from "@/domain/incoming/limits";
import { effectiveHeader, hasSeparateXml, incomingStem, INCOMING_EXPORT_SELECT, originalExtension, separateXmlFileName } from "@/domain/incoming/export-rows";
import { berlinDayEnd, berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { periodRange } from "@/domain/accounting/report/deadlines";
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
import { INCOME_TABLES, incomeExportScope, writeIncomeTables } from "./income-tables";
import { buildIndexXml, GDPDU_DTD, GDPDU_DTD_FILENAME } from "./gdpdu/index-xml";

export const AUDIT_EXPORT_MAX_INVOICES = 20000;
/** Hoechstzahl Journalbuchungen je Export (Buchungsdatum im Zeitraum). */
export const AUDIT_EXPORT_MAX_JOURNAL = 200000;
/** Hoechstgroesse der archivierten Kontoauszuege je Export (wie `eingang/`). */
export const AUDIT_EXPORT_MAX_STATEMENT_BYTES = AUDIT_EXPORT_MAX_INCOMING_BYTES;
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

/** Ein archivierter Kontoauszug fehlt oder weicht von seiner Pruefsumme ab: der Export bricht ab (fail-closed). */
export class AuditExportStatementError extends Error {
  readonly status = 500;
  constructor() {
    super("Ein archivierter Kontoauszug fehlt oder stimmt nicht mit seiner Prüfsumme überein. Der Export wurde abgebrochen.");
    this.name = "AuditExportStatementError";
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
  amount("einzelpreis_netto"), { name: "steuersatz", type: "rate" }, t("steuerkategorie"), { name: "rabatt_promille", type: "int" }, amount("rabatt_betrag"), amount("zeilensumme_netto"),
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
  t("kurs_waehrung"), t("kurs_je_eur"), t("kurs_datum"), t("kurs_quelle"),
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
  t("zahlung_id"), t("eingang_id"), amount("betrag"), amount("skonto"), date("gezahlt_am"), int("geldkonto"), t("storno_von"), t("buchung"), t("erfasst_von"), dt("erfasst_am"), amount("kursdifferenz"),
];
const PERIOD_COLUMNS: readonly CsvColumn[] = [
  int("jahr"), int("monat"), t("status"), dt("geschlossen_am"), t("geschlossen_von"), dt("wiedergeoeffnet_am"), t("wiedergeoeffnet_von"), t("grund_wiedereroeffnung"),
  dt("uebergeben_am"), t("uebergeben_von"), t("nachtrag_offen"),
];

// Bank und Kasse (nur wenn Journalbuchungen existieren). Daten unveraendert, Tage als Berliner Kalendertag, Zeitstempel UTC.
const BANK_TX_COLUMNS: readonly CsvColumn[] = [
  t("umsatz_id"), t("konto_iban"), date("buchungstag"), date("wertstellung"), t("richtung"), amount("betrag"), t("waehrung"), t("gegenseite"), t("gegenkonto_iban"), t("verwendungszweck"),
  t("end_to_end_id"), t("bankreferenz"), t("bankbuchungsschluessel"), t("rueckgabegrund"), t("art"), t("status"), amount("zugeordnet"), t("ignoriert_grund"), t("ignoriert_von"), dt("ignoriert_am"),
  t("import_id"), t("auszugsdatei"), dt("erfasst_am"),
];
const BANK_ASSIGNMENT_COLUMNS: readonly CsvColumn[] = [
  t("zuordnung_id"), t("umsatz_id"), t("art"), t("ziel"), amount("betrag"), t("kategorie"), t("steuerschluessel"), t("eingang_id"), t("eingang_zahlung_id"), t("buchung"),
  t("gegenumsatz_id"), t("regel_id"), t("aufhebung_von"), t("grund"), t("text"), t("erfasst_von"), dt("erfasst_am"),
  t("einnahme_id"), t("einnahme_zahlung_id"), t("eingetragene_zahlung"),
];
const BANK_BALANCE_COLUMNS: readonly CsvColumn[] = [
  t("import_id"), t("konto_iban"), t("auszug"), t("saldoart"), date("saldodatum"), amount("saldo"), t("waehrung"), dt("erfasst_am"),
];
const BANK_RULE_COLUMNS: readonly CsvColumn[] = [
  t("regel_id"), t("name"), int("prioritaet"), t("aktiv"), t("archiviert"), t("richtung"), t("konto_iban"), t("gegenkonto_iban_hmac"), t("text_enthaelt"), amount("betrag_min"), amount("betrag_max"),
  t("kategorie"), t("steuerschluessel"), t("autobuchung"), amount("autobuchung_max"), dt("autobuchung_seit"), t("erstellt_von"), t("geaendert_von"), dt("erstellt_am"), dt("geaendert_am"),
];
const BANK_RULE_HIT_COLUMNS: readonly CsvColumn[] = [t("treffer_id"), t("regel_id"), t("umsatz_id"), t("ergebnis"), t("grund"), t("zuordnung_id"), dt("erfasst_am")];
const CASH_BOOK_COLUMNS: readonly CsvColumn[] = [t("kassenbuch_id"), t("name"), int("konto"), t("waehrung"), t("archiviert"), t("erstellt_von"), dt("erstellt_am")];
const CASH_ENTRY_COLUMNS: readonly CsvColumn[] = [
  t("kassenbuch_id"), int("nr"), date("datum"), t("richtung"), amount("betrag"), t("art"), t("kategorie"), t("steuerschluessel"), t("text"), t("buchung"), int("storno_von_nr"),
  t("zuordnung_id"), t("erfasst_von"), dt("erfasst_am"), t("aufteilung"),
];
const CASH_COUNT_COLUMNS: readonly CsvColumn[] = [
  t("kassenbuch_id"), date("datum"), amount("gezaehlt"), amount("buchbestand"), amount("differenz"), int("differenz_nr"), t("bemerkung"), t("erfasst_von"), dt("erfasst_am"),
];

// Anlagen und Meldungen (nur wenn Journalbuchungen existieren). Daten unveraendert, Tage als Berliner Kalendertag, Zeitstempel UTC.
// Interne Notizen (Notizfeld des Anlageguts, Notiz der Meldung) sind nie enthalten.
const ASSET_COLUMNS: readonly CsvColumn[] = [
  t("anlage_id"), int("nr"), t("bezeichnung"), t("inventarnummer"), t("gruppe"), t("methode"), t("quelle"), date("anschaffungsdatum"), amount("anschaffungskosten"), int("nutzungsdauer_monate"),
  int("konto"), t("anschaffungsbuchung"), amount("altbestand_restbuchwert"), int("altbestand_restmonate"), t("eroeffnungsbuchung"), int("sammelposten_jahr"),
  t("erfasst_von"), t("geaendert_von"), dt("erfasst_am"), dt("geaendert_am"),
];
const ASSET_EVENT_COLUMNS: readonly CsvColumn[] = [
  t("ereignis_id"), t("anlage_id"), int("anlage_nr"), t("art"), int("jahr"), date("ereignisdatum"), amount("betrag"), int("monate"), t("abgangsart"), t("buchung"), t("storno_von"),
  t("ereignisschluessel"), t("grund"), t("erfasst_von"), dt("erfasst_am"),
];
const TAX_REPORT_COLUMNS: readonly CsvColumn[] = [
  t("meldung_id"), t("art"), int("jahr"), t("zeitraum"), t("formularversion"), t("werte_json"), t("werte_sha256"), t("quell_sha256"), t("vorlaeufig"), t("berichtigung"), t("ersetzt_meldung"),
  t("erfasst_von"), dt("erfasst_am"),
];
const EUER_YEAR_COLUMNS: readonly CsvColumn[] = [
  t("entscheidung_id"), t("buchung"), int("zieljahr"), date("faelligkeit"), t("entscheidung"), t("kategorie"), t("grund"), t("widerruf_von"), t("erfasst_von"), dt("erfasst_am"),
];
const SUPPLIER_RULE_COLUMNS: readonly CsvColumn[] = [
  t("vorgabe_id"), t("merkmal"), t("merkmal_wert"), t("lieferant"), t("kategorie"), t("steuerschluessel"), dt("vergessen_bis"), t("erstellt_von"), t("geaendert_von"), dt("erstellt_am"), dt("geaendert_am"),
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
  { file: "beleg_vorgaben.csv", name: "Vorgaben fuer Belegvorschlaege", description: "Vorgaben je Lieferant fuer Buchungsvorschlaege (aktueller Stand): feste Kategorie oder Stichtag, bis zu dem fruehere Buchungen nicht mehr als Vorlage dienen; merkmal IBAN nur als Pruefwert (HMAC)", columns: SUPPLIER_RULE_COLUMNS },
];

export const BANK_CASH_TABLES: readonly TableDef[] = [
  { file: "bank_umsaetze.csv", name: "Bankumsaetze", description: "Importierte Bankumsaetze mit Buchungstag im Zeitraum (Gutschriften und Belastungen, unveraendert uebernommen); auszugsdatei nennt die archivierte Auszugsdatei im Ordner kontoauszuege/", columns: BANK_TX_COLUMNS },
  { file: "bank_zuordnungen.csv", name: "Bankzuordnungen", description: "Zuordnungen der Bankumsaetze des Zeitraums (art ASSIGN) und ihre Aufhebungen (art UNDO, aufhebung_von nennt die aufgehobene Zuordnung); buchung = Journalbuchung jahr-nr; eingetragene_zahlung nennt bei ziel RECORDED die schon vorhandene Zahlung (order: Bestellung des Shops, payment: Zahlung)", columns: BANK_ASSIGNMENT_COLUMNS },
  { file: "bank_salden.csv", name: "Banksalden", description: "Salden aus den Kontoauszuegen mit Saldodatum im Zeitraum (OPBD Anfang, CLBD Schluss, ITBD Zwischen, CLAV verfuegbar, PRCD Vortag, ITAV Zwischen verfuegbar)", columns: BANK_BALANCE_COLUMNS },
  { file: "bank_regeln.csv", name: "Bankregeln", description: "Zuordnungsregeln der Firma (aktueller Stand; Autobuchungen tragen ihre Regel in bank_zuordnungen.csv)", columns: BANK_RULE_COLUMNS },
  { file: "bank_regeltreffer.csv", name: "Bankregeltreffer", description: "Trefferprotokoll der Regeln zu den Bankumsaetzen des Zeitraums (ergebnis SUGGESTED, AUTO_BOOKED, AUTO_SKIPPED)", columns: BANK_RULE_HIT_COLUMNS },
  { file: "kassen.csv", name: "Kassenbuecher", description: "Kassenbuecher der Firma mit Kassenkonto (aktueller Stand)", columns: CASH_BOOK_COLUMNS },
  { file: "kassenbuch.csv", name: "Kassenbuch", description: "Kasseneintraege mit Datum im Zeitraum (lueckenlos je Kassenbuch nummeriert; Korrekturen als Gegeneintrag, storno_von_nr nennt den korrigierten Eintrag; aufteilung nennt bei mehreren Kategorien die Teile als JSON, kategorie dann die wichtigste)", columns: CASH_ENTRY_COLUMNS },
  { file: "kassenzaehlungen.csv", name: "Kassenzaehlungen", description: "Kassenzaehlungen (Kassensturz) mit Datum im Zeitraum; differenz_nr nennt den Ausgleichseintrag in kassenbuch.csv", columns: CASH_COUNT_COLUMNS },
];

export const ASSET_TAX_TABLES: readonly TableDef[] = [
  { file: "anlagen.csv", name: "Anlagegueter", description: "Anlagegueter der Firma mit Anschaffungsdatum bis Ende des Zeitraums (auch stornierte und abgegangene; Anschaffungskosten, Methode, Konto, Altbestand); Notizen sind nicht enthalten", columns: ASSET_COLUMNS },
  { file: "anlagen_ereignisse.csv", name: "Anlageereignisse", description: "Ereignisse der Anlagegueter mit Datum im Zeitraum: Jahres-AfA (art DEPRECIATION, je Lauf eine Buchung), Abgang (DISPOSAL), Storno des Anlageguts (CANCEL) und Gegenbuchung einer AfA (REVERSAL, storno_von nennt die stornierte AfA); buchung = Journalbuchung jahr-nr", columns: ASSET_EVENT_COLUMNS },
  { file: "steuermeldungen.csv", name: "Steuermeldungen", description: "Als uebermittelt markierte Meldungen (USTVA, ZM, EUER, SVZ), deren Meldezeitraum (Monat, Quartal oder Jahr) den Zeitraum beruehrt: festgehaltene Werte als JSON samt SHA-256 der Werte und der Quellbuchungen; eine Berichtigung ist eine eigene Zeile (ersetzt_meldung)", columns: TAX_REPORT_COLUMNS },
  { file: "euer_jahreszuordnung.csv", name: "EUER Jahreszuordnung", description: "Entscheidungen zur Jahreszuordnung von Zahlungen um den Jahreswechsel (10-Tage-Regel, Paragraph 11 EStG) zu Buchungen mit Buchungsdatum im Zeitraum oder mit Zieljahr im Zeitraum; ein Widerruf ist eine eigene Zeile (widerruf_von nennt die widerrufene Entscheidung)", columns: EUER_YEAR_COLUMNS },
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
  "Hat die Firma Einnahmen ohne eigene Rechnung aus diesem Programm erfasst, liegen einnahmen.csv, einnahmen_betraege.csv und",
  "einnahmen_zahlungen.csv bei; einnahmen/ enthaelt die unveraendert abgelegten Originale (Name = einnahme_id). journal.csv verweist",
  "ueber herkunft INCOME und INCOME_PAYMENT samt herkunfts_id auf diese Tabellen.",
  "",
  "Sind Journalbuchungen vorhanden, liegen journal.csv und journalzeilen.csv (Buchungsdatum im Zeitraum), konten.csv,",
  "kategorien.csv, kontierung.csv, eingang_zahlungen.csv, perioden.csv und beleg_vorgaben.csv bei. Eine Buchung wird ueber jahr + nr benannt;",
  "je Buchung ist die Summe der Soll-Zeilen gleich der Summe der Haben-Zeilen. Die Spalte grund in journal.csv nennt die",
  "Pflichtbegruendung (Handbuchung, Storno, Buchung von Hand bei der Klaerung). Die Spalte sha256 ist die interne",
  "Pruefsumme der Buchung (gebildet ueber interne Ids); die Unveraenderlichkeit belegt kettenpruefung.txt.",
  "",
  "Sind Journalbuchungen vorhanden, liegen zusaetzlich bank_umsaetze.csv, bank_zuordnungen.csv, bank_salden.csv, bank_regeln.csv,",
  "bank_regeltreffer.csv, kassen.csv, kassenbuch.csv und kassenzaehlungen.csv bei (Umsaetze, Zuordnungen, Regeltreffer, Kassenbucheintraege",
  "und -zaehlungen mit Datum im Zeitraum; Regeln und Kassenbuecher im aktuellen Stand). Die archivierten Kontoauszuege des Zeitraums liegen",
  "unveraendert im Ordner kontoauszuege/ (Dateiname = SHA-256 des Inhalts); bank_umsaetze.csv nennt je Umsatz die Auszugsdatei. Zuordnungen",
  "verweisen ueber die Spalte buchung (jahr-nr) auf journal.csv; eine Aufhebung ist eine eigene Zeile (art UNDO), keine Aenderung der alten.",
  "Die Bemerkung zu einer Kassenzaehlung (kassenzaehlungen.csv, Spalte bemerkung) ist Teil des Zaehlprotokolls und steht im Export.",
  "Die Werte sind unveraendert uebernommen (ohne Formelschutz).",
  "",
  "Sind Journalbuchungen vorhanden, liegen ausserdem anlagen.csv, anlagen_ereignisse.csv, steuermeldungen.csv und euer_jahreszuordnung.csv bei.",
  "anlagen.csv nennt alle Anlagegueter mit Anschaffungsdatum bis Ende des Zeitraums (auch stornierte und abgegangene), anlagen_ereignisse.csv die",
  "Ereignisse mit Datum im Zeitraum (Jahres-AfA, Abgang, Storno, Gegenbuchung einer AfA; buchung = jahr-nr aus journal.csv). Die Jahres-AfA-Laeufe",
  "stehen zusaetzlich mit Summe und Anzahl im Aenderungsprotokoll (entity DEPRECIATION_RUN). steuermeldungen.csv enthaelt die als uebermittelt",
  "markierten Meldungen (Meldezeitraum im Zeitraum, nicht der Erfassungszeitpunkt) mit den festgehaltenen Werten als JSON (werte_json) und deren SHA-256; eine Berichtigung ist eine",
  "eigene Zeile. euer_jahreszuordnung.csv enthaelt die Entscheidungen zur Jahreszuordnung von Zahlungen um den Jahreswechsel (10-Tage-Regel) zu Buchungen",
  "im Zeitraum oder mit Zieljahr im Zeitraum (buchung verweist dann ggf. auf journal.csv des Exports des Nachbarjahres); ein Widerruf ist eine eigene Zeile. Notizen zu Anlagegut und Meldung sind nie enthalten. Die Werte sind unveraendert uebernommen (ohne Formelschutz).",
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
        id: true, incomingInvoiceId: true, amountCents: true, skontoCents: true, fxDifferenceCents: true, paidAt: true, moneyAccountNumber: true, reversesPaymentId: true, createdBy: true, createdAt: true,
        journalEntry: { select: { fiscalYear: true, seq: true } },
      },
    });
    if (page.length === 0) break;
    payCursor = page[page.length - 1].id;
    for (const p of page) {
      await add("eingang_zahlungen.csv", [
        p.id, p.incomingInvoiceId, formatCentsDe(p.amountCents), formatCentsDe(p.skontoCents), formatBerlinDayDe(p.paidAt), p.moneyAccountNumber, p.reversesPaymentId,
        entryRef(p.journalEntry), p.createdBy, formatDateTimeDe(p.createdAt), formatCentsDe(p.fxDifferenceCents),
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

  for (const r of await dbInternal.incomingSupplierRule.findMany({ where: { orgId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })) {
    await add("beleg_vorgaben.csv", [
      r.id, r.kind, r.key, r.label, r.categoryKey, r.taxCode, r.forgetBefore ? formatDateTimeDe(r.forgetBefore) : null, r.createdBy, r.updatedBy, formatDateTimeDe(r.createdAt), formatDateTimeDe(r.updatedAt),
    ]);
  }
}

/** Meldezeitraum (Monat `MM`, Quartal `Qn`, sonst das ganze Jahr: EUER, SVZ) als Berliner Tage ueberschneidet das Fenster? */
function reportPeriodOverlaps(year: number, periodKey: string, window: { gte: Date; lte: Date }): boolean {
  let from = berlinMidnight(year, 1, 1);
  let to = berlinMidnight(year + 1, 1, 1);
  if (/^(0[1-9]|1[0-2])$/.test(periodKey) || /^Q[1-4]$/.test(periodKey)) {
    const r = periodRange(year, periodKey);
    from = r.from;
    to = r.to;
  }
  return from.getTime() <= window.lte.getTime() && to.getTime() > window.gte.getTime();
}

/** Schreibt Anlagegueter, Anlageereignisse, festgehaltene Meldungen und 10-Tage-Entscheidungen (seitenweise, Speicher flach). */
async function writeAssetTaxTables(orgId: string, window: { gte: Date; lte: Date }, add: (file: string, values: CsvValue[]) => Promise<void>): Promise<void> {
  const PAGE = 500;
  let cursor: string | undefined;
  for (;;) {
    const page = await dbInternal.fixedAsset.findMany({
      where: { orgId, acquisitionDate: { lte: window.lte } },
      orderBy: [{ number: "asc" }, { id: "asc" }],
      take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true, number: true, name: true, inventoryNo: true, group: true, method: true, source: true, acquisitionDate: true, costCents: true, usefulLifeMonths: true,
        openingBookValueCents: true, openingRemainingMonths: true, poolYear: true, createdBy: true, updatedBy: true, createdAt: true, updatedAt: true,
        ledgerAccount: { select: { number: true } },
        acquisitionLine: { select: { entry: { select: { fiscalYear: true, seq: true } } } },
        openingEntry: { select: { fiscalYear: true, seq: true } },
      },
    });
    if (page.length === 0) break;
    cursor = page[page.length - 1].id;
    for (const a of page) {
      await add("anlagen.csv", [
        a.id, a.number, a.name, a.inventoryNo, a.group, a.method, a.source, formatBerlinDayDe(a.acquisitionDate), formatCentsDe(a.costCents), a.usefulLifeMonths, a.ledgerAccount.number,
        entryRef(a.acquisitionLine?.entry ?? null), a.openingBookValueCents === null ? null : formatCentsDe(a.openingBookValueCents), a.openingRemainingMonths, entryRef(a.openingEntry), a.poolYear,
        a.createdBy, a.updatedBy, formatDateTimeDe(a.createdAt), formatDateTimeDe(a.updatedAt),
      ]);
    }
    if (page.length < PAGE) break;
  }

  let eventCursor: string | undefined;
  for (;;) {
    const page = await dbInternal.assetEvent.findMany({
      where: { orgId, eventDate: window },
      orderBy: [{ eventDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      take: PAGE,
      ...(eventCursor ? { cursor: { id: eventCursor }, skip: 1 } : {}),
      select: {
        id: true, assetId: true, kind: true, year: true, eventDate: true, amountCents: true, months: true, disposalKind: true, reversesEventId: true, eventKey: true, reason: true, createdBy: true, createdAt: true,
        asset: { select: { number: true } },
        journalEntry: { select: { fiscalYear: true, seq: true } },
      },
    });
    if (page.length === 0) break;
    eventCursor = page[page.length - 1].id;
    for (const e of page) {
      await add("anlagen_ereignisse.csv", [
        e.id, e.assetId, e.asset.number, e.kind, e.year, formatBerlinDayDe(e.eventDate), formatCentsDe(e.amountCents), e.months, e.disposalKind, entryRef(e.journalEntry), e.reversesEventId,
        e.eventKey, e.reason, e.createdBy, formatDateTimeDe(e.createdAt),
      ]);
    }
    if (page.length < PAGE) break;
  }

  let reportCursor: string | undefined;
  for (;;) {
    const page = await dbInternal.taxReportSnapshot.findMany({
      where: { orgId, year: { gte: berlinParts(window.gte).year, lte: berlinParts(window.lte).year } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 200,
      ...(reportCursor ? { cursor: { id: reportCursor }, skip: 1 } : {}),
      select: { id: true, kind: true, year: true, periodKey: true, formVersion: true, valuesJson: true, valuesSha256: true, sourceSha256: true, partial: true, corrected: true, supersedesId: true, createdBy: true, createdAt: true },
    });
    if (page.length === 0) break;
    reportCursor = page[page.length - 1].id;
    for (const r of page) {
      if (!reportPeriodOverlaps(r.year, r.periodKey, window)) continue;
      await add("steuermeldungen.csv", [
        r.id, r.kind, r.year, r.periodKey, r.formVersion, r.valuesJson, r.valuesSha256, r.sourceSha256, yn(r.partial), yn(r.corrected), r.supersedesId, r.createdBy, formatDateTimeDe(r.createdAt),
      ]);
    }
    if (page.length < 200) break;
  }

  // Entscheidungen zu Buchungen im Zeitraum ODER mit Zieljahr im Zeitraum (der Nachweis gehört auch in das Jahr, dessen
  // Gewinn die Zahlung nach der 10-Tage-Regel betrifft).
  const decisionYears = { gte: berlinParts(window.gte).year, lte: berlinParts(window.lte).year };
  let decisionCursor: string | undefined;
  for (;;) {
    const page = await dbInternal.euerYearDecision.findMany({
      where: { orgId, OR: [{ journalEntry: { bookingDate: window } }, { targetYear: decisionYears }] },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: PAGE,
      ...(decisionCursor ? { cursor: { id: decisionCursor }, skip: 1 } : {}),
      select: {
        id: true, targetYear: true, dueDate: true, decision: true, categoryKey: true, reason: true, refDecisionId: true, createdBy: true, createdAt: true,
        journalEntry: { select: { fiscalYear: true, seq: true } },
      },
    });
    if (page.length === 0) break;
    decisionCursor = page[page.length - 1].id;
    for (const x of page) {
      await add("euer_jahreszuordnung.csv", [
        x.id, entryRef(x.journalEntry), x.targetYear, formatBerlinDayDe(x.dueDate), x.decision, x.categoryKey, x.reason, x.refDecisionId, x.createdBy, formatDateTimeDe(x.createdAt),
      ]);
    }
    if (page.length < PAGE) break;
  }
}

/** Bytes der archivierten Auszuege eines Imports: [{sha256, path, size}] aus archiveJson (fremde/defekte Formen -> leer). */
function parseArchiveJson(json: string | null): { sha256: string; path: string; size: number }[] {
  if (!json) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    const out: { sha256: string; path: string; size: number }[] = [];
    for (const item of parsed) {
      if (typeof item !== "object" || item === null) continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.sha256 === "string" && /^[0-9a-f]{64}$/.test(rec.sha256) && typeof rec.path === "string" && typeof rec.size === "number") {
        out.push({ sha256: rec.sha256, path: rec.path, size: rec.size });
      }
    }
    return out;
  } catch {
    return [];
  }
}

const statementName = (sha256: string): string => `kontoauszuege/${sha256}.xml`;

type Window = { gte: Date; lte: Date };

/** Importe mit archivierten Auszuegen, die Umsaetze oder den Zeitraum des Exports betreffen. */
function statementImportWhere(orgId: string, window: Window) {
  return {
    orgId,
    archiveJson: { not: null },
    OR: [{ transactions: { some: { bookingDate: window } } }, { periodFrom: { lte: window.lte }, periodTo: { gte: window.gte } }],
  };
}

/** Eindeutige archivierte Auszuege des Zeitraums (nach SHA-256) mit Summe der Bytes laut Archivvermerk. */
async function statementFiles(orgId: string, window: Window): Promise<{ files: Map<string, { path: string; size: number }>; bytes: number }> {
  const files = new Map<string, { path: string; size: number }>();
  let cursor: string | undefined;
  for (;;) {
    const page = await dbInternal.bankStatementImport.findMany({
      where: statementImportWhere(orgId, window),
      orderBy: { id: "asc" },
      take: 200,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, archiveJson: true },
    });
    if (page.length === 0) break;
    cursor = page[page.length - 1].id;
    for (const imp of page) for (const f of parseArchiveJson(imp.archiveJson)) if (!files.has(f.sha256)) files.set(f.sha256, { path: f.path, size: f.size });
    if (page.length < 200) break;
  }
  let bytes = 0;
  for (const f of files.values()) bytes += f.size;
  return { files, bytes };
}

/** Schreibt die Bank- und Kassentabellen (seitenweise, Speicher flach). */
async function writeBankCashTables(orgId: string, window: Window, add: (file: string, values: CsvValue[]) => Promise<void>): Promise<void> {
  const PAGE = 500;
  const archiveOf = new Map<string, string>();
  let cursor: string | undefined;
  for (;;) {
    const page = await dbInternal.bankTransaction.findMany({
      where: { orgId, bookingDate: window },
      orderBy: [{ bookingDate: "asc" }, { id: "asc" }],
      take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true, accountIban: true, bookingDate: true, valueDate: true, direction: true, amountCents: true, currency: true, counterpartyName: true, counterpartyIban: true, remittance: true,
        endToEndId: true, acctSvcrRef: true, bankTxCode: true, returnReason: true, kind: true, status: true, allocatedCents: true, ignoredReason: true, ignoredBy: true, ignoredAt: true,
        importId: true, createdAt: true, import: { select: { archiveJson: true } },
      },
    });
    if (page.length === 0) break;
    cursor = page[page.length - 1].id;
    for (const r of page) {
      let files = archiveOf.get(r.importId);
      if (files === undefined) {
        files = parseArchiveJson(r.import.archiveJson).map((f) => statementName(f.sha256)).join(",");
        archiveOf.set(r.importId, files);
      }
      await add("bank_umsaetze.csv", [
        r.id, r.accountIban, formatBerlinDayDe(r.bookingDate), d(r.valueDate), r.direction, formatCentsDe(r.amountCents), r.currency, r.counterpartyName, r.counterpartyIban, r.remittance,
        r.endToEndId, r.acctSvcrRef, r.bankTxCode, r.returnReason, r.kind, r.status, formatCentsDe(r.allocatedCents), r.ignoredReason, r.ignoredBy,
        r.ignoredAt ? formatDateTimeDe(r.ignoredAt) : null, r.importId, files === "" ? null : files, formatDateTimeDe(r.createdAt),
      ]);
    }
    if (page.length < PAGE) break;
  }

  let cursor2: string | undefined;
  for (;;) {
    const page = await dbInternal.bankAssignment.findMany({
      where: { orgId, transaction: { bookingDate: window } },
      orderBy: [{ transaction: { bookingDate: "asc" } }, { createdAt: "asc" }, { id: "asc" }],
      take: PAGE,
      ...(cursor2 ? { cursor: { id: cursor2 }, skip: 1 } : {}),
      select: {
        id: true, transactionId: true, kind: true, target: true, amountCents: true, categoryKey: true, taxCode: true, incomingInvoiceId: true, incomingPaymentId: true,
        counterpartTransactionId: true, ruleId: true, refAssignmentId: true, reason: true, text: true, createdBy: true, createdAt: true, incomeId: true, incomePaymentId: true, recordedKey: true,
        journalEntry: { select: { fiscalYear: true, seq: true } },
      },
    });
    if (page.length === 0) break;
    cursor2 = page[page.length - 1].id;
    for (const a of page) {
      await add("bank_zuordnungen.csv", [
        a.id, a.transactionId, a.kind, a.target, formatCentsDe(a.amountCents), a.categoryKey, a.taxCode, a.incomingInvoiceId, a.incomingPaymentId, entryRef(a.journalEntry),
        a.counterpartTransactionId, a.ruleId, a.refAssignmentId, a.reason, a.text, a.createdBy, formatDateTimeDe(a.createdAt), a.incomeId, a.incomePaymentId, a.recordedKey,
      ]);
    }
    if (page.length < PAGE) break;
  }

  let cursor3: string | undefined;
  for (;;) {
    const page = await dbInternal.bankStatementBalance.findMany({
      where: { orgId, balanceDate: window },
      orderBy: [{ balanceDate: "asc" }, { id: "asc" }],
      take: PAGE,
      ...(cursor3 ? { cursor: { id: cursor3 }, skip: 1 } : {}),
      select: { id: true, importId: true, accountIban: true, statementRef: true, code: true, balanceDate: true, amountCents: true, currency: true, createdAt: true },
    });
    if (page.length === 0) break;
    cursor3 = page[page.length - 1].id;
    for (const b of page) {
      await add("bank_salden.csv", [b.importId, b.accountIban, b.statementRef, b.code, formatBerlinDayDe(b.balanceDate), formatCentsDe(b.amountCents), b.currency, formatDateTimeDe(b.createdAt)]);
    }
    if (page.length < PAGE) break;
  }

  for (const r of await dbInternal.bankRule.findMany({
    where: { orgId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true, name: true, priority: true, active: true, archived: true, direction: true, accountIban: true, counterpartyIbanHash: true, textContains: true, amountMinCents: true,
      amountMaxCents: true, categoryKey: true, taxCode: true, autoBook: true, autoBookMaxCents: true, autoBookEnabledAt: true, createdBy: true, updatedBy: true, createdAt: true, updatedAt: true,
    },
  })) {
    await add("bank_regeln.csv", [
      r.id, r.name, r.priority, yn(r.active), yn(r.archived), r.direction, r.accountIban, r.counterpartyIbanHash, r.textContains,
      r.amountMinCents === null ? null : formatCentsDe(r.amountMinCents), r.amountMaxCents === null ? null : formatCentsDe(r.amountMaxCents), r.categoryKey, r.taxCode, yn(r.autoBook),
      r.autoBookMaxCents === null ? null : formatCentsDe(r.autoBookMaxCents), r.autoBookEnabledAt ? formatDateTimeDe(r.autoBookEnabledAt) : null, r.createdBy, r.updatedBy,
      formatDateTimeDe(r.createdAt), formatDateTimeDe(r.updatedAt),
    ]);
  }

  let cursor4: string | undefined;
  for (;;) {
    const page = await dbInternal.bankRuleHit.findMany({
      where: { orgId, transaction: { bookingDate: window } },
      orderBy: [{ transaction: { bookingDate: "asc" } }, { createdAt: "asc" }, { id: "asc" }],
      take: PAGE,
      ...(cursor4 ? { cursor: { id: cursor4 }, skip: 1 } : {}),
      select: { id: true, ruleId: true, transactionId: true, outcome: true, reasonCode: true, assignmentId: true, createdAt: true },
    });
    if (page.length === 0) break;
    cursor4 = page[page.length - 1].id;
    for (const h of page) await add("bank_regeltreffer.csv", [h.id, h.ruleId, h.transactionId, h.outcome, h.reasonCode, h.assignmentId, formatDateTimeDe(h.createdAt)]);
    if (page.length < PAGE) break;
  }

  for (const b of await dbInternal.cashBook.findMany({
    where: { orgId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, name: true, currency: true, archived: true, createdBy: true, createdAt: true, ledgerAccount: { select: { number: true } } },
  })) {
    await add("kassen.csv", [b.id, b.name, b.ledgerAccount.number, b.currency, yn(b.archived), b.createdBy, formatDateTimeDe(b.createdAt)]);
  }

  let cursor5: string | undefined;
  for (;;) {
    const page = await dbInternal.cashEntry.findMany({
      where: { orgId, entryDate: window },
      orderBy: [{ cashBookId: "asc" }, { seq: "asc" }],
      take: PAGE,
      ...(cursor5 ? { cursor: { id: cursor5 }, skip: 1 } : {}),
      select: {
        id: true, cashBookId: true, seq: true, entryDate: true, direction: true, amountCents: true, kind: true, categoryKey: true, taxCode: true, splitJson: true, text: true, bankAssignmentId: true,
        createdBy: true, createdAt: true, journalEntry: { select: { fiscalYear: true, seq: true } }, reversesCashEntry: { select: { seq: true } },
      },
    });
    if (page.length === 0) break;
    cursor5 = page[page.length - 1].id;
    for (const e of page) {
      await add("kassenbuch.csv", [
        e.cashBookId, e.seq, formatBerlinDayDe(e.entryDate), e.direction, formatCentsDe(e.amountCents), e.kind, e.categoryKey, e.taxCode, e.text, entryRef(e.journalEntry),
        e.reversesCashEntry?.seq ?? null, e.bankAssignmentId, e.createdBy, formatDateTimeDe(e.createdAt), e.splitJson,
      ]);
    }
    if (page.length < PAGE) break;
  }

  let cursor6: string | undefined;
  for (;;) {
    const page = await dbInternal.cashCount.findMany({
      where: { orgId, countDate: window },
      orderBy: [{ cashBookId: "asc" }, { countDate: "asc" }, { id: "asc" }],
      take: PAGE,
      ...(cursor6 ? { cursor: { id: cursor6 }, skip: 1 } : {}),
      select: { id: true, cashBookId: true, countDate: true, countedCents: true, bookBalanceCents: true, differenceCents: true, note: true, createdBy: true, createdAt: true, differenceEntry: { select: { seq: true } } },
    });
    if (page.length === 0) break;
    cursor6 = page[page.length - 1].id;
    for (const c of page) {
      await add("kassenzaehlungen.csv", [
        c.cashBookId, formatBerlinDayDe(c.countDate), formatCentsDe(c.countedCents), formatCentsDe(c.bookBalanceCents), formatCentsDe(c.differenceCents), c.differenceEntry?.seq ?? null,
        c.note, c.createdBy, formatDateTimeDe(c.createdAt),
      ]);
    }
    if (page.length < PAGE) break;
  }
}

export async function buildAuditExport(
  orgId: string,
  range: { from: Date; to: Date },
  out: Writable,
  opts: { maxInvoices?: number; maxPending?: number; maxIncoming?: number; maxIncomingBytes?: number; maxJournal?: number; maxStatementBytes?: number } = {},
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

  // Einnahmen ohne eigene Rechnung: dieselben Grenzen wie bei den Eingangsrechnungen.
  const incomes = await incomeExportScope(orgId, incomingWhere.receivedAt);
  if (incomes.count > maxIncoming) throw new AuditExportTooLargeError(incomes.count, maxIncoming, "Einnahmen");
  if (incomes.bytes > maxIncomingBytes) {
    throw new AuditExportTooLargeError(Math.ceil(incomes.bytes / MIB), Math.floor(maxIncomingBytes / MIB), "MB Originaldateien der Einnahmen");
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
  // Bank und Kasse: nur mit Buchungen; Auszuege des Zeitraums mit Byte-Grenze wie eingang/.
  let statements: Map<string, { path: string; size: number }> = new Map();
  if (withJournal) {
    const bankCount = await dbInternal.bankTransaction.count({ where: { orgId, bookingDate: bookingWhere.bookingDate } });
    const maxJournal = opts.maxJournal ?? AUDIT_EXPORT_MAX_JOURNAL;
    if (bankCount > maxJournal) throw new AuditExportTooLargeError(bankCount, maxJournal, "Bankumsätze");
    const found = await statementFiles(orgId, bookingWhere.bookingDate);
    const maxStatementBytes = opts.maxStatementBytes ?? AUDIT_EXPORT_MAX_STATEMENT_BYTES;
    if (found.bytes > maxStatementBytes) {
      throw new AuditExportTooLargeError(Math.ceil(found.bytes / MIB), Math.floor(maxStatementBytes / MIB), "MB archivierte Kontoauszüge");
    }
    statements = found.files;
  }
  const baseTables: readonly TableDef[] = incomes.any ? [...TABLES, ...INCOME_TABLES] : TABLES;
  const tables: readonly TableDef[] = withJournal ? [...baseTables, ...JOURNAL_TABLES, ...BANK_CASH_TABLES, ...ASSET_TAX_TABLES] : baseTables;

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
          formatTaxRate(l.taxRate), l.taxCategory, l.discountPermille, formatCentsDe(l.discountCents), formatCentsDe(l.lineNetCents),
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
        head.netCents === null ? null : formatCentsDe(head.netCents), head.taxCents === null ? null : formatCentsDe(head.taxCents),
        head.grossCents === null ? null : formatCentsDe(head.grossCents), head.payableCents === null ? null : formatCentsDe(head.payableCents),
        head.supplierName, head.supplierVatId, r.supplierTaxNumber, r.validationStatus, r.status, r.supplierContactId, head.manual ? "ja" : "nein",
        r.checkedAt ? formatDateTimeDe(r.checkedAt) : null, r.checkedBy, r.approvedAt ? formatDateTimeDe(r.approvedAt) : null, r.approvedBy,
        r.rejectedAt ? formatDateTimeDe(r.rejectedAt) : null, r.rejectedBy, r.rejectReason, r.paidMarkedAt ? formatDateTimeDe(r.paidMarkedAt) : null,
        r.duplicateOf ? (r.duplicateOf.number ?? r.duplicateOf.id) : null, r.docType,
        r.fxCurrency, r.fxRateMicros === null ? null : formatRate(r.fxRateMicros, "de-DE"), r.fxRateDate ? r.fxRateDate.toISOString().slice(0, 10) : null, r.fxRateSource,
      ]);
    }
    if (page.length < 200) break;
  }

  if (incomes.any) await writeIncomeTables(orgId, incomingWhere.receivedAt, add, (name, bytes) => zip.addFile(name, bytes));

  if (withJournal) {
    await writeJournalTables(orgId, bookingWhere, add);
    await writeBankCashTables(orgId, bookingWhere.bookingDate, add);
    await writeAssetTaxTables(orgId, bookingWhere.bookingDate, add);
    // Archivierte Kontoauszuege: Bytes werden gegen den Archivvermerk (SHA-256) geprueft, sonst Abbruch.
    for (const [sha256, f] of [...statements.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const bytes = await readArchiveFile(f.path);
      if (bytes === null || sha256Hex(bytes) !== sha256) throw new AuditExportStatementError();
      await zip.addFile(statementName(sha256), bytes);
    }
  }

  // Kettenpruefung NACH dem Archivieren (die Archivierung schreibt ChangeLog-Eintraege).
  const chain = await verifyOrgChain(orgId, "EXPORT");
  const chainText = [
    "Pruefung der Hash-Kette des Aenderungsprotokolls",
    `Geprueft am: ${formatDateTimeDe(chain.checkedAt)} UTC`,
    `Ergebnis: ${chain.valid ? "GUELTIG" : "UNTERBROCHEN"}`,
    `Eintraege der Organisation: ${chain.entries}`,
    `Erster fehlerhafter Eintrag (id): ${chain.brokenEntryId ?? "-"}`,
    `Letzter Hash: ${chain.lastHash || "-"}`,
    ...(chain.message ? [`Befund: ${chain.message}`] : []),
    `Letzter passender Pruefstand im Belegarchiv: ${chain.matchingAnchorAt ? `${formatDateTimeDe(chain.matchingAnchorAt)} UTC` : "-"}`,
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
  opts: { maxInvoices?: number; maxPending?: number; maxIncoming?: number; maxIncomingBytes?: number; maxJournal?: number; maxStatementBytes?: number } = {},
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
