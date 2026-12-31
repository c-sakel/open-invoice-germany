"use server";

/**
 * Server-Actions der Eingangsseite (Kontierung speichern, Buchen, beides zusammen, Buchung stornieren, Zahlung erfassen, Zahlung stornieren):
 * Same-Origin, Organisation und Benutzer aus der Sitzung, Zod in den Domaindiensten. Ohne Sitzung wird mit festem Fehler
 * abgebrochen. Es gibt keinen Weg, Journalbuchungen zu bearbeiten.
 */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import {
  bookCore,
  bookWithPaymentCore,
  recordPaymentCore,
  reverseBookingCore,
  reversePaymentCore,
  saveAllocationCore,
  saveAndBookCore,
  saveFxRateCore,
  type BookDto,
  type PaymentDto,
  type ReverseDto,
  type SaveAllocationDto,
  type SaveAndBookResult,
  type UiResult,
} from "@/components/incoming/incoming-accounting-core";

import {
  bookReceiptCore,
  previewReceiptCore,
  saveReceiptCore,
  undoReceiptBookingCore,
  type BookReceiptInput,
  type BookReceiptResult,
  type ReceiptPreviewDto,
  type SaveReceiptInput,
} from "@/components/incoming/incoming-book-core";

const FORBIDDEN = "Anfrage nicht zulässig.";

async function guard(): Promise<{ orgId: string; actor: string } | null> {
  const h = await headers();
  if (!isSameOriginHeaders(h, h.get("host") ?? "")) return null;
  const org = await requireActionOrg();
  return { orgId: org.id, actor: await requireSessionActor() };
}

function refresh(id: unknown): void {
  revalidatePath("/eingang");
  revalidatePath("/buchhaltung/journal");
  if (typeof id === "string" && id.length > 0 && id.length <= 64) revalidatePath(`/eingang/${id}`);
}

export async function saveIncomingAllocationAction(id: unknown, input: unknown): Promise<UiResult<SaveAllocationDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await saveAllocationCore(g.orgId, g.actor, id, input);
  if (r.ok) refresh(id);
  return r;
}

/** Wechselkurs an einem Beleg in Fremdwaehrung. */
export async function saveIncomingFxRateAction(id: unknown, input: unknown): Promise<UiResult<null>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await saveFxRateCore(g.orgId, g.actor, id, input);
  if (r.ok) refresh(id);
  return r;
}

export async function bookIncomingAction(id: unknown, input: unknown): Promise<UiResult<BookDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await bookCore(g.orgId, g.actor, id, input);
  if (r.ok) refresh(id);
  return r;
}

export async function saveAndBookIncomingAction(id: unknown, allocation: unknown, booking: unknown): Promise<SaveAndBookResult> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN, saved: false };
  const r = await saveAndBookCore(g.orgId, g.actor, id, allocation, booking);
  if (r.ok || r.saved) refresh(id);
  return r;
}

/** Angaben, Kontierung und Buchung in einem Aufruf; Auffaelligkeiten kommen zur Bestaetigung zurueck. */
export async function bookReceiptAction(id: unknown, input: BookReceiptInput): Promise<BookReceiptResult> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN, saved: false };
  const r = await bookReceiptCore(g.orgId, g.actor, id, input);
  // Bei einer Rueckfrage bleibt die Seite stehen, damit die Eingaben nicht neu geladen werden.
  if (r.ok || r.concerns === undefined) refresh(id);
  if (r.ok) revalidatePath("/bankabgleich");
  return r;
}

/** „Nur speichern“: Angaben und, soweit vollstaendig, die Kontierung. */
export async function saveReceiptAction(id: unknown, input: SaveReceiptInput): Promise<UiResult<{ allocated: boolean }>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await saveReceiptCore(g.orgId, g.actor, id, input);
  refresh(id);
  return r;
}

/** Vorschlag und Bankzahlungen zu noch nicht gespeicherten Angaben (nur lesend). */
export async function previewReceiptAction(id: unknown, manual: unknown, wantedPayment?: unknown): Promise<UiResult<ReceiptPreviewDto | null>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  return previewReceiptCore(g.orgId, id, manual, wantedPayment);
}

/** „Rueckgaengig“ direkt nach dem Buchen. */
export async function undoReceiptBookingAction(id: unknown): Promise<UiResult<null>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await undoReceiptBookingCore(g.orgId, g.actor, id);
  if (r.ok) {
    refresh(id);
    revalidatePath("/bankabgleich");
  }
  return r;
}

/** Beleg buchen und mit der Bankzahlung verknuepfen (ein Schritt, eine Transaktion). */
export async function bookWithPaymentAction(id: unknown, input: unknown): Promise<UiResult<BookDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await bookWithPaymentCore(g.orgId, g.actor, id, input);
  if (r.ok) {
    refresh(id);
    revalidatePath("/bankabgleich");
  }
  return r;
}

export async function reverseIncomingBookingAction(id: unknown, input: unknown): Promise<UiResult<ReverseDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await reverseBookingCore(g.orgId, g.actor, id, input);
  if (r.ok) refresh(id);
  return r;
}

export async function recordIncomingPaymentAction(id: unknown, input: unknown): Promise<UiResult<PaymentDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await recordPaymentCore(g.orgId, g.actor, id, input);
  if (r.ok) refresh(id);
  return r;
}

export async function reverseIncomingPaymentAction(id: unknown, paymentId: unknown, input: unknown): Promise<UiResult<ReverseDto>> {
  const g = await guard();
  if (!g) return { ok: false, error: FORBIDDEN };
  const r = await reversePaymentCore(g.orgId, g.actor, id, paymentId, input);
  if (r.ok) refresh(id);
  return r;
}
