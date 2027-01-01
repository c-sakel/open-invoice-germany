/**
 * Lauf der Kontrollen: alle (oder ausgewaehlte) Kontrollen einer Firma, nur lesend. Eine Kontrolle, die scheitert, wird als
 * „nicht pruefbar“ gezeigt und haelt die uebrigen nicht auf.
 */
import { getTimeliness, type TimelinessView } from "@/domain/accounting/timeliness";
import { accountingScope } from "@/domain/dashboard/todo";
import { controlProviders } from "./external";
import { CONTROLS } from "./registry";
import type { ControlContext, ControlDef, ControlOverview, ControlProviders, ControlResult, ControlRow } from "./types";

export interface RunControlsOptions {
  now?: Date;
  /** Nur diese Kontrollen (Schluessel). */
  only?: readonly string[];
  providers?: Partial<ControlProviders>;
}

function rowOf(def: ControlDef, r: ControlResult): ControlRow {
  const { key, group, title, why, rz, href, action } = def;
  return { key, group, title, why, rz, href, action, ...r };
}

export function summarize(rows: ControlRow[], checkedAt: Date): ControlOverview {
  const n = (s: ControlRow["state"]): number => rows.filter((r) => r.state === s).length;
  return { checkedAt, rows, action: n("ACTION"), hint: n("HINT"), unknown: n("UNKNOWN") };
}

export async function runControls(orgId: string, options: RunControlsOptions = {}): Promise<ControlOverview> {
  const now = options.now ?? new Date();
  let timeliness: Promise<TimelinessView> | undefined;
  const ctx: ControlContext = {
    orgId,
    now,
    accounting: await accountingScope(orgId),
    providers: { ...controlProviders, ...options.providers },
    timeliness: () => (timeliness ??= getTimeliness(orgId, { now })),
  };
  const defs = options.only ? CONTROLS.filter((c) => options.only?.includes(c.key)) : CONTROLS;
  const results = await Promise.all(
    defs.map(async (def) => {
      try {
        return await def.run(ctx);
      } catch (e) {
        console.error("Kontrolle fehlgeschlagen", def.key, e instanceof Error ? e.message : e);
        return { state: "UNKNOWN", count: 0, text: "Diese Prüfung hat gerade nicht geklappt. Lade die Seite später noch einmal." } satisfies ControlResult;
      }
    }),
  );
  return summarize(
    defs.flatMap((def, i) => {
      const r = results[i];
      return r === null || r === undefined ? [] : [rowOf(def, r)];
    }),
    now,
  );
}
