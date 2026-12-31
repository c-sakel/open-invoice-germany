/**
 * Zusatzangaben der Belegliste je Zeile: erkannte Angaben als Vorschlag, gespeicherte Kategorie, offener Betrag gebuchter
 * Belege; dazu nachgeladen der Kategorievorschlag (`loadCategorySuggestions`). Nur lesend, nur Belege der Firma.
 */
import { dbInternal } from "@/lib/db";
import { describeError } from "@/lib/safe-error";
import { openBookedCents } from "@/domain/accounting/bank/suggest-debit";
import { getIncomingAccounting } from "@/domain/accounting/incoming/read";
import { FALLBACK_CATEGORY_KEY } from "@/domain/accounting/incoming/suggest-rules";
import { mergeSuggestions } from "@/domain/incoming/extract/merge";
import { loadIncomingExtractions } from "@/domain/incoming/extract/read";
import type { IncomingManual } from "@/schemas/incoming";
import { assumedManual } from "./assumed-manual";

export interface ListRowInput {
  id: string;
  kind: string;
  docType: string;
  status: string;
  hasManual: boolean;
  duplicate: boolean;
  booked: boolean;
  accounting: boolean;
}

/** Erkannte, noch nicht uebernommene Angaben. */
export interface SuggestedFacts {
  supplierName: string | null;
  number: string | null;
  grossCents: number | null;
  currency: string | null;
}

export interface ListRowExtras {
  suggested: SuggestedFacts | null;
  /** Namen der gespeicherten bzw. gebuchten Kategorien. */
  category: string | null;
  /** Offener Betrag, nur bei offen gebuchten Belegen. */
  openCents: number | null;
}

/** Vorschlag je Beleg-Id: Name der Kategorie mit dem groessten Teil. */
export type CategorySuggestions = Record<string, { name: string; sure: boolean }>;

export interface ListExtras {
  rows: Record<string, ListRowExtras>;
  /** Vollstaendige erkannte Angaben (fuer den Kategorievorschlag). */
  assumed: ReadonlyMap<string, IncomingManual>;
}

/** Konto der letzten von Hand erfassten Zahlung eines Belegs, als Vorbelegung fuer „Als bezahlt markieren“. */
export async function lastPaymentAccount(orgId: string): Promise<number | null> {
  const last = await dbInternal.incomingPayment.findFirst({
    where: { orgId, bankAssignment: null, reversesPaymentId: null, reversedBy: null },
    orderBy: { createdAt: "desc" },
    select: { moneyAccountNumber: true },
  });
  return last?.moneyAccountNumber ?? null;
}

export async function loadListExtras(orgId: string, rows: readonly ListRowInput[]): Promise<ListExtras> {
  const bookable = rows.filter((r) => r.accounting).map((r) => r.id);
  const [allocations, categories, open, merged] = await Promise.all([
    bookable.length === 0
      ? []
      : dbInternal.incomingAllocation.findMany({ where: { orgId, incomingInvoiceId: { in: bookable } }, orderBy: { lineNo: "asc" }, select: { incomingInvoiceId: true, categoryKey: true } }),
    bookable.length === 0 ? [] : dbInternal.bookingCategory.findMany({ where: { orgId }, select: { key: true, name: true } }),
    openBookedCents(orgId, rows.filter((r) => r.booked).map((r) => r.id)),
    Promise.all(rows.filter((r) => r.kind === "OTHER" && !r.hasManual).map(async (r) => [r.id, mergeSuggestions(await loadIncomingExtractions(orgId, r.id))] as const)),
  ]);
  const nameOf = new Map(categories.map((c) => [c.key, c.name]));
  const saved = new Map<string, Set<string>>();
  for (const a of allocations) saved.set(a.incomingInvoiceId, (saved.get(a.incomingInvoiceId) ?? new Set()).add(nameOf.get(a.categoryKey) ?? a.categoryKey));
  const read = new Map(merged);
  const assumed = new Map<string, IncomingManual>();
  const out: Record<string, ListRowExtras> = {};
  for (const r of rows) {
    const m = read.get(r.id);
    const f = m?.fields;
    const a = m ? assumedManual(m) : null;
    if (a) assumed.set(r.id, a.manual);
    out[r.id] = {
      suggested: f && (f.supplierName || f.number || f.grossCents) ? { supplierName: f.supplierName?.value ?? null, number: f.number?.value ?? null, grossCents: f.grossCents?.value ?? null, currency: f.currency?.value ?? "EUR" } : null,
      category: saved.has(r.id) ? [...saved.get(r.id)!].join(", ") : null,
      openCents: open.get(r.id) ?? null,
    };
  }
  return { rows: out, assumed };
}

const PARALLEL = 5;

/**
 * Kategorievorschlag der ungebuchten Belege einer Seite. Eigener Schritt, damit die Liste nicht darauf wartet; ein Fehler
 * kostet nur den Vorschlag dieses Belegs.
 */
export async function loadCategorySuggestions(orgId: string, rows: readonly ListRowInput[], extras: ListExtras): Promise<CategorySuggestions> {
  const wanted = rows.filter((r) => r.accounting && !r.booked && !r.duplicate && r.docType !== "OTHER" && r.status !== "REJECTED" && extras.rows[r.id]?.category === null);
  const out: CategorySuggestions = {};
  if (wanted.length === 0) return out;
  const failed = (e: unknown): void => console.error("Belegliste: Kategorievorschlag nicht verfuegbar", describeError(e));
  try {
    const nameOf = new Map((await dbInternal.bookingCategory.findMany({ where: { orgId }, select: { key: true, name: true } })).map((c) => [c.key, c.name]));
    for (let i = 0; i < wanted.length; i += PARALLEL) {
      await Promise.all(
        wanted.slice(i, i + PARALLEL).map(async (r) => {
          const manual = extras.assumed.get(r.id);
          const view = await getIncomingAccounting(orgId, r.id, manual ? { assumeManualJson: JSON.stringify(manual) } : {}).catch(failed);
          if (!view) return;
          const { suggestion, suggestionCheck } = view;
          const main = suggestion.reduce<(typeof suggestion)[number] | null>((best, l) => (best === null || l.netCents > best.netCents ? l : best), null);
          // „Sonstiger Aufwand“ heisst nur, dass nichts bekannt ist.
          if (main === null || main.categoryKey === FALLBACK_CATEGORY_KEY) return;
          out[r.id] = { name: nameOf.get(main.categoryKey) ?? main.categoryKey, sure: suggestionCheck.sure };
        }),
      );
    }
  } catch (e) {
    failed(e);
  }
  return out;
}
