/**
 * Kanonischer Inhalt einer Journalbuchung und dessen SHA-256 (rein, ohne I/O).
 * Kopf ohne `id`/`contentSha256`, aber mit dem Erfassungszeitpunkt `createdAt` (Zeitgerechtheit: eine nachtraeglich
 * geaenderte Erfassungszeit faellt in der Kettenpruefung auf); Zeilen nach `lineNo` ohne `id`/`entryId`/`orgId`.
 * Die Felder werden ausdruecklich ausgewaehlt: Datenbankzeilen mit weiteren Spalten liefern denselben Wert,
 * damit die Kettenpruefung jede Buchung aus dem gespeicherten Stand nachrechnen kann.
 */
import { createHash } from "node:crypto";
import { canonicalize } from "@/domain/changelog";

export interface JournalContentHead {
  orgId: string;
  fiscalYear: number;
  seq: number;
  documentDate: Date;
  bookingDate: Date;
  text: string;
  origin: string;
  originId: string | null;
  originKey: string;
  reversesEntryId: string | null;
  reason: string | null;
  actor: string;
  /** Erfassungszeitpunkt (echte Systemzeit beim Schreiben, Millisekunden). */
  createdAt: Date;
}

export interface JournalContentLine {
  lineNo: number;
  ledgerAccountId: string;
  accountNumber: number;
  side: string;
  amountCents: number;
  taxCode?: string | null;
  vatKz?: string | null;
  vatBaseCents?: number | null;
  categoryKey?: string | null;
  euerKey?: string | null;
  deductibleBasisPoints: number;
  settlesEntryId?: string | null;
  customerId?: string | null;
  text?: string | null;
}

/** Prisma-`select` fuer den Kopf (Nachrechnen aus der Datenbank). */
export const JOURNAL_CONTENT_HEAD_SELECT = {
  orgId: true,
  fiscalYear: true,
  seq: true,
  documentDate: true,
  bookingDate: true,
  text: true,
  origin: true,
  originId: true,
  originKey: true,
  reversesEntryId: true,
  reason: true,
  actor: true,
  createdAt: true,
} as const;

/** Prisma-`select` fuer die Zeilen (Nachrechnen aus der Datenbank). */
export const JOURNAL_CONTENT_LINE_SELECT = {
  lineNo: true,
  ledgerAccountId: true,
  accountNumber: true,
  side: true,
  amountCents: true,
  taxCode: true,
  vatKz: true,
  vatBaseCents: true,
  categoryKey: true,
  euerKey: true,
  deductibleBasisPoints: true,
  settlesEntryId: true,
  customerId: true,
  text: true,
} as const;

function n<T>(v: T | null | undefined): T | null {
  return v === undefined ? null : v;
}

/** Kanonische Zeichenkette der Buchung (schluesselsortiert, Zeilen nach lineNo). */
export function journalContent(head: JournalContentHead, lines: readonly JournalContentLine[]): string {
  const sorted = [...lines].sort((a, b) => a.lineNo - b.lineNo);
  return canonicalize({
    head: {
      orgId: head.orgId,
      fiscalYear: head.fiscalYear,
      seq: head.seq,
      documentDate: head.documentDate.toISOString(),
      bookingDate: head.bookingDate.toISOString(),
      text: head.text,
      origin: head.origin,
      originId: n(head.originId),
      originKey: head.originKey,
      reversesEntryId: n(head.reversesEntryId),
      reason: n(head.reason),
      actor: head.actor,
      createdAt: head.createdAt.toISOString(),
    },
    lines: sorted.map((l) => ({
      lineNo: l.lineNo,
      ledgerAccountId: l.ledgerAccountId,
      accountNumber: l.accountNumber,
      side: l.side,
      amountCents: l.amountCents,
      taxCode: n(l.taxCode),
      vatKz: n(l.vatKz),
      vatBaseCents: n(l.vatBaseCents),
      categoryKey: n(l.categoryKey),
      euerKey: n(l.euerKey),
      deductibleBasisPoints: l.deductibleBasisPoints,
      settlesEntryId: n(l.settlesEntryId),
      customerId: n(l.customerId),
      text: n(l.text),
    })),
  });
}

/** SHA-256 (hex) des kanonischen Inhalts. */
export function journalContentSha256(head: JournalContentHead, lines: readonly JournalContentLine[]): string {
  return createHash("sha256").update(journalContent(head, lines)).digest("hex");
}
