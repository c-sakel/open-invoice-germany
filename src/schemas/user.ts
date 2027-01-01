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

const rights = { role: roleSchema, totpRequired: z.boolean().default(false), accessUntil: accessUntilSchema };

export const inviteUserSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email("Bitte eine gültige E-Mail-Adresse eingeben.")),
  ...rights,
});
export type InviteUserInput = z.input<typeof inviteUserSchema>;

export const updateUserSchema = z.object(rights);
export type UpdateUserInput = z.input<typeof updateUserSchema>;

/** Stufe je Bereich; jeder Bereich muss genannt sein. */
export const areaRightsSchema = z.record(z.enum(AREAS), z.enum(LEVELS));

/** Rolle mit eigenen Rechten: die Auswahl gehoert nur zur Rolle "Eigene Auswahl" und darf dort nicht leer sein. */
export const memberRightsSchema = z
  .object({ ...rights, rights: areaRightsSchema.nullish() })
  .superRefine((v, ctx) => {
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
