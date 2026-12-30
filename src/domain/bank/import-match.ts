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

const exact = (row: StoredTx, t: LegacyTransaction): boolean =>
  row.currency === t.currency && row.counterpartyIban === t.counterpartyIban && row.counterpartyName === t.counterpartyName;

const sameIban = (row: StoredTx, t: LegacyTransaction): boolean =>
  row.currency === t.currency && row.counterpartyIban !== null && row.counterpartyIban === t.counterpartyIban;

/** Kein Widerspruch: fehlende oder gekuerzte Angaben (z. B. Umsatzabruf vor dem Kontoauszug) gelten als derselbe Umsatz. */
function compatible(row: StoredTx, t: LegacyTransaction): boolean {
  if (row.currency !== t.currency) return false;
  if (row.counterpartyIban !== null && t.counterpartyIban !== null) return row.counterpartyIban === t.counterpartyIban;
  const a = nameKey(row.counterpartyName);
  const b = nameKey(t.counterpartyName);
  return a === "" || b === "" || a.startsWith(b) || b.startsWith(a);
}

/** Neue Umsaetze in Dateireihenfolge mit freiem Fingerabdruck; alle uebrigen sind bereits importiert. */
export function selectNewTransactions(planned: readonly PlannedTx[], stored: StoredByBase): Array<PlannedTx & { fingerprint: string }> {
  const free = new Map<string, Set<StoredTx>>();
  for (const [base, rows] of stored) free.set(base, new Set(rows));
  const take = (base: string, t: LegacyTransaction, fits: (row: StoredTx, t: LegacyTransaction) => boolean): StoredTx | null => {
    const rows = free.get(base);
    for (const row of rows ?? []) {
      if (!fits(row, t)) continue;
      rows?.delete(row);
      return row;
    }
    return null;
  };

  let open = planned.map((p) => ({ ...p, base: fingerprintBase(p.accountIban, p.tx) }));
  const pass = (known: (p: (typeof open)[number]) => boolean): void => {
    open = open.filter((p) => !known(p));
  };
  // Von der sichersten zur schwaechsten Uebereinstimmung, jeweils ueber alle Umsaetze.
  pass((p) => take(p.base, p.tx, exact) !== null);
  pass((p) => {
    // Bestand aus der frueheren Lesart: bekannt nur, wenn jeder damalige Teil vorhanden ist.
    const taken: Array<[string, StoredTx]> = [];
    for (const t of p.tx.legacy ?? []) {
      const base = fingerprintBase(p.accountIban, t);
      const row = take(base, t, exact);
      if (row) taken.push([base, row]);
      else {
        for (const [b, r] of taken) free.get(b)?.add(r);
        return false;
      }
    }
    return taken.length > 0;
  });
  pass((p) => take(p.base, p.tx, sameIban) !== null);
  pass((p) => take(p.base, p.tx, compatible) !== null);

  const next = new Map<string, number>();
  return open.map(({ base, accountIban, tx }) => {
    const k = (next.get(base) ?? stored.get(base)?.length ?? 0) + 1;
    next.set(base, k);
    return { accountIban, tx, fingerprint: fingerprintOf(base, k) };
  });
}
