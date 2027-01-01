import { z } from "zod";
import { MAX_ENTRY_MINUTES, minutesBetween } from "@/domain/time/calc";
import { dayKeySchema } from "./travel";

const activity = z.string("Bitte eingeben, was du gemacht hast.").trim().min(1, "Bitte eingeben, was du gemacht hast.").max(500, "Tätigkeit: höchstens 500 Zeichen");
const rateCents = z.number("Bitte einen Stundensatz eingeben.").int().min(0).max(100_000_00, "Der Stundensatz ist zu hoch.");
const customerId = z.string("Bitte einen Kunden wählen.").min(1, "Bitte einen Kunden wählen.").max(64);
const projectId = z.string().min(1).max(64).nullable();
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Bitte eine Uhrzeit eingeben, zum Beispiel 08:30.").nullable();
const minutes = z.number("Bitte die Dauer eingeben.").int().min(1, "Bitte die Dauer eingeben.").max(MAX_ENTRY_MINUTES, "Höchstens 24 Stunden je Eintrag.");

export const timeEntrySchema = z
  .object({
    /** Ohne Angabe der Kunde des Projekts. */
    customerId: customerId.nullish().transform((v) => v ?? null),
    projectId: projectId.default(null),
    day: dayKeySchema,
    /** Ohne Angabe aus Start und Ende. */
    minutes: minutes.optional(),
    startTime: clock.default(null),
    endTime: clock.default(null),
    activity,
    /** Ohne Angabe der Satz des Projekts, sonst der zuletzt beim Kunden benutzte. */
    rateCents: rateCents.optional(),
    billable: z.boolean().optional(),
    /** Benutzer, für den eingetragen wird; ohne Angabe der angemeldete. */
    person: z.string().min(1).max(200).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.billable !== false && v.rateCents === 0) ctx.addIssue({ code: "custom", path: ["rateCents"], message: "Bitte einen Stundensatz eingeben oder „Dem Kunden berechnen“ ausschalten." });
    if (v.customerId === null && v.projectId === null) ctx.addIssue({ code: "custom", path: ["customerId"], message: "Bitte einen Kunden oder ein Projekt wählen." });
    if ((v.startTime === null) !== (v.endTime === null)) ctx.addIssue({ code: "custom", path: ["endTime"], message: "Bitte Start und Ende eingeben oder beides leer lassen." });
    if (v.startTime !== null && v.endTime !== null) {
      if (v.minutes !== undefined && v.minutes > minutesBetween(v.startTime, v.endTime)) ctx.addIssue({ code: "custom", path: ["minutes"], message: "Die Dauer ist länger als die Zeit zwischen Start und Ende." });
    } else if (v.minutes === undefined) ctx.addIssue({ code: "custom", path: ["minutes"], message: "Bitte die Dauer eingeben." });
  });
export type TimeEntryInput = z.input<typeof timeEntrySchema>;

/** Teil-Update (REST, MCP): Weggelassenes bleibt; die Regeln von `timeEntrySchema` prueft `patchTimeEntry` am Ergebnis. */
export const timeEntryPatchSchema = z
  .object({ customerId, projectId, day: dayKeySchema, minutes, startTime: clock, endTime: clock, activity, rateCents, billable: z.boolean(), person: z.string().min(1).max(200) })
  .partial();

/** Ohne Angabe der einzige Benutzer der Firma; bei mehreren ist die Angabe Pflicht. */
export const timerPersonSchema = z.object({ person: z.string().min(1).max(200).optional().describe("Id oder E-Mail-Adresse des Benutzers; nur bei mehreren Benutzern nötig") });

export const timerStartSchema = z
  .object({ customerId: customerId.nullish().transform((v) => v ?? null), projectId: projectId.default(null), activity, rateCents: rateCents.optional() })
  .superRefine((v, ctx) => {
    if (v.customerId === null && v.projectId === null) ctx.addIssue({ code: "custom", path: ["customerId"], message: "Bitte einen Kunden oder ein Projekt wählen." });
  });
export type TimerStartInput = z.input<typeof timerStartSchema>;

/** Eine Zelle der Wochentabelle; 0 Minuten löschen den Eintrag. */
export const weekCellSchema = z.object({
  /** Vorhandener Eintrag der Zelle; null = noch keiner. */
  entryId: z.string().min(1).max(64).nullable(),
  customerId,
  projectId,
  activity,
  rateCents,
  billable: z.boolean(),
  day: dayKeySchema,
  minutes: z.number("Bitte so eingeben: 1:30 oder 1,5.").int().min(0).max(MAX_ENTRY_MINUTES, "Höchstens 24 Stunden je Tag."),
  person: z.string().min(1).max(64).optional(),
});
export type WeekCellInput = z.input<typeof weekCellSchema>;

export const TIME_STATES = ["open", "draft", "billed", "free"] as const;
export const timeFilterSchema = z.object({
  projectId: z.string().min(1).max(64).optional().describe('Id des Projekts; "none" = ohne Projekt'),
  customerId: z.string().min(1).max(64).optional(),
  person: z.string().min(1).max(64).optional().describe("Id des Benutzers, der die Zeit eingetragen hat"),
  state: z.enum(TIME_STATES).optional().describe("open = noch nicht berechnet, draft = auf einem Rechnungsentwurf, billed = berechnet, free = wird nicht berechnet"),
  from: dayKeySchema.optional(),
  to: dayKeySchema.optional(),
});
export const timeListFilterSchema = timeFilterSchema.extend({ limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) });
export type TimeFilter = z.infer<typeof timeFilterSchema>;

/** So werden offene Zeiten zu Positionen zusammengefasst. */
export const TIME_GROUPINGS = ["ACTIVITY", "DAY", "TOTAL", "ENTRY"] as const;
export type TimeGrouping = (typeof TIME_GROUPINGS)[number];

export const timeBillSchema = z.object({
  customerId,
  /** Nur die Zeiten dieses Projekts; ohne Angabe alle offenen Zeiten des Kunden. */
  projectId: z.string().min(1).max(64).optional(),
  grouping: z.enum(TIME_GROUPINGS).default("ENTRY").describe("ACTIVITY = eine Position je Tätigkeit, DAY = je Tag, TOTAL = eine Summe, ENTRY = jede Zeit einzeln"),
  /** Nur Zeiten bis zu diesem Tag. */
  to: dayKeySchema.optional(),
  attachReport: z.boolean().default(false).describe("Stundennachweis als PDF an die Rechnung hängen"),
});
export type TimeBillInput = z.input<typeof timeBillSchema>;
