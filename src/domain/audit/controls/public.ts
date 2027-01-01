/**
 * Stand der Kontrollen und Kontrollberichte fuer die Schnittstellen (REST, MCP). Die Kontrollen zum Zugang (Konten, Schluessel)
 * bleiben der Oberflaeche des Inhabers vorbehalten.
 */
import { listControlReports } from "./report";
import { runControls, summarize } from "./run";

export async function publicControls(orgId: string, now: Date = new Date()) {
  const all = await runControls(orgId, { now });
  const o = summarize(all.rows.filter((r) => r.group !== "ZUGANG"), all.checkedAt);
  return {
    checkedAt: o.checkedAt.toISOString(),
    action: o.action,
    hint: o.hint,
    unknown: o.unknown,
    controls: o.rows.map((r) => ({ key: r.key, group: r.group, title: r.title, state: r.state, count: r.count, text: r.text, basis: r.rz, details: (r.details ?? []).map((d) => d.text) })),
  };
}

export async function publicControlReports(orgId: string, limit: number) {
  return (await listControlReports(orgId, limit)).map((r) => ({
    id: r.id,
    kind: r.kind,
    period: r.kind === "MONTHLY" ? r.periodKey : null,
    createdAt: r.createdAt.toISOString(),
    controls: r.controls,
    action: r.actionCount,
    hint: r.hintCount,
    sha256: r.contentSha256,
    acknowledgedAt: r.acks[0]?.createdAt.toISOString() ?? null,
  }));
}
