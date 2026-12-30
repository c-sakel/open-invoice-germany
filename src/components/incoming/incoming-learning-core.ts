/**
 * Kern der Server-Actions „immer so vorschlagen“ und „Gelerntes vergessen“ (Beleg und Einstellungen). Organisation und Akteur
 * kommen vom Aufrufer (Sitzung); Fehler nur mit festen Texten.
 */
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { isAccountingEnabled } from "@/domain/accounting/incoming/read";
import { forgetSupplier, forgetSupplierRule, getSupplierLearning, pinSupplierPosting, type SupplierLearningView } from "@/domain/accounting/incoming/supplier-rule";
import { failure, type CoreOptions, type UiResult } from "./incoming-accounting-core";

const ID_MESSAGE = "Ungültiger Eintrag.";
const id = z.string(ID_MESSAGE).trim().min(1, ID_MESSAGE).max(64, ID_MESSAGE);
const forgetSchema = z
  .object({ incomingInvoiceId: id.nullish(), ruleId: id.nullish() }, ID_MESSAGE)
  .refine((v) => Boolean(v.incomingInvoiceId ?? v.ruleId), ID_MESSAGE);

/** Stand des Lernens; null bei ausgeschalteter Buchhaltung. */
export async function loadLearningCore(orgId: string, incomingInvoiceId: string): Promise<SupplierLearningView | null> {
  return (await isAccountingEnabled(dbInternal, orgId)) ? getSupplierLearning(orgId, incomingInvoiceId) : null;
}

export async function pinSupplierCore(orgId: string, actor: string, input: unknown, opts: CoreOptions = {}): Promise<UiResult<null>> {
  try {
    await pinSupplierPosting(orgId, id.parse(input), actor, opts);
    return { ok: true, data: null };
  } catch (e) {
    return failure(e, "Vorgabe");
  }
}

export async function forgetSupplierCore(orgId: string, actor: string, input: unknown, opts: CoreOptions = {}): Promise<UiResult<null>> {
  try {
    const ref = forgetSchema.parse(input);
    if (ref.ruleId) await forgetSupplierRule(orgId, ref.ruleId, actor, opts);
    if (ref.incomingInvoiceId) await forgetSupplier(orgId, ref.incomingInvoiceId, actor, opts);
    return { ok: true, data: null };
  } catch (e) {
    return failure(e, "Vergessen");
  }
}
