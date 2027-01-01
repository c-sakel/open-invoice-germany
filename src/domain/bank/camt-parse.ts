/**
 * CAMT.052 (Kontobewegungen), CAMT.053 (Kontoauszug) und CAMT.054 (Soll-/Haben-Anzeige) einlesen, Versionen 02 bis 13.
 * Reine Auswertung ohne Datenbankzugriff; Betraege in Integer-Cent.
 */
import { z } from "zod";
import { berlinParts } from "@/lib/berlin-time";
import { BALANCE_CODES, type BalanceCode } from "@/domain/accounting/constants";
import { assertSafeXml, parseXmlTree } from "./camt-xml";
import { CamtFormatError, MAX_CAMT_ENTRIES } from "./errors";

export { transactionFingerprints } from "./fingerprint";

/** Merkmale, die der Import vor der Korrektur (Vorzeichen, Betrag und Gegenpartei je Einzelposten) gespeichert haette. */
export type LegacyTransaction = Omit<ParsedTransaction, "legacy"> & {
  /** Gegenpartei dieses Teils nach heutiger Lesart (die fruehere nennt bei Belastungen oft die eigene Firma). */
  actual?: Party;
};

type Party = { name: string | null; iban: string | null };

export interface ParsedTransaction {
  bookingDate: Date;
  valueDate: Date | null;
  amountCents: number;
  currency: string;
  direction: "CRDT" | "DBIT";
  /**
   * REGULAR oder OWN_RETURN (Gutschrift mit Rueckgabeinfo ohne Rueckbuchungskennzeichen = Rueckgabe einer eigenen
   * Zahlung). OWN_RETURN entsteht nur mit `includeDebits` und ist keine Rueckgabe im Sinne von `isReturn`.
   */
  kind: "REGULAR" | "OWN_RETURN";
  /** Rueckgabe/Rueckbuchung (Ruecklastschrift, RtrInf, Rueckbuchungskennzeichen): nie buchbar, nur zur Pruefung. */
  isReturn: boolean;
  /** Eintrag mit Rueckbuchungskennzeichen (RvslInd) der Bank. */
  isReversal: boolean;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  remittance: string;
  endToEndId: string | null;
  acctSvcrRef: string | null;
  bankTxCode: string | null;
  returnReason: string | null;
  /**
   * Nur gesetzt, wenn frueher anders gelesen: so stehen Bestandsumsaetze in der Datenbank. Der Import erkennt sie
   * daran wieder (mehrere, wenn der Eintrag heute als ein Umsatz, frueher aber je Einzelposten gelesen wurde).
   */
  legacy?: LegacyTransaction[];
}

/** Saldo einer Meldung (nur mit `includeDebits`); Betrag vorzeichenbehaftet (DBIT negativ), |Cent| <= int4. */
export interface ParsedBalance {
  code: BalanceCode;
  amountCents: number;
  currency: string;
  /** Berliner Kalendertag als UTC-Mitternacht. */
  balanceDate: Date;
}

export interface ParsedStatement {
  accountIban: string;
  statementId: string | null;
  seqNo: string | null;
  periodFrom: Date | null;
  periodTo: Date | null;
  transactions: ParsedTransaction[];
  /** Leer ohne `includeDebits`. */
  balances: ParsedBalance[];
}

export interface ParsedCamt {
  /** CSV entsteht in `csv/parse.ts`, ONLINE und PAYPAL im Abruf ueber einen Dienst (gleiche Gestalt, damit der Import derselbe ist). */
  format: "CAMT052" | "CAMT053" | "CAMT054" | "CSV" | "ONLINE" | "PAYPAL";
  schemaVersion: string;
  statements: ParsedStatement[];
  entryCount: number;
  skippedCount: number;
  /** Verworfene Umsaetze je Grund (NOT_BOOKED, OUTGOING, RETURN_OF_OUTGOING, ZERO_AMOUNT; CSV zusaetzlich NON_EUR, NO_BALANCE_EFFECT). */
  skippedReasons: Record<string, number>;
  /** Verworfene Salden mit |Cent| > int4 (Warnung BALANCE_OUT_OF_RANGE); ohne `includeDebits` immer 0. */
  balanceOutOfRange: number;
  /** Sammeleintraege, deren Einzelposten nicht den gebuchten Betrag ergeben: als ein Umsatz uebernommen (Warnung BATCH_MERGED). */
  mergedBatches: number;
  /** Nur CSV: Hinweise fuer die Vorschau. */
  notes?: ReadonlyArray<"IMPACT_UNKNOWN" | "DATE_ORDER_ASSUMED">;
}

export interface ParseCamtOptions {
  /**
   * Belastungen, Rueckgaben eigener Zahlungen und Salden uebernehmen (nur bei eingeschalteter Buchhaltung).
   * Standard false = bisheriges Ergebnis.
   */
  includeDebits?: boolean;
}

const MAX_REMITTANCE = 500;
const MAX_CENTS = 2_147_483_647;

/** Betrag ohne Obergrenze int4 (bis 10 Vorkommastellen, sicher als Ganzzahl). */
function parseUnboundedCents(s: string): number {
  const m = /^(\d{1,10})(?:\.(\d+))?$/.exec(s.trim());
  if (!m) throw new CamtFormatError("Ungültiger Betrag in der Datei.", "BAD_AMOUNT");
  const frac = m[2] ?? "";
  if (frac.length > 2 && /[1-9]/.test(frac.slice(2))) {
    throw new CamtFormatError("Ungültiger Betrag in der Datei.", "BAD_AMOUNT");
  }
  const cents = Number(m[1]) * 100 + Number((frac + "00").slice(0, 2));
  if (!Number.isSafeInteger(cents)) throw new CamtFormatError("Ungültiger Betrag in der Datei.", "BAD_AMOUNT");
  return cents;
}

/** "1234.5" -> 123450. Hoechstens zwei signifikante Nachkommastellen, kein Vorzeichen, kein Exponent. */
export function parseCamtAmount(s: string): number {
  const cents = parseUnboundedCents(s);
  if (cents > MAX_CENTS) throw new CamtFormatError("Ungültiger Betrag in der Datei.", "BAD_AMOUNT");
  return cents;
}

// ── Baum normalisieren (Namensraum-Praefixe weg, xmlns-Attribute weg) ────────

type Tree = string | Tree[] | { [k: string]: Tree };

function stripPrefix(key: string): string {
  const i = key.indexOf(":");
  return i === -1 ? key : key.slice(i + 1);
}

function normalize(v: unknown, depth: number): Tree {
  if (depth > 80) throw new CamtFormatError("Die XML-Struktur ist zu tief verschachtelt.", "TOO_DEEP");
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map((x) => normalize(x, depth + 1));
  if (v && typeof v === "object") {
    const out: { [k: string]: Tree } = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (k === "@xmlns" || k.startsWith("@xmlns:")) continue;
      out[k.startsWith("@") ? k : stripPrefix(k)] = normalize(val, depth + 1);
    }
    return out;
  }
  return "";
}

// ── Zod-Schemas (alles optional, Struktur wird tolerant gelesen) ──────────────

const oneOrMany = <T extends z.ZodTypeAny>(schema: T) =>
  z.union([schema, z.array(schema)]).transform((v): z.infer<T>[] => (Array.isArray(v) ? v : [v]));

const textParts = z.union([z.string(), z.array(z.string())]).optional();
const text = z.union([
  z.string(),
  // Mit Attributen ("#") bzw. als CDATA-Abschnitt ("$") liefert der Parser ein Objekt.
  z
    .object({ "#": textParts, $: textParts })
    .passthrough()
    .transform((v) => [v["#"], v.$].flat().filter((x): x is string => typeof x === "string").join("")),
]);
const optText = text.optional();

const amount = z.object({ "@Ccy": z.string(), "#": z.string() }).passthrough();
const dateChoice = z
  .object({ Dt: optText, DtTm: optText })
  .passthrough()
  .optional();
const partyName = z
  .object({ Nm: optText, Pty: z.object({ Nm: optText }).passthrough().optional() })
  .passthrough();
const acct = z.object({ Id: z.object({ IBAN: optText }).passthrough().optional() }).passthrough();
const bkTxCd = z
  .object({
    Domn: z
      .object({
        Cd: optText,
        Fmly: z.object({ Cd: optText, SubFmlyCd: optText }).passthrough().optional(),
      })
      .passthrough()
      .optional(),
    Prtry: z.object({ Cd: optText }).passthrough().optional(),
  })
  .passthrough();

const txDtlsSchema = z
  .object({
    Refs: z.object({ EndToEndId: optText, AcctSvcrRef: optText }).passthrough().optional(),
    Amt: amount.optional(),
    CdtDbtInd: optText,
    AmtDtls: z.object({ TxAmt: z.object({ Amt: amount.optional() }).passthrough().optional() }).passthrough().optional(),
    BkTxCd: bkTxCd.optional(),
    RltdPties: z
      .object({
        Dbtr: partyName.optional(),
        DbtrAcct: acct.optional(),
        Cdtr: partyName.optional(),
        CdtrAcct: acct.optional(),
      })
      .passthrough()
      .optional(),
    RmtInf: z
      .object({
        Ustrd: oneOrMany(text).optional(),
        Strd: oneOrMany(z.object({ CdtrRefInf: z.object({ Ref: optText }).passthrough().optional() }).passthrough()).optional(),
      })
      .passthrough()
      .optional(),
    RtrInf: z
      .union([z.string(), z.object({ Rsn: z.object({ Cd: optText, Prtry: optText }).passthrough().optional() }).passthrough()])
      .optional(),
  })
  .passthrough();

const entrySchema = z
  .object({
    Amt: amount.optional(),
    CdtDbtInd: optText,
    RvslInd: optText,
    Sts: z.union([z.string(), z.object({ Cd: optText }).passthrough()]).optional(),
    BookgDt: dateChoice,
    ValDt: dateChoice,
    AcctSvcrRef: optText,
    BkTxCd: bkTxCd.optional(),
    NtryDtls: oneOrMany(
      z.object({ TxDtls: oneOrMany(txDtlsSchema).optional() }).passthrough(),
    ).optional(),
  })
  .passthrough();

// Salden werden erst mit `includeDebits` ausgewertet; das Schema bleibt tolerant (unknown), damit eine fehlerhafte
// Saldenangabe das bisherige Ergebnis ohne Belastungen nie veraendert.
const balanceSchema = z
  .object({
    Tp: z.object({ CdOrPrtry: z.object({ Cd: optText }).passthrough().optional() }).passthrough().optional(),
    Amt: amount.optional(),
    CdtDbtInd: optText,
    Dt: dateChoice,
  })
  .passthrough();

const stmtSchema = z
  .object({
    Id: optText,
    ElctrncSeqNb: optText,
    LglSeqNb: optText,
    FrToDt: z.object({ FrDtTm: optText, ToDtTm: optText }).passthrough().optional(),
    Acct: acct.optional(),
    Bal: z.unknown().optional(),
    Ntry: oneOrMany(entrySchema).optional(),
  })
  .passthrough();

const stmtContainer = (child: string) => z.object({ [child]: oneOrMany(stmtSchema).optional() }).passthrough();

// ── Hilfen ───────────────────────────────────────────────────────────────────

const NS_RE = /^urn:iso:std:iso:20022:tech:xsd:camt\.(052|053|054)\.001\.(0[2-9]|1[0-3])$/;

function badDate(): never {
  throw new CamtFormatError("Ungültiges Datum in der Datei.", "BAD_DATE");
}

function utcMidnight(y: number, m: number, d: number): Date {
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) badDate();
  return date;
}

/** `Dt` (Kalendertag) oder `DtTm` (Zeitpunkt -> Berliner Kalendertag), gespeichert als UTC-Mitternacht. */
function parseDay(choice: { Dt?: string; DtTm?: string } | undefined): Date | null {
  if (!choice) return null;
  const dt = choice.Dt?.trim();
  if (dt) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:Z|[+-]\d{2}:\d{2})?$/.exec(dt);
    if (!m) return badDate();
    return utcMidnight(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  const dtTm = choice.DtTm?.trim();
  if (dtTm) return dayFromDateTime(dtTm);
  return null;
}

function dayFromDateTime(s: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/.exec(s);
  if (!m) return badDate();
  if (!m[4]) return utcMidnight(Number(m[1]), Number(m[2]), Number(m[3])); // ohne Zone: Datumsteil gilt
  const instant = new Date(s);
  if (Number.isNaN(instant.getTime())) return badDate();
  const p = berlinParts(instant);
  return utcMidnight(p.year, p.month, p.day);
}

function periodDay(s: string | undefined): Date | null {
  if (!s) return null;
  try {
    return /T/.test(s) ? dayFromDateTime(s.trim()) : parseDay({ Dt: s });
  } catch {
    return null;
  }
}

/** Steuerzeichen und mehrfacher Leerraum werden zu einem Leerzeichen. */
export function cleanBankText(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
}

function normIban(s: string | undefined): string | null {
  if (!s) return null;
  const v = s.replace(/\s+/g, "").toUpperCase();
  return /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(v) ? v : null;
}

function txCode(c: z.infer<typeof bkTxCd> | undefined): string | null {
  if (!c) return null;
  const parts = [c.Domn?.Cd, c.Domn?.Fmly?.Cd, c.Domn?.Fmly?.SubFmlyCd].filter((x): x is string => !!x);
  const v = parts.length > 0 ? parts.join("-") : (c.Prtry?.Cd ?? "");
  return v ? cleanBankText(v).slice(0, 100) || null : null;
}

/** Familien-/Unterfamilien-Codes (ISO 20022) fuer Rueckgaben, Ruecklastschriften und Rueckueberweisungen. */
const RETURN_SUBFAMILIES = new Set(["RDDT", "ARET", "RRTN", "UPDD"]);

function bankCodeIsReturn(...codes: Array<z.infer<typeof bkTxCd> | undefined>): boolean {
  return codes.some((c) => {
    const sub = c?.Domn?.Fmly?.SubFmlyCd?.trim().toUpperCase();
    return sub !== undefined && RETURN_SUBFAMILIES.has(sub);
  });
}

type Stmt = z.infer<typeof stmtSchema>;
type Entry = z.infer<typeof entrySchema>;
type TxDtls = z.infer<typeof txDtlsSchema>;

function entryStatus(e: Entry): string {
  const s = e.Sts;
  const v = typeof s === "string" ? s : (s?.Cd ?? "");
  return v.trim();
}

/** Gegenpartei wie vor der Korrektur gelesen (immer zuerst der Zahler), nur fuer die Wiedererkennung von Bestandsumsaetzen. */
function legacyCounterparty(d: TxDtls | undefined): Party {
  const rp = d?.RltdPties;
  const name = rp?.Dbtr?.Nm ?? rp?.Dbtr?.Pty?.Nm ?? rp?.Cdtr?.Nm ?? rp?.Cdtr?.Pty?.Nm;
  const iban = normIban(rp?.DbtrAcct?.Id?.IBAN) ?? normIban(rp?.CdtrAcct?.Id?.IBAN);
  const n = name ? cleanBankText(name).slice(0, 140) : "";
  return { name: n || null, iban };
}

/**
 * Gegenpartei aus Sicht des Kontos: bei Gutschriften der Zahler (Dbtr), bei Belastungen der Empfaenger (Cdtr). Rueckgaben
 * und Rueckbuchungen nennen die Parteien der urspruenglichen Zahlung, dort ist es umgekehrt. Das eigene Konto ist nie die
 * Gegenpartei; die andere Seite gilt nur, wenn sie erkennbar nicht das eigene Konto ist (bei Rueckgaben: fremd sein kann).
 */
function counterparty(d: TxDtls | undefined, dir: "CRDT" | "DBIT", returned: boolean, ownIban: string): Party {
  const rp = d?.RltdPties;
  const read = (p: { Nm?: string; Pty?: { Nm?: string } } | undefined, a: { Id?: { IBAN?: string } } | undefined): Party => ({
    name: cleanBankText(p?.Nm ?? p?.Pty?.Nm ?? "").slice(0, 140) || null,
    iban: normIban(a?.Id?.IBAN),
  });
  const dbtr = read(rp?.Dbtr, rp?.DbtrAcct);
  const cdtr = read(rp?.Cdtr, rp?.CdtrAcct);
  const [first, second] = (dir === "CRDT") !== returned ? [dbtr, cdtr] : [cdtr, dbtr];
  const present = (p: Party): boolean => (p.name !== null || p.iban !== null) && p.iban !== ownIban;
  if (present(first)) return first;
  if (present(second) && (second.iban !== null || returned)) return second;
  return { name: null, iban: null };
}

function remittanceOf(d: TxDtls | undefined): string {
  const parts: string[] = [];
  for (const u of d?.RmtInf?.Ustrd ?? []) parts.push(u);
  for (const s of d?.RmtInf?.Strd ?? []) if (s.CdtrRefInf?.Ref) parts.push(s.CdtrRefInf.Ref);
  return cleanBankText(parts.join(" ")).slice(0, MAX_REMITTANCE);
}

type Money = { cents: number; currency: string };

function readMoney(a: z.infer<typeof amount> | undefined): Money | null {
  if (!a) return null;
  const currency = a["@Ccy"].trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new CamtFormatError("Ungültiger Betrag in der Datei.", "BAD_AMOUNT");
  return { cents: parseCamtAmount(a["#"]), currency };
}

/** Wie `readMoney`, unlesbar = null: ein Betrag stoert erst, wenn der Umsatz auch uebernommen wird. */
function tryMoney(a: z.infer<typeof amount> | undefined): Money | null {
  try {
    return readMoney(a);
  } catch (e) {
    if (e instanceof CamtFormatError) return null;
    throw e;
  }
}

/** Betrag des Einzelpostens (V08+: Amt, V02: AmtDtls/TxAmt). */
const detailAmount = (d: TxDtls | undefined): Money | null => tryMoney(d?.Amt ?? d?.AmtDtls?.TxAmt?.Amt);

type Direction = "CRDT" | "DBIT";
const isDirection = (v: string | undefined): v is Direction => v === "CRDT" || v === "DBIT";
/** Richtung des Einzelpostens; ohne eigene Angabe (immer in Version 02) die des Eintrags. */
const detailDirection = (d: TxDtls | undefined, entryDir: Direction): Direction => {
  const own = d?.CdtDbtInd?.trim();
  return isDirection(own) ? own : entryDir;
};

/** Ergeben die Einzelposten mit Vorzeichen genau den gebuchten Betrag (gleiche Waehrung)? Unlesbare Betraege meldet erst der Umsatz. */
function detailsMatchEntry(details: readonly TxDtls[], booked: Money, dir: Direction): boolean {
  let sum = 0;
  for (const d of details) {
    const a = detailAmount(d);
    if (!a) return true;
    if (a.currency !== booked.currency) return false;
    sum += detailDirection(d, dir) === dir ? a.cents : -a.cents;
  }
  return sum === booked.cents;
}

type Counters = { entries: number; skipped: number; reasons: Record<string, number>; balanceOutOfRange: number; mergedBatches: number };

function skip(counters: Counters, reason: string): void {
  counters.skipped++;
  counters.reasons[reason] = (counters.reasons[reason] ?? 0) + 1;
}

/** Mehrere TxDtls ohne eigenen Betrag: ein Umsatz mit dem Betrag des Eintrags, Verwendungszwecke zusammengefuehrt. */
function mergedDetails(details: TxDtls[]): TxDtls {
  const first = details[0]!;
  const ustrd = details.flatMap((d) => d.RmtInf?.Ustrd ?? []);
  const strd = details.flatMap((d) => d.RmtInf?.Strd ?? []);
  return {
    ...first,
    RmtInf: { ...(first.RmtInf ?? {}), Ustrd: ustrd, Strd: strd },
    RtrInf: details.find((d) => d.RtrInf !== undefined)?.RtrInf,
  };
}

const BALANCE_CODE_SET: ReadonlySet<string> = new Set(BALANCE_CODES);
const isBalanceCode = (c: string): c is BalanceCode => BALANCE_CODE_SET.has(c);

/**
 * Salden einer Meldung: nur Codes aus `BALANCE_CODES` (Tp/CdOrPrtry/Cd), Betrag mit Vorzeichen aus CdtDbtInd (DBIT negativ),
 * Datum `Dt/Dt` oder `Dt/DtTm` (Berliner Tag). Ungueltiger Betrag/Datum -> CamtFormatError (wie bei Umsaetzen);
 * fehlende Richtung/Datum/Betrag oder fremde Codes -> verworfen; |Cent| > int4 -> verworfen und gezaehlt.
 */
function parseBalances(raw: unknown, counters: Counters): ParsedBalance[] {
  if (raw === undefined) return [];
  const list = oneOrMany(balanceSchema).safeParse(raw);
  if (!list.success) throw new CamtFormatError("Die Datei hat nicht die erwartete CAMT-Struktur.", "MALFORMED");
  const out: ParsedBalance[] = [];
  for (const b of list.data) {
    const code = b.Tp?.CdOrPrtry?.Cd?.trim().toUpperCase() ?? "";
    if (!isBalanceCode(code)) continue;
    const dir = b.CdtDbtInd?.trim();
    if (!b.Amt || (dir !== "CRDT" && dir !== "DBIT")) continue;
    const currency = b.Amt["@Ccy"].trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw new CamtFormatError("Ungültiger Betrag in der Datei.", "BAD_AMOUNT");
    const cents = parseUnboundedCents(b.Amt["#"]);
    const balanceDate = parseDay(b.Dt);
    if (!balanceDate) continue;
    if (cents > MAX_CENTS) {
      counters.balanceOutOfRange++;
      continue;
    }
    out.push({ code, amountCents: dir === "DBIT" ? -cents : cents, currency, balanceDate });
  }
  return out;
}

const LEGACY_FIELDS = ["amountCents", "currency", "direction", "counterpartyName", "counterpartyIban"] as const;

function parseStatement(st: Stmt, counters: Counters, includeDebits: boolean): ParsedStatement {
  const accountIban = normIban(st.Acct?.Id?.IBAN);
  if (!accountIban) throw new CamtFormatError("Die Datei enthält keine gültige Konto-IBAN.", "NO_IBAN");
  const transactions: ParsedTransaction[] = [];
  for (const e of st.Ntry ?? []) {
    counters.entries++;
    const dir = e.CdtDbtInd?.trim();
    if (entryStatus(e) !== "BOOK" || (dir !== "CRDT" && dir !== "DBIT")) {
      skip(counters, "NOT_BOOKED");
      continue;
    }
    const isReversal = e.RvslInd?.trim().toLowerCase() === "true";
    const bookingDate = parseDay(e.BookgDt) ?? parseDay(e.ValDt);
    if (!bookingDate) return badDate();
    const valueDate = parseDay(e.ValDt);
    let details = (e.NtryDtls ?? []).flatMap((n) => n.TxDtls ?? []);
    if (details.length > 1) {
      const withAmount = details.filter((d) => d.Amt ?? d.AmtDtls?.TxAmt?.Amt).length;
      if (withAmount === 0) details = [mergedDetails(details)];
      else if (withAmount < details.length) {
        throw new CamtFormatError("Einzelbuchungen eines Eintrags sind nur teilweise mit Betrag angegeben.", "BAD_AMOUNT");
      }
    }
    const booked = tryMoney(e.Amt);
    const read = (d: TxDtls | undefined, unitDir: Direction, amt: Money, legacy: boolean): LegacyTransaction | string => {
      const hasReturnInfo = d?.RtrInf !== undefined;
      let isReturn = isReversal || hasReturnInfo || bankCodeIsReturn(d?.BkTxCd, e.BkTxCd);
      const returned = isReturn;
      let kind: ParsedTransaction["kind"] = "REGULAR";
      // Gutschrift mit Rueckgabeinfo: Rueckgabe einer eigenen Zahlung, kein Zahlungseingang.
      if (unitDir === "CRDT" && isReturn && !isReversal) {
        if (!includeDebits) return "RETURN_OF_OUTGOING";
        kind = "OWN_RETURN";
        isReturn = false;
      }
      if (unitDir === "DBIT" && !isReturn && !includeDebits) return "OUTGOING";
      if (amt.cents === 0) return "ZERO_AMOUNT";
      const actual = counterparty(d, legacy ? detailDirection(d, unitDir) : unitDir, returned, accountIban);
      const cp = legacy ? legacyCounterparty(d) : actual;
      const e2e = d?.Refs?.EndToEndId?.trim();
      const rtr = d?.RtrInf;
      const reason = rtr && typeof rtr !== "string" ? (rtr.Rsn?.Cd ?? rtr.Rsn?.Prtry) : undefined;
      return {
        bookingDate,
        valueDate,
        amountCents: amt.cents,
        currency: amt.currency,
        direction: unitDir,
        kind,
        isReturn,
        isReversal,
        counterpartyName: cp.name,
        counterpartyIban: cp.iban,
        remittance: remittanceOf(d),
        endToEndId: e2e && e2e !== "NOTPROVIDED" ? cleanBankText(e2e).slice(0, 100) || null : null,
        acctSvcrRef: cleanBankText(d?.Refs?.AcctSvcrRef ?? e.AcctSvcrRef ?? "").slice(0, 100) || null,
        bankTxCode: txCode(d?.BkTxCd) ?? txCode(e.BkTxCd),
        returnReason: reason ? cleanBankText(reason).slice(0, 100) || null : null,
        ...(legacy ? { actual } : {}),
      };
    };
    /** Fruehere Lesart: Richtung des Eintrags, Betrag des Einzelpostens auch in fremder Waehrung, Zahler vor Empfaenger. */
    const readLegacy = (d: TxDtls | undefined, single: boolean): LegacyTransaction | null => {
      const amt = detailAmount(d) ?? (single ? booked : null);
      const t = amt ? read(d, dir, amt, true) : null;
      return t === null || typeof t === "string" ? null : t;
    };

    // Gebucht ist der Betrag des Eintrags: er gilt bei einem einzelnen Posten immer. Mehrere Posten muessen ihn mit
    // Vorzeichen ergeben; sonst (fremde Waehrung, fehlende Vorzeichen, Entgelte) wird der Eintrag ein Umsatz.
    const parts = details;
    const merge = parts.length > 1 && booked !== null && !detailsMatchEntry(parts, booked, dir);
    if (merge) {
      // Partei, Referenz und Rueckgabekennzeichen einzelner Posten gelten nicht fuer die ganze Summe.
      const allReturned = parts.every((p) => p.RtrInf !== undefined);
      details = [{ ...mergedDetails(parts), Refs: undefined, RltdPties: undefined, BkTxCd: undefined, ...(allReturned ? {} : { RtrInf: undefined }) }];
    }
    const units: Array<TxDtls | undefined> = details.length > 0 ? details : [undefined];
    for (const d of units) {
      const single = units.length === 1;
      const amt = single ? (booked ?? detailAmount(d)) : detailAmount(d);
      const unit = read(d, single && booked !== null ? dir : detailDirection(d, dir), amt ?? { cents: 0, currency: "" }, false);
      if (unit === "OUTGOING" || unit === "RETURN_OF_OUTGOING") {
        skip(counters, unit);
        continue;
      }
      if (!amt) throw new CamtFormatError("Ungültiger Betrag in der Datei.", "BAD_AMOUNT");
      if (typeof unit === "string") {
        skip(counters, unit);
        continue;
      }
      const legacy = (merge ? parts.map((p) => readLegacy(p, false)) : [readLegacy(d, single)]).filter((t): t is LegacyTransaction => t !== null);
      const changed = legacy.length > 1 || legacy.some((t) => LEGACY_FIELDS.some((f) => t[f] !== unit[f]));
      if (merge) counters.mergedBatches++;
      transactions.push(changed ? { ...unit, legacy } : unit);
    }
  }
  const seq = st.ElctrncSeqNb ?? st.LglSeqNb;
  return {
    accountIban,
    statementId: st.Id ? cleanBankText(st.Id).slice(0, 100) || null : null,
    seqNo: seq ? cleanBankText(seq).slice(0, 50) || null : null,
    periodFrom: periodDay(st.FrToDt?.FrDtTm),
    periodTo: periodDay(st.FrToDt?.ToDtTm),
    transactions,
    balances: includeDebits ? parseBalances(st.Bal, counters) : [],
  };
}

/** Liest CAMT.052/.053/.054; ruft `assertSafeXml` selbst auf, bevor der Parser das XML sieht. */
export function parseCamt(xml: string, options: ParseCamtOptions = {}): ParsedCamt {
  const includeDebits = options.includeDebits === true;
  assertSafeXml(xml);
  const entryTags = xml.match(/<(?:[\w.-]+:)?Ntry[\s>/]/g);
  if ((entryTags?.length ?? 0) > MAX_CAMT_ENTRIES) {
    throw new CamtFormatError("Die Datei enthält zu viele Buchungen.", "TOO_MANY_ENTRIES");
  }
  const raw = parseXmlTree(xml);
  if (!raw || typeof raw !== "object") throw new CamtFormatError("Die Datei ist kein CAMT-Kontoauszug.", "NOT_CAMT");
  const rootEntry = Object.entries(raw as Record<string, unknown>).find(([k]) => stripPrefix(k) === "Document");
  if (!rootEntry) throw new CamtFormatError("Die Datei ist kein CAMT-Kontoauszug.", "NOT_CAMT");
  const rootRaw = rootEntry[1];
  const nsValues =
    rootRaw && typeof rootRaw === "object"
      ? Object.entries(rootRaw as Record<string, unknown>)
          .filter(([k, v]) => (k === "@xmlns" || k.startsWith("@xmlns:")) && typeof v === "string")
          .map(([, v]) => v as string)
      : [];
  if (nsValues.length === 0) throw new CamtFormatError("Die Datei ist kein CAMT-Kontoauszug.", "NOT_CAMT");
  const match = nsValues.map((v) => NS_RE.exec(v)).find((m): m is RegExpExecArray => m !== null);
  if (!match) throw new CamtFormatError("Diese CAMT-Version wird nicht unterstützt (erlaubt: camt.052, camt.053 und camt.054, Version 02 bis 13).", "UNSUPPORTED_VERSION");
  const format = match[1] === "052" ? "CAMT052" : match[1] === "053" ? "CAMT053" : "CAMT054";
  const schemaVersion = `camt.${match[1]}.001.${match[2]}`;

  const doc = normalize(rootRaw, 0);
  const root = doc && typeof doc === "object" && !Array.isArray(doc) ? doc : {};
  const [containerKey, childKey] =
    format === "CAMT052"
      ? ["BkToCstmrAcctRpt", "Rpt"]
      : format === "CAMT053"
        ? ["BkToCstmrStmt", "Stmt"]
        : ["BkToCstmrDbtCdtNtfctn", "Ntfctn"];
  const container = stmtContainer(childKey).safeParse(root[containerKey]);
  if (!container.success) throw new CamtFormatError("Die Datei hat nicht die erwartete CAMT-Struktur.", "MALFORMED");
  const stmts = container.data[childKey] ?? [];
  if (stmts.length === 0) throw new CamtFormatError("Die Datei enthält keinen Kontoauszug.", "MALFORMED");

  const counters: Counters = { entries: 0, skipped: 0, reasons: {}, balanceOutOfRange: 0, mergedBatches: 0 };
  const statements = stmts.map((s) => parseStatement(s as Stmt, counters, includeDebits));
  return {
    format,
    schemaVersion,
    statements,
    entryCount: counters.entries,
    skippedCount: counters.skipped,
    skippedReasons: counters.reasons,
    balanceOutOfRange: counters.balanceOutOfRange,
    mergedBatches: counters.mergedBatches,
  };
}
