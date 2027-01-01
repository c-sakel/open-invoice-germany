import { z } from "zod";
import { MEALS } from "@/domain/travel/calc";

/** Kalendertag `JJJJ-MM-TT`, den es wirklich gibt. */
export const dayKeySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Bitte ein Datum wählen.")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00.000Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "Dieses Datum gibt es nicht.");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Bitte eine Uhrzeit eingeben, zum Beispiel 08:30.");
const text = (label: string, max: number) => z.string().trim().min(1, `Bitte ausfüllen: ${label}.`).max(max, `${label}: höchstens ${max} Zeichen`);
const customerId = z.string().min(1).max(64).nullable().default(null);
const projectId = z.string().min(1).max(64).nullable().default(null);
const rate = z.number("Bitte den Satz für das Land eingeben.").int().positive("Bitte den Satz für das Land eingeben.").max(100_000, "Der Satz ist zu hoch.");

export const MAX_TRIP_DAYS = 100;

export const driveSchema = z.object({
  kind: z.literal("DRIVE"),
  day: dayKeySchema,
  fromPlace: text("Von", 120),
  toPlace: text("Nach", 120),
  purpose: text("Zweck", 200),
  customerId,
  projectId,
  km: z.number("Bitte die Kilometer eingeben.").int("Bitte volle Kilometer eingeben.").min(1, "Bitte die Kilometer eingeben.").max(5000, "Höchstens 5000 km je Fahrt."),
  roundTrip: z.boolean().default(false),
  vehicle: z.enum(["CAR", "OTHER"]).default("CAR"),
});

export const tripSchema = z
  .object({
    kind: z.literal("TRIP"),
    day: dayKeySchema,
    startTime: time,
    endDay: dayKeySchema,
    endTime: time,
    toPlace: text("Ort", 120),
    purpose: text("Zweck", 200),
    customerId,
    projectId,
    /** Ausland: Land und beide Saetze von Hand; null = Inland. */
    foreign: z.object({ country: text("Land", 80), fullDayCents: rate, partialDayCents: rate }).nullable().default(null),
    meals: z.record(dayKeySchema, z.array(z.enum(MEALS)).max(3)).default({}),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (v.endDay < v.day || (v.endDay === v.day && v.endTime <= v.startTime)) issue("endDay", "Das Ende liegt vor dem Beginn.");
    if ((Date.parse(v.endDay) - Date.parse(v.day)) / 86_400_000 >= MAX_TRIP_DAYS) issue("endDay", `Höchstens ${MAX_TRIP_DAYS} Tage je Reise. Bitte aufteilen.`);
    if (v.foreign && v.foreign.partialDayCents > v.foreign.fullDayCents) issue("foreign", "Der Satz für An- und Abreise ist höher als der volle Tagessatz.");
  });

export const travelEntrySchema = z.discriminatedUnion("kind", [driveSchema, tripSchema]);
export type TravelEntryInput = z.input<typeof travelEntrySchema>;
export type DriveInput = z.output<typeof driveSchema>;
export type TripFormInput = z.output<typeof tripSchema>;

export const travelBookSchema = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1, "Bitte mindestens einen Eintrag wählen.").max(400),
  /** Buchungstag, wenn der Monat schon abgeschlossen ist; sonst der letzte Tag der Auswahl. */
  bookingDate: dayKeySchema.optional(),
});
