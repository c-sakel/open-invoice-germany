/**
 * Fahrten und Reisen des Unternehmers: anlegen, aendern, loeschen, auflisten. Ein Eintrag ist frei aenderbar, bis er auf einem
 * Eigenbeleg steht (`receiptId`); danach nur noch ueber „Wieder freigeben“ (book.ts). Der Betrag wird immer hier berechnet,
 * nie vom Formular uebernommen. Jede Anlage, Aenderung und Loeschung steht mit Inhalt im Aenderungsprotokoll. Eine Reise ueber den Jahreswechsel wird in zwei Eintraege geteilt, je Jahr mit seinen Saetzen.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { projectLabel } from "@/domain/project/label";
import { assertProjectAssignable } from "@/domain/project/manage";
import { travelEntrySchema, type DriveInput, type TripFormInput } from "@/schemas/travel";
import { driveCents, tripCents, type MealMap } from "./calc";
import type { TravelRow } from "./describe";
import { travelRates, type TravelRates } from "./rates";
import { recordChanges, recordCreated, recordedChange, recordedTx } from "@/domain/audit/record";

const BOOKED_TEXT = "Der Eintrag steht schon auf einem Eigenbeleg und kann nicht mehr geändert werden.";

function ratesFor(day: string): TravelRates {
  const year = Number(day.slice(0, 4));
  const rates = travelRates(year);
  if (!rates) throw new ValidationError(`Für ${year} sind noch keine Pauschalen hinterlegt. Bitte das Programm aktualisieren.`);
  return rates;
}

type EntryData = Omit<Prisma.TravelEntryUncheckedCreateInput, "orgId" | "createdBy">;

function driveData(v: DriveInput): EntryData {
  return {
    kind: "DRIVE", day: v.day, endDay: v.day, startTime: null, endTime: null, fromPlace: v.fromPlace, toPlace: v.toPlace, purpose: v.purpose,
    customerId: v.customerId, projectId: v.projectId, km: v.km, roundTrip: v.roundTrip, vehicle: v.vehicle, country: null, fullDayCents: null, partialDayCents: null,
    mealsJson: null, amountCents: driveCents(v, ratesFor(v.day)),
  };
}

function tripData(v: TripFormInput, part: { day: string; endDay: string; continuesBefore: boolean; continuesAfter: boolean }): EntryData {
  const rates = ratesFor(part.day);
  const fullDayCents = v.foreign?.fullDayCents ?? rates.fullDayCents;
  const partialDayCents = v.foreign?.partialDayCents ?? rates.partialDayCents;
  const meals: MealMap = Object.fromEntries(Object.entries(v.meals).filter(([d, m]) => d >= part.day && d <= part.endDay && m.length > 0));
  const amountCents = tripCents({ ...part, startTime: v.startTime, endTime: v.endTime, fullDayCents, partialDayCents, meals });
  return {
    kind: "TRIP", ...part, startTime: v.startTime, endTime: v.endTime, fromPlace: null, toPlace: v.toPlace, purpose: v.purpose, customerId: v.customerId, projectId: v.projectId,
    km: null, roundTrip: false, vehicle: null, country: v.foreign?.country ?? null, fullDayCents, partialDayCents,
    mealsJson: Object.keys(meals).length > 0 ? JSON.stringify(meals) : null, amountCents,
  };
}

function entryData(v: DriveInput | TripFormInput): EntryData[] {
  if (v.kind === "DRIVE") return [driveData(v)];
  const year = v.day.slice(0, 4);
  const whole = { day: v.day, endDay: v.endDay, continuesBefore: false, continuesAfter: false };
  const parts =
    year === v.endDay.slice(0, 4)
      ? [whole]
      : [
          { ...whole, endDay: `${year}-12-31`, continuesAfter: true },
          { ...whole, day: `${v.endDay.slice(0, 4)}-01-01`, continuesBefore: true },
        ];
  return parts.map((p) => tripData(v, p));
}

/** Speichert einen Eintrag; ohne `id` neu. Liefert die Ids (zwei bei einer Reise ueber den Jahreswechsel). */
export async function saveTravelEntry(orgId: string, raw: unknown, actor: string, id?: string): Promise<{ ids: string[]; amountCents: number }> {
  const v = travelEntrySchema.parse(raw);
  const rows = entryData(v);
  const amountCents = rows.reduce((s, r) => s + r.amountCents, 0);
  if (amountCents === 0) {
    throw new ValidationError(
      v.kind === "TRIP" && v.day === v.endDay && Object.keys(v.meals).length === 0
        ? "Unter 8 Stunden gibt es keine Verpflegungspauschale. Die Fahrt selbst kannst du als „Fahrt“ eintragen."
        : "Nach dem Abzug für das Essen bleibt nichts übrig.",
    );
  }
  return recordedTx(orgId, async (tx) => {
    if (v.customerId !== null && !(await tx.customer.findFirst({ where: { id: v.customerId, orgId }, select: { id: true } }))) throw new NotFoundError("Kunde nicht gefunden.");
    if (id === undefined) {
      if (v.projectId !== null) await assertProjectAssignable(tx, orgId, v.projectId);
      const ids: string[] = [];
      for (const data of rows) ids.push((await tx.travelEntry.create({ data: { ...data, orgId, createdBy: actor }, select: { id: true } })).id);
      await recordCreated(tx, { orgId, actor }, "TRAVEL_ENTRY", ids);
      return { ids, amountCents };
    }
    const old = await tx.travelEntry.findFirst({ where: { id, orgId }, select: { receiptId: true, projectId: true, continuesBefore: true, continuesAfter: true } });
    if (!old) throw new NotFoundError("Eintrag nicht gefunden.");
    if (old.continuesBefore || old.continuesAfter || rows.length > 1) throw new ValidationError("Eine Reise über den Jahreswechsel bitte löschen und neu eintragen.");
    if (v.projectId !== null && v.projectId !== old.projectId) await assertProjectAssignable(tx, orgId, v.projectId);
    const res = await recordChanges(tx, { orgId, actor }, { table: "TRAVEL_ENTRY", where: { id, orgId } }, () => tx.travelEntry.updateMany({ where: { id, orgId, receiptId: null }, data: rows[0]! }));
    if (res.count !== 1) throw new ValidationError(BOOKED_TEXT);
    return { ids: [id], amountCents };
  });
}

export async function deleteTravelEntry(orgId: string, id: string, actor: string = "system"): Promise<void> {
  const res = await recordedChange({ orgId, actor }, { table: "TRAVEL_ENTRY", where: { id, orgId } }, (tx) => tx.travelEntry.deleteMany({ where: { id, orgId, receiptId: null } }));
  if (res.count === 1) return;
  const row = await dbInternal.travelEntry.findFirst({ where: { id, orgId }, select: { id: true } });
  if (row) throw new ValidationError(BOOKED_TEXT);
  throw new NotFoundError("Eintrag nicht gefunden.");
}

export const TRAVEL_SELECT = {
  id: true, kind: true, day: true, startTime: true, endDay: true, endTime: true, fromPlace: true, toPlace: true, purpose: true, customerId: true, km: true,
  roundTrip: true, vehicle: true, country: true, fullDayCents: true, partialDayCents: true, mealsJson: true, continuesBefore: true, continuesAfter: true,
  amountCents: true, receiptId: true, updatedAt: true, projectId: true,
  project: { select: { number: true, name: true } },
  customer: { select: { name: true } },
  receipt: { select: { id: true, bookedEntryId: true, status: true } },
} as const satisfies Prisma.TravelEntrySelect;

type Selected = Prisma.TravelEntryGetPayload<{ select: typeof TRAVEL_SELECT }>;

/** OPEN = frei, BOOKED = gebucht, REVERSED = Buchung storniert, Beleg noch da. */
export type TravelState = "OPEN" | "BOOKED" | "REVERSED";
export interface TravelListRow extends TravelRow {
  customerId: string | null;
  projectId: string | null;
  projectName: string | null;
  receiptId: string | null;
  state: TravelState;
}

export function toTravelRow(r: Selected): TravelListRow {
  const { customer, receipt, project, ...rest } = r;
  return { ...rest, customerName: customer?.name ?? null, projectName: project === null ? null : projectLabel(project), state: receipt === null ? "OPEN" : receipt.bookedEntryId !== null ? "BOOKED" : "REVERSED" };
}

/** Alle Eintraege eines Jahres (nach Ende), neueste zuerst. */
export async function listTravelEntries(orgId: string, year: number): Promise<TravelListRow[]> {
  const rows = await dbInternal.travelEntry.findMany({
    where: { orgId, endDay: { gte: `${year}-01-01`, lte: `${year}-12-31` } },
    orderBy: [{ endDay: "desc" }, { createdAt: "desc" }],
    select: TRAVEL_SELECT,
  });
  return rows.map(toTravelRow);
}

export async function getTravelEntry(orgId: string, id: string): Promise<TravelListRow | null> {
  const row = await dbInternal.travelEntry.findFirst({ where: { id, orgId }, select: TRAVEL_SELECT });
  return row === null ? null : toTravelRow(row);
}

/** Zuletzt eingetragene Fahrt als Vorlage fuer „Letzte Fahrt wiederholen“. */
export async function lastDrive(orgId: string): Promise<TravelListRow | null> {
  const row = await dbInternal.travelEntry.findFirst({ where: { orgId, kind: "DRIVE" }, orderBy: { createdAt: "desc" }, select: TRAVEL_SELECT });
  return row === null ? null : toTravelRow(row);
}

export async function travelYears(orgId: string, current: number): Promise<number[]> {
  const rows = await dbInternal.travelEntry.findMany({ where: { orgId }, distinct: ["endDay"], select: { endDay: true } });
  return [...new Set([current, ...rows.map((r) => Number(r.endDay.slice(0, 4)))])].sort((a, b) => b - a);
}
