/** CSV des Anfrageprotokolls: dieselben Filter wie die Liste, ohne Inhalte (Anfrage und Antwort stehen nur in der Einzelansicht). */
import { dbInternal } from "@/lib/db";
import { col, csvTable } from "@/domain/export/csv-writer";
import { apiRequestLogFilterSchema } from "@/schemas/api-log";
import { apiLogWhere } from "./list";

const MAX_ROWS = 20_000;

const time = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", dateStyle: "medium", timeStyle: "medium" });

/** `names`: Anzeigename je Schluessel bzw. Assistent. */
export async function apiLogCsv(orgId: string, rawFilter: unknown, names: ReadonlyMap<string, string>): Promise<string> {
  const filter = apiRequestLogFilterSchema.parse(rawFilter);
  const rows = await dbInternal.apiRequestLog.findMany({
    where: apiLogWhere(orgId, filter),
    orderBy: { createdAt: "desc" },
    take: MAX_ROWS,
    select: { createdAt: true, method: true, path: true, query: true, tool: true, status: true, durationMs: true, errorCode: true, apiKeyId: true, connectionId: true, ip: true, requestId: true },
  });
  return csvTable<(typeof rows)[number]>(
    [
      col("Zeit", "text", (r) => time.format(r.createdAt)),
      col("Methode", "text", (r) => r.method),
      col("Adresse", "text", (r) => (r.query ? `${r.path}?${r.query}` : r.path)),
      col("Werkzeug", "text", (r) => r.tool),
      col("Status", "int", (r) => r.status),
      col("Dauer in ms", "int", (r) => r.durationMs),
      col("Fehler", "text", (r) => r.errorCode),
      col("Schlüssel oder Assistent", "text", (r) => names.get(r.connectionId ?? r.apiKeyId ?? "") ?? null),
      col("IP-Adresse", "text", (r) => r.ip),
      col("Kennung", "text", (r) => r.requestId),
    ],
    rows,
  );
}
