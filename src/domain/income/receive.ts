/**
 * Annahme einer fremden Ausgangsrechnung: Datei erkennen, unveraendert im Archiv ablegen (wie Eingangsbelege, eigenes
 * Verzeichnis), Kopfdaten auslesen und als Entwurf „Zu prüfen“ vorbelegen. Es entsteht nie eine Buchung.
 */
import { dbInternal } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { rateLimit } from "@/lib/rate-limit";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { describeError } from "@/lib/safe-error";
import { berlinYear } from "@/lib/berlin-time";
import { normalizeVatId } from "@/lib/vat-id";
import { readArchiveFile, sha256Hex, writeArchiveFile } from "@/lib/archive/storage";
import { appendChangeLog } from "@/domain/audit";
import { berlinDayOfIso } from "@/domain/accounting/incoming/read";
import { ArchiveTamperedError, NotFoundError } from "@/domain/errors";
import { sanitizeFileName } from "@/domain/import/types";
import { IncomingFormatError } from "@/domain/incoming/errors";
import { INCOMING_RECEIVE_PER_MINUTE, MAX_INCOMING_BYTES } from "@/domain/incoming/limits";
import { classifyReceipt, forgetTimeouts, normalizeName, type ClassifiedReceipt } from "@/domain/incoming/receive";
import { loadOwnContext } from "@/domain/incoming/extract/run";
import { buildIncomingView } from "@/domain/incoming/view";
import type { IncomingView } from "@/schemas/incoming";
import { onIncomeArchiveTampered } from "@/domain/notifications/hooks";
import { IncomeError } from "./errors";
import { emptySuggestion, extractIncomeFile, type IncomeExtractContext, type IncomeSuggestion } from "./extract";
import { categoryFor, INCOME_ENTITY, numberKeyOf } from "./types";

export type IncomeChannel = "UPLOAD" | "FORM" | "API";

export interface ReceiveIncomeResult {
  id: string;
  number: string | null;
  buyerName: string | null;
  grossCents: number;
}

async function extractContext(orgId: string, receivedAt: Date): Promise<IncomeExtractContext> {
  const [ctx, org] = await Promise.all([
    loadOwnContext(orgId, receivedAt),
    dbInternal.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true } }),
  ]);
  return { ...ctx, smallBusiness: org?.smallBusiness === true };
}

async function tryExtract(orgId: string, bytes: Buffer, cls: Pick<ClassifiedReceipt, "mime" | "parsed">, now: Date): Promise<IncomeSuggestion> {
  try {
    return (await extractIncomeFile(bytes, cls, await extractContext(orgId, now))) ?? emptySuggestion(["NO_TEXT"]);
  } catch (e) {
    console.error("Einnahme: Auslesen fehlgeschlagen", describeError(e));
    return emptySuggestion(["NO_TEXT"]);
  }
}

/** Vorhandener Kunde zum Kaeufer: USt-IdNr., sonst eindeutiger Name. */
export async function matchCustomer(orgId: string, buyer: { name: string | null; vatId: string | null }): Promise<string | null> {
  const name = normalizeName(buyer.name);
  const vat = buyer.vatId === null ? null : normalizeVatId(buyer.vatId);
  if (name === null && vat === null) return null;
  const rows = await dbInternal.customer.findMany({ where: { orgId, isArchived: false }, select: { id: true, name: true, vatId: true }, orderBy: { id: "asc" } });
  if (vat !== null) {
    const hits = rows.filter((r) => r.vatId !== null && normalizeVatId(r.vatId) === vat);
    if (hits.length === 1) return hits[0]!.id;
  }
  const hits = name === null ? [] : rows.filter((r) => normalizeName(r.name) === name);
  return hits.length === 1 ? hits[0]!.id : null;
}

const day = (v: string | null): Date | null => (v === null ? null : berlinDayOfIso(v));

/** Vorschlag als Felder des Entwurfs. Betraege in Fremdwaehrung werden nie uebernommen. */
async function draftFields(orgId: string, s: IncomeSuggestion) {
  const euro = s.currency === null || s.currency === "EUR";
  const scheme = s.taxScheme;
  const lines = euro ? s.lines.map((l, i) => ({ position: i + 1, taxCategory: categoryFor(scheme ?? "REGULAR", l.taxRate), taxRate: l.taxRate, netCents: l.netCents, taxCents: l.taxCents })) : [];
  const netCents = lines.reduce((a, l) => a + l.netCents, 0);
  const taxCents = lines.reduce((a, l) => a + l.taxCents, 0);
  const correctsKey = s.kind === "CREDIT_NOTE" ? numberKeyOf(s.correctsNumber) : null;
  const corrects = correctsKey === null ? null : await dbInternal.externalIncome.findFirst({ where: { orgId, numberKey: correctsKey, status: "CONFIRMED", kind: "INVOICE" }, select: { id: true } });
  return {
    data: {
      kind: s.kind,
      number: s.number,
      numberKey: numberKeyOf(s.number),
      issueDate: day(s.issueDate),
      deliveryDate: day(s.deliveryDate),
      deliveryEnd: s.deliveryDate !== null && s.deliveryEnd !== null && s.deliveryEnd >= s.deliveryDate ? day(s.deliveryEnd) : null,
      dueDate: s.issueDate !== null && s.dueDate !== null && s.dueDate < s.issueDate ? null : day(s.dueDate),
      customerId: await matchCustomer(orgId, s.buyer),
      buyerName: s.buyer.name,
      buyerVatId: s.buyer.vatId,
      taxScheme: scheme,
      netCents,
      taxCents,
      grossCents: netCents + taxCents,
      correctsId: corrects?.id ?? null,
      suggestionJson: JSON.stringify(s),
    },
    lines,
  };
}

/** Datei annehmen. Dieselbe Datei gibt es je Firma nur einmal; war sie verworfen, wird sie wieder zum Entwurf. */
export async function receiveIncomeFile(orgId: string, bytes: Uint8Array, opts: { fileName: string; channel: IncomeChannel; actor: string; now?: Date }): Promise<ReceiveIncomeResult> {
  if (bytes.byteLength === 0) throw new IncomingFormatError("Die Datei ist leer.", "EMPTY");
  if (bytes.byteLength > MAX_INCOMING_BYTES) throw new IncomingFormatError("Die Datei ist zu gross (maximal 15 MB).", "TOO_LARGE");
  rateLimit(`income-receive:${orgId}`, { limit: INCOMING_RECEIVE_PER_MINUTE, windowMs: 60_000 });
  const now = opts.now ?? new Date();
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sha256 = sha256Hex(buf);
  const byHash = { orgId_originalSha256: { orgId, originalSha256: sha256 } } as const;
  const existing = await dbInternal.externalIncome.findUnique({ where: byHash, select: { id: true, status: true } });
  if (existing && existing.status !== "DISCARDED") throw new IncomeError("DUPLICATE_FILE", undefined, existing.id);

  const timeoutKey = `income:${orgId}:${sha256}`;
  const cls = await classifyReceipt(bytes, timeoutKey);
  const originalPath = `income/${orgId}/${berlinYear(now)}/${sha256}.${cls.ext}`;
  if (!existing) await writeArchiveFile(originalPath, buf);
  const suggestion = await tryExtract(orgId, buf, cls, now);
  const { data, lines } = await draftFields(orgId, suggestion);

  try {
    const id = await withChangeLogRetry(() =>
      dbInternal.$transaction(async (tx) => {
        let incomeId: string;
        if (existing) {
          incomeId = existing.id;
          const res = await tx.externalIncome.updateMany({ where: { id: incomeId, orgId, status: "DISCARDED" }, data: { ...data, status: "DRAFT" } });
          if (res.count !== 1) throw new IncomeError("DUPLICATE_FILE", undefined, incomeId);
          await tx.externalIncomeLine.deleteMany({ where: { orgId, incomeId } });
        } else {
          const row = await tx.externalIncome.create({
            data: {
              ...data,
              orgId,
              channel: opts.channel,
              originalFileName: sanitizeFileName(opts.fileName) ?? `rechnung.${cls.ext}`,
              originalMime: cls.mime,
              originalSize: buf.byteLength,
              originalSha256: sha256,
              originalPath,
              createdBy: opts.actor,
            },
            select: { id: true },
          });
          incomeId = row.id;
        }
        if (lines.length > 0) await tx.externalIncomeLine.createMany({ data: lines.map((l) => ({ ...l, orgId, incomeId })) });
        await appendChangeLog(tx, {
          orgId,
          entity: INCOME_ENTITY,
          entityId: incomeId,
          action: existing ? "RESTORE" : "RECEIVE",
          actor: opts.actor,
          at: now,
          diff: { sha256, size: buf.byteLength, channel: opts.channel, source: suggestion.source },
        });
        return incomeId;
      }),
    );
    forgetTimeouts(timeoutKey);
    return { id, number: data.number, buyerName: data.buyerName, grossCents: data.grossCents };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const winner = await dbInternal.externalIncome.findUnique({ where: byHash, select: { id: true } });
      if (winner) throw new IncomeError("DUPLICATE_FILE", undefined, winner.id);
    }
    throw e;
  }
}

/** Original aus dem Archiv, vor jeder Ausgabe gegen den gespeicherten SHA-256 geprueft. */
export async function getIncomeFile(orgId: string, id: string): Promise<{ bytes: Buffer; mime: string; fileName: string }> {
  const row = await dbInternal.externalIncome.findFirst({ where: { id, orgId }, select: { id: true, originalPath: true, originalSha256: true, originalMime: true, originalFileName: true } });
  if (!row) throw new NotFoundError("Einnahme nicht gefunden.");
  if (row.originalPath === null || row.originalSha256 === null) throw new NotFoundError("Zu dieser Einnahme gibt es keine Datei.");
  const bytes = await readArchiveFile(row.originalPath);
  if (bytes === null || sha256Hex(bytes) !== row.originalSha256) {
    await onIncomeArchiveTampered(orgId, { incomeId: row.id });
    throw new ArchiveTamperedError(row.id, "ORIGINAL", bytes === null ? "missing" : "hash-mismatch");
  }
  return { bytes, mime: row.originalMime ?? "application/octet-stream", fileName: row.originalFileName ?? "rechnung" };
}

/** Lesefassung einer reinen XML-Rechnung (fuer PDF und Bild gibt es die Vorschau); null, wenn sie sich nicht lesen laesst. */
export async function incomeXmlView(orgId: string, id: string): Promise<IncomingView | null> {
  const file = await getIncomeFile(orgId, id);
  if (file.mime !== "application/xml") return null;
  const cls = await classifyReceipt(file.bytes, `income:${orgId}:${sha256Hex(file.bytes)}`);
  if (cls.parsed === null) return null;
  return buildIncomingView({ kind: cls.kind, isEInvoice: cls.parsed.isEInvoice, syntax: cls.parsed.syntax, profile: null, typeCode: cls.parsed.typeCode, hintCodes: [] }, cls.parsed, { ibanMode: "full" });
}

/** Entwurf erneut auslesen (z. B. wenn der Leser beim Hochladen ausgelastet war); ueberschreibt die Felder des Entwurfs. */
export async function reextractIncome(orgId: string, id: string, actor: string, now: Date = new Date()): Promise<void> {
  const row = await dbInternal.externalIncome.findFirst({ where: { id, orgId }, select: { status: true } });
  if (!row) throw new NotFoundError("Einnahme nicht gefunden.");
  if (row.status !== "DRAFT") throw new IncomeError("STATUS_LOCKED");
  const file = await getIncomeFile(orgId, id);
  const cls = await classifyReceipt(file.bytes, `income:${orgId}:${sha256Hex(file.bytes)}`);
  const suggestion = await tryExtract(orgId, file.bytes, cls, now);
  const { data, lines } = await draftFields(orgId, suggestion);
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      const res = await tx.externalIncome.updateMany({ where: { id, orgId, status: "DRAFT" }, data });
      if (res.count !== 1) throw new IncomeError("STATUS_CONFLICT");
      await tx.externalIncomeLine.deleteMany({ where: { orgId, incomeId: id } });
      if (lines.length > 0) await tx.externalIncomeLine.createMany({ data: lines.map((l) => ({ ...l, orgId, incomeId: id })) });
      await appendChangeLog(tx, { orgId, entity: INCOME_ENTITY, entityId: id, action: "EXTRACT", actor, at: now, diff: { source: suggestion.source } });
    }),
  );
}
