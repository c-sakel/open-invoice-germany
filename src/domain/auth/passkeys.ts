/**
 * Passkeys (WebAuthn) als zweite Anmeldeart. Ein Passkey ersetzt Passwort UND Code, weil das Gerät die Person selbst prüft
 * (Fingerabdruck, Gesicht oder PIN: `userVerification: "required"`, vom Server kontrolliert).
 *
 * - Adresse und Herkunft kommen nur aus `APP_BASE_URL`, nie aus Kopfzeilen der Anfrage.
 * - Jede Abfrage (Challenge) liegt in der Datenbank, gilt fünf Minuten und wird VOR der Prüfung verbraucht.
 * - Hinzufügen braucht Passwort und, falls aktiv, den zweiten Faktor: eine offene Sitzung allein darf keinen neuen Zugang anlegen.
 * - Mit einem Passkey lässt sich auch eine heikle Änderung bestätigen (`confirm.ts`). Abfragen dafür sind eigens gekennzeichnet:
 *   Sie gibt es ohne Passwort, also dürfen sie nie zum Hinzufügen eines Passkeys taugen.
 * - Die Kontosperre nach falschen Passwörtern gilt hier nicht: ein Passkey lässt sich nicht erraten, und so kann niemand den
 *   Inhaber durch falsche Passwörter aussperren. Sperre, Ablauf und Rolle des Kontos gelten unverändert.
 */
import { randomBytes } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { dbInternal } from "@/lib/db";
import { accessEnded } from "@/lib/auth/access-ended";
import { appBaseUrlFromEnv } from "@/lib/http/base-url";
import { rateLimit } from "@/lib/rate-limit";
import { logAccountEvent } from "@/domain/auth/attempts";
import { issuerName } from "@/domain/auth/two-factor";
import { passkeyLoginSchema, passkeyRegisterSchema } from "@/schemas/auth";

export const PASSKEY_CHALLENGE_MS = 5 * 60_000;
export const MAX_PASSKEYS = 10;
const IP_LIMIT = 20;
const IP_WINDOW_MS = 5 * 60_000;

type Ctx = { ip?: string; now?: Date };

/** Adresse für Passkeys; `null`, wenn `APP_BASE_URL` fehlt oder der Browser dort keine Passkeys erlaubt. */
export function passkeySite(): { rpID: string; origin: string } | null {
  const base = appBaseUrlFromEnv();
  if (!base || !URL.canParse(base)) return null;
  const url = new URL(base);
  const local = url.hostname === "localhost";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
  // Nackte IP-Adressen sind als Kennung nicht erlaubt.
  if (/^[\d.]+$/.test(url.hostname) || url.hostname.startsWith("[")) return null;
  return { rpID: url.hostname, origin: url.origin };
}

/** Zeigt die Anmeldeseite den Knopf? Nur wenn es überhaupt einen Passkey gibt. */
export async function passkeyLoginAvailable(): Promise<boolean> {
  return passkeySite() !== null && (await dbInternal.userPasskey.findFirst({ select: { id: true } })) !== null;
}

/** Kennzeichen in der Id der Abfrage: nur zum Bestätigen. */
const CONFIRM_PREFIX = "confirm_";
type Purpose = "sign" | "confirm";

async function storeChallenge(challenge: string, userId: string | null, now: Date, purpose: Purpose = "sign"): Promise<string> {
  await dbInternal.passkeyChallenge.deleteMany({ where: { expiresAt: { lte: now } } });
  const row = await dbInternal.passkeyChallenge.create({
    data: { ...(purpose === "confirm" ? { id: CONFIRM_PREFIX + randomBytes(18).toString("base64url") } : {}), challenge, userId, createdAt: now, expiresAt: new Date(now.getTime() + PASSKEY_CHALLENGE_MS) },
    select: { id: true },
  });
  return row.id;
}

/** Löst die Abfrage genau einmal ein; wer das Rennen verliert, bekommt `null`. */
async function takeChallenge(id: string | undefined, userId: string | null, now: Date, purpose: Purpose = "sign"): Promise<string | null> {
  if (!id || id.startsWith(CONFIRM_PREFIX) !== (purpose === "confirm")) return null;
  const row = await dbInternal.passkeyChallenge.findFirst({ where: { id, userId, expiresAt: { gt: now } }, select: { challenge: true } });
  if (!row) return null;
  return (await dbInternal.passkeyChallenge.deleteMany({ where: { id, userId } })).count === 1 ? row.challenge : null;
}

const transportsOf = (stored: string | null): string[] | undefined => (stored ? stored.split(",") : undefined);

/** Schritt 1 der Anmeldung. Nennt keine Konten und keine Passkeys (das Gerät zeigt selbst, was passt). */
export async function beginPasskeyLogin(ctx: Ctx = {}): Promise<{ options: PublicKeyCredentialRequestOptionsJSON; challengeId: string } | null> {
  const now = ctx.now ?? new Date();
  rateLimit(`passkey:${ctx.ip ?? "unknown"}`, { limit: IP_LIMIT, windowMs: IP_WINDOW_MS, now: now.getTime() });
  const site = passkeySite();
  if (!site) return null;
  const options = await generateAuthenticationOptions({ rpID: site.rpID, userVerification: "required", timeout: PASSKEY_CHALLENGE_MS });
  return { options, challengeId: await storeChallenge(options.challenge, null, now) };
}

export type PasskeyLoginResult = { status: "ok"; userId: string } | { status: "invalid" } | { status: "access_ended" };

/** Prüft die Unterschrift eines bekannten Passkeys und zählt ihn als benutzt; `null` = nicht angenommen, ohne Angabe des Grundes. */
async function verifyAssertion(response: AuthenticationResponseJSON, challenge: string, site: { rpID: string; origin: string }, ctx: Ctx, now: Date, accept: (key: { userId: string; user: { blockedAt: Date | null; accessExpiresAt: Date | null } }) => boolean) {
  const key = await dbInternal.userPasskey.findUnique({
    where: { credentialId: response.id },
    select: { id: true, userId: true, credentialId: true, publicKey: true, counter: true, transports: true, user: { select: { blockedAt: true, accessExpiresAt: true } } },
  });
  if (!key) return null;

  let counter: number;
  try {
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: site.origin,
      expectedRPID: site.rpID,
      requireUserVerification: true,
      credential: { id: key.credentialId, publicKey: new Uint8Array(Buffer.from(key.publicKey, "base64url")), counter: Number(key.counter), transports: transportsOf(key.transports) },
    });
    if (!result.verified) return null;
    counter = result.authenticationInfo.newCounter;
  } catch {
    // Falsche Unterschrift, fremde Herkunft, zurückgesetzter Zähler: für den Aufrufer immer dieselbe Antwort.
    await logAccountEvent(key.userId, "LOGIN_FAILED", ctx.ip, "Passkey abgelehnt", now);
    return null;
  }
  if (!accept(key)) return key;

  // Zähler nur vorwärts, damit zwei gleichzeitige Anmeldungen mit demselben Stand nicht beide gelten (0 = Gerät zählt nicht).
  const moved = await dbInternal.userPasskey.updateMany({
    where: { id: key.id, ...(counter > 0 ? { counter: { lt: BigInt(counter) } } : {}) },
    data: { counter: BigInt(counter), lastUsedAt: now },
  });
  return moved.count === 1 ? key : null;
}

/** Schritt 2 der Anmeldung. */
export async function finishPasskeyLogin(raw: unknown, challengeId: string | undefined, ctx: Ctx = {}): Promise<PasskeyLoginResult> {
  const now = ctx.now ?? new Date();
  rateLimit(`passkey:${ctx.ip ?? "unknown"}`, { limit: IP_LIMIT, windowMs: IP_WINDOW_MS, now: now.getTime() });
  const site = passkeySite();
  const { response } = passkeyLoginSchema.parse(raw);
  const challenge = await takeChallenge(challengeId, null, now);
  if (!site || !challenge) return { status: "invalid" };
  const key = await verifyAssertion(response as AuthenticationResponseJSON, challenge, site, ctx, now, (k) => !accessEnded(k.user, now));
  if (!key) return { status: "invalid" };
  if (accessEnded(key.user, now)) return { status: "access_ended" };
  await dbInternal.user.update({ where: { id: key.userId }, data: { lastLoginAt: now }, select: { id: true } });
  return { status: "ok", userId: key.userId };
}

/** Schritt 1 einer Bestätigung durch das angemeldete Konto; `null`, wenn es keinen Passkey hat. */
export async function beginPasskeyConfirm(userId: string, ctx: Ctx = {}): Promise<{ options: PublicKeyCredentialRequestOptionsJSON; challengeId: string } | null> {
  const now = ctx.now ?? new Date();
  const site = passkeySite();
  const keys = await dbInternal.userPasskey.findMany({ where: { userId }, select: { credentialId: true, transports: true } });
  if (!site || keys.length === 0) return null;
  const options = await generateAuthenticationOptions({
    rpID: site.rpID,
    userVerification: "required",
    timeout: PASSKEY_CHALLENGE_MS,
    allowCredentials: keys.map((k) => ({ id: k.credentialId, transports: transportsOf(k.transports) })),
  });
  return { options, challengeId: await storeChallenge(options.challenge, userId, now, "confirm") };
}

/** Schritt 2 einer Bestätigung: nur ein Passkey desselben Kontos zählt. */
export async function finishPasskeyConfirm(userId: string, raw: unknown, challengeId: string, ctx: Ctx = {}): Promise<boolean> {
  const now = ctx.now ?? new Date();
  rateLimit(`passkey:${ctx.ip ?? "unknown"}`, { limit: IP_LIMIT, windowMs: IP_WINDOW_MS, now: now.getTime() });
  const site = passkeySite();
  const { response } = passkeyLoginSchema.parse(raw);
  const challenge = await takeChallenge(challengeId, userId, now, "confirm");
  if (!site || !challenge) return false;
  const key = await verifyAssertion(response as AuthenticationResponseJSON, challenge, site, ctx, now, (k) => k.userId === userId);
  return key?.userId === userId;
}

/** Schritt 1 des Hinzufügens. Der Aufrufer hat Passwort und zweiten Faktor bereits geprüft (`confirmAccount`). */
export async function beginPasskeyRegistration(userId: string, ctx: Ctx = {}): Promise<{ options: PublicKeyCredentialCreationOptionsJSON; challengeId: string } | { error: "unavailable" | "limit" }> {
  const now = ctx.now ?? new Date();
  const site = passkeySite();
  if (!site) return { error: "unavailable" };
  const user = await dbInternal.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, passkeys: { select: { credentialId: true, transports: true } } } });
  if (user.passkeys.length >= MAX_PASSKEYS) return { error: "limit" };
  const options = await generateRegistrationOptions({
    rpName: await issuerName(),
    rpID: site.rpID,
    userID: new TextEncoder().encode(userId),
    userName: user.email,
    attestationType: "none",
    timeout: PASSKEY_CHALLENGE_MS,
    excludeCredentials: user.passkeys.map((p) => ({ id: p.credentialId, transports: transportsOf(p.transports) })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  return { options, challengeId: await storeChallenge(options.challenge, userId, now) };
}

/** Schritt 2 des Hinzufügens. */
export async function finishPasskeyRegistration(userId: string, raw: unknown, challengeId: string | undefined, device: string, ctx: Ctx = {}): Promise<boolean> {
  const now = ctx.now ?? new Date();
  const site = passkeySite();
  const { response, name } = passkeyRegisterSchema.parse(raw);
  const challenge = await takeChallenge(challengeId, userId, now);
  if (!site || !challenge) return false;
  let credential;
  try {
    const result = await verifyRegistrationResponse({
      response: response as RegistrationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: site.origin,
      expectedRPID: site.rpID,
      requireUserVerification: true,
    });
    if (!result.verified) return false;
    credential = result.registrationInfo.credential;
  } catch {
    return false;
  }
  // Eine schon bekannte Kennung darf kein zweites Mal entstehen, auch nicht an einem anderen Konto (Eindeutigkeit in der Datenbank).
  if (await dbInternal.userPasskey.findUnique({ where: { credentialId: credential.id }, select: { id: true } })) return false;
  await dbInternal.userPasskey.create({
    data: {
      userId,
      credentialId: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString("base64url"),
      counter: BigInt(credential.counter),
      transports: credential.transports?.join(",").slice(0, 100) || null,
      name: name || device,
      createdAt: now,
    },
    select: { id: true },
  });
  await logAccountEvent(userId, "PASSKEY_ADDED", ctx.ip, "Passkey hinzugefügt", now);
  return true;
}

export async function removePasskey(userId: string, passkeyId: string, ctx: Ctx = {}): Promise<boolean> {
  const removed = await dbInternal.userPasskey.deleteMany({ where: { id: passkeyId, userId } });
  if (removed.count !== 1) return false;
  await logAccountEvent(userId, "PASSKEY_REMOVED", ctx.ip, "Passkey entfernt", ctx.now ?? new Date());
  return true;
}

export interface PasskeyListItem {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export async function listPasskeys(userId: string): Promise<PasskeyListItem[]> {
  const rows = await dbInternal.userPasskey.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, createdAt: true, lastUsedAt: true } });
  return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.createdAt.toISOString(), lastUsedAt: r.lastUsedAt?.toISOString() ?? null }));
}
