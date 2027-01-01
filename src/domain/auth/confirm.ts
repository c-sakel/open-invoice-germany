/**
 * Noch einmal ausweisen, bevor weitreichende Rechte entstehen: weiterer Inhaber, API-Schlüssel mit `admin`, KI-Assistent mit
 * „Unwiderrufliches“. Eine offene Sitzung allein (unbeaufsichtigter Rechner) genügt dafür nicht. Alltägliches fragt nie danach.
 *
 * Passwort und Code laufen über `confirmAccount`, also mit derselben Kontosperre und IP-Bremse wie die Anmeldung. Ein Passkey
 * ersetzt beides, wie bei der Anmeldung. Ohne Nachweis zählt der Aufruf nicht als Fehlversuch: So erfährt die Oberfläche, dass sie
 * fragen muss (`useConfirmed`).
 */
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { RateLimitError } from "@/lib/rate-limit";
import { confirmAccountSchema, passkeyLoginSchema } from "@/schemas/auth";
import { ConfirmationError } from "./confirm-error";
import { finishPasskeyConfirm, passkeySite } from "./passkeys";
import { confirmAccount } from "./two-factor";

const proofSchema = z.union([z.strictObject({ passkey: passkeyLoginSchema.extend({ challengeId: z.string().min(1).max(64) }) }), z.strictObject(confirmAccountSchema.shape)]);

/** Wirft `ConfirmationError`, solange der Nachweis fehlt oder nicht stimmt. `proof` kommt ungeprüft vom Browser. */
export async function requireConfirmation(userId: string, proof: unknown, ctx: { ip?: string; now?: Date } = {}): Promise<void> {
  const user = await dbInternal.user.findUnique({ where: { id: userId }, select: { totpEnabledAt: true, _count: { select: { passkeys: true } } } });
  const means = { code: user?.totpEnabledAt != null, passkey: passkeySite() !== null && (user?._count.passkeys ?? 0) > 0 };
  if (proof === undefined || proof === null) throw new ConfirmationError("Bitte bestätige das mit deinem Passwort.", means);
  const parsed = proofSchema.safeParse(proof);
  if (!parsed.success) throw new ConfirmationError("Bitte gib dein Passwort ein.", means);
  try {
    if ("passkey" in parsed.data) {
      const { challengeId, response } = parsed.data.passkey;
      if (await finishPasskeyConfirm(userId, { response }, challengeId, ctx)) return;
      throw new ConfirmationError("Der Passkey wurde nicht angenommen. Versuch es noch einmal oder nimm dein Passwort.", means);
    }
    const result = await confirmAccount(userId, parsed.data, ctx);
    if (result.status === "ok") return;
    if (result.status === "locked") {
      const minutes = Math.max(1, Math.ceil(result.retryAfterMs / 60_000));
      throw new ConfirmationError(`Zu viele falsche Versuche. Bitte in etwa ${minutes === 1 ? "einer Minute" : `${minutes} Minuten`} noch einmal versuchen.`, means, result.retryAfterMs);
    }
    throw new ConfirmationError(means.code ? "Passwort oder Code ist falsch. Jeder Code gilt nur einmal, warte im Zweifel auf den nächsten." : "Das Passwort ist falsch.", means);
  } catch (e) {
    if (e instanceof RateLimitError) throw new ConfirmationError("Zu viele Versuche. Bitte später noch einmal versuchen.", means, e.retryAfterMs);
    throw e;
  }
}
