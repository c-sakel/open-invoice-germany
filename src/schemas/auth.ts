/**
 * Zod-Schemas fuer die Anmeldung (Phase 14a, Task 8, R12) — eine Quelle fuer Route
 * (`src/app/api/auth/login/route.ts`) UND Domaene (`src/domain/auth/login.ts`), damit
 * beide dieselbe Fehlermeldung bei fehlender/leerer Eingabe liefern.
 */
import { z } from "zod";

export const loginSchema = z.object({
  email: z.email(),
  password: z.string().min(1),
});
export type LoginInput = z.infer<typeof loginSchema>;

/**
 * Passwort aendern (Phase 14a, Task 9, R12) — eine Quelle fuer Route
 * (`src/app/api/auth/password/route.ts`) UND Domaene (`src/domain/auth/login.ts#changePassword`).
 * `currentPassword` ist Pflicht (kein Passwortwechsel ohne Kenntnis des alten Passworts),
 * `newPassword` mind. 10 Zeichen, `newPasswordRepeat` muss uebereinstimmen.
 */
/** Felder fuer ein neues Passwort (Passwortwechsel und Passwort-Reset, Phase 17d). */
export const newPasswordFields = {
  newPassword: z.string().min(10),
  newPasswordRepeat: z.string().min(1),
};
const PASSWORD_REPEAT_MESSAGE = "Die Wiederholung stimmt nicht mit dem neuen Passwort überein.";

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1),
    ...newPasswordFields,
  })
  .refine((data) => data.newPassword === data.newPasswordRepeat, {
    message: PASSWORD_REPEAT_MESSAGE,
    path: ["newPasswordRepeat"],
  });
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

/** Zweiter Faktor bei der Anmeldung: TOTP (6 Ziffern) oder Wiederherstellungscode (Phase 17d). */
export const secondFactorSchema = z.object({ code: z.string().trim().min(6).max(32) });
export type SecondFactorInput = z.infer<typeof secondFactorSchema>;

/** 2FA aktivieren: aktuelles Passwort (Re-Auth) UND Bestaetigungscode aus der Authenticator-App. */
export const totpEnableSchema = z.object({ password: z.string().min(1), code: z.string().trim().regex(/^\d{6}$/) });
export type TotpEnableInput = z.infer<typeof totpEnableSchema>;

/** 2FA abschalten und Wiederherstellungscodes erneuern: Passwort UND zweiter Faktor. */
export const totpConfirmSchema = z.object({ password: z.string().min(1), code: z.string().trim().min(6).max(32) });
export type TotpConfirmInput = z.infer<typeof totpConfirmSchema>;

/** Passwort-Reset anfordern (Phase 17d). */
export const passwordResetRequestSchema = z.object({ email: z.email().max(254) });
export type PasswordResetRequestInput = z.infer<typeof passwordResetRequestSchema>;

/** Passwort-Reset einloesen: Token (32 Byte base64url), neues Passwort, bei aktiver 2FA ein Code. */
export const passwordResetConfirmSchema = z
  .object({
    token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    ...newPasswordFields,
    code: z.string().trim().min(6).max(32).optional(),
  })
  .refine((data) => data.newPassword === data.newPasswordRepeat, {
    message: PASSWORD_REPEAT_MESSAGE,
    path: ["newPasswordRepeat"],
  });
export type PasswordResetConfirmInput = z.infer<typeof passwordResetConfirmSchema>;

/** Heikle Änderung am eigenen Konto: Passwort, bei aktiver Zwei-Faktor-Anmeldung zusätzlich ein Code. */
export const confirmAccountSchema = z.object({ password: z.string().min(1).max(1024), code: z.string().trim().max(32).optional() });

const b64url = (max: number) => z.string().regex(/^[A-Za-z0-9_-]+$/).max(max);
const credentialBase = { id: b64url(1400), rawId: b64url(1400), type: z.literal("public-key"), clientExtensionResults: z.record(z.string(), z.unknown()).default({}), authenticatorAttachment: z.string().max(40).nullish().transform((v) => v ?? undefined) };

/** Antwort des Browsers beim Anmelden mit einem Passkey (die Prüfung macht die WebAuthn-Bibliothek). */
export const passkeyLoginSchema = z.object({
  response: z.object({
    ...credentialBase,
    response: z.object({ clientDataJSON: b64url(8000), authenticatorData: b64url(8000), signature: b64url(8000), userHandle: b64url(200).nullish().transform((v) => v ?? undefined) }),
  }),
});

/** Antwort des Browsers beim Hinzufügen eines Passkeys. */
export const passkeyRegisterSchema = z.object({
  name: z.string().trim().max(60).optional(),
  response: z.object({
    ...credentialBase,
    response: z.object({ clientDataJSON: b64url(8000), attestationObject: b64url(60000), transports: z.array(z.string().regex(/^[a-z-]{1,20}$/)).max(8).optional() }),
  }),
});

const rowId = z.string().min(1).max(40);
/** Ein Gerät abmelden oder alle anderen. */
export const endSessionsSchema = z.union([z.object({ id: rowId }).strict(), z.object({ others: z.literal(true) }).strict()]);
export const removePasskeySchema = z.object({ id: rowId });
