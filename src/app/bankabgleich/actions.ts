"use server";

/**
 * Server-Actions des Bankabgleichs: gleiche Validierung (Zod) und dieselben Domainfunktionen wie REST und MCP.
 * Gebucht wird nur ueber die Domaindienste (Zahlung, Gegenbuchung); die Organisation kommt aus der Sitzung.
 */
import { revalidatePath } from "next/cache";
import { z, ZodError } from "zod";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { describeError } from "@/lib/safe-error";
import { NotFoundError } from "@/domain/errors";
import { PaymentError } from "@/domain/invoice/payment";
import { AccountingError } from "@/domain/accounting/errors";
import { accountingErrorText } from "@/components/accounting/accounting-ui";
import { BankAllocationError, BankConflictError } from "@/domain/bank/errors";
import { confirmBankMatch, ignoreBankTransaction, reopenBankTransaction, undoBankMatch } from "@/domain/bank/confirm";
import { confirmBankReturn } from "@/domain/bank/return";
import { searchOpenInvoices, type OpenInvoiceHit } from "@/domain/bank/suggest";
import { parseBankId } from "@/schemas/bank";
import type { BankActionResult } from "@/components/bank/bank-view";
import { firstError } from "@/lib/forms/issue-text";

type Ctx = { orgId: string; actor: string };

async function run<T>(fn: (ctx: Ctx) => Promise<T>): Promise<BankActionResult<T>> {
  try {
    const org = await requireActionOrg();
    const actor = await requireSessionActor();
    const data = await fn({ orgId: org.id, actor });
    revalidatePath("/bankabgleich");
    revalidatePath("/rechnungen");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof ZodError) return { ok: false, error: firstError(e.issues) };
    if (e instanceof AccountingError) return { ok: false, error: accountingErrorText(e.code) };
    if (e instanceof BankConflictError || e instanceof BankAllocationError || e instanceof PaymentError || e instanceof NotFoundError) {
      return { ok: false, error: e.message };
    }
    console.error("Bankabgleich:", describeError(e));
    return { ok: false, error: "Die Aktion konnte nicht ausgeführt werden." };
  }
}

const opts = (ctx: Ctx) => ({ actor: ctx.actor, createdBy: "user" as const });

export async function confirmMatchAction(txId: string, input: unknown): Promise<BankActionResult<{ payments: number }>> {
  return run(async (ctx) => {
    const r = await confirmBankMatch(ctx.orgId, parseBankId(txId), input, opts(ctx));
    return { payments: r.payments.length };
  });
}

export async function ignoreAction(txId: string, input: unknown): Promise<BankActionResult<{ status: string }>> {
  return run(async (ctx) => ({ status: (await ignoreBankTransaction(ctx.orgId, parseBankId(txId), input, opts(ctx))).status }));
}

export async function reopenAction(txId: string): Promise<BankActionResult<{ status: string }>> {
  return run(async (ctx) => ({ status: (await reopenBankTransaction(ctx.orgId, parseBankId(txId), opts(ctx))).status }));
}

export async function undoAction(txId: string, input: unknown): Promise<BankActionResult<{ status: string }>> {
  return run(async (ctx) => ({ status: (await undoBankMatch(ctx.orgId, parseBankId(txId), input, opts(ctx))).status }));
}

export async function returnAction(txId: string, input: unknown): Promise<BankActionResult<{ feeCents: number; partial: boolean }>> {
  return run(async (ctx) => {
    const r = await confirmBankReturn(ctx.orgId, parseBankId(txId), input, opts(ctx));
    return { feeCents: r.feeCents, partial: r.partial };
  });
}

const searchSchema = z.object({ q: z.string().trim().min(1, "Bitte einen Suchbegriff eingeben.").max(100) });

export async function searchInvoicesAction(input: unknown): Promise<BankActionResult<OpenInvoiceHit[]>> {
  try {
    const org = await requireActionOrg();
    const { q } = searchSchema.parse(input);
    return { ok: true, data: await searchOpenInvoices(org.id, q) };
  } catch (e) {
    if (e instanceof ZodError) return { ok: false, error: firstError(e.issues) };
    console.error("Bankabgleich Suche:", describeError(e));
    return { ok: false, error: "Die Suche ist fehlgeschlagen." };
  }
}
