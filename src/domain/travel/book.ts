/**
 * Fahrten und Reisen eines Monats als ein Eigenbeleg buchen: PDF ueber die Annahme ins Archiv (`docType OWN_RECEIPT`), Kopfdaten,
 * Kontierung, Buchung (Aufwand an Privateinlage, ohne Vorsteuer) und Verknuepfung der Eintraege in EINER Transaktion. Es gelten
 * dieselben Pruefungen wie bei jedem Eingangsbeleg (Periode, Buchfuehrungsbeginn, Festschreibung).
 *
 * Jeder Eintrag steht hoechstens auf einem Beleg: `receiptId` wird nur gesetzt, solange es leer ist. Derselbe Aufruf noch
 * einmal liefert den vorhandenen Beleg (`replayed`).
 */
import { createHash } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { berlinDateKey, berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { AccountingError } from "@/domain/accounting/errors";
import { extendChart } from "@/domain/accounting/chart-extend";
import { bookIncomingInvoiceWithinTx } from "@/domain/accounting/incoming/book";
import { cleanActor, resolveNow, saveIncomingAllocationWithinTx, type WriteOptions } from "@/domain/accounting/incoming/allocation";
import { INCOMING_ENTITY, isAccountingEnabled, loadSystemAccounts } from "@/domain/accounting/incoming/read";
import { IncomingDuplicateError } from "@/domain/incoming/errors";
import { receiveIncomingInvoice } from "@/domain/incoming/receive";
import { changeIncomingStatus } from "@/domain/incoming/status";
import { incomingManualSchema } from "@/schemas/incoming";
import { travelBookSchema } from "@/schemas/travel";
import { germanDay } from "./calc";
import { toTravelRow, TRAVEL_SELECT } from "./entries";
import { renderTravelPdf } from "./pdf";
import { travelRates } from "./rates";
import { recordChanges, recordedTx } from "@/domain/audit/record";

export const DRIVE_CATEGORY = "KFZ_PRIVATFAHRZEUG";
export const MEAL_CATEGORY = "VERPFLEGUNGSMEHRAUFWAND";

const CHANGED_TEXT = "Ein Eintrag wurde inzwischen geändert oder schon gebucht. Bitte die Seite neu laden.";

export interface TravelBookResult {
  receiptId: string;
  totalCents: number;
  replayed: boolean;
}

/** Kategorie samt Konto; fehlt sie in einem aelteren Kontenrahmen, wird er ergaenzt (legt nur Fehlendes an). */
async function ensureCategories(orgId: string, keys: readonly string[], actor: string, now: Date): Promise<void> {
  const usable = async (): Promise<boolean> =>
    (await dbInternal.bookingCategory.count({ where: { orgId, key: { in: [...keys] }, archived: false, ledgerAccount: { is: { archived: false } } } })) === keys.length;
  if (await usable()) return;
  await extendChart(orgId, actor, { idempotencyKey: `travel:${orgId}`.slice(0, 100), now });
  if (!(await usable())) throw new AccountingError("CATEGORY_UNUSABLE");
}

export async function bookTravelEntries(orgId: string, raw: unknown, actor: string, options: WriteOptions = {}): Promise<TravelBookResult> {
  const input = travelBookSchema.parse(raw);
  const who = cleanActor(actor);
  const now = resolveNow(options);
  const ids = [...new Set(input.ids)];
  if (!(await isAccountingEnabled(dbInternal, orgId))) throw new AccountingError("NOT_ENABLED");

  const load = () => dbInternal.travelEntry.findMany({ where: { orgId, id: { in: ids } }, orderBy: [{ day: "asc" }, { createdAt: "asc" }, { id: "asc" }], select: TRAVEL_SELECT });
  const replay = (list: Awaited<ReturnType<typeof load>>): TravelBookResult | null => {
    const receiptId = list[0]?.receiptId ?? null;
    return receiptId !== null && list.length === ids.length && list.every((r) => r.receiptId === receiptId)
      ? { receiptId, totalCents: list.reduce((s, r) => s + r.amountCents, 0), replayed: true }
      : null;
  };

  const found = await load();
  if (found.length !== ids.length) throw new NotFoundError("Eintrag nicht gefunden.");
  const prior = replay(found);
  if (prior) return prior;
  if (found.some((r) => r.receiptId !== null)) throw new ValidationError(CHANGED_TEXT);
  const lastDay = found.reduce((d, r) => (r.endDay > d ? r.endDay : d), "");
  if (found.some((r) => r.endDay.slice(0, 7) !== lastDay.slice(0, 7))) throw new ValidationError("Bitte nur Einträge desselben Monats zusammen buchen.");
  if (lastDay > berlinDateKey(now)) throw new ValidationError("Eine Fahrt oder Reise liegt noch in der Zukunft. Bitte erst danach buchen.");

  const rows = found.map(toTravelRow);
  const sum = (kind: string): number => rows.filter((r) => r.kind === kind).reduce((s, r) => s + r.amountCents, 0);
  const lines = [
    { categoryKey: DRIVE_CATEGORY, netCents: sum("DRIVE"), text: "Kilometerpauschale" },
    { categoryKey: MEAL_CATEGORY, netCents: sum("TRIP"), text: "Verpflegungspauschale" },
  ].filter((l) => l.netCents > 0);
  const totalCents = lines.reduce((s, l) => s + l.netCents, 0);
  await ensureCategories(orgId, lines.map((l) => l.categoryKey), who, now);

  const org = await dbInternal.organization.findUnique({ where: { id: orgId }, select: { legalName: true, addressLine1: true, postalCode: true, city: true } });
  if (!org) throw new NotFoundError("Firma nicht gefunden.");
  // Der Akteur ist in der Oberflaeche die Id des Nutzers; auf dem Beleg steht die lesbare Anmeldung.
  const user = await dbInternal.user.findUnique({ where: { id: who }, select: { email: true } });
  // Kennung aus Eintraegen und ihrem Stand: ein zweiter gleichzeitiger Klick ergibt dieselbe Datei, nach „Wieder freigeben“ eine neue.
  const key = createHash("sha256").update(JSON.stringify([orgId, found.map((r) => [r.id, r.updatedAt.toISOString()])]), "utf8").digest("hex");
  const reference = `RK-${key.slice(0, 8).toUpperCase()}`;
  const t = berlinParts(now);
  const pdf = await renderTravelPdf({
    reference,
    rows,
    totalCents,
    sourceNote: travelRates(Number(lastDay.slice(0, 4)))?.sourceNote ?? "",
    issuer: { name: org.legalName, addressLine1: org.addressLine1, postalCode: org.postalCode, city: org.city },
    createdBy: user?.email ?? who,
    createdAt: berlinMidnight(t.year, t.month, t.day),
  });
  const manual = incomingManualSchema.parse({ supplierName: org.legalName, number: reference, issueDate: lastDay, grossCents: totalCents, currency: "EUR" });

  try {
    const received = await receiveIncomingInvoice(orgId, pdf, {
      fileName: `reisekosten-${lastDay.slice(0, 7)}-${key.slice(0, 12)}.pdf`,
      channel: "FORM",
      actor: who,
      now,
      docType: "OWN_RECEIPT",
      withinTx: async (tx, receiptId) => {
        await tx.incomingInvoice.update({ where: { id: receiptId }, data: { manualJson: JSON.stringify(manual) }, select: { id: true } });
        // Stand beim Lesen = Stand auf dem PDF, sonst Abbruch: nichts wird mit veralteten Angaben gebucht.
        await recordChanges(tx, { orgId, actor: who, at: now, action: "BOOK" }, { table: "TRAVEL_ENTRY", where: { id: { in: found.map((r) => r.id) }, orgId } }, async () => {
          for (const r of found) {
            const claimed = await tx.travelEntry.updateMany({ where: { id: r.id, orgId, receiptId: null, updatedAt: r.updatedAt }, data: { receiptId } });
            if (claimed.count !== 1) throw new ValidationError(CHANGED_TEXT);
          }
        });
        await appendChangeLog(tx, {
          orgId, entity: INCOMING_ENTITY, entityId: receiptId, action: "OWN_RECEIPT", actor: who, at: now,
          diff: { date: lastDay, grossCents: totalCents, travelEntryIds: found.map((r) => r.id), reference },
        });
        await saveIncomingAllocationWithinTx(tx, orgId, receiptId, { lines: lines.map((l) => ({ ...l, taxCode: "NO_VST" as const })) }, who, now);
        const deposit = (await loadSystemAccounts(tx, orgId)).PRIVATE_DEPOSIT;
        if (deposit === undefined) throw new AccountingError("MONEY_ACCOUNT_MISSING");
        await bookIncomingInvoiceWithinTx(tx, orgId, receiptId, { mode: "PAID", moneyAccountNumber: deposit, ...(input.bookingDate !== undefined ? { bookingDate: input.bookingDate } : {}) }, who, now);
      },
    });
    return { receiptId: received.id, totalCents, replayed: false };
  } catch (e) {
    // Gleichzeitiger gleicher Klick: der andere hat schon gebucht, dann gilt dessen Beleg.
    if (e instanceof IncomingDuplicateError || e instanceof ValidationError) {
      const winner = replay(await load());
      if (winner) return winner;
      throw new ValidationError(CHANGED_TEXT);
    }
    throw e;
  }
}

/**
 * Gibt die Eintraege eines Eigenbelegs wieder frei. Nur nach Storno der Buchung; der Beleg bleibt archiviert und wird als
 * abgelehnt gekennzeichnet, damit er nicht ein zweites Mal gebucht wird.
 */
export async function releaseTravelReceipt(orgId: string, receiptId: string, actor: string, options: WriteOptions = {}): Promise<number> {
  const receipt = await dbInternal.incomingInvoice.findFirst({ where: { id: receiptId, orgId, travelEntries: { some: {} } }, select: { bookedEntryId: true, status: true } });
  if (!receipt) throw new NotFoundError("Beleg nicht gefunden.");
  if (receipt.bookedEntryId !== null) throw new ValidationError("Bitte zuerst die Buchung am Beleg stornieren.");
  const now = resolveNow(options);
  if (receipt.status !== "REJECTED") await changeIncomingStatus(orgId, receiptId, { action: "REJECT", reason: `Fahrten und Reisen am ${germanDay(berlinDateKey(now))} wieder freigegeben` }, actor, now);
  // Nur solange der Beleg ungebucht und abgelehnt ist; ein abgelehnter Beleg laesst sich nicht buchen.
  const res = await recordedTx(orgId, async (tx) => {
    const ids = (await tx.travelEntry.findMany({ where: { orgId, receiptId }, select: { id: true } })).map((r) => r.id);
    return recordChanges(tx, { orgId, actor, at: now, action: "RELEASE" }, { table: "TRAVEL_ENTRY", where: { id: { in: ids }, orgId } }, () =>
      tx.travelEntry.updateMany({ where: { orgId, receiptId, receipt: { is: { bookedEntryId: null, status: "REJECTED" } } }, data: { receiptId: null } }),
    );
  });
  return res.count;
}
