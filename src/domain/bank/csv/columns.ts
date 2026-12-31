/**
 * Spalten eines CSV-Kontoauszugs erkennen (rein, auch fuer die Oberflaeche): Kopfzeile auch nach einem Vorspann finden,
 * Trennzeichen bestimmen und jede Spalte einer Aufgabe zuordnen. Grundlage sind die Spaltennamen deutscher Banken; die
 * Reihenfolge der Namen je Aufgabe ist die Rangfolge, wenn mehrere passen.
 */
import { normalizeRuleText } from "../rule-match";
import { CSV_DELIMITERS, readCsvRecords, type CsvDelimiter, type CsvRecord } from "./table";

/** Aufgaben, die sich von Hand zuordnen lassen. */
export const CSV_MANUAL_ROLES = [
  "bookingDate", "amount", "debit", "credit", "sign", "name", "iban", "remittance", "valueDate", "type", "currency", "endToEndId", "ownIban", "status",
] as const;
export type CsvManualRole = (typeof CSV_MANUAL_ROLES)[number];
/** Weitere Spalten, die nur automatisch erkannt werden (Zahler und Empfaenger getrennt; PayPal). */
export type CsvRole = CsvManualRole | "payer" | "payee" | "fee" | "net" | "impact" | "transactionId" | "relatedId" | "invoiceNumber";

export type CsvColumns = Partial<Record<CsvRole, number>>;

export interface CsvLayout {
  /** Kennung des erkannten Formats, z. B. `sparkasse-camt`; `allgemein` bei bekannten Spalten ohne bekannte Bank. */
  bank: string;
  delimiter: CsvDelimiter;
  /** Stelle der Kopfzeile in der Liste der nicht leeren Zeilen; -1 = ohne Kopfzeile. */
  headerRow: number;
  columns: CsvColumns;
}

const NAMES: Record<CsvRole, readonly string[]> = {
  bookingDate: [
    "buchungstag", "buchungsdatum", "buchung", "datumbuchung", "bookingdate", "settlementdatelocal", "settlementdateutc", "abrechnungsdatumlokal", "abrechnungsdatumutc",
    "datum", "date", "transaktionsdatum", "umsatzdatum", "operationdatelocal", "valutadatum", "valuta", "wertstellung", "wertstellungsdatum",
  ],
  valueDate: ["valutadatum", "valuta", "wertstellung", "wertstellungsdatum", "wert", "wertdatum", "valuedate"],
  amount: [
    "betrag", "betrageur", "betragineur", "betragin", "umsatz", "umsatzeur", "umsatzineur", "buchungsbetrag", "amounteur", "amount",
    "totalamountinclvat", "gesamtbetraginklmwst", "gesamtbetraginklust", "brutto", "gross",
  ],
  debit: ["soll", "solleur", "belastung", "ausgabe", "ausgaben", "ausgang", "debit"],
  credit: ["haben", "habeneur", "gutschrift", "einnahme", "einnahmen", "eingang", "credit"],
  sign: ["sollhaben", "sh", "sollhabenkennzeichen", "sollhabenkz", "debitcredit"],
  name: [
    "namezahlungsbeteiligter", "beguenstigterzahlungspflichtiger", "empfaengerzahlungspflichtiger", "auftraggeberbeguenstigter", "beguenstigterauftraggeber",
    "auftraggeberempfaenger", "empfaengerauftraggeber", "zahlungspflichtigerzahlungsempfaenger", "zahlungsempfaengerzahlungspflichtiger", "zahlungsbeteiligter",
    "partnername", "counterpartyname", "namedergegenpartei", "gegenpartei", "namegegenkonto", "namedesgegenkontos", "gegenkontoinhaber", "payee", "name",
  ],
  iban: [
    "ibanzahlungsbeteiligter", "kontonummeriban", "ibankontonummer", "ibandergegenpartei", "ibangegenkonto", "gegenkontoiban", "zahlungsempfaengeriban",
    "partneriban", "counterpartyiban", "iban", "kontonummer", "accountnumber", "kontonr", "gegenkonto", "konto",
  ],
  remittance: [
    "verwendungszweck", "vorgangverwendungszweck", "paymentreference", "zahlungsreferenz", "reference", "referenz", "betreff", "subject", "beschreibung", "description",
    "zweck", "text", "buchungstext", "notiz", "hinweis", "note",
  ],
  type: ["buchungstext", "umsatzart", "umsatztyp", "transaktionstyp", "transactiontype", "textschluessel", "buchungsart", "paymentmethod", "typ", "art", "type", "beschreibung", "description"],
  currency: ["waehrung", "currency", "waehrungbetrag", "whg"],
  endToEndId: ["kundenreferenzendtoend", "endtoendreferenz", "endtoendid", "endezuendereferenz", "endtoendref"],
  ownIban: ["ibanauftragskonto", "ibanauftraggeberkonto", "auftragskonto", "eigeneiban", "kontoiban"],
  status: ["status", "buchungsstatus", "umsatzstatus", "info"],
  payer: ["zahlungspflichtiger", "auftraggeber"],
  payee: ["zahlungsempfaengerin", "zahlungsempfaenger", "empfaenger"],
  fee: ["gebuehr", "gebuehren", "entgelt", "fee", "fees"],
  net: ["netto", "net"],
  impact: ["auswirkungaufguthaben", "auswirkungenaufguthaben", "balanceimpact"],
  transactionId: ["transaktionscode", "transactionscode", "transactionid", "transaktionsid"],
  relatedId: ["txnreferenzkennung", "zugehoerigertransaktionscode", "referencetxnid"],
  invoiceNumber: ["rechnungsnummer", "invoicenumber"],
};

/** Spaltenname ohne Schreibweise: „Betrag (€)“ -> „betrag“, „Begünstigter/Zahlungspflichtiger“ -> „beguenstigterzahlungspflichtiger“. */
export function headerKey(name: string): string {
  return normalizeRuleText(name).replace(/[^a-z0-9]+/g, "");
}

/** Betragsspalten, deren Name schon Euro nennt; eine Waehrungsspalte daneben meint dann meist den Ursprungsbetrag. */
const EURO_HEADER = /\((?:eur|€)\)|\bin (?:eur|€)|\beur$/i;
export const isEuroHeader = (name: string): boolean => EURO_HEADER.test(name.trim());

/** Zuordnung einer Kopfzeile. Fehlt Datum oder Betrag, ist es keine Kopfzeile; `columns` nennt trotzdem, was erkannt wurde. */
export function columnsOfHeader(cells: readonly string[]): { columns: CsvColumns; complete: boolean } {
  const keys = cells.map(headerKey);
  const find = (role: CsvRole, except: readonly (number | undefined)[] = []): number | undefined => {
    for (const name of NAMES[role]) {
      const at = keys.findIndex((k, i) => k === name && !except.includes(i));
      if (at !== -1) return at;
    }
    return undefined;
  };
  const c: CsvColumns = {};
  const set = (role: CsvRole, at: number | undefined): void => {
    if (at !== undefined) c[role] = at;
  };
  set("bookingDate", find("bookingDate"));
  set("valueDate", find("valueDate", [c.bookingDate]));
  set("debit", find("debit"));
  set("credit", find("credit"));
  if (c.debit === undefined || c.credit === undefined) {
    delete c.debit;
    delete c.credit;
    set("amount", find("amount"));
  }
  set("sign", find("sign"));
  set("name", find("name"));
  const [payer, payee] = [find("payer"), find("payee")];
  if (payer !== undefined && payee !== undefined && c.name === undefined) {
    c.payer = payer;
    c.payee = payee;
  } else if (c.name === undefined) set("name", payee ?? payer);
  set("remittance", find("remittance"));
  set("type", find("type", [c.remittance]));
  set("ownIban", find("ownIban"));
  set("iban", find("iban", [c.ownIban]));
  set("endToEndId", find("endToEndId"));
  // DKB fuehrt die Ende-zu-Ende-Referenz als „Kundenreferenz“; bei anderen Banken ist die Bedeutung dieser Spalte nicht sicher.
  if (c.endToEndId === undefined && c.payer !== undefined) {
    const at = keys.indexOf("kundenreferenz");
    if (at !== -1) c.endToEndId = at;
  }
  set("status", find("status"));
  const gross = keys.some((k) => k === "brutto" || k === "gross");
  if (gross && find("net") !== undefined && find("fee") !== undefined) {
    c.amount = find("amount");
    delete c.debit;
    delete c.credit;
    delete c.iban;
    for (const role of ["fee", "net", "impact", "transactionId", "relatedId", "invoiceNumber"] as const) set(role, find(role));
  } else {
    const at = keys.findIndex((k) => k === "transactionid");
    // Qonto: eindeutige Kennung je Umsatz.
    if (at !== -1 && keys.includes("counterpartyname")) c.transactionId = at;
  }
  // Mehrere Waehrungsspalten (ING: Saldo und Betrag): es gilt die direkt hinter dem Betrag. Nennt der Betrag selbst Euro,
  // gehoert eine Waehrungsspalte zum Ursprungsbetrag.
  const money = c.amount ?? c.credit;
  if (money !== undefined && !isEuroHeader(cells[money] ?? "")) {
    if (NAMES.currency.includes(keys[money + 1] ?? "")) c.currency = money + 1;
    else set("currency", find("currency"));
  }
  const complete = c.bookingDate !== undefined && (c.amount !== undefined || c.credit !== undefined) && (c.name ?? c.payer ?? c.remittance ?? c.type) !== undefined;
  return { columns: c, complete };
}

function bankOfHeader(cells: readonly string[], columns: CsvColumns): string {
  const keys = new Set(cells.map(headerKey));
  const has = (...names: string[]): boolean => names.every((n) => keys.has(n));
  if (columns.fee !== undefined) return "paypal";
  if (has("bezeichnungauftragskonto") || has("vorgangverwendungszweck")) return "volksbank";
  if (has("auftragskonto", "beguenstigterzahlungspflichtiger")) return has("kundenreferenzendtoend") ? "sparkasse-camt" : "sparkasse-mt940";
  if (has("zahlungsempfaengerin", "umsatztyp") || has("auftraggeberbeguenstigter", "kontonummer", "blz")) return "dkb";
  if (has("auftraggeberempfaenger", "buchung")) return "ing";
  if (has("ibanauftraggeberkonto", "umsatzart")) return "commerzbank";
  if (has("beguenstigterauftraggeber")) return "deutsche-bank";
  if (has("partnername", "paymentreference") || has("payee", "transactiontype", "amounteur") || has("empfaenger", "transaktionstyp", "betrageur")) return "n26";
  if (has("counterpartyname", "totalamountinclvat")) return "qonto";
  if (has("datum", "wertstellung", "name", "konto", "bank", "betrag")) return "moneymoney";
  return "allgemein";
}

const HEADER_SEARCH = 40;

/** Kopfzeile mit den meisten erkannten Spalten in den ersten Zeilen; null = nichts erkannt. */
export function detectLayout(text: string): CsvLayout | null {
  let best: { layout: CsvLayout; score: number } | null = null;
  for (const delimiter of CSV_DELIMITERS) {
    const head = readCsvRecords(text, delimiter, HEADER_SEARCH);
    for (const [headerRow, { cells }] of head.entries()) {
      if (cells.length < 3) continue;
      const { columns, complete } = columnsOfHeader(cells);
      const score = Object.keys(columns).length;
      if (!complete || (best && best.score >= score)) continue;
      best = { layout: { bank: bankOfHeader(cells, columns), delimiter, headerRow, columns: withUnnamedSign(columns, cells, head.slice(headerRow + 1)) }, score };
    }
  }
  return best?.layout ?? null;
}

/** Volksbank: Die letzte Spalte ohne Namen nennt je Zeile S oder H. */
function withUnnamedSign(columns: CsvColumns, header: readonly string[], rows: readonly CsvRecord[]): CsvColumns {
  if (columns.sign !== undefined || columns.amount === undefined || columns.fee !== undefined) return columns;
  const at = columns.amount + 1;
  if ((header[at] ?? "") !== "" || rows.length === 0) return columns;
  return rows.some((r) => /^[SH]$/i.test(r.cells[at] ?? "")) && rows.every((r) => /^[SH]?$/i.test(r.cells[at] ?? "")) ? { ...columns, sign: at } : columns;
}

const looksLikeValue = (s: string): boolean => /^[+-]?[\d.,\s]+(?:€|EUR|[+-])?$/i.test(s) || /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}/.test(s);

/**
 * Nicht erkannte Datei: das Trennzeichen mit den gleichmaessigsten Zeilen und die vermutliche Kopfzeile (erste breite Zeile
 * ohne Datum und Betrag). null = keine Tabelle.
 */
export function guessTable(text: string): CsvLayout | null {
  let best: { delimiter: CsvDelimiter; width: number; count: number; records: CsvRecord[] } | null = null;
  for (const delimiter of CSV_DELIMITERS) {
    const records = readCsvRecords(text, delimiter, HEADER_SEARCH);
    const counts = new Map<number, number>();
    for (const r of records) if (r.cells.length >= 3) counts.set(r.cells.length, (counts.get(r.cells.length) ?? 0) + 1);
    for (const [width, count] of counts) {
      if (!best || count > best.count || (count === best.count && width > best.width)) best = { delimiter, width, count, records };
    }
  }
  // Kopfzeile und mindestens ein Umsatz; die breiten Zeilen muessen ueberwiegend gleich breit sein.
  if (!best || best.count < 2 || best.count * 2 < best.records.filter((r) => r.cells.length >= 3).length) return null;
  const { records, width, delimiter } = best;
  const first = records.findIndex((r) => r.cells.length === width);
  const cells = records[first]!.cells;
  const headerRow = cells.some((c) => c !== "" && looksLikeValue(c)) ? -1 : first;
  return { bank: "manuell", delimiter, headerRow, columns: headerRow === -1 ? {} : columnsOfHeader(cells).columns };
}
