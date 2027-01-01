/**
 * Fixtures fuer Buchungstests der Eingangsseite: Eingangsbeleg (ohne Datei, fiktive Werte), Lieferant, Brutto aus der
 * Kontierung und ein ueber die echten Dienste kontierter und gebuchter Beleg (`bookedIncomingFixture`).
 * Die Firma muss vorher eingerichtet und eingeschaltet sein (`setupAccountingOrg({ enabled: true })`).
 */
import { randomBytes } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { sha256Hex, writeArchiveFile } from "@/lib/archive/storage";
import { computeLineTax, incomingTaxCode, payableOf } from "@/domain/accounting/posting/incoming";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { bookIncomingInvoice } from "@/domain/accounting/incoming/book";
import type { AllocationLineInput, IncomingBookingMode } from "@/schemas/accounting-incoming";

export interface MkIncomingOptions {
  issueDate: Date | null;
  grossCents: number | null;
  /** Ausgewiesene Steuer laut Datei (Standard: unbekannt). */
  taxCents?: number | null;
  currency?: string | null;
  docType?: "INVOICE" | "RECEIPT" | "CREDIT_NOTE" | "OWN_RECEIPT" | "OTHER";
  status?: string;
  number?: string | null;
  supplierName?: string | null;
  supplierVatId?: string | null;
  supplierContactId?: string | null;
  duplicateOfId?: string | null;
  kind?: "EINVOICE" | "HYBRID" | "OTHER";
  manualJson?: string | null;
}

/** Legt einen Eingangsbeleg direkt an (Kopfdaten wie aus einer Datei gelesen). */
export async function mkIncoming(orgId: string, opts: MkIncomingOptions): Promise<string> {
  const sha = randomBytes(32).toString("hex");
  const row = await dbInternal.incomingInvoice.create({
    data: {
      orgId,
      receivedAt: new Date(),
      channel: "UPLOAD",
      originalFileName: "beleg.pdf",
      originalMime: "application/pdf",
      originalSize: 1,
      originalSha256: sha,
      originalPath: `incoming/${sha}.pdf`,
      kind: opts.kind ?? "OTHER",
      docType: opts.docType ?? "INVOICE",
      status: opts.status ?? "NEW",
      number: opts.number === undefined ? `ER-${sha.slice(0, 6)}` : opts.number,
      issueDate: opts.issueDate,
      currency: opts.currency === undefined ? "EUR" : opts.currency,
      grossCents: opts.grossCents,
      payableCents: opts.grossCents,
      taxCents: opts.taxCents ?? null,
      supplierName: opts.supplierName === undefined ? "Lieferant Muster GmbH" : opts.supplierName,
      supplierVatId: opts.supplierVatId ?? null,
      supplierContactId: opts.supplierContactId ?? null,
      duplicateOfId: opts.duplicateOfId ?? null,
      manualJson: opts.manualJson ?? null,
      createdBy: "test",
    },
    select: { id: true },
  });
  return row.id;
}

/** Lieferant als Kontakt der Firma (fiktiv). */
export async function mkSupplier(orgId: string, name = "Lieferant Muster GmbH"): Promise<string> {
  const c = await dbInternal.customer.create({
    data: { orgId, name, addressLine1: "Lieferweg 3", postalCode: "10115", city: "Berlin", type: "BUSINESS" },
    select: { id: true },
  });
  return c.id;
}

/** Belegbrutto, das zur Kontierung passt (Summe der zahlungswirksamen Betraege). */
export function grossOf(lines: readonly AllocationLineInput[]): number {
  return lines.reduce((sum, l) => {
    const code = incomingTaxCode(l.taxCode);
    const tax = computeLineTax(l, code);
    return sum + payableOf({ netCents: l.netCents, taxCents: tax }, code);
  }, 0);
}

/** Kontonummer eines Systemschluessels im Kontenplan der Firma. */
export async function systemAccount(orgId: string, systemKey: string): Promise<number> {
  const a = await dbInternal.ledgerAccount.findFirst({ where: { orgId, systemKey }, select: { number: true } });
  if (!a) throw new Error(`Systemkonto ${systemKey} fehlt`);
  return a.number;
}

export interface BookedIncomingFixtureOptions {
  orgId: string;
  year: number;
  lines: AllocationLineInput[];
  mode: IncomingBookingMode;
  /** Standard: 10.03. des Jahres, 10:00 UTC. */
  issueDate?: Date;
  docType?: "INVOICE" | "RECEIPT" | "CREDIT_NOTE" | "OWN_RECEIPT";
  /** Standard: neuer Lieferant; null = ohne Kontakt. */
  supplierContactId?: string | null;
  /** Bei PAID; Standard: Bankkonto (Systemschluessel BANK). */
  moneyAccountNumber?: number;
  bookingDate?: string;
  now?: Date;
  actor?: string;
}

export interface BookedIncomingFixture {
  incomingId: string;
  entryId: string;
  grossCents: number;
  supplierContactId: string | null;
}

/** Eingangsbeleg anlegen, kontieren und buchen (ueber die echten Dienste). */
export async function bookedIncomingFixture(opts: BookedIncomingFixtureOptions): Promise<BookedIncomingFixture> {
  const now = opts.now ?? new Date(Date.UTC(opts.year, 5, 1, 8, 0, 0));
  const actor = opts.actor ?? "test";
  const supplierContactId = opts.supplierContactId === undefined ? await mkSupplier(opts.orgId) : opts.supplierContactId;
  const grossCents = grossOf(opts.lines);
  const incomingId = await mkIncoming(opts.orgId, {
    issueDate: opts.issueDate ?? new Date(Date.UTC(opts.year, 2, 10, 10)),
    grossCents,
    docType: opts.docType ?? "INVOICE",
    supplierContactId,
  });
  await saveIncomingAllocation(opts.orgId, incomingId, { lines: opts.lines }, actor, { now });
  const moneyAccountNumber = opts.mode === "PAID" ? (opts.moneyAccountNumber ?? (await systemAccount(opts.orgId, "BANK"))) : undefined;
  const booked = await bookIncomingInvoice(
    opts.orgId,
    incomingId,
    { mode: opts.mode, ...(moneyAccountNumber !== undefined ? { moneyAccountNumber } : {}), ...(opts.bookingDate ? { bookingDate: opts.bookingDate } : {}) },
    actor,
    { now },
  );
  return { incomingId, entryId: booked.entryId, grossCents, supplierContactId };
}

/** Legt zu jedem Eingangsbeleg der Firma ein lesbares Original ins Archiv (ARCHIVE_DIR), z. B. fuer das Pruefpaket. */
export async function storeOriginals(orgId: string): Promise<void> {
  for (const r of await dbInternal.incomingInvoice.findMany({ where: { orgId }, select: { id: true } })) {
    const bytes = Buffer.from(`%PDF-1.4 ${r.id}`);
    const sha = sha256Hex(bytes);
    await writeArchiveFile(`incoming/${sha}.pdf`, bytes);
    await dbInternal.incomingInvoice.update({ where: { id: r.id }, data: { originalSha256: sha, originalPath: `incoming/${sha}.pdf`, originalSize: bytes.length }, select: { id: true } });
  }
}
