/**
 * Kontierung eines Eingangsbelegs speichern (ersetzt alle Zeilen). Prüfen und Schreiben laufen in EINER Transaktion unter
 * Org-Sperre und Zeilensperre auf die Eingangsrechnung (Sperrreihenfolge Org -> Zeile); der Guard auf dem geschützten
 * Client sperrt Kontierungen gebuchter Belege zusätzlich. Die Steuer je Zeile wird über `computeLineTax` bestimmt und
 * gespeichert. ChangeLog `INCOMING_INVOICE`/`ALLOCATION` mit Zeilenzahl und SHA-256 der Zeilen (ohne Texte).
 */
import { createHash } from "node:crypto";
import { ZodError } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { canonicalize } from "@/domain/changelog";
import { NotFoundError } from "@/domain/errors";
import { AccountingError } from "@/domain/accounting/errors";
import { assertOwnReceiptTaxCode, computeLineTax, incomingTaxCode } from "@/domain/accounting/posting/incoming";
import { assertInputTaxAllowed, smallBusinessOn } from "@/domain/accounting/tax-code/small-business";
import { allocationSaveSchema, type AllocationSaveInput } from "@/schemas/accounting-incoming";
import { allocationBlockers, effectiveHeader, INCOMING_DOC_SELECT, INCOMING_ENTITY, isAccountingEnabled, loadIncomingCategories, usableIncomingCategory } from "./read";

export interface WriteOptions {
  now?: Date;
}

export interface SavedAllocationLine {
  lineNo: number;
  categoryKey: string;
  netCents: number;
  taxCode: string;
  taxCents: number;
  text: string | null;
}

export interface SaveAllocationResult {
  lines: SavedAllocationLine[];
  /** SHA-256 der Zeilen ohne Texte (wie im ChangeLog). */
  sha256: string;
}

const NOT_FOUND = "Eingangsrechnung nicht gefunden.";

/** Zod-Fehler -> VALIDATION mit den festen Schema-Meldungen als Details (nie Eingabeinhalt). */
export function parseOrValidation<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ZodError) throw new AccountingError("VALIDATION", [...new Set(e.issues.map((i) => i.message))]);
    throw e;
  }
}

export function cleanActor(actor: string): string {
  const a = typeof actor === "string" ? actor.trim() : "";
  if (a.length === 0 || a.length > 200) throw new AccountingError("VALIDATION");
  return a;
}

export function resolveNow(opts: WriteOptions): Date {
  const now = opts.now ?? new Date();
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new AccountingError("VALIDATION");
  return now;
}

export function assertIncomingId(id: string): void {
  if (typeof id !== "string" || id.length === 0 || id.length > 64) throw new NotFoundError(NOT_FOUND);
}

/** Prüfsumme der Kontierung: kanonisches JSON der Zeilen ohne Texte. */
export function allocationSha256(lines: readonly Omit<SavedAllocationLine, "text">[]): string {
  const canonical = canonicalize(lines.map((l) => ({ lineNo: l.lineNo, categoryKey: l.categoryKey, netCents: l.netCents, taxCode: l.taxCode, taxCents: l.taxCents })));
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/** Kern innerhalb einer `dbInternal`-Transaktion (auch fuer Buchen und Verknuepfen in einem Schritt); `input` ist validiert. */
export async function saveIncomingAllocationWithinTx(tx: Prisma.TransactionClient, orgId: string, id: string, input: AllocationSaveInput, who: string, now: Date): Promise<SaveAllocationResult> {
  await lockOrganization(tx, orgId);
  await lockRow(tx, "IncomingInvoice", id, orgId);
  const enabled = await isAccountingEnabled(tx, orgId);
  const row = await tx.incomingInvoice.findFirst({ where: { id, orgId }, select: INCOMING_DOC_SELECT });
  if (!row) throw new NotFoundError(NOT_FOUND);
  const blockers = allocationBlockers(enabled, row);
  if (blockers[0] !== undefined) throw new AccountingError(blockers[0]);

  const smallBusiness = await smallBusinessOn(tx, orgId, effectiveHeader(row).issueDate ?? now);
  const categories = new Map((await loadIncomingCategories(tx, orgId)).map((c) => [c.key, c]));
  const lines: SavedAllocationLine[] = input.lines.map((l, i) => {
    if (!usableIncomingCategory(categories.get(l.categoryKey))) throw new AccountingError("CATEGORY_UNUSABLE");
    const code = incomingTaxCode(l.taxCode);
    assertOwnReceiptTaxCode(row.docType, code);
    assertInputTaxAllowed(code.code, smallBusiness);
    const taxCents = computeLineTax(l, code);
    const text = l.text !== undefined && l.text.length > 0 ? l.text : null;
    return { lineNo: i + 1, categoryKey: l.categoryKey, netCents: l.netCents, taxCode: code.code, taxCents, text };
  });

  await tx.incomingAllocation.deleteMany({ where: { orgId, incomingInvoiceId: id } });
  await tx.incomingAllocation.createMany({
    data: lines.map((l) => ({ ...l, orgId, incomingInvoiceId: id, source: "MANUAL", updatedBy: who })),
  });
  const sha256 = allocationSha256(lines);
  await appendChangeLog(tx, { orgId, entity: INCOMING_ENTITY, entityId: id, action: "ALLOCATION", actor: who, at: now, diff: { lines: lines.length, sha256 } });
  return { lines, sha256 };
}

export async function saveIncomingAllocation(orgId: string, id: string, raw: unknown, actor: string, opts: WriteOptions = {}): Promise<SaveAllocationResult> {
  const input = parseOrValidation(() => allocationSaveSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(opts);
  assertIncomingId(id);
  return withChangeLogRetry(() => dbInternal.$transaction((tx) => saveIncomingAllocationWithinTx(tx, orgId, id, input, who, now)));
}
