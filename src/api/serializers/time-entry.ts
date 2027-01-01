/** Serialisierer fuer `/api/v1/TimeEntry` und die laufende Uhr (`src/domain/time/entries.ts`). */
import "../openapi-zod-init"; // muss vor jedem z.object()-Aufruf hier stehen
import { z } from "zod";
import type { RunningTimer, TimeRow } from "@/domain/time/entries";
import { iso } from "./common";

export function serializeTimeEntry(t: TimeRow) {
  return {
    objectName: "TimeEntry" as const,
    id: t.id,
    projectId: t.projectId,
    projectName: t.projectName,
    customerId: t.customerId,
    customerName: t.customerName,
    person: t.person,
    day: t.day,
    minutes: t.minutes,
    startTime: t.startTime,
    endTime: t.endTime,
    activity: t.activity,
    rateCents: t.rateCents,
    billable: t.billable,
    amountCents: t.amountCents,
    state: t.state,
    invoiceId: t.invoiceId,
    invoiceNumber: t.invoiceNumber,
  };
}

export const timeEntryResponseSchema = z.object({
  objectName: z.literal("TimeEntry"),
  id: z.string(),
  projectId: z.string().nullable(),
  projectName: z.string().nullable(),
  customerId: z.string(),
  customerName: z.string(),
  person: z.string().describe("Id des Benutzers, dessen Zeit es ist"),
  day: z.string(),
  minutes: z.number().int(),
  startTime: z.string().nullable(),
  endTime: z.string().nullable(),
  activity: z.string(),
  rateCents: z.number().int().describe("Stundensatz netto"),
  billable: z.boolean(),
  amountCents: z.number().int().describe("Wert netto, 0 = wird nicht berechnet"),
  state: z.enum(["OPEN", "NOT_BILLABLE", "DRAFT", "BILLED", "CANCELLED"]).describe("OPEN = noch nicht berechnet, NOT_BILLABLE = wird nicht berechnet, DRAFT = auf einem Entwurf, BILLED = berechnet, CANCELLED = Rechnung storniert"),
  invoiceId: z.string().nullable(),
  invoiceNumber: z.string().nullable(),
});

export function serializeTimer(t: RunningTimer, person: string) {
  return {
    objectName: "Timer" as const,
    person,
    startedAt: iso(t.startedAt),
    projectId: t.projectId,
    projectName: t.projectName,
    customerId: t.customerId,
    customerName: t.customerName,
    activity: t.activity,
    rateCents: t.rateCents,
  };
}

export const timerSchema = z.object({
  objectName: z.literal("Timer"),
  person: z.string(),
  startedAt: z.string().nullable(),
  projectId: z.string().nullable(),
  projectName: z.string().nullable(),
  customerId: z.string(),
  customerName: z.string(),
  activity: z.string(),
  rateCents: z.number().int(),
});
