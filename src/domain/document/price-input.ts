/**
 * Preis-Eingabe der API (Phase 18f, Task 6): Sub-Cent- und Bruttopreise in REST und MCP.
 *
 * `resolvePriceInput` laeuft VOR dem bestehenden Zod-Schema und der Domainfunktion und bringt jede
 * Positionszeile in die Netto-Form (`unitNetPriceCents` + optional `unitNetPriceMilliCents`).
 * Bruttopreise (`unitGrossPriceCents` / `lineGrossCents`) werden je Steuersatz nach
 * EN 16931 BR-CO-17 umgerechnet (`resolveGrossLines`); eine verbleibende Abweichung (max. 1 Cent
 * je Steuersatz) wird als `grossDeviationCents` ausgewiesen und bei normalen Rechnungen (`roundingAllowedFor`) als Rundungsbetrag
 * BT-114 ausgeglichen (Betreiber-Entscheidung 2026-12-19; EN 16931 BT-114/BT-115, BR-CO-16:
 * Zahlbetrag = Gesamtbetrag brutto − bereits gezahlt + Rundungsbetrag), sodass der Zahlbetrag dem
 * Bruttoziel entspricht (`grossRoundingCents`). Freistehende Gutschriften, Abschlags-/Teil-/Schlussrechnungen,
 * Angebote und Auftragsbestaetigungen kennen keinen Rundungsbetrag; dort bleibt die Abweichung nur ausgewiesen.
 * Ohne `lines` (Teil-Update) und fuer reine Nettozeilen bleibt der Body unveraendert.
 */
import { z } from "zod";
import { MAX_UNIT_PRICE_MILLI_CENTS, formatCents, milliCentsToCents, normalizeMilli } from "@/lib/money";
import { resolveGrossLines } from "@/lib/pricing/gross";
import { defaultCategoryForScheme } from "@/lib/tax";
import { formatTaxRate } from "@/lib/tax-rate";
import { roundingAllowedFor, roundingWithinLimit } from "@/domain/invoice/amounts";
import {
  TaxCategory,
  TaxScheme,
  documentObjectSchema,
  atomicPaymentSchema,
  documentClearableFields,
  invoiceClearableFields,
  invoiceHeaderFields,
  invoiceLineBaseShape,
  invoiceUpdateLineExtra,
} from "@/schemas";

/** Preisfelder einer API-Zeile (Netto in Cent/Milli-Cent oder Brutto je Einheit/Zeile). */
export const apiLinePriceFields = {
  unitNetPriceCents: z.number().int().optional().describe("Nettoeinzelpreis in Cent"),
  unitNetPriceMilliCents: z
    .number()
    .int()
    .min(0)
    .max(MAX_UNIT_PRICE_MILLI_CENTS)
    .nullable()
    .optional()
    .describe("Nettoeinzelpreis in tausendstel Cent (0,002 EUR = 200); fuehrend, unitNetPriceCents ist dessen Rundung"),
  unitGrossPriceCents: z.number().int().min(0).optional().describe("Bruttoeinzelpreis in Cent; wird je Steuersatz in Netto umgerechnet (nicht mit Rabatten)"),
  lineGrossCents: z.number().int().min(0).optional().describe("Bruttozeilenbetrag in Cent; hat Vorrang vor Menge x Bruttoeinzelpreis (nicht mit Rabatten)"),
};

const apiLineDocSchema = z.object({
  ...invoiceLineBaseShape,
  taxCategory: TaxCategory.optional(),
  ...apiLinePriceFields,
});

const finalizeDocFields = {
  finalize: z.boolean().default(false),
  payment: atomicPaymentSchema.optional(),
};

/** Nur fuer Spec/OpenAPI: Body von POST /api/v1/Invoice mit den Preisfeldern der Zeilen. */
export const apiInvoiceBodyDocSchema = z.object({
  ...invoiceHeaderFields,
  lines: z.array(apiLineDocSchema).min(1),
  ...finalizeDocFields,
});

/** Nur fuer Spec/OpenAPI: Body von PATCH /api/v1/Invoice/{id}. */
export const apiInvoiceUpdateBodyDocSchema = z
  .object({ ...invoiceHeaderFields, lines: z.array(apiLineDocSchema.extend(invoiceUpdateLineExtra)).min(1).optional() })
  .partial()
  // Wie updateInvoiceSchema: "nicht gesetzt = unveraendert", keine Defaults beim Teil-Update.
  .extend({
    taxScheme: TaxScheme.optional(),
    documentChargePermille: z.number().int().min(0).max(1000).optional(),
    documentChargeCents: z.number().int().nonnegative().optional(),
    ...invoiceClearableFields,
  })
  .omit({ type: true });

/** Nur fuer Spec/OpenAPI: Body von POST /api/v1/Quote bzw. OrderConfirmation. */
export const apiDocumentBodyDocSchema = documentObjectSchema.extend({ lines: z.array(apiLineDocSchema).min(1) });

/** Nur fuer Spec/OpenAPI: Body von PATCH /api/v1/Quote/{id} bzw. OrderConfirmation/{id}. */
export const apiDocumentUpdateBodyDocSchema = documentObjectSchema
  .omit({ kind: true })
  .partial()
  .extend({
    taxScheme: TaxScheme.optional(),
    documentChargePermille: z.number().int().min(0).max(1000).optional(),
    documentChargeCents: z.number().int().nonnegative().optional(),
    ...documentClearableFields,
    lines: z.array(apiLineDocSchema).min(1).optional(),
  });

/** Brutto-Ausweis je Steuersatz (Vorhersage aus der Umrechnung). */
export interface GrossGroupView {
  taxCategory: string;
  taxRate: number;
  targetGrossCents: number;
  grossCents: number;
  deviationCents: number;
  exact: boolean;
}

export interface PriceInputResult {
  body: unknown;
  mode: "NET" | "GROSS";
  grossTargetCents: number | null;
  predictedDeviationCents: number | null;
  /** Nur im Brutto-Modus: Umrechnung je Steuersatz. */
  groups: GrossGroupView[];
  /** Hatte der Aufrufer Belegrabattfelder gesetzt (auch 0)? Relevant fuer PATCH mit gespeichertem Rabatt. */
  discountExplicit: boolean;
  /** Hatte der Aufrufer Belegaufschlagfelder gesetzt (auch 0)? Relevant fuer PATCH mit gespeichertem Aufschlag. */
  chargeExplicit: boolean;
}

export type GrossErrorCode = "GROSS_DEVIATION" | "GROSS_DEVIATION_TOO_LARGE" | "GROSS_DISCOUNT_CONFLICT";

/** Fehler der Bruttoeingabe (HTTP 400): Zahlung passt nicht zum Brutto, Abweichung zu gross oder Belegrabatt im Weg. */
export class GrossDeviationError extends Error {
  constructor(
    message: string,
    public readonly code: GrossErrorCode = "GROSS_DEVIATION",
  ) {
    super(message);
    this.name = "GrossDeviationError";
  }
}

/** Hinweis in Antwort/Warnungen bei Bruttoeingabe: der Standardrabatt des Kunden greift nicht. */
export const GROSS_DISCOUNT_NOTICE = "Bruttopreise: Belegrabatt ist 0; ein Standardrabatt des Kunden wird nicht angewendet.";

/**
 * PATCH mit Bruttozeilen auf einen Entwurf mit gespeichertem Belegrabatt: ablehnen (das Brutto
 * waere sonst um den Rabatt falsch). Ein ausdruecklich gesetzter Rabatt 0 im Body hebt ihn auf.
 */
export function assertGrossPatchDiscount(
  priced: PriceInputResult,
  stored: { documentDiscountPermille: number; documentDiscountCents: number; documentChargePermille?: number; documentChargeCents?: number },
): void {
  if (priced.mode !== "GROSS") return;
  if (!priced.discountExplicit && (stored.documentDiscountPermille !== 0 || stored.documentDiscountCents !== 0)) {
    throw new GrossDeviationError(
      "Bruttopreise sind nicht mit einem Belegrabatt kombinierbar; der Entwurf hat einen Belegrabatt. Belegrabatt mit documentDiscountPermille/documentDiscountCents = 0 entfernen oder Nettopreise verwenden.",
      "GROSS_DISCOUNT_CONFLICT",
    );
  }
  if (!priced.chargeExplicit && ((stored.documentChargePermille ?? 0) !== 0 || (stored.documentChargeCents ?? 0) !== 0)) {
    throw new GrossDeviationError(
      "Bruttopreise sind nicht mit einem Belegaufschlag kombinierbar; der Entwurf hat einen Belegaufschlag. Belegaufschlag mit documentChargePermille/documentChargeCents = 0 entfernen oder Nettopreise verwenden.",
      "GROSS_DISCOUNT_CONFLICT",
    );
  }
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const present = (v: unknown): boolean => v !== undefined && v !== null;
const nonZero = (v: unknown): boolean => typeof v === "number" && v !== 0;
const without = (r: Rec, keys: string[]): Rec => Object.fromEntries(Object.entries(r).filter(([k]) => !keys.includes(k)));
const ONE_FORM = "Genau eine Preisangabe je Position (Netto in Cent/tausendstel Cent, Bruttoeinzelpreis oder Bruttozeilenbetrag).";

export function resolvePriceInput(raw: unknown): PriceInputResult {
  const passthrough: PriceInputResult = { body: raw, mode: "NET", grossTargetCents: null, predictedDeviationCents: null, groups: [], discountExplicit: false, chargeExplicit: false };
  if (!isRec(raw) || !Array.isArray(raw.lines)) return passthrough;
  const rawLines: unknown[] = raw.lines;

  const issues: z.core.$ZodIssue[] = [];
  const add = (path: (string | number)[], message: string): void => {
    issues.push({ code: "custom", path, message } as z.core.$ZodIssue);
  };

  const out: unknown[] = rawLines.slice();
  const grossIdx: number[] = [];
  const netIdx: number[] = [];
  const noPriceIdx: number[] = [];

  rawLines.forEach((l, i) => {
    if (!isRec(l)) return;
    if (l.lineType !== undefined && l.lineType !== "ITEM") return;
    const picked: Rec = {};
    for (const k of Object.keys(apiLinePriceFields)) if (l[k] !== undefined) picked[k] = l[k];
    const parsed = z.object(apiLinePriceFields).safeParse(picked);
    if (!parsed.success) {
      for (const is of parsed.error.issues) add(["lines", i, ...is.path.map((p) => (typeof p === "symbol" ? String(p) : p))], is.message);
      return;
    }
    const hasCent = present(l.unitNetPriceCents);
    const hasMilli = present(l.unitNetPriceMilliCents);
    const hasUnitGross = present(l.unitGrossPriceCents);
    const hasLineGross = present(l.lineGrossCents);
    const net = hasCent || hasMilli;
    const gross = hasUnitGross || hasLineGross;
    if (net && gross) {
      add(["lines", i, hasUnitGross ? "unitGrossPriceCents" : "lineGrossCents"], ONE_FORM);
      return;
    }
    if (hasUnitGross && hasLineGross) {
      add(["lines", i, "lineGrossCents"], ONE_FORM);
      return;
    }
    if (gross) {
      grossIdx.push(i);
      return;
    }
    if (!net) {
      noPriceIdx.push(i);
      return;
    }
    netIdx.push(i);
    if (hasMilli) {
      const milli = l.unitNetPriceMilliCents as number;
      const cents = milliCentsToCents(milli);
      if (hasCent && l.unitNetPriceCents !== cents) {
        add(["lines", i, "unitNetPriceCents"], `Einzelpreis in Cent muss ${cents} sein (Rundung des Preises in tausendstel Cent).`);
        return;
      }
      const rest = without(l, ["unitNetPriceMilliCents"]);
      const normalized = normalizeMilli(milli);
      out[i] = { ...rest, unitNetPriceCents: cents, ...(normalized !== null ? { unitNetPriceMilliCents: normalized } : {}) };
    }
  });

  if (grossIdx.length > 0) {
    for (const i of [...netIdx, ...noPriceIdx]) {
      add(["lines", i], "Bruttozeilen nicht mit Nettozeilen mischen: alle Positionen brauchen dieselbe Preisart.");
    }
    for (const f of ["documentDiscountPermille", "documentDiscountCents", "documentChargePermille", "documentChargeCents"]) {
      if (nonZero(raw[f])) add([f], "Bruttopreise sind nicht mit Belegrabatt oder -aufschlag kombinierbar.");
    }
    const scheme = typeof raw.taxScheme === "string" ? raw.taxScheme : "REGULAR";
    const fallbackCategory = defaultCategoryForScheme(scheme);
    const inputs: { quantityMilli: number; taxRate: number; taxCategory: string; unitGrossPriceCents?: number; lineGrossCents?: number }[] = [];
    let valid = true;
    for (const i of grossIdx) {
      const l = rawLines[i] as Rec;
      for (const f of ["discountPermille", "discountCents"]) {
        if (nonZero(l[f])) {
          add(["lines", i, f], "Bruttopreise sind nicht mit Positionsrabatt kombinierbar.");
          valid = false;
        }
      }
      if (typeof l.quantityMilli !== "number" || !Number.isInteger(l.quantityMilli) || l.quantityMilli <= 0) {
        add(["lines", i, "quantityMilli"], "Bei Bruttopreisen muss die Menge groesser als 0 sein.");
        valid = false;
      }
      if (typeof l.taxRate !== "number") {
        add(["lines", i, "taxRate"], "Bei Bruttopreisen ist der Steuersatz Pflicht.");
        valid = false;
      }
      if (valid) {
        inputs.push({
          quantityMilli: l.quantityMilli as number,
          taxRate: l.taxRate as number,
          taxCategory: typeof l.taxCategory === "string" ? l.taxCategory : fallbackCategory,
          ...(present(l.unitGrossPriceCents) ? { unitGrossPriceCents: l.unitGrossPriceCents as number } : {}),
          ...(present(l.lineGrossCents) ? { lineGrossCents: l.lineGrossCents as number } : {}),
        });
      }
    }
    if (issues.length === 0 && valid) {
      const res = resolveGrossLines(inputs);
      const tooLarge = res.groups.find((g) => Math.abs(g.deviationCents) > 1);
      if (tooLarge) {
        throw new GrossDeviationError(
          `Die Umrechnung der Bruttopreise ist bei dieser Menge nicht exakt (Abweichung ${tooLarge.deviationCents} Cent bei ${formatTaxRate(tooLarge.taxRate)} % Steuer, erlaubt ist hoechstens 1 Cent je Steuersatz). Nettopreis oder Preis in tausendstel Cent verwenden.`,
          "GROSS_DEVIATION_TOO_LARGE",
        );
      }
      grossIdx.forEach((lineIdx, k) => {
        const rest = without(rawLines[lineIdx] as Rec, ["unitGrossPriceCents", "lineGrossCents", "unitNetPriceMilliCents"]);
        const r = res.lines[k];
        out[lineIdx] = {
          ...rest,
          unitNetPriceCents: r.unitNetPriceCents,
          ...(r.unitNetPriceMilliCents !== null ? { unitNetPriceMilliCents: r.unitNetPriceMilliCents } : {}),
        };
      });
      const discountExplicit = raw.documentDiscountPermille !== undefined || raw.documentDiscountCents !== undefined;
      const chargeExplicit = raw.documentChargePermille !== undefined || raw.documentChargeCents !== undefined;
      return {
        // Belegrabatt fest 0 (ausdruecklich, damit der Standardrabatt des Kunden nicht greift).
        body: { ...raw, documentDiscountPermille: 0, documentDiscountCents: 0, lines: out },
        mode: "GROSS",
        grossTargetCents: res.targetGrossCents,
        predictedDeviationCents: res.deviationCents,
        groups: res.groups.map((g) => ({
          taxCategory: g.taxCategory,
          taxRate: g.taxRate,
          targetGrossCents: g.targetGrossCents,
          grossCents: g.resultGrossCents,
          deviationCents: g.deviationCents,
          exact: g.exact,
        })),
        discountExplicit,
        chargeExplicit,
      };
    }
  }

  if (issues.length > 0) throw new z.ZodError(issues);
  return { ...passthrough, body: { ...raw, lines: out } };
}

/**
 * Rundungsbetrag BT-114 einer Rechnung mit Brutto-Eingabe: Zielbrutto minus berechneter Gesamtbetrag
 * (BT-112), damit der Zahlbetrag BT-115 = BT-112 + BT-114 dem Ziel entspricht (EN 16931 BR-CO-16). Die
 * Steuer bleibt je Satz Netto x Satz gerundet (BR-CO-17). Hoechstens 1 Cent je Steuersatz, sonst
 * `GROSS_DEVIATION_TOO_LARGE` (dieselbe Grenze wie `resolvePriceInput`).
 */
export function grossRoundingCents(targetGrossCents: number, totals: { grossTotalCents: number; breakdown: readonly unknown[] }): number {
  const rounding = targetGrossCents - totals.grossTotalCents;
  if (!roundingWithinLimit(rounding, totals.breakdown.length)) {
    throw new GrossDeviationError(
      `Die Umrechnung der Bruttopreise weicht um ${-rounding} Cent vom Bruttozielbetrag ${formatCents(targetGrossCents)} ab; als Rundungsbetrag ist hoechstens 1 Cent je Steuersatz zulaessig. Nettopreis oder Preis in tausendstel Cent verwenden.`,
      "GROSS_DEVIATION_TOO_LARGE",
    );
  }
  return rounding;
}

/** Brutto-Modus: Zielbrutto fuer `createDraftInvoice`/`updateDraftInvoice` (Rundungsbetrag BT-114), sonst undefined. */
export function grossTargetOf(priced: PriceInputResult): number | undefined {
  return priced.mode === "GROSS" && priced.grossTargetCents !== null ? priced.grossTargetCents : undefined;
}

/**
 * Vor jeder Transaktion: Eine Zahlung beim atomaren Anlegen muss dem Zahlbetrag (BT-115, inklusive
 * Rundungsbetrag BT-114) entsprechen, sobald die Umrechnung einen Rundungsbetrag braucht. Der Zahlbetrag
 * ist dann genau das Zielbrutto.
 */
export function assertGrossPayment(priced: PriceInputResult, paymentAmountCents: number | undefined, invoiceType: string): void {
  if (priced.mode !== "GROSS" || paymentAmountCents === undefined) return;
  const target = priced.grossTargetCents ?? 0;
  const deviation = priced.predictedDeviationCents ?? 0;
  if (deviation === 0) return;
  // Ohne Rundungsbetrag (kein normaler Rechnungstyp) ist der Zahlbetrag der tatsaechliche Gesamtbetrag.
  if (!roundingAllowedFor(invoiceType)) {
    if (paymentAmountCents !== target + deviation) {
      throw new GrossDeviationError(
        `Der Gesamtbetrag betraegt ${formatCents(target + deviation)} (Bruttoziel ${formatCents(target)}, ohne Rundungsbetrag bei diesem Belegtyp); ` +
          `die Zahlung ${formatCents(paymentAmountCents)} passt nicht. Zahlung weglassen (voller Betrag) oder ${formatCents(target + deviation)} angeben.`,
      );
    }
    return;
  }
  if (paymentAmountCents !== target) {
    throw new GrossDeviationError(
      `Der Zahlbetrag der Rechnung betraegt ${formatCents(target)} (Gesamtbetrag ${formatCents(target + deviation)} zuzueglich Rundungsbetrag ${formatCents(-deviation)}); ` +
        `die Zahlung ${formatCents(paymentAmountCents)} passt nicht. Zahlung weglassen (voller Betrag) oder ${formatCents(target)} angeben.`,
    );
  }
}

/** Hinweis bei Rundungsbetrag: der Zahlbetrag entspricht dem Bruttoziel. */
export function grossRoundingNotice(roundingCents: number, targetGrossCents: number): string {
  return `Rundungsbetrag (BT-114) ${formatCents(roundingCents)}: Zahlbetrag ${formatCents(targetGrossCents)} entspricht dem Bruttozielbetrag.`;
}

/**
 * Antwortfelder bei Bruttoeingabe: Ziel und tatsaechliche Abweichung `Rechnungsbrutto (BT-112) - Ziel`.
 * Bei Rechnungen gleicht der Rundungsbetrag (`roundingCents`, BT-114) diese Abweichung aus; der Zahlbetrag
 * (`payableTotalCents`) ist dann das Ziel. Angebote/Auftragsbestaetigungen haben keinen Rundungsbetrag.
 * Bei Netto-Eingabe leer (Antwortform unveraendert). Weicht die tatsaechliche Abweichung von der
 * vorhergesagten ab, wird der tatsaechliche Wert ausgewiesen (Log ohne Belegdaten).
 */
export function grossResponseFields(
  priced: PriceInputResult,
  actualGrossCents: number,
  roundingCents = 0,
): { grossTargetCents?: number; grossDeviationCents?: number; grossExact?: boolean; grossByTaxRate?: GrossGroupView[]; grossNotices?: string[] } {
  if (priced.mode !== "GROSS" || priced.grossTargetCents === null) return {};
  const grossDeviationCents = actualGrossCents - priced.grossTargetCents;
  if (grossDeviationCents !== priced.predictedDeviationCents) {
    console.error("[api] Bruttoabweichung weicht von der Vorhersage ab");
  }
  return {
    grossTargetCents: priced.grossTargetCents,
    grossDeviationCents,
    grossExact: grossDeviationCents === 0 && priced.groups.every((g) => g.exact),
    grossByTaxRate: priced.groups,
    grossNotices: roundingCents !== 0 ? [GROSS_DISCOUNT_NOTICE, grossRoundingNotice(roundingCents, priced.grossTargetCents)] : [GROSS_DISCOUNT_NOTICE],
  };
}
