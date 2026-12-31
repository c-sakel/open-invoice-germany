/**
 * Abgeleiteter Abrechnungsstand eines Angebots/einer Auftragsbestaetigung: Er wird
 * nicht gespeichert, sondern aus den Dokumentrelationen (src/domain/relations.ts)
 * berechnet — FULL/PARTIAL/NONE ergeben sich rein aus CONVERTED_TO/PARTIAL_OF/
 * DOWNPAYMENT_OF/FINAL_FOR-Verknuepfungen zu Rechnungen, dazu Teilrechnungen aus
 * Lieferscheinen des Belegs und Rechnungen zu Angebot/AB derselben Kette
 * (`chainUsage`, src/domain/invoice/chain-billing.ts).
 *
 * Phase 13a, Task 5: die Entscheidungskette selbst steckt in `deriveBillingState` — einer
 * reinen Funktion ueber vorab geladene `BillingStateFacts`, ohne eigene Abfragen.
 * `billingStateFor` (ein Beleg) und `billingStateIndex` (alle Belege einer Organisation)
 * laden beide ueber `loadQuoteChains` und leiten den Stand mit derselben Funktion ab.
 */
import { cache } from "react";
import { dbInternal } from "@/lib/db";
import { chainUsage, loadQuoteChains, type ChainUsage, type QuoteChain } from "@/domain/invoice/chain-billing";
import { BillingState, DocRefType } from "@/schemas";

export interface BillingStateResult {
  state: BillingState;
  invoiceIds: string[];
  /** Phase 5: Anteil bereits abgerechneter Teil-/Abschlagsrechnungen an der Gesamtleistung
   * (0..1000), auf Basis der Bruttosumme aktiver (nicht stornierter) Teil-/Abschlags-
   * rechnungen im Verhaeltnis zur Bruttosumme des Angebots. 1000 bei FULL. */
  billedPermille: number;
  /** Phase 5: Summe der Bruttobetraege aktiver (nicht stornierter) Abschlagsrechnungen. */
  downpaymentGrossCents: number;
  /** Fix-Welle (B8): true, wenn bereits eine festgeschriebene, nicht stornierte
   * Schlussrechnung (FINAL_FOR) existiert — unabhaengig vom Gesamtstatus FULL/PARTIAL
   * (der auch durch 100 % Abschlag-/Teilrechnungsdeckung OHNE Schlussrechnung erreicht
   * wird). Steuert, ob „Schlussrechnung erzeugen" noch angeboten werden darf. */
  hasActiveFinal: boolean;
  /** Uebrige Belege derselben Kette (Angebot/AB), ueber die Leistungen dieses Belegs berechnet sind. */
  viaChain: ChainUsage["others"];
}

/** Rohstatus-Werte, die eine Rechnung als "wirksam" behandeln (weder Entwurf noch storniert). */
const FINALIZED_STATUSES = new Set(["FINALIZED", "SENT", "PARTIALLY_PAID", "PAID"]);

/**
 * Vorab geladene Tatsachen fuer EIN Angebot, aus denen sich der Abrechnungsstand ableiten
 * laesst — keine eigenen Abfragen mehr in `deriveBillingState` selbst. Jede Liste traegt
 * ALLE verknuepften Rechnungen (auch stornierte) samt ihres Status, `deriveBillingState`
 * filtert selbst — die Aufrufer duerfen also unbefiltert bulk-laden.
 */
export interface BillingStateFacts {
  /** Bruttosumme des Angebots — Basis fuer `billedPermille`. */
  quoteGrossCents: number;
  /** CONVERTED_TO -> Rechnung (Angebot direkt in eine Rechnung umgewandelt). */
  converted: { id: string; cancelled: boolean }[];
  /** FINAL_FOR -> Rechnung (Schlussrechnung dieses Angebots). */
  finals: { id: string; finalized: boolean }[];
  /** PARTIAL_OF -> Rechnung (Teilrechnung dieses Angebots). */
  partials: { id: string; grossTotalCents: number; cancelled: boolean }[];
  /** DOWNPAYMENT_OF -> Rechnung (Abschlagsrechnung dieses Angebots). */
  downpayments: { id: string; grossTotalCents: number; cancelled: boolean }[];
  /** True, wenn ALLE bestellten Mengen bereits durch aktive Teilrechnungen gedeckt sind —
   *  nur bei vorhandenen Teilrechnungen ueberhaupt berechnet, sonst false. */
  allQuantitiesBilled: boolean;
}

/**
 * FULL: mindestens eine CONVERTED_TO-Relation auf eine Rechnung, die nicht CANCELLED ist,
 * ODER eine festgeschriebene, nicht stornierte FINAL_FOR-Rechnung, ODER die Summe der
 * Teil-/Abschlagsrechnungen deckt bereits 100 % der Gesamtleistung (Betrag oder Menge).
 * PARTIAL (Phase 5): PARTIAL_OF/DOWNPAYMENT_OF-Relationen vorhanden, aber (noch) keine
 * vollstaendige Deckung — Anzahlungen/Teilrechnungen ohne (festgeschriebene) Schlussrechnung.
 * NONE: sonst (auch wenn nur stornierte Rechnungen verknuepft sind).
 *
 * Phase 13a, Task 5: wortgleiche Entscheidungskette aus dem vormaligen `billingStateFor`
 * (Reihenfolge unveraendert), nur ueber `BillingStateFacts` statt eigener Abfragen — reine
 * Funktion, von `billingStateFor` (ein Angebot) UND `billingStateIndex` (alle Angebote
 * einer Organisation) gemeinsam genutzt.
 */
export function deriveBillingState(f: BillingStateFacts): Omit<BillingStateResult, "viaChain"> {
  const activeConverted = f.converted.filter((c) => !c.cancelled);
  if (activeConverted.length > 0) {
    return { state: "FULL", invoiceIds: activeConverted.map((c) => c.id), billedPermille: 1000, downpaymentGrossCents: 0, hasActiveFinal: false };
  }

  const activeDownpayments = f.downpayments.filter((d) => !d.cancelled);
  const downpaymentGrossCents = activeDownpayments.reduce((s, d) => s + d.grossTotalCents, 0);

  const activeFinals = f.finals.filter((x) => x.finalized);
  if (activeFinals.length > 0) {
    return { state: "FULL", invoiceIds: activeFinals.map((x) => x.id), billedPermille: 1000, downpaymentGrossCents, hasActiveFinal: true };
  }

  const activePartials = f.partials.filter((p) => !p.cancelled);
  const active = [...activePartials, ...activeDownpayments];
  if (active.length > 0) {
    const sumGrossCents = active.reduce((s, i) => s + i.grossTotalCents, 0);
    const billedPermille = f.quoteGrossCents > 0 ? Math.min(1000, Math.round((sumGrossCents * 1000) / f.quoteGrossCents)) : 0;

    if (billedPermille >= 1000 || f.allQuantitiesBilled) {
      return { state: "FULL", invoiceIds: active.map((i) => i.id), billedPermille: 1000, downpaymentGrossCents, hasActiveFinal: false };
    }

    return { state: "PARTIAL", invoiceIds: active.map((i) => i.id), billedPermille, downpaymentGrossCents, hasActiveFinal: false };
  }

  return { state: "NONE", invoiceIds: [], billedPermille: 0, downpaymentGrossCents: 0, hasActiveFinal: false };
}

/** Abrechnungsstand eines Belegs aus seiner Kette; die eigenen Rechnungen entscheiden, die uebrigen Belege ergaenzen. */
function stateInChain(chain: QuoteChain, quoteId: string): BillingStateResult | null {
  const usage = chainUsage(chain, quoteId);
  if (!usage) return null;
  const { doc, billedMilli, others } = usage;
  const ownLineIds = new Set(doc.lines.map((l) => l.id));
  const partials = [
    ...doc.partials.map((i) => ({ id: i.id, grossTotalCents: i.grossTotalCents, cancelled: false })),
    // Ein Lieferschein kann Positionen mehrerer Belege enthalten: nur der Anteil dieses Belegs zaehlt.
    ...doc.notePartials.map(({ invoice, noteLines }) => {
      const linkedIds = new Set(invoice.lines.flatMap((l) => l.sourceLineId ?? []));
      const relevant = linkedIds.size > 0 ? noteLines.filter((l) => linkedIds.has(l.id)) : noteLines;
      const foreign = relevant.some((l) => l.sourceLineId && !ownLineIds.has(l.sourceLineId));
      return { id: invoice.id, grossTotalCents: foreign ? 0 : invoice.grossTotalCents, cancelled: false };
    }),
  ];
  const allQuantitiesBilled = partials.length + others.length > 0 && doc.lines.length > 0 && doc.lines.every((l) => (billedMilli.get(l.id) ?? 0) >= l.quantityMilli);
  const own = deriveBillingState({
    quoteGrossCents: doc.grossTotalCents,
    converted: doc.converted.map((i) => ({ id: i.id, cancelled: false })),
    finals: doc.finals.map((i) => ({ id: i.id, finalized: FINALIZED_STATUSES.has(i.status) })),
    partials,
    downpayments: doc.downpayments.map((i) => ({ id: i.id, grossTotalCents: i.grossTotalCents, cancelled: false })),
    allQuantitiesBilled,
  });
  const mixedNotes = partials.some((p) => p.grossTotalCents === 0);
  if (own.state === "FULL" || (others.length === 0 && !mixedNotes)) return { ...own, viaChain: others };
  const billedPermille = allQuantitiesBilled ? 1000 : Math.max(own.billedPermille, usage.billedPermille);
  return {
    ...own,
    state: billedPermille >= 1000 ? "FULL" : billedPermille > 0 ? "PARTIAL" : own.state,
    billedPermille,
    invoiceIds: [...new Set([...own.invoiceIds, ...others.flatMap((o) => o.invoices.map((i) => i.id))])],
    viaChain: others,
  };
}

/** Abrechnungsstand EINES Angebots/einer AB; ein unbekannter Beleg gilt als nicht abgerechnet. */
export async function billingStateFor(orgId: string, type: "QUOTE", id: string): Promise<BillingStateResult> {
  DocRefType.parse(type);
  const [chain] = await loadQuoteChains(dbInternal, orgId, [id]);
  return (chain && stateInChain(chain, id)) ?? { state: "NONE", invoiceIds: [], billedPermille: 0, downpaymentGrossCents: 0, hasActiveFinal: false, viaChain: [] };
}

export interface BillingStateIndex {
  /** Enthaelt NUR Belege mit Stand PARTIAL oder FULL. Aufrufer lesen daher immer ueber
   *  `states.get(id) ?? "NONE"` (ein fehlender Eintrag bedeutet "NONE", nicht "unbekannt"). */
  states: Map<string, BillingState>;
}

/**
 * Abrechnungsstand ALLER Angebote/ABs einer Organisation in konstant vielen Abfragen
 * (Phase 13a, Task 5) — speist Tab-Zaehler, Tab-Filter (`id: { in }`) und den Zeilen-Chip.
 * Teilt sich mit dem Einzelpfad oben die Regel (`deriveBillingState`); je Anfrage ueber
 * React `cache()` memoisiert (Muster: src/domain/settings/brand.ts), damit Zaehler,
 * Filter und Zeilen denselben Index sehen.
 *
 * Phase 17c, Task 5: keine Obergrenze mehr — alle Relationen werden gelesen, alle Abfragen
 * mit Id-Listen laufen in Bloecken (`src/lib/id-filter.ts`), jede org-gescoped.
 */
export const billingStateIndex = cache(async (orgId: string): Promise<BillingStateIndex> => {
  const states = new Map<string, BillingState>();
  for (const chain of await loadQuoteChains(dbInternal, orgId, null)) {
    for (const doc of chain) {
      const state = stateInChain(chain, doc.id)?.state ?? "NONE";
      if (state !== "NONE") states.set(doc.id, state);
    }
  }
  return { states };
});

/** Angebots-Ids eines abgeleiteten Abrechnungsstand-Tabs der Liste (`status=billed` -> FULL,
 *  `status=partially-billed` -> PARTIAL). Speist `listQuotes(..., { ids })` und die Tab-Zaehler. */
export async function billingFilterIds(orgId: string, status: "billed" | "partially-billed"): Promise<string[]> {
  const wanted: BillingState = status === "billed" ? "FULL" : "PARTIAL";
  const index = await billingStateIndex(orgId);
  const ids: string[] = [];
  for (const [quoteId, state] of index.states) if (state === wanted) ids.push(quoteId);
  return ids;
}
