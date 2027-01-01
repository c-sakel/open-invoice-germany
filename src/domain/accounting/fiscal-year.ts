/**
 * Geschaeftsjahre: naechstes Jahr anlegen (Vorbelegung aus dem Vorjahr, Versteuerung als Pflichtwahl), Versteuerung
 * aendern (nur ohne Buchung im Jahr), Vollstaendigkeit bestaetigen, Umsatzsteuer-Einstellungen je Jahr
 * (Voranmeldungszeitraum, Dauerfristverlaengerung, festgesetzte Sondervorauszahlung). Das neue Jahr entsteht sonst von selbst
 * (`fiscal-year-auto.ts`).
 */
import { ZodError } from "zod";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinParts } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { fiscalYearCompleteSchema, fiscalYearCreateSchema, ACCOUNTING_TAXATIONS, type AccountingTaxation, type FiscalCompleteness } from "@/schemas/accounting";
import { FISCAL_VAT_PERIODS, fiscalYearVatSchema } from "@/schemas/accounting-report";
import type { Prisma } from "@/generated/prisma/client";
import { AccountingError } from "./errors";
import { autoYearLimit, createYearsLikeLastWithinTx, ensureFiscalYearsWithinTx, FISCAL_YEAR_ENTITY } from "./fiscal-year-auto";

export { FISCAL_YEAR_ENTITY };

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
 * PARTIAL endet nur durch die ausdrueckliche Bestaetigung "Ausgaben und Bankumsaetze vollstaendig erfasst" mit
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

/** Fehlende Jahre von selbst anlegen (Buchungslauf, Bestandsaufbau); Regeln in `fiscal-year-auto.ts`. */
export async function ensureFiscalYears(orgId: string, now: Date): Promise<number[]> {
  const last = await dbInternal.fiscalYear.findFirst({ where: { orgId }, orderBy: { year: "desc" }, select: { year: true } });
  if (!last || last.year >= autoYearLimit(now)) return [];
  return withChangeLogRetry(() => dbInternal.$transaction((tx) => ensureFiscalYearsWithinTx(tx, orgId, now)));
}

/** Knopf „2027 anlegen, alles wie 2026“: das naechste Jahr mit den Einstellungen des letzten; schon vorhanden = ohne Wirkung. */
export async function createYearLikeLast(orgId: string, rawYear: unknown, actor: string, options: Options = {}): Promise<number[]> {
  const who = cleanActor(actor);
  const now = options.now ?? new Date();
  if (typeof rawYear !== "number" || !Number.isInteger(rawYear)) throw new AccountingError("VALIDATION");
  const year = rawYear;
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      const last = await tx.fiscalYear.findFirst({ where: { orgId }, orderBy: { year: "desc" }, select: { year: true } });
      if (!last) throw new AccountingError("NOT_SET_UP");
      // Hoechstens das Jahr nach dem laufenden; Jahre vor dem letzten lassen sich nicht nachtraeglich anlegen.
      if (year > berlinParts(now).year + 1) throw new AccountingError("VALIDATION");
      const created = await createYearsLikeLastWithinTx(tx, orgId, year, who, now);
      if (created.length === 0 && (await tx.fiscalYear.count({ where: { orgId, year } })) === 0) throw new AccountingError("FISCAL_YEAR_MISSING");
      return created;
    }),
  );
}

export type FiscalVatPeriod = (typeof FISCAL_VAT_PERIODS)[number];

/** Umsatzsteuer-Einstellungen eines Jahres: gespeicherter Wert am Geschaeftsjahr, sonst Einstellung der Firma. */
export interface FiscalYearVatView {
  year: number;
  vatPeriod: FiscalVatPeriod;
  permanentExtension: boolean;
  /** Festgesetzte Sondervorauszahlung (Cent); null = nicht erfasst. */
  specialPrepaymentCents: number | null;
  /** true: der Wert kommt aus der Einstellung der Firma (am Geschaeftsjahr nichts gespeichert). */
  fromSettings: { vatPeriod: boolean; permanentExtension: boolean };
  /** Nach der ersten als uebermittelt markierten USt-Meldung des Jahres unveraenderlich (VAT_PERIOD_LOCKED). */
  locked: boolean;
}

/** Meldungsarten, deren Markierung die USt-Einstellungen des Jahres sperrt (Voranmeldung und Sondervorauszahlung). */
export const VAT_LOCKING_REPORT_KINDS = ["USTVA", "SVZ"] as const;

function narrowVatPeriod(v: string | null): FiscalVatPeriod | null {
  return FISCAL_VAT_PERIODS.find((p) => p === v) ?? null;
}

type ReadClient = Pick<Prisma.TransactionClient, "fiscalYear" | "accountingSettings" | "taxReportSnapshot">;

/** Wirksame USt-Einstellungen eines Jahres (Lesen; FISCAL_YEAR_MISSING ohne Geschaeftsjahr). */
export async function readFiscalYearVat(client: ReadClient, orgId: string, year: number): Promise<FiscalYearVatView> {
  const [fy, settings, marked] = await Promise.all([
    client.fiscalYear.findUnique({ where: { orgId_year: { orgId, year } }, select: { vatPeriod: true, permanentExtension: true, specialPrepaymentCents: true } }),
    client.accountingSettings.findUnique({ where: { orgId }, select: { vatPeriod: true, permanentExtension: true } }),
    client.taxReportSnapshot.findFirst({ where: { orgId, year, kind: { in: [...VAT_LOCKING_REPORT_KINDS] } }, select: { id: true } }),
  ]);
  if (!fy) throw new AccountingError("FISCAL_YEAR_MISSING");
  const own = narrowVatPeriod(fy.vatPeriod);
  const fallback = narrowVatPeriod(settings?.vatPeriod ?? null);
  // Unbekannter gespeicherter Wert: nie raten (VALIDATION statt stiller Vorgabe).
  if (fy.vatPeriod !== null && own === null) throw new AccountingError("VALIDATION");
  const vatPeriod = own ?? fallback;
  if (vatPeriod === null) throw new AccountingError("VALIDATION");
  return {
    year,
    vatPeriod,
    permanentExtension: fy.permanentExtension ?? settings?.permanentExtension ?? false,
    specialPrepaymentCents: fy.specialPrepaymentCents,
    fromSettings: { vatPeriod: own === null, permanentExtension: fy.permanentExtension === null },
    locked: marked !== null,
  };
}

/**
 * Zeitraum bzw. Dauerfrist der Firmeneinstellung ändern (Einrichtung): gleiche Sperre wie `setFiscalYearVat`. Gesperrt
 * (VAT_PERIOD_LOCKED), sobald ein Jahr mit markierter USt-Meldung den geänderten Wert aus der Firmeneinstellung übernimmt
 * (am Geschäftsjahr nichts gespeichert); Jahre mit eigenen Werten hängen nicht an der Firma.
 */
export async function assertSettingsVatChangeAllowedWithinTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  from: { vatPeriod: string; permanentExtension: boolean },
  to: { vatPeriod: string; permanentExtension: boolean },
): Promise<void> {
  const periodChanged = from.vatPeriod !== to.vatPeriod;
  const extensionChanged = from.permanentExtension !== to.permanentExtension;
  if (!periodChanged && !extensionChanged) return;
  const marked = await tx.taxReportSnapshot.findMany({ where: { orgId, kind: { in: [...VAT_LOCKING_REPORT_KINDS] } }, distinct: ["year"], select: { year: true } });
  if (marked.length === 0) return;
  const years = await tx.fiscalYear.findMany({ where: { orgId, year: { in: marked.map((m) => m.year) } }, select: { vatPeriod: true, permanentExtension: true } });
  if (years.some((y) => (periodChanged && y.vatPeriod === null) || (extensionChanged && y.permanentExtension === null))) throw new AccountingError("VAT_PERIOD_LOCKED");
}

export async function getFiscalYearVat(orgId: string, year: number): Promise<FiscalYearVatView> {
  if (!Number.isInteger(year)) throw new AccountingError("VALIDATION");
  return readFiscalYearVat(dbInternal, orgId, year);
}

/**
 * Voranmeldungszeitraum, Dauerfristverlaengerung und festgesetzte Sondervorauszahlung eines Jahres speichern (nur
 * Oberflaeche). Nur bei eingeschalteter Buchhaltung und vorhandenem Geschaeftsjahr; nach der ersten als uebermittelt
 * markierten USt-Meldung des Jahres gesperrt (VAT_PERIOD_LOCKED) fuer Zeitraum und Dauerfrist. Die festgesetzte
 * Sondervorauszahlung bleibt danach aenderbar (abweichende Festsetzung des Finanzamts, Ruling P7), aber nur mit
 * Pflichtbegruendung (sonst VALIDATION). Die Sondervorauszahlung gibt es nur bei monatlicher Voranmeldung mit
 * Dauerfristverlaengerung (§ 47 Abs. 1 UStDV); Dauerfrist ohne Voranmeldung ist ungueltig.
 * ChangeLog FISCAL_YEAR/VAT_SETTINGS mit altem und neuem Stand (und Begruendung, falls angegeben).
 */
export async function setFiscalYearVat(orgId: string, year: number, raw: unknown, actor: string, options: Options = {}): Promise<FiscalYearVatView> {
  let input;
  try {
    input = fiscalYearVatSchema.parse(raw);
  } catch (e) {
    if (e instanceof ZodError) throw new AccountingError("VALIDATION");
    throw e;
  }
  if (!Number.isInteger(year)) throw new AccountingError("VALIDATION");
  if (input.vatPeriod === "NONE" && input.permanentExtension) throw new AccountingError("VALIDATION");
  const withPrepayment = input.vatPeriod === "MONTH" && input.permanentExtension;
  if (!withPrepayment && input.specialPrepaymentCents !== undefined) throw new AccountingError("VALIDATION");
  const who = cleanActor(actor);
  const now = options.now ?? new Date();
  const next = { vatPeriod: input.vatPeriod, permanentExtension: input.permanentExtension, specialPrepaymentCents: input.specialPrepaymentCents ?? null };
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true } });
      if (!settings?.setupCompletedAt) throw new AccountingError("NOT_SET_UP");
      if (!settings.enabled) throw new AccountingError("NOT_ENABLED");
      const row = await tx.fiscalYear.findUnique({
        where: { orgId_year: { orgId, year } },
        select: { id: true, vatPeriod: true, permanentExtension: true, specialPrepaymentCents: true },
      });
      if (!row) throw new AccountingError("FISCAL_YEAR_MISSING");
      const unchanged =
        row.vatPeriod === next.vatPeriod && row.permanentExtension === next.permanentExtension && row.specialPrepaymentCents === next.specialPrepaymentCents;
      if (unchanged) return readFiscalYearVat(tx, orgId, year);
      const marked = await tx.taxReportSnapshot.findFirst({ where: { orgId, year, kind: { in: [...VAT_LOCKING_REPORT_KINDS] } }, select: { id: true } });
      if (marked) {
        // Vergleich mit den wirksamen Werten (am Jahr nichts gespeichert = Firmeneinstellung): denselben Stand festschreiben ist erlaubt.
        const effective = await readFiscalYearVat(tx, orgId, year);
        if (effective.vatPeriod !== next.vatPeriod || effective.permanentExtension !== next.permanentExtension) throw new AccountingError("VAT_PERIOD_LOCKED");
        if (row.specialPrepaymentCents !== next.specialPrepaymentCents && input.reason === undefined) throw new AccountingError("VALIDATION");
      }
      await tx.fiscalYear.update({ where: { orgId_year: { orgId, year } }, data: next, select: { id: true } });
      await appendChangeLog(tx, {
        orgId,
        entity: FISCAL_YEAR_ENTITY,
        entityId: row.id,
        action: "VAT_SETTINGS",
        actor: who,
        at: now,
        diff: {
          year,
          from: { vatPeriod: row.vatPeriod, permanentExtension: row.permanentExtension, specialPrepaymentCents: row.specialPrepaymentCents },
          to: next,
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
          ...(marked ? { afterSubmission: true } : {}),
        },
      });
      return readFiscalYearVat(tx, orgId, year);
    }),
  );
}
