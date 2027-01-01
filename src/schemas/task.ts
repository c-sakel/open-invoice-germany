import { z } from "zod";
import { dayKeySchema } from "./travel";

export const TASK_REPEATS = ["MONTHLY", "QUARTERLY", "YEARLY"] as const;
export type TaskRepeat = (typeof TASK_REPEATS)[number];

/** Woran eine Aufgabe haengen kann (hoechstens eines). QUOTE = Angebot, Auftragsbestaetigung oder Proforma, RECEIPT = Eingangsbeleg. */
export const TASK_LINK_TYPES = ["CUSTOMER", "INVOICE", "QUOTE", "RECEIPT"] as const;
export type TaskLinkType = (typeof TASK_LINK_TYPES)[number];

/** Optionale Felder: null oder weggelassen = leer; im Teil-Update leert null das Feld (`parsePatch`). */
export const taskInputSchema = z
  .object({
    title: z.string("Bitte eingeben, was zu tun ist.").trim().min(1, "Bitte eingeben, was zu tun ist.").max(200, "Aufgabe: höchstens 200 Zeichen"),
    note: z.string().trim().max(2000, "Notiz: höchstens 2000 Zeichen").optional(),
    dueOn: dayKeySchema.optional(),
    repeat: z.enum(TASK_REPEATS).optional(),
    linkType: z.enum(TASK_LINK_TYPES).optional(),
    linkId: z.string().min(1).max(64).optional(),
    projectId: z.string().min(1).max(64).optional().describe("Projekt; geht zusätzlich zu einer Verknüpfung"),
  })
  .superRefine((v, ctx) => {
    if (v.repeat !== undefined && v.dueOn === undefined) ctx.addIssue({ code: "custom", path: ["dueOn"], message: "Für eine Wiederholung braucht die Aufgabe ein Datum." });
    if ((v.linkType === undefined) !== (v.linkId === undefined)) ctx.addIssue({ code: "custom", path: ["linkId"], message: "linkType und linkId gehören zusammen." });
  });

/** Eingabe der Oberflaeche: vollstaendig beim Anlegen, beim Aendern nur die geaenderten Felder. */
export interface TaskFormInput {
  title?: string;
  note?: string | null;
  dueOn?: string | null;
  repeat?: TaskRepeat | null;
  linkType?: TaskLinkType;
  linkId?: string;
  projectId?: string | null;
}

export const taskListFilterSchema = z.object({
  status: z.enum(["open", "done", "all"]).default("open"),
  linkType: z.enum(TASK_LINK_TYPES).optional(),
  linkId: z.string().min(1).max(64).optional(),
  projectId: z.string().min(1).max(64).optional(),
  /** Nur Aufgaben, die bis zu diesem Tag faellig sind. */
  dueTo: dayKeySchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
