/**
 * Buchhaltung (24b1): parallele Buchungslaeufe, Zahlungen waehrend eines Laufs, parallele Bestandsaufbauten (Testjahr 2430).
 * Bankabgleich: Bestaetigung parallel (gleicher Umsatz; zwei Umsaetze auf eine Rechnung), Importe parallel.
 * Phase 18f: Verbrauch (gleiche externalId parallel; Lauf parallel zur Erfassung, Praefix V18FR-).
 * Phase 18c: Sammel-Storno (parallele Laeufe, seriell je Organisation).
 * Phase 18d: POST /api/v1/Invoice mit finalize (Idempotenz in der Transaktion, gleicher und verschiedene Keys).
 * Phase 17b, Task 8 — Parallel-Lasttest unter PostgreSQL (scripts/test-postgres-race.sh).
 * Je Szenario eine frische Organisation und frische Quelle; N parallele Aufrufe ueber die
 * Domainfunktionen. Ohne die Zeilensperre (lockRow) schlagen die Szenarien fehl.
 */
import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeAll } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createBusinessDocument } from "@/domain/document/create";
import { convertDocument, convertDocumentToInvoice, ConvertError } from "@/domain/document/convert";
import { createDeliveryNote } from "@/domain/delivery-note/create";
import { OverDeliveryError } from "@/domain/delivery-note/quantities";
import { setDeliveryNoteStatus } from "@/domain/document/status";
import { createDownpaymentInvoice } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import { createPartialInvoice, PartialInvoiceError } from "@/domain/invoice/partial";
import { createPartialCreditNote, CreditError } from "@/domain/invoice/credit";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { createDraftInvoice } from "@/domain/invoice/create";
import { createInvoiceSchema } from "@/schemas";
import { recordPayment } from "@/domain/invoice/payment";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { cancelInvoicesBulk } from "@/domain/invoice/bulk-cancel";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { acceptInvitation, inviteUser } from "@/domain/auth/invitations";
import { lockUsers, removeUser, setUserBlocked, updateUser } from "@/domain/auth/users";
import { createWebhookEndpoint } from "@/domain/webhook/endpoints";
import { savePostalSettings } from "@/domain/postal/settings";
import { quotePostal, sendByPost } from "@/domain/postal/send";
import type { LxpTransport } from "@/lib/postal/transport";
import { createApiKey } from "@/domain/api-key/create";
import { POST as InvoicePost } from "@/app/api/v1/Invoice/route";
import { createRecurring } from "@/domain/recurring/create";
import { emitRecurringNow, runDueRecurring } from "@/domain/recurring/run";
import { updateRecurringInvoice } from "@/domain/recurring/update";
import { RecurringError, RecurringNotDueError } from "@/domain/recurring/errors";
import { recordUsage, UsageError } from "@/domain/recurring/usage";
import { createRecurringSchema } from "@/schemas";
import { BankImportDuplicateError, importBankStatement, supplementFileSha256 } from "@/domain/bank/import";
import { confirmBankMatch, undoBankMatch } from "@/domain/bank/confirm";
import { BankAllocationError, BankConflictError } from "@/domain/bank/errors";
import { PaymentError } from "@/domain/invoice/payment";
import { reconcileAttempt } from "@/domain/online-payment/reconcile";
import { buildCamt } from "../helpers/camt-builder";
import { runCsvImport, ImportRejectedError, ImportAlreadyDoneError } from "@/domain/import/run";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { runAccountingBackfill } from "@/domain/accounting/backfill";
import { setAccountingEnabled } from "@/domain/accounting/settings";
import { confirmDatevMapping, saveDatevSettings } from "@/domain/export/datev/settings";
import { mkPostingInvoice, mkPostingOrg, pay } from "../helpers/posting-fixtures";
import { AccountingError } from "@/domain/accounting/errors";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { bookIncomingInvoice } from "@/domain/accounting/incoming/book";
import { recordIncomingPayment, reverseIncomingPayment } from "@/domain/accounting/incoming/payment";
import { closePeriod } from "@/domain/accounting/period";
import { createManualEntry } from "@/domain/accounting/manual-entry";
import { dismissTask, resolveManually, retryTasks } from "@/domain/accounting/clarify";
import { changeIncomingStatus } from "@/domain/incoming/status";
import { updateIncomingInvoice } from "@/domain/incoming/update";
import { IncomingWorkflowError } from "@/domain/incoming/errors";
import type { AllocationLineInput } from "@/schemas/accounting-incoming";
import { setupAccountingOrg } from "../helpers/accounting";
import { bookedIncomingFixture, grossOf, mkIncoming, mkSupplier, systemAccount } from "../helpers/accounting-incoming";
import { readFileSync } from "node:fs";
import path from "node:path";
import { assignBankTransaction, undoBankAssignment } from "@/domain/accounting/bank/assign";
import { createNotification } from "@/domain/notifications/create";
import { archiveBankRule, createBankRule, setRuleAutoBook, updateBankRule } from "@/domain/accounting/bank/rules";
import { runAutoBook } from "@/domain/accounting/bank/rule-run";
import { createCashBook } from "@/domain/accounting/cash/book";
import { addCashEntry } from "@/domain/accounting/cash/entry";
import { reversePayment } from "@/domain/invoice/payment-reversal";
import { createFixedAsset } from "@/domain/accounting/asset/create";
import { disposeFixedAsset } from "@/domain/accounting/asset/dispose";
import { previewDepreciation, runDepreciation } from "@/domain/accounting/asset/depreciation-run";
import { decideTenDay } from "@/domain/accounting/report/euer/ten-day";
import { markReportSubmitted } from "@/domain/accounting/report/snapshot";
import { getVatReturn } from "@/domain/accounting/report/vat/report";
import { setFiscalYearVat } from "@/domain/accounting/fiscal-year";
import { bookWithdrawal } from "@/domain/accounting/withdrawal";
import { accountId, buyAssetViaBank } from "../helpers/accounting-asset";
import { bankCategory, bookSale19, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import {
  accountBalance, allocationInvariant, assignmentsOf, closeMonth, failureCode, mkAccountingTx, mkBankAccountingOrg, mkMoneyAccount, txState, TEST_IBANS, withDeadline,
  type BankAccountingOrg,
} from "../helpers/bank-accounting";

const N = 5;
// Belegnummern sind instanzweit eindeutig: je Szenario ein eigenes Jahr ab 2149.
const nowFor = (n: number) => new Date(Date.UTC(2148 + n, 2, 2, 10, 0, 0));

const item = (qty: number, netCents = 1000) => ({
  lineType: "ITEM" as const, description: "Kabel", quantityMilli: qty, unit: "C62", unitNetPriceCents: netCents,
  taxRate: 19 as const, taxCategory: "S" as const, discountPermille: 0, discountCents: 0,
});

let seq = 0;

async function newScenario() {
  seq += 1;
  const now = nowFor(seq);
  const org = await dbInternal.organization.create({
    data: { legalName: `Race ${seq} GmbH`, addressLine1: "Hauptstr. 1", postalCode: "21339", city: "Lüneburg", vatId: "DE123456789", taxNumber: "33/123/45678" },
  });
  await ensureOrgMasterdata(dbInternal, org.id);
  const customer = await dbInternal.customer.create({
    data: { orgId: org.id, name: "Kunde AG", addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS", email: "kunde@example.org" },
  });
  const quote = await createBusinessDocument(org.id, { kind: "ANGEBOT", customerId: customer.id, taxScheme: "REGULAR", currency: "EUR", lines: [item(10000)] }, { now });
  const line = await dbInternal.quoteLine.findFirstOrThrow({ where: { quoteId: quote.id } });
  return { orgId: org.id, customerId: customer.id, quote, line, now };
}

const parallel = <T>(fn: (i: number) => Promise<T>) => Promise.allSettled(Array.from({ length: N }, (_, i) => fn(i)));
const fulfilled = <T>(rs: PromiseSettledResult<T>[]) => rs.filter((r): r is PromiseFulfilledResult<T> => r.status === "fulfilled");
const rejected = (rs: PromiseSettledResult<unknown>[]) => rs.filter((r): r is PromiseRejectedResult => r.status === "rejected");
const describeFailures = (rs: PromiseSettledResult<unknown>[]) => rejected(rs).map((r) => String(r.reason)).join(" | ");

async function invoiceFromQuote(orgId: string, quoteId: string, now: Date) {
  const conv = await convertDocument(orgId, { fromType: "QUOTE", fromId: quoteId, toKind: "INVOICE" }, { now });
  return finalizeInvoice(conv.id, { now });
}

beforeAll(() => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  expect((process.env.DATABASE_URL ?? "").startsWith("postgres")).toBe(true);
});

describe("Parallele Zugriffe unter PostgreSQL", () => {
  it("Lieferschein aus Angebot (volle Restmenge) 5x parallel -> genau einer, Summe = bestellt", async () => {
    const s = await newScenario();
    const rs = await parallel(() => convertDocument(s.orgId, { fromType: "QUOTE", fromId: s.quote.id, toKind: "DELIVERY_NOTE" }, { now: s.now }));
    expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
    // Die uebrigen vier scheitern fachlich an der Restmenge (ConvertError), nicht an einem Sperr-/DB-Fehler.
    for (const f of rejected(rs)) {
      expect(f.reason).toBeInstanceOf(ConvertError);
      expect(String(f.reason)).toContain("Keine Restmenge");
    }
    const lines = await dbInternal.deliveryNoteLine.findMany({ where: { sourceLineId: s.line.id }, select: { quantityMilli: true } });
    expect(lines.reduce((sum, l) => sum + l.quantityMilli, 0)).toBe(10000);
  });

  it("5 Entwuerfe mit voller Menge parallel erstellen -> genau einer CREATED, 4x OverDeliveryError, 4 bleiben DRAFT ohne Nummer", async () => {
    const s = await newScenario();
    const drafts = [];
    for (let i = 0; i < N; i++) {
      drafts.push(await createDeliveryNote(s.orgId, {
        customerId: s.customerId, draft: true, sourceType: "QUOTE", sourceId: s.quote.id,
        lines: [{ description: "Kabel", quantityMilli: 10000, unit: "C62", sourceType: "QUOTE", sourceId: s.quote.id, sourceLineId: s.line.id, unitNetPriceCents: 1000, taxRate: 19 }],
      }, { now: s.now }));
    }
    const rs = await Promise.allSettled(drafts.map((d) => setDeliveryNoteStatus(s.orgId, d.id, "CREATED", { now: s.now })));
    expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
    const failures = rejected(rs);
    expect(failures).toHaveLength(N - 1);
    for (const f of failures) expect(f.reason).toBeInstanceOf(OverDeliveryError);
    const notes = await dbInternal.deliveryNote.findMany({ where: { orgId: s.orgId }, select: { status: true, number: true } });
    expect(notes.filter((n) => n.status === "CREATED")).toHaveLength(1);
    const stillDraft = notes.filter((n) => n.status === "DRAFT");
    expect(stillDraft).toHaveLength(N - 1);
    for (const n of stillDraft) expect(n.number).toBeNull();
  });

  it("derselbe Entwurf 5x parallel MARK_CREATED -> ein Erfolg, Nummer einmal, ein Webhook delivery_note.created", async () => {
    const s = await newScenario();
    const ep = await createWebhookEndpoint(s.orgId, { url: "https://93.184.216.34/hook", events: ["delivery_note.created"] }, { now: s.now });
    const draft = await createDeliveryNote(s.orgId, {
      customerId: s.customerId, draft: true, sourceType: "QUOTE", sourceId: s.quote.id,
      lines: [{ description: "Kabel", quantityMilli: 4000, unit: "C62", sourceType: "QUOTE", sourceId: s.quote.id, sourceLineId: s.line.id, unitNetPriceCents: 1000, taxRate: 19 }],
    }, { now: s.now });
    const rs = await parallel(() => setDeliveryNoteStatus(s.orgId, draft.id, "CREATED", { now: s.now }));
    expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
    const after = await dbInternal.deliveryNote.findFirstOrThrow({ where: { id: draft.id }, select: { number: true, status: true } });
    expect(after.status).toBe("CREATED");
    expect(after.number).not.toBeNull();
    expect(await dbInternal.deliveryNote.count({ where: { orgId: s.orgId, number: { not: null } } })).toBe(1);
    expect(await dbInternal.webhookDelivery.count({ where: { endpointId: ep.id, objectId: draft.id } })).toBe(1);
  });

  it("Schlussrechnung 5x parallel auf dieselbe Quelle -> genau eine aktive", async () => {
    const s = await newScenario();
    const dp = await createDownpaymentInvoice(s.orgId, { sourceType: "QUOTE", sourceId: s.quote.id, mode: "PERCENT", permille: 300 }, { now: s.now });
    await finalizeInvoice(dp.id, { now: s.now });
    const rs = await parallel(() => createFinalInvoice(s.orgId, { sourceType: "QUOTE", sourceId: s.quote.id }, { now: s.now }));
    expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
    const rel = await dbInternal.documentRelation.findMany({
      where: { orgId: s.orgId, toType: "QUOTE", toId: s.quote.id, relationType: "FINAL_FOR" },
      select: { fromId: true },
    });
    const active = await dbInternal.invoice.count({ where: { id: { in: rel.map((r) => r.fromId) }, status: { not: "CANCELLED" } } });
    expect(active).toBe(1);
  });

  it("Angebot 5x parallel in Rechnung umwandeln -> genau eine Rechnung, Quelle verweist darauf", async () => {
    const s = await newScenario();
    const rs = await parallel(() => convertDocumentToInvoice(s.orgId, s.quote.id, { now: s.now }));
    expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
    for (const f of rejected(rs)) expect(String(f.reason)).toContain("bereits in eine Rechnung umgewandelt");
    const quote = await dbInternal.quote.findFirstOrThrow({ where: { id: s.quote.id }, select: { convertedToInvoiceId: true } });
    expect(quote.convertedToInvoiceId).toBe(fulfilled(rs)[0].value.id);
    expect(await dbInternal.invoice.count({ where: { orgId: s.orgId } })).toBe(1);
  });

  it("Teilrechnung 5x 60 % parallel -> genau eine (Summe <= 100 %)", async () => {
    const s = await newScenario();
    const rs = await parallel(() => createPartialInvoice(s.orgId, { sourceType: "QUOTE", sourceId: s.quote.id, mode: "PERCENT", permille: 600 }, { now: s.now }));
    expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
  });

  it("Teilrechnung und Umwandlung desselben Angebots parallel -> genau eine der beiden", async () => {
    for (let round = 0; round < 5; round++) {
      const s = await newScenario();
      const rs = await Promise.allSettled([
        createPartialInvoice(s.orgId, { sourceType: "QUOTE", sourceId: s.quote.id, mode: "PERCENT", permille: 500 }, { now: s.now }),
        convertDocumentToInvoice(s.orgId, s.quote.id, { now: s.now }),
      ]);
      expect(fulfilled<unknown>(rs), describeFailures(rs)).toHaveLength(1);
      expect(rejected(rs)[0].reason).toSatisfy((e: unknown) => e instanceof ConvertError || e instanceof PartialInvoiceError);
      expect(await dbInternal.invoice.count({ where: { orgId: s.orgId } })).toBe(1);
    }
  });

  it("Rechnung aus Angebot parallel zur Rechnung aus dessen Auftragsbestaetigung -> genau eine", async () => {
    for (let round = 0; round < 5; round++) {
      const s = await newScenario();
      const ab = await convertDocument(s.orgId, { fromType: "QUOTE", fromId: s.quote.id, toKind: "AUFTRAGSBESTAETIGUNG" }, { now: s.now });
      const rs = await Promise.allSettled([
        convertDocumentToInvoice(s.orgId, s.quote.id, { now: s.now }),
        convertDocumentToInvoice(s.orgId, ab.id, { now: s.now }),
      ]);
      expect(fulfilled<unknown>(rs), describeFailures(rs)).toHaveLength(1);
      expect(rejected(rs)[0].reason).toBeInstanceOf(ConvertError);
      expect(await dbInternal.invoice.count({ where: { orgId: s.orgId } })).toBe(1);
    }
  });

  it("Rechnung aus Angebot parallel zur Rechnung aus dessen Lieferschein -> genau eine", async () => {
    for (let round = 0; round < 5; round++) {
      const s = await newScenario();
      const note = await convertDocument(s.orgId, { fromType: "QUOTE", fromId: s.quote.id, toKind: "DELIVERY_NOTE" }, { now: s.now });
      await setDeliveryNoteStatus(s.orgId, note.id, "DELIVERED", { now: s.now });
      const noteLine = await dbInternal.deliveryNoteLine.findFirstOrThrow({ where: { deliveryNoteId: note.id } });
      const rs = await Promise.allSettled([
        convertDocumentToInvoice(s.orgId, s.quote.id, { now: s.now }),
        createPartialInvoice(s.orgId, { sourceType: "DELIVERY_NOTE", sourceId: note.id, mode: "POSITIONS", lineIds: [noteLine.id] }, { now: s.now }),
      ]);
      expect(fulfilled<unknown>(rs), describeFailures(rs)).toHaveLength(1);
      expect(rejected(rs)[0].reason).toSatisfy((e: unknown) => e instanceof ConvertError || e instanceof PartialInvoiceError);
      expect(await dbInternal.invoice.count({ where: { orgId: s.orgId } })).toBe(1);
    }
  });

  it("Abschlag festschreiben parallel zur Schlussrechnung -> abgezogen oder abgelehnt, nie beides verloren", async () => {
    for (let round = 0; round < 5; round++) {
      const s = await newScenario();
      const first = await createDownpaymentInvoice(s.orgId, { sourceType: "QUOTE", sourceId: s.quote.id, mode: "PERCENT", permille: 300 }, { now: s.now });
      await finalizeInvoice(first.id, { now: s.now });
      const final = await createFinalInvoice(s.orgId, { sourceType: "QUOTE", sourceId: s.quote.id }, { now: s.now });
      const second = await createDownpaymentInvoice(s.orgId, { sourceType: "QUOTE", sourceId: s.quote.id, mode: "PERCENT", permille: 200 }, { now: s.now });
      const [down, settle] = await Promise.allSettled([finalizeInvoice(second.id, { now: s.now }), finalizeInvoice(final.id, { now: s.now })]);
      expect(settle.status, describeFailures([settle])).toBe("fulfilled");
      const done = await dbInternal.invoice.findFirstOrThrow({ where: { id: final.id } });
      // Angebot 119,00 EUR brutto: 30 % (35,70) immer, 20 % (23,80) nur, wenn der Abschlag zuerst dran war.
      expect(done.payableCents).toBe(down.status === "fulfilled" ? 5950 : 8330);
      const secondAfter = await dbInternal.invoice.findFirstOrThrow({ where: { id: second.id }, select: { status: true } });
      expect(secondAfter.status).toBe(down.status === "fulfilled" ? "FINALIZED" : "DRAFT");
    }
  });

  it("Gutschrift auf einen Abschlag parallel zur Schlussrechnung -> beruecksichtigt oder abgelehnt", async () => {
    for (let round = 0; round < 5; round++) {
      const s = await newScenario();
      const dp = await createDownpaymentInvoice(s.orgId, { sourceType: "QUOTE", sourceId: s.quote.id, mode: "PERCENT", permille: 500 }, { now: s.now });
      await finalizeInvoice(dp.id, { now: s.now });
      const final = await createFinalInvoice(s.orgId, { sourceType: "QUOTE", sourceId: s.quote.id }, { now: s.now });
      const [credit, settle] = await Promise.allSettled([
        createPartialCreditNote(dp.id, { lines: [{ description: "Nachlass", quantityMilli: 1000, unitNetPriceCents: 1000, taxRate: 19 }] }, { now: s.now, orgId: s.orgId }),
        finalizeInvoice(final.id, { now: s.now }),
      ]);
      expect(settle.status, describeFailures([settle])).toBe("fulfilled");
      if (credit.status === "rejected") expect(credit.reason).toBeInstanceOf(CreditError);
      const done = await dbInternal.invoice.findFirstOrThrow({ where: { id: final.id } });
      // 119,00 - 59,50 = 59,50; mit Gutschrift ueber 11,90 brutto sind es 71,40.
      expect(done.payableCents).toBe(credit.status === "fulfilled" ? 7140 : 5950);
    }
  });

  it("Zahlung 5x voller Betrag parallel -> genau ein Payment, paidAmountCents = Brutto, PAID", async () => {
    const s = await newScenario();
    const inv = await invoiceFromQuote(s.orgId, s.quote.id, s.now);
    const rs = await parallel(() =>
      recordPayment(inv.id, { method: "TRANSFER", amountCents: inv.grossTotalCents, isSkonto: false, applySkonto: false }, { orgId: s.orgId, now: s.now }),
    );
    expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
    expect(await dbInternal.payment.count({ where: { invoiceId: inv.id } })).toBe(1);
    const after = await dbInternal.invoice.findFirstOrThrow({ where: { id: inv.id }, select: { paidAmountCents: true, grossTotalCents: true, status: true } });
    expect(after.paidAmountCents).toBe(after.grossTotalCents);
    expect(after.status).toBe("PAID");
  });

  it("Zahlungsregeln: parallele Teilzahlungen (60,00 / 59,00 / 59,00 auf 119,00) -> je angenommener Zahlung genau ein Lauf, hoechstens ein PAID_FULL, passend zum Endstatus", async () => {
    const s = await newScenario();
    const inv = await invoiceFromQuote(s.orgId, s.quote.id, s.now);
    for (const trigger of ["PAID_FULL", "PAID_PARTIAL"] as const) {
      await dbInternal.paymentRule.create({
        data: { orgId: s.orgId, name: `Race ${trigger}`, trigger, actionsJson: JSON.stringify([{ type: "EMIT_WEBHOOK" }]) },
        select: { id: true },
      });
    }
    const amounts = [6000, 5900, 5900];
    const rs = await Promise.allSettled(
      amounts.map((amountCents) =>
        recordPayment(inv.id, { method: "TRANSFER", amountCents, isSkonto: false, applySkonto: false }, { orgId: s.orgId, now: s.now }),
      ),
    );
    const ok = fulfilled(rs);
    expect(ok.length, describeFailures(rs)).toBeGreaterThanOrEqual(2);
    const payments = await dbInternal.payment.findMany({ where: { invoiceId: inv.id }, select: { id: true, amountCents: true } });
    expect(payments).toHaveLength(ok.length);
    const after = await dbInternal.invoice.findFirstOrThrow({ where: { id: inv.id }, select: { paidAmountCents: true, grossTotalCents: true, status: true } });
    expect(payments.reduce((sum, p) => sum + p.amountCents, 0)).toBe(after.paidAmountCents);
    expect(after.paidAmountCents).toBeLessThanOrEqual(after.grossTotalCents);
    const runs = await dbInternal.paymentRuleRun.findMany({ where: { orgId: s.orgId }, select: { paymentId: true, trigger: true } });
    expect(runs).toHaveLength(payments.length);
    expect(new Set(runs.map((r) => r.paymentId))).toEqual(new Set(payments.map((p) => p.id)));
    expect(runs.filter((r) => r.trigger === "PAID_FULL")).toHaveLength(after.status === "PAID" ? 1 : 0);
  });

  it("Storno 5x parallel -> genau ein Stornobeleg, Original CANCELLED", async () => {
    const s = await newScenario();
    const inv = await invoiceFromQuote(s.orgId, s.quote.id, s.now);
    const rs = await parallel(() => cancelInvoice(inv.id, { orgId: s.orgId, now: s.now }));
    expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
    const original = await dbInternal.invoice.findFirstOrThrow({ where: { id: inv.id }, select: { status: true } });
    expect(original.status).toBe("CANCELLED");
    const rel = await dbInternal.documentRelation.count({ where: { orgId: s.orgId, toType: "INVOICE", toId: inv.id, relationType: "REVERSES" } });
    expect(rel).toBe(1);
  });
  it("Sammel-Storno 5x parallel mit denselben 3 Rechnungen -> je Rechnung genau ein Stornobeleg, Kette gueltig", async () => {
    const s = await newScenario();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const q = await createBusinessDocument(s.orgId, { kind: "ANGEBOT", customerId: s.customerId, taxScheme: "REGULAR", currency: "EUR", lines: [item(1000)] }, { now: s.now });
      ids.push((await invoiceFromQuote(s.orgId, q.id, s.now)).id);
    }
    const rs = await parallel(() => cancelInvoicesBulk(s.orgId, { ids, reason: "Race" }, { actor: "race", now: () => s.now }));
    expect(rejected(rs).length, describeFailures(rs)).toBe(0);
    expect(fulfilled(rs).reduce((sum, r) => sum + r.value.ok.length, 0)).toBe(3);
    for (const id of ids) {
      expect(await dbInternal.documentRelation.count({ where: { orgId: s.orgId, toType: "INVOICE", toId: id, relationType: "REVERSES" } })).toBe(1);
    }
    expect((await verifyOrgChain(s.orgId, "UI")).valid).toBe(true);
  });
  it("Sammel-Storno 2x parallel mit disjunkten Ids (2 + 1) -> alle 3 ok, Kette gueltig", async () => {
    const s = await newScenario();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const q = await createBusinessDocument(s.orgId, { kind: "ANGEBOT", customerId: s.customerId, taxScheme: "REGULAR", currency: "EUR", lines: [item(1000)] }, { now: s.now });
      ids.push((await invoiceFromQuote(s.orgId, q.id, s.now)).id);
    }
    const rs = await Promise.allSettled([
      cancelInvoicesBulk(s.orgId, { ids: ids.slice(0, 2), reason: "Race A" }, { actor: "race", now: () => s.now }),
      cancelInvoicesBulk(s.orgId, { ids: ids.slice(2), reason: "Race B" }, { actor: "race", now: () => s.now }),
    ]);
    expect(rejected(rs).length, describeFailures(rs)).toBe(0);
    const results = fulfilled(rs).flatMap((r) => r.value.ok);
    expect(results).toHaveLength(3);
    expect((await verifyOrgChain(s.orgId, "UI")).valid).toBe(true);
  });
  it("Sammel-Storno parallel zu recordPayment (andere Rechnung, gleiche Org) -> beide fertig, Kette gueltig, kein Doppelstorno", async () => {
    const s = await newScenario();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const q = await createBusinessDocument(s.orgId, { kind: "ANGEBOT", customerId: s.customerId, taxScheme: "REGULAR", currency: "EUR", lines: [item(1000)] }, { now: s.now });
      ids.push((await invoiceFromQuote(s.orgId, q.id, s.now)).id);
    }
    const payQuote = await createBusinessDocument(s.orgId, { kind: "ANGEBOT", customerId: s.customerId, taxScheme: "REGULAR", currency: "EUR", lines: [item(1000)] }, { now: s.now });
    const payInv = await invoiceFromQuote(s.orgId, payQuote.id, s.now);
    const rs = await Promise.allSettled([
      cancelInvoicesBulk(s.orgId, { ids, reason: "Race" }, { actor: "race", now: () => s.now }),
      recordPayment(payInv.id, { method: "TRANSFER", amountCents: payInv.grossTotalCents, isSkonto: false, applySkonto: false }, { orgId: s.orgId, now: s.now }),
    ]);
    expect(rejected(rs).length, describeFailures(rs)).toBe(0);
    const bulk = rs[0].status === "fulfilled" ? rs[0].value : null;
    expect(bulk).not.toBeNull();
    for (const f of bulk?.failed ?? []) expect(f.code).toBe("BUSY");
    expect((bulk?.ok.length ?? 0) + (bulk?.failed.length ?? 0)).toBe(3);
    for (const id of ids) {
      expect(await dbInternal.documentRelation.count({ where: { orgId: s.orgId, toType: "INVOICE", toId: id, relationType: "REVERSES" } })).toBeLessThanOrEqual(1);
    }
    for (const o of bulk?.ok ?? []) {
      expect(await dbInternal.documentRelation.count({ where: { orgId: s.orgId, toType: "INVOICE", toId: o.id, relationType: "REVERSES" } })).toBe(1);
    }
    expect(await dbInternal.payment.count({ where: { invoiceId: payInv.id } })).toBe(1);
    expect((await verifyOrgChain(s.orgId, "UI")).valid).toBe(true);
  });
  it("Postversand LIVE: 4 parallele Auftraege knapp unter dem Monatsbudget -> hoechstens zwei (Fake-Transport, kein Netz)", async () => {
    const s = await newScenario();
    let providerId = 9_000_000;
    const transport: LxpTransport = async (req) => {
      if (req.path === "/price") return { status: 200, json: { status: 200, message: "OK", data: { price: 0.68, letter: {} } } };
      if (req.method === "POST" && req.path === "/printjobs") {
        const letter = (req.body as { letter: { filename_original: string } }).letter;
        return {
          status: 200,
          json: { status: 200, message: "OK", data: { id: ++providerId, status: "queue", filename_original: letter.filename_original, created_at: "2150-01-01 10:00:00", items: [{ address: "Kunde AG, Marktplatz 2, 20095 Hamburg", pages: 1, amount: 0.68, vat: 0.13, status: "queue" }] } },
        };
      }
      throw new Error(`unerwarteter Aufruf ${req.method} ${req.path}`);
    };
    await savePostalSettings(s.orgId, { username: "race-user", apiKey: "race-test-key-0000000000", enabled: true, mode: "LIVE", acknowledgeCosts: true, monthlyBudgetCents: 150 }, { actor: "race", source: "UI" });
    const invoices = [];
    for (let i = 0; i < 4; i++) {
      const q = await createBusinessDocument(s.orgId, { kind: "ANGEBOT", customerId: s.customerId, taxScheme: "REGULAR", currency: "EUR", lines: [item(1000)] }, { now: s.now });
      invoices.push(await invoiceFromQuote(s.orgId, q.id, s.now));
    }
    const items = await Promise.all(
      invoices.map(async (inv) => {
        const { quotes } = await quotePostal(s.orgId, [{ docType: "INVOICE", docId: inv.id }], { transport });
        return { docType: "INVOICE" as const, docId: inv.id, expectedPriceCents: quotes[0]!.priceCents, pdfSha256: quotes[0]!.pdfSha256 };
      }),
    );
    const rs = await Promise.all(
      items.map((it) => sendByPost(s.orgId, { items: [it], confirm: true }, { actor: "race", trigger: "USER", transport, now: s.now, sleep: async () => {} })),
    );
    const ok = rs.filter((r) => r[0]!.status !== "REJECTED");
    expect(ok.length).toBeLessThanOrEqual(2);
    expect(rs.filter((r) => r[0]!.status === "REJECTED").every((r) => r[0]!.code === "BUDGET")).toBe(true);
    const jobs = await dbInternal.postalJob.findMany({ where: { orgId: s.orgId, mode: "LIVE", status: { notIn: ["FAILED", "CANCELLED"] } }, select: { priceCents: true, quotedPriceCents: true } });
    expect(jobs.reduce((sum, j) => sum + (j.priceCents ?? j.quotedPriceCents ?? 0), 0)).toBeLessThanOrEqual(150);
  });
  it("CSV-Import 5x parallel mit derselben Kundennummer -> genau ein Kunde, Rest ImportRejectedError oder ImportAlreadyDoneError", async () => {
    const s = await newScenario();
    const text = "Name;Straße;PLZ;Ort;Kundennummer\r\nRace Import AG;Weg 1;10115;Berlin;RACE-IMP-1\r\n";
    const rs = await parallel(() => runCsvImport(s.orgId, "contacts", { text, dryRun: false }, { actor: "race", source: "API" }));
    expect(fulfilled(rs).length, describeFailures(rs)).toBe(1);
    expect(rejected(rs).every((r) => r.reason instanceof ImportRejectedError || r.reason instanceof ImportAlreadyDoneError)).toBe(true);
    expect(await dbInternal.customer.count({ where: { orgId: s.orgId, customerNumber: "RACE-IMP-1" } })).toBe(1);
  });
  async function invoiceApiScenario() {
    const s = await newScenario();
    // Eigener Nummernkreis ohne Jahresreset mit orgbezogenem Praefix (Belegnummern sind instanzweit eindeutig).
    await dbInternal.numberRange.upsert({
      where: { orgId_docType_year: { orgId: s.orgId, docType: "INVOICE", year: 0 } },
      create: { orgId: s.orgId, docType: "INVOICE", year: 0, currentValue: 0, prefix: `D18D5R-${s.orgId.slice(-6)}-`, pattern: "{PREFIX}{SEQ}", seqPadding: 4, isActive: true },
      update: { currentValue: 0, prefix: `D18D5R-${s.orgId.slice(-6)}-`, isActive: true },
    });
    await dbInternal.numberRange.updateMany({ where: { orgId: s.orgId, docType: "INVOICE", year: { not: 0 } }, data: { isActive: false } });
    const token = (await createApiKey(s.orgId, { name: "Race-Key", scopes: ["read", "write"] })).token;
    const payload = { customerId: s.customerId, issueDate: s.now.toISOString(), deliveryDate: s.now.toISOString(), lines: [item(1000)], finalize: true, payment: { method: "TRANSFER" } };
    const call = (key: string) =>
      InvoicePost(
        new Request("http://localhost/api/v1/Invoice", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "idempotency-key": key },
          body: JSON.stringify(payload),
        }),
      );
    return { ...s, call };
  }

  it("POST /api/v1/Invoice 5x parallel mit demselben Idempotency-Key -> genau eine Rechnung, 201 mit derselben id oder 409 IN_PROGRESS, Kette gueltig", async () => {
    const s = await invoiceApiScenario();
    const rs = await Promise.all(Array.from({ length: N }, () => s.call("race-same-key")));
    const bodies = await Promise.all(rs.map(async (r) => ({ status: r.status, json: (await r.json()) as { data?: { id: string }; error?: { code: string } } })));
    expect(bodies.filter((b) => b.status === 201).length).toBeGreaterThanOrEqual(1);
    for (const b of bodies) expect(b.status === 201 || (b.status === 409 && b.json.error?.code === "IDEMPOTENCY_IN_PROGRESS")).toBe(true);
    expect(new Set(bodies.filter((b) => b.status === 201).map((b) => b.json.data!.id)).size).toBe(1);
    expect(await dbInternal.invoice.count({ where: { orgId: s.orgId, status: { not: "DRAFT" } } })).toBe(1);
    expect((await verifyOrgChain(s.orgId, "UI")).valid).toBe(true);
  });

  it("POST /api/v1/Invoice 5x parallel mit verschiedenen Keys -> 5 Rechnungen mit 5 Nummern, Kette gueltig", async () => {
    const s = await invoiceApiScenario();
    const rs = await Promise.all(Array.from({ length: N }, (_, i) => s.call(`race-key-${i}`)));
    expect(rs.map((r) => r.status)).toEqual(Array(N).fill(201));
    const invoices = await dbInternal.invoice.findMany({ where: { orgId: s.orgId, status: { not: "DRAFT" } }, select: { number: true } });
    expect(invoices).toHaveLength(N);
    expect(new Set(invoices.map((i) => i.number)).size).toBe(N);
    expect((await verifyOrgChain(s.orgId, "UI")).valid).toBe(true);
  });

  async function usageScenario() {
    const s = await newScenario();
    const rec = await createRecurring(
      s.orgId,
      createRecurringSchema.parse({
        customerId: s.customerId,
        title: "V18FR-Verbrauch",
        startDate: s.now,
        autoFinalize: false,
        lines: [
          { ...item(1000, 2900), description: "V18FR-Grundgebuehr" },
          { ...item(0, 0), description: "V18FR-API", unitNetPriceMilliCents: 200, billing: "USAGE" },
        ],
      }),
    );
    const usageLineId = rec.lines.find((l) => l.billing === "USAGE")?.id ?? "";
    return { ...s, rec, usageLineId };
  }

  it("Verbrauch: 10x parallel recordUsage mit derselben externalId -> genau ein Satz, 9x replayed", async () => {
    const s = await usageScenario();
    const payload = { recurringLineId: s.usageLineId, quantityMilli: 1_000_000, usageDate: s.now.toISOString().slice(0, 10), externalId: "ev-race-1" };
    const rs = await Promise.allSettled(Array.from({ length: 10 }, () => recordUsage(s.orgId, s.rec.id, payload, { source: "API", actor: "race", now: s.now })));
    expect(fulfilled(rs), describeFailures(rs)).toHaveLength(10);
    expect(fulfilled(rs).filter((r) => r.value.replayed)).toHaveLength(9);
    expect(await dbInternal.recurringUsage.count({ where: { recurringInvoiceId: s.rec.id } })).toBe(1);
  });

  it("Verbrauch: 5x Lauf + 5x Erfassung parallel -> je Periode hoechstens eine Rechnung, kein Satz doppelt abgerechnet, Summen stimmen", async () => {
    const s = await usageScenario();
    const day = s.now.toISOString().slice(0, 10);
    // Verbrauchsabos rechnen nachträglich ab: erster Stichtag = Ende der ersten Periode (nextRunDate), abgerechnet
    // wird erst am Berliner Tag danach. Der Verbrauch (usageDate = Starttag) liegt in dieser ersten Periode.
    const later = new Date(s.rec.nextRunDate.getTime() + 24 * 3_600_000);
    const tasks: Promise<unknown>[] = [];
    for (let i = 0; i < 5; i++) {
      tasks.push(emitRecurringNow(s.rec.id, { now: later, actor: "race" }));
      tasks.push(recordUsage(s.orgId, s.rec.id, { recurringLineId: s.usageLineId, quantityMilli: 1_000_000 * (i + 1), usageDate: day, externalId: `ev-${i}` }, { source: "API", actor: "race", now: later }));
    }
    const rs = await Promise.allSettled(tasks);
    // Erfassung nach dem Lauf der Periode scheitert fachlich (PERIOD_BILLED); weitere Laeufe nach dem ersten finden
    // die Folgeperiode noch nicht faellig (RecurringNotDueError). Alles andere ist ein Fehler.
    for (const f of rejected(rs)) {
      const ok = (f.reason instanceof UsageError && f.reason.code === "PERIOD_BILLED") || f.reason instanceof RecurringNotDueError;
      expect(ok, String(f.reason)).toBe(true);
    }

    // Abo-Rechnungen tragen den Leistungszeitraum (BG-14) statt eines Leistungsdatums: Periode = Zeitraumende.
    const invoices = await dbInternal.invoice.findMany({ where: { orgId: s.orgId, recurringInvoiceId: s.rec.id }, select: { id: true, deliveryEnd: true, deliveryDate: true } });
    const periodEndOf = (i: { deliveryEnd: Date | null; deliveryDate: Date | null }) => (i.deliveryEnd ?? i.deliveryDate)?.getTime();
    expect(invoices.every((i) => periodEndOf(i) !== undefined)).toBe(true);
    expect(new Set(invoices.map(periodEndOf)).size).toBe(invoices.length);
    const usages = await dbInternal.recurringUsage.findMany({ where: { recurringInvoiceId: s.rec.id }, select: { id: true, invoiceId: true, quantityMilli: true, periodEnd: true } });
    const billed = usages.filter((u) => u.invoiceId !== null);
    expect(new Set(billed.map((u) => u.id)).size).toBe(billed.length);
    const lines = await dbInternal.invoiceLine.findMany({ where: { invoiceId: { in: invoices.map((i) => i.id) }, description: "V18FR-API" }, select: { quantityMilli: true } });
    expect(lines.reduce((sum, l) => sum + l.quantityMilli, 0)).toBe(billed.reduce((sum, u) => sum + u.quantityMilli, 0));
    // Zeitraumende ist ein Kalendertag (inklusive): Verbrauch bis zum Ende dieses Tages gehoert zur abgerechneten Periode.
    expect(invoices.length).toBeGreaterThan(0);
    const lastEnd = Math.max(...invoices.map((i) => periodEndOf(i) ?? 0));
    expect(lastEnd).toBeGreaterThan(0);
    expect(usages.filter((u) => u.invoiceId === null && u.periodEnd.getTime() < lastEnd + 86_400_000 - 1)).toHaveLength(0);
  });

  it("Abo-Lauf: parallele Laeufe vier verschiedener Abos derselben Org (festgeschrieben) -> alle ok, Kette gueltig", async () => {
    const s = await newScenario();
    const abos = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        createRecurring(
          s.orgId,
          createRecurringSchema.parse({ customerId: s.customerId, title: `V18F3-Lauf-${i}`, startDate: s.now, autoFinalize: true, lines: [{ ...item(1000, 2900), description: `V18F3-Fest-${i}` }] }),
        ),
      ),
    );
    const rs = await Promise.allSettled(abos.map((a) => emitRecurringNow(a.id, { now: s.now, actor: "race" })));
    expect(rejected(rs).length, describeFailures(rs)).toBe(0);
    const invoices = await dbInternal.invoice.findMany({ where: { orgId: s.orgId, recurringInvoiceId: { in: abos.map((a) => a.id) }, status: { not: "DRAFT" } }, select: { number: true } });
    expect(invoices).toHaveLength(4);
    expect(new Set(invoices.map((i) => i.number)).size).toBe(4);
    expect((await verifyOrgChain(s.orgId, "UI")).valid).toBe(true);
  });

  async function collectiveScenario(usage: boolean) {
    const s = await newScenario();
    const a = await createRecurring(
      s.orgId,
      createRecurringSchema.parse({ customerId: s.customerId, title: "SR-A", startDate: s.now, autoFinalize: true, collectiveBilling: true, invoiceHeading: "Block A", lines: [{ ...item(1000, 2900), description: "SR-Fest-A" }] }),
    );
    const b = await createRecurring(
      s.orgId,
      createRecurringSchema.parse({
        customerId: s.customerId,
        title: "SR-B",
        startDate: s.now,
        autoFinalize: true,
        collectiveBilling: true,
        invoiceHeading: "Block B",
        lines: usage
          ? [{ ...item(0, 0), description: "SR-API", unitNetPriceMilliCents: 200, billing: "USAGE" }]
          : [{ ...item(1000, 1900), description: "SR-Fest-B" }],
      }),
    );
    return { ...s, a, b };
  }

  it("Sammelrechnung: 3x Lauf + Jetzt-erzeugen fuer beide Abos parallel -> je Abo und Periode hoechstens eine Rechnung, Zaehler = Relationen, Kette gueltig", async () => {
    const s = await collectiveScenario(false);
    const tasks: Promise<unknown>[] = [];
    for (let i = 0; i < 3; i++) tasks.push(runDueRecurring({ now: s.now, orgId: s.orgId, actor: "race" }));
    tasks.push(emitRecurringNow(s.a.id, { now: s.now, actor: "race" }), emitRecurringNow(s.b.id, { now: s.now, actor: "race" }));
    const rs = await Promise.allSettled(tasks);
    for (const f of rejected(rs)) expect(f.reason instanceof RecurringNotDueError || /nicht aktiv|zurueckgestellt/.test(String(f.reason)), String(f.reason)).toBe(true);
    for (const rec of [s.a, s.b]) {
      const rels = await dbInternal.documentRelation.findMany({ where: { orgId: s.orgId, toId: rec.id, relationType: "GENERATED_BY" }, select: { fromId: true } });
      const after = await dbInternal.recurringInvoice.findUniqueOrThrow({ where: { id: rec.id }, select: { issuedCount: true } });
      expect(after.issuedCount).toBe(rels.length);
      // Abo-Rechnungen tragen den Leistungszeitraum (BG-14) statt eines Leistungsdatums: Periode = Zeitraumende.
      const periods = await dbInternal.invoice.findMany({ where: { id: { in: rels.map((r) => r.fromId) } }, select: { deliveryEnd: true, deliveryDate: true } });
      expect(new Set(periods.map((p) => (p.deliveryEnd ?? p.deliveryDate)?.getTime())).size).toBe(periods.length);
    }
    expect((await verifyOrgChain(s.orgId, "UI")).valid).toBe(true);
  });

  it("Sammelrechnung: Lauf parallel zu 5x recordUsage und updateRecurringInvoice -> kein Deadlock, kein Satz doppelt, offene + abgerechnete Menge = erfasste Menge", async () => {
    const s = await collectiveScenario(true);
    const usageLineId = s.b.lines.find((l) => l.billing === "USAGE")?.id ?? "";
    const day = s.now.toISOString().slice(0, 10);
    const later = new Date(s.now.getTime() + 24 * 3_600_000);
    const tasks: Promise<unknown>[] = [runDueRecurring({ now: later, orgId: s.orgId, actor: "race" })];
    for (let i = 0; i < 5; i++) {
      tasks.push(recordUsage(s.orgId, s.b.id, { recurringLineId: usageLineId, quantityMilli: 1_000_000 * (i + 1), usageDate: day, externalId: `sr-${i}` }, { source: "API", actor: "race", now: later }));
    }
    tasks.push(updateRecurringInvoice(s.orgId, s.b.id, { currency: "USD" }, "race"));
    const rs = await Promise.allSettled(tasks);
    for (const f of rejected(rs)) {
      const ok = (f.reason instanceof UsageError && (f.reason.code === "PERIOD_BILLED" || f.reason.code === "NOT_ACTIVE")) || f.reason instanceof RecurringNotDueError || f.reason instanceof RecurringError;
      expect(ok, String(f.reason)).toBe(true);
    }
    const usages = await dbInternal.recurringUsage.findMany({ where: { recurringInvoiceId: s.b.id }, select: { id: true, invoiceId: true, quantityMilli: true } });
    const billed = usages.filter((u) => u.invoiceId !== null);
    const open = usages.filter((u) => u.invoiceId === null);
    expect(new Set(usages.map((u) => u.id)).size).toBe(usages.length);
    const lines = await dbInternal.invoiceLine.findMany({ where: { recurringInvoiceId: s.b.id, description: "SR-API", invoice: { orgId: s.orgId } }, select: { quantityMilli: true } });
    expect(lines.reduce((sum, l) => sum + l.quantityMilli, 0)).toBe(billed.reduce((sum, u) => sum + u.quantityMilli, 0));
    expect(billed.reduce((sum, u) => sum + u.quantityMilli, 0) + open.reduce((sum, u) => sum + u.quantityMilli, 0)).toBe(usages.reduce((sum, u) => sum + u.quantityMilli, 0));
    expect((await verifyOrgChain(s.orgId, "UI")).valid).toBe(true);
  });

  it("Kontoauszug: parallele Importe derselben und ueberlappender Dateien -> keine doppelten Umsaetze, kein Serverfehler", async () => {
    const s = await newScenario();
    const iban = "DE89370400440532013000";
    const file = (extra: string, cents: number) =>
      new TextEncoder().encode(
        buildCamt({
          format: "053",
          version: 8,
          iban,
          entries: [
            { date: "2150-03-02", txs: [{ amountCents: 3210, remittance: "RACE-GEMEINSAM" }] },
            { date: "2150-03-02", txs: [{ amountCents: cents, remittance: extra }] },
          ],
        }),
      );
    const a = file("RACE-A", 101);
    const b = file("RACE-B", 102);
    const opts = { actor: "race", source: "API" as const };
    const rs = await Promise.allSettled([a, a, b, b, a].map((f) => importBankStatement(s.orgId, f, opts)));
    for (const r of rejected(rs)) expect(r.reason, String(r.reason)).toBeInstanceOf(BankImportDuplicateError);
    expect(fulfilled(rs).length).toBeGreaterThanOrEqual(1);
    expect(await dbInternal.bankTransaction.count({ where: { orgId: s.orgId, remittance: "RACE-GEMEINSAM" } })).toBe(1);
    expect(await dbInternal.bankTransaction.count({ where: { orgId: s.orgId, remittance: "RACE-A" } })).toBe(1);
    expect(await dbInternal.bankTransaction.count({ where: { orgId: s.orgId, remittance: "RACE-B" } })).toBe(1);
  });

  async function bankTxFor(orgId: string, cents: number): Promise<string> {
    const imp = await dbInternal.bankStatementImport.create({
      data: { orgId, fileSha256: `race-${orgId}-${cents}-${Math.random()}`, format: "CAMT053", schemaVersion: "camt.053.001.08", entryCount: 1, importedCount: 1, duplicateCount: 0, skippedCount: 0, createdBy: "race" },
      select: { id: true },
    });
    const t = await dbInternal.bankTransaction.create({
      data: {
        orgId, importId: imp.id, accountIban: "DE89370400440532013000", fingerprint: `race-${Math.random()}`,
        bookingDate: new Date("2150-03-05T00:00:00.000Z"), amountCents: cents, currency: "EUR", direction: "CRDT", remittance: "RACE", status: "OPEN",
      },
      select: { id: true },
    });
    return t.id;
  }
  const bankOpts = { actor: "race", createdBy: "api" as const };

  it("Bankabgleich: 5x parallel derselbe Umsatz, voller Betrag -> genau eine Zahlung, Rest 409 oder PaymentError, Kette gueltig", async () => {
    const s = await newScenario();
    const inv = await invoiceFromQuote(s.orgId, s.quote.id, s.now);
    const txId = await bankTxFor(s.orgId, inv.grossTotalCents);
    const input = { allocations: [{ invoiceId: inv.id, amountCents: inv.grossTotalCents }], expectedAllocatedCents: 0 };
    const rs = await parallel(() => confirmBankMatch(s.orgId, txId, input, { ...bankOpts, now: s.now }));
    expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
    for (const f of rejected(rs)) {
      expect(f.reason instanceof BankConflictError || f.reason instanceof PaymentError || f.reason instanceof BankAllocationError, String(f.reason)).toBe(true);
    }
    expect(await dbInternal.payment.count({ where: { invoiceId: inv.id, kind: "PAYMENT" } })).toBe(1);
    const row = await dbInternal.bankTransaction.findUniqueOrThrow({ where: { id: txId }, select: { allocatedCents: true, status: true } });
    expect(row).toEqual({ allocatedCents: inv.grossTotalCents, status: "MATCHED" });
    expect((await verifyOrgChain(s.orgId, "UI")).valid).toBe(true);
  });

  it("Bankabgleich: zwei Umsaetze parallel auf dieselbe Rechnung (je voller Betrag) -> eine Zahlung, anderer Umsatz bleibt OPEN, Kette gueltig", async () => {
    const s = await newScenario();
    const inv = await invoiceFromQuote(s.orgId, s.quote.id, s.now);
    const t1 = await bankTxFor(s.orgId, inv.grossTotalCents);
    const t2 = await bankTxFor(s.orgId, inv.grossTotalCents);
    const allocations = [{ invoiceId: inv.id, amountCents: inv.grossTotalCents }];
    const rs = await Promise.allSettled([t1, t2].map((t) => confirmBankMatch(s.orgId, t, { allocations, expectedAllocatedCents: 0 }, { ...bankOpts, now: s.now })));
    expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
    for (const f of rejected(rs)) expect(f.reason, String(f.reason)).toBeInstanceOf(PaymentError);
    expect(await dbInternal.payment.count({ where: { invoiceId: inv.id, kind: "PAYMENT" } })).toBe(1);
    const statuses = (await dbInternal.bankTransaction.findMany({ where: { id: { in: [t1, t2] } }, select: { status: true } })).map((t) => t.status).sort();
    expect(statuses).toEqual(["MATCHED", "OPEN"]);
    expect((await verifyOrgChain(s.orgId, "UI")).valid).toBe(true);
  });

  it("Bankabgleich: manuelle Stornierung parallel zu Zuordnung zuruecknehmen -> genau eine Gegenbuchung, Umsatz OPEN, Kette gueltig", async () => {
    const s = await newScenario();
    const inv = await invoiceFromQuote(s.orgId, s.quote.id, s.now);
    const txId = await bankTxFor(s.orgId, inv.grossTotalCents);
    const conf = await confirmBankMatch(s.orgId, txId, { allocations: [{ invoiceId: inv.id, amountCents: inv.grossTotalCents }], expectedAllocatedCents: 0 }, { ...bankOpts, now: s.now });
    const paymentId = conf.payments[0]!.paymentId;
    const match = await dbInternal.bankMatch.findFirstOrThrow({ where: { transactionId: txId, kind: "PAYMENT" }, select: { id: true } });
    const rs: PromiseSettledResult<unknown>[] = await Promise.allSettled([
      reversePayment(paymentId, { reason: "Parallel manuell" }, { actor: "race", orgId: s.orgId, now: s.now }),
      undoBankMatch(s.orgId, txId, { matchId: match.id, reason: "Parallel Undo" }, { ...bankOpts, now: s.now }),
    ]);
    expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
    for (const f of rejected(rs)) {
      expect(f.reason instanceof BankConflictError || f.reason instanceof PaymentError, String(f.reason)).toBe(true);
    }
    const sum = await dbInternal.payment.aggregate({ where: { reversesPaymentId: paymentId, kind: "REVERSAL" }, _sum: { amountCents: true } });
    expect(sum._sum.amountCents).toBe(-inv.grossTotalCents);
    const row = await dbInternal.bankTransaction.findUniqueOrThrow({ where: { id: txId }, select: { allocatedCents: true, status: true } });
    expect(row).toEqual({ allocatedCents: 0, status: "OPEN" });
    expect((await verifyOrgChain(s.orgId, "UI")).valid).toBe(true);
  });

  it("Bankabgleich: manuelle Teilstornierung parallel zur Bestaetigung des Restbetrags desselben Umsatzes -> kein Deadlock, allocatedCents = aktive Zahlungen", async () => {
    const s = await newScenario();
    const invA = await invoiceFromQuote(s.orgId, s.quote.id, s.now);
    const quoteB = await createBusinessDocument(s.orgId, { kind: "ANGEBOT", customerId: s.customerId, taxScheme: "REGULAR", currency: "EUR", lines: [item(10000)] }, { now: s.now });
    const invB = await invoiceFromQuote(s.orgId, quoteB.id, s.now);
    const txId = await bankTxFor(s.orgId, invA.grossTotalCents + 5000);
    const conf = await confirmBankMatch(s.orgId, txId, { allocations: [{ invoiceId: invA.id, amountCents: invA.grossTotalCents }], expectedAllocatedCents: 0 }, { ...bankOpts, now: s.now });
    const paymentId = conf.payments[0]!.paymentId;
    const rs: PromiseSettledResult<unknown>[] = await Promise.allSettled([
      reversePayment(paymentId, { amountCents: 3000, reason: "Teilrueckzahlung" }, { actor: "race", orgId: s.orgId, now: s.now }),
      confirmBankMatch(s.orgId, txId, { allocations: [{ invoiceId: invB.id, amountCents: 5000 }], expectedAllocatedCents: invA.grossTotalCents }, { ...bankOpts, now: s.now }),
    ]);
    for (const f of rejected(rs)) {
      expect(f.reason instanceof BankConflictError || f.reason instanceof PaymentError || f.reason instanceof BankAllocationError, String(f.reason)).toBe(true);
    }
    const active = await dbInternal.payment.aggregate({ where: { invoiceId: { in: [invA.id, invB.id] } }, _sum: { amountCents: true } });
    const row = await dbInternal.bankTransaction.findUniqueOrThrow({ where: { id: txId }, select: { allocatedCents: true } });
    expect(row.allocatedCents).toBe(active._sum.amountCents);
    expect((await verifyOrgChain(s.orgId, "UI")).valid).toBe(true);
  });

  it("Online-Zahlung (Stripe): Webhook-, Abgleich- und Planer-Pfad parallel (bezahlt) -> genau eine STRIPE-Zahlung", async () => {
    const s = await newScenario();
    const inv = await invoiceFromQuote(s.orgId, s.quote.id, s.now);
    const suffix = s.orgId.slice(-8);
    const link = await dbInternal.invoicePayLink.create({
      data: { orgId: s.orgId, invoiceId: inv.id, provider: "STRIPE", tokenHash: `race-hash-stripe-${s.orgId}`, tokenEnc: "race-enc", createdBy: "race" },
      select: { id: true },
    });
    const attempt = await dbInternal.paymentProviderAttempt.create({
      data: { orgId: s.orgId, payLinkId: link.id, provider: "STRIPE", amountCents: inv.grossTotalCents, currency: "EUR", status: "OPEN", providerObjectId: `cs_live_Race${suffix}` },
      select: { id: true, providerObjectId: true },
    });
    const state = {
      objectId: attempt.providerObjectId ?? "",
      testMode: false,
      status: "PAID" as const,
      amountCents: inv.grossTotalCents,
      currency: "EUR",
      refundedCents: 0,
      chargedBackCents: 0,
      paidAt: null,
      expiresAt: null,
      attemptId: attempt.id,
      paymentRef: `pi_Race${suffix}`,
    };
    const rs: PromiseSettledResult<unknown>[] = await Promise.allSettled([
      reconcileAttempt(attempt.id, state, { createdBy: "webhook", actor: "race", now: s.now }),
      reconcileAttempt(attempt.id, state, { createdBy: "webhook", actor: "race", now: s.now }),
      reconcileAttempt(attempt.id, state, { createdBy: "scheduler", actor: "race", now: s.now }),
    ]);
    expect(rejected(rs).length, describeFailures(rs)).toBe(0);
    expect(await dbInternal.payment.count({ where: { invoiceId: inv.id, provider: "STRIPE" } })).toBe(1);
    const after = await dbInternal.invoice.findFirstOrThrow({ where: { id: inv.id }, select: { paidAmountCents: true } });
    expect(after.paidAmountCents).toBe(inv.grossTotalCents);
    expect((await verifyOrgChain(s.orgId, "UI")).valid).toBe(true);
  });

  it("Online-Zahlung: drei parallele Abgleiche (bezahlt) + paralleler Bank-Teilbetrag -> Summe <= Rechnungsbetrag, genau eine Anbieter-Zahlung", async () => {
    const s = await newScenario();
    const inv = await invoiceFromQuote(s.orgId, s.quote.id, s.now);
    const link = await dbInternal.invoicePayLink.create({
      data: { orgId: s.orgId, invoiceId: inv.id, provider: "MOLLIE", tokenHash: `race-hash-${s.orgId}`, tokenEnc: "race-enc", createdBy: "race" },
      select: { id: true },
    });
    const attempt = await dbInternal.paymentProviderAttempt.create({
      data: { orgId: s.orgId, payLinkId: link.id, provider: "MOLLIE", amountCents: inv.grossTotalCents, currency: "EUR", status: "OPEN", providerObjectId: `tr_Race${s.orgId.slice(-8)}` },
      select: { id: true, providerObjectId: true },
    });
    const txId = await bankTxFor(s.orgId, 4000);
    const state = {
      objectId: attempt.providerObjectId ?? "",
      testMode: false,
      status: "PAID" as const,
      amountCents: inv.grossTotalCents,
      currency: "EUR",
      refundedCents: 0,
      chargedBackCents: 0,
      paidAt: s.now,
      expiresAt: null,
      attemptId: attempt.id,
      paymentRef: null,
    };
    const rs: PromiseSettledResult<unknown>[] = await Promise.allSettled([
      reconcileAttempt(attempt.id, state, { createdBy: "webhook", actor: "race", now: s.now }),
      reconcileAttempt(attempt.id, state, { createdBy: "webhook", actor: "race", now: s.now }),
      reconcileAttempt(attempt.id, state, { createdBy: "scheduler", actor: "race", now: s.now }),
      confirmBankMatch(s.orgId, txId, { allocations: [{ invoiceId: inv.id, amountCents: 4000 }], expectedAllocatedCents: 0 }, { ...bankOpts, now: s.now }),
    ]);
    for (const f of rejected(rs.slice(3))) {
      expect(f.reason instanceof BankConflictError || f.reason instanceof PaymentError || f.reason instanceof BankAllocationError, String(f.reason)).toBe(true);
    }
    expect(rejected(rs.slice(0, 3)).length, describeFailures(rs.slice(0, 3))).toBe(0);
    expect(await dbInternal.payment.count({ where: { invoiceId: inv.id, provider: "MOLLIE" } })).toBe(1);
    const sum = await dbInternal.payment.aggregate({ where: { invoiceId: inv.id }, _sum: { amountCents: true } });
    expect(sum._sum.amountCents ?? 0).toBeLessThanOrEqual(inv.grossTotalCents);
    const after = await dbInternal.invoice.findFirstOrThrow({ where: { id: inv.id }, select: { paidAmountCents: true } });
    expect(after.paidAmountCents).toBe(sum._sum.amountCents);
    expect((await verifyOrgChain(s.orgId, "UI")).valid).toBe(true);
  });

  it("5 Entwuerfe derselben Organisation parallel festschreiben, dazu ein Storno -> alle gelingen (Kettenkonflikt wird wiederholt), Nummern eindeutig, Kette gueltig", async () => {
    const s = await newScenario();
    const input = () => createInvoiceSchema.parse({
      customerId: s.customerId, type: "INVOICE", taxScheme: "REGULAR", currency: "EUR", deliveryDate: s.now,
      paymentTerms: "Zahlbar innerhalb von 14 Tagen.",
      lines: [{ description: "Leistung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
    });
    const toCancel = await finalizeInvoice((await createDraftInvoice(s.orgId, input(), { now: s.now })).id, { now: s.now });
    // Entwuerfe nacheinander anlegen (Anlegen ist nicht Gegenstand dieses Tests); parallel laufen Festschreiben und Storno.
    const drafts: { id: string }[] = [];
    for (let i = 0; i < N; i++) drafts.push(await createDraftInvoice(s.orgId, input(), { now: s.now }));
    const [fin, cancel] = await Promise.all([
      Promise.allSettled(drafts.map((d) => finalizeInvoice(d.id, { now: s.now }))),
      Promise.allSettled([cancelInvoice(toCancel.id, { orgId: s.orgId, now: s.now })]),
    ]);
    expect(rejected(fin), describeFailures(fin)).toHaveLength(0);
    expect(rejected(cancel), describeFailures(cancel)).toHaveLength(0);
    const numbers = fulfilled(fin).map((r) => r.value.number);
    expect(new Set(numbers).size).toBe(N);
    expect((await verifyOrgChain(s.orgId, "UI")).valid).toBe(true);
  });
});

describe("Buchhaltung unter PostgreSQL (Testjahr 2430)", () => {
  const at = (day: string) => new Date(`2430-${day}T10:00:00.000Z`);
  const RUN = at("06-20");

  /** Je Herkunft hoechstens eine aktive Buchung, Nummern 1..n lueckenlos, alle Aufgaben POSTED/SKIPPED, Kette gueltig. */
  async function expectCleanJournal(orgId: string): Promise<number> {
    const entries = await dbInternal.journalEntry.findMany({ where: { orgId }, select: { origin: true, originId: true, seq: true, fiscalYear: true, reversesEntryId: true } });
    const keys = entries.filter((e) => e.reversesEntryId === null).map((e) => `${e.origin}:${e.originId}`);
    expect(new Set(keys).size).toBe(keys.length);
    const seqs = entries.filter((e) => e.fiscalYear === 2430).map((e) => e.seq).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
    const tasks = await dbInternal.postingTask.findMany({ where: { orgId }, select: { status: true, journalEntryId: true } });
    expect(tasks.filter((t) => t.status !== "POSTED" && t.status !== "SKIPPED")).toEqual([]);
    const ids = tasks.map((t) => t.journalEntryId).filter((id): id is string => id !== null);
    expect(new Set(ids).size).toBe(ids.length);
    expect((await verifyOrgChain(orgId, "UI")).valid).toBe(true);
    return entries.length;
  }

  async function enable(orgId: string): Promise<void> {
    await saveDatevSettings(orgId, { consultantNumber: 1001, clientNumber: 1 }, "test");
    await confirmDatevMapping(orgId, "Zuordnung geprüft", "test");
    await setAccountingEnabled(orgId, true, "test", { env: { ACCOUNTING_ENABLE: "1" }, now: at("06-01") });
  }

  it("5 parallele Buchungslaeufe derselben Org mit 30 Aufgaben -> jede Herkunft genau eine Buchung, Nummern lueckenlos, Kette gueltig", async () => {
    const o = await mkPostingOrg({ year: 2430, name: "Race Buchung GmbH" });
    for (let i = 0; i < 15; i++) {
      const inv = await mkPostingInvoice(o, at("03-02"));
      await pay(o, inv.id, inv.grossCents, at("03-05"));
    }
    expect(await dbInternal.postingTask.count({ where: { orgId: o.orgId, status: "PENDING" } })).toBe(30);
    const rs = await parallel(() => runPostingTasks({ orgId: o.orgId, now: RUN }));
    expect(rejected(rs), describeFailures(rs)).toHaveLength(0);
    expect(fulfilled(rs).reduce((s, r) => s + r.value.posted, 0)).toBe(30);
    expect(await expectCleanJournal(o.orgId)).toBe(30);
  });

  it("5 parallele recordPayment auf verschiedene Rechnungen waehrend eines Laufs -> alle Aufgaben POSTED, keine doppelte Buchung", async () => {
    const o = await mkPostingOrg({ year: 2430, name: "Race Zahlung GmbH" });
    const invoices: { id: string; grossCents: number }[] = [];
    for (let i = 0; i < 10; i++) invoices.push(await mkPostingInvoice(o, at("03-02")));
    const [run, payments] = await Promise.all([
      Promise.allSettled([runPostingTasks({ orgId: o.orgId, now: RUN }), runPostingTasks({ orgId: o.orgId, now: RUN })]),
      parallel((i) => pay(o, invoices[i].id, invoices[i].grossCents, at("03-05"))),
    ]);
    expect(rejected(run), describeFailures(run)).toHaveLength(0);
    expect(rejected(payments), describeFailures(payments)).toHaveLength(0);
    // Waehrend des Laufs angelegte Aufgaben bucht spaetestens der naechste Lauf.
    await runPostingTasks({ orgId: o.orgId, now: RUN });
    expect(await dbInternal.postingTask.count({ where: { orgId: o.orgId, origin: "PAYMENT" } })).toBe(N);
    expect(await expectCleanJournal(o.orgId)).toBe(10 + N);
  });

  it("2 parallele Bestandsaufbauten -> gleiche Buchungszahl wie ein Lauf, keine doppelte Aufgabe", async () => {
    const build = async (name: string) => {
      const o = await mkPostingOrg({ year: 2430, enabled: false, name });
      for (let i = 0; i < 8; i++) {
        const inv = await mkPostingInvoice(o, at("03-02"), { skonto: i % 2 === 0 });
        await pay(o, inv.id, i % 2 === 0 ? 11662 : inv.grossCents, at("03-05"), { applySkonto: i % 2 === 0 });
      }
      await enable(o.orgId);
      return o;
    };
    const single = await build("Race Bestand Eins GmbH");
    const one = await runAccountingBackfill(single.orgId, { now: RUN });
    const twin = await build("Race Bestand Zwei GmbH");
    const rs = await Promise.allSettled([runAccountingBackfill(twin.orgId, { now: RUN }), runAccountingBackfill(twin.orgId, { now: RUN })]);
    expect(rejected(rs), describeFailures(rs)).toHaveLength(0);
    const results = fulfilled(rs).map((r) => r.value);
    expect(results[0].enqueued + results[1].enqueued).toBe(one.enqueued);
    expect(await dbInternal.postingTask.count({ where: { orgId: twin.orgId } })).toBe(one.enqueued);
    const count = await expectCleanJournal(twin.orgId);
    expect(count).toBe(await expectCleanJournal(single.orgId));
    expect(count).toBe(one.posted);
  });
});

describe("Buchhaltung Eingangsseite, Perioden und Klaerung unter PostgreSQL (Testjahr 2453)", () => {
  const Y = 2453;
  const NOW = new Date(Date.UTC(Y, 5, 1, 8, 0, 0));
  const LINES: AllocationLineInput[] = [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19", text: "Papier" }];
  const GROSS = grossOf(LINES); // 11.900

  const codeOf = (r: PromiseRejectedResult): string => {
    const e: unknown = r.reason;
    if (e instanceof AccountingError) return e.code;
    if (e instanceof IncomingWorkflowError) return e.code;
    return `OTHER:${String(e)}`;
  };
  const codes = (rs: PromiseSettledResult<unknown>[]) => rejected(rs).map(codeOf);

  async function mkEnabled(name: string, start?: string) {
    return setupAccountingOrg({ year: Y, enabled: true, name, ...(start ? { start } : {}) });
  }
  /** Eingangsbeleg mit gespeicherter Kontierung, noch nicht gebucht. */
  async function allocated(orgId: string, supplier: string | null, day = "03-10"): Promise<string> {
    const id = await mkIncoming(orgId, { issueDate: new Date(Date.UTC(Y, Number(day.slice(0, 2)) - 1, Number(day.slice(3)), 10)), grossCents: GROSS, supplierContactId: supplier });
    await saveIncomingAllocation(orgId, id, { lines: LINES }, "test", { now: NOW });
    return id;
  }
  async function expectJournalClean(orgId: string): Promise<void> {
    const entries = await dbInternal.journalEntry.findMany({ where: { orgId }, select: { origin: true, originId: true, seq: true, fiscalYear: true, reversesEntryId: true } });
    const keys = entries.filter((e) => e.reversesEntryId === null && e.originId !== null).map((e) => `${e.origin}:${e.originId}`);
    expect(new Set(keys).size).toBe(keys.length);
    const seqs = entries.filter((e) => e.fiscalYear === Y).map((e) => e.seq).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
    expect((await verifyOrgChain(orgId, "UI")).valid).toBe(true);
  }

  it("(a) 5 parallele bookIncomingInvoice desselben Belegs -> genau eine Buchung, die uebrigen INCOMING_BOOKED/DUPLICATE_ORIGIN", async () => {
    const o = await mkEnabled("Race Eingang Buchen");
    const id = await allocated(o.orgId, await mkSupplier(o.orgId));
    const rs = await parallel(() => bookIncomingInvoice(o.orgId, id, { mode: "OPEN" }, "test", { now: NOW }));
    expect(fulfilled(rs)).toHaveLength(1);
    for (const c of codes(rs)) expect(["INCOMING_BOOKED", "DUPLICATE_ORIGIN"], describeFailures(rs)).toContain(c);
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "INCOMING", originId: id } })).toBe(1);
    const row = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id }, select: { bookedEntryId: true } });
    expect(row.bookedEntryId).toBe(fulfilled(rs)[0].value.entryId);
    await expectJournalClean(o.orgId);
  });

  it("(a2) Buchen parallel zu Kopfdaten aendern und Ablehnen -> Beleg entweder gebucht (Kreditor = Lieferant, nicht abgelehnt) oder ungebucht", async () => {
    const o = await mkEnabled("Race Eingang Kopf");
    const supplierA = await mkSupplier(o.orgId, "Lieferant A GmbH");
    const supplierB = await mkSupplier(o.orgId, "Lieferant B GmbH");
    for (let round = 0; round < 4; round++) {
      const id = await allocated(o.orgId, supplierA);
      const rs = await Promise.allSettled([
        bookIncomingInvoice(o.orgId, id, { mode: "OPEN" }, "test", { now: NOW }),
        updateIncomingInvoice(o.orgId, id, { supplierContactId: supplierB }, "test", NOW),
        changeIncomingStatus(o.orgId, id, { action: "REJECT", reason: "Doppelt erfasst" }, "test", NOW),
        bookIncomingInvoice(o.orgId, id, { mode: "OPEN" }, "test", { now: NOW }),
      ]);
      const row = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id }, select: { bookedEntryId: true, status: true, supplierContactId: true } });
      const entries = await dbInternal.journalEntry.findMany({ where: { orgId: o.orgId, origin: "INCOMING", originId: id }, select: { id: true, lines: { select: { accountNumber: true, customerId: true } } } });
      if (row.bookedEntryId !== null) {
        expect(entries.map((e) => e.id)).toEqual([row.bookedEntryId]);
        expect(row.status, describeFailures(rs)).not.toBe("REJECTED");
        const payables = await systemAccount(o.orgId, "PAYABLES");
        expect(entries[0].lines.find((l) => l.accountNumber === payables)?.customerId).toBe(row.supplierContactId);
      } else {
        expect(entries).toHaveLength(0);
      }
      // Gewinnt das Ablehnen vor beiden Buchungen, scheitern diese mit INCOMING_NOT_BOOKABLE (abgelehnter Beleg).
      for (const r of rejected(rs)) expect(["INCOMING_BOOKED", "INCOMING_NOT_BOOKABLE", "DUPLICATE_ORIGIN", "STATUS_CONFLICT", "STATUS_LOCKED", "INVALID_TRANSITION"], codeOf(r)).toContain(codeOf(r));
    }
    await expectJournalClean(o.orgId);
  });

  it("(b) 5 parallele recordIncomingPayment je 40 % -> hoechstens zwei erfolgreich, Summe <= Kreditorbetrag, Rest OVERPAYMENT", async () => {
    const o = await mkEnabled("Race Eingang Zahlung");
    const bank = await systemAccount(o.orgId, "BANK");
    const f = await bookedIncomingFixture({ orgId: o.orgId, year: Y, lines: LINES, mode: "OPEN", now: NOW });
    const part = Math.floor((f.grossCents * 40) / 100);
    const rs = await parallel(() =>
      recordIncomingPayment(o.orgId, f.incomingId, { amountCents: part, paidAt: `${Y}-03-20`, moneyAccountNumber: bank, idempotencyKey: randomUUID() }, "test", { now: NOW }),
    );
    expect(fulfilled(rs).length).toBeLessThanOrEqual(2);
    expect(fulfilled(rs).length, describeFailures(rs)).toBeGreaterThanOrEqual(1);
    for (const c of codes(rs)) expect(c).toBe("OVERPAYMENT");
    const active = await dbInternal.incomingPayment.findMany({ where: { orgId: o.orgId, incomingInvoiceId: f.incomingId, reversesPaymentId: null }, select: { amountCents: true, skontoCents: true } });
    expect(active.reduce((s, p) => s + p.amountCents + p.skontoCents, 0)).toBeLessThanOrEqual(f.grossCents);
    expect(active).toHaveLength(fulfilled(rs).length);
    await expectJournalClean(o.orgId);
  });

  it("(b2) 5 parallele recordIncomingPayment mit gleichem idempotencyKey -> eine Zahlung, die uebrigen Wiederholung", async () => {
    const o = await mkEnabled("Race Eingang Idempotenz");
    const bank = await systemAccount(o.orgId, "BANK");
    const f = await bookedIncomingFixture({ orgId: o.orgId, year: Y, lines: LINES, mode: "OPEN", now: NOW });
    const idempotencyKey = randomUUID();
    const rs = await parallel(() => recordIncomingPayment(o.orgId, f.incomingId, { amountCents: 5000, paidAt: `${Y}-03-20`, moneyAccountNumber: bank, idempotencyKey }, "test", { now: NOW }));
    expect(rejected(rs), describeFailures(rs)).toHaveLength(0);
    expect(new Set(fulfilled(rs).map((r) => r.value.paymentId)).size).toBe(1);
    expect(fulfilled(rs).filter((r) => !r.value.replayed)).toHaveLength(1);
    expect(await dbInternal.incomingPayment.count({ where: { orgId: o.orgId, incomingInvoiceId: f.incomingId } })).toBe(1);
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "INCOMING_PAYMENT" } })).toBe(1);
    await expectJournalClean(o.orgId);
  });

  it("(c) closePeriod parallel zu 5 Belegbuchungen im Monat -> jede Buchung vor dem Abschluss oder PERIOD_CLOSED, Nummern lueckenlos, Kette gueltig", async () => {
    for (const name of ["Race Periode Eins", "Race Periode Zwei", "Race Periode Drei"]) {
      const o = await mkEnabled(name, `${Y}-03-01`);
      const supplier = await mkSupplier(o.orgId);
      const ids: string[] = [];
      for (let i = 0; i < N; i++) ids.push(await allocated(o.orgId, supplier));
      const [close, ...books] = await Promise.allSettled([
        closePeriod(o.orgId, Y, 3, "test", { now: NOW }),
        ...ids.map((id) => bookIncomingInvoice(o.orgId, id, { mode: "OPEN" }, "test", { now: NOW })),
      ]);
      expect(close.status, String(close.status === "rejected" ? close.reason : "")).toBe("fulfilled");
      for (const r of books) if (r.status === "rejected") expect(codeOf(r)).toBe("PERIOD_CLOSED");
      // Reihenfolge ueber die ChangeLog-Kette: jede erfolgreiche Buchung liegt vor dem Abschluss.
      const closeLog = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: o.orgId, entity: "ACCOUNTING_PERIOD", action: "CLOSE" }, select: { id: true } });
      const bookLogs = await dbInternal.changeLog.findMany({ where: { orgId: o.orgId, entity: "INCOMING_INVOICE", action: "BOOK" }, select: { id: true } });
      expect(bookLogs).toHaveLength(books.filter((r) => r.status === "fulfilled").length);
      for (const l of bookLogs) expect(l.id < closeLog.id).toBe(true);
      expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "INCOMING" } })).toBe(bookLogs.length);
      await expectJournalClean(o.orgId);
    }
  });

  it("(d) 3 parallele createManualEntry mit gleicher Idempotenz-Id -> eine Buchung, die uebrigen Wiederholung", async () => {
    const o = await mkEnabled("Race Handbuchung");
    const input = {
      mode: "CATEGORY",
      categoryKey: "PRIVATENTNAHME",
      flow: "OUT",
      grossCents: 20000,
      moneyAccountNumber: await systemAccount(o.orgId, "BANK"),
      date: `${Y}-03-10`,
      text: "Handbuchung Race",
      reason: "Beleg liegt in Papierform vor",
      idempotencyKey: `race-manual-${Y}-0001`,
    };
    const rs = await Promise.allSettled([0, 1, 2].map(() => createManualEntry(o.orgId, input, "test", { now: NOW })));
    expect(rejected(rs), describeFailures(rs)).toHaveLength(0);
    expect(new Set(fulfilled(rs).map((r) => r.value.id)).size).toBe(1);
    expect(fulfilled(rs).filter((r) => !r.value.replayed)).toHaveLength(1);
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, originKey: `MANUAL:${input.idempotencyKey}` } })).toBe(1);
    await expectJournalClean(o.orgId);
  });

  it("(e) resolveManually, Erledigen, Wiederholen und Lauf parallel auf dieselbe Aufgabe -> hoechstens eine aktive Buchung je Herkunft, Aufgabe konsistent", async () => {
    const o = await mkPostingOrg({ year: Y, name: "Race Klaeren" });
    const at = (day: string) => new Date(`${Y}-${day}T10:00:00.000Z`);
    for (let round = 0; round < 3; round++) {
      const inv = await mkPostingInvoice(o, at("03-02"));
      const task = await dbInternal.postingTask.findFirstOrThrow({ where: { orgId: o.orgId, origin: "INVOICE", originId: inv.id }, select: { id: true } });
      await dbInternal.postingTask.update({ where: { id: task.id }, data: { status: "BLOCKED", reasonCode: "MANUAL_REQUIRED", reasonText: "Fest", attempts: 1 }, select: { id: true } });
      const money = (await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId: o.orgId, archived: false, kind: "MONEY" }, orderBy: { number: "asc" }, select: { number: true } })).number;
      const revenue = (await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId: o.orgId, archived: false, kind: "REVENUE" }, orderBy: { number: "asc" }, select: { number: true } })).number;
      const lines = [
        { accountNumber: money, side: "D" as const, amountCents: inv.grossCents },
        { accountNumber: revenue, side: "C" as const, amountCents: inv.grossCents },
      ];
      const opts = { now: at("06-20") };
      const rs = await Promise.allSettled([
        resolveManually(o.orgId, task.id, { reason: "Handbuchung wegen Fremdwaehrung", lines }, "test", opts),
        resolveManually(o.orgId, task.id, { reason: "Handbuchung wegen Fremdwaehrung", lines }, "test", opts),
        dismissTask(o.orgId, task.id, { reason: "Nicht mehr noetig" }, "test", opts),
        retryTasks(o.orgId, { ids: [task.id] }, "test", opts),
        runPostingTasks({ orgId: o.orgId, now: at("06-20") }),
        runPostingTasks({ orgId: o.orgId, now: at("06-20") }),
      ]);
      for (const r of rejected(rs)) expect(["TASK_STATE", "DUPLICATE_ORIGIN"], codeOf(r)).toContain(codeOf(r));
      await runPostingTasks({ orgId: o.orgId, now: at("06-20") });
      const final = await dbInternal.postingTask.findUniqueOrThrow({ where: { id: task.id }, select: { status: true, journalEntryId: true } });
      const active = await dbInternal.journalEntry.findMany({ where: { orgId: o.orgId, origin: "INVOICE", originId: inv.id, reversesEntryId: null }, select: { id: true } });
      if (final.status === "POSTED") expect(active.map((e) => e.id)).toEqual([final.journalEntryId]);
      else {
        expect(final.status).toBe("SKIPPED");
        expect(active).toHaveLength(0);
      }
    }
    const tasks = await dbInternal.postingTask.findMany({ where: { orgId: o.orgId }, select: { status: true } });
    expect(tasks.filter((t) => t.status !== "POSTED" && t.status !== "SKIPPED")).toEqual([]);
    await expectJournalClean(o.orgId);
  });
});

describe("Bank-Zuordnung, Rechnungsabgleich, Kasse, Autobuchung und Nachlese unter PostgreSQL (Testjahr 2474)", () => {
  const Y = 2474;
  const NOW = new Date(Date.UTC(Y, 5, 1, 8, 0, 0));
  const AT = new Date(`${Y}-03-02T10:00:00.000Z`);
  const optsAssign = { now: NOW, createdBy: "user" as const };
  const confirmOpts = { actor: "race", createdBy: "api" as const, now: NOW };
  const REASON = "Zuordnung war falsch, bitte neu";
  const key = () => `race-${randomUUID()}`;
  const LINES: AllocationLineInput[] = [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19", text: "Papier" }];

  const mkOrg = (name: string) => mkBankAccountingOrg({ year: Y, name: `${name} ${randomUUID().slice(0, 4)}` });
  const assign = (o: BankAccountingOrg, txId: string, expected: number, lines: unknown[], idem = key()) =>
    assignBankTransaction(o.orgId, txId, { expectedAllocatedCents: expected, idempotencyKey: idem, assignments: lines }, "race", optsAssign);
  const category = (categoryKey: string, amountCents: number, extra: Record<string, unknown> = {}) => ({ target: "CATEGORY", categoryKey, amountCents, ...extra });
  const codesOf = (rs: PromiseSettledResult<unknown>[]) => rejected(rs).map((r) => failureCode(r.reason));
  async function expectCleanBank(o: BankAccountingOrg, txIds: readonly string[]): Promise<void> {
    for (const id of txIds) {
      const inv = await allocationInvariant(o.orgId, id);
      expect(inv, `Invariante ${id}`).toMatchObject({ ok: true });
      const row = await dbInternal.bankTransaction.findUniqueOrThrow({ where: { id }, select: { amountCents: true, allocatedCents: true } });
      expect(row.allocatedCents).toBeGreaterThanOrEqual(0);
      expect(row.allocatedCents).toBeLessThanOrEqual(row.amountCents);
    }
    const entries = await dbInternal.journalEntry.findMany({ where: { orgId: o.orgId }, select: { origin: true, originId: true, seq: true, fiscalYear: true, reversesEntryId: true } });
    const keys = entries.filter((e) => e.reversesEntryId === null && e.originId !== null).map((e) => `${e.origin}:${e.originId}`);
    expect(new Set(keys).size).toBe(keys.length);
    const seqs = entries.filter((e) => e.fiscalYear === Y).map((e) => e.seq).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
    expect((await verifyOrgChain(o.orgId, "UI")).valid).toBe(true);
  }
  /** Gebuchter Eingangsbeleg (offen). */
  const incoming = (o: BankAccountingOrg) => bookedIncomingFixture({ orgId: o.orgId, year: Y, lines: LINES, mode: "OPEN", now: NOW });
  const payLine = (incomingInvoiceId: string, amountCents: number) => ({ target: "INCOMING_PAYMENT", incomingInvoiceId, amountCents, skontoCents: 0 });

  it("(a) 3 parallele Zuordnungen desselben Umsatzes zum vollen Betrag -> eine erfolgreich, Rest BANK_CONFLICT/BANK_OVERALLOCATION, Invariante", async () => {
    const o = await mkOrg("Race Bank Voll");
    for (let round = 0; round < 3; round++) {
      const txId = await mkAccountingTx(o, { amountCents: 10000, day: `${Y}-03-10`, direction: "DBIT" });
      const rs = await Promise.allSettled([0, 1, 2].map(() => assign(o, txId, 0, [category("BANKGEBUEHREN", 10000)])));
      expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
      // Der Verlierer sieht je nach Zeitpunkt den geaenderten Stand (Konflikt/Ueberzuordnung) oder den bereits abgeschlossenen Umsatz.
      for (const c of codesOf(rs)) expect(["BANK_CONFLICT", "BANK_OVERALLOCATION", "BANK_TX_NOT_ASSIGNABLE"], c).toContain(c);
      expect(await txState(txId)).toEqual({ status: "MATCHED", allocatedCents: 10000 });
      expect(await dbInternal.bankAssignment.count({ where: { transactionId: txId, kind: "ASSIGN" } })).toBe(1);
      expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "BANK", originId: (await assignmentsOf(txId))[0]!.id } })).toBe(1);
      await expectCleanBank(o, [txId]);
    }
  });

  it("(b) confirmBankMatch (60 %) parallel zu Kategorie-Zuordnung (60 %) auf derselben Gutschrift -> eine erfolgreich, allocatedCents <= Betrag", async () => {
    const o = await mkOrg("Race Bank Abgleich");
    for (let round = 0; round < 4; round++) {
      const inv = await mkPostingInvoice(o, AT);
      const txId = await mkAccountingTx(o, { amountCents: 10000, day: `${Y}-03-10`, direction: "CRDT" });
      const rs: PromiseSettledResult<unknown>[] = await Promise.allSettled([
        confirmBankMatch(o.orgId, txId, { allocations: [{ invoiceId: inv.id, amountCents: 6000 }], expectedAllocatedCents: 0 }, confirmOpts),
        assign(o, txId, 0, [category("ZINSERTRAG", 6000)]),
      ]);
      expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
      for (const c of codesOf(rs)) expect(["BANK_CONFLICT", "BANK_OVERALLOCATION"], c).toContain(c);
      expect(await txState(txId)).toEqual({ status: "PARTIAL", allocatedCents: 6000 });
      const matches = await dbInternal.bankMatch.count({ where: { transactionId: txId, kind: "PAYMENT" } });
      const assigned = await dbInternal.bankAssignment.count({ where: { transactionId: txId, kind: "ASSIGN" } });
      expect(matches + assigned).toBe(1);
      await expectCleanBank(o, [txId]);
    }
  });

  it("(c) zwei Belastungen je 70 % parallel auf denselben Eingangsbeleg (INCOMING_PAYMENT) -> eine erfolgreich, die andere OVERPAYMENT", async () => {
    const o = await mkOrg("Race Bank Eingang Ueberzahlung");
    for (let round = 0; round < 3; round++) {
      const f = await incoming(o);
      const part = Math.floor((f.grossCents * 70) / 100);
      const t1 = await mkAccountingTx(o, { amountCents: part, day: `${Y}-03-20`, direction: "DBIT" });
      const t2 = await mkAccountingTx(o, { amountCents: part, day: `${Y}-03-20`, direction: "DBIT" });
      const rs = await Promise.allSettled([t1, t2].map((t) => assign(o, t, 0, [payLine(f.incomingId, part)])));
      expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
      expect(codesOf(rs)).toEqual(["OVERPAYMENT"]);
      const paid = await dbInternal.incomingPayment.findMany({ where: { orgId: o.orgId, incomingInvoiceId: f.incomingId, reversesPaymentId: null }, select: { amountCents: true, skontoCents: true } });
      expect(paid).toHaveLength(1);
      expect(paid.reduce((s, p) => s + p.amountCents + p.skontoCents, 0)).toBeLessThanOrEqual(f.grossCents);
      const states = [await txState(t1), await txState(t2)];
      expect(states.filter((x) => x.status === "MATCHED" && x.allocatedCents === part)).toHaveLength(1);
      expect(states.filter((x) => x.status === "OPEN" && x.allocatedCents === 0)).toHaveLength(1);
      await expectCleanBank(o, [t1, t2]);
    }
  });

  it("(d) 5 parallele Kassenausgaben je 30 % des Bestands -> hoechstens 3, Bestand >= 0, Kassennummern lueckenlos", async () => {
    const o = await mkOrg("Race Kasse");
    const book = await createCashBook(o.orgId, { name: "Ladenkasse" }, "race", { now: NOW });
    await addCashEntry(o.orgId, { cashBookId: book.id, date: `${Y}-03-01`, direction: "IN", amountCents: 10000, categoryKey: "PRIVATEINLAGE", text: "Einlage", idempotencyKey: key() }, "race", { now: NOW });
    const rs = await parallel(() =>
      addCashEntry(o.orgId, { cashBookId: book.id, date: `${Y}-03-10`, direction: "OUT", amountCents: 3000, categoryKey: "PRIVATENTNAHME", text: "Entnahme", idempotencyKey: key() }, "race", { now: NOW }),
    );
    expect(fulfilled(rs), describeFailures(rs)).toHaveLength(3);
    for (const c of codesOf(rs)) expect(c).toBe("CASH_NEGATIVE");
    expect(await accountBalance(o.orgId, 1000)).toBe(10000 - 3000 * fulfilled(rs).length);
    expect(await accountBalance(o.orgId, 1000)).toBeGreaterThanOrEqual(0);
    const seqs = (await dbInternal.cashEntry.findMany({ where: { cashBookId: book.id }, select: { seq: true } })).map((e) => e.seq).sort((a, b) => a - b);
    expect(seqs).toEqual([1, 2, 3, 4]);
    await expectCleanBank(o, []);
  });

  it("(e) Zuordnung (Replay-Key) parallel zur Rücknahme derselben Zuordnung -> konsistent, genau ein UNDO", async () => {
    const o = await mkOrg("Race Bank Ruecknahme");
    for (let round = 0; round < 3; round++) {
      const txId = await mkAccountingTx(o, { amountCents: 8000, day: `${Y}-03-12`, direction: "DBIT" });
      const idem = key();
      const first = await assign(o, txId, 0, [category("BANKGEBUEHREN", 8000)], idem);
      const assignmentId = first.assignments[0]!.id;
      const undoKey = key();
      const undo = (k: string) => undoBankAssignment(o.orgId, txId, { assignmentId, reason: REASON, idempotencyKey: k }, "race", { now: NOW });
      const rs = await Promise.allSettled([undo(undoKey), undo(undoKey), assign(o, txId, 0, [category("BANKGEBUEHREN", 8000)], idem), undo(key())]);
      // Nur die zweite Rücknahme mit anderem Schlüssel scheitert fachlich (Zuordnung schon zurückgenommen).
      for (const r of rejected(rs)) expect(failureCode(r.reason), String(r.reason)).toBe("ASSIGNMENT_STATE");
      const rows = await assignmentsOf(txId);
      expect(rows.filter((r) => r.kind === "UNDO"), JSON.stringify(rows.map((r) => r.kind))).toHaveLength(1);
      expect(rows.filter((r) => r.kind === "ASSIGN")).toHaveLength(1);
      expect(await txState(txId)).toEqual({ status: "OPEN", allocatedCents: 0 });
      // Genau Original- und Gegenbuchung, keine weitere.
      expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "BANK", originId: assignmentId } })).toBe(2);
      await expectCleanBank(o, [txId]);
    }
  });

  /** Firma mit Gebuehrenregel (ohne Belegpflicht, Autobuchung bis 10 EUR) und n Gebuehrenumsaetzen. */
  async function autoBookSetup(name: string, n: number) {
    const o = await mkOrg(name);
    await dbInternal.bookingCategory.updateMany({ where: { orgId: o.orgId, key: { in: ["BANKGEBUEHREN", "ZINSERTRAG"] } }, data: { receiptRequired: false } });
    const rule = await createBankRule(o.orgId, { name: "Kontoführung", direction: "DBIT", textContains: "Kontoführung", categoryKey: "BANKGEBUEHREN" }, "race", { now: NOW });
    await setRuleAutoBook(o.orgId, rule.id, { enabled: true, maxCents: 1000, confirm: true }, "race", { now: new Date("2000-01-01T00:00:00.000Z") });
    const txIds: string[] = [];
    for (let i = 0; i < n; i++) txIds.push(await mkAccountingTx(o, { amountCents: 490, day: `${Y}-03-10`, direction: "DBIT", remittance: "Entgelt Kontoführung 03", counterpartyIban: "GB82WEST12345698765432" }));
    return { o, ruleId: rule.id, txIds };
  }
  const hitsOf = (transactionId: string) => dbInternal.bankRuleHit.findMany({ where: { transactionId }, select: { ruleId: true, outcome: true, reasonCode: true, assignmentId: true } });

  it("(f) runAutoBook zweimal parallel -> je Umsatz hoechstens eine Zuordnung, genau ein Treffer AUTO_BOOKED", async () => {
    const { o, txIds } = await autoBookSetup("Race Autobuchung", 4);
    const rs = await Promise.allSettled([runAutoBook(o.orgId, { now: NOW }), runAutoBook(o.orgId, { now: NOW })]);
    expect(rejected(rs), describeFailures(rs)).toHaveLength(0);
    const results = fulfilled(rs).map((r) => r.value);
    expect(results.reduce((s, r) => s + r.errors, 0)).toBe(0);
    expect(results.reduce((s, r) => s + r.booked, 0)).toBe(txIds.length);
    for (const txId of txIds) {
      const rows = await assignmentsOf(txId);
      expect(rows.map((r) => r.kind)).toEqual(["ASSIGN"]);
      const booked = (await hitsOf(txId)).filter((h) => h.outcome === "AUTO_BOOKED");
      expect(booked).toEqual([expect.objectContaining({ assignmentId: rows[0]!.id })]);
      expect(await txState(txId)).toEqual({ status: "MATCHED", allocatedCents: 490 });
    }
    await expectCleanBank(o, txIds);
  });

  it("(f2) Autobuchungslauf parallel zu Regel archivieren/aendern/Autobuchung ausschalten -> hoechstens eine Zuordnung je Umsatz, Treffer passen zur Zuordnung", async () => {
    for (const change of ["archive", "update", "disable"] as const) {
      const { o, ruleId, txIds } = await autoBookSetup(`Race Autobuchung Regel ${change}`, 4);
      const changeRule =
        change === "archive"
          ? archiveBankRule(o.orgId, ruleId, "race", { now: NOW })
          : change === "update"
            ? updateBankRule(o.orgId, ruleId, { textContains: "Anderes Stichwort" }, "race", { now: NOW })
            : setRuleAutoBook(o.orgId, ruleId, { enabled: false, confirm: true }, "race", { now: NOW });
      const rs = await Promise.allSettled([runAutoBook(o.orgId, { now: NOW }), runAutoBook(o.orgId, { now: NOW }), changeRule]);
      for (const r of rejected(rs)) expect(r.reason, String(r.reason)).toBeInstanceOf(AccountingError);
      for (const r of fulfilled(rs.slice(0, 2) as PromiseSettledResult<Awaited<ReturnType<typeof runAutoBook>>>[])) expect(r.value.errors).toBe(0);
      for (const txId of txIds) {
        const rows = (await assignmentsOf(txId)).filter((r) => r.kind === "ASSIGN");
        expect(rows.length).toBeLessThanOrEqual(1);
        const booked = (await hitsOf(txId)).filter((h) => h.outcome === "AUTO_BOOKED");
        expect(booked.map((h) => h.assignmentId)).toEqual(rows.map((r) => r.id));
        expect(await txState(txId)).toEqual(rows.length === 1 ? { status: "MATCHED", allocatedCents: 490 } : { status: "OPEN", allocatedCents: 0 });
      }
      await expectCleanBank(o, txIds);
    }
  });

  it("(g) Nachlese derselben Datei parallel -> verschiedene n (Datei-Hash), keine doppelten Umsaetze", async () => {
    const file = readFileSync(path.join(process.cwd(), "test/fixtures/camt/camt053-v08-belastungen.xml"));
    const o = await setupAccountingOrg({ year: Y, enabled: false, name: `Race Nachlese ${randomUUID().slice(0, 4)}` });
    const opts = { actor: "race", source: "API" as const, now: NOW };
    const first = await importBankStatement(o.orgId, file, opts);
    expect(first.importedCount).toBe(5);
    await dbInternal.accountingSettings.update({ where: { orgId: o.orgId }, data: { enabled: true }, select: { id: true } });
    const rs = await parallel(() => importBankStatement(o.orgId, file, { ...opts, mode: "SUPPLEMENT" }));
    for (const r of rejected(rs)) expect(r.reason, String(r.reason)).toBeInstanceOf(BankImportDuplicateError);
    // Genau ein Lauf ergaenzt die fehlenden Umsaetze, die uebrigen finden nichts Neues.
    expect(fulfilled(rs).filter((r) => r.value.importedCount > 0), describeFailures(rs)).toHaveLength(1);
    expect(fulfilled(rs).filter((r) => r.value.importedCount === 0).length + 1 + rejected(rs).length).toBe(N);
    const imports = await dbInternal.bankStatementImport.findMany({ where: { orgId: o.orgId, mode: "SUPPLEMENT" }, select: { fileSha256: true, importedCount: true, sourceSha256: true } });
    expect(imports).toHaveLength(fulfilled(rs).length);
    expect(new Set(imports.map((i) => i.fileSha256)).size).toBe(imports.length);
    // Abgeleitete Datei-Hashes: n = 1..Anzahl, ohne Luecke und ohne Doppel.
    const source = imports[0]?.sourceSha256 ?? "";
    expect(source).toMatch(/^[0-9a-f]{64}$/);
    expect(imports.map((i) => i.fileSha256).sort()).toEqual(Array.from({ length: imports.length }, (_, i) => supplementFileSha256(source, i + 1)).sort());
    expect(imports.reduce((s, i) => s + i.importedCount, 0)).toBe(4);
    const txs = await dbInternal.bankTransaction.findMany({ where: { orgId: o.orgId }, select: { fingerprint: true } });
    expect(txs).toHaveLength(9);
    expect(new Set(txs.map((t) => t.fingerprint)).size).toBe(9);
  });

  it("(h) closePeriod parallel zu 5 Zuordnungen im Monat -> jede Zuordnung vor dem Abschluss oder PERIOD_CLOSED, keine Buchung nach closedAt", async () => {
    for (const name of ["Race Periode Bank Eins", "Race Periode Bank Zwei", "Race Periode Bank Drei"]) {
      const o = await mkOrg(name);
      await closeMonth(o.orgId, Y, 1);
      await closeMonth(o.orgId, Y, 2);
      const txIds: string[] = [];
      for (let i = 0; i < N; i++) txIds.push(await mkAccountingTx(o, { amountCents: 1000 + i, day: `${Y}-03-10`, direction: "DBIT" }));
      const [close, ...assigns] = await Promise.allSettled([
        closePeriod(o.orgId, Y, 3, "race", { now: NOW }),
        ...txIds.map((t, i) => assign(o, t, 0, [category("BANKGEBUEHREN", 1000 + i)])),
      ]);
      expect(close.status, String(close.status === "rejected" ? close.reason : "")).toBe("fulfilled");
      for (const r of assigns) if (r.status === "rejected") expect(failureCode(r.reason)).toBe("PERIOD_CLOSED");
      const closeLog = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: o.orgId, entity: "ACCOUNTING_PERIOD", action: "CLOSE" }, select: { id: true } });
      const assignLogs = await dbInternal.changeLog.findMany({ where: { orgId: o.orgId, entity: "BANK_TRANSACTION", action: "ASSIGN" }, select: { id: true } });
      expect(assignLogs).toHaveLength(assigns.filter((r) => r.status === "fulfilled").length);
      for (const l of assignLogs) expect(l.id < closeLog.id).toBe(true);
      const period = await dbInternal.accountingPeriod.findUniqueOrThrow({ where: { orgId_year_month: { orgId: o.orgId, year: Y, month: 3 } }, select: { closedAt: true } });
      const bankEntries = await dbInternal.journalEntry.findMany({ where: { orgId: o.orgId, origin: "BANK" }, select: { createdAt: true, bookingDate: true } });
      expect(bankEntries).toHaveLength(assignLogs.length);
      // Keine Buchung im geschlossenen Monat, die nach dem Abschluss entstanden ist.
      for (const e of bankEntries) expect(e.createdAt.getTime()).toBeLessThanOrEqual(period.closedAt?.getTime() ?? 0);
      expect(period.closedAt).not.toBeNull();
      await expectCleanBank(o, txIds);
    }
  });

  it("(i) Sperrreihenfolge: Zuordnung, reverseIncomingPayment und confirmBankMatch parallel -> kein Deadlock (Zeitgrenze), konsistent", async () => {
    const o = await mkOrg("Race Sperrreihenfolge");
    // Direkte Zahlung nur auf ein Geldkonto ohne IBAN (mit IBAN nur ueber die Bankzuordnung).
    const bank = await mkMoneyAccount(o.orgId, 1230, null);
    for (let round = 0; round < 6; round++) {
      const f = await incoming(o);
      const manual = await recordIncomingPayment(o.orgId, f.incomingId, { amountCents: Math.floor(f.grossCents * 0.3), paidAt: `${Y}-03-20`, moneyAccountNumber: bank, idempotencyKey: randomUUID() }, "race", { now: NOW });
      const part = Math.floor(f.grossCents * 0.6);
      const debit = await mkAccountingTx(o, { amountCents: part, day: `${Y}-03-21`, direction: "DBIT" });
      const inv = await mkPostingInvoice(o, AT);
      const credit = await mkAccountingTx(o, { amountCents: 5000, day: `${Y}-03-21`, direction: "CRDT" });
      const rs: PromiseSettledResult<unknown>[] = await withDeadline(
        Promise.allSettled([
          assign(o, debit, 0, [payLine(f.incomingId, part)]),
          reverseIncomingPayment(o.orgId, manual.paymentId, { reason: REASON }, "race", { now: NOW }),
          confirmBankMatch(o.orgId, credit, { allocations: [{ invoiceId: inv.id, amountCents: 5000 }], expectedAllocatedCents: 0 }, confirmOpts),
          assign(o, credit, 0, [category("ZINSERTRAG", 5000)]),
        ]),
        45_000,
        `Runde ${round}`,
      );
      // Die Rücknahme der manuellen Zahlung gelingt immer; Abgleich und Kategorie auf demselben Umsatz schliessen sich aus.
      expect(rs[1].status, describeFailures(rs)).toBe("fulfilled");
      for (const r of rejected(rs)) expect(["BANK_CONFLICT", "BANK_TX_NOT_ASSIGNABLE"], String(r.reason)).toContain(failureCode(r.reason));
      expect(fulfilled(rs.slice(2))).toHaveLength(1);
      expect(await dbInternal.incomingPayment.count({ where: { orgId: o.orgId, reversesPaymentId: manual.paymentId } })).toBe(1);
      const active = await dbInternal.incomingPayment.findMany({ where: { orgId: o.orgId, incomingInvoiceId: f.incomingId, reversesPaymentId: null }, select: { id: true, amountCents: true, skontoCents: true } });
      const reversed = await dbInternal.incomingPayment.count({ where: { orgId: o.orgId, incomingInvoiceId: f.incomingId, reversesPaymentId: { not: null } } });
      expect(reversed).toBe(1);
      expect(active.reduce((sum, x) => sum + x.amountCents + x.skontoCents, 0) - Math.floor(f.grossCents * 0.3)).toBeLessThanOrEqual(f.grossCents);
      await expectCleanBank(o, [debit, credit]);
    }
  });

  it("(j) reversePayment parallel zu Bank-Zuordnung desselben Umsatzes -> kein Deadlock, Invariante", async () => {
    const o = await mkOrg("Race Gegenbuchung Zahlung");
    for (let round = 0; round < 4; round++) {
      const inv = await mkPostingInvoice(o, AT);
      const txId = await mkAccountingTx(o, { amountCents: 10000, day: `${Y}-03-10`, direction: "CRDT" });
      const conf = await confirmBankMatch(o.orgId, txId, { allocations: [{ invoiceId: inv.id, amountCents: 5000 }], expectedAllocatedCents: 0 }, confirmOpts);
      const paymentId = conf.payments[0]!.paymentId;
      const rs: PromiseSettledResult<unknown>[] = await withDeadline(
        Promise.allSettled([
          reversePayment(paymentId, { reason: "Rücklastschrift" }, { actor: "race", orgId: o.orgId, now: NOW }),
          assign(o, txId, 5000, [category("ZINSERTRAG", 5000)]),
          assign(o, txId, 5000, [category("ZINSERTRAG", 5000)]),
        ]),
        45_000,
        `Runde ${round}`,
      );
      expect(rs[0].status, describeFailures(rs)).toBe("fulfilled");
      for (const r of rejected(rs)) expect(["BANK_CONFLICT", "BANK_TX_NOT_ASSIGNABLE"], String(r.reason)).toContain(failureCode(r.reason));
      // Zweite Zuordnung ist nach Gegenbuchung und erster Zuordnung zulaessig (Stand 5000 wieder erreicht); die Invariante deckt die Summe.
      await expectCleanBank(o, [txId]);
    }
  });

  it("(k) gegenlaeufige Umbuchungspaare X->Y und Y->X parallel -> konsistentes Paar, Dritter (W->Y) hoechstens eins von X->Y/W->Y", async () => {
    const o = await mkOrg("Race Umbuchung");
    await mkMoneyAccount(o.orgId, 1210, TEST_IBANS.C);
    await mkMoneyAccount(o.orgId, 1220, TEST_IBANS.D);
    const transfer = (counterpartTransactionId: string) => [category("UMBUCHUNG", 4100, { counterpartTransactionId })];
    for (let round = 0; round < 3; round++) {
      const x = await mkAccountingTx(o, { amountCents: 4100, day: `${Y}-04-15`, direction: "DBIT", accountIban: TEST_IBANS.C });
      const y = await mkAccountingTx(o, { amountCents: 4100, day: `${Y}-04-15`, direction: "CRDT", accountIban: TEST_IBANS.D });
      const w = await mkAccountingTx(o, { amountCents: 4100, day: `${Y}-04-15`, direction: "DBIT", accountIban: TEST_IBANS.A });
      const rs = await withDeadline(Promise.allSettled([assign(o, x, 0, transfer(y)), assign(o, y, 0, transfer(x)), assign(o, w, 0, transfer(y))]), 45_000, `Runde ${round}`);
      const ok = rs.map((r) => r.status === "fulfilled");
      expect(ok.some(Boolean), describeFailures(rs)).toBe(true);
      // X->Y und Y->X bilden zusammen ein Paar; W->Y nur, wenn Y noch ungepaart ist (dann keines der beiden anderen).
      if (ok[2]) expect(ok[0] || ok[1]).toBe(false);
      for (const r of rejected(rs)) expect(["COUNTERPART_INVALID", "COUNTERPART_RESERVED"], String(r.reason)).toContain(failureCode(r.reason));
      const [ax, ay, aw] = await Promise.all([x, y, w].map((t) => assignmentsOf(t)));
      // Y hoechstens mit einem Partner gepaart: entweder X (X->Y, Y->X) oder W (W->Y), nie beide.
      const pairedWithX = [...ax, ...ay].filter((a) => a.counterpartTransactionId === y || a.counterpartTransactionId === x).length;
      const pairedWithW = aw.filter((a) => a.counterpartTransactionId === y).length;
      expect(pairedWithX === 0 || pairedWithW === 0, `X/Y=${pairedWithX} W=${pairedWithW}`).toBe(true);
      expect(pairedWithX + pairedWithW).toBeGreaterThanOrEqual(1);
      await expectCleanBank(o, [x, y, w]);
    }
  });
});

describe("Anlagen, AfA-Lauf, Meldungen, 10-Tage-Entscheidung und Wertabgabe unter PostgreSQL (Testjahre 2491-2492)", () => {
  const Y = 2491;
  const NEXT = 2492;
  const FORM = 2026;
  const NOW = new Date(Date.UTC(NEXT, 2, 1, 10, 0, 0));
  const opts = { now: NOW };
  const key = () => `r24d-${randomUUID()}`;
  const LIMIT = 45_000;

  const mkOrg = (name: string): Promise<ReportTestOrg> => mkReportOrg({ year: Y, nextYear: true, now: NOW, name: `${name} ${randomUUID().slice(0, 4)}` });
  const codesOf = (rs: PromiseSettledResult<unknown>[]) => rejected(rs).map((r) => failureCode(r.reason));

  const manual = async (orgId: string, extra: Record<string, unknown> = {}) => ({
    source: "MANUAL",
    acquisitionDate: `${Y}-03-15`,
    costCents: 120_000,
    ledgerAccountId: await accountId(orgId, 420),
    name: "Gerät Muster",
    group: "OFFICE",
    method: "LINEAR",
    usefulLifeMonths: 24,
    idempotencyKey: key(),
    ...extra,
  });
  const mkAsset = async (orgId: string, extra: Record<string, unknown> = {}): Promise<string> => (await createFixedAsset(orgId, await manual(orgId, extra), "race", opts)).asset.id;

  /** Aktive (nicht gegengebuchte) AfA-Ereignisse eines Guts. */
  async function activeDepreciation(orgId: string, assetId: string, year = Y) {
    const events = await dbInternal.assetEvent.findMany({ where: { orgId, assetId }, select: { id: true, kind: true, year: true, amountCents: true, reversesEventId: true } });
    const reversed = new Set(events.filter((e) => e.kind === "REVERSAL").map((e) => e.reversesEventId));
    return events.filter((e) => e.kind === "DEPRECIATION" && e.year === year && !reversed.has(e.id));
  }

  /** Je Herkunft hoechstens eine aktive Buchung, Nummern je Geschaeftsjahr lueckenlos, Kette gueltig. */
  async function expectCleanJournal(orgId: string): Promise<void> {
    const entries = await dbInternal.journalEntry.findMany({ where: { orgId }, select: { origin: true, originId: true, seq: true, fiscalYear: true, reversesEntryId: true } });
    const keys = entries.filter((e) => e.reversesEntryId === null && e.originId !== null).map((e) => `${e.origin}:${e.originId}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const fy of new Set(entries.map((e) => e.fiscalYear))) {
      const seqs = entries.filter((e) => e.fiscalYear === fy).map((e) => e.seq).sort((a, b) => a - b);
      expect(seqs, `Nummern ${fy}`).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
    }
    expect((await verifyOrgChain(orgId, "UI")).valid).toBe(true);
  }

  it("(a) AfA-Lauf dreimal parallel (gleicher Hash, verschiedene Schluessel) -> je Gut genau eine aktive AfA", async () => {
    for (let round = 0; round < 2; round++) {
      const o = await mkOrg("Race AfA Lauf");
      const ids = [await mkAsset(o.orgId), await mkAsset(o.orgId, { acquisitionDate: `${Y}-05-10`, costCents: 60_000, usefulLifeMonths: 36 }), await mkAsset(o.orgId, { costCents: 90_000 })];
      const p = await previewDepreciation(o.orgId, Y, opts);
      const rs = await withDeadline(
        Promise.allSettled([0, 1, 2].map(() => runDepreciation(o.orgId, { year: Y, previewHash: p.previewHash, idempotencyKey: key() }, "race", opts))),
        LIMIT,
        `AfA-Lauf Runde ${round}`,
      );
      expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
      expect(fulfilled(rs)[0].value).toMatchObject({ count: 3, replayed: false });
      // Verlierer sehen den veraenderten Stand (Hash) oder die bereits gebuchte AfA.
      for (const c of codesOf(rs)) expect(["PREVIEW_CHANGED", "DEPRECIATION_EXISTS"], c).toContain(c);
      expect(codesOf(rs)).toHaveLength(2);
      for (const id of ids) expect(await activeDepreciation(o.orgId, id)).toHaveLength(1);
      expect(await dbInternal.assetEvent.count({ where: { orgId: o.orgId, kind: "DEPRECIATION" } })).toBe(3);
      expect(await dbInternal.changeLog.count({ where: { orgId: o.orgId, entity: "DEPRECIATION_RUN" } })).toBe(1);
      await expectCleanJournal(o.orgId);
    }
  });

  it("(a2) AfA-Lauf mit demselben Schluessel parallel -> alle erfolgreich, genau einer schreibt (Replay), je Gut eine AfA", async () => {
    const o = await mkOrg("Race AfA Replay");
    const ids = [await mkAsset(o.orgId), await mkAsset(o.orgId, { costCents: 45_000 })];
    const p = await previewDepreciation(o.orgId, Y, opts);
    const idem = key();
    const rs = await withDeadline(parallel(() => runDepreciation(o.orgId, { year: Y, previewHash: p.previewHash, idempotencyKey: idem }, "race", opts)), LIMIT, "AfA-Lauf Replay");
    expect(fulfilled(rs), describeFailures(rs)).toHaveLength(N);
    expect(fulfilled(rs).filter((r) => !r.value.replayed)).toHaveLength(1);
    expect(new Set(fulfilled(rs).map((r) => r.value.runId)).size).toBe(1);
    for (const id of ids) expect(await activeDepreciation(o.orgId, id)).toHaveLength(1);
    expect(await dbInternal.assetEvent.count({ where: { orgId: o.orgId, kind: "DEPRECIATION" } })).toBe(2);
    await expectCleanJournal(o.orgId);
  });

  it("(b) Anlagegut aus derselben Buchungszeile parallel (verschiedene Schluessel) -> eines, Rest ASSET_LINE_TAKEN; gleicher Schluessel -> ein Gut (Replay)", async () => {
    const o = await mkOrg("Race Anlage Zeile");
    const fromLine = (lineId: string, idem = key()) => ({ source: "LINE", acquisitionLineId: lineId, name: "Schreibtisch Muster", group: "OFFICE", method: "LINEAR", usefulLifeMonths: 36, idempotencyKey: idem });
    for (let round = 0; round < 3; round++) {
      const buy = await buyAssetViaBank(o, { day: `${Y}-02-1${round}`, grossCents: 59_500 + round, now: NOW });
      const rs = await withDeadline(parallel(() => createFixedAsset(o.orgId, fromLine(buy.assetLineId), "race", opts)), LIMIT, `Zeile Runde ${round}`);
      expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
      expect(codesOf(rs)).toEqual(Array.from({ length: N - 1 }, () => "ASSET_LINE_TAKEN"));
      expect(await dbInternal.fixedAsset.count({ where: { orgId: o.orgId, acquisitionLineId: buy.assetLineId } })).toBe(1);
    }
    const buy = await buyAssetViaBank(o, { day: `${Y}-02-20`, grossCents: 77_000, now: NOW });
    const idem = key();
    const same = await withDeadline(parallel(() => createFixedAsset(o.orgId, fromLine(buy.assetLineId, idem), "race", opts)), LIMIT, "Zeile gleicher Schluessel");
    expect(fulfilled(same), describeFailures(same)).toHaveLength(N);
    expect(fulfilled(same).filter((r) => !r.value.replayed)).toHaveLength(1);
    expect(new Set(fulfilled(same).map((r) => r.value.asset.id)).size).toBe(1);
    const numbers = (await dbInternal.fixedAsset.findMany({ where: { orgId: o.orgId }, select: { number: true } })).map((a) => a.number).sort((x, y) => x - y);
    expect(numbers).toEqual([1, 2, 3, 4]);
    await expectCleanJournal(o.orgId);
  });

  it("(c) Sammelposten und GWG ueber 250 EUR im selben Jahr parallel -> eines, das andere POOL_ELECTION_CONFLICT; gemischt je Lauf einheitlich", async () => {
    for (let round = 0; round < 3; round++) {
      const o = await mkOrg("Race Poolwahl");
      const pool = await manual(o.orgId, { method: "POOL", costCents: 50_000, usefulLifeMonths: undefined, ledgerAccountId: await accountId(o.orgId, 485), name: "Sammelgut Muster" });
      const gwg = await manual(o.orgId, { method: "GWG", costCents: 30_000, usefulLifeMonths: undefined, name: "Kleingerät Muster" });
      const rs = await withDeadline(Promise.allSettled([() => createFixedAsset(o.orgId, pool, "race", opts), () => createFixedAsset(o.orgId, gwg, "race", opts)].map((f) => f())), LIMIT, `Poolwahl Runde ${round}`);
      expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
      expect(codesOf(rs)).toEqual(["POOL_ELECTION_CONFLICT"]);
      expect(await dbInternal.fixedAsset.count({ where: { orgId: o.orgId } })).toBe(1);
    }
    const o = await mkOrg("Race Poolwahl gemischt");
    const mk = async (method: "POOL" | "GWG") =>
      method === "POOL"
        ? manual(o.orgId, { method, costCents: 50_000, usefulLifeMonths: undefined, ledgerAccountId: await accountId(o.orgId, 485) })
        : manual(o.orgId, { method, costCents: 30_000, usefulLifeMonths: undefined });
    const inputs = [await mk("POOL"), await mk("GWG"), await mk("POOL"), await mk("GWG")];
    const rs = await withDeadline(Promise.allSettled(inputs.map((i) => () => createFixedAsset(o.orgId, i, "race", opts)).map((f) => f())), LIMIT, "Poolwahl gemischt");
    for (const c of codesOf(rs)) expect(c).toBe("POOL_ELECTION_CONFLICT");
    const methods = new Set(fulfilled(rs).map((r) => r.value.asset.method));
    expect(methods.size).toBe(1);
    expect(fulfilled(rs)).toHaveLength(2);
    await expectCleanJournal(o.orgId);
  });

  it("(d) Abgang parallel zum AfA-Lauf desselben Jahres -> genau eines gewinnt, keine doppelte AfA im Jahr", async () => {
    for (let round = 0; round < 4; round++) {
      const o = await mkOrg("Race Abgang AfA");
      const sold = await mkAsset(o.orgId);
      const kept = await mkAsset(o.orgId, { costCents: 60_000 });
      const p = await previewDepreciation(o.orgId, Y, opts);
      const [run, disp] = await withDeadline(
        Promise.allSettled([
          runDepreciation(o.orgId, { year: Y, previewHash: p.previewHash, idempotencyKey: key() }, "race", opts),
          disposeFixedAsset(o.orgId, sold, { date: `${Y}-11-20`, kind: "SALE", reason: "Gerät verkauft", idempotencyKey: key() }, "race", opts),
        ]),
        LIMIT,
        `Abgang Runde ${round}`,
      );
      expect([run.status, disp.status].filter((s) => s === "fulfilled"), `${String(run.status === "rejected" ? run.reason : "")} | ${String(disp.status === "rejected" ? disp.reason : "")}`).toHaveLength(1);
      expect(await activeDepreciation(o.orgId, sold)).toHaveLength(1);
      if (run.status === "fulfilled") {
        // AfA-Lauf zuerst: der Abgang findet die Jahres-AfA vor.
        expect(run.value.count).toBe(2);
        expect(failureCode((disp as PromiseRejectedResult).reason)).toBe("DEPRECIATION_EXISTS");
        expect(await activeDepreciation(o.orgId, kept)).toHaveLength(1);
        expect(await dbInternal.assetEvent.count({ where: { orgId: o.orgId, assetId: sold, kind: "DISPOSAL" } })).toBe(0);
      } else {
        // Abgang zuerst: der Lauf sieht den geaenderten Bestand (Hash), nichts doppelt.
        expect(failureCode(run.reason)).toBe("PREVIEW_CHANGED");
        expect(await dbInternal.assetEvent.count({ where: { orgId: o.orgId, assetId: sold, kind: "DISPOSAL" } })).toBe(1);
        expect(await activeDepreciation(o.orgId, kept)).toHaveLength(0);
      }
      await expectCleanJournal(o.orgId);
    }
  });

  it("(d2) zwei Abgaenge desselben Guts parallel -> einer, der andere ASSET_STATE", async () => {
    const o = await mkOrg("Race Abgang doppelt");
    const id = await mkAsset(o.orgId);
    const rs = await withDeadline(
      parallel(() => disposeFixedAsset(o.orgId, id, { date: `${Y}-11-20`, kind: "SCRAP", reason: "Gerät entsorgt", idempotencyKey: key() }, "race", opts)),
      LIMIT,
      "Abgang doppelt",
    );
    expect(fulfilled(rs), describeFailures(rs)).toHaveLength(1);
    for (const c of codesOf(rs)) expect(c).toBe("ASSET_STATE");
    expect(await dbInternal.assetEvent.count({ where: { orgId: o.orgId, assetId: id, kind: "DISPOSAL" } })).toBe(1);
    expect(await activeDepreciation(o.orgId, id)).toHaveLength(1);
    await expectCleanJournal(o.orgId);
  });

  it("(e) Meldung zweimal parallel markieren -> ein Snapshot, die anderen Replay (verschiedene und gleicher Schluessel)", async () => {
    const o = await mkOrg("Race Meldung");
    await setFiscalYearVat(o.orgId, Y, { vatPeriod: "MONTH", permanentExtension: false }, "race", opts);
    const markInput = (period: string, hash: string, idem: string) => ({ kind: "USTVA", year: Y, periodKey: period, formYear: FORM, valuesSha256: hash, confirm: true, idempotencyKey: idem });
    for (const [i, period] of ["01", "02", "03"].entries()) {
      await bookSale19(o, `${Y}-${period}-15`, 100_000 + i);
      const hash = (await getVatReturn(o.orgId, { year: Y, period, formYear: FORM, now: NOW })).valuesSha256;
      const idem = key();
      const rs = await withDeadline(
        Promise.allSettled([markInput(period, hash, key()), markInput(period, hash, key()), markInput(period, hash, idem), markInput(period, hash, idem)].map((m) => () => markReportSubmitted(o.orgId, m, "race", opts)).map((f) => f())),
        LIMIT,
        `Markieren ${period}`,
      );
      expect(fulfilled(rs), describeFailures(rs)).toHaveLength(4);
      expect(fulfilled(rs).filter((r) => !r.value.replayed)).toHaveLength(1);
      expect(new Set(fulfilled(rs).map((r) => r.value.id)).size).toBe(1);
      expect(await dbInternal.taxReportSnapshot.count({ where: { orgId: o.orgId, kind: "USTVA", year: Y, periodKey: period } })).toBe(1);
    }
    expect(await dbInternal.taxReportSnapshot.count({ where: { orgId: o.orgId } })).toBe(3);
    expect(await dbInternal.changeLog.count({ where: { orgId: o.orgId, entity: "TAX_REPORT" } })).toBe(3);
    await expectCleanJournal(o.orgId);
  });

  it("(f) 10-Tage-Entscheidung: CONFIRM parallel zu REVOKE und doppelt -> genau ein aktiver Stand, Kette konsistent", async () => {
    const o = await mkOrg("Race Zehn Tage");
    const dueDate = `${NEXT}-01-10`;
    const decide = (entryId: string, decision: "CONFIRMED" | "REVOKED", idem = key()) => decideTenDay(o.orgId, { journalEntryId: entryId, targetYear: Y, dueDate, decision, idempotencyKey: idem }, "race", opts);
    const activeCount = (entryId: string) => dbInternal.euerYearDecision.count({ where: { orgId: o.orgId, journalEntryId: entryId, decision: "CONFIRMED", revokedBy: { is: null } } });
    for (let round = 0; round < 3; round++) {
      // Zwei gleichzeitige Bestaetigungen (Leere Ausgangslage): eine gewinnt.
      const a = await bankCategory(o, dueDate, "DBIT", 30_000 + round, "UST_ZAHLUNG");
      const two = await withDeadline(Promise.allSettled([() => decide(a, "CONFIRMED"), () => decide(a, "CONFIRMED")].map((f) => f())), LIMIT, `Bestaetigen doppelt ${round}`);
      expect(fulfilled(two), describeFailures(two)).toHaveLength(1);
      expect(codesOf(two)).toEqual(["EUER_DECISION_STATE"]);
      expect(await activeCount(a)).toBe(1);

      // Widerruf gleichzeitig mit neuer Bestaetigung: aktiver Stand = 1 genau dann, wenn die Bestaetigung nach dem Widerruf lief.
      const rs = await withDeadline(Promise.allSettled([() => decide(a, "REVOKED"), () => decide(a, "CONFIRMED")].map((f) => f())), LIMIT, `Widerruf+Bestaetigung ${round}`);
      const [rev, conf] = rs;
      expect(rev.status, describeFailures(rs)).toBe("fulfilled");
      for (const c of codesOf(rs)) expect(c).toBe("EUER_DECISION_STATE");
      expect(await activeCount(a)).toBe(conf.status === "fulfilled" ? 1 : 0);
      const rows = await dbInternal.euerYearDecision.findMany({ where: { orgId: o.orgId, journalEntryId: a }, select: { id: true, decision: true, refDecisionId: true } });
      const confirmed = rows.filter((r) => r.decision === "CONFIRMED");
      const revoked = rows.filter((r) => r.decision === "REVOKED");
      expect(confirmed).toHaveLength(conf.status === "fulfilled" ? 2 : 1);
      expect(revoked).toHaveLength(1);
      expect(confirmed.map((r) => r.id)).toContain(revoked[0]!.refDecisionId);
      // Jeder Widerruf verweist auf eine andere Bestaetigung (keine zwei Widerrufe derselben).
      expect(new Set(revoked.map((r) => r.refDecisionId)).size).toBe(revoked.length);

      // Zwei gleichzeitige Widerrufe einer aktiven Bestaetigung: einer gewinnt.
      const b = await bankCategory(o, dueDate, "DBIT", 31_000 + round, "UST_ZAHLUNG");
      await decide(b, "CONFIRMED");
      const twoRev = await withDeadline(Promise.allSettled([() => decide(b, "REVOKED"), () => decide(b, "REVOKED")].map((f) => f())), LIMIT, `Widerruf doppelt ${round}`);
      expect(fulfilled(twoRev), describeFailures(twoRev)).toHaveLength(1);
      expect(codesOf(twoRev)).toEqual(["EUER_DECISION_STATE"]);
      expect(await activeCount(b)).toBe(0);
    }
    // Gleicher Schluessel parallel: ein Datensatz, Rest Replay.
    const c = await bankCategory(o, dueDate, "DBIT", 32_000, "UST_ZAHLUNG");
    const idem = key();
    const same = await withDeadline(parallel(() => decide(c, "CONFIRMED", idem)), LIMIT, "Bestaetigen gleicher Schluessel");
    expect(fulfilled(same), describeFailures(same)).toHaveLength(N);
    expect(fulfilled(same).filter((r) => !r.value.replayed)).toHaveLength(1);
    expect(await dbInternal.euerYearDecision.count({ where: { orgId: o.orgId, journalEntryId: c } })).toBe(1);
    await expectCleanJournal(o.orgId);
  });

  it("(g) Dezember abschliessen parallel zum AfA-Lauf -> keine AfA-Buchung nach dem Abschluss", async () => {
    for (let round = 0; round < 3; round++) {
      const o = await mkOrg("Race Abschluss AfA");
      const id = await mkAsset(o.orgId);
      for (let m = 1; m <= 11; m++) await closeMonth(o.orgId, Y, m);
      const p = await previewDepreciation(o.orgId, Y, opts);
      const [run, close] = await withDeadline(
        Promise.allSettled([
          runDepreciation(o.orgId, { year: Y, previewHash: p.previewHash, idempotencyKey: key() }, "race", opts),
          closePeriod(o.orgId, Y, 12, "race", opts),
        ]),
        LIMIT,
        `Abschluss Runde ${round}`,
      );
      expect(close.status, close.status === "rejected" ? String(close.reason) : "").toBe("fulfilled");
      const december = await dbInternal.accountingPeriod.findUniqueOrThrow({ where: { orgId_year_month: { orgId: o.orgId, year: Y, month: 12 } }, select: { status: true } });
      expect(december.status).toBe("CLOSED");
      if (run.status === "fulfilled") {
        expect(await activeDepreciation(o.orgId, id)).toHaveLength(1);
        // Reihenfolge laut Kette (streng monotone Id): Lauf vor Abschluss.
        const log = await dbInternal.changeLog.findMany({ where: { orgId: o.orgId, entity: { in: ["DEPRECIATION_RUN", "ACCOUNTING_PERIOD"] }, action: { in: ["RUN", "CLOSE"] } }, select: { id: true, entity: true }, orderBy: { id: "asc" } });
        const runIdx = log.findIndex((l) => l.entity === "DEPRECIATION_RUN");
        const closeIdx = log.findIndex((l) => l.entity === "ACCOUNTING_PERIOD");
        expect(runIdx).toBeGreaterThanOrEqual(0);
        expect(closeIdx).toBeGreaterThan(runIdx);
      } else {
        expect(failureCode(run.reason)).toBe("PERIOD_CLOSED");
        expect(await dbInternal.assetEvent.count({ where: { orgId: o.orgId, kind: "DEPRECIATION" } })).toBe(0);
        expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "ASSET" } })).toBe(0);
      }
      await expectCleanJournal(o.orgId);
    }
  });

  it("(h) Sperrreihenfolge: Bankzuordnung ASSET, Anlage aus Zeile, Anlage von Hand, Abgang und AfA-Lauf parallel -> kein Deadlock, alles erfolgreich", async () => {
    const o = await mkOrg("Race Sperrreihenfolge");
    await mkMoneyAccount(o.orgId, 1210, TEST_IBANS.C);
    for (let round = 0; round < 5; round++) {
      const lineBuy = await buyAssetViaBank(o, { day: `${Y}-04-0${round + 1}`, grossCents: 71_000 + round, now: NOW });
      const toSell = await mkAsset(o.orgId, { name: `Verkauf ${round}` });
      const txId = await mkAccountingTx(o, { amountCents: 59_500 + round, day: `${Y}-06-1${round}`, direction: "DBIT" });
      const calls: Array<() => Promise<unknown>> = [
        () =>
          assignBankTransaction(o.orgId, txId, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "ANLAGE_BUEROEINRICHTUNG", amountCents: 59_500 + round }] }, "race", { now: NOW, createdBy: "user" }),
        () => createFixedAsset(o.orgId, { source: "LINE", acquisitionLineId: lineBuy.assetLineId, name: "Regal Muster", group: "OFFICE", method: "LINEAR", usefulLifeMonths: 36, idempotencyKey: key() }, "race", opts),
        async () => createFixedAsset(o.orgId, await manual(o.orgId, { name: `Handgut ${round}` }), "race", opts),
        () => disposeFixedAsset(o.orgId, toSell, { date: `${Y}-11-20`, kind: "SALE", reason: "Gerät verkauft", idempotencyKey: key() }, "race", opts),
      ];
      const rs = await withDeadline(Promise.allSettled(calls.map((f) => f())), LIMIT, `Sperrreihenfolge Runde ${round}`);
      expect(rejected(rs), describeFailures(rs)).toHaveLength(0);
      await expectCleanJournal(o.orgId);
    }
    expect(await dbInternal.fixedAsset.count({ where: { orgId: o.orgId, acquisitionLineId: { not: null } } })).toBe(5);
  });

  it("(i) Wertabgabe: gleicher Schluessel parallel -> eine Buchung (Replay); verschiedene Schluessel -> je eine, Nummern lueckenlos", async () => {
    const o = await mkOrg("Race Wertabgabe");
    const input = (idem: string, netCents = 10_000) => ({ categoryKey: "WERTABGABE_WAREN_19", date: `${Y}-03-10`, netCents, reason: "Ware für den Privatbedarf entnommen", idempotencyKey: idem });
    for (let round = 0; round < 3; round++) {
      const idem = key();
      const rs = await withDeadline(parallel(() => bookWithdrawal(o.orgId, input(idem, 10_000 + round), "race", opts)), LIMIT, `Wertabgabe Replay ${round}`);
      expect(fulfilled(rs), describeFailures(rs)).toHaveLength(N);
      expect(fulfilled(rs).filter((r) => !r.value.replayed)).toHaveLength(1);
      expect(new Set(fulfilled(rs).map((r) => r.value.id)).size).toBe(1);
      expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, id: fulfilled(rs)[0].value.id } })).toBe(1);
    }
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "MANUAL" } })).toBe(3);
    const many = await withDeadline(parallel(() => bookWithdrawal(o.orgId, input(key(), 20_000), "race", opts)), LIMIT, "Wertabgabe verschieden");
    expect(fulfilled(many), describeFailures(many)).toHaveLength(N);
    expect(new Set(fulfilled(many).map((r) => r.value.id)).size).toBe(N);
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "MANUAL" } })).toBe(3 + N);
    await expectCleanJournal(o.orgId);
  });
});

describe("Benachrichtigungen: gleicher Schluessel", () => {
  it("parallel genau eine Meldung, danach kein abgelehnter Anlegeversuch mehr", async () => {
    const org = await dbInternal.organization.create({ data: { legalName: "Race Meldungen", addressLine1: "A", postalCode: "1", city: "A" } });
    const input = { orgId: org.id, type: "INVOICE_OVERDUE" as const, title: "Probe", dedupeKey: "race" };
    const rs = await Promise.all(Array.from({ length: 5 }, () => createNotification(input)));
    expect(rs.filter((r) => r !== null)).toHaveLength(1);
    expect(await createNotification(input)).toBeNull();
    expect(await dbInternal.notification.count({ where: { orgId: org.id } })).toBe(1);
  });
});

describe("Benutzer: letzter Inhaber und Einladung", () => {
  const LIMIT = 20_000;

  it("Inhaber entziehen sich reihum gleichzeitig die Rechte: mindestens einer bleibt, ohne Deadlock", async () => {
    const org = await dbInternal.organization.create({ data: { legalName: "Race Benutzer", addressLine1: "A", postalCode: "1", city: "A" } });
    for (let round = 0; round < 5; round++) {
      const ids = await Promise.all(Array.from({ length: 4 }, async (_, i) => (await dbInternal.user.create({ data: { email: `race-${round}-${i}@example.com`, passwordHash: "x", role: "INHABER", orgId: org.id } })).id));
      await dbInternal.user.deleteMany({ where: { orgId: org.id, id: { notIn: ids } } });
      const next = (i: number) => ids[(i + 1) % ids.length]!;
      const rs = await withDeadline(
        Promise.allSettled(ids.map((id, i) => (i % 3 === 0 ? setUserBlocked(org.id, next(i), true, id) : i % 3 === 1 ? updateUser(org.id, next(i), { role: "MITARBEIT" }, id) : removeUser(org.id, next(i), id)))),
        LIMIT,
        `Inhaber Runde ${round}`,
      );
      expect(await dbInternal.user.count({ where: { orgId: org.id, role: "INHABER", blockedAt: null } }), describeFailures(rs)).toBeGreaterThanOrEqual(1);
      // Abgelehnt wird nur mit fachlichem Grund, nie wegen eines Sperrkonflikts.
      for (const r of rs) if (r.status === "rejected") expect(String((r.reason as Error).message)).toMatch(/Inhaber|nicht gefunden/);
    }
    expect((await verifyOrgChain(org.id, "UI")).valid).toBe(true);
  });

  it("eine Aenderung wartet auf die laufende und prueft danach neu", async () => {
    const org = await dbInternal.organization.create({ data: { legalName: "Race Benutzersperre", addressLine1: "A", postalCode: "1", city: "A" } });
    const [a, b] = await Promise.all(["a", "b"].map((n) => dbInternal.user.create({ data: { email: `race-sperre-${n}@example.com`, passwordHash: "x", role: "INHABER", orgId: org.id } })));
    let late: Promise<unknown> = Promise.resolve();
    await dbInternal.$transaction(async (tx) => {
      await lockUsers(tx, org.id);
      await tx.user.update({ where: { id: b!.id }, data: { blockedAt: new Date() } });
      late = setUserBlocked(org.id, a!.id, true, b!.id).then(() => "gesperrt", (e: Error) => e.message);
      await new Promise((r) => setTimeout(r, 400));
    });
    expect(await withDeadline(late, LIMIT, "Benutzersperre")).toContain("Nur der Inhaber");
    expect(await dbInternal.user.count({ where: { orgId: org.id, role: "INHABER", blockedAt: null } })).toBe(1);
  });

  it("dieselbe Einladung parallel angenommen: genau ein Konto", async () => {
    // Einladungen gelten nur fuer das aelteste (eingerichtete) Unternehmen.
    const org = await dbInternal.organization.create({ data: { legalName: "Race Einladung", addressLine1: "A", postalCode: "1", city: "A", createdAt: new Date("2000-01-01") } });
    const owner = await dbInternal.user.create({ data: { email: "race-chefin@example.com", passwordHash: "x", role: "INHABER", orgId: org.id } });
    const inv = await inviteUser(org.id, { email: "race-neu@example.com", role: "STEUERBUERO" }, owner.id);
    const rs = await withDeadline(
      Promise.allSettled(Array.from({ length: 5 }, (_, i) => acceptInvitation({ token: inv.token, newPassword: "ein-gutes-passwort", newPasswordRepeat: "ein-gutes-passwort" }, { ip: `10.3.0.${i}` }))),
      LIMIT,
      "Einladung parallel",
    );
    expect(rs.filter((r) => r.status === "fulfilled" && r.value.status === "ok"), describeFailures(rs)).toHaveLength(1);
    expect(await dbInternal.user.count({ where: { email: "race-neu@example.com" } })).toBe(1);
  });
});
