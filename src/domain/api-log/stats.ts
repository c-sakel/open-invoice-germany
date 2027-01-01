/** Kleine Auswertung des Anfrageprotokolls: Aufrufe und Fehler je Tag und je Schluessel, langsamste Adressen. */
import { dbInternal } from "@/lib/db";
import { berlinDateKey, berlinDayStart } from "@/lib/berlin-time";

/** Mehr Zeilen liest die Auswertung nie; das Protokoll selbst haelt hoechstens 20.000 (ApiSettings.maxRows). */
const MAX_ROWS = 30_000;
const SLOWEST = 5;

export interface ApiLogStats {
  total: number;
  errors: number;
  /** Mittlere Dauer (Median) in Millisekunden; `null` ohne Aufrufe. */
  medianMs: number | null;
  /** Jeder Tag des Zeitraums, auch ohne Aufrufe; `day` = JJJJ-MM-TT (Berlin). */
  days: { day: string; ok: number; errors: number }[];
  keys: { apiKeyId: string | null; connectionId: string | null; total: number; errors: number }[];
  slowest: { method: string; path: string; count: number; medianMs: number }[];
}

/** Kennungen zusammenfassen: `/Invoice/cm5x…/pdf` -> `/Invoice/{id}/pdf`. Ressourcen sind Woerter, Kennungen enthalten Ziffern. */
export function pathPattern(path: string): string {
  return path
    .split("/")
    .map((s) => (s !== "v1" && (/^\d+$/.test(s) || (s.length >= 12 && /\d/.test(s))) ? "{id}" : s))
    .join("/");
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
}

export async function apiLogStats(orgId: string, days: number, now: Date = new Date()): Promise<ApiLogStats> {
  const from = berlinDayStart(now, -(days - 1));
  const rows = await dbInternal.apiRequestLog.findMany({
    where: { orgId, createdAt: { gte: from, lte: now } },
    orderBy: { createdAt: "desc" },
    take: MAX_ROWS,
    select: { apiKeyId: true, connectionId: true, method: true, path: true, tool: true, status: true, durationMs: true, createdAt: true },
  });

  const byDay = new Map<string, { ok: number; errors: number }>();
  for (let i = days - 1; i >= 0; i--) byDay.set(berlinDateKey(berlinDayStart(now, -i)), { ok: 0, errors: 0 });
  const byKey = new Map<string, ApiLogStats["keys"][number]>();
  const byPath = new Map<string, { method: string; path: string; ms: number[] }>();
  let errors = 0;

  for (const r of rows) {
    const failed = r.status >= 400;
    if (failed) errors++;
    const day = byDay.get(berlinDateKey(r.createdAt));
    if (day) day[failed ? "errors" : "ok"]++;

    const who = r.connectionId ?? r.apiKeyId ?? "";
    const key = byKey.get(who) ?? { apiKeyId: r.apiKeyId, connectionId: r.connectionId, total: 0, errors: 0 };
    key.total++;
    if (failed) key.errors++;
    byKey.set(who, key);

    // Beim KI-Assistenten laeuft alles ueber eine Adresse, dort zaehlt das Werkzeug.
    const path = r.tool ?? pathPattern(r.path);
    const id = `${r.method} ${path}`;
    const p = byPath.get(id) ?? { method: r.tool ? "KI" : r.method, path, ms: [] };
    p.ms.push(r.durationMs);
    byPath.set(id, p);
  }

  return {
    total: rows.length,
    errors,
    medianMs: rows.length ? median(rows.map((r) => r.durationMs)) : null,
    days: [...byDay].map(([day, v]) => ({ day, ...v })),
    keys: [...byKey.values()].sort((a, b) => b.total - a.total),
    slowest: [...byPath.values()]
      .map((p) => ({ method: p.method, path: p.path, count: p.ms.length, medianMs: median(p.ms) }))
      .sort((a, b) => b.medianMs - a.medianMs)
      .slice(0, SLOWEST),
  };
}
