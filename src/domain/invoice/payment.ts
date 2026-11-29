/**
 * Zahlungseingang erfassen. Aktualisiert paidAmount + Status (PAID /
 * PARTIALLY_PAID). Voraussetzung u. a. fürs Mahnwesen (offener Betrag).
 *
 * Skonto (§ 17-Fall, Phase 4a): nach Anlage der Zahlung wird geprueft, ob sie
 * innerhalb einer Skontofrist der Rechnung liegt (detectSkonto). Trifft das zu
 * UND wurde `applySkonto: true` angefordert, wird der verbleibende offene Rest
 * automatisch als zweite Zahlung mit `method: "SKONTO"` gebucht — die Rechnung
 * gilt dann als vollstaendig beglichen, ohne dass die festgeschriebene Rechnung
 * selbst geaendert wird (GoBD). Ohne `applySkonto` bleibt der Rest offen; der
 * Aufrufer bekommt nur einen Vorschlag (`skontoSuggestion`) zurueck.
 */
import { lockRow } from "@/lib/db-lock";
import type { Prisma, Payment, Invoice } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { logActivity } from "@/domain/activity/log";
import { emitEvent } from "@/domain/webhook/emit";
import { serializePayment } from "@/api/serializers/payment";
import { serializeInvoice } from "@/api/serializers/invoice";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { detectSkonto, type SkontoTerm } from "@/lib/pricing/skonto";
import { payableBaseCents, skontoTermsForInvoice } from "@/domain/invoice/amounts";
import { incrementPaidAmount } from "./paid-amount";
import { NotFoundError } from "@/domain/errors";
import { enqueuePaymentRuleRuns } from "@/domain/payment-rule/enqueue";
import { kickPaymentRules } from "@/domain/payment-rule/kick";
import { disablePayLinkWithinTx } from "@/domain/online-payment/pay-link";
import { onPaymentChangedKu } from "@/domain/notifications/hooks";
import { enqueuePostingWithinTx } from "@/domain/accounting/posting/enqueue";
import { cancelOpenAttemptsAfterCommit } from "@/domain/online-payment/cancel-open";
import type { RecordPaymentInput } from "@/schemas";

/** Herkunft einer Zahlungszeile (`Payment.createdBy`, Phase 16a). */
export type PaymentCreatedBy = "user" | "scheduler" | "mcp" | "api" | "webhook";

export class PaymentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaymentError";
  }
}

export interface RecordPaymentResult {
  /** Die Rechnung NACH der Zahlung (inkl. automatischer Skontobuchung, falls erfolgt). */
  payment: Invoice;
  /** Die neu gebuchte Zahlungszeile (ID z. B. fuer reverse_payment). */
  recorded: Payment;
  /** Erkannte, aber (noch) nicht gebuchte Skontofrist — nur ohne `applySkonto`. */
  skontoSuggestion?: SkontoTerm & { restCents: number };
  /** Die zweite Zahlung (method "SKONTO"), falls der Skontoabzug gebucht wurde. */
  skontoPayment?: Payment;
}

async function resolvePaymentMethodId(tx: Prisma.TransactionClient, orgId: string, code: string): Promise<string> {
  let method = await tx.paymentMethod.findFirst({ where: { orgId, code, isActive: true }, select: { id: true } });
  if (!method) {
    // Selbstheilung: Organisationen ohne Backfill (z. B. Testfixtures) bekommen
    // die Systemstammdaten hier einmalig nachgezogen, bevor endgueltig geprueft wird.
    await ensureOrgMasterdata(tx, orgId);
    method = await tx.paymentMethod.findFirst({ where: { orgId, code, isActive: true }, select: { id: true } });
  }
  if (!method) throw new PaymentError(`Zahlungsmethode "${code}" ist nicht bekannt oder inaktiv.`);
  return method.id;
}

export interface RecordPaymentOptions {
  actor?: string;
  now?: Date;
  orgId?: string;
  createdBy?: PaymentCreatedBy;
  /** Zahlungsanbieter und Referenz (z. B. Bankabgleich); zusammen eindeutig, schuetzt vor Doppelbuchung. */
  provider?: string;
  providerPaymentId?: string;
}

export async function recordPayment(
  invoiceId: string,
  input: RecordPaymentInput,
  opts: RecordPaymentOptions = {},
): Promise<RecordPaymentResult> {
  const result = await withChangeLogRetry(() => dbInternal.$transaction((tx) => recordPaymentWithinTx(tx, invoiceId, input, opts)));
  // Nach dem Commit: faellige Regel-Laeufe anstossen (Fehler beruehren die Zahlung nie).
  kickPaymentRules(result.payment.orgId);
  await onPaymentChangedKu(result.payment.orgId, opts.now);
  // Vollstaendig bezahlt (auch aus anderer Quelle): offene Online-Vorgaenge beim Anbieter beenden.
  if (result.payment.status === "PAID") cancelOpenAttemptsAfterCommit(result.payment.orgId, invoiceId);
  return result;
}

/** Rumpf von `recordPayment` in einer vom Aufrufer gehaltenen Transaktion (Phase 18d:
 *  atomares Anlegen + Festschreiben + Zahlung, src/domain/invoice/create-complete.ts). */
export async function recordPaymentWithinTx(
  tx: Prisma.TransactionClient,
  invoiceId: string,
  input: RecordPaymentInput,
  opts: RecordPaymentOptions = {},
): Promise<RecordPaymentResult> {
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? "system";
  const createdBy = opts.createdBy ?? "user";

  // Zeilensperre (17b) schliesst das Fenster unter Postgres (SQLite: No-op).
  // Ohne opts.orgId (interne Aufrufer) wird die Org der Rechnung zuerst ungesperrt ermittelt.
  const lockOrgId = opts.orgId ?? (await tx.invoice.findUnique({ where: { id: invoiceId }, select: { orgId: true } }))?.orgId;
  if (!lockOrgId) throw new NotFoundError("Rechnung nicht gefunden.");
  await lockRow(tx, "Invoice", invoiceId, lockOrgId);
  const inv = await tx.invoice.findUnique({
    where: { id: invoiceId },
    select: {
      id: true, status: true, type: true, orgId: true, number: true, customerId: true, currency: true,
      issueDate: true, grossTotalCents: true, paidAmountCents: true, payableCents: true, skontoBaseCents: true,
      skonto1Permille: true, skonto1Days: true, skonto2Permille: true, skonto2Days: true,
    },
  });
  // Fix-Runde (Koordinator-Ruling a, Task 3): eine voellig unbekannte invoiceId ist
  // "nicht gefunden" (404), kein Zustandskonflikt (409) — vorher PaymentError.
  if (!inv) throw new NotFoundError("Rechnung nicht gefunden.");
  // Fix-Runde 1 (Koordinator-Ruling b, 2026-09-04): recordPayment pruefte bisher NICHT,
  // dass invoiceId zur aufrufenden Organisation gehoert — nur wirksam, wenn der
  // Aufrufer opts.orgId mitgibt (Session-Routen/MCP-Tools, die bereits per getActiveOrg()
  // scopen, geben es ebenfalls mit; ein fehlendes opts.orgId aendert das bisherige
  // Verhalten NICHT, um interne Aufrufer ohne Organisationskontext nicht zu brechen).
  if (opts.orgId && inv.orgId !== opts.orgId) throw new NotFoundError("Rechnung nicht gefunden.");
  if (inv.status === "DRAFT") throw new PaymentError("Zahlung erst nach dem Festschreiben erfassbar.");
  if (inv.status === "CANCELLED") throw new PaymentError("Die Rechnung ist storniert.");
  if (inv.type === "CREDIT_NOTE") throw new PaymentError("Zahlungen werden nur auf Rechnungen erfasst, nicht auf Gutschriften.");

  await resolvePaymentMethodId(tx, inv.orgId, input.method);

  const paidAt = input.paidAt ?? now;
  // Phase 5: bei einer Schlussrechnung (type FINAL) ist payableCents gesetzt
  // (grossTotalCents - prepaidCents) und ist die Bemessungsgrundlage fuer Zahlung/
  // PAID-Grenze/Skonto — sonst COALESCE auf grossTotalCents (src/domain/invoice/amounts.ts).
  const baseCents = payableBaseCents(inv);
  const openBeforeCents = baseCents - inv.paidAmountCents;

  // Ueberzahlung verhindern (Fix-Runde 1, Low-Befund): eine bereits vollstaendig
  // bezahlte Rechnung (offener Rest <= 0) nimmt keine weitere Zahlung mehr an, und eine
  // einzelne Zahlung darf den noch offenen Rest nicht uebersteigen — es entsteht kein
  // Ueberzahlungs-Datensatz.
  if (openBeforeCents <= 0) {
    throw new PaymentError("Rechnung ist bereits vollstaendig bezahlt");
  }
  if (input.amountCents > openBeforeCents) {
    throw new PaymentError(
      `Zahlung (${input.amountCents} Cent) uebersteigt den offenen Betrag (${openBeforeCents} Cent).`,
    );
  }

  const payment = await tx.payment.create({
    data: {
      invoiceId,
      amountCents: input.amountCents,
      paidAt,
      method: input.method,
      reference: input.reference ?? null,
      isSkonto: input.isSkonto,
      // Phase 8b (§42): freie Notiz zur Zahlung.
      note: input.note ?? null,
      createdBy,
      ...(opts.provider !== undefined ? { provider: opts.provider } : {}),
      ...(opts.providerPaymentId !== undefined ? { providerPaymentId: opts.providerPaymentId } : {}),
    },
  });
  // Buchhaltung (Outbox): nur eine Buchungsaufgabe je Zahlungszeile, wenn eingeschaltet (A4).
  await enqueuePostingWithinTx(tx, { orgId: inv.orgId, origin: "PAYMENT", originId: payment.id, createdBy: actor });

  const newPaid = await incrementPaidAmount(tx, invoiceId, baseCents, input.amountCents);
  if (newPaid === null) throw new PaymentError("Zahlung übersteigt den offenen Betrag (Rechnung wurde parallel geändert).");
  const status = newPaid >= baseCents ? "PAID" : "PARTIALLY_PAID";
  let updated = await tx.invoice.update({
    where: { id: invoiceId },
    data: { status },
  });

  await appendChangeLog(tx, {
    orgId: inv.orgId,
    entity: "INVOICE",
    entityId: invoiceId,
    action: "PAYMENT",
    actor,
    at: now,
    diff: { paymentCents: input.amountCents, paidAmountCents: newPaid, status },
  });
  await logActivity(tx, {
    orgId: inv.orgId,
    entityType: "INVOICE",
    entityId: invoiceId,
    type: "PAYMENT_RECORDED",
    actor,
    at: now,
    data: { paymentCents: input.amountCents, status },
  });

  // Webhook-Outbox (Phase 10, Task 5, task-5-facts.md "payment.recorded, invoice.paid
  // bei Vollzahlung"): payment.recorded IMMER; invoice.paid zusaetzlich, wenn diese
  // Zahlung die Rechnung vollstaendig ausgleicht (kein Skontoabzug noetig).
  await emitEvent(tx, {
    orgId: inv.orgId,
    type: "payment.recorded",
    objectName: "Payment",
    objectId: payment.id,
    data: serializePayment(payment),
    now,
  });
  if (status === "PAID") {
    await emitEvent(tx, {
      orgId: inv.orgId,
      type: "invoice.paid",
      objectName: "Invoice",
      objectId: invoiceId,
      data: serializeInvoice(updated, new Set()),
      now,
    });
  }

  // Skonto-Erkennung: greift nur, solange nach dieser Zahlung noch ein Rest offen ist —
  // ein exakt/vollstaendig bezahlter Betrag hat keinen Skontoabzug mehr zu buchen.
  const result: RecordPaymentResult = { payment: updated, recorded: payment };
  const restCents = baseCents - newPaid;

  if (restCents > 0) {
    const terms = skontoTermsForInvoice(inv, openBeforeCents);
    const match = detectSkonto(terms, paidAt, input.amountCents, openBeforeCents);

    if (match) {
      result.skontoSuggestion = { ...match, restCents };

      if (input.applySkonto) {
        // Existenzpruefung/Selbstheilung des Systemcodes SKONTO, bevor die Zahlung mit
        // method="SKONTO" gebucht wird (gleiches Muster wie fuer die Primaerzahlung).
        await resolvePaymentMethodId(tx, inv.orgId, "SKONTO");

        const skontoPayment = await tx.payment.create({
          data: {
            invoiceId,
            amountCents: restCents,
            paidAt,
            method: "SKONTO",
            isSkonto: true,
            skontoForPaymentId: payment.id,
            createdBy,
          },
        });
        await enqueuePostingWithinTx(tx, { orgId: inv.orgId, origin: "PAYMENT", originId: skontoPayment.id, createdBy: actor });

        const paidAfterSkonto = await incrementPaidAmount(tx, invoiceId, baseCents, restCents);
        if (paidAfterSkonto === null) throw new PaymentError("Skontobuchung übersteigt den offenen Betrag (Rechnung wurde parallel geändert).");
        updated = await tx.invoice.update({
          where: { id: invoiceId },
          data: { status: "PAID" },
        });

        await appendChangeLog(tx, {
          orgId: inv.orgId,
          entity: "INVOICE",
          entityId: invoiceId,
          action: "SKONTO",
          actor,
          at: now,
          diff: { skontoCents: restCents, skontoForPaymentId: payment.id, paidAmountCents: baseCents, status: "PAID" },
        });

        // Webhook-Outbox: die Skonto-Buchung ist selbst eine Zahlung (payment.recorded)
        // und schliesst die Rechnung ab (invoice.paid) — derselbe Vertrag wie beim
        // primaeren Zweig oben, nur ueber die zweite Zahlung ausgeloest.
        await emitEvent(tx, {
          orgId: inv.orgId,
          type: "payment.recorded",
          objectName: "Payment",
          objectId: skontoPayment.id,
          data: serializePayment(skontoPayment),
          now,
        });
        await emitEvent(tx, {
          orgId: inv.orgId,
          type: "invoice.paid",
          objectName: "Invoice",
          objectId: invoiceId,
          data: serializeInvoice(updated, new Set()),
          now,
        });

        result.payment = updated;
        result.skontoPayment = skontoPayment;
      }
    }
  }

  // Vollstaendig bezahlt (aus beliebiger Quelle): Bezahllink deaktivieren; eine Gegenbuchung oeffnet ihn wieder.
  if (result.payment.status === "PAID") await disablePayLinkWithinTx(tx, inv.orgId, invoiceId, "INVOICE_PAID", actor, now);

  // Regeln nach Zahlungseingang: Lauf in derselben Transaktion wie die Zahlung (Outbox), angeknuepft an die
  // Primaerzahlung; eine mitgebuchte Skontozahlung loest nichts eigenes aus. Die Verrechnung mit einer
  // Gutschrift laeuft nicht ueber diese Funktion und loest bewusst nichts aus.
  await enqueuePaymentRuleRuns(tx, {
    orgId: inv.orgId,
    invoiceId,
    customerId: inv.customerId,
    invoiceNumber: inv.number,
    currency: inv.currency,
    payment: { id: payment.id, amountCents: payment.amountCents, paidAt: payment.paidAt, createdBy, provider: opts.provider ?? null },
    finalStatus: result.payment.status,
    openAfterCents: baseCents - result.payment.paidAmountCents,
    now,
  });

  return result;
}
