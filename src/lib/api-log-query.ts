/** Filter der Protokollseite aus der Adresszeile. Seite und CSV lesen dieselben Angaben; Ungueltiges entfaellt, statt die Seite zu sperren. */
import { berlinDayEnd, berlinMidnight } from "@/lib/berlin-time";
import { isIsoDay } from "@/lib/iso-day";

export const LOG_PAGE_SIZE = 50;
/** Ab hier gilt eine Anfrage als langsam. */
export const SLOW_MS = 1000;
export const LOG_METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"] as const;
export const LOG_STATUSES = { "2xx": "Erfolgreich", "4xx": "Abgelehnt", "5xx": "Serverfehler" } as const;

export interface LogQuery {
  /** Teil der Adresse oder Kennung der Anfrage. */
  q: string;
  /** Kennung eines Schluessels oder verbundenen Assistenten, oder `mcp` fuer alle Aufrufe des KI-Assistenten. */
  key: string;
  method: string;
  status: string;
  from: string;
  to: string;
  errors: boolean;
  slow: boolean;
  page: number;
}

type Params = Record<string, string | string[] | undefined>;

export function parseLogQuery(params: Params): LogQuery {
  const one = (name: string) => {
    const v = params[name];
    return (Array.isArray(v) ? v[0] : v)?.trim().slice(0, 200) ?? "";
  };
  const day = (name: string) => (isIsoDay(one(name)) ? one(name) : "");
  const method = one("method");
  const status = one("status");
  const page = Number(one("page"));
  return {
    q: one("q"),
    key: one("key").slice(0, 64),
    method: (LOG_METHODS as readonly string[]).includes(method) ? method : "",
    status: Object.hasOwn(LOG_STATUSES, status) ? status : "",
    from: day("from"),
    to: day("to"),
    errors: one("errors") === "1",
    slow: one("slow") === "1",
    page: Number.isInteger(page) && page > 1 && page < 10_000 ? page : 1,
  };
}

/** Kennungen sind UUIDs; schon die ersten acht Zeichen genuegen. */
const REQUEST_ID = /^[0-9a-f]{8}(-[0-9a-f-]*)?$/i;

/** Eingabe fuer `listApiRequestLogs` und `apiLogCsv`. */
export function toLogFilter(q: LogQuery): Record<string, unknown> {
  const midnight = (iso: string) => {
    const [y, m, d] = iso.split("-").map(Number);
    return berlinMidnight(y!, m!, d!);
  };
  return {
    ...(q.q ? (REQUEST_ID.test(q.q) ? { requestId: q.q.toLowerCase() } : { path: q.q }) : {}),
    ...(q.key === "mcp" ? { source: "MCP" } : q.key ? { callerId: q.key } : {}),
    ...(q.method ? { method: q.method } : {}),
    ...(q.status ? { status: q.status } : {}),
    ...(q.from ? { from: midnight(q.from) } : {}),
    ...(q.to ? { to: berlinDayEnd(new Date(`${q.to}T00:00:00Z`)) } : {}),
    ...(q.slow ? { minMs: SLOW_MS } : {}),
    errorsOnly: q.errors,
    limit: LOG_PAGE_SIZE,
    offset: (q.page - 1) * LOG_PAGE_SIZE,
  };
}

/** Adresse mit geaenderten Angaben; leere Angaben entfallen, ein neuer Filter beginnt auf Seite 1. */
export function logQueryString(q: LogQuery, change: Partial<LogQuery> = {}): string {
  const next = { ...q, page: 1, ...change };
  const p = new URLSearchParams();
  for (const k of ["q", "key", "method", "status", "from", "to"] as const) if (next[k]) p.set(k, next[k]);
  if (next.errors) p.set("errors", "1");
  if (next.slow) p.set("slow", "1");
  if (next.page > 1) p.set("page", String(next.page));
  const s = p.toString();
  return s ? `?${s}` : "";
}
