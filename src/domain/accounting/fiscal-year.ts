/**
 * Geschaeftsjahre: naechstes Jahr anlegen (Vorbelegung aus dem Vorjahr, Versteuerung als Pflichtwahl), Versteuerung
 * aendern (nur ohne Buchung im Jahr), Vollstaendigkeit bestaetigen (E6) und die Pflicht-Benachrichtigung ab 01.12.
 */
import { ZodError } from "zod";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinParts } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { createNotification } from "@/domain/notifications/create";
import { fiscalYearCompleteSchema, fiscalYearCreateSchema, ACCOUNTING_TAXATIONS, type AccountingTaxation, type FiscalCompleteness } from "@/schemas/accounting";
import { AccountingError } from "./errors";

export const FISCAL_YEAR_ENTITY = "FISCAL_YEAR";

export interface FiscalYearView {
  year: number;
  taxation: AccountingTaxation;
  completeness: FiscalCompleteness;
}

export interface FiscalYearSuggestion {
  /** Naechstes anzulegendes Jahr; null, solange die Buchhaltung nicht eingerichtet ist. */
  year: number | null;
  /** Vorbelegung aus dem Vorjahr; der Bediener muss sie ausdruecklich waehlen (Pflichtwahl). */
  taxation: AccountingTaxation | null;
}

interface Options {
  now?: Date;
}

function cleanActor(actor: string): string {
  const a = actor.trim();
  if (a.length === 0 || a.length > 200) throw new AccountingError("VALIDATION");
  return a;
}

function narrow(row: { year: number; taxation: string; completeness: string }): FiscalYearView {
  return {
    year: row.year,
    taxation: row.taxation === "IST" ? "IST" : "SOLL",
    completeness: row.completeness === "PARTIAL" ? "PARTIAL" : "COMPLETE",
  };
}

export async function listFiscalYears(orgId: string): Promise<FiscalYearView[]> {
  const rows = await dbInternal.fiscalYear.findMany({ where: { orgId }, select: { year: true, taxation: true, completeness: true }, orderBy: { year: "asc" } });
  return rows.map(narrow);
}

export async function suggestNextFiscalYear(orgId: string): Promise<FiscalYearSuggestion> {
  const last = await dbInternal.fiscalYear.findFirst({ where: { orgId }, orderBy: { year: "desc" }, select: { year: true, taxation: true } });
  if (!last) return { year: null, taxation: null };
  return { year: last.year + 1, taxation: narrow({ ...last, completeness: "COMPLETE" }).taxation };
}

/** Legt das Jahr nach dem letzten Geschaeftsjahr an. Versteuerung ist Pflichtangabe (kein stiller Vorgabewert). */
export async function createFiscalYear(orgId: string, rawInput: unknown, actor: string, options: Options = {}): Promise<FiscalYearView> {
  let input;
  try {
    input = fiscalYearCreateSchema.parse(rawInput);
  } catch (e) {
    if (e instanceof ZodError) throw new AccountingError("VALIDATION");
    throw e;
  }
  const who = cleanActor(actor);
  const now = options.now ?? new Date();
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { setupCompletedAt: true } });
      if (!settings?.setupCompletedAt) throw new AccountingError("NOT_SET_UP");
      const last = await tx.fiscalYear.findFirst({ where: { orgId }, orderBy: { year: "desc" }, select: { year: true } });
      if (!last || input.year !== last.year + 1) throw new AccountingError("VALIDATION");
      const created = await tx.fiscalYear.create({
        data: { orgId, year: input.year, taxation: input.taxation, completeness: input.completeness },
        select: { id: true, year: true, taxation: true, completeness: true },
      });
      await appendChangeLog(tx, {
        orgId,
        entity: FISCAL_YEAR_ENTITY,
        entityId: created.id,
        action: "CREATE",
        actor: who,
        at: now,
        diff: { year: created.year, taxation: created.taxation, completeness: created.completeness },
      });
      return narrow(created);
    }),
  );
}

/** Aendert die Versteuerungsart; nur solange im Jahr keine Buchung existiert (TAXATION_LOCKED). */
export async function setTaxation(orgId: string, year: number, taxation: AccountingTaxation, actor: string, options: Options = {}): Promise<FiscalYearView> {
  if (!(ACCOUNTING_TAXATIONS as readonly string[]).includes(taxation) || !Number.isInteger(year)) throw new AccountingError("VALIDATION");
  const who = cleanActor(actor);
  const now = options.now ?? new Date();
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const row = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year } }, select: { id: true, taxation: true, completeness: true } });
      if (!row) throw new AccountingError("FISCAL_YEAR_MISSING");
      if (row.taxation === taxation) return narrow({ year, ...row });
      const hit = await tx.journalEntry.findFirst({ where: { orgId, fiscalYear: year }, select: { id: true } });
      if (hit) throw new AccountingError("TAXATION_LOCKED");
      await tx.fiscalYear.update({ where: { orgId_year: { orgId, year } }, data: { taxation }, select: { id: true } });
      await appendChangeLog(tx, {
        orgId,
        entity: FISCAL_YEAR_ENTITY,
        entityId: row.id,
        action: "TAXATION",
        actor: who,
        at: now,
        diff: { year, from: row.taxation, to: taxation },
      });
      return narrow({ year, taxation, completeness: row.completeness });
    }),
  );
}

/**
 * E6: PARTIAL endet nur durch die ausdrueckliche Bestaetigung "Ausgaben und Bankumsaetze vollstaendig erfasst" mit
 * Pflichtgrund. Nur PARTIAL -> COMPLETE; ein vollstaendiges Jahr wird nie wieder unvollstaendig.
 */
export async function confirmFiscalYearComplete(orgId: string, year: number, reason: string, actor: string, options: Options = {}): Promise<FiscalYearView> {
  let parsed;
  try {
    parsed = fiscalYearCompleteSchema.parse({ reason });
  } catch (e) {
    if (e instanceof ZodError) throw new AccountingError("VALIDATION");
    throw e;
  }
  if (!Number.isInteger(year)) throw new AccountingError("VALIDATION");
  const who = cleanActor(actor);
  const now = options.now ?? new Date();
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const row = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year } }, select: { id: true, taxation: true, completeness: true } });
      if (!row) throw new AccountingError("FISCAL_YEAR_MISSING");
      if (row.completeness !== "PARTIAL") throw new AccountingError("VALIDATION");
      await tx.fiscalYear.update({
        where: { orgId_year: { orgId, year } },
        data: { completeness: "COMPLETE", completenessConfirmedAt: now, completenessConfirmedBy: who, completenessReason: parsed.reason },
        select: { id: true },
      });
      await appendChangeLog(tx, {
        orgId,
        entity: FISCAL_YEAR_ENTITY,
        entityId: row.id,
        action: "COMPLETE",
        actor: who,
        at: now,
        diff: { year, reason: parsed.reason },
      });
      return narrow({ year, taxation: row.taxation, completeness: "COMPLETE" });
    }),
  );
}

/**
 * Pflicht-Benachrichtigung: ab 01.12. (Berliner Kalender) fehlt das Geschaeftsjahr des Folgejahres. Hoechstens eine
 * Meldung je Folgejahr (Dedupe). Liefert die Zahl neu angelegter Meldungen. Aufruf durch den Buchungslauf.
 */
export async function checkFiscalYearReminder(orgId: string, now: Date): Promise<number> {
  const { year, month } = berlinParts(now);
  if (month < 12) return 0;
  const settings = await dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { setupCompletedAt: true } });
  if (!settings?.setupCompletedAt) return 0;
  const next = year + 1;
  const exists = await dbInternal.fiscalYear.findUnique({ where: { orgId_year: { orgId, year: next } }, select: { id: true } });
  if (exists) return 0;
  const created = await createNotification({
    orgId,
    type: "FISCAL_YEAR_MISSING",
    title: `Geschäftsjahr ${next} fehlt`,
    body: "Bitte das Geschäftsjahr anlegen und die Versteuerungsart wählen, sonst können Buchungen im neuen Jahr nicht gebucht werden.",
    link: "/einstellungen/buchhaltung",
    dedupeKey: `FISCAL_YEAR_MISSING:${next}`,
    at: now,
  });
  return created ? 1 : 0;
}
