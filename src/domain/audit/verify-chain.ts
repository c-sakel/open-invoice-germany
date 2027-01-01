/**
 * Pruefung der GoBD-Hash-Kette (ChangeLog) im Betrieb (Phase 16a). Liest je Organisation
 * seitenweise (Cursor ueber `id`, Bloecke zu 1000), damit grosse Ketten den Speicher nicht
 * sprengen; der Vorgaengerhash wird ueber Blockgrenzen fortgeschrieben. Hash-Logik ist die
 * bestehende aus `@/domain/changelog` (`computeEntryHash`), die Payload-Bildung spiegelt
 * `appendChangeLog`. Jede Pruefung wird als `ChainVerification` protokolliert; bei Bruch
 * geht der Pflicht-Alarm CHAIN_BROKEN raus.
 *
 * Jede gueltige Pruefung legt ihren Stand zusaetzlich im Belegarchiv ab (`anchor.ts`). Passt die Datenbank nicht zu einem dieser
 * Pruefstaende, obwohl sie in sich stimmig ist, wurde sie ausgetauscht oder zurueckgespielt (`DATABASE_OLDER`, `ANCHOR_MISMATCH`);
 * das bestaetigt der Inhaber mit einer Begruendung (`confirm-restore.ts`).
 */
import { createHash } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { computeEntryHash, computeStoredEntryHash, type ChangeLogPayload } from "@/domain/changelog";
import { anchoredOrgIds, isAnchoredToday, listAnchors, relevantAnchors, writeAnchor, type ChainAnchor } from "@/domain/audit/anchor";
import { chainFindingText, type ChainReason } from "@/domain/audit/chain-text";
import { onChainBroken, onForeignAnchors } from "@/domain/notifications/hooks";
import { runArchiveCheck } from "@/domain/audit/archive-check";
import { ensureDbGuards } from "@/lib/db-guards/startup";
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
  /**
   * `JOURNAL_MISMATCH`: die Journalpruefung hat den Bruch gefunden. `DATABASE_OLDER`: weniger Eintraege als im juengsten
   * Pruefstand des Belegarchivs, vermutlich eine Ruecksicherung. `ANCHOR_MISMATCH`: anderer Inhalt als im Pruefstand. Sonst `null`.
   */
  reason: ChainReason | null;
  /** Befund in einfachen Worten; `null`, wenn alles stimmt. */
  message: string | null;
  /** Pruefstand im Belegarchiv, zu dem die Datenbank nicht passt (`DATABASE_OLDER`, `ANCHOR_MISMATCH`). */
  anchor: { at: Date; entries: number; lastHash: string } | null;
  /** Juengster Pruefstand, der noch zur Datenbank passt. */
  matchingAnchorAt: Date | null;
  /** Ablage dieses Pruefstands: neu, schon vorhanden, misslungen oder nicht vorgesehen (Befund, Testlauf). */
  anchorFile: "WRITTEN" | "UNCHANGED" | "FAILED" | "SKIPPED";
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

/** Pruefstaende aus dem Belegarchiv, gegen die verglichen wird; `null`, wenn das Archiv nicht lesbar ist. */
async function loadAnchors(db: Db, orgId: string): Promise<{ all: ChainAnchor[]; relevant: ChainAnchor[] } | null> {
  try {
    const all = await listAnchors(orgId);
    const relevant = await relevantAnchors(all, async (hash) => (await db.changeLog.findFirst({ where: { orgId, hash }, select: { id: true } })) !== null);
    return { all, relevant };
  } catch (e) {
    console.error("Kettenpruefung: Pruefstaende im Belegarchiv nicht lesbar", e instanceof Error ? e.message : "unbekannt");
    return null;
  }
}

async function storeAnchor(latest: ChainAnchor | undefined, orgId: string, r: { entries: number; lastHash: string; checkedAt: Date }): Promise<"WRITTEN" | "UNCHANGED" | "FAILED"> {
  if (isAnchoredToday(latest, r.entries, r.lastHash, r.checkedAt)) return "UNCHANGED";
  try {
    await writeAnchor({ orgId, entries: r.entries, lastHash: r.lastHash, at: r.checkedAt });
    return "WRITTEN";
  } catch (e) {
    console.error("Kettenpruefung: Pruefstand nicht im Belegarchiv abgelegt", e instanceof Error ? e.message : "unbekannt");
    return "FAILED";
  }
}

export interface VerifyChainOptions {
  /** `false`: Stand nicht im Belegarchiv ablegen (Probe einer Sicherung auf einem anderen Rechner). */
  writeAnchor?: boolean;
  /** `false`: keine Benachrichtigung bei einem Befund (Probe einer Sicherung). */
  notify?: boolean;
}

export async function verifyOrgChain(
  orgId: string,
  trigger: ChainVerificationTrigger,
  db: Db = dbInternal,
  options: VerifyChainOptions = {},
): Promise<ChainVerificationResult> {
  const started = Date.now();
  let prev = "";
  let entries = 0;
  let brokenEntryId: number | null = null;
  let cursor = 0;
  let lastId = 0;
  let reason: ChainReason | null = null;
  let journalEntryId: string | null = null;

  const anchors = await loadAnchors(db, orgId);
  const anchorsAt = new Map<number, ChainAnchor[]>();
  for (const a of anchors?.relevant ?? []) anchorsAt.set(a.entries, [...(anchorsAt.get(a.entries) ?? []), a]);
  let mismatch: { anchor: ChainAnchor; rowId: number } | null = null;
  let matching: ChainAnchor | null = null;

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
      const hashOk = computeEntryHash(prev, payload) === row.hash || computeStoredEntryHash(prev, { ...payload, diffJson: row.diffJson }) === row.hash;
      if (row.prevHash !== prev || !hashOk) {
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
      for (const a of anchorsAt.get(entries) ?? []) {
        if (a.lastHash === row.hash) matching = a;
        else mismatch ??= { anchor: a, rowId: row.id };
      }
    }
    cursor = block[block.length - 1].id;
    if (block.length < CHAIN_VERIFY_BLOCK) break;
  }

  // Weniger Eintraege als bei der letzten gueltigen Pruefung: Kettenende wurde abgeschnitten.
  if (brokenEntryId === null && anchor && entries < anchor.entries) brokenEntryId = lastId;

  // In sich stimmig, aber ein anderer Stand als im Belegarchiv: ausgetauscht oder zurueckgespielt.
  let failedAnchor: ChainAnchor | null = null;
  if (brokenEntryId === null) {
    const newest = (anchors?.relevant ?? []).filter((a) => a.entries > entries).at(-1) ?? null;
    if (mismatch) {
      reason = "ANCHOR_MISMATCH";
      brokenEntryId = mismatch.rowId;
      failedAnchor = mismatch.anchor;
    } else if (newest) {
      reason = "DATABASE_OLDER";
      failedAnchor = newest;
    }
  }

  // Journal nur pruefen, wenn die Kette selbst heil ist (sonst waere der Befund doppelt).
  if (brokenEntryId === null && reason === null) {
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
    message: null,
    anchor: failedAnchor ? { at: failedAnchor.at, entries: failedAnchor.entries, lastHash: failedAnchor.lastHash } : null,
    matchingAnchorAt: matching?.at ?? null,
    anchorFile: "SKIPPED",
    lastHash: prev,
    durationMs: Date.now() - started,
    checkedAt,
  };
  result.message = chainFindingText(result);
  await db.chainVerification.create({
    data: {
      orgId,
      checkedAt,
      valid: result.valid,
      entries,
      brokenEntryId,
      reason,
      lastHash: prev,
      durationMs: result.durationMs,
      trigger,
    },
  });
  if (!result.valid) {
    if (options.notify !== false) await onChainBroken(orgId, { brokenEntryId, journalEntryId, at: checkedAt, anchor: result.anchor, message: result.message });
  } else if (options.writeAnchor !== false && entries > 0) {
    result.anchorFile = anchors === null ? "FAILED" : await storeAnchor(anchors.all.at(-1), orgId, result);
  }
  return result;
}

/** Wurde die ganze Datenbank durch eine fremde ersetzt, gibt es ihre Firmen im Belegarchiv nicht und umgekehrt. */
async function reportForeignAnchors(known: readonly string[], now: Date): Promise<void> {
  const ids = new Set(known);
  const foreign = (await anchoredOrgIds()).filter((id) => !ids.has(id));
  if (foreign.length === 0) return;
  const key = createHash("sha256").update(foreign.join("\n")).digest("hex").slice(0, 16);
  for (const orgId of known) await onForeignAnchors(orgId, { count: foreign.length, key, at: now });
}

/**
 * Scheduler-Job `audit`: Sperren der Datenbank pruefen und ergaenzen, dann je Organisation die Kette (nur, wenn die letzte Pruefung
 * aelter als 7 Tage ist) und ein Haeppchen der Archivpruefung. Seriell.
 */
export async function runAuditJob(now: Date, db: Db = dbInternal): Promise<{ checked: number; archiveFiles: number; guardsOk: boolean }> {
  const guards = await ensureDbGuards(now);
  const orgs = await db.organization.findMany({ select: { id: true }, orderBy: { id: "asc" } });
  const threshold = new Date(now.getTime() - AUDIT_JOB_INTERVAL_MS);
  let checked = 0;
  let archiveFiles = 0;
  for (const org of orgs) {
    const last = await db.chainVerification.findFirst({
      where: { orgId: org.id },
      orderBy: { checkedAt: "desc" },
      select: { checkedAt: true },
    });
    if (!last || last.checkedAt <= threshold) {
      try {
        await verifyOrgChain(org.id, "SCHEDULER", db);
        checked++;
      } catch (e) {
        console.error("audit-job: Kettenpruefung fehlgeschlagen", org.id, e instanceof Error ? e.message : e);
      }
    }
    try {
      archiveFiles += (await runArchiveCheck(org.id, { now })).slice;
    } catch (e) {
      console.error("audit-job: Pruefung des Belegarchivs fehlgeschlagen", org.id, e instanceof Error ? e.message : e);
    }
  }
  try {
    await reportForeignAnchors(orgs.map((o) => o.id), now);
  } catch (e) {
    console.error("audit-job: Pruefstaende im Belegarchiv nicht lesbar", e instanceof Error ? e.message : e);
  }
  return { checked, archiveFiles, guardsOk: guards.ok };
}

export async function listChainVerifications(orgId: string, limit: number) {
  return dbInternal.chainVerification.findMany({
    where: { orgId },
    orderBy: { checkedAt: "desc" },
    take: limit,
    select: { id: true, checkedAt: true, valid: true, entries: true, brokenEntryId: true, lastHash: true, durationMs: true, trigger: true, reason: true },
  });
}
