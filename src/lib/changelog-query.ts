/** Filter der Seite „Änderungsprotokoll“ aus der Adresszeile. Seite und Tabelle lesen dieselben Angaben; Ungültiges entfällt. */
import { CHANGE_AREAS, CHANGE_KINDS } from "@/domain/changelog-view/labels";
import { berlinDayEnd, berlinMidnight } from "@/lib/berlin-time";
import { isIsoDay } from "@/lib/iso-day";

export const CHANGE_LOG_PAGE_SIZE = 50;

export interface ChangeLogQuery {
  q: string;
  wer: string;
  bereich: string;
  aktion: string;
  von: string;
  bis: string;
  seite: number;
}

const FIELDS = ["q", "wer", "bereich", "aktion", "von", "bis"] as const;

export function parseChangeLogQuery(params: Record<string, string | string[] | undefined>): ChangeLogQuery {
  const one = (name: string, max = 200) => {
    const v = params[name];
    return (Array.isArray(v) ? v[0] : v)?.trim().slice(0, max) ?? "";
  };
  const day = (name: string) => (isIsoDay(one(name)) ? one(name) : "");
  const page = Number(one("seite"));
  return {
    q: one("q", 100),
    wer: one("wer"),
    bereich: Object.hasOwn(CHANGE_AREAS, one("bereich")) ? one("bereich") : "",
    aktion: Object.hasOwn(CHANGE_KINDS, one("aktion")) ? one("aktion") : "",
    von: day("von"),
    bis: day("bis"),
    seite: Number.isInteger(page) && page > 1 && page <= 100_000 ? page : 1,
  };
}

/** Eingabe für `listChangeLog` und `changeLogCsv`. Ein einzelnes Zeichen sucht nichts. */
export function toChangeLogFilter(q: ChangeLogQuery): Record<string, unknown> {
  const [y, m, d] = q.von.split("-").map(Number);
  return {
    ...(q.q.length >= 2 ? { q: q.q } : {}),
    ...(q.wer ? { actor: q.wer } : {}),
    ...(q.bereich ? { area: q.bereich } : {}),
    ...(q.aktion ? { kind: q.aktion } : {}),
    ...(q.von ? { from: berlinMidnight(y!, m!, d!) } : {}),
    ...(q.bis ? { to: berlinDayEnd(new Date(`${q.bis}T00:00:00Z`)) } : {}),
    limit: CHANGE_LOG_PAGE_SIZE,
    offset: (q.seite - 1) * CHANGE_LOG_PAGE_SIZE,
  };
}

/** Adresse mit geänderten Angaben; leere entfallen, ein neuer Filter beginnt auf Seite 1. */
export function changeLogQueryString(q: ChangeLogQuery, change: Partial<ChangeLogQuery> = {}): string {
  const next = { ...q, seite: 1, ...change };
  const p = new URLSearchParams();
  for (const k of FIELDS) if (next[k]) p.set(k, next[k]);
  if (next.seite > 1) p.set("seite", String(next.seite));
  const s = p.toString();
  return s ? `?${s}` : "";
}
