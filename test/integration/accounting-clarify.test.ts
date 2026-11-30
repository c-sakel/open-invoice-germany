/**
 * "Buchungen klären": Liste und Klär-Aktionen (Wiederholen, Konto nachtragen, Ausweichmonat, Handauflösung,
 * Ist-Gutschrift bestätigen, Erledigen ohne Buchung). Testjahr 2448.
 */
import { describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { verifyChain } from "@/domain/changelog";
import { AccountingError } from "@/domain/accounting/errors";
import { closePeriod, listPeriods } from "@/domain/accounting/period";
import { reverseJournalEntry } from "@/domain/accounting/manual-entry";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { docItemKey } from "@/domain/accounting/posting/outgoing";
import {
  addMissingAccount,
  bookInNextOpenMonth,
  confirmIstCredit,
  dismissTask,
  listClarifications,
  previewIstCredit,
  resolveManually,
  retryTasks,
} from "@/domain/accounting/clarify";
import { changeMapping, entriesFor, mkPostingInvoice, mkPostingOrg, pay, taskFor, type PostingTestOrg } from "../helpers/posting-fixtures";

const Y = 2448;
const d = (day: string) => new Date(`${Y}-${day}T10:00:00.000Z`);
const NOW = d("06-15");
const ACTOR = "tester";

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof AccountingError ? e.code : `OTHER:${String(e)}`;
  }
  return "OK";
}

const org = (name: string, opts: { taxation?: "SOLL" | "IST" } = {}) => mkPostingOrg({ year: Y, name, ...opts });
const run = (orgId: string) => runPostingTasks({ orgId, now: NOW });
const task = async (o: PostingTestOrg, origin: "INVOICE" | "PAYMENT", id: string) => (await taskFor(o.orgId, origin, id))!;
const full = (taskId: string) =>
  dbInternal.postingTask.findUniqueOrThrow({
    where: { id: taskId },
    select: { status: true, reasonCode: true, reasonText: true, attempts: true, retryAfter: true, journalEntryId: true, resolution: true, resolutionNote: true, bookingDateOverride: true },
  });
const logs = (orgId: string, entity: string) =>
  dbInternal.changeLog.findMany({ where: { orgId, entity }, orderBy: { id: "asc" }, select: { entityId: true, action: true, actor: true, diffJson: true } });

/** Aufgabe künstlich in einen Grund setzen (ohne Lauf). */
async function blockAs(taskId: string, reasonCode: string, reasonText = "Fest"): Promise<void> {
  await dbInternal.postingTask.update({ where: { id: taskId }, data: { status: "BLOCKED", reasonCode, reasonText, attempts: 1 }, select: { id: true } });
}

async function accountNo(orgId: string, where: { systemKey?: string; kind?: string }): Promise<number> {
  const a = await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId, archived: false, ...where }, select: { number: true }, orderBy: { number: "asc" } });
  return a.number;
}

describe("Liste", () => {
  it("Grund, fester Text, Aktionen, Quelle, Alter, Zähler; Filter, Seiten, Org-Scope", async () => {
    const o = await org("Klaeren Liste");
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", null, false);
    const a = await mkPostingInvoice(o, d("03-04"));
    const b = await mkPostingInvoice(o, d("03-05"));
    await run(o.orgId);
    const ta = await task(o, "INVOICE", a.id);
    expect(ta).toMatchObject({ status: "BLOCKED", reasonCode: "MAPPING_UNCONFIRMED" });
    // Freitext in der Datenbank erscheint nie: Grundtext kommt fest aus dem Code.
    await dbInternal.postingTask.update({ where: { id: ta.id }, data: { reasonText: "Geheim 4711 Kunde Müller" }, select: { id: true } });

    const created = (await dbInternal.postingTask.findUniqueOrThrow({ where: { id: ta.id }, select: { createdAt: true } })).createdAt;
    const list = await listClarifications(o.orgId, {}, { now: new Date(created.getTime() + 3 * 86_400_000 + 5000) });
    expect(list.total).toBe(2);
    expect(list.counts).toEqual({ total: 2, pending: 0, byReason: { MAPPING_UNCONFIRMED: 2 } });
    const item = list.items.find((i) => i.id === ta.id)!;
    expect(item).toMatchObject({
      origin: "INVOICE",
      status: "BLOCKED",
      reasonCode: "MAPPING_UNCONFIRMED",
      reasonText: "Kontenzuordnung nicht bestätigt",
      actions: ["RETRY"],
      ageDays: 3,
      retryAfter: null,
      source: { kind: "INVOICE", number: a.number, amountCents: a.grossCents },
    });
    expect(JSON.stringify(list)).not.toContain("Geheim");
    expect(item.source!.date.toISOString()).toBe(d("03-04").toISOString());

    // Filter und Seiten
    expect((await listClarifications(o.orgId, { reason: "PERIOD_CLOSED" })).items).toHaveLength(0);
    expect((await listClarifications(o.orgId, { status: "PENDING" })).items).toHaveLength(0);
    expect((await listClarifications(o.orgId, { reason: "MAPPING_UNCONFIRMED" })).total).toBe(2);
    const p1 = await listClarifications(o.orgId, { limit: 1 });
    expect(p1.items).toHaveLength(1);
    expect(p1.nextCursor).toBe(p1.items[0].id);
    const p2 = await listClarifications(o.orgId, { limit: 1, cursor: p1.nextCursor! });
    expect(p2.items.map((i) => i.id)).toEqual([p1.items.map((i) => i.id)[0] === ta.id ? (await task(o, "INVOICE", b.id)).id : ta.id]);
    expect(p2.nextCursor).toBeNull();
    expect(await code(listClarifications(o.orgId, { status: "PENDING", reason: "INTERNAL" }))).toBe("VALIDATION");
    expect(await code(listClarifications(o.orgId, { reason: "GIBT_ES_NICHT" as never }))).toBe("VALIDATION");

    // Fremde Firma sieht nichts und kennt den Cursor nicht
    const other = await org("Klaeren Fremd");
    expect((await listClarifications(other.orgId)).total).toBe(0);
    expect(await code(listClarifications(other.orgId, { cursor: ta.id }))).toBe("VALIDATION");
  }, 60_000);

  it("offene Aufgaben (PENDING) ohne Aktion, mit Zähler", async () => {
    const o = await org("Klaeren Offen");
    const a = await mkPostingInvoice(o, d("03-04"));
    const list = await listClarifications(o.orgId);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ status: "PENDING", reasonCode: null, reasonText: null, actions: [] });
    expect(list.counts).toEqual({ total: 1, pending: 1, byReason: {} });
    expect(list.items[0].source?.number).toBe(a.number);
  }, 60_000);
});

describe("falscher Status oder Grund -> TASK_STATE", () => {
  it("jede Aktion prüft Status und Grund; Aufgaben bleiben unverändert", async () => {
    const o = await org("Klaeren Zustand");
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", null, false);
    const a = await mkPostingInvoice(o, d("03-04"));
    await run(o.orgId);
    const t = await task(o, "INVOICE", a.id); // BLOCKED MAPPING_UNCONFIRMED
    const lines = [
      { accountNumber: 1200, side: "D" as const, amountCents: 100 },
      { accountNumber: 8400, side: "C" as const, amountCents: 100 },
    ];
    const before = JSON.stringify(await full(t.id));
    expect(await code(bookInNextOpenMonth(o.orgId, t.id, ACTOR, { now: NOW }))).toBe("TASK_STATE");
    expect(await code(resolveManually(o.orgId, t.id, { reason: "Grund für die Handbuchung", lines }, ACTOR, { now: NOW }))).toBe("TASK_STATE");
    expect(await code(dismissTask(o.orgId, t.id, { reason: "Grund fürs Erledigen" }, ACTOR, { now: NOW }))).toBe("TASK_STATE");
    expect(await code(previewIstCredit(o.orgId, t.id))).toBe("TASK_STATE");
    expect(await code(confirmIstCredit(o.orgId, t.id, ACTOR, { now: NOW }))).toBe("TASK_STATE");
    expect(JSON.stringify(await full(t.id))).toBe(before);

    // Erledigte oder offene Aufgabe: Wiederholen und alle anderen Aktionen -> TASK_STATE
    const other = await mkPostingInvoice(o, d("03-06"));
    const pending = await task(o, "INVOICE", other.id);
    await dbInternal.postingTask.update({ where: { id: pending.id }, data: { status: "POSTED" }, select: { id: true } });
    expect(await code(retryTasks(o.orgId, { ids: [pending.id] }, ACTOR, { now: NOW }))).toBe("TASK_STATE");
    expect(await code(retryTasks(o.orgId, { ids: [t.id, pending.id] }, ACTOR, { now: NOW }))).toBe("TASK_STATE");
    expect((await full(t.id)).status).toBe("BLOCKED");
    expect(await code(dismissTask(o.orgId, pending.id, { reason: "Grund fürs Erledigen" }, ACTOR, { now: NOW }))).toBe("TASK_STATE");
    expect(await code(resolveManually(o.orgId, pending.id, { reason: "Grund für die Handbuchung", lines }, ACTOR, { now: NOW }))).toBe("TASK_STATE");

    // Unbekannte und fremde Ids, ungültige Eingaben
    expect(await code(retryTasks(o.orgId, { ids: ["gibt-es-nicht"] }, ACTOR, { now: NOW }))).toBe("VALIDATION");
    const fremd = await org("Klaeren Zustand Fremd");
    expect(await code(retryTasks(fremd.orgId, { ids: [t.id] }, ACTOR, { now: NOW }))).toBe("VALIDATION");
    expect(await code(dismissTask(fremd.orgId, t.id, { reason: "Grund fürs Erledigen" }, ACTOR, { now: NOW }))).toBe("VALIDATION");
    expect(await code(retryTasks(o.orgId, { ids: [] }, ACTOR, { now: NOW }))).toBe("VALIDATION");
    expect(await code(retryTasks(o.orgId, { ids: [t.id] }, "", { now: NOW }))).toBe("VALIDATION");
  }, 60_000);

  it("ohne eingeschaltete Buchhaltung: NOT_ENABLED", async () => {
    const o = await mkPostingOrg({ year: Y, name: "Klaeren Aus", enabled: false });
    expect(await code(retryTasks(o.orgId, { ids: ["x"] }, ACTOR))).toBe("NOT_ENABLED");
    expect(await code(addMissingAccount(o.orgId, { number: 4711, name: "Test", kind: "REVENUE" }, ACTOR))).toBe("NOT_ENABLED");
  }, 60_000);
});

describe("Erneut versuchen", () => {
  it("nach Bestätigung der Zuordnung: Auswahl nach Grund und nach Ids, ChangeLog, nächster Lauf bucht", async () => {
    const o = await org("Klaeren Wiederholen");
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", null, false);
    const a = await mkPostingInvoice(o, d("03-04"));
    const b = await mkPostingInvoice(o, d("03-05"));
    await run(o.orgId);
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", 8400, true);
    // Wartezeit künstlich setzen: Aktion hebt sie auf (R2).
    await dbInternal.postingTask.updateMany({ where: { orgId: o.orgId }, data: { retryAfter: new Date("2999-01-01T00:00:00.000Z"), attempts: 4 } });

    expect(await retryTasks(o.orgId, { ids: [(await task(o, "INVOICE", a.id)).id] }, ACTOR, { now: NOW })).toEqual({ reset: 1, capped: false });
    expect(await full((await task(o, "INVOICE", a.id)).id)).toMatchObject({ status: "PENDING", reasonCode: null, reasonText: null, retryAfter: null, attempts: 0 });
    expect(await retryTasks(o.orgId, { reason: "MAPPING_UNCONFIRMED" }, ACTOR, { now: NOW })).toEqual({ reset: 1, capped: false });
    expect(await retryTasks(o.orgId, { reason: "MAPPING_UNCONFIRMED" }, ACTOR, { now: NOW })).toEqual({ reset: 0, capped: false });
    expect((await full((await task(o, "INVOICE", b.id)).id)).retryAfter).toBeNull();

    const ls = await logs(o.orgId, "POSTING_TASK");
    expect(ls.map((l) => l.action)).toEqual(["RETRY", "RETRY"]);
    expect(ls[0]).toMatchObject({ actor: ACTOR });
    expect(JSON.parse(ls[0].diffJson)).toMatchObject({ reasonCode: "MAPPING_UNCONFIRMED" });

    await run(o.orgId);
    expect(await task(o, "INVOICE", a.id)).toMatchObject({ status: "POSTED" });
    expect(await task(o, "INVOICE", b.id)).toMatchObject({ status: "POSTED" });
  }, 60_000);
});

describe("Konto nachtragen", () => {
  it("fehlendes Erlöskonto: Konto anlegen, betroffene Aufgaben wieder offen, nächster Lauf bucht", async () => {
    const o = await org("Klaeren Konto");
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", 8999, true);
    const a = await mkPostingInvoice(o, d("03-04"));
    const b = await mkPostingInvoice(o, d("03-05"));
    await run(o.orgId);
    expect(await task(o, "INVOICE", a.id)).toMatchObject({ status: "BLOCKED", reasonCode: "UNKNOWN_ACCOUNT" });
    // Eine nicht betroffene blockierte Aufgabe bleibt blockiert.
    const unrelated = await mkPostingInvoice(o, d("03-06"));
    await blockAs((await task(o, "INVOICE", unrelated.id)).id, "MANUAL_REQUIRED");

    const r = await addMissingAccount(o.orgId, { number: 8999, name: "Erlöse 19 %", kind: "REVENUE" }, ACTOR, { now: NOW });
    expect(r).toMatchObject({ number: 8999, released: 2 });
    expect(await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId: o.orgId, number: 8999 }, select: { name: true, kind: true, system: true, archived: true } })).toEqual({
      name: "Erlöse 19 %",
      kind: "REVENUE",
      system: false,
      archived: false,
    });
    expect((await full((await task(o, "INVOICE", a.id)).id)).status).toBe("PENDING");
    expect((await task(o, "INVOICE", unrelated.id)).status).toBe("BLOCKED");
    const cl = await logs(o.orgId, "LEDGER_ACCOUNT");
    expect(cl.map((l) => l.action)).toEqual(["CREATE"]);

    await run(o.orgId);
    expect(await task(o, "INVOICE", a.id)).toMatchObject({ status: "POSTED" });
    expect(await task(o, "INVOICE", b.id)).toMatchObject({ status: "POSTED" });
  }, 60_000);

  it("Eingabe: Nummer immer, Art oder Systemschlüssel nötig, nie überschreiben", async () => {
    const o = await org("Klaeren Konto Eingabe");
    const existing = await accountNo(o.orgId, { kind: "REVENUE" });
    expect(await code(addMissingAccount(o.orgId, { number: existing, name: "Doppelt", kind: "REVENUE" }, ACTOR, { now: NOW }))).toBe("VALIDATION");
    expect(await code(addMissingAccount(o.orgId, { number: 4712, name: "Ohne Art" }, ACTOR, { now: NOW }))).toBe("VALIDATION");
    expect(await code(addMissingAccount(o.orgId, { name: "Ohne Nummer", kind: "REVENUE" } as never, ACTOR, { now: NOW }))).toBe("VALIDATION");
    expect(await code(addMissingAccount(o.orgId, { number: 4712, name: "", kind: "REVENUE" }, ACTOR, { now: NOW }))).toBe("VALIDATION");
    expect(await code(addMissingAccount(o.orgId, { systemKey: "GIBT_ES_NICHT", number: 4712, name: "X" }, ACTOR, { now: NOW }))).toBe("VALIDATION");
    // Systemschlüssel bereits vergeben
    expect(await code(addMissingAccount(o.orgId, { systemKey: "RECEIVABLES", number: 4712, name: "X" }, ACTOR, { now: NOW }))).toBe("VALIDATION");
    // Systemschlüssel aus der Vorlage (optional, nicht vorhanden): Art und Steuerschlüssel aus der Vorlage
    const r = await addMissingAccount(o.orgId, { systemKey: "VAT_OUT_IGE_7", number: 4713, name: "USt ig. Erwerb 7 %" }, ACTOR, { now: NOW });
    expect(r.number).toBe(4713);
    expect(await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId: o.orgId, number: 4713 }, select: { systemKey: true, kind: true, system: true } })).toEqual({
      systemKey: "VAT_OUT_IGE_7",
      kind: "TAX",
      system: true,
    });
    expect(await dbInternal.ledgerAccount.count({ where: { orgId: o.orgId, number: 4712 } })).toBe(0);
  }, 60_000);
});

describe("Im nächsten offenen Monat buchen", () => {
  it("geschlossener Monat: Ausweichdatum, Buchung mit Datum, Belegdatum unverändert; überspringt geschlossene Folgemonate", async () => {
    const o = await org("Klaeren Ausweichmonat");
    for (const m of [1, 2]) await closePeriod(o.orgId, Y, m, ACTOR, { now: d("04-01") });
    const inv = await mkPostingInvoice(o, d("01-10"));
    await run(o.orgId);
    const t = await task(o, "INVOICE", inv.id);
    expect(t).toMatchObject({ status: "BLOCKED", reasonCode: "PERIOD_CLOSED" });

    const r = await bookInNextOpenMonth(o.orgId, t.id, ACTOR, { now: d("04-01") });
    expect(r.bookingDate.toISOString()).toBe(berlinMidnight(Y, 3, 1).toISOString());
    expect(await full(t.id)).toMatchObject({ status: "PENDING", reasonCode: null, retryAfter: null, attempts: 0, bookingDateOverride: r.bookingDate });
    const ls = await logs(o.orgId, "POSTING_TASK");
    expect(ls.at(-1)).toMatchObject({ entityId: t.id, action: "BOOK_NEXT_OPEN_MONTH", actor: ACTOR });
    expect(JSON.parse(ls.at(-1)!.diffJson)).toMatchObject({ reasonCode: "PERIOD_CLOSED" });

    await run(o.orgId);
    expect(await task(o, "INVOICE", inv.id)).toMatchObject({ status: "POSTED" });
    const [e] = await entriesFor(o.orgId, "INVOICE", inv.id);
    expect(e.bookingDate.toISOString()).toBe(berlinMidnight(Y, 3, 1).toISOString());
    const stored = await dbInternal.journalEntry.findFirstOrThrow({ where: { id: e.id }, select: { documentDate: true } });
    expect(stored.documentDate.getTime()).toBeLessThan(berlinMidnight(Y, 2, 1).getTime());
  }, 60_000);

  it("nur offene Folgemonate: erster offener Monat; kein offener Monat bis zum Folgemonat -> NO_OPEN_PERIOD", async () => {
    const o = await org("Klaeren Ausweichmonat Grenze");
    await closePeriod(o.orgId, Y, 1, ACTOR, { now: d("03-01") });
    const inv = await mkPostingInvoice(o, d("01-10"));
    await run(o.orgId);
    const t = await task(o, "INVOICE", inv.id);
    // Laufender Monat Januar: Folgemonat Februar ist die Grenze und offen.
    const r = await bookInNextOpenMonth(o.orgId, t.id, ACTOR, { now: d("01-20") });
    expect(r.bookingDate.toISOString()).toBe(berlinMidnight(Y, 2, 1).toISOString());

    // Offene Aufgabe mit Ausweichdatum Februar: Februar nicht schliessbar
    expect(await code(closePeriod(o.orgId, Y, 2, ACTOR, { now: d("03-01") }))).toBe("PERIOD_OPEN_TASKS");
    // Februar geschlossen und nichts danach in Reichweite
    await dbInternal.postingTask.update({ where: { id: t.id }, data: { status: "BLOCKED", reasonCode: "PERIOD_CLOSED", reasonText: "Fest", bookingDateOverride: null }, select: { id: true } });
    await closePeriod(o.orgId, Y, 2, ACTOR, { now: d("03-01") });
    expect(await code(bookInNextOpenMonth(o.orgId, t.id, ACTOR, { now: d("01-20") }))).toBe("NO_OPEN_PERIOD");
    expect((await full(t.id)).status).toBe("BLOCKED");
  }, 60_000);
});

describe("Von Hand buchen", () => {
  it("Fremdwährungszahlung: Buchung mit Herkunft Zahlung, Lösung MANUAL, ChangeLog; zweite Buchung -> DUPLICATE_ORIGIN; nach Storno neue Buchung #1", async () => {
    const o = await org("Klaeren Hand Zahlung");
    const inv = await mkPostingInvoice(o, d("03-04"));
    await run(o.orgId);
    const p = await pay(o, inv.id, inv.grossCents, d("03-07"));
    // Zahlung in Fremdwährung ist nicht automatisch buchbar: Aufgabe wie im Lauf blockieren, die Rechnung ist gebucht.
    const pt = await task(o, "PAYMENT", p.recorded.id);
    await blockAs(pt.id, "MANUAL_REQUIRED", "Zahlung in Fremdwaehrung");
    const [invEntry] = await entriesFor(o.orgId, "INVOICE", inv.id);
    const receivable = invEntry.lines.find((l) => l.side === "D")!;
    const money = await accountNo(o.orgId, { kind: "MONEY" });

    const lines = [
      { accountNumber: money, side: "D" as const, amountCents: receivable.amountCents },
      { accountNumber: receivable.accountNumber, side: "C" as const, amountCents: receivable.amountCents, settlesEntryId: invEntry.id },
    ];
    const res = await resolveManually(o.orgId, pt.id, { reason: "EUR-Betrag laut Kontoauszug", lines }, ACTOR, { now: NOW });
    expect(await full(pt.id)).toMatchObject({ status: "POSTED", reasonCode: null, resolution: "MANUAL", resolutionNote: "EUR-Betrag laut Kontoauszug", journalEntryId: res.journalEntryId });
    const e = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: res.journalEntryId }, select: { origin: true, originId: true, originKey: true, reason: true, actor: true, bookingDate: true, documentDate: true } });
    expect(e).toMatchObject({ origin: "PAYMENT", originId: p.recorded.id, originKey: `PAYMENT:${p.recorded.id}#0`, reason: "EUR-Betrag laut Kontoauszug", actor: ACTOR });
    expect(e.bookingDate.toISOString()).toBe(berlinMidnight(Y, 3, 7).toISOString());

    expect(await code(resolveManually(o.orgId, pt.id, { reason: "Noch einmal von Hand", lines }, ACTOR, { now: NOW }))).toBe("DUPLICATE_ORIGIN");
    expect((await full(pt.id)).journalEntryId).toBe(res.journalEntryId);

    await reverseJournalEntry(o.orgId, res.journalEntryId, { reason: "Falscher Betrag erfasst" }, ACTOR, { now: NOW });
    // Storno der Handbuchung: Aufgabe wieder BLOCKED, sichtbar unter "Buchungen klären", Monat nicht schließbar
    expect(await full(pt.id)).toMatchObject({ status: "BLOCKED", reasonCode: "MANUAL_REQUIRED", journalEntryId: null, resolution: null });
    const listed = (await listClarifications(o.orgId)).items.find((i) => i.id === pt.id);
    expect(listed).toMatchObject({ status: "BLOCKED", reasonCode: "MANUAL_REQUIRED" });
    expect(listed?.actions).toContain("RESOLVE_MANUALLY");
    for (const m of [1, 2]) await closePeriod(o.orgId, Y, m, ACTOR, { now: NOW });
    expect(await code(closePeriod(o.orgId, Y, 3, ACTOR, { now: NOW }))).toBe("PERIOD_OPEN_TASKS");
    const again = await resolveManually(o.orgId, pt.id, { reason: "Neu von Hand gebucht", lines }, ACTOR, { now: NOW });
    expect(again.journalEntryId).not.toBe(res.journalEntryId);
    expect((await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: again.journalEntryId }, select: { originKey: true } })).originKey).toBe(`PAYMENT:${p.recorded.id}#1`);
    expect(await full(pt.id)).toMatchObject({ status: "POSTED", journalEntryId: again.journalEntryId, resolution: "MANUAL", resolutionNote: "Neu von Hand gebucht" });
  }, 60_000);

  it("Rechnung von Hand: Kennzahlen aus dem Steuerschlüssel, wartende Zahlung wird freigegeben, Kette gültig", async () => {
    const o = await org("Klaeren Hand Rechnung");
    const inv = await mkPostingInvoice(o, d("03-04"));
    const p = await pay(o, inv.id, inv.grossCents, d("03-07"));
    const it = await task(o, "INVOICE", inv.id);
    await blockAs(it.id, "MANUAL_REQUIRED", "Fremdwaehrung");
    await run(o.orgId);
    const pt = await task(o, "PAYMENT", p.recorded.id);
    expect(pt).toMatchObject({ status: "BLOCKED", reasonCode: "DEPENDENCY" });

    const receivables = await accountNo(o.orgId, { systemKey: "RECEIVABLES" });
    const vat = await accountNo(o.orgId, { systemKey: "VAT_OUT_19" });
    const revenue = await accountNo(o.orgId, { kind: "REVENUE" });
    // Steuerzeile ohne Basis ist ungültig: nichts gebucht, nichts verändert.
    const bad = [
      { accountNumber: receivables, side: "D" as const, amountCents: inv.grossCents },
      { accountNumber: revenue, side: "C" as const, amountCents: 10000, taxCode: "UST19" },
      { accountNumber: vat, side: "C" as const, amountCents: inv.grossCents - 10000, taxCode: "UST19" },
    ];
    expect(await code(resolveManually(o.orgId, it.id, { reason: "Rechnung in Fremdwährung", lines: bad }, ACTOR, { now: NOW }))).toBe("VALIDATION");
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "INVOICE", originId: inv.id } })).toBe(0);
    expect((await full(it.id)).status).toBe("BLOCKED");
    // Unbekanntes Konto, unausgeglichen
    expect(await code(resolveManually(o.orgId, it.id, { reason: "Rechnung in Fremdwährung", lines: [{ ...bad[0], accountNumber: 12345678 }, bad[1]] }, ACTOR, { now: NOW }))).toBe("ACCOUNT_UNKNOWN");
    expect(await code(resolveManually(o.orgId, it.id, { reason: "Rechnung in Fremdwährung", lines: [bad[0], bad[1]] }, ACTOR, { now: NOW }))).toBe("UNBALANCED");
    expect(await code(resolveManually(o.orgId, it.id, { reason: "kurz", lines: bad }, ACTOR, { now: NOW }))).toBe("VALIDATION");

    const good = [bad[0], bad[1], { ...bad[2], vatBaseCents: 10000 }];
    // Gewähltes Datum: nicht vor dem Belegdatum, nicht nach morgen (Berliner Tage)
    expect(await code(resolveManually(o.orgId, it.id, { reason: "Rechnung in Fremdwährung", lines: good, date: `${Y}-03-03` }, ACTOR, { now: NOW }))).toBe("BOOKING_DATE_INVALID");
    expect(await code(resolveManually(o.orgId, it.id, { reason: "Rechnung in Fremdwährung", lines: good, date: `${Y}-06-17` }, ACTOR, { now: NOW }))).toBe("BOOKING_DATE_INVALID");
    expect((await full(it.id)).status).toBe("BLOCKED");
    const res = await resolveManually(o.orgId, it.id, { reason: "Rechnung in Fremdwährung", lines: good }, ACTOR, { now: NOW });
    // Forderungszeile trägt den Kunden der Rechnung, übrige Zeilen nicht
    const customers = await dbInternal.journalLine.findMany({ where: { entryId: res.journalEntryId }, orderBy: { lineNo: "asc" }, select: { customerId: true } });
    expect(customers.map((c) => c.customerId)).toEqual([o.customerId, null, null]);
    const el = await dbInternal.journalLine.findMany({ where: { entryId: res.journalEntryId }, orderBy: { lineNo: "asc" }, select: { accountNumber: true, side: true, amountCents: true, vatKz: true, vatBaseCents: true, taxCode: true } });
    expect(el.map((l) => [l.accountNumber, l.side, l.amountCents, l.vatKz, l.vatBaseCents])).toEqual([
      [receivables, "D", inv.grossCents, null, null],
      [revenue, "C", 10000, null, null],
      [vat, "C", inv.grossCents - 10000, "81", 10000],
    ]);
    expect(await full(it.id)).toMatchObject({ status: "POSTED", resolution: "MANUAL", journalEntryId: res.journalEntryId });
    // Zahlung wartet nicht mehr: wieder offen
    expect(await full(pt.id)).toMatchObject({ status: "PENDING", reasonCode: null });
    await run(o.orgId);
    expect((await full(pt.id)).status).toBe("POSTED");

    // Storno der Handbuchung: Rechnung gilt wieder als ungebucht, Aufgabe blockiert den Monat
    await reverseJournalEntry(o.orgId, res.journalEntryId, { reason: "Kurs falsch angesetzt" }, ACTOR, { now: NOW });
    expect(await full(it.id)).toMatchObject({ status: "BLOCKED", reasonCode: "MANUAL_REQUIRED" });
    const march = (await listPeriods(o.orgId, { year: Y }))[2];
    expect(march).toMatchObject({ blockedTasks: 1, unbookedDocuments: 1 });

    const ls = await logs(o.orgId, "POSTING_TASK");
    expect(ls.find((l) => l.action === "RESOLVE_MANUALLY")).toMatchObject({ entityId: it.id, actor: ACTOR });
    expect(JSON.parse(ls.find((l) => l.action === "RESOLVE_MANUALLY")!.diffJson)).toMatchObject({ reasonCode: "MANUAL_REQUIRED", reason: "Rechnung in Fremdwährung", journalEntryId: res.journalEntryId });
    const all = await dbInternal.changeLog.findMany({ where: { orgId: o.orgId }, orderBy: { id: "asc" }, select: { entity: true, entityId: true, action: true, actor: true, at: true, diffJson: true, prevHash: true, hash: true } });
    const chain = all.map((l) => ({ prevHash: l.prevHash, hash: l.hash, payload: { entity: l.entity, entityId: l.entityId, action: l.action, actor: l.actor, at: l.at.toISOString(), diff: JSON.parse(l.diffJson) as unknown } }));
    expect(verifyChain(chain)).toEqual({ valid: true, brokenIndex: null });
  }, 60_000);

  it("Altexport: Handbuchung eines schon übergebenen Belegs wird als LEGACY vermerkt", async () => {
    const o = await org("Klaeren Hand Altexport");
    const inv = await mkPostingInvoice(o, d("03-04"));
    const it = await task(o, "INVOICE", inv.id);
    await blockAs(it.id, "MANUAL_REQUIRED");
    const ex = await dbInternal.datevExport.create({
      data: { orgId: o.orgId, mode: "PERIOD", fromMonth: `${Y}-03`, toMonth: `${Y}-03`, lineCount: 1, itemCount: 1, manualCount: 0, debtorCount: 0, sha256: "0".repeat(64), archivePath: "x", filesJson: "[]", settingsJson: "{}", createdBy: "test" },
      select: { id: true },
    });
    await dbInternal.datevExportItem.create({
      data: { orgId: o.orgId, exportId: ex.id, itemKey: docItemKey(inv.id), invoiceId: inv.id, month: `${Y}-03`, status: "EXPORTED", lineCount: 1, amountCents: inv.grossCents },
      select: { id: true },
    });
    const receivables = await accountNo(o.orgId, { systemKey: "RECEIVABLES" });
    const revenue = await accountNo(o.orgId, { kind: "REVENUE" });
    const res = await resolveManually(
      o.orgId,
      it.id,
      { reason: "Rechnung von Hand gebucht", lines: [{ accountNumber: receivables, side: "D", amountCents: 500 }, { accountNumber: revenue, side: "C", amountCents: 500 }] },
      ACTOR,
      { now: NOW },
    );
    expect(await dbInternal.journalExportItem.findMany({ where: { journalEntryId: res.journalEntryId }, select: { kind: true, datevExportId: true } })).toEqual([{ kind: "LEGACY", datevExportId: ex.id }]);
  }, 60_000);

  it("Erledigen ohne Buchung: nur mit Begründung, SKIPPED DISMISSED; danach lässt sich die Periode schließen", async () => {
    const o = await org("Klaeren Erledigen");
    const inv = await mkPostingInvoice(o, d("01-10"));
    const t = await task(o, "INVOICE", inv.id);
    await blockAs(t.id, "DIFFERENZ");
    expect(await code(closePeriod(o.orgId, Y, 1, ACTOR, { now: d("03-01") }))).toBe("PERIOD_OPEN_TASKS");

    expect(await code(dismissTask(o.orgId, t.id, { reason: "" }, ACTOR, { now: NOW }))).toBe("VALIDATION");
    expect(await code(dismissTask(o.orgId, t.id, { reason: "zu kurz" }, ACTOR, { now: NOW }))).toBe("VALIDATION");
    expect(await code(dismissTask(o.orgId, t.id, {} as never, ACTOR, { now: NOW }))).toBe("VALIDATION");
    expect((await full(t.id)).status).toBe("BLOCKED");

    await dismissTask(o.orgId, t.id, { reason: "Differenzbesteuerung läuft in der Kanzlei" }, ACTOR, { now: NOW });
    expect(await full(t.id)).toMatchObject({
      status: "SKIPPED",
      reasonCode: "DISMISSED",
      reasonText: "Vom Bediener verworfen, wird nicht gebucht",
      resolution: "DISMISSED",
      resolutionNote: "Differenzbesteuerung läuft in der Kanzlei",
      retryAfter: null,
    });
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } })).toBe(0);
    const ls = await logs(o.orgId, "POSTING_TASK");
    expect(ls.at(-1)).toMatchObject({ action: "DISMISS", entityId: t.id });
    expect(JSON.parse(ls.at(-1)!.diffJson)).toMatchObject({ reasonCode: "DIFFERENZ", reason: "Differenzbesteuerung läuft in der Kanzlei" });
    // Zweites Erledigen: Aufgabe ist nicht mehr blockiert
    expect(await code(dismissTask(o.orgId, t.id, { reason: "Differenzbesteuerung läuft in der Kanzlei" }, ACTOR, { now: NOW }))).toBe("TASK_STATE");
    await closePeriod(o.orgId, Y, 1, ACTOR, { now: d("03-01") });
  }, 60_000);
});

describe("Abhängige Aufgaben erledigen", () => {
  it("Rechnung erledigt -> Zahlung erledigbar (nicht vorher), Monat schließbar; Wiederholen blockiert nicht endlos", async () => {
    const o = await org("Klaeren Abhaengig");
    const inv = await mkPostingInvoice(o, d("01-10"));
    const p = await pay(o, inv.id, inv.grossCents, d("01-12"));
    const it = await task(o, "INVOICE", inv.id);
    await blockAs(it.id, "MANUAL_REQUIRED");
    await run(o.orgId);
    const pt = await task(o, "PAYMENT", p.recorded.id);
    expect(pt).toMatchObject({ status: "BLOCKED", reasonCode: "DEPENDENCY" });
    expect((await listClarifications(o.orgId)).items.find((i) => i.id === pt.id)!.actions).toEqual(["RETRY", "DISMISS"]);

    // Quelle noch offen: Erledigen der Zahlung nicht möglich
    expect(await code(dismissTask(o.orgId, pt.id, { reason: "Rechnung wird nicht gebucht" }, ACTOR, { now: NOW }))).toBe("TASK_STATE");
    await dismissTask(o.orgId, it.id, { reason: "Rechnung wird nicht gebucht" }, ACTOR, { now: NOW });
    expect(await code(dismissTask(o.orgId, pt.id, { reason: "" }, ACTOR, { now: NOW }))).toBe("VALIDATION");
    expect(await code(closePeriod(o.orgId, Y, 1, ACTOR, { now: d("03-01") }))).toBe("PERIOD_OPEN_TASKS");
    await dismissTask(o.orgId, pt.id, { reason: "Rechnung wird nicht gebucht" }, ACTOR, { now: NOW });
    expect(await full(pt.id)).toMatchObject({ status: "SKIPPED", reasonCode: "DISMISSED", resolution: "DISMISSED" });
    expect((await logs(o.orgId, "POSTING_TASK")).filter((l) => l.action === "DISMISS")).toHaveLength(2);
    await closePeriod(o.orgId, Y, 1, ACTOR, { now: d("03-01") });
  }, 60_000);

  it("Rechnung gebucht, Zahlung wartet noch -> Erledigen der Zahlung abgelehnt (erst erneut versuchen)", async () => {
    const o = await org("Klaeren Abhaengig Gebucht");
    const inv = await mkPostingInvoice(o, d("01-10"));
    const p = await pay(o, inv.id, inv.grossCents, d("01-12"));
    const it = await task(o, "INVOICE", inv.id);
    await blockAs(it.id, "MANUAL_REQUIRED");
    await run(o.orgId);
    const pt = await task(o, "PAYMENT", p.recorded.id);
    expect(pt).toMatchObject({ status: "BLOCKED", reasonCode: "DEPENDENCY" });
    // Rechnung wird gebucht, die Freigabe der Zahlung ist (künstlich) noch nicht gelaufen
    await dbInternal.postingTask.update({ where: { id: it.id }, data: { status: "PENDING", reasonCode: null, reasonText: null }, select: { id: true } });
    await runPostingTasks({ orgId: o.orgId, now: NOW, limit: 1 });
    expect((await full(it.id)).status).toBe("POSTED");
    await blockAs(pt.id, "DEPENDENCY");
    expect(await code(dismissTask(o.orgId, pt.id, { reason: "Zahlung wird nicht gebucht" }, ACTOR, { now: NOW }))).toBe("TASK_STATE");
    expect((await full(pt.id)).status).toBe("BLOCKED");
  }, 60_000);
});

describe("Ist-Gutschrift nach Umbuchung", () => {
  it("Vorschau = Buchung, Bestätigung mit Lösung CONFIRMED, Digest schützt vor abweichender Planung", async () => {
    const o = await org("Klaeren Ist Gutschrift", { taxation: "IST" });
    const inv = await mkPostingInvoice(o, d("03-04"));
    await run(o.orgId);
    await pay(o, inv.id, 5000, d("03-07"));
    await run(o.orgId);
    const cancelled = await cancelInvoice(inv.id, { orgId: o.orgId, now: d("03-09") });
    expect(cancelled).toBeTruthy();
    await run(o.orgId);
    const credit = await dbInternal.invoice.findFirstOrThrow({ where: { orgId: o.orgId, correctsInvoiceId: inv.id, type: "CREDIT_NOTE" }, select: { id: true } });
    const t = await task(o, "INVOICE", credit.id);
    expect(t).toMatchObject({ status: "BLOCKED", reasonCode: "IST_CREDIT_AFTER_PAYMENT" });
    expect((await listClarifications(o.orgId)).items.find((i) => i.id === t.id)!.actions).toEqual(["PREVIEW_IST_CREDIT", "CONFIRM_IST_CREDIT", "RESOLVE_MANUALLY", "DISMISS", "RETRY"]);

    const preview = await previewIstCredit(o.orgId, t.id);
    if (preview.kind !== "BOOK") throw new Error("Vorschau blockiert");
    expect(preview.lines.length).toBeGreaterThanOrEqual(3);
    // Soll = Haben
    const sum = (s: "D" | "C") => preview.lines.filter((l) => l.side === s).reduce((a, l) => a + l.amountCents, 0);
    expect(sum("D")).toBe(sum("C"));
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "INVOICE", originId: credit.id } })).toBe(0); // Vorschau schreibt nichts
    expect((await full(t.id)).status).toBe("BLOCKED");

    expect(await code(confirmIstCredit(o.orgId, t.id, ACTOR, { now: NOW, digest: "0".repeat(64) }))).toBe("VALIDATION");
    expect((await full(t.id)).status).toBe("BLOCKED");

    const res = await confirmIstCredit(o.orgId, t.id, ACTOR, { now: NOW, digest: preview.digest });
    const booked = await dbInternal.journalLine.findMany({
      where: { entryId: res.journalEntryId },
      orderBy: { lineNo: "asc" },
      select: { accountNumber: true, side: true, amountCents: true, taxCode: true, vatKz: true, vatBaseCents: true },
    });
    expect(booked).toEqual(preview.lines);
    const e = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: res.journalEntryId }, select: { origin: true, originId: true, bookingDate: true } });
    expect(e).toMatchObject({ origin: "INVOICE", originId: credit.id });
    expect(e.bookingDate.toISOString()).toBe(preview.bookingDate.toISOString());
    expect(await full(t.id)).toMatchObject({ status: "POSTED", resolution: "CONFIRMED", journalEntryId: res.journalEntryId, reasonCode: null });
    const log = (await logs(o.orgId, "POSTING_TASK")).at(-1)!;
    expect(log).toMatchObject({ action: "CONFIRM_IST_CREDIT", entityId: t.id });
    expect(await code(confirmIstCredit(o.orgId, t.id, ACTOR, { now: NOW }))).toBe("TASK_STATE");
    expect(await code(previewIstCredit(o.orgId, t.id))).toBe("TASK_STATE");

    // Storno der bestätigten Buchung ist erlaubt; neue Handbuchung folgt über resolveManually (#1).
    await reverseJournalEntry(o.orgId, res.journalEntryId, { reason: "Aufteilung abweichend" }, ACTOR, { now: NOW });
    const money = await accountNo(o.orgId, { kind: "MONEY" });
    const receivables = await accountNo(o.orgId, { systemKey: "RECEIVABLES" });
    const again = await resolveManually(o.orgId, t.id, { reason: "Von Hand neu aufgeteilt", lines: [{ accountNumber: receivables, side: "D", amountCents: 100 }, { accountNumber: money, side: "C", amountCents: 100 }] }, ACTOR, { now: NOW });
    expect((await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: again.journalEntryId }, select: { originKey: true } })).originKey).toBe(`INVOICE:${credit.id}#1`);
    expect(await full(t.id)).toMatchObject({ resolution: "MANUAL", journalEntryId: again.journalEntryId });
  }, 120_000);
});
