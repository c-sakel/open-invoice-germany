"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { AccountingError } from "@/domain/accounting/errors";
import { BankAllocationError, BankConflictError } from "@/domain/bank/errors";
import { IncomeError } from "@/domain/income/errors";
import type { IncomeConflict } from "@/domain/income/duplicates";
import { payIncomeFromBank, takeBackIncomePayment } from "@/domain/income/bank";
import { recordIncomePayment } from "@/domain/income/payment";
import { getIncome, incomeConflicts, nextIncomeDraft } from "@/domain/income/read";
import { reextractIncome } from "@/domain/income/receive";
import { confirmIncome, createIncome, incomeProblem, reopenIncome, setIncomeDiscarded, updateIncome } from "@/domain/income/save";
import type { IncomePaymentInput, IncomeSaveInput } from "@/schemas/income";
import { accountingErrorText } from "@/components/accounting/accounting-ui";
import { formatCents } from "@/lib/money";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";

const idSchema = z.string().min(1).max(64);
const refresh = () => revalidatePath("/", "layout");

function failure(e: unknown, what: string): { ok: false; error: string; path?: string } {
  const p = incomeProblem(e);
  if (p !== null) return { ok: false, error: p.message, ...(p.path !== null ? { path: p.path } : {}) };
  if (e instanceof AccountingError) return { ok: false, error: accountingErrorText(e.code) };
  if (e instanceof BankConflictError || e instanceof BankAllocationError) return { ok: false, error: e.message };
  return actionError(e, what, "Das hat nicht geklappt. Bitte noch einmal versuchen.");
}

export interface IncomeSaveResult extends ActionResult {
  /** Gespeicherte Einnahme, auch wenn das Buchen danach scheitert (der Entwurf bleibt erhalten). */
  id?: string;
  /** Feld der Maske, zu dem die Meldung gehoert. */
  path?: string;
  conflicts?: IncomeConflict[];
  /** Gebucht, aber die gleich mit erfasste Zahlung wurde abgelehnt. */
  paymentFailed?: boolean;
  /** Naechster ungepruefter Entwurf. */
  nextId?: string | null;
}

const saveOptions = z
  .object({
    book: z.boolean(),
    acknowledgeDuplicate: z.boolean().default(false),
    /** Das Geld ist schon da: volle Zahlung an diesem Tag gleich mit erfassen. */
    paidAt: z.string().nullable().default(null),
  })
  .strict();

/** Entwurf speichern (`id` null = neu) und auf Wunsch gleich buchen. */
export async function saveIncomeAction(id: string | null, input: IncomeSaveInput, rawOptions: z.input<typeof saveOptions>): Promise<IncomeSaveResult> {
  let saved = id;
  let orgId: string | null = null;
  try {
    const org = await requireActionOrg();
    orgId = org.id;
    const actor = await requireSessionActor();
    const options = saveOptions.parse(rawOptions);
    if (saved === null) saved = (await createIncome(org.id, input, actor)).id;
    else await updateIncome(org.id, idSchema.parse(saved), input, actor);
    if (!options.book) {
      refresh();
      return { ok: true, id: saved, message: "Gespeichert. Die Einnahme zählt erst, wenn du sie prüfst und übernimmst.", conflicts: await incomeConflicts(org.id, saved) };
    }
    await confirmIncome(org.id, saved, { acknowledgeDuplicate: options.acknowledgeDuplicate }, actor);
    let paymentFailed = false;
    if (options.paidAt !== null && input.kind !== "CREDIT_NOTE") {
      try {
        const { openCents } = await getIncome(org.id, saved);
        await recordIncomePayment(org.id, saved, { amountCents: openCents, paidAt: options.paidAt }, actor);
      } catch (e) {
        failure(e, "saveIncomeAction Zahlung");
        paymentFailed = true;
      }
    }
    const next = await nextIncomeDraft(org.id, saved);
    refresh();
    return { ok: true, id: saved, nextId: next.id, ...(paymentFailed ? { paymentFailed } : {}) };
  } catch (e) {
    const out: IncomeSaveResult = { ...failure(e, "saveIncomeAction"), ...(saved !== null ? { id: saved } : {}) };
    if (orgId !== null && saved !== null && e instanceof IncomeError && (e.code === "DUPLICATE_UNCONFIRMED" || e.code === "DUPLICATE_OWN_INVOICE")) out.conflicts = await incomeConflicts(orgId, saved);
    return out;
  }
}

async function run(what: string, id: string, fn: (orgId: string, id: string, actor: string) => Promise<string | void>): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    const message = await fn(org.id, idSchema.parse(id), await requireSessionActor());
    refresh();
    return { ok: true, ...(message ? { message } : {}) };
  } catch (e) {
    return failure(e, what);
  }
}

export async function discardIncomeAction(id: string, discarded: boolean): Promise<ActionResult> {
  return run("discardIncomeAction", id, (orgId, incomeId, actor) => setIncomeDiscarded(orgId, incomeId, z.boolean().parse(discarded), actor));
}

export async function reopenIncomeAction(id: string, reason: string): Promise<ActionResult> {
  return run("reopenIncomeAction", id, (orgId, incomeId, actor) => reopenIncome(orgId, incomeId, { reason }, actor));
}

export async function rereadIncomeAction(id: string): Promise<ActionResult> {
  return run("rereadIncomeAction", id, async (orgId, incomeId, actor) => {
    await reextractIncome(orgId, incomeId, actor);
    return "Die Datei wurde neu gelesen.";
  });
}

export async function payIncomeAction(id: string, input: IncomePaymentInput): Promise<ActionResult> {
  return run("payIncomeAction", id, async (orgId, incomeId, actor) => {
    const r = await recordIncomePayment(orgId, incomeId, input, actor);
    return r.openCents > 0 ? `Zahlung gespeichert. Offen sind noch ${formatCents(r.openCents)}.` : "Zahlung gespeichert. Alles bezahlt.";
  });
}

export async function reverseIncomePaymentAction(id: string, paymentId: string, reason: string): Promise<ActionResult> {
  return run("reverseIncomePaymentAction", id, async (orgId, incomeId, actor) => {
    await takeBackIncomePayment(orgId, incomeId, idSchema.parse(paymentId), { reason }, actor);
    return "Die Zahlung ist zurückgenommen.";
  });
}

export async function payIncomeFromBankAction(id: string, transactionId: string): Promise<ActionResult> {
  return run("payIncomeFromBankAction", id, async (orgId, incomeId, actor) => {
    await payIncomeFromBank(orgId, incomeId, idSchema.parse(transactionId), actor, { createdBy: "user" });
    return "Die Zahlung ist zugeordnet.";
  });
}
