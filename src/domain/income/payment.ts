/**
 * Zahlungen zu Einnahmen: nur anfuegen, zuruecknehmen als Gegenzeile. Die Buchung laeuft ueber dieselbe Outbox wie bei
 * Rechnungszahlungen; ohne Buchhaltung bleibt die Zahlung gemerkt und wird beim spaeteren Aufbau gebucht.
 * `recordIncomePaymentWithinTx`/`reverseIncomePaymentWithinTx` nutzt auch der Bankabgleich.
 */
import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinDateKey, berlinDayStart } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { NotFoundError } from "@/domain/errors";
import { berlinDayOfIso } from "@/domain/accounting/incoming/read";
import { incomePaymentSchema, incomeReasonSchema } from "@/schemas/income";
import { IncomeError } from "./errors";
import { INCOME_OPEN_SELECT, openOf } from "./open";
import { queueIncomePostingWithinTx, runIncomePosting } from "./posting";
import { INCOME_ENTITY } from "./types";

type Tx = Prisma.TransactionClient;
const NOT_FOUND = "Einnahme nicht gefunden.";

export interface IncomePaymentResult {
  paymentId: string;
  openCents: number;
  replayed: boolean;
}

/** Id aus Firma, Einnahme und Idempotenz-Schluessel (kein Bezug zwischen Firmen). */
export function incomePaymentIdFor(orgId: string, incomeId: string, key: string): string {
  return `eip_${createHash("sha256").update(`${orgId}:${incomeId}:${key}`, "utf8").digest("hex").slice(0, 32)}`;
}

export interface IncomePaymentData {
  amountCents: number;
  skontoCents: number;
  /** ISO-Tag. */
  paidAt: string;
  method: string;
  note: string | null;
}

/** Kern: sperrt Org und Einnahme, prueft den offenen Betrag, legt Zahlung und Buchungsaufgabe an. */
export async function recordIncomePaymentWithinTx(tx: Tx, orgId: string, incomeId: string, input: IncomePaymentData, actor: string, now: Date, paymentId: string, via: "DIRECT" | "BANK"): Promise<IncomePaymentResult> {
  await lockOrganization(tx, orgId);
  await lockRow(tx, "ExternalIncome", incomeId, orgId);
  const row = await tx.externalIncome.findFirst({ where: { id: incomeId, orgId }, select: { ...INCOME_OPEN_SELECT, taxScheme: true } });
  if (!row) throw new NotFoundError(NOT_FOUND);
  const paidAt = berlinDayOfIso(input.paidAt);
  const known = await tx.externalIncomePayment.findFirst({ where: { id: paymentId, orgId }, select: { incomeId: true, amountCents: true, skontoCents: true, paidAt: true, method: true, note: true, reversesPaymentId: true } });
  if (known) {
    const same = known.incomeId === incomeId && known.reversesPaymentId === null && known.amountCents === input.amountCents && known.skontoCents === input.skontoCents && known.paidAt.getTime() === paidAt.getTime() && known.method === input.method && known.note === input.note;
    if (!same) throw new IncomeError("IDEMPOTENCY_CONFLICT");
    return { paymentId, openCents: openOf(row), replayed: true };
  }
  if (row.status !== "CONFIRMED") throw new IncomeError("NOT_CONFIRMED");
  if (row.kind === "CREDIT_NOTE") throw new IncomeError("CORRECTION_HAS_NO_PAYMENTS");
  if (paidAt.getTime() > berlinDayStart(now, 1).getTime()) throw new IncomeError("PAYMENT_DATE_INVALID", "paidAt");
  if (input.skontoCents > 0 && row.taxScheme === "NONE") throw new IncomeError("SKONTO_NOT_ALLOWED", "skontoCents");
  const open = openOf(row);
  if (input.amountCents + input.skontoCents > open) throw new IncomeError("OVERPAYMENT", "amountCents");
  await tx.externalIncomePayment.create({
    data: { id: paymentId, orgId, incomeId, amountCents: input.amountCents, skontoCents: input.skontoCents, paidAt, method: input.method, note: input.note, createdBy: actor },
    select: { id: true },
  });
  const openCents = open - input.amountCents - input.skontoCents;
  await appendChangeLog(tx, {
    orgId, entity: INCOME_ENTITY, entityId: incomeId, action: "PAYMENT", actor, at: now,
    diff: { paymentId, amountCents: input.amountCents, skontoCents: input.skontoCents, paidAt: input.paidAt, method: input.method, openCents, via },
  });
  await queueIncomePostingWithinTx(tx, orgId, "INCOME_PAYMENT", paymentId, actor);
  return { paymentId, openCents, replayed: false };
}

export async function recordIncomePayment(orgId: string, incomeId: string, raw: unknown, actor: string, opts: { now?: Date } = {}): Promise<IncomePaymentResult> {
  const v = incomePaymentSchema.parse(raw);
  const now = opts.now ?? new Date();
  const paymentId = v.idempotencyKey !== undefined ? incomePaymentIdFor(orgId, incomeId, v.idempotencyKey) : `eip_${randomUUID().replace(/-/g, "")}`;
  const res = await withChangeLogRetry(() => dbInternal.$transaction((tx) => recordIncomePaymentWithinTx(tx, orgId, incomeId, v, actor, now, paymentId, "DIRECT")));
  await runIncomePosting(orgId, "INCOME_PAYMENT", paymentId, actor, now);
  return res;
}

export interface ReversedIncomePayment {
  incomeId: string;
  /** Gegenzeile. */
  paymentId: string;
  paidAt: Date;
}

/**
 * Zahlung zuruecknehmen: Gegenzeile zum selben Zahltag. War die Zahlung schon gebucht, bucht eine eigene Aufgabe die
 * Gegenbuchung (samt Rueckumbuchung bei Ist); war sie es nicht, entfallen beide Buchungen.
 */
export async function reverseIncomePaymentWithinTx(tx: Tx, orgId: string, paymentId: string, reason: string, actor: string, now: Date, via: "DIRECT" | "BANK"): Promise<ReversedIncomePayment> {
  await lockOrganization(tx, orgId);
  const p = await tx.externalIncomePayment.findFirst({
    where: { id: paymentId, orgId },
    select: { incomeId: true, amountCents: true, skontoCents: true, paidAt: true, method: true, reversesPaymentId: true, reversedBy: { select: { id: true } }, bankAssignment: { select: { id: true } } },
  });
  if (!p) throw new NotFoundError("Zahlung nicht gefunden.");
  await lockRow(tx, "ExternalIncome", p.incomeId, orgId);
  if (p.reversesPaymentId !== null || p.reversedBy !== null) throw new IncomeError("PAYMENT_REVERSED");
  if (via === "DIRECT" && p.bankAssignment !== null) throw new IncomeError("PAYMENT_VIA_BANK");
  const row = await tx.externalIncomePayment.create({
    data: { id: `eip_${randomUUID().replace(/-/g, "")}`, orgId, incomeId: p.incomeId, amountCents: p.amountCents, skontoCents: p.skontoCents, paidAt: p.paidAt, method: p.method, note: reason, reversesPaymentId: paymentId, createdBy: actor },
    select: { id: true },
  });
  await appendChangeLog(tx, {
    orgId, entity: INCOME_ENTITY, entityId: p.incomeId, action: "PAYMENT_REVERSED", actor, at: now,
    diff: { paymentId, reversalPaymentId: row.id, amountCents: p.amountCents, skontoCents: p.skontoCents, paidAt: berlinDateKey(p.paidAt), reason, via },
  });
  const dropped = await tx.postingTask.updateMany({
    where: { orgId, origin: "INCOME_PAYMENT", originId: paymentId, status: { in: ["PENDING", "BLOCKED"] } },
    data: { status: "SKIPPED", reasonCode: "DISMISSED", reasonText: null, retryAfter: null },
  });
  if (dropped.count === 0) {
    const posted = await tx.postingTask.findFirst({ where: { orgId, origin: "INCOME_PAYMENT", originId: paymentId, status: "POSTED" }, select: { id: true } });
    if (posted) await queueIncomePostingWithinTx(tx, orgId, "INCOME_PAYMENT", row.id, actor);
  }
  return { incomeId: p.incomeId, paymentId: row.id, paidAt: p.paidAt };
}

export async function reverseIncomePayment(orgId: string, incomeId: string, paymentId: string, raw: unknown, actor: string, opts: { now?: Date } = {}): Promise<{ paymentId: string }> {
  const { reason } = incomeReasonSchema.parse(raw);
  const now = opts.now ?? new Date();
  const res = await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      if (!(await tx.externalIncomePayment.findFirst({ where: { id: paymentId, orgId, incomeId }, select: { id: true } }))) throw new NotFoundError("Zahlung nicht gefunden.");
      return reverseIncomePaymentWithinTx(tx, orgId, paymentId, reason, actor, now, "DIRECT");
    }),
  );
  await runIncomePosting(orgId, "INCOME_PAYMENT", res.paymentId, actor, now);
  return { paymentId: res.paymentId };
}
