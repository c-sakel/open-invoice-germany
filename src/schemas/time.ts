import { z } from "zod";
import { MAX_ENTRY_MINUTES } from "@/domain/time/calc";
import { dayKeySchema } from "./travel";

const activity = z.string().trim().min(1, "Bitte eingeben, was du gemacht hast.").max(500, "Tätigkeit: höchstens 500 Zeichen");
const rateCents = z.number("Bitte einen Stundensatz eingeben.").int().min(0).max(100_000_00, "Der Stundensatz ist zu hoch.");
const customerId = z.string("Bitte einen Kunden wählen.").min(1, "Bitte einen Kunden wählen.").max(64);

export const timeEntrySchema = z
  .object({
    customerId,
    day: dayKeySchema,
    minutes: z.number("Bitte die Dauer eingeben.").int().min(1, "Bitte die Dauer eingeben.").max(MAX_ENTRY_MINUTES, "Höchstens 24 Stunden je Eintrag."),
    activity,
    rateCents,
    billable: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    if (v.billable && v.rateCents === 0) ctx.addIssue({ code: "custom", path: ["rateCents"], message: "Bitte einen Stundensatz eingeben oder „Dem Kunden berechnen“ ausschalten." });
  });
export type TimeEntryInput = z.input<typeof timeEntrySchema>;

export const timerStartSchema = z.object({ customerId, activity, rateCents });
export type TimerStartInput = z.input<typeof timerStartSchema>;
