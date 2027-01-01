/**
 * Abfrage der Postleitzahl vor dem Kundenportal (je Firma einschaltbar). Die Einstellung wird bei jedem Aufruf
 * gelesen und gilt damit sofort fuer alle Links. Bremse gegen Durchprobieren: der Zaehler steht am Link in der
 * Datenbank und wird VOR dem Vergleich erhoeht; nur die richtige Postleitzahl setzt ihn zurueck. Nach der
 * richtigen Eingabe merkt sich der Browser das mit einem Cookie, das an Link und Postleitzahl haengt.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { hmacWithDerivedKey, PORTAL_POSTAL_PURPOSE } from "@/lib/crypto/secrets";
import type { ResolvedPortalLink } from "@/domain/portal/link";

const MINUTE_MS = 60_000;
const UNLOCK_MS = 30 * 86_400_000;
/** Ab so vielen falschen Eingaben hilft nur ein neuer Link. */
export const POSTAL_MAX_FAILS = 20;

/** ASK = nachfragen, LOCKED = Pause, BLOCKED = dauerhaft gesperrt, NO_CODE = beim Kunden fehlt die Postleitzahl. */
export type PostalGate = { open: true } | { open: false; reason: "ASK" | "WRONG" | "BLOCKED" | "NO_CODE" } | { open: false; reason: "LOCKED"; until: Date };

/** „D-21335“, „21 335“ und „21335“ sind dieselbe Postleitzahl. */
export function normalizePostalCode(raw: string): string {
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return s.replace(/^(?:DE|D)(?=\d{5}$)/, "");
}

/** Pause nach der n-ten falschen Eingabe: nach 5 eine Viertelstunde, nach 10 eine Stunde, nach 15 ein Tag. */
function pauseMs(fails: number): number {
  if (fails % 5 !== 0) return 0;
  return fails >= 15 ? 24 * 60 * MINUTE_MS : fails >= 10 ? 60 * MINUTE_MS : 15 * MINUTE_MS;
}

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest();
const same = (a: string, b: string) => timingSafeEqual(sha(a), sha(b));

export function postalCookieName(link: Pick<ResolvedPortalLink, "linkId">): string {
  return `oig_portal_${sha(link.linkId).toString("hex").slice(0, 16)}`;
}

function signature(linkId: string, code: string, expires: number): string {
  return hmacWithDerivedKey(`${linkId}|${code}|${expires}`, PORTAL_POSTAL_PURPOSE);
}

async function state(link: ResolvedPortalLink) {
  const row = await dbInternal.customerPortalLink.findFirst({
    where: { id: link.linkId, orgId: link.orgId },
    select: { postalFails: true, postalLockedUntil: true, customer: { select: { postalCode: true } } },
  });
  return { fails: row?.postalFails ?? POSTAL_MAX_FAILS, lockedUntil: row?.postalLockedUntil ?? null, code: normalizePostalCode(row?.customer.postalCode ?? "") };
}

function blocked(s: Awaited<ReturnType<typeof state>>, now: Date): PostalGate | null {
  if (s.code === "") return { open: false, reason: "NO_CODE" };
  if (s.fails >= POSTAL_MAX_FAILS) return { open: false, reason: "BLOCKED" };
  if (s.lockedUntil && s.lockedUntil.getTime() > now.getTime()) return { open: false, reason: "LOCKED", until: s.lockedUntil };
  return null;
}

/** Darf dieser Browser das Portal sehen? Wer schon freigeschaltet ist, bleibt es auch waehrend einer Pause. */
export async function portalGate(link: ResolvedPortalLink, cookie: string | undefined, now: Date = new Date()): Promise<PostalGate> {
  if (!link.requirePostalCode) return { open: true };
  const s = await state(link);
  const [expires, sig] = (cookie ?? "").split(".");
  if (s.code !== "" && expires && sig && /^\d{1,15}$/.test(expires) && Number(expires) > now.getTime() && same(sig, signature(link.linkId, s.code, Number(expires)))) return { open: true };
  return blocked(s, now) ?? { open: false, reason: "ASK" };
}

/** Prueft eine eingegebene Postleitzahl. Bei Erfolg kommt der Cookie-Wert zurueck. */
export async function enterPostalCode(link: ResolvedPortalLink, raw: string, now: Date = new Date()): Promise<{ gate: PostalGate; cookie?: { value: string; maxAge: number } }> {
  if (!link.requirePostalCode) return { gate: { open: true } };
  const entered = normalizePostalCode(raw.slice(0, 40));
  for (let attempt = 0; attempt < 3; attempt++) {
    const s = await state(link);
    const stop = blocked(s, now);
    if (stop) return { gate: stop };
    // Ein leeres Feld ist kein Versuch.
    if (entered === "") return { gate: { open: false, reason: "WRONG" } };
    const fails = s.fails + 1;
    const pause = pauseMs(fails);
    // Nur wer den gelesenen Stand weiterzaehlt, darf vergleichen: gleichzeitige Anfragen umgehen die Bremse nicht.
    const counted = await dbInternal.customerPortalLink.updateMany({
      where: { id: link.linkId, orgId: link.orgId, postalFails: s.fails },
      data: { postalFails: fails, postalLockedUntil: pause > 0 ? new Date(now.getTime() + pause) : null },
    });
    if (counted.count === 0) continue;
    if (!same(entered, s.code)) {
      if (fails >= POSTAL_MAX_FAILS) return { gate: { open: false, reason: "BLOCKED" } };
      return { gate: pause > 0 ? { open: false, reason: "LOCKED", until: new Date(now.getTime() + pause) } : { open: false, reason: "WRONG" } };
    }
    await dbInternal.customerPortalLink.updateMany({ where: { id: link.linkId, orgId: link.orgId }, data: { postalFails: 0, postalLockedUntil: null } });
    const expires = now.getTime() + UNLOCK_MS;
    return { gate: { open: true }, cookie: { value: `${expires}.${signature(link.linkId, s.code, expires)}`, maxAge: UNLOCK_MS / 1000 } };
  }
  return { gate: { open: false, reason: "LOCKED", until: new Date(now.getTime() + MINUTE_MS) } };
}

/** Zustand der Bremse fuer die Kundenseite: ISO-Zeitpunkt der Pause, "BLOCKED" oder null. */
export function postalLockState(link: { postalFails: number; postalLockedUntil: Date | null }, now: Date = new Date()): string | null {
  if (link.postalFails >= POSTAL_MAX_FAILS) return "BLOCKED";
  return link.postalLockedUntil && link.postalLockedUntil.getTime() > now.getTime() ? link.postalLockedUntil.toISOString() : null;
}
