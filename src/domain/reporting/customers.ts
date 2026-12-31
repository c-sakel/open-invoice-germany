/**
 * Top-Kunden nach Netto-Umsatz (Phase 12e). Rein lesend, org-gescoped, DB-portabel —
 * dieselbe Begruendung wie src/domain/reporting/revenue.ts (`select`-reduzierte Zeilen +
 * Aggregation in JS statt DB-spezifischer Funktionen). Nutzt `netShareCents` aus
 * revenue.ts fuer die Netto-Bemessungsgrundlage (Abschlagsketten-Ruling).
 *
 * KEIN Ausschluss von `status: CANCELLED` — aus denselben Gruenden wie in revenue.ts (siehe
 * dortiger Modulkommentar): ein Original bleibt nach Stornierung mit vollem Betrag in seinem
 * eigenen Monat gezaehlt, die Storno-Gutschrift mindert separat den Stornierungsmonat — ueber
 * alle Monate hinweg gleicht sich das fuer den Kunden exakt aus. Vorzeichen laufen durch
 * `signedRevenueShareCents` (Fix I2: Normalisierung bei `type === "CREDIT_NOTE"`, siehe
 * revenue.ts). Kein zweites, eigenes Vorzeichen-/Anteilsverfahren — `topCustomers` summiert
 * `signedRevenueShareCents` unveraendert, identisch zu `monthlyRevenue`.
 *
 * Einnahmen ohne eigene Rechnung zaehlen beim zugeordneten Kunden mit (EUR, nur Umsaetze); ohne Kunden (Marktplatz) nicht.
 */
import { incomeDocs } from "@/domain/income/reporting";
import { dbInternal } from "@/lib/db";
import { signedRevenueShareCents } from "./revenue";
import { berlinMonthStart } from "@/lib/berlin-time";

export interface TopCustomer {
  customerId: string;
  name: string;
  currency: string;
  netCents: number;
  invoiceCount: number;
}

export interface TopCustomersOptions {
  months?: number;
  limit?: number;
  /** Nur Belege dieser Waehrung (Dashboard: Standardwaehrung). */
  currency?: string;
  now?: Date;
  /** Fester Zeitraum statt der letzten `months` Monate. */
  range?: { gte: Date; lt: Date };
}

/**
 * Je Waehrung (nie addiert, Waehrungen alphabetisch) die `limit` (Default 5) umsatzstaerksten Kunden der letzten `months` Kalendermonate
 * (Default 12, gleiches Fenster wie `monthlyRevenue`), absteigend nach Netto-Umsatz
 * sortiert. Nur `status !== "DRAFT"` (CANCELLED zaehlt mit, siehe Modulkommentar).
 * `limit` wird hier NICHT validiert (z. B. negative/sehr grosse Werte) — das uebernimmt die
 * Boundary (API-Route/MCP-Tool, Phase 12e Task 5) per Zod, bevor `opts` hier ankommt.
 */
export async function topCustomers(orgId: string, opts: TopCustomersOptions = {}): Promise<TopCustomer[]> {
  const months = opts.months ?? 12;
  const limit = opts.limit ?? 5;
  const now = opts.now ?? new Date();
  const end = berlinMonthStart(now, 1);
  const start = berlinMonthStart(now, -(months - 1));

  const rows = await dbInternal.invoice.findMany({
    where: {
      orgId,
      status: { not: "DRAFT" },
      issueDate: opts.range ?? { gte: start, lt: end },
      ...(opts.currency ? { currency: opts.currency } : {}),
    },
    select: {
      customerId: true,
      currency: true,
      netTotalCents: true,
      grossTotalCents: true,
      payableCents: true,
      roundingCents: true,
      type: true,
      customer: { select: { name: true } },
    },
  });

  const buckets = new Map<string, TopCustomer>();
  for (const r of rows) {
    const key = `${r.currency}\u0000${r.customerId}`;
    const existing = buckets.get(key) ?? { customerId: r.customerId, name: r.customer.name, currency: r.currency, netCents: 0, invoiceCount: 0 };
    existing.netCents += signedRevenueShareCents(r);
    existing.invoiceCount += 1;
    buckets.set(key, existing);
  }

  if (opts.currency === undefined || opts.currency === "EUR") {
    for (const r of await incomeDocs(orgId, { gte: start, lt: end }, { revenueOnly: true })) {
      if (r.customerId === null) continue;
      const key = `EUR\u0000${r.customerId}`;
      const existing = buckets.get(key) ?? { customerId: r.customerId, name: r.customerName ?? "", currency: "EUR", netCents: 0, invoiceCount: 0 };
      existing.netCents += r.netCents;
      existing.invoiceCount += 1;
      buckets.set(key, existing);
    }
  }

  const sorted = [...buckets.values()].sort((a, b) => b.netCents - a.netCents);
  return [...new Set(sorted.map((r) => r.currency))].sort().flatMap((c) => sorted.filter((r) => r.currency === c).slice(0, limit));
}
