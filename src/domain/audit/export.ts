/**
 * Pruefpaket zur Datenueberlassung nach § 147 Abs. 6 AO (Z3-Zugriff): ZIP mit CSV-Tabellen, `index.xml`
 * (GDPdU-Beschreibung), DTD, Kettenpruefung, Abstimmung, Pruefsummen und den archivierten Belegen.
 *
 * - Umfang: alle festgeschriebenen Rechnungen der Organisation mit Belegdatum im Zeitraum, das Journal und alle weiteren
 *   steuerlich bedeutsamen Tabellen. Welche Tabelle der Datenbank wo landet oder warum nicht: `export-coverage.ts`.
 * - Belege kommen ausschliesslich ueber `getArchivedInvoiceFile` (archiviert bei Bedarf, Quelle
 *   SCHEDULER; Manipulation => Abbruch). Interne Notizen werden nie gelesen (explizite `select`s).
 * - Speicher: Belege je einzeln, alle Tabellen seitenweise ueber Temp-Dateien.
 */
import { formatRate } from "@/domain/fx/decimal";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { Writable } from "node:stream";
import { dbInternal } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { formatTaxRate } from "@/lib/tax-rate";
import { getArchivedInvoiceFile } from "@/domain/invoice/archive-read";
import { getIncomingFile } from "@/domain/incoming/files";
import { readArchiveFile, sha256Hex } from "@/lib/archive/storage";
import { AUDIT_EXPORT_MAX_INCOMING, AUDIT_EXPORT_MAX_INCOMING_BYTES, AUDIT_EXPORT_PER_MINUTE } from "@/domain/incoming/limits";
import { effectiveHeader, hasSeparateXml, incomingStem, INCOMING_EXPORT_SELECT, originalExtension, separateXmlFileName } from "@/domain/incoming/export-rows";
import { berlinDateKey, berlinDayEnd, berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { periodRange } from "@/domain/accounting/report/deadlines";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { buyerSnapshotSchema } from "@/schemas";
import { formatCentsDe, formatDateDe, formatDateTimeDe, formatMilliCentsDe, formatMilliDe, type CsvColumn, type CsvValue } from "./export-csv";
import { d, entryRef, formatBerlinDayDe, incomingInPackage, yn, type Window } from "./export-format";
import { INCOME_TABLES, incomeExportScope, writeIncomeTables } from "./income-tables";
import { buildIndexXml, GDPDU_DTD, GDPDU_DTD_FILENAME } from "./gdpdu/index-xml";
import { attachmentScope, ATTACHMENT_TABLE, writeAttachments, writeDunningPdfs, writePaymentOrderFiles, writeProcedureDocs } from "./package-files";
import type { PackageStep } from "./package-steps";
import { CHECKSUM_TABLE, PackageWriter, TOTALS_TABLE } from "./package-writer";
import { procedureDocSource, type ProcedureDocSource } from "./procedure-docs";
import { buildReadme } from "./readme";
import { RECONCILE_TABLE, writeReconciliation, type ReconcileSummary } from "./reconcile";
import { redactDiff } from "./redact";
import { recordAuditExport, type AuditExportChannel } from "./record-export";
import { JOURNAL_ENTRY_TABLES, writeAccountSheets, writeBalances, writeJournalEntries } from "./journal-rows";
import { parseArchiveJson, statementName } from "./statements";
import { paged, type TableContext, type TableDef } from "./tables/define";
import { PACKAGE_TABLES } from "./tables";

export const AUDIT_EXPORT_MAX_INVOICES = 20000;
/** Hoechstzahl Journalbuchungen je Export (Buchungsdatum im Zeitraum). */
export const AUDIT_EXPORT_MAX_JOURNAL = 200000;
/** Hoechstgroesse der archivierten Kontoauszuege je Export (wie `eingang/`). */
export const AUDIT_EXPORT_MAX_STATEMENT_BYTES = AUDIT_EXPORT_MAX_INCOMING_BYTES;
const INVOICE_PAGE = 500;
const CHANGELOG_PAGE = 1000;
const MIB = 1024 * 1024;
/** Alle Originale, Anhaenge und Auszuege zusammen; Rechnungen und Tabellen brauchen den Rest bis zur Grenze eines ZIP (4 GiB). */
const MAX_TOTAL_BYTES = 3_072 * MIB;
/** Ein ZIP fasst hoechstens 65.535 Dateien. */
const MAX_FILES = 65_000;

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
  t("rechnung_id"), amount("netto_eur"), amount("steuer_eur"), t("kurs_je_eur"), date("kursdatum"), t("kursquelle"), t("kunde_id"),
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
  t("datei_im_export"), t("mahnung_id"),
];
const CUSTOMER_COLUMNS: readonly CsvColumn[] = [
  t("beleg"), t("kunde_id"), t("kundennummer"), t("name"), t("ansprechpartner"), t("anschrift1"), t("anschrift2"), t("plz"), t("ort"), t("land"), t("ust_id"), t("email"), t("leitweg_id"),
];
const CHANGELOG_COLUMNS: readonly CsvColumn[] = [
  { name: "id", type: "int" }, { name: "at", type: "text" }, t("entity"), t("entity_id"), t("action"), t("actor"), t("prev_hash"), t("hash"), t("diff"),
  t("diff_gekuerzt"),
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

const ACCOUNT_COLUMNS: readonly CsvColumn[] = [
  int("nummer"), t("bezeichnung"), t("art"), t("systemschluessel"), t("steuerschluessel"), t("euer_schluessel"), t("system"), t("archiviert"),
];
const CATEGORY_COLUMNS: readonly CsvColumn[] = [
  t("schluessel"), t("bezeichnung"), t("richtung"), int("konto"), t("steuerschluessel"), int("abzug_basispunkte"), t("beleg_pflicht"), t("wiederkehrend"), t("system"), t("archiviert"),
];
const ALLOCATION_COLUMNS: readonly CsvColumn[] = [
  t("eingang_id"), int("zeile"), t("kategorie"), amount("netto"), t("steuerschluessel"), amount("steuer"), t("text"), t("quelle"), t("buchung"), t("geaendert_von"), dt("geaendert_am"),
  int("buchung_jahr"), int("buchung_nr"),
];
const INCOMING_PAYMENT_COLUMNS: readonly CsvColumn[] = [
  t("zahlung_id"), t("eingang_id"), amount("betrag"), amount("skonto"), date("gezahlt_am"), int("geldkonto"), t("storno_von"), t("buchung"), t("erfasst_von"), dt("erfasst_am"), amount("kursdifferenz"),
  int("buchung_jahr"), int("buchung_nr"),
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
  t("einnahme_id"), t("einnahme_zahlung_id"), t("eingetragene_zahlung"), int("buchung_jahr"), int("buchung_nr"),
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
  int("buchung_jahr"), int("buchung_nr"),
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
  t("ereignisschluessel"), t("grund"), t("erfasst_von"), dt("erfasst_am"), int("buchung_jahr"), int("buchung_nr"),
];
const TAX_REPORT_COLUMNS: readonly CsvColumn[] = [
  t("meldung_id"), t("art"), int("jahr"), t("zeitraum"), t("formularversion"), t("werte_json"), t("werte_sha256"), t("quell_sha256"), t("vorlaeufig"), t("berichtigung"), t("ersetzt_meldung"),
  t("erfasst_von"), dt("erfasst_am"),
];
const EUER_YEAR_COLUMNS: readonly CsvColumn[] = [
  t("entscheidung_id"), t("buchung"), int("zieljahr"), date("faelligkeit"), t("entscheidung"), t("kategorie"), t("grund"), t("widerruf_von"), t("erfasst_von"), dt("erfasst_am"),
  int("buchung_jahr"), int("buchung_nr"),
];
const SUPPLIER_RULE_COLUMNS: readonly CsvColumn[] = [
  t("vorgabe_id"), t("merkmal"), t("merkmal_wert"), t("lieferant"), t("kategorie"), t("steuerschluessel"), dt("vergessen_bis"), t("erstellt_von"), t("geaendert_von"), dt("erstellt_am"), dt("geaendert_am"),
];

const BOOKING = { columns: ["buchung_jahr", "buchung_nr"], file: "journal.csv", to: ["jahr", "nr"] } as const;

const JOURNAL_TABLES: readonly TableDef[] = [
  ...JOURNAL_ENTRY_TABLES,
  { file: "konten.csv", name: "Konten", description: "Kontenplan der Firma (Sachkonten)", columns: ACCOUNT_COLUMNS, key: 1 },
  { file: "kategorien.csv", name: "Buchungskategorien", description: "Buchungskategorien mit Konto und Steuerschluessel (aktueller Stand; Buchungen tragen ihren Snapshot)", columns: CATEGORY_COLUMNS, key: 1, refs: [{ columns: ["konto"], file: "konten.csv" }] },
  { file: "kontierung.csv", name: "Kontierung Eingangsbelege", description: "Kontierung gebuchter Eingangsbelege (Buchungsdatum im Zeitraum)", columns: ALLOCATION_COLUMNS, key: 2, refs: [{ columns: ["eingang_id"], file: "eingangsrechnungen.csv" }, { columns: ["kategorie"], file: "kategorien.csv" }, BOOKING] },
  { file: "eingang_zahlungen.csv", name: "Zahlungen Eingangsbelege", description: "Zahlungen und Rueckbuchungen zu Eingangsbelegen (Buchungsdatum im Zeitraum)", columns: INCOMING_PAYMENT_COLUMNS, key: 1, refs: [{ columns: ["eingang_id"], file: "eingangsrechnungen.csv" }, BOOKING] },
  { file: "perioden.csv", name: "Buchungsperioden", description: "Geschlossene, wieder geoeffnete und uebergebene Buchungsmonate im Zeitraum", columns: PERIOD_COLUMNS, key: 2 },
  { file: "beleg_vorgaben.csv", name: "Vorgaben fuer Belegvorschlaege", description: "Vorgaben je Lieferant fuer Buchungsvorschlaege (aktueller Stand): feste Kategorie oder Stichtag, bis zu dem fruehere Buchungen nicht mehr als Vorlage dienen; merkmal IBAN nur als Pruefwert (HMAC)", columns: SUPPLIER_RULE_COLUMNS, key: 1 },
];

export const BANK_CASH_TABLES: readonly TableDef[] = [
  { file: "bank_umsaetze.csv", name: "Bankumsaetze", description: "Importierte Bankumsaetze mit Buchungstag im Zeitraum (Gutschriften und Belastungen, unveraendert uebernommen); auszugsdatei nennt die archivierte Auszugsdatei im Ordner kontoauszuege/", columns: BANK_TX_COLUMNS, key: 1, refs: [{ columns: ["import_id"], file: "bank_importe.csv" }] },
  { file: "bank_zuordnungen.csv", name: "Bankzuordnungen", description: "Zuordnungen der Bankumsaetze des Zeitraums (art ASSIGN) und ihre Aufhebungen (art UNDO, aufhebung_von nennt die aufgehobene Zuordnung); buchung = Journalbuchung jahr-nr; eingetragene_zahlung nennt bei ziel RECORDED die schon vorhandene Zahlung (order: Bestellung des Shops, payment: Zahlung)", columns: BANK_ASSIGNMENT_COLUMNS, key: 1, refs: [{ columns: ["umsatz_id"], file: "bank_umsaetze.csv" }, { columns: ["eingang_id"], file: "eingangsrechnungen.csv" }, { columns: ["regel_id"], file: "bank_regeln.csv" }, { columns: ["einnahme_id"], file: "einnahmen.csv" }, BOOKING] },
  { file: "bank_salden.csv", name: "Banksalden", description: "Salden aus den Kontoauszuegen mit Saldodatum im Zeitraum (OPBD Anfang, CLBD Schluss, ITBD Zwischen, CLAV verfuegbar, PRCD Vortag, ITAV Zwischen verfuegbar)", columns: BANK_BALANCE_COLUMNS, refs: [{ columns: ["import_id"], file: "bank_importe.csv" }] },
  { file: "bank_regeln.csv", name: "Bankregeln", description: "Zuordnungsregeln der Firma (aktueller Stand; Autobuchungen tragen ihre Regel in bank_zuordnungen.csv)", columns: BANK_RULE_COLUMNS, key: 1 },
  { file: "bank_regeltreffer.csv", name: "Bankregeltreffer", description: "Trefferprotokoll der Regeln zu den Bankumsaetzen des Zeitraums (ergebnis SUGGESTED, AUTO_BOOKED, AUTO_SKIPPED)", columns: BANK_RULE_HIT_COLUMNS, key: 1, refs: [{ columns: ["regel_id"], file: "bank_regeln.csv" }, { columns: ["umsatz_id"], file: "bank_umsaetze.csv" }] },
  { file: "kassen.csv", name: "Kassenbuecher", description: "Kassenbuecher der Firma mit Kassenkonto (aktueller Stand)", columns: CASH_BOOK_COLUMNS, key: 1 },
  { file: "kassenbuch.csv", name: "Kassenbuch", description: "Kasseneintraege mit Datum im Zeitraum (lueckenlos je Kassenbuch nummeriert; Korrekturen als Gegeneintrag, storno_von_nr nennt den korrigierten Eintrag; aufteilung nennt bei mehreren Kategorien die Teile als JSON, kategorie dann die wichtigste)", columns: CASH_ENTRY_COLUMNS, key: 2, refs: [{ columns: ["kassenbuch_id"], file: "kassen.csv" }, BOOKING] },
  { file: "kassenzaehlungen.csv", name: "Kassenzaehlungen", description: "Kassenzaehlungen (Kassensturz) mit Datum im Zeitraum; differenz_nr nennt den Ausgleichseintrag in kassenbuch.csv", columns: CASH_COUNT_COLUMNS, refs: [{ columns: ["kassenbuch_id"], file: "kassen.csv" }] },
];

export const ASSET_TAX_TABLES: readonly TableDef[] = [
  { file: "anlagen.csv", name: "Anlagegueter", description: "Anlagegueter der Firma mit Anschaffungsdatum bis Ende des Zeitraums (auch stornierte und abgegangene; Anschaffungskosten, Methode, Konto, Altbestand); Notizen sind nicht enthalten", columns: ASSET_COLUMNS, key: 1, refs: [{ columns: ["konto"], file: "konten.csv" }] },
  { file: "anlagen_ereignisse.csv", name: "Anlageereignisse", description: "Ereignisse der Anlagegueter mit Datum im Zeitraum: Jahres-AfA (art DEPRECIATION, je Lauf eine Buchung), Abgang (DISPOSAL), Storno des Anlageguts (CANCEL) und Gegenbuchung einer AfA (REVERSAL, storno_von nennt die stornierte AfA); buchung = Journalbuchung jahr-nr", columns: ASSET_EVENT_COLUMNS, key: 1, refs: [{ columns: ["anlage_id"], file: "anlagen.csv" }, BOOKING] },
  { file: "steuermeldungen.csv", name: "Steuermeldungen", description: "Als uebermittelt markierte Meldungen (USTVA, ZM, EUER, SVZ), deren Meldezeitraum (Monat, Quartal oder Jahr) den Zeitraum beruehrt: festgehaltene Werte als JSON samt SHA-256 der Werte und der Quellbuchungen; eine Berichtigung ist eine eigene Zeile (ersetzt_meldung)", columns: TAX_REPORT_COLUMNS, key: 1 },
  { file: "euer_jahreszuordnung.csv", name: "EUER Jahreszuordnung", description: "Entscheidungen zur Jahreszuordnung von Zahlungen um den Jahreswechsel (10-Tage-Regel, Paragraph 11 EStG) zu Buchungen mit Buchungsdatum im Zeitraum oder mit Zieljahr im Zeitraum; ein Widerruf ist eine eigene Zeile (widerruf_von nennt die widerrufene Entscheidung)", columns: EUER_YEAR_COLUMNS, key: 1, refs: [BOOKING] },
];

const TABLES: readonly TableDef[] = [
  { file: "rechnungen.csv", name: "Rechnungen", description: "Festgeschriebene Rechnungen, Gutschriften und Korrekturen des Zeitraums", columns: INVOICE_COLUMNS, key: 1, refs: [{ columns: ["kunde_id"], file: "kundenstamm.csv" }] },
  { file: "positionen.csv", name: "Positionen", description: "Belegpositionen", columns: LINE_COLUMNS, key: 2, refs: [{ columns: ["beleg"], file: "rechnungen.csv" }] },
  { file: "zahlungen.csv", name: "Zahlungen", description: "Zahlungen und Gegenbuchungen (art PAYMENT/REVERSAL) zu den Rechnungen des Zeitraums, dazu Zahlungen des Zeitraums zu frueheren Rechnungen", columns: PAYMENT_COLUMNS, key: 2, refs: [{ columns: ["beleg"], file: "rechnungen.csv" }] },
  { file: "mahnungen.csv", name: "Mahnungen", description: "Mahnungen zu den Rechnungen des Zeitraums, dazu Mahnungen des Zeitraums zu frueheren Rechnungen; die Dateien liegen im Ordner mahnungen/", columns: DUNNING_COLUMNS, key: 3, refs: [{ columns: ["beleg"], file: "rechnungen.csv" }] },
  { file: "kunden.csv", name: "Kunden", description: "Kundendaten wie am Beleg festgehalten (Snapshot)", columns: CUSTOMER_COLUMNS, key: 1, refs: [{ columns: ["beleg"], file: "rechnungen.csv" }, { columns: ["kunde_id"], file: "kundenstamm.csv" }] },
  { file: "aenderungsprotokoll.csv", name: "Aenderungsprotokoll", description: "Hash-verkettetes Aenderungsprotokoll des Zeitraums; diff_gekuerzt ja = eine interne Notiz im Text ist ersetzt, der Hash gilt fuer den vollstaendigen Text in der Datenbank", columns: CHANGELOG_COLUMNS, key: 1 },
  { file: "archiv.csv", name: "Belegarchiv", description: "Archivierte Belegdateien mit SHA-256", columns: ARCHIVE_COLUMNS, key: 2, refs: [{ columns: ["beleg"], file: "rechnungen.csv" }] },
  { file: "eingangsrechnungen.csv", name: "Eingangsrechnungen", description: "Empfangene Rechnungen (Eingangs- oder Buchungsdatum im Zeitraum), Originale im Ordner eingang/", columns: INCOMING_COLUMNS, key: 1, refs: [{ columns: ["kontakt_id"], file: "kundenstamm.csv" }] },
];

/** Schluessel einer Buchung als zwei Zahlen, passend zum Schluessel von journal.csv. */
const entryKey = (e: { fiscalYear: number; seq: number } | null): [CsvValue, CsvValue] => [e?.fiscalYear ?? null, e?.seq ?? null];

/** Jede Tabelle, die ein Paket enthalten kann (ohne die Dateien, die das Paket selbst pruefen). */
export const ALL_PACKAGE_TABLES: readonly TableDef[] = [...TABLES, ...INCOME_TABLES, ...JOURNAL_TABLES, ...BANK_CASH_TABLES, ...ASSET_TAX_TABLES, ATTACHMENT_TABLE, ...PACKAGE_TABLES];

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

/** Schreibt Konten, Kategorien, Kontierung, Eingangszahlungen und Perioden (seitenweise, Speicher flach); das Journal selbst: journal-rows.ts. */
async function writeAccountingTables(
  orgId: string,
  bookingWhere: { orgId: string; bookingDate: { gte: Date; lte: Date } },
  add: (file: string, values: CsvValue[]) => Promise<void>,
): Promise<void> {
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
        r.updatedBy, formatDateTimeDe(r.updatedAt), ...entryKey(r.incomingInvoice.bookedEntry),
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
        entryRef(p.journalEntry), p.createdBy, formatDateTimeDe(p.createdAt), formatCentsDe(p.fxDifferenceCents), ...entryKey(p.journalEntry),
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
        e.eventKey, e.reason, e.createdBy, formatDateTimeDe(e.createdAt), ...entryKey(e.journalEntry),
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
        x.id, entryRef(x.journalEntry), x.targetYear, formatBerlinDayDe(x.dueDate), x.decision, x.categoryKey, x.reason, x.refDecisionId, x.createdBy, formatDateTimeDe(x.createdAt), ...entryKey(x.journalEntry),
      ]);
    }
    if (page.length < PAGE) break;
  }
}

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
        a.counterpartTransactionId, a.ruleId, a.refAssignmentId, a.reason, a.text, a.createdBy, formatDateTimeDe(a.createdAt), a.incomeId, a.incomePaymentId, a.recordedKey, ...entryKey(a.journalEntry),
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
        e.reversesCashEntry?.seq ?? null, e.bankAssignmentId, e.createdBy, formatDateTimeDe(e.createdAt), e.splitJson, ...entryKey(e.journalEntry),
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

export interface AuditExportOptions {
  maxInvoices?: number;
  maxPending?: number;
  maxIncoming?: number;
  maxIncomingBytes?: number;
  maxJournal?: number;
  maxStatementBytes?: number;
  /** Woher die Fassungen der Verfahrensdokumentation kommen. */
  procedureDocs?: ProcedureDocSource;
  /** Fortschritt fuer die Anzeige; `done` und `total` zaehlen Datensaetze des laufenden Schritts. */
  onProgress?: (p: { step: PackageStep; done: number; total: number }) => Promise<void> | void;
}

export interface AuditExportResult {
  invoices: number;
  reconcile: ReconcileSummary;
}

/** Zeitraum (Kalendertage als UTC-Datum) als Berliner Fenster. */
export function exportWindow(range: { from: Date; to: Date }): Window {
  return { gte: berlinMidnight(range.from.getUTCFullYear(), range.from.getUTCMonth() + 1, range.from.getUTCDate()), lte: berlinDayEnd(range.to) };
}

const DUNNING_SELECT = {
  id: true, number: true, level: true, sentAt: true, dueDate: true, interestAmountCents: true, feeCents: true, lateFeeCents: true, flatFee40Cents: true, pdfSha256: true, createdBy: true,
} as const;
const PAYMENT_SELECT = {
  id: true, kind: true, amountCents: true, paidAt: true, method: true, reference: true, isSkonto: true, reversesPaymentId: true, reason: true, createdBy: true, provider: true, createdAt: true,
} as const;

type PaymentRow = { id: string; kind: string; amountCents: number; paidAt: Date; method: string; reference: string | null; isSkonto: boolean; reversesPaymentId: string | null; reason: string | null; createdBy: string; provider: string | null; createdAt: Date };
type DunningRow = {
  id: string; number: string | null; level: number; sentAt: Date; dueDate: Date | null; interestAmountCents: number; feeCents: number; lateFeeCents: number; flatFee40Cents: number; pdfSha256: string | null; createdBy: string;
};

const paymentRow = (nr: string, p: PaymentRow): CsvValue[] => [
  nr, p.id, p.kind, formatCentsDe(p.amountCents), formatBerlinDayDe(p.paidAt), p.method, p.reference, yn(p.isSkonto), p.reversesPaymentId, p.reason, p.createdBy, p.provider, formatDateTimeDe(p.createdAt),
];

export async function buildAuditExport(orgId: string, range: { from: Date; to: Date }, out: Writable, opts: AuditExportOptions = {}): Promise<AuditExportResult> {
  const max = opts.maxInvoices ?? AUDIT_EXPORT_MAX_INVOICES;
  const maxPending = opts.maxPending ?? AUDIT_EXPORT_MAX_PENDING;
  const window = exportWindow(range);
  // Belegdatum als Berliner Kalendertag (die Zeitraumgrenzen sind Kalendertage als UTC-Datum).
  const where = { orgId, status: { not: "DRAFT" }, number: { not: null }, issueDate: window };
  const count = await dbInternal.invoice.count({ where });
  if (count > max) throw new AuditExportTooLargeError(count, max);
  const pending = await dbInternal.invoice.count({ where: { ...where, archivedDocuments: { none: {} } } });
  if (pending > maxPending) throw new AuditExportPendingError(pending, maxPending);
  // Eingangsrechnungen: Eingang oder Buchung im Zeitraum (Berliner Kalendertage).
  const incomingWhere = incomingInPackage(orgId, window);
  const incomingCount = await dbInternal.incomingInvoice.count({ where: incomingWhere });
  const maxIncoming = opts.maxIncoming ?? AUDIT_EXPORT_MAX_INCOMING;
  if (incomingCount > maxIncoming) throw new AuditExportTooLargeError(incomingCount, maxIncoming, "Eingangsrechnungen");
  const incomingBytes = (await dbInternal.incomingInvoice.aggregate({ where: incomingWhere, _sum: { originalSize: true } }))._sum.originalSize ?? 0;
  const maxIncomingBytes = opts.maxIncomingBytes ?? AUDIT_EXPORT_MAX_INCOMING_BYTES;
  if (incomingBytes > maxIncomingBytes) {
    throw new AuditExportTooLargeError(Math.ceil(incomingBytes / MIB), Math.floor(maxIncomingBytes / MIB), "MB Originaldateien der Eingangsrechnungen");
  }

  // Einnahmen ohne eigene Rechnung: dieselben Grenzen wie bei den Eingangsrechnungen.
  const incomes = await incomeExportScope(orgId, window);
  if (incomes.count > maxIncoming) throw new AuditExportTooLargeError(incomes.count, maxIncoming, "Einnahmen");
  if (incomes.bytes > maxIncomingBytes) {
    throw new AuditExportTooLargeError(Math.ceil(incomes.bytes / MIB), Math.floor(maxIncomingBytes / MIB), "MB Originaldateien der Einnahmen");
  }

  // Buchhaltung: Journal-Dateien nur, wenn die Firma Buchungen hat (Zeitraum = Buchungsdatum, Berliner Kalendertage).
  const bookingWhere = { orgId, bookingDate: window };
  const withJournal = (await dbInternal.journalEntry.count({ where: { orgId } })) > 0;
  const maxJournal = opts.maxJournal ?? AUDIT_EXPORT_MAX_JOURNAL;
  const journalCount = withJournal ? await dbInternal.journalEntry.count({ where: bookingWhere }) : 0;
  if (journalCount > maxJournal) throw new AuditExportTooLargeError(journalCount, maxJournal, "Journalbuchungen");
  // Bank und Kasse: nur mit Buchungen; Auszuege des Zeitraums mit Byte-Grenze wie eingang/.
  let statements: Map<string, { path: string; size: number }> = new Map();
  let statementBytes = 0;
  if (withJournal) {
    const bankCount = await dbInternal.bankTransaction.count({ where: { orgId, bookingDate: window } });
    if (bankCount > maxJournal) throw new AuditExportTooLargeError(bankCount, maxJournal, "Bankumsätze");
    const found = await statementFiles(orgId, window);
    const maxStatementBytes = opts.maxStatementBytes ?? AUDIT_EXPORT_MAX_STATEMENT_BYTES;
    if (found.bytes > maxStatementBytes) {
      throw new AuditExportTooLargeError(Math.ceil(found.bytes / MIB), Math.floor(maxStatementBytes / MIB), "MB archivierte Kontoauszüge");
    }
    statements = found.files;
    statementBytes = found.bytes;
  }

  // Alle Dateien zusammen muessen in ein ZIP passen: vorher pruefen statt nach Minuten abbrechen.
  const attachments = await attachmentScope(orgId, window);
  const dunningCount = await dbInternal.dunning.count({ where: { invoice: { orgId }, OR: [{ invoice: where }, { sentAt: window }] } });
  const totalBytes = incomingBytes + incomes.bytes + statementBytes + attachments.bytes;
  if (totalBytes > MAX_TOTAL_BYTES) throw new AuditExportTooLargeError(Math.ceil(totalBytes / MIB), Math.floor(MAX_TOTAL_BYTES / MIB), "MB Originaldateien");
  const fileCount = count * 2 + incomingCount * 2 + incomes.count + statements.size + attachments.items.length + dunningCount;
  if (fileCount > MAX_FILES) throw new AuditExportTooLargeError(fileCount, MAX_FILES, "Dateien");

  const progress = async (step: PackageStep, done: number, total: number) => opts.onProgress?.({ step, done, total });
  const docs = await (opts.procedureDocs ?? procedureDocSource)(orgId);
  const [first, last] = [berlinParts(window.gte).year, berlinParts(window.lte).year];
  const ctx: TableContext = {
    orgId, window, fromDay: berlinDateKey(window.gte), toDay: berlinDateKey(window.lte), years: Array.from({ length: last - first + 1 }, (_, i) => first + i),
  };

  const org = await dbInternal.organization.findUnique({ where: { id: orgId }, select: { legalName: true, city: true } });
  const workDir = await mkdtemp(path.join(os.tmpdir(), "oig-audit-csv-"));
  const pkg = new PackageWriter(out, workDir);
  try {
    const fixed: TableDef[] = [...TABLES, ...(incomes.any ? INCOME_TABLES : []), ...(withJournal ? [...JOURNAL_TABLES, ...BANK_CASH_TABLES, ...ASSET_TAX_TABLES] : [])];
    for (const t of fixed) pkg.open(t);
    const present: TableDef[] = [...fixed];
    const empty: TableDef[] = [];
    const { add } = pkg;
    const files = new Map<string, string>();
    const usedStems = new Set<string>();
    const usedDunningStems = new Set<string>();
    const dunningStem = (number: string, id: string) => uniqueFileStem(number, id, usedDunningStems);

    const writeDunnings = async (nr: string, rows: readonly DunningRow[]) => {
      // Erst die Datei: sie wird dabei archiviert und bekommt ihre Pruefsumme.
      const paths = await writeDunningPdfs(orgId, rows, dunningStem, pkg);
      const fresh = rows.some((m) => m.pdfSha256 === null) ? new Map((await dbInternal.dunning.findMany({ where: { id: { in: rows.map((m) => m.id) } }, select: { id: true, pdfSha256: true } })).map((m) => [m.id, m.pdfSha256])) : null;
      for (const m of rows) {
        await add("mahnungen.csv", [
          nr, m.number, m.level, formatBerlinDayDe(m.sentAt), d(m.dueDate), formatCentsDe(m.interestAmountCents), formatCentsDe(m.feeCents), formatCentsDe(m.lateFeeCents),
          formatCentsDe(m.flatFee40Cents), fresh?.get(m.id) ?? m.pdfSha256, m.createdBy, paths.get(m.id) ?? null, m.id,
        ]);
      }
    };

    let done = 0;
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
          netTotalEurCents: true, taxTotalEurCents: true, fxRateMicros: true, fxOverrideMicros: true, fxRateDate: true, fxRateSource: true,
          lines: {
            orderBy: { position: "asc" },
            select: {
              position: true, lineType: true, articleNumber: true, description: true, quantityMilli: true, unit: true, unitNetPriceCents: true, unitNetPriceMilliCents: true,
              taxRate: true, taxCategory: true, discountPermille: true, discountCents: true, lineNetCents: true,
            },
          },
          payments: { orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }], select: PAYMENT_SELECT },
          dunnings: { orderBy: { level: "asc" }, select: DUNNING_SELECT },
        },
      });
      if (page.length === 0) break;
      cursor = page[page.length - 1].id;

      // Belege zuerst: archiviert bei Bedarf (Quelle SCHEDULER) und liefert nur Archivbytes.
      for (const inv of page) {
        const stem = uniqueFileStem(inv.number ?? inv.id, inv.id, usedStems);
        await pkg.addFile(`belege/${stem}.pdf`, await getArchivedInvoiceFile(orgId, inv.id, "PDF", { source: "SCHEDULER" }));
        await pkg.addFile(`belege/${stem}.xml`, await getArchivedInvoiceFile(orgId, inv.id, "UBL", { source: "SCHEDULER" }));
        files.set(inv.id, `belege/${stem}.pdf`);
        done++;
        if (done % 20 === 0) await progress("Rechnungen", done, count);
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
        const rate = inv.fxOverrideMicros ?? inv.fxRateMicros;
        const eur = inv.currency === "EUR";
        await add("rechnungen.csv", [
          nr, inv.type, inv.status, inv.taxScheme, inv.currency, formatBerlinDayDe(inv.issueDate), d(inv.deliveryDate), d(inv.dueDate),
          formatCentsDe(inv.netTotalCents), formatCentsDe(inv.taxTotalCents), formatCentsDe(inv.grossTotalCents), formatCentsDe(inv.paidAmountCents),
          formatCentsDe(inv.payableCents ?? inv.grossTotalCents),
          inv.reversedByInvoiceId ? (refNumbers.get(inv.reversedByInvoiceId) ?? null) : null,
          inv.correctsInvoiceId ? (refNumbers.get(inv.correctsInvoiceId) ?? null) : null,
          inv.xmlFormat, inv.finalizedAt ? formatDateTimeDe(inv.finalizedAt) : null,
          d(inv.deliveryStart), d(inv.deliveryEnd),
          inv.id, eurCents(eur ? inv.netTotalCents : inv.netTotalEurCents), eurCents(eur ? inv.taxTotalCents : inv.taxTotalEurCents), eur || rate === null ? null : formatRate(rate, "de-DE"), eur ? null : d(inv.fxRateDate),
          eur ? null : inv.fxOverrideMicros !== null ? "MANUAL" : inv.fxRateSource, inv.customerId,
        ]);
        for (const l of inv.lines) {
          await add("positionen.csv", [
            nr, l.position, l.lineType, l.articleNumber, l.description, formatMilliDe(l.quantityMilli), l.unit, formatCentsDe(l.unitNetPriceCents),
            formatTaxRate(l.taxRate), l.taxCategory, l.discountPermille, formatCentsDe(l.discountCents), formatCentsDe(l.lineNetCents),
            l.unitNetPriceMilliCents === null ? null : formatMilliCentsDe(l.unitNetPriceMilliCents),
          ]);
        }
        for (const p of inv.payments) await add("zahlungen.csv", paymentRow(nr, p));
        await writeDunnings(nr, inv.dunnings);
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

    // Zahlungen und Mahnungen des Zeitraums zu Rechnungen ausserhalb (z. B. Vorjahr).
    const outside = { orgId, status: { not: "DRAFT" }, number: { not: null }, NOT: { issueDate: window } };
    for await (const page of paged((p) => dbInternal.payment.findMany({ where: { paidAt: window, invoice: outside }, orderBy: { id: "asc" }, ...p, select: { ...PAYMENT_SELECT, invoice: { select: { number: true } } } }))) {
      for (const p of page) await add("zahlungen.csv", paymentRow(p.invoice.number ?? "", p));
    }
    for await (const page of paged((p) => dbInternal.dunning.findMany({ where: { sentAt: window, invoice: outside }, orderBy: { id: "asc" }, ...p, select: { ...DUNNING_SELECT, invoice: { select: { number: true } } } }))) {
      for (const m of page) await writeDunnings(m.invoice.number ?? "", [m]);
    }

    // Eingangsrechnungen: Originale (und ausgelesene XML bei Hybriden) ueber die hash-geprueften Lesepfade.
    const usedIncoming = new Set<string>();
    let incomingCursor: string | undefined;
    done = 0;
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
        await pkg.addFile(rel, (await getIncomingFile(orgId, r.id, "original")).bytes);
        files.set(r.id, rel);
        if (hasSeparateXml(r)) await pkg.addFile(`eingang/${separateXmlFileName(stem, ext)}`, (await getIncomingFile(orgId, r.id, "xml")).bytes);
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
        done++;
        if (done % 20 === 0) await progress("Eingangsbelege", done, incomingCount);
      }
      if (page.length < 200) break;
    }

    if (incomes.any) {
      await writeIncomeTables(orgId, window, add, async (name, bytes) => {
        await pkg.addFile(name, bytes);
        files.set(name.slice("einnahmen/".length).replace(/\.[a-z]+$/, ""), name);
      });
    }

    await progress("Anhänge und Auszüge", 0, attachments.items.length + statements.size);
    if (attachments.items.length > 0) {
      pkg.open(ATTACHMENT_TABLE);
      present.push(ATTACHMENT_TABLE);
    } else empty.push(ATTACHMENT_TABLE);
    const missingFiles = await writeAttachments(attachments.items, pkg);
    await writePaymentOrderFiles(orgId, window, pkg);
    await writeProcedureDocs(docs, pkg);

    let balances: { year: number; debitCents: number; creditCents: number }[] = [];
    if (withJournal) {
      // Archivierte Kontoauszuege: Bytes werden gegen den Archivvermerk (SHA-256) geprueft, sonst Abbruch.
      for (const [sha256, f] of [...statements.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
        const bytes = await readArchiveFile(f.path);
        if (bytes === null || sha256Hex(bytes) !== sha256) throw new AuditExportStatementError();
        await pkg.addFile(statementName(sha256), bytes);
      }
      let booked = 0;
      const numberOf = await writeJournalEntries(orgId, window, files, add, async (n) => {
        booked += n;
        await progress("Buchungen", booked, journalCount);
      });
      await writeAccountingTables(orgId, bookingWhere, add);
      balances = await writeBalances(orgId, ctx.years, add);
      await writeAccountSheets(orgId, window, ctx.years, numberOf, add);
      await writeBankCashTables(orgId, window, add);
      await writeAssetTaxTables(orgId, window, add);
    }

    // Weitere Tabellen nur mit Datensaetzen; was leer ist, nennt das LIESMICH.
    for (const [i, table] of PACKAGE_TABLES.entries()) {
      await progress("Weitere Tabellen", i, PACKAGE_TABLES.length);
      if (!withJournal && JOURNAL_ONLY.has(table.file)) continue;
      let opened = false;
      for await (const values of table.rows(ctx)) {
        if (!opened) {
          pkg.open(table);
          present.push(table);
          opened = true;
        }
        await add(table.file, values);
      }
      if (!opened) empty.push(table);
    }

    // Kettenpruefung NACH dem Archivieren (die Archivierung schreibt ChangeLog-Eintraege).
    await progress("Änderungsprotokoll", 0, 0);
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
    await writeChangeLog(orgId, window, add);

    pkg.open(RECONCILE_TABLE);
    const reconcile = await writeReconciliation({ orgId, window, withJournal, missingFiles, balances, add: (values) => add(RECONCILE_TABLE.file, values) });

    await progress("Paket abschließen", 0, 0);
    const described = [...present, RECONCILE_TABLE, TOTALS_TABLE, CHECKSUM_TABLE];
    await pkg.writeTables();
    await pkg.finish(async () => {
      const rowsOf = new Map(pkg.files.map((f) => [f.file, f.rows ?? 0]));
      const folders = new Map<string, number>();
      for (const f of pkg.files) if (f.file.includes("/")) folders.set(f.file.split("/")[0], (folders.get(f.file.split("/")[0]) ?? 0) + 1);
      await pkg.addFile("kettenpruefung.txt", Buffer.from(chainText, "utf8"), "BESCHREIBUNG");
      await pkg.addFile(GDPDU_DTD_FILENAME, Buffer.from(GDPDU_DTD, "utf8"), "BESCHREIBUNG");
      await pkg.addFile(
        "index.xml",
        Buffer.from(
          buildIndexXml({
            supplierName: org?.legalName ?? "",
            supplierLocation: org?.city ?? "",
            comment: `Pruefer-Export ${formatDateDe(range.from)} bis ${formatDateDe(range.to)}`,
            tables: described,
          }),
          "utf8",
        ),
        "BESCHREIBUNG",
      );
      const readme = buildReadme({
        company: org?.legalName ?? "", from: formatDateDe(range.from), to: formatDateDe(range.to), createdAt: formatDateTimeDe(new Date()), invoices: count,
        tables: [...present, RECONCILE_TABLE].map((def) => ({ def, rows: rowsOf.get(def.file) ?? 0 })), empty, folders: [...folders].map(([name, n]) => ({ name, files: n })),
        withJournal, chainValid: chain.valid, reconcile, procedureDocs: docs.length,
      });
      await pkg.addFile("LIESMICH.txt", Buffer.from(readme, "utf8"), "BESCHREIBUNG");
    });
    return { invoices: count, reconcile };
  } finally {
    pkg.destroy();
    await rm(workDir, { recursive: true, force: true });
  }
}

const eurCents = (v: number | null): string | null => (v === null ? null : formatCentsDe(v));

/** Tabellen, die ohne Buchfuehrung in diesem Programm keinen Sinn ergeben. */
const JOURNAL_ONLY: ReadonlySet<string> = new Set(["buchungsaufgaben.csv", "datev_buchungen.csv", "geschaeftsjahre.csv", "steuerschluessel.csv"]);

async function writeChangeLog(orgId: string, window: Window, add: (file: string, values: CsvValue[]) => Promise<void>): Promise<void> {
  let lastId = 0;
  for (;;) {
    const rows = await dbInternal.changeLog.findMany({
      where: { orgId, at: window, id: { gt: lastId } },
      orderBy: { id: "asc" },
      take: CHANGELOG_PAGE,
      select: { id: true, at: true, entity: true, entityId: true, action: true, actor: true, prevHash: true, hash: true, diffJson: true },
    });
    for (const r of rows) {
      const diff = redactDiff(r.diffJson);
      await add("aenderungsprotokoll.csv", [r.id, formatDateTimeDe(r.at), r.entity, r.entityId, r.action, r.actor, r.prevHash, r.hash, diff.json, yn(diff.changed)]);
    }
    if (rows.length < CHANGELOG_PAGE) return;
    lastId = rows[rows.length - 1].id;
  }
}

/** Wer exportiert und auf welchem Weg, fuer das Aenderungsprotokoll. */
export interface AuditExportOrigin {
  actor: string;
  channel: AuditExportChannel;
  /** Kennung im Protokoll; ohne Angabe eine neue. */
  id?: string;
}

export interface AuditExportFile extends AuditExportResult {
  path: string;
  sha256: string;
  sizeKb: number;
}

async function fileSha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Schreibt das Paket in `file`, rechnet den SHA-256 und haelt die Ueberlassung im Aenderungsprotokoll fest. */
export async function writeAuditExportFile(orgId: string, range: { from: Date; to: Date }, file: string, origin: AuditExportOrigin, opts: AuditExportOptions = {}): Promise<AuditExportFile> {
  const out = createWriteStream(file);
  out.on("error", () => undefined); // Fehler erfasst der ZipWriter; hier nur gegen uncaught 'error' absichern
  try {
    const result = await buildAuditExport(orgId, range, out, opts);
    const sha256 = await fileSha256(file);
    const sizeKb = Math.ceil((await stat(file)).size / 1024);
    await recordAuditExport(orgId, {
      id: origin.id ?? randomUUID(), from: range.from.toISOString().slice(0, 10), to: range.to.toISOString().slice(0, 10), sha256, sizeKb, invoices: result.invoices, actor: origin.actor, channel: origin.channel,
    });
    return { ...result, path: file, sha256, sizeKb };
  } catch (e) {
    out.destroy();
    throw e;
  }
}

/**
 * Baut den Export in eine temporaere Datei (Fehler wie Archivmanipulation oder zu grosser
 * Zeitraum treten so VOR dem ersten Byte der HTTP-Antwort auf) und liefert den Pfad.
 * Der Aufrufer loescht die Datei nach dem Senden.
 */
export async function buildAuditExportFile(orgId: string, range: { from: Date; to: Date }, origin: AuditExportOrigin, opts: AuditExportOptions = {}): Promise<AuditExportFile> {
  rateLimit(`audit-export:${orgId}`, { limit: AUDIT_EXPORT_PER_MINUTE, windowMs: 60_000 });
  const dir = await mkdtemp(path.join(os.tmpdir(), "oig-audit-export-"));
  try {
    return await writeAuditExportFile(orgId, range, path.join(dir, "export.zip"), origin, opts);
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
}

export async function removeAuditExportFile(file: string): Promise<void> {
  await rm(path.dirname(file), { recursive: true, force: true });
}
