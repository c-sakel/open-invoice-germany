/**
 * Journal-Dienst: einziger Schreibpfad ins Journal (GoBD, append-only).
 *
 * - Schreiben nur ueber den Transaktions-Client von `dbInternal`; der geschuetzte Client sperrt jedes Journal-Schreiben.
 * - Unter Org-Sperre: Pruefung des Entwurfs, Buchbarkeit, Kontenaufloesung, Herkunftsschluessel, laufende Nummer
 *   je Firma und Geschaeftsjahr lueckenlos (max + 1 in derselben Transaktion; ein Rollback verbraucht keine Nummer).
 * - Jede Buchung schreibt einen ChangeLog-Eintrag `JOURNAL_ENTRY` (`POST` bzw. `REVERSE`) mit dem SHA-256 des
 *   kanonischen Inhalts; die bestehende Hash-Kette sichert damit auch das Journal.
 * - Korrektur nur als Generalumkehr (`reverseJournalEntryWithinTx`), nie Aendern oder Loeschen.
 *
 * Aufrufer kapseln die Transaktion in `withChangeLogRetry` (Ketten-Retry 8).
 *
 * Sperrreihenfolge (verbindlich, sonst Deadlock-Gefahr unter Postgres): immer ZUERST die Org-Sperre
 * (`lockOrganization`), DANACH Zeilensperren der Quelle (`lockRow`/`lockRows` auf Rechnung, Bankumsatz, ...).
 * Wer synchron in der Quell-Transaktion bucht, ruft `lockOrganization` selbst als erste Anweisung auf; der
 * erneute Aufruf hier ist dann ohne Wirkung (dieselbe Transaktion haelt die Sperre bereits).
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { lockOrganization } from "@/lib/db-lock";
import { appendChangeLog } from "@/domain/audit";
import { AccountingError } from "@/domain/accounting/errors";
import { cleanJournalText, JOURNAL_REASON_MAX, JOURNAL_TEXT_MAX, truncateJournalText, validateEntryDraft, type JournalEntryDraft } from "./draft";
import { assertBookableWithinTx } from "./bookable";
import { JOURNAL_CONTENT_HEAD_SELECT, JOURNAL_CONTENT_LINE_SELECT, journalContentSha256, type JournalContentHead, type JournalContentLine } from "./content";

export const JOURNAL_CHANGELOG_ENTITY = "JOURNAL_ENTRY";

export interface JournalWriteOptions {
  actor: string;
  now: Date;
}

export interface JournalReverseOptions extends JournalWriteOptions {
  reason: string;
  /** Nur der Anlagen-Dienst (Storno des Anlageguts): Eröffnungsbuchung eines Altbestands stornieren. */
  allowAssetOpening?: boolean;
}

export interface JournalWriteResult {
  id: string;
  fiscalYear: number;
  seq: number;
  originKey: string;
  contentSha256: string;
  totalCents: number;
  /** Effektives Buchungsdatum (bei Storno aus geschlossener Periode ggf. verschoben). */
  bookingDate: Date;
  /** true, wenn das Datum wegen einer geschlossenen Periode verschoben wurde (Hinweis fuer Aufrufer/UI). */
  shifted: boolean;
}

interface LineRow extends JournalContentLine {
  taxCode: string | null;
  vatKz: string | null;
  vatBaseCents: number | null;
  categoryKey: string | null;
  euerKey: string | null;
  settlesEntryId: string | null;
  customerId: string | null;
  text: string | null;
}

function cleanActor(actor: string): string {
  const a = typeof actor === "string" ? actor.trim() : "";
  if (a.length === 0 || a.length > 200) throw new AccountingError("VALIDATION");
  return a;
}

function assertNow(now: Date): void {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new AccountingError("VALIDATION");
}

/** Naechste laufende Nummer je Firma und Geschaeftsjahr (nur unter Org-Sperre aufrufen). */
async function nextSeq(tx: Prisma.TransactionClient, orgId: string, fiscalYear: number): Promise<number> {
  const agg = await tx.journalEntry.aggregate({ where: { orgId, fiscalYear }, _max: { seq: true } });
  return (agg._max.seq ?? 0) + 1;
}

/**
 * Herkunftsschluessel: `<origin>:<originId>#<n>` (n = Zahl stornierter Buchungen derselben Herkunft) bzw.
 * `<origin>:<idempotencyKey>` bei MANUAL/IMPORT ohne Id (ohne Idempotenz-Id eine neu erzeugte UUID; gleiche
 * Begruendungen kollidieren nie). Eine aktive (nicht stornierte) Buchung derselben Herkunft oder ein bereits
 * vergebener Schluessel -> DUPLICATE_ORIGIN. Idempotenz-Ids enthalten kein `#`, Schluessel beider Formen
 * koennen sich daher nicht ueberschneiden.
 */
async function originKeyFor(
  tx: Prisma.TransactionClient,
  orgId: string,
  origin: string,
  originId: string | null,
  idempotencyKey: string | null,
): Promise<string> {
  let key: string;
  if (originId !== null) {
    const active = await tx.journalEntry.findFirst({
      where: { orgId, origin, originId, reversesEntryId: null, reversedBy: { is: null } },
      select: { id: true },
    });
    if (active) throw new AccountingError("DUPLICATE_ORIGIN");
    const reversed = await tx.journalEntry.count({
      where: { orgId, origin, originId, reversesEntryId: null, reversedBy: { isNot: null } },
    });
    key = `${origin}:${originId}#${reversed}`;
  } else {
    key = `${origin}:${idempotencyKey ?? randomUUID()}`;
  }
  const taken = await tx.journalEntry.findUnique({ where: { orgId_originKey: { orgId, originKey: key } }, select: { id: true } });
  if (taken) throw new AccountingError("DUPLICATE_ORIGIN");
  return key;
}

async function createEntry(
  tx: Prisma.TransactionClient,
  head: JournalContentHead,
  lines: LineRow[],
  action: "POST" | "REVERSE",
  opts: JournalWriteOptions,
  shifted: boolean,
): Promise<JournalWriteResult> {
  const contentSha256 = journalContentSha256(head, lines);
  const totalCents = lines.filter((l) => l.side === "D").reduce((sum, l) => sum + l.amountCents, 0);
  const created = await tx.journalEntry.create({
    // Erfassungszeitpunkt = echte Systemzeit (im Kopf gesetzt, Teil des Inhalts-Hashes); `opts.now` steuert nur die
    // Datumslogik und das Protokoll.
    data: { ...head, contentSha256 },
    select: { id: true },
  });
  await tx.journalLine.createMany({
    data: lines.map((l) => ({ ...l, orgId: head.orgId, entryId: created.id })),
  });
  await appendChangeLog(tx, {
    orgId: head.orgId,
    entity: JOURNAL_CHANGELOG_ENTITY,
    entityId: created.id,
    action,
    actor: head.actor,
    at: opts.now,
    diff: {
      seq: head.seq,
      fiscalYear: head.fiscalYear,
      origin: head.origin,
      originId: head.originId,
      contentSha256,
      totalCents,
      ...(head.reversesEntryId !== null ? { reversesEntryId: head.reversesEntryId } : {}),
    },
  });
  return { id: created.id, fiscalYear: head.fiscalYear, seq: head.seq, originKey: head.originKey, contentSha256, totalCents, bookingDate: head.bookingDate, shifted };
}

/** Schreibt eine Buchung (nur innerhalb einer `dbInternal`-Transaktion). */
export async function writeJournalEntryWithinTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  draft: JournalEntryDraft,
  opts: JournalWriteOptions,
): Promise<JournalWriteResult> {
  await lockOrganization(tx, orgId);
  const actor = cleanActor(opts.actor);
  assertNow(opts.now);
  const v = validateEntryDraft(draft);
  const { fiscalYear, bookingDate } = await assertBookableWithinTx(tx, orgId, v.bookingDate, "POST", { now: opts.now });

  const numbers = [...new Set(v.lines.map((l) => l.accountNumber))];
  const accounts = await tx.ledgerAccount.findMany({
    where: { orgId, number: { in: numbers } },
    select: { id: true, number: true, euerKey: true, archived: true },
  });
  const byNumber = new Map(accounts.map((a) => [a.number, a]));
  for (const nr of numbers) {
    const acc = byNumber.get(nr);
    if (!acc) throw new AccountingError("ACCOUNT_UNKNOWN");
    if (acc.archived) throw new AccountingError("ACCOUNT_ARCHIVED");
  }

  const settleIds = [...new Set(v.lines.map((l) => l.settlesEntryId).filter((id): id is string => id !== null))];
  if (settleIds.length > 0) {
    const found = await tx.journalEntry.count({ where: { orgId, id: { in: settleIds } } });
    if (found !== settleIds.length) throw new AccountingError("VALIDATION");
  }

  const originKey = await originKeyFor(tx, orgId, v.origin, v.originId, v.idempotencyKey);
  const seq = await nextSeq(tx, orgId, fiscalYear);

  const head: JournalContentHead = {
    orgId,
    fiscalYear,
    seq,
    documentDate: v.documentDate,
    bookingDate,
    text: v.text,
    origin: v.origin,
    originId: v.originId,
    originKey,
    reversesEntryId: null,
    reason: v.reason,
    actor,
    createdAt: new Date(),
  };
  const lines: LineRow[] = v.lines.map((l, i) => {
    const acc = byNumber.get(l.accountNumber);
    if (!acc) throw new AccountingError("ACCOUNT_UNKNOWN");
    return {
      lineNo: i + 1,
      ledgerAccountId: acc.id,
      accountNumber: l.accountNumber,
      side: l.side,
      amountCents: l.amountCents,
      taxCode: l.taxCode,
      vatKz: l.vatKz,
      vatBaseCents: l.vatBaseCents,
      categoryKey: l.categoryKey,
      euerKey: acc.euerKey,
      deductibleBasisPoints: l.deductibleBasisPoints,
      settlesEntryId: l.settlesEntryId,
      customerId: l.customerId,
      text: l.text,
    };
  });
  return createEntry(tx, head, lines, "POST", { actor, now: opts.now }, false);
}

/**
 * Generalumkehr einer Buchung: Seiten getauscht, gleiche Konten und Snapshots, Bemessungsgrundlage negiert,
 * gleiches Beleg- und Buchungsdatum, `reversesEntryId`, Schluessel `REV:<entryId>`.
 * Storno eines Stornos und ein zweites Storno sind gesperrt. Archivierte Konten hindern das Storno nicht. Trägt eine Zeile der
 * Buchung ein Anlagegut (Anschaffung aus der Zeile), ist das Storno gesperrt (`ASSET_LINE_TAKEN`), bis das Anlagegut storniert ist.
 * Die Eröffnungsbuchung eines Altbestands storniert nur der Anlagen-Dienst (`allowAssetOpening`), sonst `ASSET_VIA_ASSETS`.
 */
export async function reverseJournalEntryWithinTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  entryId: string,
  opts: JournalReverseOptions,
): Promise<JournalWriteResult> {
  await lockOrganization(tx, orgId);
  const actor = cleanActor(opts.actor);
  assertNow(opts.now);
  const reason = typeof opts.reason === "string" ? cleanJournalText(opts.reason) : "";
  if (reason.length === 0 || reason.length > JOURNAL_REASON_MAX) throw new AccountingError("VALIDATION");
  if (typeof entryId !== "string" || entryId.length === 0) throw new AccountingError("VALIDATION");

  const orig = await tx.journalEntry.findFirst({
    where: { id: entryId, orgId },
    select: {
      ...JOURNAL_CONTENT_HEAD_SELECT,
      id: true,
      reversedBy: { select: { id: true } },
      lines: { orderBy: { lineNo: "asc" }, select: JOURNAL_CONTENT_LINE_SELECT },
    },
  });
  if (!orig) throw new AccountingError("VALIDATION");
  if (orig.reversesEntryId !== null) throw new AccountingError("REVERSAL_OF_REVERSAL");
  if (orig.reversedBy !== null) throw new AccountingError("ALREADY_REVERSED");
  // Anlagegut aus einer Zeile dieser Buchung (Plan 24d D8): erst das Anlagegut stornieren, sonst bliebe es ohne Anschaffung.
  const asset = await tx.fixedAsset.findFirst({ where: { orgId, acquisitionLine: { is: { entryId: orig.id } } }, select: { id: true } });
  if (asset) throw new AccountingError("ASSET_LINE_TAKEN");
  // Eröffnung eines Altbestands nur über das Storno des Anlageguts (sonst bliebe das Gut ohne Buchwert aktiv).
  if (opts.allowAssetOpening !== true) {
    const opening = await tx.fixedAsset.findFirst({ where: { orgId, openingEntryId: orig.id }, select: { id: true } });
    if (opening) throw new AccountingError("ASSET_VIA_ASSETS");
  }

  // Effektives Buchungsdatum aus der Buchbarkeitspruefung: bei geschlossenem Originalmonat der 1. des aeltesten offenen Folgemonats (`shifted`).
  const { fiscalYear, bookingDate, shifted } = await assertBookableWithinTx(tx, orgId, orig.bookingDate, "REVERSE", { now: opts.now });
  const originKey = `REV:${orig.id}`;
  const taken = await tx.journalEntry.findUnique({ where: { orgId_originKey: { orgId, originKey } }, select: { id: true } });
  if (taken) throw new AccountingError("ALREADY_REVERSED");
  const seq = await nextSeq(tx, orgId, fiscalYear);

  const head: JournalContentHead = {
    orgId,
    fiscalYear,
    seq,
    documentDate: orig.documentDate,
    bookingDate,
    text: truncateJournalText(cleanJournalText(`Storno Nr. ${orig.seq}/${orig.fiscalYear}: ${orig.text}`), JOURNAL_TEXT_MAX).trim(),
    origin: orig.origin,
    originId: orig.originId,
    originKey,
    reversesEntryId: orig.id,
    reason,
    actor,
    createdAt: new Date(),
  };
  const lines: LineRow[] = orig.lines.map((l) => ({
    ...l,
    side: l.side === "D" ? "C" : "D",
    vatBaseCents: l.vatBaseCents === null ? null : l.vatBaseCents === 0 ? 0 : -l.vatBaseCents,
  }));
  return createEntry(tx, head, lines, "REVERSE", { actor, now: opts.now }, shifted);
}

export type JournalExportKind = "LEGACY" | "JOURNAL";

export interface JournalExportMark {
  journalEntryId: string;
  datevExportId: string;
}

/**
 * Vermerkt die Uebergabe von Buchungen in einem DATEV-Export (`JournalExportItem`, append-only). `LEGACY` = mit dem
 * bisherigen DATEV-Export (Altexport) uebergeben; solche Buchungen erscheinen in keinem neuen Stapel. `JOURNAL` = im Stapel
 * aus dem Journal, je Buchung hoechstens einmal und nie nach `LEGACY` (`handoverKey` ist zusaetzlich eindeutig in der Datenbank).
 * Unter Org-Sperre, ohne Doppel (je Buchung und Export hoechstens ein Vermerk); Buchungen und Exporte muessen der
 * Firma gehoeren. Liefert die Zahl neu angelegter Vermerke.
 */
export async function recordJournalExportItemsWithinTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  kind: JournalExportKind,
  marks: readonly JournalExportMark[],
): Promise<number> {
  await lockOrganization(tx, orgId);
  const unique = new Map<string, JournalExportMark>();
  for (const m of marks) {
    if (typeof m.journalEntryId !== "string" || m.journalEntryId.length === 0) throw new AccountingError("VALIDATION");
    if (typeof m.datevExportId !== "string" || m.datevExportId.length === 0) throw new AccountingError("VALIDATION");
    unique.set(`${m.journalEntryId}\u0000${m.datevExportId}`, m);
  }
  if (unique.size === 0) return 0;
  const entryIds = [...new Set([...unique.values()].map((m) => m.journalEntryId))];
  const exportIds = [...new Set([...unique.values()].map((m) => m.datevExportId))];
  const entries = await tx.journalEntry.count({ where: { orgId, id: { in: entryIds } } });
  const exports = await tx.datevExport.count({ where: { orgId, id: { in: exportIds } } });
  if (entries !== entryIds.length || exports !== exportIds.length) throw new AccountingError("VALIDATION");
  const existing = await tx.journalExportItem.findMany({
    where: { orgId, journalEntryId: { in: entryIds }, datevExportId: { in: exportIds } },
    select: { journalEntryId: true, datevExportId: true },
  });
  const taken = new Set(existing.map((e) => `${e.journalEntryId}\u0000${e.datevExportId ?? ""}`));
  const fresh = [...unique.entries()].filter(([k]) => !taken.has(k)).map(([, m]) => m);
  if (fresh.length === 0) return 0;
  // Umbuchungen kennt der Altexport nicht; ein aelterer Vermerk LEGACY (nach der Zahlung) steht ihrer Uebergabe nicht entgegen.
  const handedOver = { orgId, journalEntryId: { in: entryIds }, OR: [{ kind: "JOURNAL" }, { journalEntry: { origin: { not: "TAX_TRANSFER" } } }] };
  if (kind === "JOURNAL" && (await tx.journalExportItem.count({ where: handedOver })) > 0) throw new AccountingError("VALIDATION");
  await tx.journalExportItem.createMany({
    data: fresh.map((m) => ({ orgId, journalEntryId: m.journalEntryId, datevExportId: m.datevExportId, kind, handoverKey: kind === "JOURNAL" ? m.journalEntryId : null })),
  });
  return fresh.length;
}
