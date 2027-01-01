/**
 * Einnahmen erfassen, pruefen und buchen. Entwuerfe (DRAFT) sind frei aenderbar; mit dem Buchen (CONFIRMED) sind alle
 * Angaben gesperrt. Aendern geht nur ueber „Buchung aufheben“: Storno im Journal, danach wieder Entwurf. Jede Stufe
 * steht im verketteten Aenderungsprotokoll. Der eigene Nummernkreis wird nie beruehrt.
 */
import { ZodError } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinDayStart } from "@/lib/berlin-time";
import { EU_COUNTRY_CODES, EU_VAT_PREFIXES } from "@/lib/tax";
import { taxOf } from "@/lib/tax-rate";
import { normalizeVatId, vatIdFormatProblem } from "@/lib/vat-id";
import { changesOf } from "@/domain/audit/record";
import { appendChangeLog } from "@/domain/audit";
import { NotFoundError } from "@/domain/errors";
import { assertAssignable } from "@/domain/cost-center/manage";
import { berlinDayOfIso } from "@/domain/accounting/incoming/read";
import { TAX_TOLERANCE_CENTS } from "@/domain/accounting/constants";
import { incomeConfirmSchema, incomeReasonSchema, incomeSaveSchema, type IncomeSaveData } from "@/schemas/income";
import { IncomeError } from "./errors";
import { findIncomeConflicts } from "./duplicates";
import { ACTIVE_INCOME_PAYMENT, INCOME_OPEN_SELECT, openOf } from "./open";
import { cancelIncomePostingWithinTx, queueIncomePostingWithinTx, runIncomePosting } from "./posting";
import type { IncomeChannel } from "./receive";
import { categoryFor, INCOME_ENTITY, isIncomeKind, numberKeyOf, schemeHasTax, schemesFor, type IncomeTaxScheme } from "./types";

type Tx = Prisma.TransactionClient;
const NOT_FOUND = "Einnahme nicht gefunden.";

export interface IncomeWriteOptions {
  now?: Date;
  /** Laeuft in derselben Transaktion nach dem Anlegen, Aendern oder Verwerfen (z. B. Bezug zur Shop-Bestellung merken); Wurf = nichts wird gespeichert. */
  withinTx?: (tx: Tx, id: string) => Promise<void>;
}

const toDay = (v: string | null): Date | null => (v === null ? null : berlinDayOfIso(v));

/** Angaben der Maske als Spalten; prueft nur, was auch fuer einen Entwurf nie falsch sein darf. */
async function columnsOf(orgId: string, v: IncomeSaveData, id: string | null = null) {
  if (v.costCenterId) {
    const same = id !== null && (await dbInternal.externalIncome.findFirst({ where: { id, orgId, costCenterId: v.costCenterId }, select: { id: true } }));
    if (!same) await assertAssignable(dbInternal, orgId, v.costCenterId);
  }
  if (v.customerId !== null && !(await dbInternal.customer.findFirst({ where: { id: v.customerId, orgId }, select: { id: true } }))) throw new IncomeError("CUSTOMER_NOT_FOUND", "customerId");
  if (v.correctsId !== null && !(await dbInternal.externalIncome.findFirst({ where: { id: v.correctsId, orgId }, select: { id: true } }))) throw new IncomeError("CORRECTION_TARGET", "correctsId");
  const scheme: IncomeTaxScheme | null = v.kind === "INTEREST" ? "NONE" : v.taxScheme;
  if (scheme !== null && !schemesFor(v.kind).includes(scheme)) throw new IncomeError("SCHEME_NOT_ALLOWED", "taxScheme");
  // Steuer des Kaeuferlands nur bei Privatkunden in einem anderen EU-Land (§ 18j UStG).
  if (v.ossKind !== null && (scheme !== "REGULAR" || v.buyerCountry === null || v.buyerCountry === "DE" || !EU_COUNTRY_CODES.has(v.buyerCountry) || v.buyerVatId !== null)) throw new IncomeError("OSS_COUNTRY", "buyerCountry");
  if (v.deliveryDate !== null && v.deliveryEnd !== null && v.deliveryEnd < v.deliveryDate) throw new IncomeError("DELIVERY_INVALID", "deliveryEnd");
  if (v.issueDate !== null && v.dueDate !== null && v.dueDate < v.issueDate) throw new IncomeError("DUE_BEFORE_ISSUE", "dueDate");
  const lines = v.lines
    .filter((l) => l.netCents !== 0 || l.taxCents !== 0)
    .map((l, i) => ({ position: i + 1, taxCategory: categoryFor(scheme ?? "REGULAR", l.taxRate), taxRate: l.taxRate, netCents: l.netCents, taxCents: l.taxCents }));
  const netCents = lines.reduce((s, l) => s + l.netCents, 0);
  const taxCents = lines.reduce((s, l) => s + l.taxCents, 0);
  return {
    data: {
      kind: v.kind,
      number: v.number,
      numberKey: numberKeyOf(v.number),
      issueDate: toDay(v.issueDate),
      deliveryDate: toDay(v.deliveryDate),
      deliveryEnd: v.deliveryDate === null ? null : toDay(v.deliveryEnd),
      dueDate: toDay(v.dueDate),
      customerId: v.customerId,
      buyerName: v.buyerName,
      buyerVatId: v.buyerVatId === null ? null : normalizeVatId(v.buyerVatId),
      buyerCountry: v.buyerCountry,
      ossKind: v.ossKind,
      taxScheme: scheme,
      netCents,
      taxCents,
      grossCents: netCents + taxCents,
      description: v.description,
      note: v.note,
      correctsId: v.kind === "CREDIT_NOTE" ? v.correctsId : null,
      ...(v.costCenterId !== undefined ? { costCenterId: v.costCenterId } : {}),
    },
    lines,
  };
}

/** Aenderungsprotokoll ohne Freitexte: Notiz und Beschreibung nur als „geaendert“. */
function diffOf(c: Awaited<ReturnType<typeof columnsOf>>): Record<string, unknown> {
  const { note, description, buyerName, ...rest } = c.data;
  return {
    ...rest,
    issueDate: rest.issueDate?.toISOString() ?? null,
    deliveryDate: rest.deliveryDate?.toISOString() ?? null,
    deliveryEnd: rest.deliveryEnd?.toISOString() ?? null,
    dueDate: rest.dueDate?.toISOString() ?? null,
    hasBuyerName: buyerName !== null,
    hasNote: note !== null,
    hasDescription: description !== null,
    lines: c.lines.map((l) => ({ taxCategory: l.taxCategory, taxRateBp: Math.round(l.taxRate * 100), netCents: l.netCents, taxCents: l.taxCents })),
  };
}

/** Gespeicherter Stand für das Protokoll, dieselben Angaben wie `diffOf`; Freitexte nur zum Vergleich. */
async function loggedState(tx: Tx, orgId: string, id: string): Promise<{ values: Record<string, unknown>; hidden: Record<string, unknown> }> {
  const { note, description, buyerName, lines, ...row } = await tx.externalIncome.findFirstOrThrow({ where: { id, orgId }, include: { lines: { orderBy: { position: "asc" } } } });
  const skip = new Set(["id", "orgId", "createdAt", "updatedAt", "createdBy", "channel", "status", "numberKey", "suggestionJson", "originalPath"]);
  const values = Object.fromEntries(Object.entries(row).filter(([k]) => !skip.has(k)).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]));
  return {
    values: { ...values, lines: lines.map((l) => ({ taxCategory: l.taxCategory, taxRateBp: Math.round(l.taxRate * 100), netCents: l.netCents, taxCents: l.taxCents })) },
    hidden: { note, description, buyerName },
  };
}

/** Einnahme ohne Datei erfassen (Entwurf). */
export async function createIncome(orgId: string, raw: unknown, actor: string, opts: IncomeWriteOptions & { channel?: IncomeChannel } = {}): Promise<{ id: string }> {
  const c = await columnsOf(orgId, incomeSaveSchema.parse(raw));
  const now = opts.now ?? new Date();
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      const row = await tx.externalIncome.create({ data: { ...c.data, orgId, channel: opts.channel ?? "FORM", createdBy: actor }, select: { id: true } });
      if (c.lines.length > 0) await tx.externalIncomeLine.createMany({ data: c.lines.map((l) => ({ ...l, orgId, incomeId: row.id })) });
      await appendChangeLog(tx, { orgId, entity: INCOME_ENTITY, entityId: row.id, action: "CREATE", actor, at: now, diff: diffOf(c) });
      await opts.withinTx?.(tx, row.id);
      return row;
    }),
  );
}

async function lockedStatus(tx: Tx, orgId: string, id: string): Promise<string> {
  await lockOrganization(tx, orgId);
  await lockRow(tx, "ExternalIncome", id, orgId);
  const row = await tx.externalIncome.findFirst({ where: { id, orgId }, select: { status: true } });
  if (!row) throw new NotFoundError(NOT_FOUND);
  return row.status;
}

export async function updateIncome(orgId: string, id: string, raw: unknown, actor: string, opts: IncomeWriteOptions = {}): Promise<void> {
  const v = incomeSaveSchema.parse(raw);
  const c = await columnsOf(orgId, v, id);
  if (c.data.correctsId === id) throw new IncomeError("CORRECTION_TARGET", "correctsId");
  const now = opts.now ?? new Date();
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      const status = await lockedStatus(tx, orgId, id);
      if (status !== "DRAFT") throw new IncomeError("STATUS_LOCKED");
      const before = await loggedState(tx, orgId, id);
      await tx.externalIncome.update({ where: { id }, data: c.data, select: { id: true } });
      await tx.externalIncomeLine.deleteMany({ where: { orgId, incomeId: id } });
      if (c.lines.length > 0) await tx.externalIncomeLine.createMany({ data: c.lines.map((l) => ({ ...l, orgId, incomeId: id })) });
      await appendChangeLog(tx, { orgId, entity: INCOME_ENTITY, entityId: id, action: "UPDATE", actor, at: now, diff: { ...diffOf(c), changes: changesOf(before, await loggedState(tx, orgId, id)) } });
      await opts.withinTx?.(tx, id);
    }),
  );
}

const CONFIRM_SELECT = {
  id: true, kind: true, status: true, number: true, issueDate: true, customerId: true, buyerName: true, buyerVatId: true, buyerCountry: true, ossKind: true, taxScheme: true,
  netCents: true, taxCents: true, grossCents: true, description: true, correctsId: true, customer: { select: { name: true, vatId: true } },
  lines: { select: { taxRate: true, taxCategory: true, netCents: true, taxCents: true } },
} as const satisfies Prisma.ExternalIncomeSelect;
type ConfirmRow = Prisma.ExternalIncomeGetPayload<{ select: typeof CONFIRM_SELECT }>;

/** Vollstaendigkeit und Steuer vor dem Buchen; Reihenfolge wie in der Maske. */
function assertComplete(r: ConfirmRow, vatId: string | null, now: Date): void {
  if (!isIncomeKind(r.kind)) throw new IncomeError("FIELD_MISSING", "kind");
  if ((r.kind === "INVOICE" || r.kind === "CREDIT_NOTE") && r.number === null) throw new IncomeError("FIELD_MISSING", "number");
  if (r.issueDate === null) throw new IncomeError("FIELD_MISSING", "issueDate");
  if (r.issueDate.getTime() > berlinDayStart(now, 1).getTime()) throw new IncomeError("DATE_INVALID", "issueDate");
  if ((r.kind === "INVOICE" || (r.kind === "CREDIT_NOTE" && r.buyerName === null)) && r.customerId === null) throw new IncomeError("FIELD_MISSING", "customerId");
  if (r.customerId === null && r.buyerName === null && r.description === null) throw new IncomeError("FIELD_MISSING", "description");
  if (r.taxScheme === null) throw new IncomeError("FIELD_MISSING", "taxScheme");
  const scheme = r.taxScheme as IncomeTaxScheme;
  if (!schemesFor(r.kind).includes(scheme)) throw new IncomeError("SCHEME_NOT_ALLOWED", "taxScheme");
  if (r.lines.length === 0 || r.grossCents <= 0) throw new IncomeError("AMOUNT_ZERO", "lines");
  for (const l of r.lines) {
    if (!schemeHasTax(scheme)) {
      if (l.taxCents !== 0 || l.taxRate !== 0) throw new IncomeError("TAX_NOT_ALLOWED", "lines");
    } else if (Math.abs(taxOf(l.netCents, l.taxRate) - l.taxCents) > TAX_TOLERANCE_CENTS) {
      throw new IncomeError("TAX_MISMATCH", "lines");
    }
  }
  if (scheme === "IG_LIEFERUNG" || scheme === "IG_LEISTUNG") {
    // § 6a Abs. 1 Nr. 4, § 18a UStG: ohne gueltige USt-IdNr. aus einem anderen EU-Land weder Steuerbefreiung noch Meldung.
    const v = vatId === null ? "" : normalizeVatId(vatId);
    if (v === "" || vatIdFormatProblem(v) !== null || v.startsWith("DE") || !EU_VAT_PREFIXES.has(v.slice(0, 2))) throw new IncomeError("VAT_ID_MISSING", "buyerVatId");
  }
}

/** Korrektur: gebuchtes Original derselben Firma, gleicher Steuerfall, hoechstens dessen offener Betrag. */
async function assertCorrection(tx: Tx, orgId: string, r: ConfirmRow): Promise<void> {
  if (r.kind !== "CREDIT_NOTE") return;
  const orig = r.correctsId === null ? null : await tx.externalIncome.findFirst({ where: { id: r.correctsId, orgId, status: "CONFIRMED", kind: { not: "CREDIT_NOTE" } }, select: { ...INCOME_OPEN_SELECT, taxScheme: true, buyerCountry: true, ossKind: true, lines: { select: { taxRate: true, netCents: true } } } });
  if (!orig || orig.taxScheme === "NONE") throw new IncomeError("CORRECTION_TARGET", "correctsId");
  // Ohne Kundenstamm gibt es nur Verkaeufe ueber Shop und Marktplatz; jede Rechnung nennt ihren Kunden.
  if (r.customerId === null && orig.kind !== "MARKETPLACE") throw new IncomeError("FIELD_MISSING", "customerId");
  if (orig.taxScheme !== r.taxScheme || orig.ossKind !== r.ossKind || (orig.ossKind !== null && orig.buyerCountry !== r.buyerCountry)) throw new IncomeError("SCHEME_NOT_ALLOWED", "taxScheme");
  // Teilzahlungen haben bei Ist-Versteuerung schon Steuer ausgeloest: Korrektur nur, solange nichts bezahlt ist.
  if (orig.payments.length > 0 || r.grossCents > openOf(orig)) throw new IncomeError("CORRECTION_TOO_HIGH", "lines");
  // Je Steuersatz hoechstens so viel, wie die Rechnung enthielt: sonst wuerde die falsche Steuer gemindert.
  if (r.lines.some((l) => l.netCents > orig.lines.filter((o) => o.taxRate === l.taxRate).reduce((s, o) => s + o.netCents, 0))) throw new IncomeError("CORRECTION_TOO_HIGH", "lines");
}

/** Entwurf pruefen und buchen. Moegliche Dubletten muessen bestaetigt sein, dieselbe eigene Rechnung ist nie buchbar. */
export async function confirmIncome(orgId: string, id: string, raw: unknown, actor: string, opts: IncomeWriteOptions = {}): Promise<void> {
  const input = incomeConfirmSchema.parse(raw ?? {});
  const now = opts.now ?? new Date();
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      const status = await lockedStatus(tx, orgId, id);
      if (status === "CONFIRMED") throw new IncomeError("STATUS_LOCKED");
      if (status !== "DRAFT") throw new IncomeError("STATUS_CONFLICT");
      const row = await tx.externalIncome.findFirstOrThrow({ where: { id, orgId }, select: CONFIRM_SELECT });
      const vatId = row.buyerVatId ?? row.customer?.vatId ?? null;
      assertComplete(row, vatId, now);
      await assertCorrection(tx, orgId, row);
      const conflicts = await findIncomeConflicts(tx, orgId, { ...row, buyerName: row.buyerName ?? row.customer?.name ?? null });
      if (conflicts.some((c) => c.level === "BLOCK")) throw new IncomeError("DUPLICATE_OWN_INVOICE", "number");
      if (conflicts.length > 0 && !input.acknowledgeDuplicate) throw new IncomeError("DUPLICATE_UNCONFIRMED", "number");
      // Name und USt-IdNr. des Kunden zum Zeitpunkt der Buchung festhalten (Grundlage der Zusammenfassenden Meldung).
      await tx.externalIncome.update({
        where: { id },
        data: { status: "CONFIRMED", confirmedAt: now, confirmedBy: actor, buyerName: row.buyerName ?? row.customer?.name ?? null, buyerVatId: vatId === null ? null : normalizeVatId(vatId) },
        select: { id: true },
      });
      await appendChangeLog(tx, {
        orgId, entity: INCOME_ENTITY, entityId: id, action: "CONFIRM", actor, at: now,
        diff: { kind: row.kind, number: row.number, taxScheme: row.taxScheme, netCents: row.netCents, taxCents: row.taxCents, grossCents: row.grossCents, duplicatesAcknowledged: conflicts.map((c) => ({ source: c.source, id: c.id })) },
      });
      await queueIncomePostingWithinTx(tx, orgId, "INCOME", id, actor);
    }),
  );
  await runIncomePosting(orgId, "INCOME", id, actor, now);
}

/** Buchung aufheben: Storno im Journal, Einnahme wieder Entwurf. Nur ohne Zahlungen und ohne gebuchte Korrektur. */
export async function reopenIncome(orgId: string, id: string, raw: unknown, actor: string, opts: IncomeWriteOptions = {}): Promise<void> {
  const { reason } = incomeReasonSchema.parse(raw);
  const now = opts.now ?? new Date();
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      const status = await lockedStatus(tx, orgId, id);
      if (status !== "CONFIRMED") throw new IncomeError("NOT_CONFIRMED");
      if (await tx.externalIncomePayment.findFirst({ where: { orgId, incomeId: id, ...ACTIVE_INCOME_PAYMENT }, select: { id: true } })) throw new IncomeError("PAYMENTS_EXIST");
      if (await tx.externalIncome.findFirst({ where: { orgId, correctsId: id, status: "CONFIRMED" }, select: { id: true } })) throw new IncomeError("CORRECTIONS_EXIST");
      const reversalEntryId = await cancelIncomePostingWithinTx(tx, orgId, "INCOME", id, reason, actor, now);
      await tx.externalIncome.update({ where: { id }, data: { status: "DRAFT", confirmedAt: null, confirmedBy: null }, select: { id: true } });
      await appendChangeLog(tx, { orgId, entity: INCOME_ENTITY, entityId: id, action: "REOPEN", actor, at: now, diff: { reason, reversalEntryId } });
    }),
  );
}

/** Entwurf verwerfen (bleibt samt Datei gespeichert) bzw. einen verworfenen Entwurf zurueckholen. */
export async function setIncomeDiscarded(orgId: string, id: string, discarded: boolean, actor: string, opts: IncomeWriteOptions = {}): Promise<void> {
  const now = opts.now ?? new Date();
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      const status = await lockedStatus(tx, orgId, id);
      if (status === "CONFIRMED") throw new IncomeError("STATUS_LOCKED");
      if (status !== (discarded ? "DRAFT" : "DISCARDED")) throw new IncomeError("STATUS_CONFLICT");
      await tx.externalIncome.update({ where: { id }, data: { status: discarded ? "DISCARDED" : "DRAFT" }, select: { id: true } });
      await appendChangeLog(tx, { orgId, entity: INCOME_ENTITY, entityId: id, action: discarded ? "DISCARD" : "RESTORE", actor, at: now, diff: {} });
      await opts.withinTx?.(tx, id);
    }),
  );
}

/** Erste Meldung einer ungueltigen Eingabe mit Feldpfad (Maske und REST). */
export function incomeProblem(e: unknown): { message: string; path: string | null } | null {
  if (e instanceof IncomeError) return { message: e.message, path: e.path ?? null };
  if (e instanceof ZodError) {
    const i = e.issues[0];
    return { message: i?.message ?? "Die Eingabe ist ungültig.", path: i ? String(i.path[0] ?? "") || null : null };
  }
  return null;
}
