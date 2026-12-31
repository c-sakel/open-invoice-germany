"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { finalizeInvoice, FinalizeError } from "@/domain/invoice/finalize";
import { collectFinalizeWarnings, warningCodesParam, type FinalizeWarning } from "@/domain/invoice/finalize-warnings";
import { ZodError } from "zod";
import { cancelInvoice, CancelError } from "@/domain/invoice/cancel";
import { payInvoicesBulk, type BulkPaymentItem } from "@/domain/invoice/bulk-payment";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { parseCancelFormData, type BulkPaymentInput } from "@/schemas";
import { issueText } from "@/lib/forms/issue-text";
import { actionError } from "./action-error";

export async function finalizeAction(formData: FormData) {
  const id = String(formData.get("id"));
  let errorMessage = "";
  let warnings: FinalizeWarning[] = [];
  try {
    const actor = await requireSessionActor();
    const org = await requireActionOrg();
    warnings = await collectFinalizeWarnings(org.id, id);
    await finalizeInvoice(id, { actor });
  } catch (e) {
    errorMessage = e instanceof FinalizeError ? e.message : actionError(e, "finalizeAction", "Festschreiben fehlgeschlagen.").error;
  }
  if (errorMessage) {
    redirect(`/rechnungen/${id}?error=${encodeURIComponent(errorMessage)}`);
  }
  revalidatePath(`/rechnungen/${id}`);
  revalidatePath("/rechnungen");
  redirect(warnings.length > 0 ? `/rechnungen/${id}?hinweis=${encodeURIComponent(warningCodesParam(warnings))}` : `/rechnungen/${id}`);
}

export async function cancelAction(formData: FormData) {
  let errorMessage = "";
  let creditId = "";
  let sendAfter = false;
  let id = String(formData.get("id") ?? "");
  try {
    const input = parseCancelFormData(formData);
    id = input.id;
    sendAfter = input.sendAfter;
    const actor = await requireSessionActor();
    const org = await requireActionOrg();
    const res = await cancelInvoice(input.id, { actor, orgId: org.id, reason: input.reason, fxOverrideRate: input.fxOverrideRate });
    creditId = res.creditNote.id;
  } catch (e) {
    errorMessage =
      e instanceof CancelError || e instanceof FinalizeError
        ? e.message
        : e instanceof ZodError
          ? `Ungültige Eingabe für das Storno: ${e.issues.map(issueText).join("; ")}`
          : actionError(e, "cancelAction", "Storno fehlgeschlagen.").error;
  }
  if (errorMessage) {
    redirect(`/rechnungen/${id}?error=${encodeURIComponent(errorMessage)}`);
  }
  revalidatePath("/rechnungen");
  revalidatePath(`/rechnungen/${id}`);
  redirect(`/rechnungen/${creditId}${sendAfter ? "?send=1" : ""}`);
}

/** Ausgewaehlte Rechnungen der Liste als bezahlt markieren: je Rechnung eine eigene Zahlung, Ergebnis je Rechnung. */
export async function markInvoicesPaidAction(input: BulkPaymentInput): Promise<{ ok: true; items: BulkPaymentItem[] } | { ok: false; error: string }> {
  try {
    const actor = await requireSessionActor();
    const org = await requireActionOrg();
    const items = await payInvoicesBulk(org.id, input, { actor });
    revalidatePath("/rechnungen");
    return { ok: true, items };
  } catch (e) {
    if (e instanceof ZodError) return { ok: false, error: e.issues.map(issueText).join("; ") };
    return { ok: false, error: actionError(e, "markInvoicesPaidAction", "Die Zahlungen konnten nicht erfasst werden.").error };
  }
}
