/**
 * Abgleich gelesener Umsaetze mit dem Bestand (rein, ohne Datenbank): welcher Umsatz ist schon importiert, welcher neu?
 *
 * Der Fingerabdruck allein genuegt nicht: Umsaetze gleicher Merkmale (Tag, Betrag, Zweck, EndToEnd-Id) unterscheidet er
 * nur durch einen Zaehler in Dateireihenfolge. Enthaelt ein ueberlappender Auszug eine weitere gleiche Zahlung eines
 * anderen Zahlers vor der bekannten, fehlte sonst die neue und die bekannte stuende doppelt. Innerhalb gleicher
 * Merkmale entscheiden deshalb Waehrung und Gegenpartei; der Zaehler ist nur noch die naechste freie Nummer.
 */
import type { LegacyTransaction, ParsedTransaction } from "./camt-parse";
import { LEGAL_FORM_TOKENS } from "@/lib/legal-form";
import { fingerprintBase, fingerprintOf } from "./fingerprint";
import { normalizeRuleText } from "./rule-match";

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

/** Umsatz, dessen Zuordnung zum Bestand nicht sicher ist; er steht mit Tag, Betrag und beiden Namen im Ergebnis. */
export interface DoubtfulTx {
  tx: ParsedTransaction;
  counterpartyName: string | null;
  knownCounterpartyName: string | null;
  /** true: als neuer Umsatz angelegt (moegliche Dublette), false: als bereits bekannt uebersprungen. */
  imported: boolean;
}

export interface ImportSelection {
  fresh: Array<PlannedTx & { fingerprint: string }>;
  doubtful: DoubtfulTx[];
}

const nameKey = (s: string | null): string => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
/** Worte des Namens, Umlaute und Akzente gefaltet. */
const nameWords = (s: string | null): string[] => normalizeRuleText(s ?? "").split(/[^\p{L}\p{N}]+/u).filter((w) => w !== "");

/** Gleicher Name trotz Umlaut-Schreibweise, vertauschter Reihenfolge ("Mustermann, Max") oder Kuerzung; ein fehlender passt immer. */
function namesAgree(x: string | null, y: string | null): boolean {
  const [a, b] = [nameWords(x), nameWords(y)];
  const [p, q] = [a.join(""), b.join("")];
  return p.startsWith(q) || q.startsWith(p) || [...a].sort().join(" ") === [...b].sort().join(" ");
}

/** Eindeutig andere Namen: kein gemeinsames Wort ausser der Rechtsform (Kuerzungen und Abkuerzungen bleiben im Zweifel). */
function namesClearlyDiffer(x: string | null, y: string | null): boolean {
  const theirs = nameWords(y).filter((w) => !LEGAL_FORM_TOKENS.has(w));
  return !namesAgree(x, y) && !nameWords(x).some((w) => theirs.includes(w));
}

type Side = Pick<LegacyTransaction, "currency" | "counterpartyName" | "counterpartyIban">;
type Fits = (row: Side, t: Side) => boolean;

const exact: Fits = (row, t) =>
  row.currency === t.currency && row.counterpartyIban === t.counterpartyIban && row.counterpartyName === t.counterpartyName;

const bothIbans = (row: Side, t: Side): boolean => row.counterpartyIban !== null && t.counterpartyIban !== null;

/** Gleiche IBAN; bei eindeutig anderem Namen (Zahlungsdienst, Sammelkonto) ist es trotzdem ein anderer Umsatz. */
const sameIban: Fits = (row, t) =>
  row.currency === t.currency && bothIbans(row, t) && row.counterpartyIban === t.counterpartyIban && !namesClearlyDiffer(row.counterpartyName, t.counterpartyName);

/** Kein Widerspruch: fehlende oder gekuerzte Angaben (z. B. Umsatzabruf vor dem Kontoauszug) gelten als derselbe Umsatz. */
const compatible: Fits = (row, t) =>
  row.currency === t.currency && (bothIbans(row, t) ? sameIban(row, t) : namesAgree(row.counterpartyName, t.counterpartyName));

const equalName: Fits = (row, t) => nameKey(row.counterpartyName) !== "" && nameKey(row.counterpartyName) === nameKey(t.counterpartyName) && compatible(row, t);

/** Wie `compatible`, aber beide Seiten nennen einen (passenden) Namen. */
const sameName: Fits = (row, t) => nameKey(row.counterpartyName) !== "" && nameKey(t.counterpartyName) !== "" && compatible(row, t);

const named = (s: Side): boolean => nameKey(s.counterpartyName) !== "" || s.counterpartyIban !== null;

/** Sicher derselbe Umsatz: gleicher Name, gleiche IBAN ohne abweichenden Namen oder auf beiden Seiten keine Gegenpartei. */
const certain: Fits = (row, t) =>
  equalName(row, t) || (bothIbans(row, t) && namesAgree(row.counterpartyName, t.counterpartyName)) || (!named(row) && !named(t));

/**
 * Neue Umsaetze in Dateireihenfolge mit freiem Fingerabdruck; alle uebrigen sind bereits importiert. Die eigene IBAN und
 * die eigenen Namen (`ownNames`) sagen nichts ueber die Gegenpartei: fruehere Importe und manche Auszugsformate nennen sie
 * dort, sie zaehlen deshalb als fehlende Angabe. Zwei beiderseits bekannte, verschiedene Gegenparteien sind nie derselbe
 * Umsatz; was nur mangels Angaben oder bei abweichender Schreibweise passt, steht zusaetzlich in `doubtful`.
 */
export function selectNewTransactions(
  planned: readonly PlannedTx[],
  stored: StoredByBase,
  ownNames: readonly string[] = [],
): ImportSelection {
  const own = new Set(ownNames.map(nameKey));
  const free = new Map<string, Set<StoredTx>>();
  for (const [base, rows] of stored) free.set(base, new Set(rows));
  const foreign = (accountIban: string, s: Side): Side => ({
    currency: s.currency,
    counterpartyName: own.has(nameKey(s.counterpartyName)) ? null : s.counterpartyName,
    counterpartyIban: s.counterpartyIban === accountIban ? null : s.counterpartyIban,
  });
  /** Gegenpartei nach heutiger Lesart (nur bei Teilen der frueheren Lesart abweichend). */
  const actualSide = (t: LegacyTransaction): Side =>
    t.actual ? { currency: t.currency, counterpartyName: t.actual.name, counterpartyIban: t.actual.iban } : t;
  /** Passt nur die fruehere Lesart, darf der Bestand keine andere Gegenpartei nennen (ausser er nennt selbst den damaligen Namen). */
  const contradicts = (accountIban: string, row: StoredTx, t: LegacyTransaction): boolean =>
    t.actual !== undefined &&
    (nameKey(row.counterpartyName) === "" || nameKey(row.counterpartyName) !== nameKey(t.counterpartyName)) &&
    !compatible(foreign(accountIban, row), foreign(accountIban, actualSide(t)));
  const take = (accountIban: string, base: string, t: LegacyTransaction, fits: Fits): StoredTx | null => {
    const rows = free.get(base);
    for (const row of rows ?? []) {
      if (!(fits === exact ? exact(row, t) : fits(foreign(accountIban, row), foreign(accountIban, t)) && !contradicts(accountIban, row, t))) continue;
      rows?.delete(row);
      return row;
    }
    return null;
  };
  const doubts = new Map<ParsedTransaction, DoubtfulTx>();
  const note = (p: PlannedTx, t: LegacyTransaction, row: StoredTx, imported: boolean): void => {
    const now = actualSide(t);
    if (doubts.has(p.tx) || (!imported && (exact(row, now) || certain(foreign(p.accountIban, row), foreign(p.accountIban, now))))) return;
    doubts.set(p.tx, { tx: p.tx, counterpartyName: p.tx.counterpartyName ?? now.counterpartyName, knownCounterpartyName: row.counterpartyName, imported });
  };

  let open = planned.map((p) => ({ ...p, base: fingerprintBase(p.accountIban, p.tx) }));
  type Open = (typeof open)[number];
  const pass = (known: (p: Open) => boolean): void => {
    open = open.filter((p) => !known(p));
  };
  const current = (fits: Fits) => (p: Open): boolean => {
    const row = take(p.accountIban, p.base, p.tx, fits);
    if (row) note(p, p.tx, row, false);
    return row !== null;
  };
  /** Bestand aus der frueheren Lesart: bekannt nur, wenn jeder damalige Teil vorhanden ist. */
  const earlier = (...levels: Fits[]) => (p: Open): boolean => {
    const taken: Array<[string, StoredTx, LegacyTransaction]> = [];
    for (const t of p.tx.legacy ?? []) {
      const base = fingerprintBase(p.accountIban, t);
      let row: StoredTx | null = null;
      for (const fits of levels) row ??= take(p.accountIban, base, t, fits);
      if (row) taken.push([base, row, t]);
      else {
        for (const [b, r] of taken) free.get(b)?.add(r);
        return false;
      }
    }
    for (const [, row, t] of taken) note(p, t, row, false);
    return taken.length > 0;
  };
  // Von der sichersten zur schwaechsten Uebereinstimmung, jeweils ueber alle Umsaetze: wer nur mangels Angaben passt,
  // nimmt keinem den Platz weg, dessen Gegenpartei im Bestand steht.
  pass(current(exact));
  pass(current(sameIban));
  pass(current(equalName));
  pass(current(sameName));
  pass(earlier(exact));
  pass(earlier(exact, sameIban, sameName));
  pass((p) => named(foreign(p.accountIban, p.tx)) && current((row, t) => !named(row) && compatible(row, t))(p));
  pass(current(compatible));
  pass(earlier(exact, sameIban, sameName, compatible));

  // Uebrig ist nur Neues. Bleibt daneben ein aehnlicher Bestandsumsatz ohne Gegenstueck, kann es trotzdem derselbe sein.
  const similar: Fits = (row, t) =>
    row.currency === t.currency &&
    (bothIbans(row, t) ? row.counterpartyIban === t.counterpartyIban : !namesClearlyDiffer(row.counterpartyName, t.counterpartyName));
  for (const p of open) {
    const row = take(p.accountIban, p.base, p.tx, similar);
    if (row) note(p, p.tx, row, true);
  }

  const next = new Map<string, number>();
  const fresh = open.map(({ base, accountIban, tx }) => {
    const k = (next.get(base) ?? stored.get(base)?.length ?? 0) + 1;
    next.set(base, k);
    return { accountIban, tx, fingerprint: fingerprintOf(base, k) };
  });
  return { fresh, doubtful: planned.flatMap((p) => doubts.get(p.tx) ?? []) };
}
