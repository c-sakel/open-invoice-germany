/** Eingaben der Benutzerverwaltung und der Einladung (eine Quelle fuer Server-Aktion, Route und Domain). */
import { z } from "zod";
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

export const userIdSchema = z.string().trim().min(1).max(64);

export const invitationTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const acceptInvitationSchema = z
  .object({ token: invitationTokenSchema, ...newPasswordFields })
  .refine((d) => d.newPassword === d.newPasswordRepeat, { message: "Die Wiederholung stimmt nicht mit dem Passwort überein.", path: ["newPasswordRepeat"] });
