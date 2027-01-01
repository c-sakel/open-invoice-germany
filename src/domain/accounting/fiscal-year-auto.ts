/**
 * Das neue Geschaeftsjahr entsteht von selbst, mit den Einstellungen des letzten Jahres (Versteuerung, eigener
 * Voranmeldungszeitraum und Dauerfristverlaengerung; die festgesetzte Sondervorauszahlung gilt nur fuer ihr Jahr und wird nicht
 * uebernommen). Angelegt wird bis zum laufenden Berliner Jahr, im Dezember schon das naechste: so bleibt Zeit, die Versteuerung zu
 * aendern, bevor im neuen Jahr etwas gebucht ist. Jede Anlage steht im ChangeLog und als Benachrichtigung.
 *
 * Aufrufer: Buchungslauf, Bestandsaufbau und die Buchbarkeitspruefung (`journal/bookable.ts`), also jede Buchung, die das Jahr
 * braucht. Jahre, die weiter in der Zukunft liegen, entstehen nie von selbst.
 */
import type { Prisma } from "@/generated/prisma/client";
import { lockOrganization } from "@/lib/db-lock";
import { berlinParts } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";

type Tx = Prisma.TransactionClient;

export const FISCAL_YEAR_ENTITY = "FISCAL_YEAR";
export const AUTO_YEAR_ACTOR = "system";

/** Letztes Jahr, das von selbst entsteht: das laufende, im Dezember das naechste. */
export function autoYearLimit(now: Date): number {
  const { year, month } = berlinParts(now);
  return month === 12 ? year + 1 : year;
}

/** Legt alle fehlenden Jahre nach dem letzten bis `upTo` an, alles wie im letzten Jahr. Liefert die neuen Jahre. */
export async function createYearsLikeLastWithinTx(tx: Tx, orgId: string, upTo: number, actor: string, now: Date): Promise<number[]> {
  await lockOrganization(tx, orgId);
  const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { setupCompletedAt: true } });
  if (!settings?.setupCompletedAt) return [];
  const last = await tx.fiscalYear.findFirst({ where: { orgId }, orderBy: { year: "desc" }, select: { year: true, taxation: true, vatPeriod: true, permanentExtension: true } });
  if (!last) return [];
  const created: number[] = [];
  for (let year = last.year + 1; year <= upTo; year += 1) {
    const row = await tx.fiscalYear.create({
      data: { orgId, year, taxation: last.taxation, completeness: "COMPLETE", vatPeriod: last.vatPeriod, permanentExtension: last.permanentExtension },
      select: { id: true },
    });
    await appendChangeLog(tx, {
      orgId, entity: FISCAL_YEAR_ENTITY, entityId: row.id, action: "CREATE", actor, at: now,
      diff: { year, taxation: last.taxation, completeness: "COMPLETE", vatPeriod: last.vatPeriod, permanentExtension: last.permanentExtension, copiedFrom: last.year },
    });
    created.push(year);
  }
  return created;
}

async function notifyWithinTx(tx: Tx, orgId: string, year: number, now: Date): Promise<void> {
  const dedupeKey = `FISCAL_YEAR_CREATED:${year}`;
  if (await tx.notification.findUnique({ where: { orgId_dedupeKey: { orgId, dedupeKey } }, select: { id: true } })) return;
  const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year } }, select: { taxation: true } });
  const ist = fy?.taxation === "IST";
  await tx.notification.create({
    data: {
      orgId,
      type: "FISCAL_YEAR_MISSING",
      title: `Geschäftsjahr ${year} ist angelegt`,
      body: `Alles wie ${year - 1}: ${ist ? "Ist-Versteuerung" : "Soll-Versteuerung"}. ${ist ? "Die Ist-Versteuerung ist in der Regel nur bis 800.000 Euro Umsatz im Vorjahr erlaubt. " : ""}Passt das nicht mehr, ändere es, bevor du für ${year} etwas buchst.`,
      link: "/einstellungen/buchhaltung",
      createdAt: now,
      dedupeKey,
    },
    select: { id: true },
  });
}

/** Fehlende Jahre bis heute (im Dezember bis zum naechsten) von selbst anlegen. Ohne Bedarf nur eine Abfrage. */
export async function ensureFiscalYearsWithinTx(tx: Tx, orgId: string, now: Date): Promise<number[]> {
  const limit = autoYearLimit(now);
  const last = await tx.fiscalYear.findFirst({ where: { orgId }, orderBy: { year: "desc" }, select: { year: true } });
  if (!last || last.year >= limit) return [];
  const created = await createYearsLikeLastWithinTx(tx, orgId, limit, AUTO_YEAR_ACTOR, now);
  for (const year of created) await notifyWithinTx(tx, orgId, year, now);
  return created;
}
