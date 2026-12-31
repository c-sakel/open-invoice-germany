/**
 * Abgleich gelesener Umsaetze mit dem Bestand (rein, ohne Datenbank): welcher Umsatz ist schon importiert, welcher neu?
 *
 * Der Fingerabdruck allein genuegt nicht: Umsaetze gleicher Merkmale (Tag, Betrag, Zweck, EndToEnd-Id) unterscheidet er
 * nur durch einen Zaehler in Dateireihenfolge. Enthaelt ein ueberlappender Auszug eine weitere gleiche Zahlung eines
 * anderen Zahlers vor der bekannten, fehlte sonst die neue und die bekannte stuende doppelt. Innerhalb gleicher
 * Merkmale entscheiden deshalb Waehrung und Gegenpartei; der Zaehler ist nur noch die naechste freie Nummer.
 */
import type { LegacyTransaction, ParsedTransaction } from "./camt-parse";
import { fingerprintBase, fingerprintOf } from "./fingerprint";

export interface PlannedTx {
  accountIban: string;
  tx: ParsedTransaction;
}

export interface StoredTx {
  fingerprint: string;
  currency: string;
  counterpartyName: string | null;
  counterpartyIban: string | null;
}

/** Bestand je Merkmalsfolge in Reihenfolge des Zaehlers (Index 0 = Zaehler 1), lueckenlos. */
export type StoredByBase = ReadonlyMap<string, readonly StoredTx[]>;

/** Merkmalsfolgen samt Bestandslesart mit der Anzahl ihrer Umsaetze (Grundlage der Abfrage). */
export function baseCounts(planned: readonly PlannedTx[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { accountIban, tx } of planned) {
    for (const t of [tx, ...(tx.legacy ?? [])]) {
      const base = fingerprintBase(accountIban, t);
      counts.set(base, (counts.get(base) ?? 0) + 1);
    }
  }
  return counts;
}

const nameKey = (s: string | null): string => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

type Side = Pick<LegacyTransaction, "currency" | "counterpartyName" | "counterpartyIban">;
type Fits = (row: Side, t: Side) => boolean;

const exact: Fits = (row, t) =>
  row.currency === t.currency && row.counterpartyIban === t.counterpartyIban && row.counterpartyName === t.counterpartyName;

const sameIban: Fits = (row, t) =>
  row.currency === t.currency && row.counterpartyIban !== null && row.counterpartyIban === t.counterpartyIban;

/** Kein Widerspruch: fehlende oder gekuerzte Angaben (z. B. Umsatzabruf vor dem Kontoauszug) gelten als derselbe Umsatz. */
const compatible: Fits = (row, t) => {
  if (row.currency !== t.currency) return false;
  if (row.counterpartyIban !== null && t.counterpartyIban !== null) return row.counterpartyIban === t.counterpartyIban;
  const a = nameKey(row.counterpartyName);
  const b = nameKey(t.counterpartyName);
  return a === "" || b === "" || a.startsWith(b) || b.startsWith(a);
};

/** Wie `compatible`, aber beide Seiten nennen einen (passenden) Namen. */
const sameName: Fits = (row, t) => nameKey(row.counterpartyName) !== "" && nameKey(t.counterpartyName) !== "" && compatible(row, t);

const named = (s: Side): boolean => nameKey(s.counterpartyName) !== "" || s.counterpartyIban !== null;

/**
 * Neue Umsaetze in Dateireihenfolge mit freiem Fingerabdruck; alle uebrigen sind bereits importiert. Die eigene IBAN und
 * die eigenen Namen (`ownNames`) sagen nichts ueber die Gegenpartei: fruehere Importe und manche Auszugsformate nennen sie
 * dort, sie zaehlen deshalb als fehlende Angabe.
 */
export function selectNewTransactions(
  planned: readonly PlannedTx[],
  stored: StoredByBase,
  ownNames: readonly string[] = [],
): Array<PlannedTx & { fingerprint: string }> {
  const own = new Set(ownNames.map(nameKey));
  const free = new Map<string, Set<StoredTx>>();
  for (const [base, rows] of stored) free.set(base, new Set(rows));
  const foreign = (accountIban: string, s: Side): Side => ({
    currency: s.currency,
    counterpartyName: own.has(nameKey(s.counterpartyName)) ? null : s.counterpartyName,
    counterpartyIban: s.counterpartyIban === accountIban ? null : s.counterpartyIban,
  });
  const take = (accountIban: string, base: string, t: LegacyTransaction, fits: Fits): StoredTx | null => {
    const rows = free.get(base);
    for (const row of rows ?? []) {
      if (!(fits === exact ? exact(row, t) : fits(foreign(accountIban, row), foreign(accountIban, t)))) continue;
      rows?.delete(row);
      return row;
    }
    return null;
  };

  let open = planned.map((p) => ({ ...p, base: fingerprintBase(p.accountIban, p.tx) }));
  type Open = (typeof open)[number];
  const pass = (known: (p: Open) => boolean): void => {
    open = open.filter((p) => !known(p));
  };
  const current = (fits: Fits) => (p: Open): boolean => take(p.accountIban, p.base, p.tx, fits) !== null;
  /** Bestand aus der frueheren Lesart: bekannt nur, wenn jeder damalige Teil vorhanden ist. */
  const earlier = (...levels: Fits[]) => (p: Open): boolean => {
    const taken: Array<[string, StoredTx]> = [];
    for (const t of p.tx.legacy ?? []) {
      const base = fingerprintBase(p.accountIban, t);
      let row: StoredTx | null = null;
      for (const fits of levels) row ??= take(p.accountIban, base, t, fits);
      if (row) taken.push([base, row]);
      else {
        for (const [b, r] of taken) free.get(b)?.add(r);
        return false;
      }
    }
    return taken.length > 0;
  };
  // Von der sichersten zur schwaechsten Uebereinstimmung, jeweils ueber alle Umsaetze: wer nur mangels Angaben passt,
  // nimmt keinem den Platz weg, dessen Gegenpartei im Bestand steht.
  pass(current(exact));
  pass(current(sameIban));
  pass(current(sameName));
  pass(earlier(exact));
  pass(earlier(exact, sameIban, sameName));
  pass((p) => named(foreign(p.accountIban, p.tx)) && current((row, t) => !named(row) && compatible(row, t))(p));
  pass(current(compatible));
  pass(earlier(exact, sameIban, sameName, compatible));

  const next = new Map<string, number>();
  return open.map(({ base, accountIban, tx }) => {
    const k = (next.get(base) ?? stored.get(base)?.length ?? 0) + 1;
    next.set(base, k);
    return { accountIban, tx, fingerprint: fingerprintOf(base, k) };
  });
}
