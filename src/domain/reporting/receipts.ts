/**
 * Eingangsbelege als Zahlen für Auswertungen (Finanzübersicht, Ausgaben je Lieferant und Kategorie, Planung, Kontaktsummen).
 * Rein lesend. Eine Regel für alle: wirksame Kopfdaten (Datei vor Handeingabe), Gutschriften negativ, Fremdwährung mit dem
 * gespeicherten Kurs in Euro; ohne Kurs bleibt die Belegwährung stehen (nie zu Euro addieren).
 */
import type { z } from "zod";
import { dbInternal } from "@/lib/db";
import { berlinDateKey, berlinParts } from "@/lib/berlin-time";
import { chunkIds } from "@/lib/id-filter";
import { incomingManualSchema } from "@/schemas/incoming";
import { incomingFxOf } from "@/domain/accounting/incoming/fx-amounts";
import { toEurCents } from "@/domain/fx/convert";

export const RECEIPT_SELECT = {
  id: true, status: true, originalFileName: true, docType: true, typeCode: true, duplicateOfId: true, receivedAt: true, issueDate: true, currency: true,
  netCents: true, taxCents: true, grossCents: true, supplierName: true, manualJson: true, bookedEntryId: true,
  supplierContactId: true, costCenterId: true, fxCurrency: true, fxRateMicros: true, fxRateDate: true, fxRateSource: true,
} as const;

export interface ReceiptRow {
  id: string;
  status: string;
  originalFileName: string;
  docType: string;
  typeCode: string | null;
  duplicateOfId: string | null;
  receivedAt: Date;
  issueDate: Date | null;
  currency: string | null;
  netCents: number | null;
  taxCents: number | null;
  grossCents: number | null;
  supplierName: string | null;
  manualJson: string | null;
  bookedEntryId: string | null;
  supplierContactId: string | null;
  costCenterId: string | null;
  fxCurrency: string | null;
  fxRateMicros: number | null;
  fxRateDate: Date | null;
  fxRateSource: string | null;
}

export interface Receipt {
  row: ReceiptRow;
  day: { year: number; month: number } | null;
  /** Berliner Belegtag JJJJ-MM-TT. */
  dayKey: string | null;
  currency: string | null;
  grossCents: number | null;
  taxCents: number | null;
  supplier: string | null;
}

function manualOf(json: string | null): z.infer<typeof incomingManualSchema> | null {
  if (json === null) return null;
  try {
    const r = incomingManualSchema.safeParse(JSON.parse(json));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** Wirksame Kopfdaten (Datei vor Handeingabe, wie `effectiveHeader`), Gutschriften negativ, mit gespeichertem Kurs in Euro. */
export function readReceipt(row: ReceiptRow): Receipt {
  const m = manualOf(row.manualJson);
  const issue = row.issueDate ?? (m ? new Date(`${m.issueDate}T00:00:00.000Z`) : null);
  const grossRaw = row.grossCents ?? m?.grossCents ?? null;
  // Steuer nur aus derselben Quelle wie das Brutto; sonst passt der Anteil nicht zum Betrag.
  const taxRaw = row.grossCents !== null ? (row.taxCents ?? (row.netCents !== null ? row.grossCents - row.netCents : (m?.taxCents ?? null))) : (m?.taxCents ?? (m?.netCents !== undefined && grossRaw !== null ? grossRaw - m.netCents : null));
  const credit = row.docType === "CREDIT_NOTE" || row.typeCode === "381";
  const sign = (v: number | null): number | null => (v === null ? null : credit ? (v === 0 ? 0 : -Math.abs(v)) : v);
  const parts = issue === null ? null : berlinParts(issue);
  const currency = row.currency ?? m?.currency ?? null;
  const fx = incomingFxOf(row, currency, grossRaw);
  const eur = (v: number | null): number | null => (v === null || fx === null ? v : toEurCents(v, fx.rateMicros));
  return {
    row,
    day: parts === null ? null : { year: parts.year, month: parts.month },
    dayKey: issue === null ? null : berlinDateKey(issue),
    currency: fx === null ? currency : "EUR",
    grossCents: sign(eur(grossRaw)),
    taxCents: sign(eur(taxRaw)),
    supplier: (row.supplierName ?? m?.supplierName ?? "").trim() || null,
  };
}

/** Zählt der Beleg als Ausgabe? Ohne Dubletten und ohne Dokumente, die keine Rechnung sind (Abgelehntes lädt niemand). */
export function countsAsExpense(r: Receipt): boolean {
  return r.row.duplicateOfId === null && r.row.docType !== "OTHER" && r.row.status !== "REJECTED";
}

/** Ausgabe netto; ohne Vorsteuer (Kleinunternehmer, Eigenbeleg, keine Steuerangabe) zählt das Brutto. */
export function receiptNetCents(r: Receipt, smallBusiness: boolean): number {
  const inputVat = smallBusiness || r.row.docType === "OWN_RECEIPT" ? 0 : (r.taxCents ?? 0);
  return (r.grossCents ?? 0) - inputVat;
}

export interface ReceiptRange {
  /** Erster und letzter Belegtag, JJJJ-MM-TT, beide einschließlich. */
  fromDay: string;
  toDay: string;
}

export interface LoadedReceipts {
  /** Zählbare Belege im Zeitraum mit Datum, Betrag und Währung. */
  receipts: Receipt[];
  /** Belege ohne Datum oder Betrag (gehören zu keinem Zeitraum und fehlen in jeder Summe). */
  withoutData: number;
}

/** Zählbare Belege; ohne `range` alle, mit `contactIds` nur diese Lieferanten. */
export async function loadReceipts(orgId: string, range: ReceiptRange | null, contactIds?: readonly string[]): Promise<LoadedReceipts> {
  const base = { orgId, status: { not: "REJECTED" }, duplicateOfId: null, docType: { not: "OTHER" } };
  // Ein Tag Reserve je Seite: Belegdaten liegen als UTC- oder Berliner Mitternacht vor; genau entscheidet `dayKey`.
  const issued = range === null ? {} : {
    OR: [
      { issueDate: { gte: new Date(Date.parse(range.fromDay) - 86_400_000), lt: new Date(Date.parse(range.toDay) + 2 * 86_400_000) } },
      { issueDate: null },
    ],
  };
  const where = { ...base, ...issued };
  const rows =
    contactIds === undefined
      ? await dbInternal.incomingInvoice.findMany({ where, select: RECEIPT_SELECT })
      : (await Promise.all(chunkIds(contactIds).map((ids) => dbInternal.incomingInvoice.findMany({ where: { ...where, supplierContactId: { in: ids } }, select: RECEIPT_SELECT })))).flat();
  let withoutData = 0;
  const receipts: Receipt[] = [];
  for (const row of rows) {
    const r = readReceipt(row);
    if (r.dayKey === null || r.grossCents === null || r.currency === null) {
      withoutData++;
      continue;
    }
    if (range !== null && (r.dayKey < range.fromDay || r.dayKey > range.toDay)) continue;
    receipts.push(r);
  }
  return { receipts, withoutData };
}

export interface SupplierRef {
  /** Kontakt-Id oder "name:..." (Beleg ohne zugeordneten Kontakt) oder "none". */
  key: string;
  contactId: string | null;
  name: string;
}

export const NO_SUPPLIER = "Ohne Lieferant";

/**
 * Lieferant je Beleg: zugeordneter Kontakt, sonst der Name auf dem Beleg (Schreibweise ohne Satzzeichen und Großschreibung).
 * Belege ohne Kontakt bleiben eine eigene Gruppe: ein gleicher Name ist kein Beweis für denselben Lieferanten.
 */
export async function supplierResolver(orgId: string, contactIds: ReadonlyArray<string | null>): Promise<(contactId: string | null, name: string | null) => SupplierRef> {
  const ids = [...new Set(contactIds.flatMap((id) => (id === null ? [] : [id])))];
  const contacts = (await Promise.all(chunkIds(ids).map((c) => dbInternal.customer.findMany({ where: { orgId, id: { in: c } }, select: { id: true, name: true } })))).flat();
  const byId = new Map(contacts.map((c) => [c.id, c.name]));
  return (contactId, rawName) => {
    const known = contactId === null ? undefined : byId.get(contactId);
    if (contactId !== null && known !== undefined) return { key: contactId, contactId, name: known };
    const name = (rawName ?? "").trim();
    if (name === "") return { key: "none", contactId: null, name: NO_SUPPLIER };
    const plain = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    return { key: `name:${plain || name}`, contactId: null, name };
  };
}
