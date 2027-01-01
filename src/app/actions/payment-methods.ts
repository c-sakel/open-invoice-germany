"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireActionOrg, requireEditScope, requireSessionActor } from "@/lib/auth/require-session";
import {
  savePaymentMethod,
  deletePaymentMethod,
  PaymentMethodNotFoundError,
  SystemPaymentMethodProtectedError,
  PaymentMethodCodeConflictError,
  PaymentMethodInUseError,
} from "@/domain/payment-method/manage";
import type { ActionResult } from "./result";
import { actionError } from "./action-error";

function str(fd: FormData, key: string): string | undefined {
  const v = fd.get(key);
  const s = typeof v === "string" ? v.trim() : "";
  return s === "" ? undefined : s;
}

/** Legt eine Zahlungsmethode an oder aktualisiert sie (id gesetzt = Update). */
export async function savePaymentMethodAction(_prev: ActionResult, fd: FormData): Promise<ActionResult> {
  const id = str(fd, "id") ?? null;
  // Leere Felder ausdruecklich als null: ein weggelassenes Feld bliebe beim Aendern unveraendert.
  const raw = {
    code: str(fd, "code"),
    name: str(fd, "name"),
    description: str(fd, "description") ?? null,
    paymentTermsDays: str(fd, "paymentTermsDays") ? Number(str(fd, "paymentTermsDays")) : null,
    invoiceText: str(fd, "invoiceText") ?? null,
    bankAccountRef: str(fd, "bankAccountRef") ?? null,
    bankIban: str(fd, "bankIban") ?? null,
    bankBic: str(fd, "bankBic") ?? null,
    bankName: str(fd, "bankName") ?? null,
    untdidCode: str(fd, "untdidCode") ?? "ZZZ",
    // Leer = keine Vorgabe (NULL).
    onlineProvider: str(fd, "onlineProvider") ?? null,
    isActive: fd.get("isActive") === "on",
    sortOrder: str(fd, "sortOrder") ? Number(str(fd, "sortOrder")) : 0,
  };

  try {
    const org = await requireActionOrg();
    await requireEditScope("EINSTELLUNGEN");
    await savePaymentMethod(org.id, id, raw, { actor: await requireSessionActor() });
  } catch (e) {
    if (e instanceof PaymentMethodNotFoundError) return { ok: false, error: "Zahlungsmethode nicht gefunden." };
    if (e instanceof SystemPaymentMethodProtectedError) return { ok: false, error: e.message };
    if (e instanceof PaymentMethodCodeConflictError) return { ok: false, error: e.message };
    return actionError(e, "savePaymentMethodAction", "Speichern fehlgeschlagen.");
  }
  revalidatePath("/einstellungen/zahlungsmethoden");
  redirect("/einstellungen/zahlungsmethoden?saved=1");
}

/** Loescht eine (nicht-System-)Zahlungsmethode, sofern sie nicht mehr referenziert wird. */
export async function deletePaymentMethodAction(_prev: ActionResult, fd: FormData): Promise<ActionResult> {
  const id = str(fd, "id");
  if (!id) return { ok: false, error: "Zahlungsmethode nicht gefunden." };

  try {
    const org = await requireActionOrg();
    await deletePaymentMethod(org.id, id, await requireSessionActor());
  } catch (e) {
    if (e instanceof PaymentMethodNotFoundError) return { ok: false, error: "Zahlungsmethode nicht gefunden." };
    if (e instanceof SystemPaymentMethodProtectedError) return { ok: false, error: e.message };
    if (e instanceof PaymentMethodInUseError) return { ok: false, error: e.message };
    return actionError(e, "deletePaymentMethodAction", "Löschen fehlgeschlagen.");
  }
  revalidatePath("/einstellungen/zahlungsmethoden");
  return { ok: true };
}
