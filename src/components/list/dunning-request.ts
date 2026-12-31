import { shouldForceDunningRetry } from "@/lib/dunning-force";

/** Mahnung anlegen (POST `route`); vor der Frist (409) mit Rueckfrage. */
export async function requestDunning(route: string, force = false): Promise<{ ok: true; dunningId: string } | { ok: false; error: string }> {
  const res = await fetch(route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ force }),
  });
  if (res.ok) return { ok: true, dunningId: ((await res.json()) as { dunningId: string }).dunningId };
  const j = (await res.json().catch(() => ({}))) as { error?: string };
  const confirmed = !force && res.status === 409 ? confirm(`${j.error ?? "Noch nicht fällig."}\n\nTrotzdem jetzt erstellen?`) : false;
  if (shouldForceDunningRetry({ status: res.status, alreadyForced: force, confirmed })) return requestDunning(route, true);
  return { ok: false, error: j.error ?? "Mahnung konnte nicht erstellt werden." };
}
