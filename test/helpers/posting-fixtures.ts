/**
 * Fixtures fuer Buchungslauf-Tests: Firma mit eingerichteter und eingeschalteter Buchhaltung (echte Dienste),
 * Kunde, eigene Nummernpraefixe (Belegnummern sind global eindeutig), Rechnungen und Zahlungen. Fiktive Daten.
 */
import { randomUUID } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { recordPayment } from "@/domain/invoice/payment";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { updateNumberRange } from "@/domain/numbering/ranges";
import { confirmDatevMapping } from "@/domain/export/datev/settings";
import { listDatevMapping, saveDatevMapping } from "@/domain/export/datev/mapping";
import type { CreateInvoiceInput } from "@/schemas";
import type { AccountingChart, AccountingTaxation } from "@/schemas/accounting";
import { setupAccountingOrg } from "./accounting";

export interface PostingTestOrg {
  orgId: string;
  customerId: string;
  importId: string;
}

let seq = 0;

export async function mkPostingOrg(opts: { year: number; taxation?: AccountingTaxation; enabled?: boolean; name?: string; start?: string; chart?: AccountingChart }): Promise<PostingTestOrg> {
  seq += 1;
  const tag = `${randomUUID().slice(0, 4).toUpperCase()}${seq}`;
  const o = await setupAccountingOrg({ year: opts.year, taxation: opts.taxation ?? "SOLL", enabled: opts.enabled ?? true, name: opts.name ?? `Buchungslauf ${tag}`, ...(opts.start ? { start: opts.start } : {}), ...(opts.chart ? { chart: opts.chart } : {}) });
  await dbInternal.organization.update({ where: { id: o.orgId }, data: { vatId: "DE123456789", taxNumber: "33/123/45678" }, select: { id: true } });
  await ensureOrgMasterdata(dbInternal, o.orgId);
  const customer = await dbInternal.customer.create({
    data: { orgId: o.orgId, name: "Kunde AG", addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" },
    select: { id: true },
  });
  const at = new Date(Date.UTC(opts.year, 0, 2, 10));
  for (const type of ["INVOICE", "CREDIT_NOTE"] as const) {
    const prefix = `${type === "INVOICE" ? "PR" : "PG"}${tag}-`;
    await updateNumberRange(o.orgId, type, { pattern: "{PREFIX}{YYYY}-{SEQ}", prefix, seqPadding: 4, yearlyReset: false, nextValue: 1 }, "test", at);
  }
  const imp = await dbInternal.bankStatementImport.create({
    data: { orgId: o.orgId, fileSha256: randomUUID(), format: "CAMT053", schemaVersion: "camt.053.001.08", entryCount: 0, importedCount: 0, duplicateCount: 0, skippedCount: 0, createdBy: "test" },
    select: { id: true },
  });
  return { orgId: o.orgId, customerId: customer.id, importId: imp.id };
}

export function invoiceInput(o: PostingTestOrg, issue: Date, opts: { netCents?: number; taxRate?: number; skonto?: boolean } = {}): CreateInvoiceInput {
  return {
    customerId: o.customerId, type: "INVOICE", taxScheme: "REGULAR", currency: "EUR",
    documentDiscountPermille: 0, documentDiscountCents: 0, documentChargePermille: 0, documentChargeCents: 0,
    ...(opts.skonto ? { skonto1Permille: 20, skonto1Days: 10 } : {}),
    issueDate: issue, deliveryDate: issue,
    lines: [{ description: "Beratung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: opts.netCents ?? 10000, taxRate: opts.taxRate ?? 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
  } as CreateInvoiceInput;
}

export async function mkPostingInvoice(o: PostingTestOrg, issue: Date, opts: { netCents?: number; taxRate?: number; skonto?: boolean } = {}): Promise<{ id: string; grossCents: number; number: string }> {
  const draft = await createDraftInvoice(o.orgId, invoiceInput(o, issue, opts), { now: issue });
  const fin = await finalizeInvoice(draft.id, { now: issue, actor: "tester" });
  return { id: fin.id, grossCents: fin.grossTotalCents, number: fin.number ?? "" };
}

export async function pay(o: PostingTestOrg, invoiceId: string, amountCents: number, paidAt: Date, opts: { applySkonto?: boolean } = {}) {
  return recordPayment(
    invoiceId,
    { amountCents, paidAt, method: "TRANSFER", isSkonto: false, applySkonto: opts.applySkonto ?? false },
    { now: paidAt, orgId: o.orgId, actor: "tester" },
  );
}

/** Ersetzt das Konto einer Zuordnungszeile (null = Zeile entfernen); `confirm` bestaetigt danach neu. */
export async function changeMapping(orgId: string, kind: string, key: string, account: number | null, confirm: boolean): Promise<void> {
  const rows = (await listDatevMapping(orgId)).map((r) => ({ kind: r.kind, key: r.key, account: r.account, buKey: r.buKey }));
  const rest = rows.filter((r) => !(r.kind === kind && r.key === key));
  const old = rows.find((r) => r.kind === kind && r.key === key);
  const next = account === null ? rest : [...rest, { kind, key, account, buKey: old?.buKey ?? null }];
  await saveDatevMapping(orgId, next, "test");
  if (confirm) await confirmDatevMapping(orgId, "Zuordnung neu geprüft", "test");
}

export const tasksOf = (orgId: string) =>
  dbInternal.postingTask.findMany({
    where: { orgId },
    select: { id: true, origin: true, originId: true, status: true, reasonCode: true, reasonText: true, attempts: true, journalEntryId: true, createdBy: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });

export const taskFor = (orgId: string, origin: "INVOICE" | "PAYMENT", originId: string) =>
  dbInternal.postingTask.findUnique({
    where: { orgId_origin_originId: { orgId, origin, originId } },
    select: { id: true, status: true, reasonCode: true, reasonText: true, attempts: true, journalEntryId: true },
  });

/** Aktive Buchungen einer Herkunft samt Zeilen. */
export const entriesFor = (orgId: string, origin: string, originId: string) =>
  dbInternal.journalEntry.findMany({
    where: { orgId, origin, originId },
    select: {
      id: true, origin: true, originId: true, reversesEntryId: true, bookingDate: true, actor: true,
      lines: { select: { accountNumber: true, side: true, amountCents: true, vatKz: true, vatBaseCents: true, settlesEntryId: true }, orderBy: { lineNo: "asc" } },
    },
    orderBy: { seq: "asc" },
  });

export const journalCount = (orgId: string) => dbInternal.journalEntry.count({ where: { orgId } });

/** Unveraenderte Fakturierung: Rechnungen und Zahlungen der Firma als vergleichbarer Schnappschuss. */
export async function billingSnapshot(orgId: string): Promise<string> {
  const invoices = await dbInternal.invoice.findMany({
    where: { orgId },
    select: { id: true, number: true, status: true, paidAmountCents: true, grossTotalCents: true, issueDate: true, updatedAt: true },
    orderBy: { id: "asc" },
  });
  const payments = await dbInternal.payment.findMany({
    where: { invoice: { orgId } },
    select: { id: true, amountCents: true, kind: true, method: true, paidAt: true },
    orderBy: { id: "asc" },
  });
  return JSON.stringify({ invoices, payments });
}
