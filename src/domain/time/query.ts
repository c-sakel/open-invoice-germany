/** Filter aus der Adresszeile von /zeiten, /zeiten/csv und /zeiten/nachweis. Ungültige Werte fallen weg. */
import { timeFilterSchema, type TimeFilter } from "@/schemas/time";

export const TIME_QUERY_KEYS = { projekt: "projectId", kunde: "customerId", person: "person", status: "state", von: "from", bis: "to" } as const satisfies Record<string, keyof TimeFilter>;

export function timeFilterOf(raw: Readonly<Record<string, string | string[] | undefined>>): TimeFilter {
  const out: Record<string, unknown> = {};
  for (const [param, key] of Object.entries(TIME_QUERY_KEYS)) {
    const value = raw[param];
    const parsed = timeFilterSchema.shape[key].safeParse(typeof value === "string" && value !== "" ? value : undefined);
    if (parsed.success && parsed.data !== undefined) out[key] = parsed.data;
  }
  return out;
}

/** Filter zurück in die Adresszeile. */
export function timeFilterParams(f: TimeFilter): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(TIME_QUERY_KEYS).map(([param, key]) => [param, f[key]]));
}
