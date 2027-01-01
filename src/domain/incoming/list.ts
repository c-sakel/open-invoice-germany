/**
 * Lesende Abfragen der Eingangsrechnungen fuer REST, MCP und Oberflaeche: Liste mit Filtern und
 * Abgleich (updatedSince + Cursor) sowie die Detailansicht mit Lesefassung und letztem Pruefergebnis.
 * Jede Abfrage ist auf die Organisation begrenzt; es gibt keine Dateipfade in den Ergebnissen.
 */
import { z } from "zod";
import { ciContains, dbInternal } from "@/lib/db";
import { berlinCalendarDay, berlinDateKey, berlinDayEnd, berlinMidnight } from "@/lib/berlin-time";
import { NotFoundError } from "@/domain/errors";
import { nextSyncCursor, resolveSyncWindow, syncWhere, SYNC_ORDER_BY } from "@/domain/sync/updated-since";
import { incomingListQuerySchema, parsedIncomingInvoiceSchema, type IncomingManual, type IncomingView, type ParsedIncomingInvoice } from "@/schemas/incoming";
import type { Prisma } from "@/generated/prisma/client";
import { incomingHistory, type IncomingHistoryEntry } from "./history";
import { ibanWarning, previousSupplierIban, withManualSupplier, type IbanWarning } from "./payment-check";
import { asDocType } from "./doc-type";
import { buildPaymentInstruction, type PaymentInstruction } from "./payment-instruction";
import { unpaidWhere } from "./settled";
import { parseSkontoTerms, skontoSchedule, type SkontoTerm } from "./skonto";
import type { SupplierSuggestion } from "./supplier";
import { suggestContactsForDocument } from "./supplier-history";
import { EDITABLE_STATUSES, parseManual } from "./update";
import { allowedActions, INCOMING_OPEN_STATUSES, type IncomingAction, type IncomingStatus } from "./workflow";

import { IncomingFormatError } from "./errors";
import { getIncomingFile } from "./files";
import { parseIncomingXml } from "./parse";
import { maskIban } from "@/lib/iban";
import { buildIncomingView, type IncomingViewOptions } from "./view";

import { INCOMING_HEADER_SELECT, type IncomingHeaderRow } from "./header";

const STATUS_SET: ReadonlySet<string> = new Set(["NEW", "CHECKED", "APPROVED", "PAID", "REJECTED"]);
export { INCOMING_HEADER_SELECT, type IncomingHeaderRow };

export interface IncomingListResult {
  rows: IncomingHeaderRow[];
  total: number;
  limit: number;
  offset: number;
  nextCursor?: string | null;
}

function dayRange(from: string | undefined, to: string | undefined): Prisma.DateTimeFilter | undefined {
  if (!from && !to) return undefined;
  const f = from ? from.split("-").map(Number) : null;
  const t = to ? to.split("-").map(Number) : null;
  return {
    ...(f ? { gte: berlinMidnight(f[0], f[1], f[2]) } : {}),
    ...(t ? { lte: berlinDayEnd(new Date(Date.UTC(t[0], t[1] - 1, t[2]))) } : {}),
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DUE_SOON_DAYS = 7;

/** Bedingung fuer "bald faellig" (inkl. ueberfaellig) bzw. "ueberfaellig": nur offene Stati und noch nicht bezahlt, wirksame Faelligkeit. */
async function dueWhere(orgId: string, kind: "DUE_SOON" | "OVERDUE", now: Date): Promise<Prisma.IncomingInvoiceWhereInput> {
  const today = berlinCalendarDay(now);
  const soon = new Date(today.getTime() + DUE_SOON_DAYS * DAY_MS);
  return {
    ...(await unpaidWhere(orgId, kind === "OVERDUE" ? today : soon)),
    status: { in: [...INCOMING_OPEN_STATUSES] },
    dueAt: kind === "OVERDUE" ? { not: null, lt: today } : { not: null, lte: soon },
  };
}

/** JSON-Rumpf der Kopfdaten von Hand: Suchtexte, die schon hierin vorkommen, treffen sonst jeden Beleg von Hand. */
const MANUAL_JSON_FRAME =
  '{"supplierName":"","number":"","issueDate":"","grossCents":0,"currency":"EUR","dueDate":"","supplierVatId":"","netCents":0,"taxCents":0,"taxes":[{"rateBasisPoints":0,"netCents":0,"taxCents":0}],"iban":"","ibanConfirmed":false,"ibanConfirmed":true}'.toLowerCase();

/**
 * Suche der Belegliste: Lieferant (Datei, von Hand, zugeordneter Kontakt), Belegnummer, USt-IdNr. und Dateiname.
 * Leerer Text = keine Bedingung.
 */
export async function incomingSearchWhere(orgId: string, q: string): Promise<Prisma.IncomingInvoiceWhereInput> {
  const term = q.trim();
  if (term === "") return {};
  const json = JSON.stringify(term).slice(1, -1);
  const manual = MANUAL_JSON_FRAME.includes(term.toLowerCase())
    ? [{ manualJson: ciContains(`"supplierName":"${json}`) }, { manualJson: ciContains(`"number":"${json}`) }]
    : [{ manualJson: ciContains(json) }];
  // Der Kontaktname steht nur dann in der Liste, wenn der Beleg selbst keinen Lieferanten nennt; nur diese Kontakte zaehlen.
  const contactRows = await dbInternal.incomingInvoice.groupBy({ by: ["supplierContactId"], where: { orgId, supplierName: null, supplierContactId: { not: null } } });
  const shown = new Set(contactRows.map((r) => r.supplierContactId));
  const contacts =
    shown.size === 0 ? [] : (await dbInternal.customer.findMany({ where: { orgId, name: ciContains(term) }, select: { id: true } })).filter((c) => shown.has(c.id));
  return {
    OR: [
      { supplierName: ciContains(term) },
      { supplierVatId: ciContains(term) },
      { number: ciContains(term) },
      { originalFileName: ciContains(term) },
      ...manual,
      ...(contacts.length > 0 ? [{ supplierName: null, supplierContactId: { in: contacts.map((c) => c.id) } }] : []),
    ],
  };
}

/** `extra`: zusaetzliche Bedingung der Oberflaeche (Suche), nicht Teil der API-Filter. */
export async function listIncomingInvoices(orgId: string, rawFilter: unknown, now: Date = new Date(), extra: Prisma.IncomingInvoiceWhereInput = {}): Promise<IncomingListResult> {
  const filter = incomingListQuerySchema.parse(rawFilter ?? {});
  const sync = resolveSyncWindow(rawFilter, filter);
  const received = dayRange(filter.receivedFrom, filter.receivedTo);
  const where: Prisma.IncomingInvoiceWhereInput = {
    orgId,
    ...(filter.status ? { status: filter.status } : {}),
    ...(filter.validationStatus ? { validationStatus: filter.validationStatus } : {}),
    ...(filter.kind ? { kind: filter.kind } : {}),
    ...(filter.docType ? { docType: filter.docType } : {}),
    ...(received ? { receivedAt: received } : {}),
    ...(filter.supplierContactId ? { supplierContactId: filter.supplierContactId } : {}),
    AND: [extra, ...(filter.due ? [await dueWhere(orgId, filter.due, now)] : [])],
    ...(filter.supplier ? { OR: [{ supplierName: ciContains(filter.supplier) }, { supplierVatId: ciContains(filter.supplier) }] } : {}),
  };
  const windowWhere: Prisma.IncomingInvoiceWhereInput = sync ? { AND: [where, syncWhere({ since: sync.since, after: null })] } : where;
  const pageWhere: Prisma.IncomingInvoiceWhereInput = sync && sync.after ? { AND: [where, syncWhere(sync)] } : windowWhere;
  const orderBy: Prisma.IncomingInvoiceOrderByWithRelationInput[] = sync ? [...SYNC_ORDER_BY] : [{ receivedAt: "desc" }, { id: "desc" }];
  const [total, rows] = await Promise.all([
    dbInternal.incomingInvoice.count({ where: windowWhere }),
    dbInternal.incomingInvoice.findMany({
      where: pageWhere,
      select: INCOMING_HEADER_SELECT,
      orderBy,
      take: filter.limit,
      ...(sync ? {} : { skip: filter.offset }),
    }),
  ]);
  return { rows, total, limit: filter.limit, offset: filter.offset, ...(sync ? { nextCursor: nextSyncCursor(rows, filter.limit) } : {}) };
}

// ── Detail ───────────────────────────────────────────────────────────────────────

const findingSchema = z.object({ ruleId: z.string(), level: z.string(), location: z.string(), text: z.string() });
export type IncomingFinding = z.infer<typeof findingSchema>;

export interface IncomingValidationHead {
  id: string;
  at: Date;
  engine: string;
  artefactVersion: string;
  result: string;
  reason: string | null;
  formatErrors: number;
  ruleErrors: number;
  warnings: number;
  durationMs: number;
}

export interface IncomingValidationDetail extends IncomingValidationHead {
  /** Formatfehler (Schema), Geschaeftsregelfehler, Hinweise/Warnungen. */
  findings: { format: IncomingFinding[]; rules: IncomingFinding[]; notes: IncomingFinding[] };
}

export interface IncomingWorkflowState {
  status: string;
  checkedAt: Date | null;
  checkedBy: string | null;
  approvedAt: Date | null;
  approvedBy: string | null;
  rejectedAt: Date | null;
  rejectedBy: string | null;
  rejectReason: string | null;
  paidMarkedAt: Date | null;
  dueAt: Date | null;
}

export interface IncomingDetail {
  header: IncomingHeaderRow;
  view: IncomingView;
  validation: IncomingValidationDetail | null;
  validations: IncomingValidationHead[];
  /** Bearbeitungsstand ohne Zahlungsvermerk. */
  workflow: IncomingWorkflowState;
  allowedActions: IncomingAction[];
  /** Herkunft bei Kanal MAILBOX (ohne Betreff und Absenderadresse). */
  mailSource: { internalDate: Date | null; fetchedAt: Date; senderDomain: string | null } | null;
  /** Interne Notiz (nur Detail, nie in Listen oder Exporten). */
  internalNote: string | null;
  /** Zahlungsvermerk (Detail; auch in REST und MCP, nie in Listen oder Exporten). */
  paidNote: string | null;
  supplierContact: { id: string; name: string; customerNumber: string | null } | null;
  manual: IncomingManual | null;
  suggestions: SupplierSuggestion[];
  skonto: { terms: SkontoTerm[]; schedule: ReturnType<typeof skontoSchedule>; freeText: string | null };
  payment: PaymentInstruction | null;
  ibanWarning: IbanWarning | null;
  history: IncomingHistoryEntry[];
}

const VALIDATION_HEAD_SELECT = {
  id: true,
  at: true,
  engine: true,
  artefactVersion: true,
  result: true,
  reason: true,
  formatErrors: true,
  ruleErrors: true,
  warnings: true,
  durationMs: true,
} as const satisfies Prisma.IncomingInvoiceValidationSelect;

export function hintCodesOf(hintsJson: string): string[] {
  try {
    const v: unknown = JSON.parse(hintsJson);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function pickHead(v: IncomingValidationHead): IncomingValidationHead {
  const { id, at, engine, artefactVersion, result, reason, formatErrors, ruleErrors, warnings, durationMs } = v;
  return { id, at, engine, artefactVersion, result, reason, formatErrors, ruleErrors, warnings, durationMs };
}

function groupFindings(json: string): IncomingValidationDetail["findings"] {
  const out: IncomingValidationDetail["findings"] = { format: [], rules: [], notes: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return out;
  }
  const parsed = z.array(findingSchema).safeParse(raw);
  if (!parsed.success) return out;
  for (const f of parsed.data) (f.level === "FORMAT" ? out.format : f.level === "ERROR" ? out.rules : out.notes).push(f);
  return out;
}

export function hasInvoiceXml(row: { kind: string; originalMime: string; xmlPath: string | null }): boolean {
  return row.kind !== "OTHER" && (row.xmlPath !== null || row.originalMime === "application/xml");
}

/** Geparste E-Rechnung eines Belegs (Hash-Pruefung der archivierten Datei vor dem Lesen); null bei unlesbarer Datei. */
export async function readParsedIncoming(orgId: string, id: string): Promise<ParsedIncomingInvoice | null> {
  // Hash-Pruefung der archivierten Datei vor dem Lesen (Abweichung: Pflicht-Alarm, keine Ausgabe).
  const file = await getIncomingFile(orgId, id, "xml");
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(file.bytes);
    return parsedIncomingInvoiceSchema.parse(parseIncomingXml(text));
  } catch (e) {
    if (e instanceof IncomingFormatError || e instanceof TypeError || e instanceof z.ZodError) return null;
    throw e;
  }
}

export async function getIncomingInvoiceDetail(
  orgId: string,
  id: string,
  opts: Pick<IncomingViewOptions, "ibanMode" | "maxLines">,
  now: Date = new Date(),
): Promise<IncomingDetail> {
  const found =
    id.length <= 64
      ? await dbInternal.incomingInvoice.findFirst({ where: { id, orgId }, select: { ...INCOMING_HEADER_SELECT, internalNote: true, paidNote: true } })
      : null;
  if (!found) throw new NotFoundError("Eingangsrechnung nicht gefunden.");
  const { internalNote, paidNote, ...header } = found;
  const [org, parsed, latest, validations, history, mailRow] = await Promise.all([
    dbInternal.organization.findUnique({ where: { id: orgId }, select: { vatId: true } }),
    hasInvoiceXml(header) ? readParsedIncoming(orgId, id) : Promise.resolve(null),
    dbInternal.incomingInvoiceValidation.findFirst({
      where: { incomingInvoiceId: id },
      orderBy: [{ at: "desc" }, { id: "desc" }],
      select: { ...VALIDATION_HEAD_SELECT, findingsJson: true },
    }),
    dbInternal.incomingInvoiceValidation.findMany({
      where: { incomingInvoiceId: id },
      orderBy: [{ at: "desc" }, { id: "desc" }],
      take: 50,
      select: VALIDATION_HEAD_SELECT,
    }),
    incomingHistory(orgId, id),
    header.channel === "MAILBOX"
      ? dbInternal.inboundMailAttachment.findFirst({ where: { incomingInvoiceId: id, orgId }, select: { message: { select: { internalDate: true, fetchedAt: true, senderDomain: true } } } })
      : Promise.resolve(null),
  ]);
  const view = buildIncomingView({ ...header, docType: asDocType(header.docType), hintCodes: hintCodesOf(header.hintsJson) }, parsed, { ...opts, ownVatId: org?.vatId ?? null });
  const validation: IncomingValidationDetail | null = latest
    ? { ...pickHead(latest), findings: groupFindings(latest.findingsJson) }
    : null;

  const manual = parseManual(header.manualJson);
  const todayBerlin = berlinDateKey(now);
  const skontoTerms = parseSkontoTerms(parsed?.payment.terms ?? null);
  const issueDay = parsed?.issueDate ?? manual?.issueDate ?? null;
  const schedule = skontoSchedule(skontoTerms.terms, issueDay, header.payableCents);

  let payment: PaymentInstruction | null = null;
  let currentIban: string | null = null;
  if (parsed || manual?.iban !== undefined) {
    const full = buildPaymentInstruction({
      currency: header.currency ?? manual?.currency ?? null,
      payableCents: header.payableCents ?? manual?.grossCents ?? null,
      typeCode: header.typeCode,
      docType: header.docType,
      means: parsed?.payment.means ?? [],
      remittance: parsed?.payment.remittance ?? null,
      number: header.number ?? manual?.number ?? null,
      sellerName: parsed?.seller.name ?? manual?.supplierName ?? null,
      payeeName: parsed?.payee?.name ?? null,
      manualIban: manual?.iban !== undefined ? { iban: manual.iban, confirmed: manual.ibanConfirmed } : null,
      skonto: schedule,
      todayBerlin,
    });
    currentIban = full.iban;
    // REST und MCP: IBAN maskiert, keine GiroCodes (die Payload enthaelt die volle IBAN).
    payment = opts.ibanMode === "masked" ? { ...full, iban: full.iban === null ? null : maskIban(full.iban), girocodes: [] } : full;
  }

  const editable = EDITABLE_STATUSES.includes(header.status);
  const [previous, contact, suggestions] = await Promise.all([
    currentIban !== null ? previousSupplierIban(orgId, withManualSupplier(header, header.manualJson)) : Promise.resolve(null),
    header.supplierContactId !== null
      ? dbInternal.customer.findFirst({ where: { id: header.supplierContactId, orgId }, select: { id: true, name: true, customerNumber: true } })
      : Promise.resolve(null),
    header.supplierContactId === null && editable ? suggestContactsForDocument(orgId, id) : Promise.resolve([]),
  ]);
  const warn = ibanWarning(currentIban, previous);
  const ibanOut: IbanWarning | null =
    warn && warn.previous && opts.ibanMode === "masked" ? { ...warn, previous: { ...warn.previous, iban: maskIban(warn.previous.iban) } } : warn;

  return {
    header,
    view,
    validation,
    validations,
    workflow: {
      status: header.status,
      checkedAt: header.checkedAt,
      checkedBy: header.checkedBy,
      approvedAt: header.approvedAt,
      approvedBy: header.approvedBy,
      rejectedAt: header.rejectedAt,
      rejectedBy: header.rejectedBy,
      rejectReason: header.rejectReason,
      paidMarkedAt: header.paidMarkedAt,
      dueAt: header.dueAt,
    },
    mailSource: mailRow?.message ?? null,
    allowedActions: STATUS_SET.has(header.status) ? allowedActions(header.status as IncomingStatus) : [],
    internalNote,
    paidNote,
    supplierContact: contact,
    manual,
    suggestions,
    skonto: { terms: skontoTerms.terms, schedule, freeText: skontoTerms.freeText },
    payment,
    ibanWarning: ibanOut,
    history,
  };
}

/** Anzahl je Bearbeitungsstatus fuer die Reiter, dazu `DUE_SOON` (offen, faellig bis heute + 7 Tage, inkl. ueberfaellig). */
export async function countIncomingByStatus(orgId: string, now: Date = new Date(), extra: Prisma.IncomingInvoiceWhereInput = {}): Promise<Record<string, number>> {
  const due = await dueWhere(orgId, "DUE_SOON", now);
  const [groups, dueSoon] = await Promise.all([
    dbInternal.incomingInvoice.groupBy({ by: ["status"], where: { orgId, AND: [extra] }, _count: { _all: true } }),
    dbInternal.incomingInvoice.count({ where: { orgId, AND: [extra, due] } }),
  ]);
  const out: Record<string, number> = { DUE_SOON: dueSoon };
  for (const g of groups) out[g.status] = g._count._all;
  return out;
}

/** Anzahl je Pruefstatus fuer die Reiter der Oberflaeche (nur die eigene Organisation). */
export async function countIncomingByValidationStatus(orgId: string, extra: Prisma.IncomingInvoiceWhereInput = {}): Promise<Record<string, number>> {
  const groups = await dbInternal.incomingInvoice.groupBy({ by: ["validationStatus"], where: { orgId, AND: [extra] }, _count: { _all: true } });
  const out: Record<string, number> = {};
  for (const g of groups) out[g.validationStatus] = g._count._all;
  return out;
}
