/**
 * Serialisierer der Einnahmen ohne eigene Rechnung (`/api/v1/Income`). Geld nur als Integer-Cent in Euro, Tage als reines
 * Datum (Berliner Kalendertag), Zeitstempel ISO 8601. Dateipfade und Verwendungszwecke kommen nie vor.
 */
import "../openapi-zod-init"; // MUSS vor jedem z.object()-Aufruf hier stehen
import { z } from "zod";
import { iso } from "./common";
import { berlinDateKey } from "@/lib/berlin-time";
import { INCOME_KINDS, INCOME_PAYMENT_METHODS, INCOME_TAX_SCHEMES } from "@/domain/income/types";
import type { IncomeConflict } from "@/domain/income/duplicates";
import type { IncomeDetail, IncomeListItem } from "@/domain/income/read";

const cents = z.number().int();
const day = z.string().nullable().describe("JJJJ-MM-TT");
const states = z.enum(["DRAFT", "DISCARDED", "PAID", "PARTIAL", "OVERDUE", "OPEN", "SETTLED"]).describe("DRAFT = zu prüfen, SETTLED = Korrektur (mindert den offenen Betrag des Originals)");
const kinds = z.enum(INCOME_KINDS).describe("INVOICE = Rechnung aus einem anderen Programm, CREDIT_NOTE = Korrektur dazu, MARKETPLACE, REFUND, INTEREST, GRANT, OTHER");

const toDay = (d: Date | null): string | null => (d === null ? null : berlinDateKey(d));

export const incomeListItemSchema = z.object({
  id: z.string(),
  objectName: z.literal("Income"),
  kind: kinds,
  state: states,
  number: z.string().nullable().describe("Fremde Rechnungsnummer; der eigene Nummernkreis bleibt unberührt"),
  partner: z.string().nullable(),
  description: z.string().nullable(),
  issueDate: day,
  dueDate: day,
  grossCents: cents.describe("Korrekturen negativ"),
  openCents: cents,
  hasFile: z.boolean(),
});

export function serializeIncomeListItem(r: IncomeListItem) {
  return { id: r.id, objectName: "Income" as const, kind: r.kind, state: r.state, number: r.number, partner: r.partner, description: r.description, issueDate: toDay(r.issueDate), dueDate: toDay(r.dueDate), grossCents: r.grossCents, openCents: r.openCents, hasFile: r.hasFile };
}

export const incomeDetailSchema = z.object({
  id: z.string(),
  objectName: z.literal("Income"),
  kind: kinds,
  state: states,
  number: z.string().nullable(),
  issueDate: day,
  deliveryDate: day,
  deliveryEnd: day,
  dueDate: day,
  customerId: z.string().nullable(),
  buyerName: z.string().nullable(),
  buyerVatId: z.string().nullable(),
  buyerCountry: z.string().nullable().describe("Land des Käufers (ISO 3166-1 alpha-2)"),
  ossKind: z.enum(["SERVICE", "GOODS"]).nullable().describe("Umsatz im One-Stop-Shop mit der Steuer des Käuferlands; null = deutsche Regeln"),
  taxScheme: z.enum(INCOME_TAX_SCHEMES).nullable().describe("Steuerfall wie bei Rechnungen; NONE = Ertrag ohne Umsatzsteuer"),
  lines: z.array(z.object({ taxCategory: z.string(), taxRate: z.number(), netCents: cents, taxCents: cents })),
  netCents: cents,
  taxCents: cents,
  grossCents: cents.describe("Immer positiv; das Vorzeichen folgt aus der Art"),
  openCents: cents,
  description: z.string().nullable(),
  note: z.string().nullable(),
  correctsId: z.string().nullable(),
  costCenterId: z.string().nullable().describe("Kostenstelle; Ids unter /api/v1/CostCenter"),
  correctionIds: z.array(z.string()),
  file: z.object({ fileName: z.string().nullable(), mime: z.string().nullable(), size: z.number().int().nullable(), sha256: z.string() }).nullable(),
  payments: z.array(
    z.object({ id: z.string(), amountCents: cents, skontoCents: cents, paidAt: z.string(), method: z.enum(INCOME_PAYMENT_METHODS), reversesPaymentId: z.string().nullable(), reversed: z.boolean(), bankTransactionId: z.string().nullable() }),
  ),
  posting: z.object({ status: z.string(), reasonCode: z.string().nullable(), journalEntryId: z.string().nullable() }).nullable().describe("Stand in der Buchhaltung; null ohne Buchhaltung"),
  hints: z.array(z.string()).describe("Hinweise der Auslese, z. B. OWN_IS_BUYER"),
  conflicts: z.array(z.object({ level: z.enum(["BLOCK", "WARN"]), source: z.enum(["OWN_INVOICE", "INCOME"]), id: z.string(), message: z.string() })).describe("Mögliche Dubletten (nur Entwurf); BLOCK ist nicht buchbar, WARN nur mit acknowledgeDuplicate"),
  confirmedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export function serializeIncome(i: IncomeDetail, conflicts: IncomeConflict[]) {
  return {
    id: i.id, objectName: "Income" as const, kind: i.kind, state: i.state, number: i.number, issueDate: toDay(i.issueDate), deliveryDate: toDay(i.deliveryDate), deliveryEnd: toDay(i.deliveryEnd), dueDate: toDay(i.dueDate),
    customerId: i.customerId, buyerName: i.buyerName, buyerVatId: i.buyerVatId, buyerCountry: i.buyerCountry, ossKind: i.ossKind === "GOODS" || i.ossKind === "SERVICE" ? i.ossKind : null, taxScheme: i.taxScheme,
    lines: i.lines.map((l) => ({ taxCategory: l.taxCategory, taxRate: l.taxRate, netCents: l.netCents, taxCents: l.taxCents })),
    netCents: i.netCents, taxCents: i.taxCents, grossCents: i.grossCents, openCents: i.openCents, description: i.description, note: i.note, correctsId: i.correctsId, costCenterId: i.costCenterId,
    correctionIds: i.corrections.filter((c) => c.status === "CONFIRMED").map((c) => c.id),
    file: i.originalSha256 === null ? null : { fileName: i.originalFileName, mime: i.originalMime, size: i.originalSize, sha256: i.originalSha256 },
    payments: i.payments.map((p) => ({
      id: p.id, amountCents: p.amountCents, skontoCents: p.skontoCents, paidAt: berlinDateKey(p.paidAt), method: p.method, reversesPaymentId: p.reversesPaymentId, reversed: p.reversedBy !== null,
      bankTransactionId: p.bankAssignment?.transactionId ?? null,
    })),
    posting: i.posting,
    hints: i.suggestion?.hints ?? [],
    conflicts: conflicts.map((c) => ({ level: c.level, source: c.source, id: c.id, message: c.message })),
    confirmedAt: iso(i.confirmedAt), createdAt: iso(i.createdAt), updatedAt: iso(i.updatedAt),
  };
}
