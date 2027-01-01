/**
 * Zuordnung zu einem Kontakt, interne Notiz und Kopfdaten von Hand (nur wenn die Datei keine
 * liefert). Die Originaldatei und die Kopffelder aus der Datei bleiben unveraendert.
 * Der Notiztext steht nie im Aenderungsprotokoll, nur Pruefsumme und Laenge.
 */
import { dbInternal } from "@/lib/db";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { NOTE_HMAC_PURPOSE, purposeHmacHex } from "@/lib/crypto/secrets";
import { appendChangeLog } from "@/domain/audit";
import { NotFoundError } from "@/domain/errors";
import { assertAssignable } from "@/domain/cost-center/manage";
import { assertProjectAssignable } from "@/domain/project/manage";
import { incomingManualSchema, incomingPatchSchema, type IncomingManual } from "@/schemas/incoming";
import { extractionSuggestionSchema, type ExtractionSuggestion } from "@/schemas/extraction";
import { asDocType, docTypeFromTypeCode, type DocType } from "./doc-type";
import { INCOMING_BOOKED_TEXT, IncomingWorkflowError } from "./errors";
import { INCOMING_HEADER_SELECT, type IncomingHeaderRow } from "./header";
import { numberRequired } from "./number-rule";

export const EDITABLE_STATUSES: readonly string[] = ["NEW", "CHECKED"];

/** Kopfdaten von Hand sind nur erlaubt, wenn aus der Datei weder Nummer noch Betrag gelesen wurde. */
export function manualAllowed(row: { kind: string; number: string | null; payableCents: number | null }): boolean {
  return row.kind === "OTHER" || (row.number === null && row.payableCents === null);
}

export function parseManual(json: string | null): IncomingManual | null {
  if (json === null) return null;
  try {
    const r = incomingManualSchema.safeParse(JSON.parse(json));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** Pflichtangaben und Summenprobe der Kopfdaten von Hand (Cent exakt, keine Rundung). */
export function validateManualHeader(manual: IncomingManual, docType: DocType): void {
  if (manual.number === undefined && numberRequired(docType, manual.grossCents, manual.currency)) {
    throw new IncomingWorkflowError("Bei Gutschriften und Rechnungen über 250 EUR ist die Belegnummer Pflicht.", "NUMBER_REQUIRED");
  }
  const bad = (): never => {
    throw new IncomingWorkflowError("Netto, Steuer und Brutto gehen nicht auf.", "MANUAL_SUM_MISMATCH");
  };
  const { netCents: net, taxCents: tax, grossCents: gross, taxes } = manual;
  if (net !== undefined && tax !== undefined && net + tax !== gross) bad();
  if (net !== undefined && tax === undefined && net > gross) bad();
  if (tax !== undefined && net === undefined && tax > gross) bad();
  if (taxes !== undefined && taxes.length > 0) {
    const sumNet = taxes.reduce((a, x) => a + x.netCents, 0);
    const sumTax = taxes.reduce((a, x) => a + x.taxCents, 0);
    if (sumNet + sumTax !== gross) bad();
    if (net !== undefined && sumNet !== net) bad();
    if (tax !== undefined && sumTax !== tax) bad();
  }
}

const normId = (v: string): string => v.toUpperCase().replace(/[\s.-]+/g, "");

/** Felder, deren gespeicherter Wert dem Vorschlag gleicht (nur Auswertung, nichts wird uebernommen). */
function acceptedFields(manual: IncomingManual, docType: DocType, sug: ExtractionSuggestion): string[] {
  const out: string[] = [];
  const same = <T>(name: string, mine: T | undefined, theirs: T | null, eq: (a: T, b: T) => boolean = (a, b) => a === b): void => {
    if (mine !== undefined && theirs !== null && eq(mine, theirs)) out.push(name);
  };
  same("supplierName", manual.supplierName, sug.supplierName);
  same("supplierVatId", manual.supplierVatId, sug.supplierVatId, (a, b) => normId(a) === normId(b));
  same("number", manual.number, sug.number);
  same("issueDate", manual.issueDate, sug.issueDate);
  same("dueDate", manual.dueDate, sug.dueDate);
  same("currency", manual.currency, sug.currency);
  same("grossCents", manual.grossCents, sug.grossCents);
  same("netCents", manual.netCents, sug.netCents);
  same("taxCents", manual.taxCents, sug.taxCents);
  if (manual.taxes !== undefined && sug.taxes.length > 0 && JSON.stringify(manual.taxes) === JSON.stringify(sug.taxes)) out.push("taxes");
  same("iban", manual.iban, sug.iban, (a, b) => normId(a) === normId(b));
  same("docType", docType, sug.docType);
  return out;
}

const ACCEPTED_ORDER = ["supplierName", "supplierVatId", "number", "issueDate", "dueDate", "currency", "grossCents", "netCents", "taxCents", "taxes", "iban", "docType"];

function parseSuggestion(json: string | null): ExtractionSuggestion | null {
  if (json === null) return null;
  try {
    const r = extractionSuggestionSchema.safeParse(JSON.parse(json));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

const isoToDate = (v: string): Date => new Date(`${v}T00:00:00.000Z`);

export async function updateIncomingInvoice(orgId: string, id: string, raw: unknown, actor: string, now: Date = new Date()): Promise<IncomingHeaderRow> {
  const input = incomingPatchSchema.parse(raw);
  const row =
    id.length <= 64
      ? await dbInternal.incomingInvoice.findFirst({
          where: { id, orgId },
          select: { status: true, kind: true, docType: true, typeCode: true, number: true, payableCents: true, dueDate: true, supplierContactId: true, internalNote: true, costCenterId: true, projectId: true, manualJson: true, bookedEntryId: true, fxRateMicros: true },
        })
      : null;
  if (!row) throw new NotFoundError("Eingangsrechnung nicht gefunden.");
  const editable = EDITABLE_STATUSES.includes(row.status);
  // Gebuchter Beleg: Kopfdaten, Belegtyp und Lieferanten-Zuordnung (Kreditor-Snapshot der Buchung) erst nach Storno der Buchung.
  const assertNotBooked = (): void => {
    if (row.bookedEntryId !== null) throw new IncomingWorkflowError(INCOMING_BOOKED_TEXT, "INCOMING_BOOKED");
  };

  const data: { docType?: string; supplierContactId?: string | null; internalNote?: string | null; costCenterId?: string | null; projectId?: string | null; manualJson?: string | null; dueAt?: Date | null; fxCurrency?: null; fxRateMicros?: null; fxRateDate?: null; fxRateSource?: null } = {};
  const diff: Record<string, unknown> = {};

  if (input.docType !== undefined && input.docType !== row.docType) {
    assertNotBooked();
    if (!editable) throw new IncomingWorkflowError("Der Belegtyp ist in diesem Status gesperrt.", "STATUS_LOCKED");
    if ((row.kind === "EINVOICE" || row.kind === "HYBRID") && input.docType !== docTypeFromTypeCode(row.typeCode)) {
      throw new IncomingWorkflowError("Bei einer E-Rechnung folgt der Belegtyp aus der Datei.", "DOC_TYPE_FROM_FILE");
    }
    data.docType = input.docType;
    diff.docType = { from: row.docType, to: input.docType };
  }

  if (input.supplierContactId !== undefined && input.supplierContactId !== row.supplierContactId) {
    assertNotBooked();
    if (!editable) throw new IncomingWorkflowError("Die Zuordnung ist in diesem Status gesperrt.", "STATUS_LOCKED");
    if (input.supplierContactId !== null) {
      const c = await dbInternal.customer.findFirst({ where: { id: input.supplierContactId, orgId, isArchived: false }, select: { id: true } });
      if (!c) throw new IncomingWorkflowError("Kontakt nicht gefunden.", "CONTACT_NOT_FOUND");
    }
    data.supplierContactId = input.supplierContactId;
    diff.supplierContactId = { from: row.supplierContactId, to: input.supplierContactId };
  }

  if (input.internalNote !== undefined) {
    const t = (input.internalNote ?? "").trim();
    const next = t === "" ? null : t;
    if (next !== row.internalNote) {
      data.internalNote = next;
      diff.internalNote = { hmac: next === null ? null : purposeHmacHex(NOTE_HMAC_PURPOSE, next), length: next === null ? 0 : next.length };
    }
  }

  // Rein intern: auch nach der Buchung und in jedem Status aenderbar; Buchung und Datei bleiben unberuehrt.
  if (input.costCenterId !== undefined && input.costCenterId !== row.costCenterId) {
    if (input.costCenterId !== null) await assertAssignable(dbInternal, orgId, input.costCenterId);
    data.costCenterId = input.costCenterId;
    diff.costCenterId = { from: row.costCenterId, to: input.costCenterId };
  }
  if (input.projectId !== undefined && input.projectId !== row.projectId) {
    if (input.projectId !== null) await assertProjectAssignable(dbInternal, orgId, input.projectId);
    data.projectId = input.projectId;
    diff.projectId = { from: row.projectId, to: input.projectId };
  }

  if (input.manual !== undefined) {
    const nextJson = input.manual === null ? null : JSON.stringify(input.manual);
    if (nextJson !== row.manualJson) {
      assertNotBooked();
      if (!editable) throw new IncomingWorkflowError("Die Kopfdaten sind in diesem Status gesperrt.", "STATUS_LOCKED");
      if (input.manual !== null && !manualAllowed(row)) {
        throw new IncomingWorkflowError("Die Datei enthält bereits Kopfdaten; sie können nicht von Hand erfasst werden.", "MANUAL_NOT_ALLOWED");
      }
      data.manualJson = nextJson;
      if (row.dueDate === null) data.dueAt = input.manual?.dueDate ? isoToDate(input.manual.dueDate) : null;
      const before = parseManual(row.manualJson);
      diff.manual = { from: before, to: input.manual };
      // Der Kurs einer Fremdwaehrung gehoert zu Waehrung und Belegdatum: aendert sich eines davon, ist er neu zu bestaetigen.
      if (row.fxRateMicros !== null && (before?.currency !== input.manual?.currency || before?.issueDate !== input.manual?.issueDate)) {
        Object.assign(data, { fxCurrency: null, fxRateMicros: null, fxRateDate: null, fxRateSource: null });
        diff.fxRateMicros = { from: row.fxRateMicros, to: null };
      }
    }
  }

  const docType = input.docType ?? asDocType(row.docType);
  const effectiveManual = input.manual !== undefined ? input.manual : parseManual(row.manualJson);
  if (effectiveManual !== null && (diff.manual !== undefined || diff.docType !== undefined)) validateManualHeader(effectiveManual, docType);

  if (input.extractionId !== undefined) {
    const ex = await dbInternal.incomingExtraction.findFirst({
      where: { id: input.extractionId, orgId, incomingInvoiceId: id },
      select: { id: true, source: true, suggestionJson: true },
    });
    if (!ex) throw new IncomingWorkflowError("Das Ausleseergebnis gehört nicht zu dieser Rechnung.", "EXTRACTION_NOT_FOUND");
    if ((diff.manual !== undefined || diff.docType !== undefined) && effectiveManual !== null) {
      // Der Vorschlag in der Maske ist je Feld aus mehreren Ergebnissen zusammengesetzt (E-Rechnung > KI > PDF-Text):
      // ausgewertet werden das angegebene und das neueste brauchbare Ergebnis je Quelle.
      const others = await dbInternal.incomingExtraction.findMany({
        where: { orgId, incomingInvoiceId: id, id: { not: ex.id }, status: { in: ["OK", "IMPLAUSIBLE"] }, suggestionJson: { not: null } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 20,
        select: { id: true, source: true, suggestionJson: true },
      });
      const newestPerSource = new Map<string, (typeof others)[number]>();
      for (const o of others) if (o.source !== ex.source && !newestPerSource.has(o.source)) newestPerSource.set(o.source, o);
      const accepted = new Set<string>();
      const contributing: string[] = [];
      for (const e of [ex, ...newestPerSource.values()]) {
        const sug = parseSuggestion(e.suggestionJson);
        const fields = sug === null ? [] : acceptedFields(effectiveManual, docType, sug);
        for (const f of fields) accepted.add(f);
        if (fields.length > 0 && e.id !== ex.id) contributing.push(e.id);
      }
      diff.suggestion = {
        extractionId: ex.id,
        source: ex.source,
        acceptedFields: ACCEPTED_ORDER.filter((f) => accepted.has(f)),
        ...(contributing.length > 0 ? { alsoFromExtractionIds: contributing } : {}),
      };
    }
  }

  if (Object.keys(diff).length === 0) {
    return dbInternal.incomingInvoice.findFirstOrThrow({ where: { id, orgId }, select: INCOMING_HEADER_SELECT });
  }

  const headerChange = diff.docType !== undefined || diff.supplierContactId !== undefined || diff.manual !== undefined;
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      // Kopfaenderung nur, solange ungebucht (die Buchung sperrt die Zeile; ein paralleles Buchen gewinnt hier).
      const res = await tx.incomingInvoice.updateMany({
        where: { id, orgId, status: row.status, supplierContactId: row.supplierContactId, ...(headerChange ? { bookedEntryId: null } : {}) },
        data,
      });
      if (res.count !== 1) {
        const cur = headerChange ? await tx.incomingInvoice.findFirst({ where: { id, orgId }, select: { bookedEntryId: true } }) : null;
        if (cur && cur.bookedEntryId !== null) throw new IncomingWorkflowError(INCOMING_BOOKED_TEXT, "INCOMING_BOOKED");
        throw new IncomingWorkflowError("Die Rechnung wurde zwischenzeitlich geändert.", "STATUS_CONFLICT");
      }
      await appendChangeLog(tx, { orgId, entity: "INCOMING_INVOICE", entityId: id, action: "UPDATE", actor, at: now, diff });
      return tx.incomingInvoice.findFirstOrThrow({ where: { id, orgId }, select: INCOMING_HEADER_SELECT });
    }),
  );
}
