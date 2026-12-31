/**
 * Pruefung der GoBD-Hash-Kette (ChangeLog) im Betrieb (Phase 16a). Liest je Organisation
 * seitenweise (Cursor ueber `id`, Bloecke zu 1000), damit grosse Ketten den Speicher nicht
 * sprengen; der Vorgaengerhash wird ueber Blockgrenzen fortgeschrieben. Hash-Logik ist die
 * bestehende aus `@/domain/changelog` (`computeEntryHash`), die Payload-Bildung spiegelt
 * `appendChangeLog`. Jede Pruefung wird als `ChainVerification` protokolliert; bei Bruch
 * geht der Pflicht-Alarm CHAIN_BROKEN raus.
 */
import { dbInternal } from "@/lib/db";
import { computeEntryHash, type ChangeLogPayload } from "@/domain/changelog";
import { onChainBroken } from "@/domain/notifications/hooks";
import { verifyIncomeFiles } from "@/domain/income/verify";
import { verifyIncomingFiles } from "@/domain/incoming/verify";
import { JOURNAL_CONTENT_HEAD_SELECT, JOURNAL_CONTENT_LINE_SELECT, journalContentSha256 } from "@/domain/accounting/journal/content";

const JOURNAL_CHANGELOG_ENTITY = "JOURNAL_ENTRY";
/** Id-/Schluessel-Bloecke der Journalpruefung. */
export const JOURNAL_VERIFY_BLOCK = 500;

export const CHAIN_VERIFY_BLOCK = 1000;
export const AUDIT_JOB_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

export type ChainVerificationTrigger = "UI" | "API" | "MCP" | "SCHEDULER" | "CLI" | "EXPORT";

export interface ChainVerificationResult {
  valid: boolean;
  entries: number;
  brokenEntryId: number | null;
  /** `JOURNAL_MISMATCH`, wenn die Journalpruefung den Bruch gefunden hat; sonst `null`. */
  reason: "JOURNAL_MISMATCH" | null;
  /** Erste fehlerhafte Journalbuchung (Id) bei `JOURNAL_MISMATCH`. */
  journalEntryId: string | null;
  lastHash: string;
  durationMs: number;
  checkedAt: Date;
}

type Db = typeof dbInternal;

/** `ok: false` bei unlesbarem Diff-Text — gilt sofort als Bruch (nie als `null` weiterhashen). */
function parseDiff(diffJson: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(diffJson) };
  } catch {
    return { ok: false };
  }
}

function sha(diffJson: string): string | null {
  const d = parseDiff(diffJson);
  if (!d.ok || typeof d.value !== "object" || d.value === null) return null;
  const v = (d.value as Record<string, unknown>).contentSha256;
  return typeof v === "string" ? v : null;
}

/**
 * Storno-Paar: das Original existiert in derselben Organisation, ist selbst kein Storno, und die Zeilen sind
 * gespiegelt (gleiche Konten und Betraege, Seiten vertauscht). Ein zweites Storno je Buchung verhindert der
 * Unique-Index auf `reversesEntryId`.
 */
async function isMirroredReversal(
  db: Db,
  orgId: string,
  originalId: string,
  lines: readonly { lineNo: number; ledgerAccountId: string; accountNumber: number; side: string; amountCents: number }[],
): Promise<boolean> {
  const orig = await db.journalEntry.findFirst({
    where: { id: originalId, orgId },
    select: { reversesEntryId: true, lines: { orderBy: { lineNo: "asc" }, select: { lineNo: true, ledgerAccountId: true, accountNumber: true, side: true, amountCents: true } } },
  });
  if (!orig || orig.reversesEntryId !== null || orig.lines.length !== lines.length) return false;
  return orig.lines.every((o, i) => {
    const r = lines[i];
    return r.lineNo === o.lineNo && r.ledgerAccountId === o.ledgerAccountId && r.accountNumber === o.accountNumber && r.amountCents === o.amountCents && r.side === (o.side === "D" ? "C" : "D");
  });
}

type JournalCursor = { fiscalYear: number; seq: number } | null;

function readJournalBlock(db: Db, orgId: string, after: JournalCursor) {
  return db.journalEntry.findMany({
    where: after ? { orgId, OR: [{ fiscalYear: { gt: after.fiscalYear } }, { fiscalYear: after.fiscalYear, seq: { gt: after.seq } }] } : { orgId },
    orderBy: [{ fiscalYear: "asc" }, { seq: "asc" }],
    take: JOURNAL_VERIFY_BLOCK,
    select: { id: true, contentSha256: true, ...JOURNAL_CONTENT_HEAD_SELECT, lines: { orderBy: { lineNo: "asc" }, select: JOURNAL_CONTENT_LINE_SELECT } },
  });
}

/**
 * Prueft das Journal einer Organisation: je Buchung genau ein ChangeLog-Eintrag (POST/REVERSE) mit gleichem
 * `contentSha256`, Inhalt neu berechnet = gespeichert, mindestens 2 Zeilen, Soll = Haben (Summen in JS, nie per
 * DB-Summe auf int4), Nummern je Jahr lueckenlos 1..n. Liefert den ersten Befund (Buchungs-Id und ChangeLog-Id, falls vorhanden).
 */
async function verifyJournal(db: Db, orgId: string): Promise<{ journalEntryId: string; changeLogId: number | null } | null> {
  let fy = -1;
  let expectedSeq = 0;
  let after: JournalCursor = null;
  for (;;) {
    const block = await readJournalBlock(db, orgId, after);
    if (block.length === 0) return null;
    const logs = await db.changeLog.findMany({
      where: { orgId, entity: JOURNAL_CHANGELOG_ENTITY, entityId: { in: block.map((e) => e.id) } },
      select: { id: true, entityId: true, action: true, diffJson: true },
      orderBy: { id: "asc" },
    });
    const byEntry = new Map<string, typeof logs>();
    for (const l of logs) byEntry.set(l.entityId, [...(byEntry.get(l.entityId) ?? []), l]);
    for (const e of block) {
      if (e.fiscalYear !== fy) {
        fy = e.fiscalYear;
        expectedSeq = 1;
      }
      const entryLogs = byEntry.get(e.id) ?? [];
      const log = entryLogs.length === 1 ? entryLogs[0] : null;
      const fail = { journalEntryId: e.id, changeLogId: log?.id ?? entryLogs[0]?.id ?? null };
      if (e.seq !== expectedSeq) return fail;
      expectedSeq++;
      if (!log) return fail;
      if (log.action !== (e.reversesEntryId ? "REVERSE" : "POST") || sha(log.diffJson) !== e.contentSha256) return fail;
      if (e.lines.length < 2) return fail;
      let debit = 0;
      let credit = 0;
      for (const l of e.lines) {
        if (!Number.isSafeInteger(l.amountCents)) return fail;
        if (l.side === "D") debit += l.amountCents;
        else if (l.side === "C") credit += l.amountCents;
        else return fail;
      }
      if (debit !== credit) return fail;
      if (journalContentSha256(e, e.lines) !== e.contentSha256) return fail;
      if (e.reversesEntryId && !(await isMirroredReversal(db, orgId, e.reversesEntryId, e.lines))) return fail;
    }
    const last = block[block.length - 1];
    after = { fiscalYear: last.fiscalYear, seq: last.seq };
    if (block.length < JOURNAL_VERIFY_BLOCK) return null;
  }
}

export async function verifyOrgChain(
  orgId: string,
  trigger: ChainVerificationTrigger,
  db: Db = dbInternal,
): Promise<ChainVerificationResult> {
  const started = Date.now();
  let prev = "";
  let entries = 0;
  let brokenEntryId: number | null = null;
  let cursor = 0;
  let lastId = 0;
  let reason: "JOURNAL_MISMATCH" | null = null;
  let journalEntryId: string | null = null;

  // Endabschneiden erkennen: Stand der letzten gueltigen Pruefung (Anzahl + Hash an dieser Position).
  const anchor = await db.chainVerification.findFirst({
    where: { orgId, valid: true },
    orderBy: { checkedAt: "desc" },
    select: { entries: true, lastHash: true },
  });

  outer: for (;;) {
    const block = await db.changeLog.findMany({
      where: { orgId, id: { gt: cursor } },
      orderBy: { id: "asc" },
      take: CHAIN_VERIFY_BLOCK,
      select: { id: true, entity: true, entityId: true, action: true, actor: true, at: true, diffJson: true, prevHash: true, hash: true },
    });
    if (block.length === 0) break;
    // Protokolleintraege des Journals brauchen eine Buchung (Buchung samt Zeilen geloescht).
    const journalIds = block.filter((r) => r.entity === JOURNAL_CHANGELOG_ENTITY).map((r) => r.entityId);
    const existing = new Set(
      journalIds.length === 0 ? [] : (await db.journalEntry.findMany({ where: { orgId, id: { in: journalIds } }, select: { id: true } })).map((e) => e.id),
    );
    for (const row of block) {
      const diff = parseDiff(row.diffJson);
      if (!diff.ok) {
        brokenEntryId = row.id;
        break outer;
      }
      const payload: ChangeLogPayload = {
        entity: row.entity,
        entityId: row.entityId,
        action: row.action,
        actor: row.actor,
        at: row.at.toISOString(),
        diff: diff.value,
      };
      if (row.prevHash !== prev || computeEntryHash(prev, payload) !== row.hash) {
        brokenEntryId = row.id;
        break outer;
      }
      if (row.entity === JOURNAL_CHANGELOG_ENTITY && !existing.has(row.entityId)) {
        brokenEntryId = row.id;
        reason = "JOURNAL_MISMATCH";
        journalEntryId = row.entityId;
        break outer;
      }
      prev = row.hash;
      entries++;
      lastId = row.id;
      if (anchor && anchor.entries > 0 && entries === anchor.entries && row.hash !== anchor.lastHash) {
        entries--;
        brokenEntryId = row.id;
        break outer;
      }
    }
    cursor = block[block.length - 1].id;
    if (block.length < CHAIN_VERIFY_BLOCK) break;
  }

  // Weniger Eintraege als bei der letzten gueltigen Pruefung: Kettenende wurde abgeschnitten.
  if (brokenEntryId === null && anchor && entries < anchor.entries) brokenEntryId = lastId;

  // Journal nur pruefen, wenn die Kette selbst heil ist (sonst waere der Befund doppelt).
  if (brokenEntryId === null) {
    const finding = await verifyJournal(db, orgId);
    if (finding) {
      reason = "JOURNAL_MISMATCH";
      journalEntryId = finding.journalEntryId;
      brokenEntryId = finding.changeLogId;
    }
  }

  const checkedAt = new Date();
  const result: ChainVerificationResult = {
    valid: brokenEntryId === null && reason === null,
    entries,
    brokenEntryId,
    reason,
    journalEntryId,
    lastHash: prev,
    durationMs: Date.now() - started,
    checkedAt,
  };
  await db.chainVerification.create({
    data: {
      orgId,
      checkedAt,
      valid: result.valid,
      entries,
      brokenEntryId,
      lastHash: prev,
      durationMs: result.durationMs,
      trigger,
    },
  });
  if (!result.valid) await onChainBroken(orgId, { brokenEntryId, journalEntryId, at: checkedAt });
  return result;
}

/** Scheduler-Job `audit`: je Organisation nur, wenn die letzte Pruefung aelter als 7 Tage ist. Seriell. */
export async function runAuditJob(now: Date, db: Db = dbInternal): Promise<{ checked: number }> {
  const orgs = await db.organization.findMany({ select: { id: true }, orderBy: { id: "asc" } });
  const threshold = new Date(now.getTime() - AUDIT_JOB_INTERVAL_MS);
  let checked = 0;
  for (const org of orgs) {
    const last = await db.chainVerification.findFirst({
      where: { orgId: org.id },
      orderBy: { checkedAt: "desc" },
      select: { checkedAt: true },
    });
    if (last && last.checkedAt > threshold) continue;
    try {
      await verifyOrgChain(org.id, "SCHEDULER", db);
      checked++;
    } catch (e) {
      console.error("audit-job: Kettenpruefung fehlgeschlagen", org.id, e instanceof Error ? e.message : e);
    }
    try {
      await verifyIncomingFiles(org.id);
      await verifyIncomeFiles(org.id);
    } catch (e) {
      console.error("audit-job: Pruefung der Eingangsdateien fehlgeschlagen", org.id, e instanceof Error ? e.message : e);
    }
  }
  return { checked };
}

export async function listChainVerifications(orgId: string, limit: number) {
  return dbInternal.chainVerification.findMany({
    where: { orgId },
    orderBy: { checkedAt: "desc" },
    take: limit,
    select: { id: true, checkedAt: true, valid: true, entries: true, brokenEntryId: true, lastHash: true, durationMs: true, trigger: true },
  });
}
