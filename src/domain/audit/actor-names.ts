/** Wer etwas getan hat, zum Anzeigen: Konto-Id -> E-Mail-Adresse, Hintergrundlauf -> "Programm". */
import { dbInternal } from "@/lib/db";

const FIXED: Readonly<Record<string, string>> = { scheduler: "Programm", system: "Programm", api: "Schnittstelle", mcp: "KI-Assistent", user: "Benutzer" };

export async function actorNames(actors: readonly string[]): Promise<(actor: string) => string> {
  const ids = [...new Set(actors)].filter((a) => !(a in FIXED));
  const users = ids.length === 0 ? [] : await dbInternal.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } });
  const byId = new Map(users.map((u) => [u.id, u.email]));
  // Ein entferntes Konto bleibt an seiner Kennung erkennbar.
  return (actor) => FIXED[actor] ?? byId.get(actor) ?? `entferntes Konto (${actor.slice(0, 12)})`;
}
