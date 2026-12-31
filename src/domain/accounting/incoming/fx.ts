/**
 * Eingangsbeleg in Fremdwährung: Kurs vorschlagen, am Beleg speichern und die Konten der Kursdifferenz.
 *
 * Kurs: § 16 Abs. 6 UStG rechnet Steuer und Vorsteuer mit dem Durchschnittskurs des Monats um, in dem die Leistung
 * ausgeführt wurde; der Tageskurs braucht die Gestattung des Finanzamts. Vorgeschlagen wird deshalb der Kurs der in den
 * Einstellungen gewählten Quelle (`rateFor`, Standard Monatskurs, sonst Vormonat) zum Leistungsdatum der E-Rechnung,
 * sonst zum Belegdatum. Der Betrag in Euro wird nie gespeichert, sondern immer aus Belegbetrag und Kurs gerechnet
 * (`effectiveHeader`). Der Kurs ist nur am ungebuchten Beleg änderbar.
 *
 * Kursdifferenz: Weicht der gezahlte Euro-Betrag vom verbuchten ab, steht der Unterschied auf „Erträge“ bzw.
 * „Aufwendungen aus der Währungsumrechnung“. Fehlt das Konto (Kontenplan aus einer früheren Version), wird es angelegt.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { NotFoundError } from "@/domain/errors";
import { AccountingError } from "@/domain/accounting/errors";
import { chartRows } from "@/domain/accounting/chart";
import { FX_DIFFERENCE_MAX_BP } from "@/domain/accounting/constants";
import { ACCOUNTING_SETTINGS_ENTITY } from "@/domain/accounting/setup";
import { toEurCents } from "@/domain/fx/convert";
import type { FxPick } from "@/domain/fx/pick-rate";
import { rateFor } from "@/domain/fx/rate-for";
import { ACCOUNTING_CHARTS } from "@/schemas/accounting";
import { incomingFxRateSchema } from "@/schemas/accounting-incoming";
import { assertIncomingId, cleanActor, parseOrValidation, resolveNow, type WriteOptions } from "./allocation";
import { incomingFxOf, withinFxTolerance, type IncomingFx } from "./fx-amounts";
import { allocationBlockers, effectiveHeader, INCOMING_DOC_SELECT, INCOMING_ENTITY, isAccountingEnabled, type IncomingDocRow } from "./read";

const NOT_FOUND = "Eingangsrechnung nicht gefunden.";
const NOT_FOREIGN = "Ein Kurs gehört nur an einen Beleg in Fremdwährung mit Betrag und Belegdatum.";

/** Belegwährung, Betrag und Stichtag des Belegs; null bei Euro oder unvollständigem Kopf. */
function foreignAmount(row: IncomingDocRow): { currency: string; grossCents: number; day: Date } | null {
  // Ohne Kurs gelesen liefert der Kopf die Beträge in der Belegwährung.
  const h = effectiveHeader({ ...row, fxCurrency: null });
  if (h.currency === null || h.currency === "EUR" || h.grossCents === null || h.grossCents <= 0 || h.issueDate === null) return null;
  return { currency: h.currency, grossCents: h.grossCents, day: row.deliveryDate ?? h.issueDate };
}

export interface IncomingFxView {
  currency: string;
  grossCents: number;
  /** Vorschlag zum Leistungs- bzw. Belegdatum; null = kein Kurs vorhanden. */
  proposal: FxPick | null;
  /** Gespeicherter Kurs. */
  current: IncomingFx | null;
}

/** Fremdwährung eines Belegs samt Kursvorschlag; null bei Euro oder unvollständigem Kopf. Fremde Firma/unbekannt -> 404. */
export async function getIncomingFx(orgId: string, id: string, opts: WriteOptions = {}): Promise<IncomingFxView | null> {
  assertIncomingId(id);
  const row = await dbInternal.incomingInvoice.findFirst({ where: { id, orgId }, select: INCOMING_DOC_SELECT });
  if (!row) throw new NotFoundError(NOT_FOUND);
  const doc = foreignAmount(row);
  if (doc === null) return null;
  const { currency, grossCents, day } = doc;
  return { currency, grossCents, proposal: await rateFor(orgId, currency, day, dbInternal, resolveNow(opts)), current: incomingFxOf(row, currency, grossCents) };
}

/** Kurs am ungebuchten Beleg speichern (`rateMicros` ohne Angabe = Vorschlag, null = entfernen). Gleicht er dem Vorschlag, gilt dessen Quelle, sonst MANUAL. */
export async function setIncomingFxRate(orgId: string, id: string, raw: unknown, actor: string, opts: WriteOptions = {}): Promise<IncomingFx | null> {
  const { rateMicros: wanted } = parseOrValidation(() => incomingFxRateSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(opts);
  assertIncomingId(id);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await lockRow(tx, "IncomingInvoice", id, orgId);
      const row = await tx.incomingInvoice.findFirst({ where: { id, orgId }, select: INCOMING_DOC_SELECT });
      if (!row) throw new NotFoundError(NOT_FOUND);
      const blocker = allocationBlockers(await isAccountingEnabled(tx, orgId), row)[0];
      if (blocker !== undefined) throw new AccountingError(blocker);
      const doc = foreignAmount(row);
      if (doc === null) throw new AccountingError("VALIDATION", [NOT_FOREIGN]);
      const proposal = await rateFor(orgId, doc.currency, doc.day, tx, now);
      const rateMicros = wanted === undefined ? proposal?.rateMicros : wanted;
      if (rateMicros === undefined) throw new AccountingError("VALIDATION", ["Für diese Währung liegt kein Kurs vor. Bitte den Kurs angeben."]);
      if (rateMicros !== null && toEurCents(doc.grossCents, rateMicros) <= 0) throw new AccountingError("VALIDATION", ["Mit diesem Kurs ergibt der Beleg 0,00 €. Bitte den Kurs prüfen."]);
      const before = incomingFxOf(row, doc.currency, doc.grossCents);
      const next: IncomingFx | null =
        rateMicros === null
          ? null
          : {
              currency: doc.currency,
              grossCents: doc.grossCents,
              rateMicros,
              ...(proposal?.rateMicros === rateMicros ? { rateDate: proposal.rateDate, source: proposal.source } : { rateDate: doc.day, source: "MANUAL" as const }),
            };
      await tx.incomingInvoice.update({
        where: { id },
        data: { fxCurrency: next?.currency ?? null, fxRateMicros: next?.rateMicros ?? null, fxRateDate: next?.rateDate ?? null, fxRateSource: next?.source ?? null },
        select: { id: true },
      });
      if (before?.rateMicros !== next?.rateMicros || before?.source !== next?.source) {
        await appendChangeLog(tx, { orgId, entity: INCOMING_ENTITY, entityId: id, action: "FX_RATE", actor: who, at: now, diff: { from: fxDiff(before), to: fxDiff(next) } });
      }
      return next;
    }),
  );
}

/** Kurs für das ChangeLog. */
export function fxDiff(fx: IncomingFx | null): Prisma.InputJsonObject | null {
  return fx === null ? null : { currency: fx.currency, grossCents: fx.grossCents, rateMicros: fx.rateMicros, rateDate: fx.rateDate?.toISOString().slice(0, 10) ?? null, source: fx.source };
}

/** Die Zahlung darf höchstens 20 % vom offenen Betrag abweichen; mehr ist keine Kursdifferenz, sondern ein Fehler. */
export function assertFxDifference(openCents: number, paidCents: number): void {
  if (!withinFxTolerance(openCents, paidCents, FX_DIFFERENCE_MAX_BP)) {
    throw new AccountingError("VALIDATION", ["Der gezahlte Betrag weicht um mehr als 20 % vom Beleg ab. Das ist keine Kursdifferenz. Bitte Kurs und Beleg prüfen."]);
  }
}

/** Kontonummern der Währungsumrechnung (Zeilen in `chart/skr03.ts` und `chart/skr04.ts`). */
const FX_ACCOUNTS = { GAIN: { SKR03: 2660, SKR04: 4840, kind: "REVENUE" }, LOSS: { SKR03: 2150, SKR04: 6880, kind: "EXPENSE" } } as const;

/** Konto für Kursgewinn bzw. -verlust; fehlt es im Kontenplan der Firma, wird es aus dem Kontenrahmen angelegt. */
export async function fxAccountWithinTx(tx: Prisma.TransactionClient, orgId: string, side: keyof typeof FX_ACCOUNTS, actor: string, now: Date): Promise<number> {
  const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { id: true, chart: true } });
  const chart = ACCOUNTING_CHARTS.find((c) => c === settings?.chart);
  if (!settings || chart === undefined) throw new AccountingError("NOT_SET_UP");
  const number = FX_ACCOUNTS[side][chart];
  const row = chartRows(chart).find((r) => r.number === number);
  if (row === undefined) throw new AccountingError("ACCOUNT_UNKNOWN");
  const existing = await tx.ledgerAccount.findUnique({ where: { orgId_number: { orgId, number } }, select: { kind: true, archived: true } });
  if (existing === null) {
    await tx.ledgerAccount.create({ data: { orgId, number, name: row.name, kind: row.kind, euerKey: row.euerKey ?? null }, select: { id: true } });
    await appendChangeLog(tx, { orgId, entity: ACCOUNTING_SETTINGS_ENTITY, entityId: settings.id, action: "CHART_EXTEND", actor, at: now, diff: { accountsCreated: 1, categoriesCreated: 0, number } });
  } else if (existing.kind !== FX_ACCOUNTS[side].kind || existing.archived) {
    throw new AccountingError("VALIDATION", [`Das Konto ${number} wird für die Kursdifferenz gebraucht („${row.name}“), ist aber archiviert oder anders belegt. Bitte im Kontenplan prüfen.`]);
  }
  return number;
}
