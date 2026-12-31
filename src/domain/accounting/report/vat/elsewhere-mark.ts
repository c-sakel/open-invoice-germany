/** „Schon woanders abgegeben“ setzen und zuruecknehmen, beides im Aenderungsprotokoll (nur Art und Zeitraum). */
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { ValidationError } from "@/domain/errors";
import { TAX_REPORT_ENTITY } from "../snapshot";
import { vatElsewhereKey, type VatReturnRef } from "./elsewhere";
import { openVatReturns } from "./open-returns";

export const VAT_ELSEWHERE_MARKED = "SUBMITTED_ELSEWHERE";
export const VAT_ELSEWHERE_REVOKED = "SUBMITTED_ELSEWHERE_REVOKED";

/** Setzt oder entfernt den Vermerk; schon im gewuenschten Zustand: nichts zu tun. Setzen geht nur fuer offene Zeitraeume. */
export async function setVatElsewhere(orgId: string, ref: VatReturnRef, done: boolean, actor: string, now: Date = new Date()): Promise<void> {
  const id = { orgId, year: ref.year, key: vatElsewhereKey(ref) };
  const exists = (await dbInternal.yearEndCheck.count({ where: id })) > 0;
  if (exists === done) return;
  if (done && !(await openVatReturns(orgId, now, [ref.year])).some((r) => r.kind === ref.kind && r.period === ref.period)) {
    throw new ValidationError("Dieser Zeitraum ist nicht offen. Lade die Seite neu.");
  }
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      if (done) {
        if ((await tx.yearEndCheck.count({ where: id })) > 0) return;
        await tx.yearEndCheck.create({ data: { ...id, doneBy: actor, doneAt: now } });
      } else if ((await tx.yearEndCheck.deleteMany({ where: id })).count === 0) return;
      await appendChangeLog(tx, {
        orgId,
        entity: TAX_REPORT_ENTITY,
        entityId: `${ref.kind}:${ref.year}:${ref.period}`,
        action: done ? VAT_ELSEWHERE_MARKED : VAT_ELSEWHERE_REVOKED,
        actor,
        at: now,
        diff: { kind: ref.kind, year: ref.year, periodKey: ref.period },
      });
    }),
  );
}
