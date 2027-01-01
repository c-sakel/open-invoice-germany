import type { PostalGate } from "@/domain/portal/postal";
import { docStrings, type DocLanguage } from "@/lib/i18n/doc";

/** Text fuer den Kunden, warum das Portal (noch) zu ist. */
export function postalMessage(gate: Extract<PostalGate, { open: false }>, company: string, lang: DocLanguage, now: Date = new Date()): string {
  const t = docStrings(lang).publicPortal.postal;
  if (gate.reason === "LOCKED") return t.locked(Math.max(1, Math.ceil((gate.until.getTime() - now.getTime()) / 60_000)));
  if (gate.reason === "BLOCKED") return t.blocked(company);
  if (gate.reason === "NO_CODE") return t.noCode(company);
  return t.wrong;
}
