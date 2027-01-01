/**
 * Bestandsaufbau ab Buchfuehrungsbeginn: festgeschriebene Ausgangsbelege und Zahlungen seit dem
 * Beginn werden rueckwirkend ins Journal gebucht — ueber dieselbe Outbox (`PostingTask`) und denselben seriellen Lauf
 * wie im laufenden Betrieb. Erfassungszeitpunkt = echte Systemzeit (auch bei uebergebenem `now`, das nur die Datumslogik
 * steuert: Jahresbereich der Vorbedingung, Protokollzeit), Beleg- und Buchungsdatum historisch, Akteur `backfill`.
 *
 * - Vorbedingung: Einrichtung abgeschlossen, Buchhaltung eingeschaltet, Kontenzuordnung bestaetigt, Geschaeftsjahr (mit
 *   Versteuerungsart) fuer jedes Jahr vom Beginn bis heute; sonst `BACKFILL_PRECONDITION` mit der Liste der fehlenden Punkte.
 * - Schritt 1: fehlende Aufgaben anlegen (je Block von 200 eine eigene Transaktion unter Org-Sperre). Belege mit
 *   Belegdatum ab Beginn (Berliner Tag) nach Belegdatum und Nummer, danach alle Zahlungszeilen auf festgeschriebenen
 *   Belegen, bei denen Zahlung oder Beleg ab Beginn liegt (Vorkasse: der Lauf klaert die Umsatzsteuer), nach Zahlungsdatum. Die Anlagezeit steigt in dieser Reihenfolge streng an (je Aufgabe
 *   1 ms ab der echten Systemzeit), damit der Lauf deterministisch in derselben Folge bucht. Bei grossem Bestand liegt sie
 *   dadurch einige Sekunden in der Zukunft; im selben Zeitraum angelegte Live-Aufgaben sortieren dann vor den letzten
 *   Bestandsaufgaben. Fachlich harmlos: Abhaengigkeiten loesen DEPENDENCY und die Freigabe (`posting/release.ts`).
 *   Einnahmen ohne eigene Rechnung (`ExternalIncome`) und ihre Zahlungen laufen nach derselben Regel mit.
 * - Schritt 2: `runPostingTasks` fuer diese Firma, bis keine Aufgabe mehr offen ist oder `limit` erreicht ist. Es werden
 *   nur offene Aufgaben verarbeitet; blockierte versucht der regelmaessige Lauf erneut.
 *
 * Idempotent und wiederaufnehmbar: der Zustand liegt in `PostingTask`; ein erneuter Aufruf legt nur Fehlendes an und
 * bucht nur Offenes. Jahre vor dem Beginn werden nie gebucht (Abfrage ab Beginn, der Lauf uebergeht aeltere Vorgaenge).
 * Das Jahr des Beginns bleibt, wie bei der Einrichtung gewaehlt, `PARTIAL`.
 */
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { berlinYear } from "@/lib/berlin-time";
import { POSTING_BATCH } from "./constants";
import { AccountingError } from "./errors";
import { ensureFiscalYears } from "./fiscal-year";
import { runPostingTasks } from "./posting/runner";
import type { PostingOrigin } from "./posting/enqueue";

/** Vor dem Aufbau zurueckgenommene Zahlungen und ihre Gegenzeilen heben sich auf (gleicher Zahltag) und werden nicht gebucht. */
const NEVER_REVERSED = { reversesPaymentId: null, reversedBy: { is: null } } as const;

/** Aufgaben je Anlage-Transaktion. */
export const BACKFILL_BLOCK = 200;

export interface AccountingBackfillOptions {
  actor?: string;
  now?: Date;
  /** Hoechstzahl verarbeiteter Aufgaben in diesem Aufruf (Rest beim naechsten Aufruf). */
  limit?: number;
}

export interface AccountingBackfillResult {
  /** Neu angelegte Aufgaben. */
  enqueued: number;
  posted: number;
  blocked: number;
  skipped: number;
  /** Danach noch offene Aufgaben (PENDING) der Firma. */
  remaining: number;
}

const optionsSchema = z
  .object({
    actor: z.string().trim().min(1).max(200).optional(),
    now: z.date().refine((d) => !Number.isNaN(d.getTime())).optional(),
    limit: z.number().int().min(1).max(1_000_000).optional(),
  })
  .strict();

/** Fehlende Voraussetzungen als feste Kennungen (leer = erfuellt). */
async function missingPreconditions(orgId: string, now: Date): Promise<{ missing: string[]; start: Date | null }> {
  await ensureFiscalYears(orgId, now);
  const settings = await dbInternal.accountingSettings.findUnique({
    where: { orgId },
    select: { setupCompletedAt: true, enabled: true, bookkeepingStart: true },
  });
  const missing: string[] = [];
  if (!settings?.setupCompletedAt) missing.push("NOT_SET_UP");
  if (!settings?.enabled) missing.push("NOT_ENABLED");
  const start = settings?.bookkeepingStart ?? null;
  if (start === null) {
    if (settings?.setupCompletedAt) missing.push("START_MISSING");
    return { missing, start };
  }
  const rows = await dbInternal.fiscalYear.findMany({ where: { orgId }, select: { year: true } });
  const have = new Set(rows.map((r) => r.year));
  for (let y = berlinYear(start); y <= berlinYear(now); y++) {
    if (!have.has(y)) missing.push(`FISCAL_YEAR_MISSING:${y}`);
  }
  return { missing, start };
}

/** Legt fuer die Herkuenfte (in Reihenfolge) fehlende Aufgaben an; je Block eine Transaktion unter Org-Sperre. */
async function enqueueMissing(orgId: string, origin: PostingOrigin, ids: readonly string[], actor: string, clock: { next: number }): Promise<number> {
  let created = 0;
  for (let i = 0; i < ids.length; i += BACKFILL_BLOCK) {
    const block = ids.slice(i, i + BACKFILL_BLOCK);
    created += await dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      // Unter der Sperre neu pruefen: parallel angelegte Aufgaben (zweiter Aufruf, Festschreiben, Zahlung) zaehlen mit.
      const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true } });
      if (!settings?.enabled) return 0;
      const existing = await tx.postingTask.findMany({ where: { orgId, origin, originId: { in: block } }, select: { originId: true } });
      const taken = new Set(existing.map((e) => e.originId));
      const fresh = block.filter((id) => !taken.has(id));
      if (fresh.length === 0) return 0;
      clock.next = Math.max(clock.next, Date.now());
      await tx.postingTask.createMany({
        data: fresh.map((originId) => ({ orgId, origin, originId, createdBy: actor, createdAt: new Date(clock.next++) })),
      });
      return fresh.length;
    });
  }
  return created;
}

/**
 * Bestandsaufbau einer Firma (siehe Dateikopf). Wirft `AccountingError("BACKFILL_PRECONDITION")` mit `details` =
 * fehlende Punkte (`NOT_SET_UP`, `NOT_ENABLED`, `START_MISSING`, `FISCAL_YEAR_MISSING:<Jahr>`).
 */
export async function runAccountingBackfill(orgId: string, rawOpts: AccountingBackfillOptions = {}): Promise<AccountingBackfillResult> {
  const parsed = optionsSchema.safeParse(rawOpts);
  if (typeof orgId !== "string" || orgId.length === 0 || !parsed.success) throw new AccountingError("VALIDATION");
  const actor = parsed.data.actor ?? "backfill";
  const now = parsed.data.now ?? new Date();
  const limit = parsed.data.limit;

  const { missing, start } = await missingPreconditions(orgId, now);
  if (missing.length > 0 || start === null) throw new AccountingError("BACKFILL_PRECONDITION", missing);

  // Schritt 1: Herkuenfte ab Beginn in Buchungsreihenfolge, fehlende Aufgaben anlegen.
  const finalized = { orgId, status: { not: "DRAFT" }, number: { not: null } } as const;
  const invoices = await dbInternal.invoice.findMany({
    where: { ...finalized, issueDate: { gte: start } },
    select: { id: true },
    orderBy: [{ issueDate: "asc" }, { number: "asc" }, { id: "asc" }],
  });
  const payments = await dbInternal.payment.findMany({
    where: { invoice: finalized, OR: [{ paidAt: { gte: start } }, { invoice: { issueDate: { gte: start } } }] },
    select: { id: true },
    orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  // Einnahmen ohne eigene Rechnung (gebucht = CONFIRMED) und ihre Zahlungen, gleiche Regel wie oben.
  const incomes = await dbInternal.externalIncome.findMany({
    where: { orgId, status: "CONFIRMED", issueDate: { gte: start } },
    select: { id: true, correctsId: true },
    orderBy: [{ issueDate: "asc" }, { id: "asc" }],
  });
  const incomePayments = await dbInternal.externalIncomePayment.findMany({
    where: { orgId, income: { status: "CONFIRMED" }, OR: [{ paidAt: { gte: start } }, { income: { issueDate: { gte: start } } }], ...NEVER_REVERSED },
    select: { id: true },
    orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  // Korrekturen nach ihren Rechnungen.
  const incomeIds = [...incomes.filter((r) => r.correctsId === null), ...incomes.filter((r) => r.correctsId !== null)].map((r) => r.id);
  const clock = { next: Date.now() };
  const enqueued =
    (await enqueueMissing(orgId, "INVOICE", invoices.map((r) => r.id), actor, clock)) +
    (await enqueueMissing(orgId, "INCOME", incomeIds, actor, clock)) +
    (await enqueueMissing(orgId, "PAYMENT", payments.map((r) => r.id), actor, clock)) +
    (await enqueueMissing(orgId, "INCOME_PAYMENT", incomePayments.map((r) => r.id), actor, clock));

  // Schritt 2: offene Aufgaben buchen, bis nichts mehr offen ist oder das Limit erreicht ist.
  const result: AccountingBackfillResult = { enqueued, posted: 0, blocked: 0, skipped: 0, remaining: 0 };
  let budget = limit ?? Number.POSITIVE_INFINITY;
  let lastRemaining = Number.POSITIVE_INFINITY;
  while (budget > 0) {
    const run = await runPostingTasks({ orgId, actor, now, limit: Math.min(budget, POSTING_BATCH), blockedLimit: 0 });
    const processed = run.posted + run.blocked + run.skipped;
    result.posted += run.posted;
    result.blocked += run.blocked;
    result.skipped += run.skipped;
    budget -= processed;
    if (run.remaining === 0) break;
    // Kein Fortschritt (auch nicht durch einen parallelen Lauf): abbrechen, der naechste Aufruf setzt fort.
    if (processed === 0 && run.remaining >= lastRemaining) break;
    lastRemaining = run.remaining;
  }
  result.remaining = await dbInternal.postingTask.count({ where: { orgId, status: "PENDING" } });
  return result;
}
