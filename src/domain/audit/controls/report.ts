/**
 * Kontrollberichte (GoBD Rz. 100: Die Ausuebung der Kontrollen ist zu protokollieren): das Ergebnis aller Kontrollen zu einem
 * Zeitpunkt, unveraenderlich gespeichert. Die Pruefsumme des Inhalts steht in der Zeile und im verketteten Aenderungsprotokoll;
 * `verified` vergleicht beides mit dem gespeicherten Inhalt. „Gesehen“ ist eine eigene Zeile und aendert den Bericht nicht.
 */
import { createHash } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { canonicalize } from "@/domain/changelog";
import { NotFoundError } from "@/domain/errors";
import { reportAckSchema } from "@/schemas/audit-controls";
import { CONTROL_GROUPS, type ControlGroup, type ControlOverview, type ControlState } from "./types";

export const CONTROL_REPORT_ENTITY = "CONTROL_REPORT";

export interface ReportControl {
  key: string;
  group: ControlGroup;
  title: string;
  rz: string;
  state: ControlState;
  count: number;
  text: string;
  details: string[];
}

interface ReportContent {
  version: 1;
  kind: "MONTHLY" | "MANUAL";
  periodKey: string;
  checkedAt: string;
  controls: ReportControl[];
}

export interface ControlReportSummary {
  id: string;
  kind: "MONTHLY" | "MANUAL";
  periodKey: string;
  createdAt: Date;
  actor: string;
  controls: number;
  actionCount: number;
  hintCount: number;
  contentSha256: string;
  acks: { note: string | null; actor: string; createdAt: Date }[];
}

export interface ControlReportDetail extends ControlReportSummary {
  rows: ReportControl[];
  /** Inhalt, Pruefsumme der Zeile und Pruefsumme im Aenderungsprotokoll stimmen ueberein. */
  verified: boolean;
}

const SUMMARY_SELECT = { id: true, kind: true, periodKey: true, createdAt: true, actor: true, controls: true, actionCount: true, hintCount: true, contentSha256: true } as const;
const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
const kindOf = (k: string): "MONTHLY" | "MANUAL" => (k === "MONTHLY" ? "MONTHLY" : "MANUAL");

/** Haelt den Stand fest. Einen Monatsbericht gibt es je Monat einmal: gibt es ihn schon, bleibt er (`created: false`). */
export async function createControlReport(orgId: string, overview: ControlOverview, input: { kind: "MONTHLY" | "MANUAL"; periodKey: string; actor: string; now: Date }): Promise<{ id: string; created: boolean }> {
  const content: ReportContent = {
    version: 1,
    kind: input.kind,
    periodKey: input.periodKey,
    checkedAt: overview.checkedAt.toISOString(),
    controls: overview.rows.map((r) => ({ key: r.key, group: r.group, title: r.title, rz: r.rz, state: r.state, count: r.count, text: r.text, details: (r.details ?? []).map((d) => d.text) })),
  };
  const contentJson = canonicalize(content);
  const contentSha256 = sha256(contentJson);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const known = await tx.controlReport.findUnique({ where: { orgId_periodKey: { orgId, periodKey: input.periodKey } }, select: { id: true } });
      if (known) return { id: known.id, created: false };
      const row = await tx.controlReport.create({
        data: { orgId, kind: input.kind, periodKey: input.periodKey, createdAt: input.now, actor: input.actor, controls: overview.rows.length, actionCount: overview.action, hintCount: overview.hint, contentJson, contentSha256 },
        select: { id: true },
      });
      await appendChangeLog(tx, { orgId, entity: CONTROL_REPORT_ENTITY, entityId: row.id, action: "CREATE", actor: input.actor, at: input.now, diff: { kind: input.kind, periodKey: input.periodKey, contentSha256 } });
      return { id: row.id, created: true };
    }),
  );
}

export async function acknowledgeControlReport(orgId: string, raw: unknown, actor: string, now: Date = new Date()): Promise<void> {
  const input = reportAckSchema.parse(raw);
  const note = input.note || null;
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      const report = await tx.controlReport.findFirst({ where: { id: input.reportId, orgId }, select: { id: true } });
      if (!report) throw new NotFoundError("Kontrollbericht nicht gefunden.");
      await tx.controlReportAck.create({ data: { orgId, reportId: report.id, note, actor, createdAt: now } });
      await appendChangeLog(tx, { orgId, entity: CONTROL_REPORT_ENTITY, entityId: report.id, action: "ACKNOWLEDGE", actor, at: now, diff: { note } });
    }),
  );
}

async function acksOf(orgId: string, reportIds: string[]): Promise<Map<string, ControlReportSummary["acks"]>> {
  const rows = await dbInternal.controlReportAck.findMany({ where: { orgId, reportId: { in: reportIds } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { reportId: true, note: true, actor: true, createdAt: true } });
  const out = new Map<string, ControlReportSummary["acks"]>();
  for (const { reportId, ...ack } of rows) out.set(reportId, [...(out.get(reportId) ?? []), ack]);
  return out;
}

export async function listControlReports(orgId: string, limit = 24): Promise<ControlReportSummary[]> {
  const rows = await dbInternal.controlReport.findMany({ where: { orgId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit, select: SUMMARY_SELECT });
  const acks = await acksOf(orgId, rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, kind: kindOf(r.kind), acks: acks.get(r.id) ?? [] }));
}

export async function getControlReport(orgId: string, id: string): Promise<ControlReportDetail> {
  const row = await dbInternal.controlReport.findFirst({ where: { id, orgId }, select: { ...SUMMARY_SELECT, contentJson: true } });
  if (!row) throw new NotFoundError("Kontrollbericht nicht gefunden.");
  const [acks, log] = await Promise.all([
    acksOf(orgId, [id]),
    dbInternal.changeLog.findFirst({ where: { orgId, entity: CONTROL_REPORT_ENTITY, entityId: id, action: "CREATE" }, orderBy: { id: "asc" }, select: { diffJson: true } }),
  ]);
  const { contentJson, ...summary } = row;
  let rows: ReportControl[] = [];
  let logged: unknown = null;
  try {
    rows = (JSON.parse(contentJson) as ReportContent).controls;
    logged = (JSON.parse(log?.diffJson ?? "{}") as { contentSha256?: unknown }).contentSha256;
  } catch {
    /* unlesbar: nicht bestaetigt */
  }
  return { ...summary, kind: kindOf(row.kind), acks: acks.get(id) ?? [], rows, verified: sha256(contentJson) === row.contentSha256 && logged === row.contentSha256 };
}

export const groupLabel = (g: string): string => CONTROL_GROUPS[g as ControlGroup] ?? g;
