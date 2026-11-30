/**
 * Saldo-Abgleich je Geldkonto mit IBAN: Journalsaldo (Soll minus Haben aller Herkuenfte, inkl. Eroeffnung und Storno, bis
 * zum Berliner Tag des Saldos) gegen den Saldo des Kontoauszugs. Nur lesend; Summen in JS (Number, ganze Cent), nie per `_sum`
 * auf int4.
 *
 * Auszugssaldo je Meldung: Schlusssaldo `CLBD`; fehlt er in der juengsten Meldung, gilt deren `ITBD` bzw. `CLAV`.
 * Differenz = Journalsaldo minus Auszugssaldo (positiv: das Journal steht hoeher, z. B. fehlende Gebuehr).
 * Der erste abweichende Tag ist der fruehste Auszugssaldo der Abweichung, die bis zum juengsten Saldo anhaelt; bis dahin gelten die offenen Umsaetze und der
 * offene Transit (Kategorie UMBUCHUNG ohne Gegenseite) als Erklaerung.
 */
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { maskIban, normalizeIban } from "@/lib/iban";

export const TRANSIT_CATEGORY_KEY = "UMBUCHUNG";
const LINE_BLOCK = 5000;
const OPEN_STATUSES = ["OPEN", "PARTIAL", "RETURN"];

export interface BalancePoint {
  /** Berliner Tag des Auszugssaldos (JJJJ-MM-TT). */
  date: string;
  code: "CLBD" | "ITBD" | "CLAV";
  statementCents: number;
  journalCents: number;
  /** Journalsaldo minus Auszugssaldo. */
  differenceCents: number;
}

export interface AccountBalanceCheck {
  accountNumber: number;
  accountName: string;
  ibanMasked: string;
  /** Juengster Auszugssaldo; null = noch kein Saldo importiert. */
  latest: BalancePoint | null;
  /** Differenz des juengsten Saldos (0 ohne Saldo). */
  differenceCents: number;
  /** Beginn der bis zum juengsten Saldo anhaltenden Abweichung (JJJJ-MM-TT); null = keine Abweichung. */
  firstDeviationDate: string | null;
  /** Noch nicht zugeordnete Umsaetze bis zum ersten abweichenden Tag (sonst bis zum juengsten Saldo): Anzahl und Rest (CRDT +, DBIT -). */
  openTransactions: { count: number; restCents: number };
  /** Umbuchungen (Kategorie UMBUCHUNG) ohne Gegenumsatz auf diesem Konto bis zum Stichtag wie die offenen Umsaetze; `cents` vorzeichenbehaftet (CRDT +, DBIT -). */
  openTransit: { count: number; cents: number };
  status: "OK" | "DEVIATION" | "NO_STATEMENT";
}

export interface BalanceCheck {
  /** Berliner Tag der Auswertung (aus `now`). */
  asOf: string;
  accounts: AccountBalanceCheck[];
  /** IBANs mit importierten Salden oder Umsaetzen, aber ohne Geldkonto (maskiert). */
  unassignedIbans: string[];
}

interface Raw {
  importId: string;
  statementRef: string | null;
  code: string;
  balanceDate: Date;
  amountCents: number;
  createdAt: Date;
}

/** Auszugssalden einer IBAN als Folge von Punkten (aufsteigend nach Tag). */
export function statementPoints(rows: readonly Raw[], asOf: string): { date: string; code: "CLBD" | "ITBD" | "CLAV"; cents: number }[] {
  const groups = new Map<string, Raw[]>();
  for (const r of rows) {
    if (berlinDateKey(r.balanceDate) > asOf) continue;
    const key = `${r.importId}|${r.statementRef ?? ""}`;
    const g = groups.get(key);
    if (g) g.push(r);
    else groups.set(key, [r]);
  }
  const byDate = new Map<string, { code: "CLBD" | "ITBD" | "CLAV"; cents: number; at: number }>();
  const put = (r: Raw, code: "CLBD" | "ITBD" | "CLAV"): void => {
    const date = berlinDateKey(r.balanceDate);
    const prev = byDate.get(date);
    if (!prev || r.createdAt.getTime() >= prev.at) byDate.set(date, { code, cents: r.amountCents, at: r.createdAt.getTime() });
  };
  let latest: { date: string; at: number; rows: Raw[] } | null = null;
  for (const g of groups.values()) {
    const date = g.map((r) => berlinDateKey(r.balanceDate)).sort().at(-1) ?? "";
    const at = Math.max(...g.map((r) => r.createdAt.getTime()));
    if (!latest || date > latest.date || (date === latest.date && at >= latest.at)) latest = { date, at, rows: g };
    const clbd = g.filter((r) => r.code === "CLBD").sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).at(-1);
    if (clbd) put(clbd, "CLBD");
  }
  if (latest && !latest.rows.some((r) => r.code === "CLBD")) {
    for (const code of ["ITBD", "CLAV"] as const) {
      const r = latest.rows.filter((x) => x.code === code).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).at(-1);
      if (r) {
        put(r, code);
        break;
      }
    }
  }
  return [...byDate.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, v]) => ({ date, code: v.code, cents: v.cents }));
}

/** Tagessummen (Soll minus Haben) eines Kontos nach Berliner Buchungstag, blockweise gelesen. */
async function dailyJournalDeltas(orgId: string, ledgerAccountId: string): Promise<[string, number][]> {
  const byDay = new Map<string, number>();
  let cursor: string | undefined;
  for (;;) {
    const rows = await dbInternal.journalLine.findMany({
      where: { orgId, ledgerAccountId },
      select: { id: true, side: true, amountCents: true, entry: { select: { bookingDate: true } } },
      orderBy: { id: "asc" },
      take: LINE_BLOCK,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const r of rows) {
      const day = berlinDateKey(r.entry.bookingDate);
      byDay.set(day, (byDay.get(day) ?? 0) + (r.side === "D" ? r.amountCents : -r.amountCents));
    }
    if (rows.length < LINE_BLOCK) break;
    cursor = rows[rows.length - 1]?.id;
  }
  return [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
}

function saldoUpTo(deltas: readonly [string, number][], day: string): number {
  let sum = 0;
  for (const [d, v] of deltas) {
    if (d > day) break;
    sum += v;
  }
  return sum;
}

export async function getBalanceCheck(orgId: string, options: { now?: Date } = {}): Promise<BalanceCheck> {
  const asOf = berlinDateKey(options.now ?? new Date());
  const accounts = await dbInternal.ledgerAccount.findMany({
    where: { orgId, iban: { not: null } },
    select: { id: true, number: true, name: true, iban: true },
    orderBy: { number: "asc" },
  });
  const ibans = accounts.flatMap((a) => (a.iban === null ? [] : [a.iban]));
  const balances = await dbInternal.bankStatementBalance.findMany({
    where: { orgId, currency: "EUR", code: { in: ["CLBD", "ITBD", "CLAV"] } },
    select: { importId: true, accountIban: true, statementRef: true, code: true, balanceDate: true, amountCents: true, createdAt: true },
    orderBy: [{ balanceDate: "asc" }, { createdAt: "asc" }],
  });
  const balancesOf = new Map<string, Raw[]>();
  for (const b of balances) {
    const k = normalizeIban(b.accountIban);
    const g = balancesOf.get(k);
    if (g) g.push(b);
    else balancesOf.set(k, [b]);
  }

  // Umbuchungen (aktive Zuordnungen, nicht zurueckgenommen); offen ist jede, deren Gegenseite fehlt.
  const transit = await dbInternal.bankAssignment.findMany({
    where: { orgId, kind: "ASSIGN", target: "CATEGORY", categoryKey: TRANSIT_CATEGORY_KEY, undoneBy: { is: null } },
    select: { transactionId: true, counterpartTransactionId: true, amountCents: true, transaction: { select: { accountIban: true, direction: true, bookingDate: true } } },
  });
  // Ein Paar ist geschlossen, wenn BEIDE Seiten eine aktive Umbuchung über denselben Betrag haben (R-E3): Verweist X auf Y,
  // muss Y selbst als Umbuchung (ohne Gegenseite oder mit Rückverweis auf X) gebucht sein; sonst bleibt X offener Transit.
  const byTx = new Map<string, (typeof transit)[number][]>();
  for (const t of transit) byTx.set(t.transactionId, [...(byTx.get(t.transactionId) ?? []), t]);
  const closed = (t: (typeof transit)[number]): boolean => {
    if (t.counterpartTransactionId !== null) {
      return (byTx.get(t.counterpartTransactionId) ?? []).some((o) => o.amountCents === t.amountCents && (o.counterpartTransactionId === null || o.counterpartTransactionId === t.transactionId));
    }
    return transit.some((o) => o.counterpartTransactionId === t.transactionId && o.amountCents === t.amountCents);
  };

  const out: AccountBalanceCheck[] = [];
  for (const a of accounts) {
    if (a.iban === null) continue;
    const points = statementPoints(balancesOf.get(a.iban) ?? [], asOf);
    const deltas = await dailyJournalDeltas(orgId, a.id);
    const checked: BalancePoint[] = points.map((p) => {
      const journalCents = saldoUpTo(deltas, p.date);
      return { date: p.date, code: p.code, statementCents: p.cents, journalCents, differenceCents: journalCents - p.cents };
    });
    const latest = checked.at(-1) ?? null;
    // Erster abweichender Tag: Beginn der Abweichung, die bis zum juengsten Saldo anhaelt (fruehere, spaeter geschlossene zaehlen nicht).
    let first: BalancePoint | null = null;
    for (let i = checked.length - 1; i >= 0 && checked[i]!.differenceCents !== 0; i--) first = checked[i]!;
    const cutoff = first?.date ?? latest?.date ?? asOf;
    const open = await dbInternal.bankTransaction.findMany({
      where: { orgId, accountIban: a.iban, status: { in: OPEN_STATUSES }, bookingDate: { lte: new Date(`${cutoff}T00:00:00.000Z`) } },
      select: { direction: true, amountCents: true, allocatedCents: true },
    });
    let restCents = 0;
    for (const t of open) restCents += (t.direction === "CRDT" ? 1 : -1) * (t.amountCents - t.allocatedCents);
    const mine = transit.filter(
      (t) => normalizeIban(t.transaction.accountIban) === a.iban && !closed(t) && berlinDateKey(t.transaction.bookingDate) <= cutoff,
    );
    let transitCents = 0;
    for (const t of mine) transitCents += (t.transaction.direction === "CRDT" ? 1 : -1) * t.amountCents;
    out.push({
      accountNumber: a.number,
      accountName: a.name,
      ibanMasked: maskIban(a.iban),
      latest,
      differenceCents: latest?.differenceCents ?? 0,
      firstDeviationDate: first?.date ?? null,
      openTransactions: { count: open.length, restCents },
      openTransit: { count: mine.length, cents: transitCents },
      status: latest === null ? "NO_STATEMENT" : latest.differenceCents === 0 ? "OK" : "DEVIATION",
    });
  }

  const assigned = new Set(ibans);
  const known = new Set<string>(balancesOf.keys());
  for (const g of await dbInternal.bankTransaction.groupBy({ by: ["accountIban"], where: { orgId } })) known.add(normalizeIban(g.accountIban));
  const unassignedIbans = [...known].filter((i) => i.length > 0 && !assigned.has(i)).sort().map((i) => maskIban(i));
  return { asOf, accounts: out, unassignedIbans };
}
