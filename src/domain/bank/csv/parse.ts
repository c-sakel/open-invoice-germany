/**
 * CSV-Kontoauszug deutscher Banken einlesen (rein). Das Ergebnis hat dieselbe Gestalt wie ein CAMT-Auszug und laeuft durch
 * denselben Import. Uebernommen werden nur gebuchte Umsaetze in Euro. Fehlermeldungen nennen die Zeile, nie ihren Inhalt.
 *
 * PayPal: nur Zeilen, die das Guthaben aendern; Bruttobetrag und Gebuehr werden zwei Umsaetze. PayPal nennt keine IBAN, das
 * Konto laeuft unter der festen Kennung `PAYPAL_ACCOUNT_ID`.
 */
import { createHash } from "node:crypto";
import { isValidIban, normalizeIban } from "@/lib/iban";
import { cleanBankText, type ParsedCamt, type ParsedStatement, type ParsedTransaction } from "../camt-parse";
import { CamtFormatError } from "../errors";
import { normalizeRuleText } from "../rule-match";
import { CSV_MANUAL_ROLES, detectLayout, guessTable, headerKey, type CsvColumns, type CsvLayout, type CsvRole } from "./columns";
import { CsvInputNeededError, type CsvMapping, type CsvTableInfo } from "./input";
import { readCsvRecords, type CsvRecord } from "./table";
import { dayOrderOf, decimalMarkOf, isPendingText, parseCents, parseDay } from "./values";

/** Kennung des PayPal-Guthabens in der Form einer IBAN (Land XP ist nicht vergeben), damit es ein Geldkonto haben kann. */
export const PAYPAL_ACCOUNT_ID = "XP40PAYPALEUR0000001";

export interface ParseCsvOptions {
  /** Wie bei CAMT: Belastungen nur bei eingeschalteter Buchhaltung. */
  includeDebits?: boolean;
  /** Manche Banken schreiben die IBAN nur in den Dateinamen. */
  fileName?: string;
  /** Eigenes Konto nach Auswahl, falls die Datei keines nennt. */
  accountIban?: string;
  /** Zuordnung von Hand; `ask` fragt auch bei bekannten Spalten nach. */
  mapping?: CsvMapping | "ask";
}

const PREVIEW_ROWS = 5;
const PREVIEW_CELL = 80;

const FOOTER = /^(?:anfangssaldo|endsaldo|startsaldo|(?:letzter |alter |neuer )?kontostand|(?:alter |neuer )saldo)(?: (?:vom|am|per|zum) [\d.]+)?:?$/;
const TOTALS = /^(?:summe|gesamt)\b/;
const RETURNED = /ruecklast|rueckbuch|retoure|rueckgabe|rueckueberweis|ruecklaeufer|returned|chargeback/;
const FEE_TEXT = /entgelt|gebuehr|\bfee\b/;
/** PayPal ohne Spalte „Auswirkung auf Guthaben“: Vorgaenge, die nur vormerken oder anfordern. */
const PAYPAL_NO_EFFECT = /autorisierung|authori[sz]ation|bestellung|\border\b|anforderung|request|einbehaltung|\bhold\b|rechnung (?:gesendet|erhalten)|invoice (?:sent|received)/;

const none = (s: string): string | null => {
  const v = cleanBankText(s);
  return v === "" || v === "-" || /^(?:notprovided|nicht angegeben|nonref)$/i.test(v) ? null : v;
};

/** IBANs in einem Vorspann oder Dateinamen (nur mit gueltiger Pruefsumme). */
function ibansIn(text: string): string[] {
  const upper = text.toUpperCase();
  const german = upper.match(/DE\d{2}(?:\s?\d{4}){4}\s?\d{2}(?!\d)/g) ?? [];
  const other = upper.split(/[^A-Z0-9]+/);
  return [...german, ...other].map(normalizeIban).filter(isValidIban);
}

/** Verwendungszweck mit SEPA-Kennungen ("EREF+... SVWZ+..."): Zweck und Ende-zu-Ende-Referenz getrennt. */
function splitSepaTags(text: string): { remittance: string; endToEndId: string | null } {
  if (!/(?:SVWZ|EREF)\+/.test(text)) return { remittance: text, endToEndId: null };
  const parts = new Map<string, string>();
  for (const m of text.matchAll(/(EREF|KREF|MREF|CRED|DEBT|SVWZ|ABWA|ABWE|IBAN|BIC)\+\s?([\s\S]*?)(?=(?:EREF|KREF|MREF|CRED|DEBT|SVWZ|ABWA|ABWE|IBAN|BIC)\+|$)/g)) parts.set(m[1]!, m[2]!.trim());
  return { remittance: parts.get("SVWZ") ?? "", endToEndId: none(parts.get("EREF") ?? "") };
}

function signatureOf(layout: CsvLayout, header: readonly string[], width: number): string {
  return createHash("sha256").update(JSON.stringify([layout.delimiter, layout.headerRow === -1 ? width : header.map(headerKey)])).digest("hex").slice(0, 16);
}

export function parseCsvStatement(text: string, options: ParseCsvOptions = {}): ParsedCamt {
  const { includeDebits = false, mapping } = options;
  const manual = mapping !== undefined && mapping !== "ask" ? mapping : null;
  const detected = manual ? null : detectLayout(text);
  const layout: CsvLayout | null = manual ? { bank: "manuell", ...manual } : (detected ?? guessTable(text));
  if (!layout) {
    throw new CamtFormatError("Die Datei ist weder ein CAMT-Kontoauszug noch eine CSV-Datei mit Umsätzen.", "MALFORMED");
  }
  const records = readCsvRecords(text, layout.delimiter);
  const header = layout.headerRow === -1 ? [] : (records[layout.headerRow]?.cells ?? []);
  const preamble = records.slice(0, Math.max(0, layout.headerRow));
  let body = records.slice(layout.headerRow + 1);
  const width = Math.max(header.length, layout.headerRow === -1 ? Math.max(0, ...body.slice(0, 40).map((r) => r.cells.length)) : 0);
  const c: CsvColumns = layout.columns;
  if (Object.values(c).some((at) => at >= width)) {
    throw new CamtFormatError("Die Zuordnung der Spalten passt nicht zu dieser Datei.", "MALFORMED");
  }
  const cell = (r: CsvRecord, role: CsvRole): string => {
    const at = c[role];
    return at === undefined ? "" : (r.cells[at] ?? "");
  };
  // Manche Dateien wiederholen die Kopfzeile je Konto.
  if (header.length > 0) body = body.filter((r) => r.cells.some((v, i) => v !== (header[i] ?? "")));

  // Eigenes Konto: Spalte der Datei, sonst Vorspann, sonst Dateiname, sonst Auswahl.
  const paypal = layout.bank === "paypal";
  const inPreamble = new Set(preamble.flatMap((r) => r.cells.flatMap(ibansIn)));
  const inName = new Set(ibansIn(options.fileName ?? ""));
  const stated = inPreamble.size === 1 ? [...inPreamble][0]! : inName.size === 1 ? [...inName][0]! : null;
  const chosen = options.accountIban ? normalizeIban(options.accountIban) : null;
  const ownIn = (r: CsvRecord): string | null => {
    const v = normalizeIban(cell(r, "ownIban"));
    return isValidIban(v) ? v : null;
  };
  const fallback = stated ?? chosen ?? (paypal ? PAYPAL_ACCOUNT_ID : null);

  const table = (): CsvTableInfo => ({
    delimiter: layout.delimiter,
    headerRow: layout.headerRow,
    columns: Array.from({ length: width }, (_, i) => (header[i] ?? "").slice(0, PREVIEW_CELL)),
    rows: body.slice(0, PREVIEW_ROWS).map((r) => Array.from({ length: width }, (_, i) => cleanBankText(r.cells[i] ?? "").slice(0, PREVIEW_CELL))),
    guess: Object.fromEntries(CSV_MANUAL_ROLES.flatMap((role) => (c[role] === undefined ? [] : [[role, c[role]]]))),
    signature: signatureOf(layout, header, width),
    accountMissing: fallback === null && !body.some(ownIn),
  });
  if (mapping === "ask" || (!manual && !detected)) throw new CsvInputNeededError("CSV_COLUMNS_UNKNOWN", table());

  const failed = (r: CsvRecord, what: string, code: "BAD_AMOUNT" | "BAD_DATE" | "MALFORMED"): CamtFormatError =>
    new CamtFormatError(`Zeile ${r.line}: ${what}`, code);
  const moneyRoles = (["amount", "debit", "credit", "fee", "net"] as const).filter((role) => c[role] !== undefined);
  const isFooter = (r: CsvRecord): boolean =>
    cell(r, "name") === "" && (r.cells.some((v) => v !== "" && FOOTER.test(normalizeRuleText(v))) || TOTALS.test(normalizeRuleText(r.cells.find((v) => v !== "") ?? "")));
  const rows = body.filter((r) => !isFooter(r));
  const mark = decimalMarkOf(rows.flatMap((r) => moneyRoles.map((role) => cell(r, role))));
  if (mark === "mixed") throw new CamtFormatError("Die Beträge der Datei sind uneinheitlich geschrieben (Komma und Punkt). Bitte die Datei neu exportieren.", "BAD_AMOUNT");
  const order = dayOrderOf(rows.map((r) => cell(r, "bookingDate")));
  if (!order) throw new CamtFormatError("Das Datumsformat der Datei ist uneinheitlich. Bitte die Datei neu exportieren.", "BAD_DATE");

  const money = (r: CsvRecord, role: CsvRole): number => {
    const raw = cell(r, role);
    if (raw === "" || raw === "-") return 0;
    const v = parseCents(raw, mark);
    if (!v) throw failed(r, "Der Betrag ist nicht lesbar.", "BAD_AMOUNT");
    return v.cents;
  };
  const amountRole: CsvRole = c.amount !== undefined ? "amount" : "credit";
  /** „Ausgang“ ohne Minuszeichen gibt es nur, wenn die ganze Spalte ohne Vorzeichen ist. */
  const unsigned = c.amount !== undefined && c.sign === undefined && !rows.some((r) => /[-\u2212\u2013]/.test(cell(r, "amount")) || /[SH]\s*$/i.test(cell(r, "amount")));
  const signedAmount = (r: CsvRecord): number => {
    if (c.amount === undefined) {
      const [debit, credit] = [money(r, "debit"), money(r, "credit")];
      if (debit !== 0 && credit !== 0) throw failed(r, "Soll und Haben sind beide gefüllt.", "BAD_AMOUNT");
      return debit !== 0 ? -Math.abs(debit) : credit;
    }
    const v = money(r, "amount");
    if (c.sign !== undefined && v !== 0) {
      const sign = normalizeRuleText(cell(r, "sign"));
      if (/^(?:s|soll|d|debit|-|ausgang|belastung)$/.test(sign)) return -Math.abs(v);
      if (/^(?:h|haben|c|credit|\+|eingang|gutschrift)$/.test(sign)) return Math.abs(v);
      throw failed(r, "Die Angabe Soll oder Haben fehlt.", "BAD_AMOUNT");
    }
    return unsigned && /^(?:ausgang|belastung)$/.test(normalizeRuleText(cell(r, "type"))) ? -v : v;
  };
  const headerCurrency = /\(([A-Z]{3})\)/.exec(header[c[amountRole] ?? -1] ?? "")?.[1] ?? "EUR";
  const currencyOf = (r: CsvRecord): string => {
    const v = cell(r, "currency").toUpperCase();
    return v === "" ? headerCurrency : v === "€" || v === "EURO" ? "EUR" : v;
  };

  // PayPal: Umrechnungszeilen nennen keinen Namen, verweisen aber auf die Zahlung.
  const nameByTransaction = new Map<string, string>();
  if (paypal) for (const r of rows) if (cell(r, "transactionId") !== "" && cell(r, "name") !== "") nameByTransaction.set(cell(r, "transactionId"), cell(r, "name"));

  const skippedReasons: Record<string, number> = {};
  let entryCount = 0;
  let impactUnknown = false;
  const statements = new Map<string, ParsedTransaction[]>();
  const skip = (reason: string): void => {
    skippedReasons[reason] = (skippedReasons[reason] ?? 0) + 1;
  };
  let accountMissing = false;

  for (const r of rows) {
    const rawDay = cell(r, "bookingDate");
    const hasMoney = moneyRoles.some((role) => cell(r, role) !== "");
    // Reine Textzeilen unter der Tabelle (Hinweise der Bank); alles andere ohne lesbaren Tag ist ein Fehler.
    if (!hasMoney && (rawDay === "" || r.cells.filter((v) => v !== "").length === 1)) continue;
    entryCount++;
    if (r.cells.slice(width).some((v) => v !== "")) {
      throw failed(r, "Die Zeile hat mehr Spalten als die Kopfzeile. Bitte die Datei neu exportieren.", "MALFORMED");
    }
    const status = cell(r, "status");
    const typeText = normalizeRuleText(cell(r, "type"));
    if (paypal) {
      const impact = normalizeRuleText(cell(r, "impact"));
      if (impact === "memo") {
        skip(isPendingText(status) ? "NOT_BOOKED" : "NO_BALANCE_EFFECT");
        continue;
      }
      if (!/^(?:soll|haben|debit|credit|belastung|gutschrift)$/.test(impact)) {
        impactUnknown = true;
        if (isPendingText(status) || PAYPAL_NO_EFFECT.test(typeText)) {
          skip(isPendingText(status) ? "NOT_BOOKED" : "NO_BALANCE_EFFECT");
          continue;
        }
      }
    } else if (isPendingText(status)) {
      skip("NOT_BOOKED");
      continue;
    }
    if (rawDay === "" || isPendingText(rawDay)) {
      skip("NOT_BOOKED");
      continue;
    }
    const bookingDate = parseDay(rawDay, order.order);
    if (!bookingDate) throw failed(r, "Das Datum ist nicht lesbar.", "BAD_DATE");
    if (!hasMoney) throw failed(r, "Der Betrag fehlt.", "BAD_AMOUNT");
    if (currencyOf(r) !== "EUR") {
      skip("NON_EUR");
      continue;
    }
    let cents = signedAmount(r);
    let fee = paypal ? money(r, "fee") : 0;
    if (paypal && cell(r, "net") !== "" && cents + fee !== money(r, "net")) {
      // Netto ist, was das Guthaben aendert; gehen Brutto und Gebuehr nicht auf, zaehlt nur das.
      cents = money(r, "net");
      fee = 0;
    }
    const own = ownIn(r) ?? fallback;
    if (!own) {
      accountMissing = true;
      continue;
    }
    if (chosen && own !== chosen) {
      throw new CamtFormatError("Die Datei gehört zu einem anderen Konto als dem ausgewählten.", "ACCOUNT_MISMATCH");
    }
    const list = statements.get(own) ?? [];
    statements.set(own, list);

    const sepa = splitSepaTags(cell(r, "remittance"));
    const id = none(cell(r, "transactionId"))?.slice(0, 90) ?? null;
    const text = paypal
      ? [cell(r, "remittance"), cell(r, "invoiceNumber") === "" ? "" : `Rechnung ${cell(r, "invoiceNumber")}`, cell(r, "type")].filter((s, i, a) => s !== "" && a.indexOf(s) === i).join(" ")
      : sepa.remittance;
    const remittance = (cleanBankText(text) || cleanBankText(cell(r, "type"))).slice(0, 500);
    const add = (value: number, over: Partial<ParsedTransaction>): void => {
      if (value === 0) return skip("ZERO_AMOUNT");
      const direction = value < 0 ? "DBIT" : "CRDT";
      const returned = over.kind === undefined && RETURNED.test(typeText) && !FEE_TEXT.test(typeText) && !(paypal && (direction === "CRDT" || PAYPAL_NO_EFFECT.test(typeText)));
      if (direction === "CRDT" && returned && !includeDebits) return skip("RETURN_OF_OUTGOING");
      if (direction === "DBIT" && !returned && !includeDebits) return skip("OUTGOING");
      const nameCell = c.payer !== undefined ? cell(r, direction === "DBIT" ? "payee" : "payer") : cell(r, "name");
      const name = nameCell === "" && paypal ? (nameByTransaction.get(cell(r, "relatedId")) ?? "") : nameCell;
      const iban = normalizeIban(cell(r, "iban"));
      list.push({
        bookingDate,
        valueDate: c.valueDate === undefined ? null : parseDay(cell(r, "valueDate"), order.order),
        amountCents: Math.abs(value),
        currency: "EUR",
        direction,
        kind: direction === "CRDT" && returned ? "OWN_RETURN" : "REGULAR",
        isReturn: direction === "DBIT" && returned,
        isReversal: false,
        counterpartyName: cleanBankText(name).slice(0, 140) || null,
        counterpartyIban: isValidIban(iban) && iban !== own ? iban : null,
        remittance,
        endToEndId: paypal ? id : (none(cell(r, "endToEndId"))?.slice(0, 100) ?? sepa.endToEndId?.slice(0, 100) ?? null),
        acctSvcrRef: id,
        bankTxCode: null,
        returnReason: null,
        ...over,
      });
    };
    add(cents, {});
    if (fee !== 0) {
      entryCount++;
      add(fee, {
        kind: "REGULAR",
        counterpartyName: "PayPal",
        remittance: `PayPal-Gebühr${id ? ` zu ${id}` : ""}`,
        endToEndId: id ? `${id}-FEE` : null,
      });
    }
  }

  if (accountMissing) throw new CsvInputNeededError("CSV_ACCOUNT_REQUIRED", table());
  if (statements.size === 0 && fallback) statements.set(fallback, []);
  const days = (txs: readonly ParsedTransaction[]): Date[] => txs.map((t) => t.bookingDate).sort((a, b) => a.getTime() - b.getTime());
  return {
    format: "CSV",
    schemaVersion: layout.bank,
    statements: [...statements].map(([accountIban, transactions]): ParsedStatement => {
      const sorted = days(transactions);
      return { accountIban, statementId: null, seqNo: null, periodFrom: sorted[0] ?? null, periodTo: sorted.at(-1) ?? null, transactions, balances: [] };
    }),
    entryCount,
    skippedCount: Object.values(skippedReasons).reduce((a, b) => a + b, 0),
    skippedReasons,
    balanceOutOfRange: 0,
    mergedBatches: 0,
    notes: [...(impactUnknown ? (["IMPACT_UNKNOWN"] as const) : []), ...(order.assumed ? (["DATE_ORDER_ASSUMED"] as const) : [])],
  };
}
