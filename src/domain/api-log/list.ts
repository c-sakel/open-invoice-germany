/**
 * Liest Eintraege des Anfrageprotokolls (Phase 12d, Task 2) — Listenfilter + Einzelabruf.
 * Nach dem Vorbild von src/domain/email/log-list.ts (dort `prisma`); hier ueber
 * `dbInternal`, wie die uebrigen Funktionen dieses Domains (`settings.ts`, `write.ts`,
 * `purge.ts`) — der GoBD-Guard in src/lib/db.ts betrifft ApiRequestLog ohnehin nicht.
 * `path`-Filter nutzt den portablen `ciContains`-Helfer aus src/lib/db.ts statt eines
 * rohen `{ contains }`, damit die Suche auf SQLite UND Postgres gleich funktioniert.
 *
 * Task-5-Review-Nachtrag: die LISTE laedt bewusst OHNE `requestBody`/`responseBody`
 * (per `select`) — eine Liste kann bis zu 200 Zeilen umfassen, jede davon bis zu 2 KB
 * Body mitzuladen waere unnoetiger Datentransfer fuer eine Uebersicht, die ohnehin nur
 * Kopfdaten anzeigt (Tabelle in ApiRequestLogPanel.tsx). Volle Bodies gibt es nur ueber
 * den Einzelabruf (`findApiRequestLog`, Detail-Schublade).
 */
import type { z } from "zod";
import { ciContains, dbInternal } from "@/lib/db";
import { apiRequestLogFilterSchema } from "@/schemas/api-log";
import type { ApiRequestLog, Prisma } from "@/generated/prisma/client";

/** Listenzeile OHNE Bodies — siehe Modulkommentar. */
export type ApiRequestLogListRow = Omit<ApiRequestLog, "requestBody" | "responseBody">;

export interface ApiRequestLogListResult {
  rows: ApiRequestLogListRow[];
  total: number;
  limit: number;
  offset: number;
}

function statusWhere(status: string | undefined, errorsOnly: boolean): Prisma.IntFilter | undefined {
  if (!status) return errorsOnly ? { gte: 400 } : undefined;
  if (!status.endsWith("xx")) return { equals: Number(status), ...(errorsOnly ? { gte: 400 } : {}) };
  const from = Number(status[0]) * 100;
  return { gte: errorsOnly ? Math.max(from, 400) : from, lt: from + 100 };
}

/** Eine Bedingung fuer Liste, CSV und Auswertung, damit alle dasselbe zaehlen. */
export function apiLogWhere(orgId: string, filter: z.output<typeof apiRequestLogFilterSchema>): Prisma.ApiRequestLogWhereInput {
  const status = statusWhere(filter.status, filter.errorsOnly);
  return {
    orgId,
    ...(filter.apiKeyId ? { apiKeyId: filter.apiKeyId } : {}),
    ...(status ? { status } : {}),
    ...(filter.method ? { method: filter.method } : {}),
    ...(filter.requestId ? { requestId: { startsWith: filter.requestId } } : {}),
    ...(filter.minMs ? { durationMs: { gte: filter.minMs } } : {}),
    ...(filter.source ? { source: filter.source } : {}),
    ...(filter.connectionId ? { connectionId: filter.connectionId } : {}),
    ...(filter.callerId ? { OR: [{ apiKeyId: filter.callerId }, { connectionId: filter.callerId }] } : {}),
    ...(filter.path ? { path: ciContains(filter.path) } : {}),
    ...(filter.from || filter.to
      ? {
          createdAt: {
            ...(filter.from ? { gte: filter.from } : {}),
            ...(filter.to ? { lte: filter.to } : {}),
          },
        }
      : {}),
  };
}

export async function listApiRequestLogs(orgId: string, rawFilter: unknown): Promise<ApiRequestLogListResult> {
  const filter = apiRequestLogFilterSchema.parse(rawFilter);
  const where = apiLogWhere(orgId, filter);
  const [total, rows] = await Promise.all([
    dbInternal.apiRequestLog.count({ where }),
    dbInternal.apiRequestLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: filter.offset,
      take: filter.limit,
      select: {
        id: true,
        orgId: true,
        apiKeyId: true,
        requestId: true,
        method: true,
        path: true,
        query: true,
        status: true,
        durationMs: true,
        errorCode: true,
        ip: true,
        userAgent: true,
        bodyTruncated: true,
        source: true,
        tool: true,
        connectionId: true,
        createdAt: true,
      },
    }),
  ]);
  return { rows, total, limit: filter.limit, offset: filter.offset };
}

/** Voller Datensatz (inkl. Bodies) — nur fuer den Einzelabruf (Detail-Schublade/REST-`{id}`).
 *  Abschluss-Review Fix-Welle (m6, final-review.md): expliziter `select` ueber ALLE
 *  heutigen Spalten statt eines impliziten Voll-Selects — ein kuenftig neu hinzukommendes
 *  Feld landet dann nicht automatisch (und unbemerkt) in dieser Antwort. */
export async function findApiRequestLog(orgId: string, id: string): Promise<ApiRequestLog | null> {
  return dbInternal.apiRequestLog.findFirst({
    where: { id, orgId },
    select: {
      id: true,
      orgId: true,
      apiKeyId: true,
      requestId: true,
      method: true,
      path: true,
      query: true,
      status: true,
      durationMs: true,
      errorCode: true,
      ip: true,
      userAgent: true,
      requestBody: true,
      responseBody: true,
      bodyTruncated: true,
      source: true,
      tool: true,
      connectionId: true,
      createdAt: true,
    },
  });
}
