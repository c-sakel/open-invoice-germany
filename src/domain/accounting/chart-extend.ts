/**
 * „Kontenplan ergänzen“: legt die seit der Einrichtung neu hinzugekommenen Zeilen des Kontenrahmens (Anlagen, AfA,
 * Wertabgaben) und deren Kategorien an. Nur Fehlendes wird angelegt, vorhandene Konten und Kategorien werden nie
 * verändert; eine Kategorie wird nur an ein Konto gleicher Art gebunden (sonst bleibt sie ohne Konto, der Assistent fragt).
 * Voraussetzung: Buchhaltung eingerichtet. Ein zweiter Aufruf legt nichts mehr an. Das ChangeLog hält nur Läufe fest,
 * die etwas angelegt haben.
 */
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { AccountingError } from "./errors";
import { seedAccountsAndCategories, type SeedResult } from "./seed";
import { ACCOUNTING_SETTINGS_ENTITY } from "./setup";
import { ACCOUNTING_CHARTS } from "@/schemas/accounting";

export interface ExtendChartOptions {
  /** Idempotenz-Id des Aufrufers (8 bis 100 Zeichen); die Ergänzung ist ohnehin wiederholbar. */
  idempotencyKey: string;
  now?: Date;
}

export async function extendChart(orgId: string, actor: string, options: ExtendChartOptions): Promise<SeedResult> {
  const who = typeof actor === "string" ? actor.trim() : "";
  if (who.length === 0 || who.length > 200) throw new AccountingError("VALIDATION");
  if (typeof options.idempotencyKey !== "string" || !/^[A-Za-z0-9_.:-]{8,100}$/.test(options.idempotencyKey)) throw new AccountingError("VALIDATION");
  const now = options.now ?? new Date();
  if (Number.isNaN(now.getTime())) throw new AccountingError("VALIDATION");
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { id: true, chart: true, setupCompletedAt: true } });
      const chart = ACCOUNTING_CHARTS.find((c) => c === settings?.chart);
      if (!settings || settings.setupCompletedAt === null || chart === undefined) throw new AccountingError("NOT_SET_UP");
      const result = await seedAccountsAndCategories(tx, orgId, chart, []);
      if (result.accountsCreated > 0 || result.categoriesCreated > 0) {
        await appendChangeLog(tx, {
          orgId,
          entity: ACCOUNTING_SETTINGS_ENTITY,
          entityId: settings.id,
          action: "CHART_EXTEND",
          actor: who,
          at: now,
          diff: { accountsCreated: result.accountsCreated, categoriesCreated: result.categoriesCreated },
        });
      }
      return result;
    }),
  );
}
