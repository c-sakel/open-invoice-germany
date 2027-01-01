/** Projekte: Eingaben. Ein Projekt ist ein Auftrag mit Anfang und Ende; es steht auf keinem Beleg und ändert keinen Betrag. */
import { z } from "zod";
import { dayKeySchema } from "./travel";

export const PROJECT_STATUSES = ["ACTIVE", "PAUSED", "DONE"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export const PROJECT_COLORS = ["blue", "teal", "green", "orange", "red", "violet", "gray"] as const;
export type ProjectColor = (typeof PROJECT_COLORS)[number];

export const PROJECT_NAME_MAX = 120;
export const PROJECT_NUMBER_MAX = 30;
export const PROJECT_NOTE_MAX = 4000;
export const MAX_RATE_CENTS = 100_000_00;

/** Optionale Felder: null oder weggelassen = leer; im Teil-Update leert null das Feld (`parsePatch`). */
export const projectInputSchema = z
  .object({
    name: z.string("Bitte einen Namen eingeben.").trim().min(1, "Bitte einen Namen eingeben.").max(PROJECT_NAME_MAX, `Name: höchstens ${PROJECT_NAME_MAX} Zeichen.`),
    number: z.string().trim().min(1).max(PROJECT_NUMBER_MAX, `Nummer: höchstens ${PROJECT_NUMBER_MAX} Zeichen.`).optional().describe("Nummer oder Kürzel, je Firma nur einmal"),
    customerId: z.string().min(1).max(64).optional(),
    color: z.enum(PROJECT_COLORS).default("blue"),
    status: z.enum(PROJECT_STATUSES).default("ACTIVE").describe("ACTIVE = aktiv, PAUSED = pausiert, DONE = abgeschlossen"),
    startOn: dayKeySchema.optional(),
    endOn: dayKeySchema.optional(),
    budgetMinutes: z.number("Budget in Stunden: ungültig.").int().min(1, "Budget in Stunden: bitte mehr als 0 eingeben.").max(60 * 100_000, "Budget in Stunden: zu hoch.").optional(),
    budgetCents: z.number("Budget in Euro: ungültig.").int().min(1, "Budget in Euro: bitte mehr als 0 eingeben.").max(2_000_000_000, "Budget in Euro: zu hoch.").optional().describe("netto"),
    rateCents: z.number("Stundensatz: ungültig.").int().min(0).max(MAX_RATE_CENTS, "Der Stundensatz ist zu hoch.").optional().describe("Stundensatz netto; leer = zuletzt beim Kunden benutzter Satz, 0 = Stunden werden nicht berechnet"),
    note: z.string().trim().max(PROJECT_NOTE_MAX, `Notiz: höchstens ${PROJECT_NOTE_MAX} Zeichen.`).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.startOn !== undefined && v.endOn !== undefined && v.endOn < v.startOn) ctx.addIssue({ code: "custom", path: ["endOn"], message: "Das Ende liegt vor dem Anfang." });
  });

/** Eingabe der Oberfläche: vollständig beim Anlegen, beim Ändern nur die geänderten Felder. */
export type ProjectFormInput = { [K in keyof z.input<typeof projectInputSchema>]?: z.input<typeof projectInputSchema>[K] | null };

/** Filterwert der Listen für Belege ohne Projekt. */
export const WITHOUT_PROJECT = "none";
export const projectFilterSchema = z.string().min(1).max(64).describe(`Id des Projekts; "${WITHOUT_PROJECT}" = ohne Projekt`);
/** Bedingung für Rechnung, Dokument, Beleg, Fahrt, Aufgabe und Zeit. */
export const projectWhere = (v: string): { projectId: string | null } => ({ projectId: v === WITHOUT_PROJECT ? null : v });

/** Id eines Projekts; `null` nimmt die Zuordnung weg. */
export const projectIdSchema = z.string("Projekt: ungültig.").min(1, "Projekt: ungültig.").max(64, "Projekt: ungültig.").nullable();

export const projectListFilterSchema = z.object({
  q: z.string().trim().max(200).optional().describe("Suche in Name, Nummer, Kunde und Notiz"),
  status: z.enum([...PROJECT_STATUSES, "ALL"]).default("ALL"),
  customerId: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
