import { ZodError } from "zod";
import { ConfirmationError, type ConfirmMeans } from "@/domain/auth/confirm-error";
import { InvalidOperationError, NotFoundError, ValidationError } from "@/domain/errors";
import { deniedText } from "@/lib/auth/messages";
import { firstError } from "@/lib/forms/issue-text";
import { describeError } from "@/lib/safe-error";

/**
 * Letzter Zweig im `catch` einer Server-Aktion: Eingabefehler und gemeinsame Domainfehler nennen den
 * Grund, alles Unerwartete steht nur im Log und liefert `fallback`.
 */
export function actionError(e: unknown, what: string, fallback: string): { ok: false; error: string; confirm?: ConfirmMeans } {
  if (e instanceof ConfirmationError) return { ok: false, error: e.message, confirm: e.means };
  if (e instanceof ZodError) return { ok: false, error: firstError(e.issues) };
  if (e instanceof ValidationError || e instanceof InvalidOperationError || e instanceof NotFoundError) return { ok: false, error: e.message };
  const denied = deniedText(e);
  if (denied) return { ok: false, error: denied };
  console.error(`${what}:`, describeError(e));
  return { ok: false, error: fallback };
}
