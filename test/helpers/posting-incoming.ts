/**
 * Testhilfen für die Buchungsregeln Eingangsseite (rein, ohne Datenbank): Systemkonten und Kategorien SKR03, Belege,
 * ein kleines Journal im Speicher (prüft jeden Entwurf mit `validateEntryDraft`, vergibt Ids, liefert die Sicht
 * „Belegbuchung + ausgleichende Zeilen“ und bildet die Generalumkehr nach).
 */
import { expect } from "vitest";
import { SYSTEM_KEYS, type SystemKey } from "@/domain/accounting/chart/system-keys";
import { categoryRows, systemAccountNumber } from "@/domain/accounting/chart";
import { validateEntryDraft, type JournalEntryDraft, type ValidatedEntryDraft, type ValidatedLineDraft } from "@/domain/accounting/journal/draft";
import type { SystemAccounts } from "@/domain/accounting/posting/journal-common";
import type { IncomingCategoryRef, IncomingDocRef } from "@/domain/accounting/posting/incoming";
import type { IncomingBookedLine, IncomingBookingRef } from "@/domain/accounting/posting/incoming-payment";
import { AccountingError, type AccountingErrorCode } from "@/domain/accounting/errors";

/** Testjahr dieser Regeln. */
export const YEAR = 2442;

export const ACC = {
  bank: 1200,
  payables: 1600,
  vst19: 1576,
  vst7: 1571,
  rcOut: 1787,
  rcIn: 1577,
  igeOut19: 1774,
  igeIn19: 1574,
  igeOut7: 1772,
  igeIn7: 1572,
  eust: 1588,
  buero: 4930,
  porto: 4910,
  literatur: 4940,
  versicherung: 4360,
  geschenkNichtAbz: 4635,
  bewirtungAbz: 4650,
  bewirtungNichtAbz: 4654,
  fremd: 3100,
  waren: 3400,
} as const;

/** Systemkonten SKR03 (ig. Erwerb 7 % ist im Rahmen nicht belegt). */
export function skr03Accounts(over: Partial<Record<SystemKey, number | null>> = {}): SystemAccounts {
  const out: Partial<Record<SystemKey, number | null>> = {};
  for (const k of SYSTEM_KEYS) out[k] = systemAccountNumber("SKR03", k);
  return { ...out, ...over };
}

/** Kategorien SKR03 als Eingabe der Regeln. */
export function skr03Categories(over: Partial<Record<string, Partial<IncomingCategoryRef>>> = {}): IncomingCategoryRef[] {
  return categoryRows("SKR03").map((c) => ({
    key: c.key,
    direction: c.direction,
    accountNumber: c.accountNumber,
    archived: false,
    deductibleBasisPoints: c.deductibleBasisPoints,
    ...over[c.key],
  }));
}

export const SUPPLIER_ID = "lieferant-2442";

export function doc(over: Partial<IncomingDocRef> = {}): IncomingDocRef {
  return {
    id: "beleg-2442-1",
    docType: "INVOICE",
    number: "RE-2442-001",
    supplierName: "Muster Bürobedarf GmbH",
    supplierContactId: SUPPLIER_ID,
    issueDate: new Date(`${YEAR}-03-10T10:00:00.000Z`),
    grossCents: 11900,
    ...over,
  };
}

export function valid(draft: JournalEntryDraft): ValidatedEntryDraft {
  return validateEntryDraft(draft);
}

/** Wirft `fn` einen AccountingError mit diesem Code? */
export function expectCode(fn: () => unknown, code: AccountingErrorCode): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(AccountingError);
    expect((e as AccountingError).code).toBe(code);
    return;
  }
  throw new Error(`erwartet AccountingError ${code}, nichts geworfen`);
}

/** Saldo je Konto (Soll positiv) über Zeilen. */
export function balances(lines: readonly Pick<ValidatedLineDraft, "accountNumber" | "side" | "amountCents">[]): Map<number, number> {
  const m = new Map<number, number>();
  for (const l of lines) m.set(l.accountNumber, (m.get(l.accountNumber) ?? 0) + (l.side === "D" ? l.amountCents : -l.amountCents));
  return m;
}

function toBooked(l: ValidatedLineDraft): IncomingBookedLine {
  return {
    accountNumber: l.accountNumber,
    side: l.side,
    amountCents: l.amountCents,
    taxCode: l.taxCode,
    vatKz: l.vatKz,
    vatBaseCents: l.vatBaseCents,
    categoryKey: l.categoryKey,
    deductibleBasisPoints: l.deductibleBasisPoints,
    customerId: l.customerId,
  };
}

/** Journal im Speicher für eine Belegbuchung und ihre Zahlungen (inkl. Generalumkehr). */
export class MemIncoming {
  readonly booking: ValidatedEntryDraft;
  readonly entries: { id: string; draft: ValidatedEntryDraft; reversed: boolean }[] = [];
  private n = 0;

  constructor(booking: JournalEntryDraft) {
    this.booking = valid(booking);
  }

  ref(): IncomingBookingRef {
    return {
      entryId: "buchung-1",
      text: this.booking.text,
      lines: this.booking.lines.map(toBooked),
      settling: this.entries.flatMap((e) => e.draft.lines.filter((l) => l.settlesEntryId === "buchung-1").map(toBooked)),
    };
  }

  post(draft: JournalEntryDraft): { id: string; draft: ValidatedEntryDraft } {
    const v = valid(draft);
    for (const l of v.lines) expect(l.settlesEntryId).toBe("buchung-1");
    const e = { id: `zahlung-${++this.n}`, draft: v, reversed: false };
    this.entries.push(e);
    return e;
  }

  /** Generalumkehr einer Zahlungsbuchung (wie der Journal-Dienst: Seiten getauscht, Basis negiert). */
  reverse(id: string): void {
    const e = this.entries.find((x) => x.id === id);
    if (!e || e.reversed) throw new Error("unbekannt oder schon gegengebucht");
    e.reversed = true;
    const lines = e.draft.lines.map((l) => ({
      ...l,
      side: l.side === "D" ? ("C" as const) : ("D" as const),
      vatBaseCents: l.vatBaseCents === null ? null : l.vatBaseCents === 0 ? 0 : -l.vatBaseCents,
    }));
    this.entries.push({ id: `storno-${e.id}`, draft: valid({ ...e.draft, lines }), reversed: true });
  }

  allLines(): ValidatedLineDraft[] {
    return [...this.booking.lines, ...this.entries.flatMap((e) => e.draft.lines)];
  }

  settlingLines(): ValidatedLineDraft[] {
    return this.entries.flatMap((e) => e.draft.lines);
  }
}
