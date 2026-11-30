/**
 * Handbuchung, Privatbuchungen und Storno einer Buchung (Dienst). Testjahr 2446.
 */
import { describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { verifyChain } from "@/domain/changelog";
import { AccountingError } from "@/domain/accounting/errors";
import { setAccountingEnabled } from "@/domain/accounting/settings";
import { closePeriod } from "@/domain/accounting/period";
import { writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { createManualEntry, reverseJournalEntry } from "@/domain/accounting/manual-entry";
import { setupAccountingOrg } from "../helpers/accounting";

const NOW = new Date("2446-06-15T08:00:00.000Z");
const BASE = { date: "2446-03-10", text: "Handbuchung Test", reason: "Beleg liegt in Papierform vor" };
let counter = 0;
const key = () => `manual-2446-${String(++counter).padStart(6, "0")}`;

async function mkOrg(name: string, enabled = true): Promise<string> {
  return (await setupAccountingOrg({ year: 2446, name, enabled })).orgId;
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof AccountingError ? e.code : `OTHER:${String(e)}`;
  }
  return "OK";
}

const linesOf = (entryId: string) =>
  dbInternal.journalLine.findMany({
    where: { entryId },
    orderBy: { lineNo: "asc" },
    select: { accountNumber: true, side: true, amountCents: true, taxCode: true, vatKz: true, vatBaseCents: true, categoryKey: true },
  });

const create = (orgId: string, raw: unknown) => createManualEntry(orgId, raw, "tester", { now: NOW });

/** Buchung anderer Herkunft (wie vom Lauf oder aus dem Eingang) direkt ueber den Journal-Dienst. */
async function foreignEntry(orgId: string, origin: "INVOICE" | "INCOMING", originId: string): Promise<string> {
  const day = berlinMidnight(2446, 3, 5);
  const r = await dbInternal.$transaction((tx) =>
    writeJournalEntryWithinTx(
      tx,
      orgId,
      {
        origin,
        originId,
        documentDate: day,
        bookingDate: day,
        text: "Fremde Buchung",
        lines: [
          { accountNumber: 1200, side: "D", amountCents: 5000 },
          { accountNumber: 8400, side: "C", amountCents: 5000 },
        ],
      },
      { actor: "tester", now: NOW },
    ),
  );
  return r.id;
}

describe("Handbuchung ueber Kategorien", () => {
  it("Privatentnahme bar und per Bank", async () => {
    const o = await mkOrg("HB Entnahme");
    const bar = await create(o, { mode: "CATEGORY", categoryKey: "PRIVATENTNAHME", flow: "OUT", grossCents: 20000, moneyAccountNumber: 1000, ...BASE, idempotencyKey: key() });
    expect(await linesOf(bar.id)).toMatchObject([
      { accountNumber: 1800, side: "D", amountCents: 20000 },
      { accountNumber: 1000, side: "C", amountCents: 20000 },
    ]);
    const bank = await create(o, { mode: "CATEGORY", categoryKey: "PRIVATENTNAHME", flow: "OUT", grossCents: 30000, moneyAccountNumber: 1200, ...BASE, idempotencyKey: key() });
    expect((await linesOf(bank.id)).map((l) => [l.accountNumber, l.side])).toEqual([[1800, "D"], [1200, "C"]]);
    const e = await dbInternal.journalEntry.findUnique({ where: { id: bar.id }, select: { origin: true, originId: true, reason: true, actor: true, originKey: true } });
    expect(e).toMatchObject({ origin: "MANUAL", originId: null, reason: BASE.reason, actor: "tester" });
    expect(e?.originKey.startsWith("MANUAL:manual-2446-")).toBe(true);
  });

  it("Privateinlage", async () => {
    const o = await mkOrg("HB Einlage");
    const r = await create(o, { mode: "CATEGORY", categoryKey: "PRIVATEINLAGE", flow: "IN", grossCents: 50000, moneyAccountNumber: 1200, ...BASE, idempotencyKey: key() });
    expect((await linesOf(r.id)).map((l) => [l.accountNumber, l.side, l.amountCents])).toEqual([[1200, "D", 50000], [1890, "C", 50000]]);
  });

  it("Ausgabe mit Vorsteuer: Netto, Steuer mit Kennzahl 66, Brutto auf das Geldkonto", async () => {
    const o = await mkOrg("HB Ausgabe");
    const r = await create(o, { mode: "CATEGORY", categoryKey: "BUEROBEDARF", flow: "OUT", grossCents: 11900, moneyAccountNumber: 1000, ...BASE, idempotencyKey: key() });
    const lines = await linesOf(r.id);
    expect(lines.find((l) => l.accountNumber === 4930)).toMatchObject({ side: "D", amountCents: 10000, categoryKey: "BUEROBEDARF" });
    expect(lines.find((l) => l.side === "D" && l.vatKz === "66")).toMatchObject({ amountCents: 1900 });
    expect(lines.find((l) => l.accountNumber === 1000)).toMatchObject({ side: "C", amountCents: 11900 });
    expect(r.totalCents).toBe(11900);
  });

  it("Einnahme bei Ist-Versteuerung: Umsatzsteuer sofort faellig mit Kennzahl 81", async () => {
    const o = (await setupAccountingOrg({ year: 2446, name: "HB Einnahme Ist", taxation: "IST", enabled: true })).orgId;
    const r = await create(o, { mode: "CATEGORY", categoryKey: "EINNAHME_19", flow: "IN", grossCents: 11900, moneyAccountNumber: 1200, ...BASE, idempotencyKey: key() });
    const lines = await linesOf(r.id);
    expect(lines.find((l) => l.accountNumber === 1200)).toMatchObject({ side: "D", amountCents: 11900 });
    expect(lines.find((l) => l.accountNumber === 8400)).toMatchObject({ side: "C", amountCents: 10000 });
    const tax = lines.find((l) => l.side === "C" && l.amountCents === 1900);
    expect(tax).toMatchObject({ vatKz: "81", vatBaseCents: 10000 });
    const taxAcc = await dbInternal.ledgerAccount.findFirst({ where: { orgId: o, number: tax?.accountNumber ?? 0 }, select: { systemKey: true } });
    expect(taxAcc?.systemKey).toBe("VAT_OUT_19");
  });
});

describe("Handbuchung als Kontenpaar", () => {
  it("Soll/Haben ohne Steuer", async () => {
    const o = await mkOrg("HB Paar");
    const r = await create(o, { mode: "ACCOUNTS", debitAccount: 1360, creditAccount: 1200, amountCents: 7777, ...BASE, idempotencyKey: key() });
    expect((await linesOf(r.id)).map((l) => [l.accountNumber, l.side, l.amountCents, l.taxCode])).toEqual([[1360, "D", 7777, null], [1200, "C", 7777, null]]);
  });

  it("ohne Begruendung, mit Steuerkonto oder ungueltiger Eingabe abgelehnt, nichts gebucht", async () => {
    const o = await mkOrg("HB Abgelehnt");
    const bad = { mode: "ACCOUNTS", debitAccount: 1360, creditAccount: 1200, amountCents: 100, ...BASE, idempotencyKey: key() };
    expect(await code(create(o, { ...bad, reason: "" }))).toBe("VALIDATION");
    expect(await code(create(o, { ...bad, reason: undefined }))).toBe("VALIDATION");
    expect(await code(create(o, { ...bad, amountCents: 0 }))).toBe("VALIDATION");
    const vat = await dbInternal.ledgerAccount.findFirst({ where: { orgId: o, systemKey: "VAT_OUT_19" }, select: { number: true } });
    expect(await code(create(o, { ...bad, debitAccount: vat?.number }))).toBe("VALIDATION");
    const input = await dbInternal.ledgerAccount.findFirst({ where: { orgId: o, systemKey: "INPUT_VAT_19" }, select: { number: true } });
    expect(await code(create(o, { ...bad, creditAccount: input?.number }))).toBe("VALIDATION");
    expect(await dbInternal.journalEntry.count({ where: { orgId: o } })).toBe(0);
  });

  it("unbekanntes Konto -> ACCOUNT_UNKNOWN, aus -> NOT_ENABLED", async () => {
    const o = await mkOrg("HB Unbekannt");
    expect(await code(create(o, { mode: "ACCOUNTS", debitAccount: 77777, creditAccount: 1200, amountCents: 100, ...BASE, idempotencyKey: key() }))).toBe("ACCOUNT_UNKNOWN");
    const off = await mkOrg("HB Aus", false);
    expect(await code(create(off, { mode: "ACCOUNTS", debitAccount: 1360, creditAccount: 1200, amountCents: 100, ...BASE, idempotencyKey: key() }))).toBe("NOT_ENABLED");
    await setAccountingEnabled(o, false, "test", { now: NOW });
    expect(await code(create(o, { mode: "ACCOUNTS", debitAccount: 1360, creditAccount: 1200, amountCents: 100, ...BASE, idempotencyKey: key() }))).toBe("NOT_ENABLED");
  });

  it("geschlossene Periode -> PERIOD_CLOSED", async () => {
    const o = await mkOrg("HB Periode");
    for (const m of [1, 2, 3]) await closePeriod(o, 2446, m, "tester", { now: NOW });
    expect(await code(create(o, { mode: "ACCOUNTS", debitAccount: 1360, creditAccount: 1200, amountCents: 100, ...BASE, idempotencyKey: key() }))).toBe("PERIOD_CLOSED");
  });
});

describe("Idempotenz", () => {
  it("gleiche Id und gleicher Inhalt -> ein Eintrag, replayed; abweichender Inhalt -> DUPLICATE_ORIGIN", async () => {
    const o = await mkOrg("HB Idempotenz");
    const input = { mode: "ACCOUNTS", debitAccount: 1360, creditAccount: 1200, amountCents: 4200, ...BASE, idempotencyKey: "idem-2446-fixed-1" };
    const a = await create(o, input);
    const b = await create(o, input);
    expect(a.replayed).toBe(false);
    expect(b.replayed).toBe(true);
    expect(b.id).toBe(a.id);
    expect(await dbInternal.journalEntry.count({ where: { orgId: o } })).toBe(1);
    expect(await code(create(o, { ...input, amountCents: 4201 }))).toBe("DUPLICATE_ORIGIN");
    expect(await code(create(o, { ...input, text: "anderer Text" }))).toBe("DUPLICATE_ORIGIN");
    expect(await code(create(o, { ...input, debitAccount: 1361 }))).not.toBe("OK");
    expect(await dbInternal.journalEntry.count({ where: { orgId: o } })).toBe(1);
  });

  it("parallele Aufrufe mit gleicher Id: genau eine Buchung", async () => {
    const o = await mkOrg("HB Parallel");
    const input = { mode: "ACCOUNTS", debitAccount: 1360, creditAccount: 1200, amountCents: 999, ...BASE, idempotencyKey: "idem-2446-parallel" };
    const results = await Promise.all([create(o, input), create(o, input), create(o, input)]);
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await dbInternal.journalEntry.count({ where: { orgId: o } })).toBe(1);
  });

  it("Replay nach Archivierung der Kategorie und nach Storno liefert die Buchung; abweichender Inhalt bleibt DUPLICATE_ORIGIN", async () => {
    const o = await mkOrg("HB Replay Stammdaten");
    const input = { mode: "CATEGORY", categoryKey: "BUEROBEDARF", flow: "OUT", grossCents: 11900, moneyAccountNumber: 1000, ...BASE, idempotencyKey: "idem-2446-replay" };
    const a = await create(o, input);
    await dbInternal.bookingCategory.update({ where: { orgId_key: { orgId: o, key: "BUEROBEDARF" } }, data: { archived: true }, select: { id: true } });
    const b = await create(o, input);
    expect(b).toMatchObject({ id: a.id, replayed: true });
    expect(await code(create(o, { ...input, grossCents: 11901 }))).toBe("DUPLICATE_ORIGIN");
    expect(await code(create(o, { ...input, moneyAccountNumber: 1200 }))).toBe("DUPLICATE_ORIGIN");
    await reverseJournalEntry(o, a.id, { reason: "Storno nach Archivierung" }, "tester", { now: NOW });
    expect(await create(o, input)).toMatchObject({ id: a.id, replayed: true });
    expect(await dbInternal.journalEntry.count({ where: { orgId: o } })).toBe(2);
  });

  it("Id einer anderen Firma kollidiert nicht", async () => {
    const o1 = await mkOrg("HB Id Firma 1");
    const o2 = await mkOrg("HB Id Firma 2");
    const input = { mode: "ACCOUNTS", debitAccount: 1360, creditAccount: 1200, amountCents: 100, ...BASE, idempotencyKey: "idem-2446-shared" };
    const a = await create(o1, input);
    const b = await create(o2, input);
    expect(b.replayed).toBe(false);
    expect(b.id).not.toBe(a.id);
  });
});

describe("Storno einer Buchung", () => {
  it("Handbuchung: Gegenbuchung, ChangeLog-Kette gueltig, zweites Storno abgelehnt", async () => {
    const o = await mkOrg("ST Manual");
    const m = await create(o, { mode: "ACCOUNTS", debitAccount: 1360, creditAccount: 1200, amountCents: 2500, ...BASE, idempotencyKey: key() });
    const rev = await reverseJournalEntry(o, m.id, { reason: "Falsch erfasst, Betrag" }, "tester", { now: NOW });
    expect(rev.shifted).toBe(false);
    expect((await linesOf(rev.id)).map((l) => [l.accountNumber, l.side])).toEqual([[1360, "C"], [1200, "D"]]);
    const e = await dbInternal.journalEntry.findUnique({ where: { id: rev.id }, select: { reversesEntryId: true, origin: true } });
    expect(e).toMatchObject({ reversesEntryId: m.id, origin: "MANUAL" });
    expect(await code(reverseJournalEntry(o, m.id, { reason: "Nochmal versucht" }, "tester", { now: NOW }))).toBe("ALREADY_REVERSED");
    expect(await code(reverseJournalEntry(o, rev.id, { reason: "Gegenbuchung stornieren" }, "tester", { now: NOW }))).toBe("REVERSAL_OF_REVERSAL");
    const logs = await dbInternal.changeLog.findMany({ where: { orgId: o }, orderBy: { id: "asc" }, select: { entity: true, entityId: true, action: true, actor: true, at: true, diffJson: true, prevHash: true, hash: true } });
    expect(logs.filter((l) => l.entity === "JOURNAL_ENTRY").map((l) => [l.entityId, l.action])).toEqual([[m.id, "POST"], [rev.id, "REVERSE"]]);
    const chain = logs.map((l) => ({
      prevHash: l.prevHash,
      hash: l.hash,
      payload: { entity: l.entity, entityId: l.entityId, action: l.action, actor: l.actor, at: l.at.toISOString(), diff: JSON.parse(l.diffJson) as unknown },
    }));
    expect(verifyChain(chain)).toEqual({ valid: true, brokenIndex: null });
  });

  it("ohne Grund -> VALIDATION, fremde Buchung -> VALIDATION, aus -> NOT_ENABLED", async () => {
    const o = await mkOrg("ST Validierung");
    const other = await mkOrg("ST Andere Firma");
    const m = await create(o, { mode: "ACCOUNTS", debitAccount: 1360, creditAccount: 1200, amountCents: 100, ...BASE, idempotencyKey: key() });
    expect(await code(reverseJournalEntry(o, m.id, { reason: "" }, "tester", { now: NOW }))).toBe("VALIDATION");
    expect(await code(reverseJournalEntry(other, m.id, { reason: "Falsche Firma gewählt" }, "tester", { now: NOW }))).toBe("VALIDATION");
    expect(await code(reverseJournalEntry(o, "gibt-es-nicht", { reason: "Unbekannte Buchung" }, "tester", { now: NOW }))).toBe("VALIDATION");
    await setAccountingEnabled(o, false, "test", { now: NOW });
    expect(await code(reverseJournalEntry(o, m.id, { reason: "Buchhaltung ausgeschaltet" }, "tester", { now: NOW }))).toBe("NOT_ENABLED");
  });

  it("Herkunft IMPORT ist stornierbar", async () => {
    const o = await mkOrg("ST Import");
    const day = berlinMidnight(2446, 3, 5);
    const imp = await dbInternal.$transaction((tx) =>
      writeJournalEntryWithinTx(
        tx,
        o,
        { origin: "IMPORT", originId: null, reason: "Uebernahme Altdaten", documentDate: day, bookingDate: day, text: "Import", lines: [{ accountNumber: 1200, side: "D", amountCents: 100 }, { accountNumber: 8400, side: "C", amountCents: 100 }] },
        { actor: "tester", now: NOW },
      ),
    );
    expect(await code(reverseJournalEntry(o, imp.id, { reason: "Import war fehlerhaft" }, "tester", { now: NOW }))).toBe("OK");
  });

  it("Buchung aus dem Lauf (INVOICE) und aus dem Eingang (INCOMING) -> ORIGIN_NOT_REVERSIBLE", async () => {
    const o = await mkOrg("ST Herkunft");
    const inv = await foreignEntry(o, "INVOICE", "inv-2446-a");
    const inc = await foreignEntry(o, "INCOMING", "inc-2446-a");
    expect(await code(reverseJournalEntry(o, inv, { reason: "Nicht erlaubt hier" }, "tester", { now: NOW }))).toBe("ORIGIN_NOT_REVERSIBLE");
    expect(await code(reverseJournalEntry(o, inc, { reason: "Nicht erlaubt hier" }, "tester", { now: NOW }))).toBe("ORIGIN_NOT_REVERSIBLE");
    expect(await dbInternal.journalEntry.count({ where: { orgId: o, reversesEntryId: { not: null } } })).toBe(0);
  });

  it("Buchung einer von Hand geloesten Aufgabe (MANUAL/CONFIRMED) ist stornierbar, DISMISSED und ohne Loesung nicht", async () => {
    const o = await mkOrg("ST Aufgabe");
    const resolved = await foreignEntry(o, "INVOICE", "inv-2446-m");
    const confirmed = await foreignEntry(o, "INVOICE", "inv-2446-c");
    const dismissed = await foreignEntry(o, "INVOICE", "inv-2446-d");
    const plain = await foreignEntry(o, "INVOICE", "inv-2446-p");
    const task = (id: string, entryId: string, resolution: string | null) =>
      dbInternal.postingTask.create({
        data: { orgId: o, origin: "INVOICE", originId: id, status: "POSTED", journalEntryId: entryId, createdBy: "tester", resolution },
        select: { id: true },
      });
    await task("inv-2446-m", resolved, "MANUAL");
    await task("inv-2446-c", confirmed, "CONFIRMED");
    await task("inv-2446-d", dismissed, "DISMISSED");
    await task("inv-2446-p", plain, null);
    expect(await code(reverseJournalEntry(o, resolved, { reason: "Neu von Hand buchen" }, "tester", { now: NOW }))).toBe("OK");
    expect(await code(reverseJournalEntry(o, confirmed, { reason: "Neu von Hand buchen" }, "tester", { now: NOW }))).toBe("OK");
    expect(await code(reverseJournalEntry(o, dismissed, { reason: "Nicht erlaubt hier" }, "tester", { now: NOW }))).toBe("ORIGIN_NOT_REVERSIBLE");
    expect(await code(reverseJournalEntry(o, plain, { reason: "Nicht erlaubt hier" }, "tester", { now: NOW }))).toBe("ORIGIN_NOT_REVERSIBLE");
    // Aufgabe wieder offen: BLOCKED MANUAL_REQUIRED mit festem Text, ohne Buchungsverweis und Loesung
    for (const id of ["inv-2446-m", "inv-2446-c"]) {
      const t = await dbInternal.postingTask.findFirst({
        where: { orgId: o, originId: id },
        select: { id: true, status: true, reasonCode: true, reasonText: true, journalEntryId: true, resolution: true, resolutionNote: true, postedAt: true },
      });
      expect(t).toMatchObject({
        status: "BLOCKED",
        reasonCode: "MANUAL_REQUIRED",
        reasonText: "Handbuchung storniert, neu von Hand buchen",
        journalEntryId: null,
        resolution: null,
        resolutionNote: null,
        postedAt: null,
      });
      const log = await dbInternal.changeLog.findFirst({ where: { orgId: o, entity: "POSTING_TASK", entityId: t?.id ?? "", action: "REOPEN_AFTER_REVERSAL" }, select: { diffJson: true } });
      expect(JSON.parse(log?.diffJson ?? "{}")).toMatchObject({ reasonCode: "MANUAL_REQUIRED", journalEntryId: id === "inv-2446-m" ? resolved : confirmed });
    }
    // Abgelehnte Stornos lassen ihre Aufgaben unberuehrt
    const d = await dbInternal.postingTask.findFirst({ where: { orgId: o, originId: "inv-2446-d" }, select: { status: true } });
    expect(d?.status).toBe("POSTED");
  });

  it("Buchungstag nach morgen (Berliner Tag) -> BOOKING_DATE_INVALID, morgen erlaubt", async () => {
    const o = await mkOrg("HB Datum");
    const now = new Date("2446-06-10T21:30:00.000Z"); // 10.06. 23:30 Berlin: morgen = 11.06.
    const entry = (date: string) => ({ mode: "ACCOUNTS" as const, debitAccount: 1360, creditAccount: 1200, amountCents: 100, ...BASE, date, idempotencyKey: key() });
    expect(await code(createManualEntry(o, entry("2446-06-12"), "tester", { now }))).toBe("BOOKING_DATE_INVALID");
    expect(await code(createManualEntry(o, entry("2446-06-11"), "tester", { now }))).toBe("OK");
  });

  it("Storno aus geschlossener Periode: Datum auf den 1. des naechsten offenen Monats verschoben", async () => {
    const o = await mkOrg("ST Periode");
    const m = await create(o, { mode: "ACCOUNTS", debitAccount: 1360, creditAccount: 1200, amountCents: 100, ...BASE, idempotencyKey: key() });
    for (const mo of [1, 2, 3]) await closePeriod(o, 2446, mo, "tester", { now: NOW });
    const rev = await reverseJournalEntry(o, m.id, { reason: "Nachtraeglich erkannt" }, "tester", { now: NOW });
    expect(rev.shifted).toBe(true);
    expect(rev.bookingDate.getTime()).toBe(berlinMidnight(2446, 4, 1).getTime());
    const e = await dbInternal.journalEntry.findUnique({ where: { id: rev.id }, select: { bookingDate: true } });
    expect(e?.bookingDate.getTime()).toBe(berlinMidnight(2446, 4, 1).getTime());
  });
});
