/**
 * Arbeitsstand und Fassungen der Verfahrensdokumentation.
 *
 * Freigeben: Fakten neu lesen, PDF erzeugen, einmalig ins Belegarchiv schreiben (write-once, SHA-256) und in EINER Transaktion
 * die Fassung anlegen und im Aenderungsprotokoll eintragen. Fassungen werden nur angelegt, nie geaendert; "Gueltig bis" folgt aus
 * der naechsten Fassung. Scheitert die Transaktion, wird die eben geschriebene Datei wieder entfernt.
 */
import { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { readArchiveFile, removeArchiveFile, sha256Hex, writeArchiveFile } from "@/lib/archive/storage";
import { berlinDateKey, berlinMidnight } from "@/lib/berlin-time";
import { answerChanges, openCount, snapshotChanges, snapshotOf } from "@/lib/procedure-doc/changes";
import { effectiveAnswers, type Answers } from "@/lib/procedure-doc/questions";
import type { FactSnapshot, ProcedureFacts } from "@/lib/procedure-doc/types";
import { renderProcedureHtml } from "@/lib/procedure-doc/html";
import { DEFAULT_PDF_FONT_FAMILY, type PdfFontFamily } from "@/lib/pdf/font-families";
import { layoutForTheme } from "@/lib/pdf/layouts/registry";
import { renderProcedurePdf } from "@/lib/pdf/procedure-pdf";
import { appendChangeLog } from "@/domain/audit";
import { loadPdfTheme } from "@/domain/settings/theme";
import { InvalidOperationError, NotFoundError } from "@/domain/errors";
import { approveProcedureDocSchema, procedureAnswersSchema, type ApproveProcedureDocInput } from "@/schemas/procedure-doc";
import { buildDocument, type DocumentInput } from "./document";
import { collectFacts } from "./facts";
import { programVersions } from "./program-versions";
import { tableInfos } from "./tables";

export const PROCEDURE_DOC_ENTITY = "PROCEDURE_DOC";

export const dayDe = (d: Date): string => berlinDateKey(d).split("-").reverse().join(".");

/** Gespeicherte Antworten lesen. Fragen, die es nicht mehr gibt, und unzulaessige Werte entfallen einzeln. */
export function parseAnswers(json: string): Answers {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return {};
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  return Object.assign(
    {},
    ...Object.entries(raw).map(([k, v]) => {
      const r = procedureAnswersSchema.safeParse({ [k]: v });
      return r.success ? r.data : {};
    }),
  ) as Answers;
}

export async function loadDraft(orgId: string): Promise<{ answers: Answers; updatedAt: Date } | null> {
  const row = await dbInternal.procedureDocDraft.findUnique({ where: { orgId }, select: { answersJson: true, updatedAt: true } });
  return row ? { answers: effectiveAnswers(parseAnswers(row.answersJson)), updatedAt: row.updatedAt } : null;
}

/** Antworten eines Schritts zwischenspeichern; andere bleiben, wie sie sind, auch gerade ausgeblendete. */
export async function saveAnswers(orgId: string, input: unknown, actor: string): Promise<Answers> {
  const patch = procedureAnswersSchema.parse(input);
  return dbInternal.$transaction(async (tx) => {
    await lockOrganization(tx, orgId);
    const row = await tx.procedureDocDraft.findUnique({ where: { orgId }, select: { answersJson: true } });
    const answers: Answers = { ...(row ? parseAnswers(row.answersJson) : {}), ...patch };
    const data = { answersJson: JSON.stringify(answers), updatedBy: actor };
    await tx.procedureDocDraft.upsert({ where: { orgId }, create: { orgId, ...data }, update: data });
    return answers;
  });
}

const VERSION_SELECT = { version: true, validFrom: true, approvedAt: true, approvedByName: true, reason: true, programVersion: true, openAnswers: true, changesJson: true, sha256: true, size: true } as const;

export interface VersionView {
  version: number;
  validFrom: Date;
  /** Letzter Tag, null = gilt bis heute. */
  validUntil: Date | null;
  approvedAt: Date;
  approvedBy: string;
  reason: string;
  programVersion: string;
  openAnswers: number;
  changes: string[];
  sha256: string;
  size: number;
}

/** Letzter Tag einer Fassung: der Tag vor dem Beginn der naechsten, fruehestens der eigene Beginn (zwei Fassungen an einem Tag). */
export function lastDay(validFrom: Date, nextFrom: Date): Date {
  const before = new Date(nextFrom.getTime() - 12 * 3_600_000);
  return before < validFrom ? validFrom : before;
}

/** Alle Fassungen, neueste zuerst. */
export async function listVersions(orgId: string): Promise<VersionView[]> {
  const rows = await dbInternal.procedureDocVersion.findMany({ where: { orgId }, orderBy: { version: "desc" }, select: VERSION_SELECT });
  return rows.map(({ approvedByName, changesJson, ...r }, i) => ({ ...r, approvedBy: approvedByName, changes: JSON.parse(changesJson) as string[], validUntil: rows[i - 1] ? lastDay(r.validFrom, rows[i - 1]!.validFrom) : null }));
}

export interface LastVersion {
  version: number;
  validFrom: Date;
  approvedAt: Date;
  facts: FactSnapshot;
  answers: Answers;
}

export async function loadLastVersion(orgId: string): Promise<LastVersion | null> {
  const row = await dbInternal.procedureDocVersion.findFirst({ where: { orgId }, orderBy: { version: "desc" }, select: { version: true, validFrom: true, approvedAt: true, factsJson: true, answersJson: true } });
  return row ? { version: row.version, validFrom: row.validFrom, approvedAt: row.approvedAt, facts: JSON.parse(row.factsJson) as FactSnapshot, answers: parseAnswers(row.answersJson) } : null;
}

export function changesSince(last: LastVersion | null, facts: ProcedureFacts, answers: Answers): string[] {
  return last ? [...snapshotChanges(last.facts, snapshotOf(facts)), ...answerChanges(last.answers, answers)] : [];
}

async function documentInput(orgId: string, now: Date): Promise<DocumentInput & { last: LastVersion | null }> {
  const [facts, draft, last, versions, programs] = await Promise.all([collectFacts(orgId, now), loadDraft(orgId), loadLastVersion(orgId), listVersions(orgId), programVersions(orgId, now)]);
  const answers = draft?.answers ?? {};
  return {
    facts,
    answers,
    tables: tableInfos(),
    programs: programs.map((x) => ({ version: x.version, since: x.exact ? dayDe(x.since) : `spätestens ${dayDe(x.since)}` })),
    earlier: [...versions].reverse().map((v) => ({ version: v.version, validFrom: dayDe(v.validFrom), validUntil: v.validUntil ? dayDe(v.validUntil) : null, approvedBy: v.approvedBy, reason: v.reason })),
    changes: changesSince(last, facts, answers),
    today: dayDe(now),
    last,
  };
}

/** Hausfarbe, Schrift und Logo vom Briefpapier; Hintergrundbild und Fußzeile passen nicht zu einem langen Dokument. */
async function loadStyle(orgId: string): Promise<{ primary: string; fontFamily: PdfFontFamily; logo?: Buffer }> {
  const theme = await loadPdfTheme(orgId);
  const layout = layoutForTheme(theme);
  return { primary: layout.colors?.primary ?? theme.brand.primaryColor, fontFamily: layout.font ?? DEFAULT_PDF_FONT_FAMILY, ...(theme.logoBuffer ? { logo: theme.logoBuffer } : {}) };
}

/** Entwurf mit dem heutigen Stand, ohne etwas zu speichern. */
export async function previewProcedureDoc(orgId: string, format: "pdf" | "html", now: Date = new Date()): Promise<Buffer> {
  const doc = buildDocument(await documentInput(orgId, now));
  return format === "html" ? Buffer.from(renderProcedureHtml(doc), "utf8") : renderProcedurePdf(doc, { createdAt: now, ...(await loadStyle(orgId)) });
}

export async function approveProcedureDoc(orgId: string, raw: ApproveProcedureDocInput, actor: string, now: Date = new Date()): Promise<{ version: number; sha256: string }> {
  const input = approveProcedureDocSchema.parse(raw);
  if (!(await loadDraft(orgId))) throw new InvalidOperationError("Beantworte zuerst die Fragen, dann kannst du freigeben.");
  const today = berlinDateKey(now);
  if (input.validFrom > today) throw new InvalidOperationError("„Gültig ab“ darf nicht in der Zukunft liegen.");
  const { last, ...base } = await documentInput(orgId, now);
  const version = (last?.version ?? 0) + 1;
  if (input.version !== version) throw new InvalidOperationError("Diese Fassung wurde gerade schon freigegeben. Lade die Seite neu.");
  if (last && input.validFrom < berlinDateKey(last.validFrom)) throw new InvalidOperationError(`„Gültig ab“ darf nicht vor dem Beginn der letzten Fassung liegen (${dayDe(last.validFrom)}).`);

  const [y, m, d] = input.validFrom.split("-").map(Number) as [number, number, number];
  const validFrom = berlinMidnight(y, m, d);
  const earlier = base.earlier.map((v) => (last && v.version === last.version ? { ...v, validUntil: dayDe(lastDay(last.validFrom, validFrom)) } : v));
  const doc = buildDocument({ ...base, earlier, approval: { version, validFrom: dayDe(validFrom), approvedAt: dayDe(now), approvedBy: input.name, reason: input.reason } });
  const bytes = await renderProcedurePdf(doc, { createdAt: now, ...(await loadStyle(orgId)) });
  const sha256 = sha256Hex(bytes);
  const path = `verfahrensdokumentation/${orgId}/fassung-${version}-${sha256.slice(0, 16)}.pdf`;
  const created = await writeArchiveFile(path, bytes);
  const openAnswers = openCount(base.answers);
  try {
    await withChangeLogRetry(() =>
      dbInternal.$transaction(async (tx) => {
        await lockOrganization(tx, orgId);
        const row = await tx.procedureDocVersion.create({
          data: {
            orgId,
            version,
            validFrom,
            approvedAt: now,
            approvedBy: actor,
            approvedByName: input.name,
            reason: input.reason,
            programVersion: base.facts.program.version,
            factsJson: JSON.stringify(snapshotOf(base.facts)),
            answersJson: JSON.stringify(base.answers),
            changesJson: JSON.stringify(base.changes),
            openAnswers,
            path,
            sha256,
            size: bytes.length,
          },
          select: { id: true },
        });
        await appendChangeLog(tx, {
          orgId,
          entity: PROCEDURE_DOC_ENTITY,
          entityId: row.id,
          action: "APPROVE",
          actor,
          at: now,
          diff: { version, validFrom: input.validFrom, name: input.name, reason: input.reason, programVersion: base.facts.program.version, openAnswers, changes: base.changes, sha256 },
        });
      }),
    );
  } catch (e) {
    // Nie eine Datei entfernen, auf die eine gespeicherte Fassung zeigt (zeitgleiche Freigabe mit gleichem Inhalt).
    if (created && !(await dbInternal.procedureDocVersion.findFirst({ where: { path }, select: { id: true } }))) await removeArchiveFile(path).catch(() => undefined);
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new InvalidOperationError("Diese Fassung wurde gerade schon freigegeben. Lade die Seite neu.");
    throw e;
  }
  return { version, sha256 };
}

export class ProcedureDocFileError extends InvalidOperationError {
  constructor(version: number) {
    super(`Die Datei zu Fassung ${version} fehlt im Archiv oder wurde verändert. Spiele sie aus einer Sicherung zurück.`);
    this.name = "ProcedureDocFileError";
  }
}

/** Archivierte Datei einer Fassung; die Pruefsumme wird bei jedem Lesen verglichen. */
export async function readVersionFile(orgId: string, version: number): Promise<Buffer> {
  const row = await dbInternal.procedureDocVersion.findUnique({ where: { orgId_version: { orgId, version } }, select: { path: true, sha256: true } });
  if (!row) throw new NotFoundError("Diese Fassung gibt es nicht.");
  const bytes = await readArchiveFile(row.path);
  if (!bytes || sha256Hex(bytes) !== row.sha256) throw new ProcedureDocFileError(version);
  return bytes;
}
