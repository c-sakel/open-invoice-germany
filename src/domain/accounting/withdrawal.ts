/**
 * Unentgeltliche Wertabgabe buchen (Schreibpfad, GoBD): Eingabe mit `withdrawalSchema` prüfen, unter Org-Sperre Kategorie und
 * Konten laden, mit `planWithdrawal` (rein) den Entwurf bilden und über den Journal-Dienst buchen. Nur bei eingerichteter
 * UND eingeschalteter Buchhaltung; die Kategorie muss die Richtung WITHDRAWAL haben (`WITHDRAWAL_CATEGORY`).
 *
 * Idempotenz: die Idempotenz-Id des Aufrufers wird mit der Firma zu `SHA-256(orgId:key)` verdichtet und bildet den
 * Herkunftsschlüssel `MANUAL:<hash>` (kollidiert nie mit Handbuchungen derselben Id). Wiederholung mit gleichem Inhalt
 * liefert die vorhandene Buchung (`replayed`), abweichender Inhalt -> IDEMPOTENCY_CONFLICT.
 */
import { createHash } from "node:crypto";
import { ZodError } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinMidnight } from "@/lib/berlin-time";
import { CATEGORY_DIRECTIONS, LEDGER_KINDS } from "@/schemas/accounting";
import { withdrawalSchema, type WithdrawalInput } from "@/schemas/accounting-report";
import { AccountingError } from "./errors";
import { assertNotAfterTomorrow, type ManualEntryResult } from "./manual-entry";
import type { ManualAccount, ManualCategory } from "./posting/manual";
import { planWithdrawal, WITHDRAWAL_TEXT } from "./posting/withdrawal";
import { assertBookableWithinTx } from "./journal/bookable";
import { validateEntryDraft } from "./journal/draft";
import { writeJournalEntryWithinTx } from "./journal/write";

export type WithdrawalResult = ManualEntryResult;

interface Options {
  now?: Date;
}

function parseOrThrow(raw: unknown): WithdrawalInput {
  try {
    return withdrawalSchema.parse(raw);
  } catch (e) {
    if (e instanceof ZodError) throw new AccountingError("VALIDATION");
    throw e;
  }
}

async function assertEnabledWithinTx(tx: Prisma.TransactionClient, orgId: string): Promise<void> {
  const s = await tx.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true } });
  if (!s || s.setupCompletedAt === null) throw new AccountingError("NOT_SET_UP");
  if (!s.enabled) throw new AccountingError("NOT_ENABLED");
}

async function loadContext(tx: Prisma.TransactionClient, orgId: string, categoryKey: string): Promise<{ category: ManualCategory | undefined; accounts: ManualAccount[] }> {
  const c = await tx.bookingCategory.findUnique({
    where: { orgId_key: { orgId, key: categoryKey } },
    select: { key: true, direction: true, defaultTaxCode: true, deductibleBasisPoints: true, archived: true, ledgerAccount: { select: { number: true } } },
  });
  const direction = c ? CATEGORY_DIRECTIONS.find((d) => d === c.direction) : undefined;
  const category: ManualCategory | undefined =
    c && direction
      ? {
          key: c.key,
          direction,
          accountNumber: c.ledgerAccount?.number ?? null,
          defaultTaxCode: c.defaultTaxCode,
          deductibleBasisPoints: c.deductibleBasisPoints,
          archived: c.archived,
        }
      : undefined;
  const rows = await tx.ledgerAccount.findMany({ where: { orgId }, select: { number: true, kind: true, systemKey: true, archived: true } });
  const accounts: ManualAccount[] = [];
  for (const a of rows) {
    const kind = LEDGER_KINDS.find((k) => k === a.kind);
    if (kind) accounts.push({ number: a.number, kind, systemKey: a.systemKey, archived: a.archived });
  }
  return { category, accounts };
}

interface FingerLine {
  accountNumber: number;
  side: string;
  amountCents: number;
  taxCode: string | null;
  vatKz: string | null;
  vatBaseCents: number | null;
  categoryKey: string | null;
  deductibleBasisPoints: number;
  text: string | null;
}

function fingerprint(v: { documentDate: Date; bookingDate: Date; text: string; reason: string | null; lines: readonly FingerLine[] }): string {
  return JSON.stringify({
    d: v.documentDate.getTime(),
    b: v.bookingDate.getTime(),
    t: v.text,
    r: v.reason,
    l: v.lines.map((l) => [l.accountNumber, l.side, l.amountCents, l.taxCode, l.vatKz, l.vatBaseCents, l.categoryKey, l.deductibleBasisPoints, l.text]),
  });
}

export async function bookWithdrawal(orgId: string, raw: unknown, actor: string, options: Options = {}): Promise<WithdrawalResult> {
  const input = parseOrThrow(raw);
  const who = typeof actor === "string" ? actor.trim() : "";
  if (who.length === 0 || who.length > 200) throw new AccountingError("VALIDATION");
  const now = options.now ?? new Date();
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new AccountingError("VALIDATION");
  assertNotAfterTomorrow(input.date, now);
  const key = createHash("sha256").update(`${orgId}:${input.idempotencyKey}`).digest("hex");

  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertEnabledWithinTx(tx, orgId);

      const existing = await tx.journalEntry.findUnique({
        where: { orgId_originKey: { orgId, originKey: `MANUAL:${key}` } },
        select: {
          id: true,
          fiscalYear: true,
          seq: true,
          originKey: true,
          documentDate: true,
          bookingDate: true,
          text: true,
          reason: true,
          lines: {
            orderBy: { lineNo: "asc" },
            select: { accountNumber: true, side: true, amountCents: true, taxCode: true, vatKz: true, vatBaseCents: true, categoryKey: true, deductibleBasisPoints: true, text: true },
          },
        },
      });

      const ctx = await loadContext(tx, orgId, input.categoryKey);
      const plan = () => planWithdrawal({ category: ctx.category, netCents: input.netCents, day: input.date, accounts: ctx.accounts, reason: input.reason, idempotencyKey: key });

      if (existing) {
        let same: boolean;
        try {
          same = fingerprint(existing) === fingerprint(validateEntryDraft(plan()));
        } catch (e) {
          if (!(e instanceof AccountingError)) throw e;
          // Stammdaten haben sich seit der Buchung geändert (z. B. Kategorie archiviert): Vergleich anhand der Eingabe.
          const day = berlinMidnight(Number(input.date.slice(0, 4)), Number(input.date.slice(5, 7)), Number(input.date.slice(8, 10)));
          same =
            existing.documentDate.getTime() === day.getTime() &&
            existing.reason === input.reason &&
            existing.text === WITHDRAWAL_TEXT &&
            existing.lines.some((l) => l.categoryKey === input.categoryKey && l.side === "C" && l.amountCents === input.netCents);
        }
        if (!same) throw new AccountingError("IDEMPOTENCY_CONFLICT");
        const total = existing.lines.filter((l) => l.side === "D").reduce((s, l) => s + l.amountCents, 0);
        return { id: existing.id, fiscalYear: existing.fiscalYear, seq: existing.seq, originKey: existing.originKey, totalCents: total, bookingDate: existing.bookingDate, replayed: true };
      }

      const draft = plan();
      await assertBookableWithinTx(tx, orgId, draft.bookingDate, "POST", { now });
      const r = await writeJournalEntryWithinTx(tx, orgId, draft, { actor: who, now });
      return { id: r.id, fiscalYear: r.fiscalYear, seq: r.seq, originKey: r.originKey, totalCents: r.totalCents, bookingDate: r.bookingDate, replayed: false };
    }),
  );
}
