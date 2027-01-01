import { dbInternal } from "@/lib/db";
import { maskIban } from "@/lib/iban";
import { germanDay, plural } from "../dates";
import { DETAIL_MAX, type ControlDef, type ControlResult } from "../types";

export interface BalanceRow {
  importId: string;
  statementRef: string | null;
  accountIban: string;
  code: string;
  balanceDate: Date;
  amountCents: number;
}

export interface StatementGap {
  accountIban: string;
  /** Endsaldo des frueheren Auszugs und Tag dazu. */
  after: Date;
  before: Date;
}

interface Statement {
  open: { at: number; cents: number } | null;
  close: { at: number; cents: number } | null;
}

/**
 * Luecken zwischen Kontoauszuegen (rein): Der Anfangssaldo eines Auszugs muss dem juengsten Endsaldo davor entsprechen.
 * Ueberlappende Auszuege sind in Ordnung, solange ein frueherer Endsaldo desselben Tages passt. Auszuege ohne Anfangssaldo
 * (manche Banken, Kontoabruf) sagen nichts aus.
 */
export function statementGaps(rows: readonly BalanceRow[]): { gaps: StatementGap[]; compared: number } {
  const byIban = new Map<string, Map<string, Statement>>();
  for (const r of rows) {
    const statements = byIban.get(r.accountIban) ?? new Map<string, Statement>();
    const key = `${r.importId}|${r.statementRef ?? ""}`;
    const s = statements.get(key) ?? { open: null, close: null };
    const at = r.balanceDate.getTime();
    if ((r.code === "OPBD" || r.code === "PRCD") && (s.open === null || at < s.open.at)) s.open = { at, cents: r.amountCents };
    if (r.code === "CLBD" && (s.close === null || at >= s.close.at)) s.close = { at, cents: r.amountCents };
    statements.set(key, s);
    byIban.set(r.accountIban, statements);
  }
  const gaps: StatementGap[] = [];
  let compared = 0;
  for (const [accountIban, map] of byIban) {
    const statements = [...map.values()];
    const closes = statements.flatMap((s) => (s.close ? [s.close] : []));
    const seen = new Set<string>();
    for (const s of statements.filter((x) => x.open !== null).sort((a, b) => (a.open?.at ?? 0) - (b.open?.at ?? 0))) {
      const open = s.open;
      if (open === null) continue;
      // Der eigene Endsaldo zaehlt nicht, auch nicht bei einem Auszug ueber einen einzigen Tag.
      const earlier = closes.filter((c) => c !== s.close && c.at <= open.at);
      const last = earlier.reduce((m, c) => Math.max(m, c.at), Number.NEGATIVE_INFINITY);
      if (!Number.isFinite(last)) continue;
      compared++;
      if (earlier.some((c) => c.at === last && c.cents === open.cents)) continue;
      // Ein Tagesauszug mit demselben Datum: der Anfangssaldo gehoert zum Endsaldo des Tages davor.
      const dayBefore = earlier.filter((c) => c.at < open.at).reduce((m, c) => Math.max(m, c.at), Number.NEGATIVE_INFINITY);
      if (last === open.at && earlier.some((c) => c.at === dayBefore && c.cents === open.cents)) continue;
      const key = `${last}|${open.at}`;
      if (seen.has(key)) continue;
      seen.add(key);
      gaps.push({ accountIban, after: new Date(last), before: new Date(open.at) });
    }
  }
  return { gaps, compared };
}

export function statementResult(rows: readonly BalanceRow[]): ControlResult | null {
  const { gaps, compared } = statementGaps(rows);
  if (compared === 0) return null;
  if (gaps.length === 0) return { state: "OK", count: 0, text: `${plural(compared, "Übergang", "Übergänge")} zwischen Kontoauszügen geprüft, keiner fehlt.` };
  return {
    state: "HINT",
    count: gaps.length,
    text: `An ${plural(gaps.length, "Stelle", "Stellen")} passt der Anfangsstand nicht zum Ende des Auszugs davor.`,
    details: gaps.slice(0, DETAIL_MAX).map((g) => ({ text: `${maskIban(g.accountIban)}: zwischen ${germanDay(g.after)} und ${germanDay(g.before)}` })),
  };
}

export const bankStatements: ControlDef = {
  key: "BANK_STATEMENTS",
  group: "GELD",
  title: "Zwischen den Kontoauszügen fehlt nichts",
  why: "Jeder Auszug beginnt mit dem Betrag, mit dem der vorige endet. Passt das nicht, fehlt ein Auszug. Lade ihn nach, Doppeltes erkennt das Programm.",
  rz: "GoBD Rz. 36 bis 44",
  href: "/bankabgleich",
  action: "Auszug nachladen",
  run: async ({ orgId, accounting }) =>
    statementResult(
      await dbInternal.bankStatementBalance.findMany({
        where: { orgId, code: { in: ["OPBD", "PRCD", "CLBD"] }, ...(accounting.start ? { balanceDate: { gte: accounting.start } } : {}) },
        select: { importId: true, statementRef: true, accountIban: true, code: true, balanceDate: true, amountCents: true },
      }),
    ),
};
