/**
 * Mehrere Belege auf einmal (Belegliste): sichere buchen, Kategorie setzen, als bezahlt markieren. Jeder Beleg laeuft fuer
 * sich ueber denselben Weg wie auf der Belegseite und bekommt sein eigenes Ergebnis; ein Fehler haelt die uebrigen nicht auf.
 * „Sichere buchen“ prueft alle Bedingungen auf dem Server und laesst einen Beleg mit Auffaelligkeit unveraendert liegen.
 */
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { formatCents } from "@/lib/money";
import { accountingErrorText } from "@/components/accounting/accounting-ui";
import { bookingConcerns } from "@/domain/accounting/incoming/concerns";
import { effectiveHeader, INCOMING_DOC_SELECT, getIncomingAccounting } from "@/domain/accounting/incoming/read";
import { recordIncomingPayment } from "@/domain/accounting/incoming/payment";
import { ENTERTAINMENT_KEY, ENTERTAINMENT_NON_DEDUCTIBLE_KEY } from "@/domain/accounting/incoming/suggest-rules";
import type { ExtractionOrigin } from "@/domain/incoming/extract/merge";
import { getIncomingExtractions } from "@/domain/incoming/extract/read";
import { changeIncomingStatus } from "@/domain/incoming/status";
import { parseManual } from "@/domain/incoming/update";
import { allocationLineSchema, incomingPaymentSchema, type AllocationLineInput, type IncomingBookInput } from "@/schemas/accounting-incoming";
import type { IncomingManual } from "@/schemas/incoming";
import { assumedManual } from "./assumed-manual";
import { failure, loadIncomingPanelCore, loadReceiptPaymentsCore, saveAllocationCore, type CoreOptions, type IncomingPanelDto, type UiResult } from "./incoming-accounting-core";
import { buildAllocationInput, lineFromSource, splitEntertainmentLine } from "./incoming-accounting-ui";
import { bookInputFor, concernTexts, lineForGross, payAccounts, suggestionExtras, taxCodeForCategory } from "./incoming-booking-ui";
import { bookReceiptCore } from "./incoming-book-core";
import { accountingScope } from "./incoming-nav";

export const MAX_BULK = 50;
const id = z.string().min(1).max(64);
const ids = z.array(id).min(1, "Bitte mindestens einen Beleg auswählen.").max(MAX_BULK, `Höchstens ${MAX_BULK} Belege auf einmal.`).transform((v) => [...new Set(v)]);

export interface BulkItemDto {
  id: string;
  label: string;
  ok: boolean;
  /** Ergebnis bzw. Grund, warum nichts geschehen ist. */
  text: string;
}
type ItemResult = Pick<BulkItemDto, "ok" | "text">;

const skip = (text: string): ItemResult => ({ ok: false, text });

const ROW_SELECT = { ...INCOMING_DOC_SELECT, originalFileName: true, receivedAt: true } as const;
type Row = NonNullable<Awaited<ReturnType<typeof loadRow>>>;
const loadRow = (orgId: string, rowId: string) => dbInternal.incomingInvoice.findFirst({ where: { id: rowId, orgId }, select: ROW_SELECT });

/** Angaben, die der Beleg noch braucht; `trusted` = eindeutig erkannt, nicht nur vermutet. */
interface Assumed {
  manual: IncomingManual;
  extractionId: string | null;
  trusted: boolean;
}

/** Herkunft, aus der ohne Blick auf den Beleg gebucht werden darf; Unbekanntes (z. B. Texterkennung im Foto) zaehlt nicht. */
const TRUSTED_ORIGINS: ReadonlySet<ExtractionOrigin> = new Set<ExtractionOrigin>(["EINVOICE", "PDF_TEXT", "AI"]);

async function assumedFor(orgId: string, row: Row): Promise<Assumed | null> {
  if (row.kind !== "OTHER" || row.manualJson !== null) return null;
  const { merged } = await getIncomingExtractions(orgId, row.id);
  const a = assumedManual(merged);
  if (a === null) return null;
  const trusted = merged.plausible && merged.hints.length === 0 && Object.values(merged.fields).every((f) => TRUSTED_ORIGINS.has(f.origin));
  return { ...a, trusted };
}

async function each(orgId: string, list: readonly string[], what: string, run: (row: Row) => Promise<ItemResult>): Promise<UiResult<BulkItemDto[]>> {
  const out: BulkItemDto[] = [];
  for (const rowId of list) {
    const row = await loadRow(orgId, rowId);
    if (row === null) {
      out.push({ id: rowId, label: "Beleg", ...skip("Beleg nicht gefunden.") });
      continue;
    }
    let r: ItemResult;
    try {
      r = await run(row);
    } catch (e) {
      r = skip(failure(e, what).error);
    }
    const supplier = effectiveHeader((await loadRow(orgId, rowId)) ?? row).supplierName ?? (await getIncomingExtractions(orgId, rowId)).merged.fields.supplierName?.value;
    out.push({ id: rowId, label: supplier ?? row.originalFileName, ...r });
  }
  return { ok: true, data: out };
}

/** Zeilen fuers Buchen: gespeicherte Kontierung, sonst ein sicherer Vorschlag. */
function linesOf(dto: IncomingPanelDto): AllocationLineInput[] | null {
  const { allocation, suggestion, suggestionCheck } = dto.view;
  if (allocation.lines.length === 0 && !suggestionCheck.sure) return null;
  const built = buildAllocationInput((allocation.lines.length > 0 ? allocation.lines : suggestion).map((l) => lineFromSource(l)));
  return built.ok ? built.input.lines.map((l) => allocationLineSchema.parse(l)) : null;
}

/** Zahlweg wie zuletzt; eine Rechnung ohne Vorgeschichte ist offen, eine Quittung wird nicht geraten. */
function wayOf(dto: IncomingPanelDto): IncomingBookInput | null {
  const credit = dto.view.docType === "CREDIT_NOTE";
  const way = suggestionExtras(dto, payAccounts(dto, credit)).way ?? (dto.view.docType === "INVOICE" || credit ? "OPEN" : null);
  return way === null ? null : bookInputFor(way, "");
}

async function bookSure(orgId: string, actor: string, row: Row, opts: CoreOptions): Promise<ItemResult> {
  if (row.bookedEntryId !== null) return skip("Ist schon gebucht.");
  const assumed = await assumedFor(orgId, row);
  if (assumed !== null && !assumed.trusted) return skip("Nicht sicher erkannt. Bitte die Angaben prüfen.");
  const assumeManualJson = assumed ? JSON.stringify(assumed.manual) : undefined;
  const assume = assumeManualJson === undefined ? {} : { assumeManualJson };
  const dto = await loadIncomingPanelCore(orgId, row.id, { ...opts, ...assume });
  if (dto === null) return skip("Die Buchhaltung ist nicht eingeschaltet.");
  const blocker = dto.view.blockers.find((c) => c !== "ALLOCATION_MISSING");
  if (blocker) return skip(blocker === "HEADER_MISSING" ? "Es fehlen Angaben. Bitte den Beleg öffnen." : accountingErrorText(blocker));
  const lines = linesOf(dto);
  if (lines === null) return skip("Der Vorschlag ist unsicher. Bitte die Kategorie prüfen.");
  const booking = wayOf(dto);
  if (booking === null) return skip("Der Zahlweg ist nicht bekannt.");
  const concerns = await bookingConcerns(orgId, row.id, { lines, withPayment: false, ...assume }, opts.now);
  if ((await loadReceiptPaymentsCore(orgId, dto.view, undefined, assumeManualJson)).matches.some((m) => m.strong)) concerns.push({ code: "PAYMENT_FOUND" });
  if (concerns.length > 0) return skip(concernTexts(concerns).map((t) => t.text).join(" "));
  // Der Kern prueft nach dem Speichern der Angaben erneut; ohne Bestaetigung bucht er nichts Auffaelliges.
  const r = await bookReceiptCore(orgId, actor, row.id, { ...(assumed ? { manual: assumed.manual, ...(assumed.extractionId ? { extractionId: assumed.extractionId } : {}) } : {}), allocation: { lines }, booking }, opts);
  if (r.ok) return { ok: true, text: `Gebucht (Nr. ${r.data.seq}/${r.data.fiscalYear}).` };
  return skip(r.concerns !== undefined ? concernTexts(r.concerns).map((t) => t.text).join(" ") : r.error);
}

export async function bookSureCore(orgId: string, actor: string, raw: unknown, opts: CoreOptions = {}): Promise<UiResult<BulkItemDto[]>> {
  try {
    return await each(orgId, ids.parse(raw), "Sammelbuchung", (row) => bookSure(orgId, actor, row, opts));
  } catch (e) {
    return failure(e, "Sammelbuchung");
  }
}

const categorySchema = z.object({ ids, categoryKey: z.string().min(1, "Bitte eine Kategorie wählen.").max(60) });

async function setCategory(orgId: string, actor: string, row: Row, categoryKey: string, opts: CoreOptions): Promise<ItemResult> {
  if (row.bookedEntryId !== null) return skip("Ist schon gebucht.");
  const assumed = await assumedFor(orgId, row);
  const dto = await loadIncomingPanelCore(orgId, row.id, { ...opts, ...(assumed ? { assumeManualJson: JSON.stringify(assumed.manual) } : {}) });
  if (dto === null) return skip("Die Buchhaltung ist nicht eingeschaltet.");
  const gross = dto.view.header.grossCents;
  if (gross === null) return skip("Der Betrag fehlt. Bitte den Beleg öffnen.");
  if (dto.view.header.currency !== "EUR") return skip("Zuerst den Kurs am Beleg festlegen.");
  const category = dto.categories.find((c) => c.key === categoryKey);
  if (!category) return skip("Diese Kategorie passt nicht zu Belegen.");
  const { allocation, suggestion } = dto.view;
  // Eine Aufteilung hat jemand bewusst gewaehlt; sie wird hier nicht ueberschrieben.
  if (allocation.lines.length > 1) return skip("Der Beleg ist aufgeteilt. Bitte einzeln ändern.");
  // Vorgeschlagene Bewirtung ist 70/30 geteilt: Fuer eine andere Kategorie zaehlt wieder der ganze Betrag.
  const split = suggestion.some((l) => l.categoryKey === ENTERTAINMENT_NON_DEDUCTIBLE_KEY);
  if (allocation.lines.length === 0 && split && suggestion.length > 2) return skip("Der Beleg hat mehrere Steuersätze. Bitte einzeln ändern.");
  const base = (allocation.lines.length > 0 ? allocation.lines : split ? suggestion.slice(0, 1) : suggestion).map((l) => lineFromSource(l));
  const taxes = row.manualJson !== null ? parseManual(row.manualJson)?.taxes : assumed?.manual.taxes;
  const next =
    base.length > 1
      ? base.map((l) => ({ ...l, categoryKey }))
      : [base[0] ?? lineFromSource({ categoryKey, netCents: gross, taxCode: "" })].map((l) => lineForGross({ ...l, categoryKey }, taxCodeForCategory(l.taxCode, category.defaultTaxCode, (taxes ?? []).map((t) => t.rateBasisPoints)), gross));
  const built = buildAllocationInput(categoryKey === ENTERTAINMENT_KEY ? next.flatMap(splitEntertainmentLine) : next);
  if (!built.ok) return skip("Die Umsatzsteuer ist nicht bekannt. Bitte den Beleg öffnen.");
  const r = await saveAllocationCore(orgId, actor, row.id, built.input, opts);
  return r.ok ? { ok: true, text: `Kategorie „${category.name}“ gesetzt.` } : skip(r.error);
}

export async function setCategoryCore(orgId: string, actor: string, raw: unknown, opts: CoreOptions = {}): Promise<UiResult<BulkItemDto[]>> {
  try {
    const input = categorySchema.parse(raw);
    return await each(orgId, input.ids, "Kategorie setzen", (row) => setCategory(orgId, actor, row, input.categoryKey, opts));
  } catch (e) {
    return failure(e, "Kategorie setzen");
  }
}

const paidSchema = z.object({
  /** Je Beleg eine eigene Idempotenz-Id aus dem Dialog. */
  items: z.array(z.object({ id, idempotencyKey: incomingPaymentSchema.shape.idempotencyKey.unwrap() })).min(1, "Bitte mindestens einen Beleg auswählen.").max(MAX_BULK, `Höchstens ${MAX_BULK} Belege auf einmal.`),
  paidOn: incomingPaymentSchema.shape.paidAt,
  /** Nur mit Buchhaltung. */
  moneyAccountNumber: incomingPaymentSchema.shape.moneyAccountNumber.optional(),
});
export type MarkPaidInput = z.input<typeof paidSchema>;

/** Buchhaltung aus: nur ein Merker am Beleg, ueber die vorhandenen Schritte (geprueft, freigegeben, bezahlt). */
async function markStatusPaid(orgId: string, actor: string, row: Row, paidOn: string, opts: CoreOptions): Promise<ItemResult> {
  if (row.status === "PAID") return skip("Ist schon als bezahlt vermerkt.");
  if (row.status === "REJECTED") return skip("Der Beleg ist abgelehnt.");
  const now = opts.now ?? new Date();
  if (row.status === "NEW") await changeIncomingStatus(orgId, row.id, { action: "CHECK" }, actor, now);
  if (row.status !== "APPROVED") await changeIncomingStatus(orgId, row.id, { action: "APPROVE" }, actor, now);
  await changeIncomingStatus(orgId, row.id, { action: "MARK_PAID", paidOn }, actor, now);
  return { ok: true, text: "Als bezahlt vermerkt." };
}

async function markPaid(orgId: string, actor: string, row: Row, idempotencyKey: string, paidOn: string, moneyAccountNumber: number | undefined, opts: CoreOptions): Promise<ItemResult> {
  const scope = await accountingScope(orgId);
  if (row.bookedEntryId === null && (scope === null || (scope.bookkeepingStart !== null && row.receivedAt < scope.bookkeepingStart))) return markStatusPaid(orgId, actor, row, paidOn, opts);
  if (row.bookedEntryId === null) return skip("Noch nicht gebucht. Bitte zuerst buchen.");
  const { openCents } = await getIncomingAccounting(orgId, row.id);
  if (openCents === null || openCents <= 0) return skip("Ist schon bezahlt.");
  if (moneyAccountNumber === undefined) return skip("Bitte das Konto wählen.");
  await recordIncomingPayment(orgId, row.id, { amountCents: openCents, paidAt: paidOn, moneyAccountNumber, idempotencyKey }, actor, opts);
  return { ok: true, text: `Zahlung über ${formatCents(openCents)} erfasst.` };
}

export async function markPaidCore(orgId: string, actor: string, raw: unknown, opts: CoreOptions = {}): Promise<UiResult<BulkItemDto[]>> {
  try {
    const input = paidSchema.parse(raw);
    const keys = new Map(input.items.map((i) => [i.id, i.idempotencyKey]));
    return await each(orgId, [...keys.keys()], "Bezahlt markieren", (row) => markPaid(orgId, actor, row, keys.get(row.id)!, input.paidOn, input.moneyAccountNumber, opts));
  } catch (e) {
    return failure(e, "Bezahlt markieren");
  }
}
