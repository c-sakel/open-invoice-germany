/** Eingaben der Benutzerverwaltung und der Einladung (eine Quelle fuer Server-Aktion, Route und Domain). */
import { z } from "zod";
import { AREAS, LEVELS } from "@/lib/auth/areas";
import { ROLES } from "@/lib/auth/roles";
import { isIsoDay } from "@/lib/iso-day";
import { newPasswordFields } from "@/schemas/auth";

const roleSchema = z.enum(ROLES, "Bitte eine Rolle wählen.");
/** Letzter Tag mit Zugang (JJJJ-MM-TT); leer = unbefristet. */
const accessUntilSchema = z
  .string()
  .trim()
  .nullish()
  .transform((v) => v || null)
  .refine((v) => v === null || isIsoDay(v), "Bitte ein gültiges Datum wählen.");

/** Jahr der Pruefung; leer bei allen anderen Rollen. */
const auditYearSchema = z.coerce.number("Bitte ein Jahr mit vier Ziffern eingeben.").int().min(2000, "Bitte ein Jahr ab 2000 eingeben.").max(2999, "Bitte ein Jahr mit vier Ziffern eingeben.");

const rights = {
  role: roleSchema,
  totpRequired: z.boolean().default(false),
  accessUntil: accessUntilSchema,
  auditFromYear: auditYearSchema.nullish().transform((v) => v ?? null),
  auditToYear: auditYearSchema.nullish().transform((v) => v ?? null),
};

/** Ein Pruefzugang endet immer und nennt seine Jahre; bei anderen Rollen gibt es keine Jahre. */
function checkAuditor(v: { role: string; accessUntil: string | null; auditFromYear: number | null; auditToYear: number | null }, ctx: z.RefinementCtx): void {
  const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
  if (v.role !== "PRUEFUNG") {
    if (v.auditFromYear !== null || v.auditToYear !== null) issue("auditFromYear", "Jahre der Prüfung gibt es nur beim Zugang für die Betriebsprüfung.");
    return;
  }
  if (v.accessUntil === null) issue("accessUntil", "Bitte angeben, bis wann der Zugang gilt.");
  if (v.auditFromYear === null || v.auditToYear === null) issue("auditFromYear", "Bitte angeben, welche Jahre geprüft werden.");
  else if (v.auditToYear < v.auditFromYear) issue("auditToYear", "Das letzte Jahr darf nicht vor dem ersten liegen.");
}

export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email("Bitte eine gültige E-Mail-Adresse eingeben."));

export const inviteUserSchema = z.object({
  email: emailSchema,
  ...rights,
}).superRefine(checkAuditor);
export type InviteUserInput = z.input<typeof inviteUserSchema>;

export const updateUserSchema = z.object(rights).superRefine(checkAuditor);
export type UpdateUserInput = z.input<typeof updateUserSchema>;

/** Stufe je Bereich; jeder Bereich muss genannt sein. */
export const areaRightsSchema = z.record(z.enum(AREAS), z.enum(LEVELS));

/** Rolle mit eigenen Rechten: die Auswahl gehoert nur zur Rolle "Eigene Auswahl" und darf dort nicht leer sein. */
export const memberRightsSchema = z
  .object({ ...rights, rights: areaRightsSchema.nullish() })
  .superRefine((v, ctx) => {
    checkAuditor(v, ctx);
    if (v.role !== "INDIVIDUELL") return;
    if (!v.rights || AREAS.every((a) => v.rights![a] === "NONE")) ctx.addIssue({ code: "custom", path: ["rights"], message: "Bitte mindestens einen Bereich freigeben." });
  });
export type UpdateMemberInput = z.input<typeof memberRightsSchema>;
export type InviteMemberInput = UpdateMemberInput & { email: string };

export const userIdSchema = z.string().trim().min(1).max(64);

export const invitationTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const acceptInvitationSchema = z
  .object({ token: invitationTokenSchema, ...newPasswordFields })
  .refine((d) => d.newPassword === d.newPasswordRepeat, { message: "Die Wiederholung stimmt nicht mit dem Passwort überein.", path: ["newPasswordRepeat"] });
