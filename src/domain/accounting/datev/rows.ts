/**
 * Journalbuchung → Zeilen des DATEV-Buchungsstapels (rein, ohne Datenbank).
 *
 * Das Journal trägt Netto und Steuer getrennt, DATEV rechnet die Steuer aus dem Umsatz (Automatikkonto oder Steuerschlüssel).
 * Regel je Steuerschlüssel einer Buchung:
 * 1. Bemessungszeilen und Steuerzeilen passen zusammen, die Steuer steht auf dem Steuerkonto, das DATEV zum Schlüssel anspricht:
 *    eine Zeile mit dem Bruttobetrag (§ 13b und ig. Erwerb: Nettobetrag), Automatikkonto ohne, sonst mit Steuerschlüssel. So
 *    füllt der Stapel auch die Umsatzsteuer-Voranmeldung der Kanzlei. Rundungsreste stehen als eigene Zeile auf dem Steuerkonto.
 * 2. Sonst (Steuer noch nicht fällig, Umbuchung, Kleinunternehmer mit § 13b, EUSt, eigenes Steuerkonto): Netto und Steuer in
 *    getrennten Zeilen; auf Automatikkonten hebt Schlüssel 40 die Automatik auf. Die Kennzahlen nennt `openKz`.
 *
 * Schlüssel: DATEV-Dokument 0904313 (2/3 Umsatzsteuer 7/19 %, 8/9 Vorsteuer 7/19 %, 18/19 ig. Erwerb 7/19 %, 506 sonstige
 * EU-Leistung § 13b Abs. 1 UStG 19 %, 511 Leistung ausländischer Unternehmer § 13b Abs. 2 Nr. 1 UStG 19 %, 40 Aufhebung der
 * Automatik, nur mit Automatikkonto; Steuerschlüssel nur auf Konten ohne Automatik). Im Format vierstellig.
 *
 * `simulate` rechnet jede Zeile so zurück, wie DATEV sie bucht. Weicht die Summe je Konto um einen Cent vom Journal ab, wirft
 * `batchRows`: es entsteht nie ein Stapel, der vom Journal abweicht.
 */
import { mulDivRoundHalfUp } from "@/lib/money";
import type { AccountingChart } from "@/schemas/accounting";
import { TAX_TOLERANCE_CENTS } from "../constants";
import { datevAutomaticCode } from "../chart/datev-automatic";
import { AccountingError } from "../errors";
import { taxCodeByValue, type TaxCode, type TaxCodeValue } from "../tax-code/codes";

export const BU_SUSPEND = "0040";

interface TaxKey {
  bu: string;
  /** Steuerkonto; bei § 13b/ig. Erwerb Vorsteuer. */
  tax: Record<AccountingChart, number>;
  /** Geschuldete Umsatzsteuer (§ 13b/ig. Erwerb). */
  counter?: Record<AccountingChart, number>;
}

const TAX_KEYS: Partial<Record<TaxCodeValue, TaxKey>> = {
  UST19: { bu: "0003", tax: { SKR03: 1776, SKR04: 3806 } },
  UST7: { bu: "0002", tax: { SKR03: 1771, SKR04: 3801 } },
  VST19: { bu: "0009", tax: { SKR03: 1576, SKR04: 1406 } },
  VST7: { bu: "0008", tax: { SKR03: 1571, SKR04: 1401 } },
  RC13B_EU: { bu: "0506", tax: { SKR03: 1577, SKR04: 1407 }, counter: { SKR03: 1787, SKR04: 3837 } },
  RC13B_OTHER: { bu: "0511", tax: { SKR03: 1577, SKR04: 1407 }, counter: { SKR03: 1787, SKR04: 3837 } },
  IGE19: { bu: "0019", tax: { SKR03: 1574, SKR04: 1404 }, counter: { SKR03: 1774, SKR04: 3804 } },
  IGE7: { bu: "0018", tax: { SKR03: 1572, SKR04: 1402 }, counter: { SKR03: 1772, SKR04: 3802 } },
};

export interface RowSourceLine {
  /** Konto im Journal. */
  account: number;
  /** Abweichendes Konto im Stapel (Personenkonto statt Sammelkonto Forderungen/Verbindlichkeiten). */
  person?: number;
  side: string;
  amountCents: number;
  taxCode: string | null;
  vatKz: string | null;
}

export interface RowContext {
  chart: AccountingChart;
  /** Konten der Art TAX. */
  taxAccounts: ReadonlySet<number>;
}

export interface BatchRow {
  /** Feld 7; bei Zeilen mit Steuer immer das Konto ohne Steuerwirkung. */
  account: number;
  accountIsPerson: boolean;
  /** Feld 8: trägt Automatik bzw. Schlüssel. */
  counterAccount: number;
  counterIsPerson: boolean;
  /** Seite von `account`. */
  side: "S" | "H";
  cents: number;
  buKey: string | null;
  /** Steuerwirkung, die DATEV aus der Zeile rechnet. */
  taxCode: TaxCodeValue | null;
}

export interface EntryRows {
  rows: BatchRow[];
  /** Kennzahlen, die DATEV aus diesen Zeilen nicht selbst ableitet. */
  openKz: string[];
}

interface Leg {
  /** Eindeutig je Konto des Stapels. */
  id: string;
  account: number;
  person: boolean;
  /** Vorzeichenbehaftet, Soll positiv. */
  cents: number;
  code: TaxCodeValue | null;
  /** Automatik wirkt auf dieses Konto (dann Schlüssel 40, wenn `code` null). */
  automatic: boolean;
}

const signed = (l: RowSourceLine): number => (l.side === "D" ? l.amountCents : -l.amountCents);
const sum = (n: readonly number[]): number => n.reduce((a, b) => a + b, 0);
const signedShare = (cents: number, num: number, den: number): number => Math.sign(cents) * mulDivRoundHalfUp(Math.abs(cents), num, den);

function plainLeg(ctx: RowContext, l: Pick<RowSourceLine, "account" | "person">, cents: number): Leg {
  const person = l.person !== undefined;
  const account = l.person ?? l.account;
  return { id: `${person ? "P" : "S"}${account}`, account, person, cents, code: null, automatic: !person && datevAutomaticCode(ctx.chart, l.account) !== undefined };
}

/** Bildet die Zeilen eines Steuerschlüssels als Bruttozeilen ab; null = nicht eindeutig, getrennt buchen. */
function keyedLegs(ctx: RowContext, code: TaxCode, base: readonly RowSourceLine[], tax: readonly RowSourceLine[]): Leg[] | null {
  if (base.length === 0) return null;
  const auto = base.map((l) => (l.person === undefined ? datevAutomaticCode(ctx.chart, l.account) : undefined));
  const key = TAX_KEYS[code.code];
  if (code.rateBasisPoints === 0) {
    // Steuerfrei: nur das passende Automatikkonto trägt die Kennzahl; ein Schlüssel wird nicht gesetzt.
    if (tax.length > 0 || code.directAmount || !auto.every((a) => a === code.code)) return null;
    return base.map((l) => ({ ...plainLeg(ctx, l, signed(l)), code: code.code }));
  }
  if (key === undefined || !auto.every((a) => a === undefined || a === code.code)) return null;
  const taxAccount = key.tax[ctx.chart];
  const counterAccount = key.counter?.[ctx.chart];
  if (!tax.every((l) => l.account === taxAccount || l.account === counterAccount)) return null;
  const computed = base.map((l) => signedShare(signed(l), code.rateBasisPoints, 10_000));
  const due = sum(tax.filter((l) => l.account === taxAccount).map(signed));
  const owed = sum(tax.filter((l) => l.account === counterAccount).map(signed));
  const rest = due - sum(computed);
  if (Math.abs(rest) > (TAX_TOLERANCE_CENTS + 1) * base.length) return null;
  if (counterAccount !== undefined && due + owed !== 0) return null;
  const legs: Leg[] = base.map((l, i) => ({ ...plainLeg(ctx, l, counterAccount === undefined ? signed(l) + computed[i] : signed(l)), code: code.code }));
  if (rest !== 0) {
    legs.push(plainLeg(ctx, { account: taxAccount }, rest));
    if (counterAccount !== undefined) legs.push(plainLeg(ctx, { account: counterAccount }, -rest));
  }
  return legs;
}

function row(debit: Leg, credit: Leg, cents: number): BatchRow {
  // Steuer bzw. Automatik gehört ins Gegenkonto; sonst steht das Personenkonto vorn.
  const back = debit.code !== null || (credit.code === null && ((debit.automatic && !credit.automatic) || (credit.person && !debit.person)));
  const [front, counter] = back ? [credit, debit] : [debit, credit];
  const suspended = counter.code === null && (counter.automatic || front.automatic);
  return {
    account: front.account,
    accountIsPerson: front.person,
    counterAccount: counter.account,
    counterIsPerson: counter.person,
    side: back ? "H" : "S",
    cents,
    buKey: suspended ? BU_SUSPEND : counter.code !== null && !counter.automatic ? (TAX_KEYS[counter.code]?.bu ?? null) : null,
    taxCode: counter.code,
  };
}

/** Verteilt Soll an Haben. Eine Zeile trägt höchstens eine Steuerseite und dann kein zweites Automatikkonto; null = geht nicht auf. */
function pairLegs(input: readonly Leg[]): BatchRow[] | null {
  const legs = input.filter((l) => l.cents !== 0).map((l) => ({ ...l }));
  const rows: BatchRow[] = [];
  const book = (a: Leg, b: Leg): void => {
    const cents = Math.min(Math.abs(a.cents), Math.abs(b.cents));
    const [d, c] = a.cents > 0 ? [a, b] : [b, a];
    rows.push(row(d, c, cents));
    d.cents -= cents;
    c.cents += cents;
  };
  const plain = (l: Leg): boolean => l.code === null && !l.automatic;
  for (const k of legs.filter((l) => l.code !== null)) {
    for (const p of legs) if (k.cents !== 0 && plain(p) && p.cents * k.cents < 0) book(k, p);
    if (k.cents === 0) continue;
    // Beide Seiten tragen Steuer (Schlussrechnung mit Abschlag): über das Personenkonto der Buchung.
    const hub = legs.find((l) => l.person && plain(l));
    if (!hub) return null;
    const via = { ...hub, cents: -k.cents };
    legs.push({ ...hub, cents: k.cents });
    book(k, via);
  }
  // Rest ohne Steuer: Soll und Haben in Zeilenreihenfolge.
  const debits = legs.filter((l) => l.cents > 0);
  const credits = legs.filter((l) => l.cents < 0);
  while (debits.length > 0 && credits.length > 0) {
    // Gleiches Konto auf beiden Seiten (Verrechnung über das Personenkonto) braucht keine Zeile.
    if (debits[0].id === credits[0].id) {
      const cents = Math.min(debits[0].cents, -credits[0].cents);
      debits[0].cents -= cents;
      credits[0].cents += cents;
    } else book(debits[0], credits[0]);
    if (debits[0].cents === 0) debits.shift();
    if (credits[0].cents === 0) credits.shift();
  }
  return debits.length === 0 && credits.length === 0 ? rows : null;
}

/** Salden je Konto, wie DATEV sie aus den Zeilen bucht (Soll positiv; Schlüssel `S<Sachkonto>` bzw. `P<Personenkonto>`). */
export function simulate(chart: AccountingChart, rows: readonly BatchRow[]): Map<string, number> {
  const out = new Map<string, number>();
  const add = (id: string, cents: number): void => void out.set(id, (out.get(id) ?? 0) + cents);
  for (const r of rows) {
    const front = r.side === "S" ? r.cents : -r.cents;
    add(`${r.accountIsPerson ? "P" : "S"}${r.account}`, front);
    const counter = `${r.counterIsPerson ? "P" : "S"}${r.counterAccount}`;
    const code = r.taxCode === null ? null : taxCodeByValue(r.taxCode);
    const key = r.taxCode === null ? undefined : TAX_KEYS[r.taxCode];
    if (!code || key === undefined || code.rateBasisPoints === 0) {
      add(counter, -front);
    } else if (key.counter !== undefined) {
      const tax = signedShare(-front, code.rateBasisPoints, 10_000);
      add(counter, -front);
      add(`S${key.tax[chart]}`, tax);
      add(`S${key.counter[chart]}`, -tax);
    } else {
      const tax = signedShare(-front, code.rateBasisPoints, 10_000 + code.rateBasisPoints);
      add(counter, -front - tax);
      add(`S${key.tax[chart]}`, tax);
    }
  }
  return out;
}

function expected(ctx: RowContext, lines: readonly RowSourceLine[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of lines) {
    const leg = plainLeg(ctx, l, signed(l));
    out.set(leg.id, (out.get(leg.id) ?? 0) + leg.cents);
  }
  return out;
}

function differences(want: ReadonlyMap<string, number>, got: ReadonlyMap<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const id of new Set([...want.keys(), ...got.keys()])) {
    const d = (want.get(id) ?? 0) - (got.get(id) ?? 0);
    if (d !== 0) out.set(id, d);
  }
  return out;
}

export function batchRows(ctx: RowContext, lines: readonly RowSourceLine[]): EntryRows {
  const want = expected(ctx, lines);
  const codes = [...new Set(lines.flatMap((l) => (l.taxCode === null ? [] : [l.taxCode])))];
  const covered = new Set<RowSourceLine>();
  const legs: Leg[] = [];
  for (const value of codes) {
    const code = taxCodeByValue(value);
    if (code === null) continue;
    const own = lines.filter((l) => l.taxCode === value);
    const keyed = keyedLegs(ctx, code, own.filter((l) => !ctx.taxAccounts.has(l.account)), own.filter((l) => ctx.taxAccounts.has(l.account)));
    if (keyed === null) continue;
    legs.push(...keyed);
    own.forEach((l) => covered.add(l));
  }
  for (const l of lines) if (!covered.has(l)) legs.push(plainLeg(ctx, l, signed(l)));

  let rows = pairLegs(legs);
  if (rows !== null) {
    // Teilzeilen runden je für sich: höchstens ein Cent je Zeile, ausgeglichen auf Konto und Steuerkonto.
    const diff = differences(want, simulate(ctx.chart, rows));
    if ([...diff.values()].some((d) => Math.abs(d) > (rows?.length ?? 0))) rows = null;
    else if (diff.size > 0) {
      const fix = pairLegs([...diff].map(([id, cents]) => (id.startsWith("P") ? plainLeg(ctx, { account: 0, person: Number(id.slice(1)) }, cents) : plainLeg(ctx, { account: Number(id.slice(1)) }, cents))));
      rows = fix === null ? null : [...rows, ...fix];
    }
  }
  if (rows === null) {
    covered.clear();
    rows = pairLegs(lines.map((l) => plainLeg(ctx, l, signed(l))));
  }
  if (rows === null || differences(want, simulate(ctx.chart, rows)).size > 0) throw new AccountingError("UNBALANCED");
  const openKz = [...new Set(lines.filter((l) => !covered.has(l)).flatMap((l) => (l.vatKz === null ? [] : [l.vatKz])))].sort();
  return { rows, openKz };
}
