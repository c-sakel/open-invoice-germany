/**
 * Lader der EÜR (nur lesen, innerhalb einer Lese-Transaktion): Buchungen aus dem Journal für den Rechenkern.
 *
 * Grundmenge: alle Buchungen der Firma mit Buchungstag im Lesefenster (Berichtsjahr samt 10-Tage-Fenstern davor und
 * danach: 22.12. des Vorjahres bis einschließlich 10.01. des Folgejahres) bzw. ausdrücklich genannte Buchungen.
 * Hülle (jahresübergreifend, ohne Datumsgrenze), bis nichts Neues mehr hinzukommt:
 * - jede Buchung, auf die eine geladene Zeile verweist (`settlesEntryId`; auch nach dem Berichtsjahr, Vorkasse, Ruling P5),
 *   samt deren eigenen Ausgleichszielen (Erstattung auf eine Gutschrift → Rechnung der Gutschrift);
 * - die Gruppe jeder solchen Buchung: gleiche Herkunft + Herkunfts-Id (Original, Storno, Ersatzbuchung) bzw. ohne
 *   Herkunfts-Id das Original und sein Storno;
 * - alle Buchungen mit einer Zeile, die eine Buchung dieser Gruppe ausgleicht (frühere Zahlungen für den kumulierten
 *   Stand, Gutschriften, Umbuchungen, Stornos von Zahlungen).
 * Die Ausgleichsbuchungen werden selbst wieder Knoten der Hülle (transitiv bis zur geschlossenen Hülle); Rundengrenze
 * `EUER_LOAD_MAX_ROUNDS`, bei Überschreitung `closureComplete = false` (Bericht: Klärhinweis, nicht vollständig).
 * Buchungen außerhalb des Fensters wirken nur in anderen Jahren oder über den Stand ihrer Gruppe; spätere geldlose
 * Buchungen ändern das Berichtsjahr nicht (Ruling P3), daher genügt die Hülle.
 *
 * Kontoart und Systemschlüssel kommen aus dem Kontenstamm, alle übrigen Merkmale aus den Snapshots der Journalzeile.
 * Gelesen wird in Id-Blöcken (`ID_CHUNK_SIZE`), ohne Obergrenze der Anzahl, Org-Filter in jeder Abfrage.
 * Aktive Entscheidungen der 10-Tage-Regel: CONFIRMED ohne Widerruf.
 */
import type { Prisma } from "@/generated/prisma/client";
import { chunkIds } from "@/lib/id-filter";
import { berlinMidnight } from "@/lib/berlin-time";
import { LEDGER_KINDS, type JournalSide, type LedgerKind } from "@/schemas/accounting";
import type { EuerJournalEntry, EuerJournalLine } from "./compute";

type Tx = Prisma.TransactionClient;

/** Lesefenster eines Berichtsjahres: 22.12. des Vorjahres (einschließlich) bis 11.01. des Folgejahres (ausschließlich). */
export function euerReadWindow(year: number): { from: Date; to: Date } {
  return { from: berlinMidnight(year - 1, 12, 22), to: berlinMidnight(year + 1, 1, 11) };
}

export interface EuerActiveDecision {
  id: string;
  journalEntryId: string;
  targetYear: number;
  dueDate: Date;
  categoryKey: string;
  createdAt: Date;
  createdBy: string;
}

/** Höchstzahl der Runden der Hülle (Schutz gegen unbegrenzte Ketten von Sammelzahlungen). */
export const EUER_LOAD_MAX_ROUNDS = 200;

export interface EuerLoadOptions {
  /** Nur für Tests: abweichende Rundengrenze. */
  maxRounds?: number;
}

export interface EuerLoadResult {
  /** false: Rundengrenze der Hülle erreicht, die Werte können unvollständig sein (Klärhinweis im Bericht). */
  closureComplete: boolean;
  entries: EuerJournalEntry[];
  byId: Map<string, EuerJournalEntry>;
  /** Aktive (bestätigte, nicht widerrufene) Entscheidungen je Buchung. */
  decisions: Map<string, EuerActiveDecision>;
}

export type EuerLoadSeed = { from: Date; to: Date } | { ids: readonly string[] };

const ENTRY_SELECT = {
  id: true,
  origin: true,
  originId: true,
  bookingDate: true,
  documentDate: true,
  fiscalYear: true,
  seq: true,
  reversesEntryId: true,
  reversedBy: { select: { id: true } },
  lines: {
    orderBy: { lineNo: "asc" },
    select: {
      id: true,
      side: true,
      amountCents: true,
      ledgerAccountId: true,
      euerKey: true,
      taxCode: true,
      categoryKey: true,
      deductibleBasisPoints: true,
      settlesEntryId: true,
    },
  },
} as const satisfies Prisma.JournalEntrySelect;

type EntryRow = Prisma.JournalEntryGetPayload<{ select: typeof ENTRY_SELECT }>;

interface AccountRef {
  kind: LedgerKind;
  systemKey: string | null;
}

function narrowKind(kind: string): LedgerKind {
  const k = LEDGER_KINDS.find((x) => x === kind);
  // Programmierfehler bzw. Datenfehler des Kontenstamms, nie Eingabe.
  if (k === undefined) throw new Error("EÜR: unbekannte Kontoart im Kontenstamm");
  return k;
}

function narrowSide(side: string): JournalSide {
  if (side === "D" || side === "C") return side;
  throw new Error("EÜR: unbekannte Buchungsseite im Journal");
}

function toEntry(row: EntryRow, accounts: ReadonlyMap<string, AccountRef>): EuerJournalEntry {
  const lines: EuerJournalLine[] = row.lines.map((l) => {
    const acc = accounts.get(l.ledgerAccountId);
    if (acc === undefined) throw new Error("EÜR: Konto der Journalzeile fehlt im Kontenstamm");
    return {
      id: l.id,
      side: narrowSide(l.side),
      amountCents: l.amountCents,
      accountKind: acc.kind,
      systemKey: acc.systemKey,
      euerKey: l.euerKey,
      taxCode: l.taxCode,
      categoryKey: l.categoryKey,
      deductibleBasisPoints: l.deductibleBasisPoints,
      settlesEntryId: l.settlesEntryId,
    };
  });
  return {
    id: row.id,
    origin: row.origin,
    originId: row.originId,
    bookingDate: row.bookingDate,
    documentDate: row.documentDate,
    fiscalYear: row.fiscalYear,
    seq: row.seq,
    reversesEntryId: row.reversesEntryId,
    reversedById: row.reversedBy?.id ?? null,
    lines,
  };
}

/** Lädt die Buchungen für die EÜR (Grundmenge + Hülle) und die aktiven Entscheidungen der 10-Tage-Regel. */
export async function loadEuerData(tx: Tx, orgId: string, seed: EuerLoadSeed, options: EuerLoadOptions = {}): Promise<EuerLoadResult> {
  const maxRounds = options.maxRounds ?? EUER_LOAD_MAX_ROUNDS;
  const accountRows = await tx.ledgerAccount.findMany({ where: { orgId }, select: { id: true, kind: true, systemKey: true } });
  const accounts = new Map<string, AccountRef>(accountRows.map((a) => [a.id, { kind: narrowKind(a.kind), systemKey: a.systemKey }]));
  const byId = new Map<string, EuerJournalEntry>();

  const fetchByIds = async (ids: readonly string[]): Promise<EuerJournalEntry[]> => {
    const missing = [...new Set(ids)].filter((id) => !byId.has(id));
    const out: EuerJournalEntry[] = [];
    for (const block of chunkIds(missing)) {
      const rows = await tx.journalEntry.findMany({ where: { orgId, id: { in: block } }, select: ENTRY_SELECT });
      for (const row of rows) {
        const e = toEntry(row, accounts);
        byId.set(e.id, e);
        out.push(e);
      }
    }
    return out;
  };

  // Grundmenge: zuerst nur die Ids (ohne Obergrenze), dann die Buchungen in Blöcken.
  let base: string[];
  if ("ids" in seed) base = [...seed.ids];
  else {
    const rows = await tx.journalEntry.findMany({ where: { orgId, bookingDate: { gte: seed.from, lt: seed.to } }, select: { id: true }, orderBy: { id: "asc" } });
    base = rows.map((r) => r.id);
  }
  const baseEntries = await fetchByIds(base);

  // Hülle über Ausgleichsziele, Gruppen und Ausgleichsbuchungen.
  const grouped = new Set<string>();
  const targets = new Set<string>();
  const collectTargets = (entries: readonly EuerJournalEntry[]): void => {
    for (const e of entries) for (const l of e.lines) if (l.settlesEntryId !== null && !grouped.has(l.settlesEntryId)) targets.add(l.settlesEntryId);
  };
  const present = (ids: Iterable<string>): EuerJournalEntry[] => {
    const out: EuerJournalEntry[] = [];
    for (const id of ids) {
      const e = byId.get(id);
      if (e !== undefined) out.push(e);
    }
    return out;
  };
  collectTargets(baseEntries);

  let rounds = 0;
  let closureComplete = true;
  for (;;) {
    const round = [...targets].filter((id) => !grouped.has(id));
    targets.clear();
    if (round.length === 0) break;
    if (rounds >= maxRounds) {
      closureComplete = false;
      break;
    }
    rounds += 1;
    for (const id of round) grouped.add(id);
    await fetchByIds(round);
    const roundEntries = present(round);
    // Ausgleichsziele der Ziele (Erstattung auf eine Gutschrift → Rechnung der Gutschrift).
    collectTargets(roundEntries);

    // Gruppe: gleiche Herkunft + Herkunfts-Id bzw. Original und Storno ohne Herkunfts-Id.
    const members = new Set<string>(round);
    const pairs = new Set(roundEntries.filter((e) => e.originId !== null).map((e) => `${e.origin}\u0000${e.originId}`));
    const originIds = [...new Set(roundEntries.flatMap((e) => (e.originId === null ? [] : [e.originId])))];
    for (const block of chunkIds(originIds)) {
      const rows = await tx.journalEntry.findMany({ where: { orgId, originId: { in: block } }, select: { id: true, origin: true, originId: true } });
      for (const r of rows) if (pairs.has(`${r.origin}\u0000${r.originId}`)) members.add(r.id);
    }
    const noOrigin = roundEntries.filter((e) => e.originId === null);
    for (const e of noOrigin) if (e.reversesEntryId !== null) members.add(e.reversesEntryId);
    for (const block of chunkIds(noOrigin.map((e) => e.id))) {
      const rows = await tx.journalEntry.findMany({ where: { orgId, reversesEntryId: { in: block } }, select: { id: true } });
      for (const r of rows) members.add(r.id);
    }
    await fetchByIds([...members]);
    for (const id of members) grouped.add(id);
    collectTargets(present(members));

    // Alle Buchungen, die eine Buchung der Gruppe ausgleichen (jahresübergreifend).
    const settlerIds = new Set<string>();
    for (const block of chunkIds([...members])) {
      const rows = await tx.journalLine.findMany({ where: { orgId, settlesEntryId: { in: block } }, select: { entryId: true } });
      for (const r of rows) settlerIds.add(r.entryId);
    }
    await fetchByIds([...settlerIds]);
    // Transitiv: Ausgleichsbuchungen sind selbst Knoten der Hülle (ihre weiteren Ziele, ihre Gruppe und die Buchungen,
    // die sie ausgleichen, z. B. Erstattung auf eine Gutschrift, Sammelzahlung über mehrere Rechnungen).
    for (const id of settlerIds) if (!grouped.has(id)) targets.add(id);
  }

  // Aktive Entscheidungen der 10-Tage-Regel.
  const decisions = new Map<string, EuerActiveDecision>();
  for (const block of chunkIds([...byId.keys()])) {
    const rows = await tx.euerYearDecision.findMany({
      where: { orgId, journalEntryId: { in: block }, decision: "CONFIRMED", revokedBy: { is: null } },
      select: { id: true, journalEntryId: true, targetYear: true, dueDate: true, categoryKey: true, createdAt: true, createdBy: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    // Höchstens eine aktive je Buchung (Dienst); sonst gilt die letzte.
    for (const r of rows) decisions.set(r.journalEntryId, r);
  }

  return { closureComplete, entries: [...byId.values()], byId, decisions };
}
