/**
 * Buchhaltungs-Oberfläche 24b2: Kern der Actions (Klären, Perioden, Handbuchung, Storno) mit festen Texten,
 * Sitzungs- und Ursprungsprüfung der Actions. Testjahr 2452.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { listPeriods } from "@/domain/accounting/period";
import { getAccountingStatus } from "@/domain/accounting/settings";
import { buildResolveLines } from "@/components/accounting/accounting-ui";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import {
  addAccountCore,
  bookNextOpenMonthCore,
  clarifyCountCore,
  closePeriodCore,
  createManualEntryCore,
  dismissTaskCore,
  handOverPeriodCore,
  previewIstCreditCore,
  reopenPeriodCore,
  resolveManuallyCore,
  retryClarifyCore,
  reverseEntryCore,
} from "@/components/accounting/accounting-actions-core";
import { changeMapping, mkPostingInvoice, mkPostingOrg, taskFor, type PostingTestOrg } from "../helpers/posting-fixtures";

vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000" }) }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => null }));

const Y = 2452;
const d = (day: string) => new Date(`${Y}-${day}T10:00:00.000Z`);
const NOW = d("06-15");
const ACTOR = "tester";
const org = (name: string, enabled = true) => mkPostingOrg({ year: Y, name, enabled });
const task = async (o: PostingTestOrg, id: string) => (await taskFor(o.orgId, "INVOICE", id))!;
const status = (id: string) => dbInternal.postingTask.findUniqueOrThrow({ where: { id }, select: { status: true, reasonCode: true, resolution: true, resolutionNote: true } });

async function blockAs(taskId: string, reasonCode: string): Promise<void> {
  await dbInternal.postingTask.update({ where: { id: taskId }, data: { status: "BLOCKED", reasonCode, reasonText: "Fest", attempts: 1 }, select: { id: true } });
}

async function accountNo(orgId: string, where: { systemKey?: string; kind?: string }): Promise<number> {
  const a = await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId, archived: false, ...where }, select: { number: true }, orderBy: { number: "asc" } });
  return a.number;
}

let main: PostingTestOrg;
beforeAll(async () => {
  main = await org("UI24b2 Hauptfirma");
}, 60_000);

describe("Actions verlangen eine Sitzung", () => {
  it("jede neue Action ohne Sitzung abgewiesen, keine Schreibwirkung", async () => {
    const a = await import("@/app/actions/accounting");
    const before = await dbInternal.journalEntry.count({ where: { orgId: main.orgId } });
    const calls = [
      a.retryClarifyAction({ ids: ["x"] }),
      a.addMissingAccountAction({}),
      a.bookNextOpenMonthAction({}),
      a.resolveTaskManuallyAction({}),
      a.previewIstCreditAction({}),
      a.confirmIstCreditAction({}),
      a.dismissTaskAction({}),
      a.closePeriodAction({ year: Y, month: 1 }),
      a.reopenPeriodAction({}),
      a.handOverPeriodAction({ year: Y, month: 1 }),
      a.createManualEntryAction({}),
      a.reverseEntryAction({}),
      a.loadClarifyCountAction(),
    ];
    for (const c of calls) await expect(c).rejects.toThrow("Nicht angemeldet.");
    expect(await dbInternal.journalEntry.count({ where: { orgId: main.orgId } })).toBe(before);
  });

  it("fremder Ursprung wird mit festem Text abgewiesen (auch bei der Zähler-Action: 0)", async () => {
    const h = await import("next/headers");
    const spy = vi.spyOn(h, "headers").mockResolvedValue(new Headers({ host: "localhost:3000", "sec-fetch-site": "cross-site" }) as unknown as Awaited<ReturnType<typeof h.headers>>);
    const a = await import("@/app/actions/accounting");
    expect(await a.closePeriodAction({ year: Y, month: 1 })).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    expect(await a.createManualEntryAction({})).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    expect(await a.loadClarifyCountAction()).toEqual({ enabled: false, count: 0 });
    spy.mockRestore();
  });
});

describe("Klären", () => {
  it("Erneut versuchen nach Grund und nach Ids; fremde Ids und leere Auswahl mit festem Text", async () => {
    const o = await org("UI24b2 Retry");
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", null, false);
    const a = await mkPostingInvoice(o, d("03-04"));
    const b = await mkPostingInvoice(o, d("03-05"));
    await runPostingTasks({ orgId: o.orgId, now: NOW });
    const ta = await task(o, a.id);
    expect(ta).toMatchObject({ status: "BLOCKED", reasonCode: "MAPPING_UNCONFIRMED" });
    expect(await clarifyCountCore(o.orgId)).toEqual({ enabled: true, count: 2 });

    const r1 = await retryClarifyCore(o.orgId, ACTOR, { ids: [ta.id] }, { now: NOW });
    expect(r1).toEqual({ ok: true, data: { reset: 1, capped: false } });
    expect((await status(ta.id)).status).toBe("PENDING");
    const r2 = await retryClarifyCore(o.orgId, ACTOR, { reason: "MAPPING_UNCONFIRMED" }, { now: NOW });
    expect(r2).toEqual({ ok: true, data: { reset: 1, capped: false } });
    expect((await status((await task(o, b.id)).id)).status).toBe("PENDING");

    expect(await retryClarifyCore(o.orgId, ACTOR, { ids: [] })).toEqual({ ok: false, error: "Keine Aufgabe ausgewählt" });
    const fremd = await org("UI24b2 Retry Fremd");
    expect(await retryClarifyCore(fremd.orgId, ACTOR, { ids: [ta.id] })).toEqual({ ok: false, error: "Die Eingabe ist ungültig." });
    expect(await retryClarifyCore(o.orgId, ACTOR, { reason: "GIBT_ES_NICHT" })).toEqual({ ok: false, error: "Auswahl ungültig" });
  }, 60_000);

  it("Konto nachtragen löst die Aufgabe; Eingaben und Zustand geprüft", async () => {
    const o = await org("UI24b2 Konto");
    const inv = await mkPostingInvoice(o, d("03-04"));
    const t = await task(o, inv.id);
    await blockAs(t.id, "UNKNOWN_ACCOUNT");
    expect(await addAccountCore(o.orgId, ACTOR, { number: 4711, name: "", kind: "EXPENSE" })).toEqual({ ok: false, error: "Kontobezeichnung: 1 bis 60 Zeichen" });
    expect(await addAccountCore(o.orgId, ACTOR, { number: 4711, name: "Neu" })).toEqual({ ok: false, error: "Kontoart wählen" });
    const r = await addAccountCore(o.orgId, ACTOR, { number: 94711, name: "Nachgetragen", kind: "EXPENSE" }, { now: NOW });
    expect(r).toEqual({ ok: true, data: { number: 94711, released: 1 } });
    expect((await status(t.id)).status).toBe("PENDING");
    // gleiche Nummer nie überschreiben
    expect((await addAccountCore(o.orgId, ACTOR, { number: 94711, name: "Nochmal", kind: "EXPENSE" }, { now: NOW })).ok).toBe(false);
  }, 60_000);

  it("Fehlendes Systemkonto nachtragen: Schlüssel aus dem Kontenrahmen, Aufgabe wird frei und blockiert nicht erneut wegen Art/Vorlage", async () => {
    const o = await org("UI24b2 Systemkonto");
    const gap = (await getAccountingStatus(o.orgId)).missingAccounts.optional[0];
    expect(gap).toBeDefined();
    const inv = await mkPostingInvoice(o, d("03-04"));
    const t = await task(o, inv.id);
    await blockAs(t.id, "MISSING_TAX_ACCOUNT");
    const r = await addAccountCore(o.orgId, ACTOR, { number: 95001, name: gap.name, systemKey: gap.systemKey }, { now: NOW });
    expect(r).toEqual({ ok: true, data: { number: 95001, released: 1 } });
    const acc = await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId: o.orgId, number: 95001 }, select: { systemKey: true, system: true, kind: true } });
    expect(acc).toMatchObject({ systemKey: gap.systemKey, system: true, kind: gap.kind });
    expect((await getAccountingStatus(o.orgId)).missingAccounts.optional.some((g) => g.systemKey === gap.systemKey)).toBe(false);
    // unbekannter Systemschlüssel und weder Schlüssel noch Kontoart
    expect((await addAccountCore(o.orgId, ACTOR, { number: 95002, name: "X", systemKey: "GIBT_ES_NICHT" }, { now: NOW })).ok).toBe(false);
    expect(await addAccountCore(o.orgId, ACTOR, { number: 95003, name: "X" })).toEqual({ ok: false, error: "Kontoart wählen" });
  }, 60_000);

  it("Handauflösung mit Umsatzsteuerzeile über die Eingabe der Oberfläche: Basis mit Vorzeichen, bucht", async () => {
    const o = await org("UI24b2 Hand USt");
    const inv = await mkPostingInvoice(o, d("03-04"));
    const t = await task(o, inv.id);
    await blockAs(t.id, "MANUAL_REQUIRED");
    const receivables = await accountNo(o.orgId, { systemKey: "RECEIVABLES" });
    const vat = await accountNo(o.orgId, { systemKey: "VAT_OUT_19" });
    const revenue = await accountNo(o.orgId, { kind: "REVENUE" });
    const accounts = [{ number: vat, systemKey: "VAT_OUT_19" }];
    const euro = (c: number) => (c / 100).toFixed(2).replace(".", ",");
    const rows = [
      { account: String(receivables), side: "D" as const, amount: euro(inv.grossCents), taxCode: "" },
      { account: String(revenue), side: "C" as const, amount: "100,00", taxCode: "UST19" },
      { account: String(vat), side: "C" as const, amount: euro(inv.grossCents - 10000), taxCode: "UST19", base: "" },
    ];
    expect(buildResolveLines(rows, accounts)).toEqual({ ok: false, error: "Umsatzsteuerzeile: Bemessungsgrundlage (Nettobetrag) angeben." });
    const built = buildResolveLines([rows[0], rows[1], { ...rows[2], base: "100,00" }], accounts);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const r = await resolveManuallyCore(o.orgId, ACTOR, { taskId: t.id, reason: "Rechnung in Fremdwährung", lines: built.lines }, { now: NOW });
    expect(r.ok).toBe(true);
    const el = await dbInternal.journalLine.findMany({ where: { entryId: r.ok ? r.data.journalEntryId : "" }, orderBy: { lineNo: "asc" }, select: { accountNumber: true, vatKz: true, vatBaseCents: true } });
    expect(el.find((l) => l.accountNumber === vat)).toMatchObject({ vatKz: "81", vatBaseCents: 10000 });
  }, 60_000);

  it("Erledigen: Begründung Pflicht, Zustand geprüft, gebuchter Beleg nicht erledigbar", async () => {
    const o = await org("UI24b2 Erledigen");
    const inv = await mkPostingInvoice(o, d("03-04"));
    const t = await task(o, inv.id);
    expect(await dismissTaskCore(o.orgId, ACTOR, { taskId: t.id, reason: "kurz" })).toEqual({ ok: false, error: "Begründung: 10 bis 500 Zeichen" });
    // offen (PENDING): kein Erledigen
    expect(await dismissTaskCore(o.orgId, ACTOR, { taskId: t.id, reason: "Beleg liegt außerhalb" })).toEqual({ ok: false, error: "Die Buchungsaufgabe hat nicht den erforderlichen Zustand." });
    await blockAs(t.id, "MANUAL_REQUIRED");
    expect(await dismissTaskCore(o.orgId, ACTOR, { taskId: t.id, reason: "Beleg liegt außerhalb" }, { now: NOW })).toEqual({ ok: true, data: { id: t.id } });
    expect(await status(t.id)).toMatchObject({ status: "SKIPPED", resolution: "DISMISSED", resolutionNote: "Beleg liegt außerhalb" });
  }, 60_000);

  it("Von Hand buchen: Zeilen geprüft, Buchung mit Nummer, Aufgabe gebucht; Ist-Vorschau im falschen Zustand", async () => {
    const o = await org("UI24b2 Hand");
    const inv = await mkPostingInvoice(o, d("03-04"));
    const t = await task(o, inv.id);
    await blockAs(t.id, "MANUAL_REQUIRED");
    const receivables = await accountNo(o.orgId, { systemKey: "RECEIVABLES" });
    const vat = await accountNo(o.orgId, { systemKey: "VAT_OUT_19" });
    const revenue = await accountNo(o.orgId, { kind: "REVENUE" });
    const lines = [
      { accountNumber: receivables, side: "D", amountCents: inv.grossCents },
      { accountNumber: revenue, side: "C", amountCents: 10000, taxCode: "UST19" },
      { accountNumber: vat, side: "C", amountCents: inv.grossCents - 10000, taxCode: "UST19", vatBaseCents: 10000 },
    ];
    expect(await resolveManuallyCore(o.orgId, ACTOR, { taskId: t.id, reason: "zu kurz", lines })).toEqual({ ok: false, error: "Begründung: 10 bis 500 Zeichen" });
    expect(await resolveManuallyCore(o.orgId, ACTOR, { taskId: t.id, reason: "Rechnung in Fremdwährung", lines: [lines[0]] })).toEqual({ ok: false, error: "Mindestens 2 Zeilen" });
    expect(await resolveManuallyCore(o.orgId, ACTOR, { taskId: t.id, reason: "Rechnung in Fremdwährung", lines: [lines[0], lines[1]] })).toEqual({ ok: false, error: "Soll und Haben sind nicht ausgeglichen." });
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "INVOICE", originId: inv.id } })).toBe(0);

    const r = await resolveManuallyCore(o.orgId, ACTOR, { taskId: t.id, reason: "Rechnung in Fremdwährung", lines }, { now: NOW });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data).toMatchObject({ fiscalYear: Y, seq: expect.any(Number), bookingDay: `${Y}-03-04` });
    expect(await status(t.id)).toMatchObject({ status: "POSTED", resolution: "MANUAL" });

    expect(await previewIstCreditCore(o.orgId, { taskId: t.id })).toEqual({ ok: false, error: "Die Buchungsaufgabe hat nicht den erforderlichen Zustand." });
    expect(await bookNextOpenMonthCore(o.orgId, ACTOR, { taskId: t.id })).toEqual({ ok: false, error: "Die Buchungsaufgabe hat nicht den erforderlichen Zustand." });
  }, 60_000);

  it("Ausweichmonat bei geschlossenem Monat", async () => {
    const o = await org("UI24b2 Ausweichmonat");
    const inv = await mkPostingInvoice(o, d("02-10"));
    expect((await closePeriodCore(o.orgId, ACTOR, { year: Y, month: 1 }, { now: d("03-01") })).ok).toBe(true);
    await runPostingTasks({ orgId: o.orgId, now: NOW });
    const t = await task(o, inv.id);
    expect(t.status).toBe("POSTED");
    // Rechnung im geschlossenen Januar
    const jan = await mkPostingInvoice(o, d("01-10"));
    await runPostingTasks({ orgId: o.orgId, now: NOW });
    const tj = await task(o, jan.id);
    expect(tj).toMatchObject({ status: "BLOCKED", reasonCode: "PERIOD_CLOSED" });
    const r = await bookNextOpenMonthCore(o.orgId, ACTOR, { taskId: tj.id }, { now: d("03-20") });
    expect(r).toEqual({ ok: true, data: { bookingDay: `${Y}-02-01` } });
  }, 60_000);

  it("Zähler: nur blockierte Aufgaben, bei ausgeschalteter Buchhaltung 0", async () => {
    const off = await org("UI24b2 Aus", false);
    expect(await clarifyCountCore(off.orgId)).toEqual({ enabled: false, count: 0 });
  }, 60_000);

  it("ohne eingeschaltete Buchhaltung weisen alle Kerne mit festem Text ab (serverseitig)", async () => {
    const off = await org("UI24b2 Aus Kerne", false);
    const text = "Die Buchhaltung ist nicht eingeschaltet.";
    expect(await retryClarifyCore(off.orgId, ACTOR, { ids: ["x"] })).toEqual({ ok: false, error: text });
    expect(await closePeriodCore(off.orgId, ACTOR, { year: Y, month: 1 }, { now: NOW })).toEqual({ ok: false, error: text });
    expect(await handOverPeriodCore(off.orgId, ACTOR, { year: Y, month: 1 }, { now: NOW })).toEqual({ ok: false, error: text });
    expect(await createManualEntryCore(off.orgId, ACTOR, { mode: "ACCOUNTS", debitAccount: 1000, creditAccount: 1200, amountCents: 100, date: `${Y}-03-10`, text: "Test", reason: "Test Begründung", idempotencyKey: "off-2452-0001" }, { now: NOW })).toEqual({ ok: false, error: text });
    expect(await reverseEntryCore(off.orgId, ACTOR, { entryId: "x", reason: "Test Begründung" })).toEqual({ ok: false, error: text });
  }, 60_000);
});

describe("Perioden", () => {
  it("Reihenfolge, offene Aufgaben mit Zähler, Schließen mit Hinweis, Übergabe, Wiederöffnen mit Pflichtgrund und Nachtrag", async () => {
    const o = await org("UI24b2 Perioden");
    // Reihenfolge: März vor Januar/Februar geht nicht
    expect(await closePeriodCore(o.orgId, ACTOR, { year: Y, month: 3 }, { now: NOW })).toEqual({ ok: false, error: "Perioden können nur in zeitlicher Reihenfolge abgeschlossen werden." });
    // Monat nicht beendet
    expect(await closePeriodCore(o.orgId, ACTOR, { year: Y, month: 12 }, { now: NOW })).toEqual({ ok: false, error: "Die Buchungsperiode ist noch nicht beendet." });
    // offene Aufgabe im Januar
    const inv = await mkPostingInvoice(o, d("01-10"));
    const msg = await closePeriodCore(o.orgId, ACTOR, { year: Y, month: 1 }, { now: NOW });
    expect(msg).toEqual({ ok: false, error: "In der Buchungsperiode gibt es noch 1 offene und 0 blockierte Buchungsaufgaben. Bitte zuerst unter „Buchungen klären“ erledigen." });
    await runPostingTasks({ orgId: o.orgId, now: NOW });
    expect((await task(o, inv.id)).status).toBe("POSTED");
    expect(await closePeriodCore(o.orgId, ACTOR, { year: Y, month: 1 }, { now: NOW })).toEqual({ ok: true, data: { unbookedDocuments: 0, openBankTransactions: 0, missingReceipts: 0, ignoredBankTransactions: 0, assetCandidates: 0 } });

    // Eingabeprüfung
    expect(await closePeriodCore(o.orgId, ACTOR, { year: Y, month: 13 })).toEqual({ ok: false, error: "Monat: 1 bis 12" });
    // Wiederöffnen: Pflichtgrund
    expect(await reopenPeriodCore(o.orgId, ACTOR, { year: Y, month: 1, reason: "kurz", supplement: false }, { now: NOW })).toEqual({ ok: false, error: "Begründung: 10 bis 500 Zeichen" });
    // Übergeben: Wiederöffnen nur mit Nachtrag
    expect(await handOverPeriodCore(o.orgId, ACTOR, { year: Y, month: 1 }, { now: NOW })).toEqual({ ok: true, data: null });
    expect(await reopenPeriodCore(o.orgId, ACTOR, { year: Y, month: 1, reason: "Beleg vergessen", supplement: false }, { now: NOW })).toEqual({ ok: false, error: "Für eine bereits übergebene Periode ist ein Nachtrag erforderlich." });
    expect(await reopenPeriodCore(o.orgId, ACTOR, { year: Y, month: 1, reason: "Beleg vergessen", supplement: true }, { now: NOW })).toEqual({ ok: true, data: null });
    const jan = (await listPeriods(o.orgId, { year: Y }))[0];
    expect(jan).toMatchObject({ status: "OPEN", supplementOpen: true, reopenReason: "Beleg vergessen" });
    // Übergabe eines offenen Monats nicht möglich
    expect(await handOverPeriodCore(o.orgId, ACTOR, { year: Y, month: 1 }, { now: NOW })).toEqual({ ok: false, error: "Die Buchungsperiode ist nicht abgeschlossen." });
    // erneut schließen und übergeben beendet den Nachtrag
    expect((await closePeriodCore(o.orgId, ACTOR, { year: Y, month: 1 }, { now: NOW })).ok).toBe(true);
    expect((await handOverPeriodCore(o.orgId, ACTOR, { year: Y, month: 1 }, { now: NOW })).ok).toBe(true);
    expect((await listPeriods(o.orgId, { year: Y }))[0]).toMatchObject({ status: "CLOSED", supplementOpen: false });
  }, 60_000);
});

describe("Handbuchung und Gegenbuchung", () => {
  const BASE = { date: `${Y}-03-10`, text: "Privatentnahme März", reason: "Barentnahme für privaten Bedarf" };

  it("Privatentnahme; doppelt abgesendet (gleiche Id) ergibt eine Buchung; abweichender Inhalt mit gleicher Id abgewiesen", async () => {
    const o = await org("UI24b2 Handbuchung");
    const input = { mode: "CATEGORY", categoryKey: "PRIVATENTNAHME", flow: "OUT", grossCents: 20000, moneyAccountNumber: 1000, ...BASE, idempotencyKey: "form-2452-0001" };
    const [a, b] = await Promise.all([createManualEntryCore(o.orgId, ACTOR, input, { now: NOW }), createManualEntryCore(o.orgId, ACTOR, input, { now: NOW })]);
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) {
      expect(a.data.id).toBe(b.data.id);
      expect([a.data.replayed, b.data.replayed].sort()).toEqual([false, true]);
      expect(a.data).toMatchObject({ fiscalYear: Y, totalCents: 20000, bookingDay: `${Y}-03-10` });
    }
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "MANUAL" } })).toBe(1);
    expect(await createManualEntryCore(o.orgId, ACTOR, { ...input, grossCents: 30000 }, { now: NOW })).toEqual({ ok: false, error: "Für diese Herkunft existiert bereits eine Buchung." });
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "MANUAL" } })).toBe(1);
  }, 60_000);

  it("Eingaben mit festen Meldungen: Betrag, Begründung, Idempotenz-Id, Steuerschlüssel zur Richtung", async () => {
    const o = await org("UI24b2 Handbuchung Eingaben");
    const ok = { mode: "CATEGORY", categoryKey: "BUEROBEDARF", flow: "OUT", grossCents: 11900, moneyAccountNumber: 1200, ...BASE, text: "Büromaterial", idempotencyKey: "form-2452-0002" };
    expect(await createManualEntryCore(o.orgId, ACTOR, { ...ok, grossCents: 0 })).toEqual({ ok: false, error: "Betrag: mindestens 1 Cent" });
    expect(await createManualEntryCore(o.orgId, ACTOR, { ...ok, reason: "kurz" })).toEqual({ ok: false, error: "Begründung: 10 bis 500 Zeichen" });
    expect((await createManualEntryCore(o.orgId, ACTOR, { ...ok, idempotencyKey: "kurz" })).ok).toBe(false);
    // Ausgabe mit Ausgangsschlüssel: Domain-Regel
    expect(await createManualEntryCore(o.orgId, ACTOR, { ...ok, taxCode: "UST19" }, { now: NOW })).toEqual({ ok: false, error: "Die Eingabe ist ungültig." });
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "MANUAL" } })).toBe(0);
    const r = await createManualEntryCore(o.orgId, ACTOR, { ...ok, taxCode: "VST19" }, { now: NOW });
    expect(r.ok).toBe(true);
    const lines = await dbInternal.journalLine.findMany({ where: { entry: { orgId: o.orgId } }, select: { vatKz: true } });
    expect(lines.some((l) => l.vatKz === "66")).toBe(true);
  }, 60_000);

  it("Gegenbuchung: Handbuchung ja, Rechnung nein (fester Text), Datum aus geschlossenem Monat wird verschoben", async () => {
    const o = await org("UI24b2 Storno");
    const created = await createManualEntryCore(o.orgId, ACTOR, { mode: "ACCOUNTS", debitAccount: 1200, creditAccount: 1000, amountCents: 5000, ...BASE, idempotencyKey: "form-2452-0003" }, { now: NOW });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(await reverseEntryCore(o.orgId, ACTOR, { entryId: created.data.id, reason: "zu kurz" })).toEqual({ ok: false, error: "Grund: 10 bis 500 Zeichen" });

    const inv = await mkPostingInvoice(o, d("03-04"));
    await runPostingTasks({ orgId: o.orgId, now: NOW });
    const invEntry = await dbInternal.journalEntry.findFirstOrThrow({ where: { orgId: o.orgId, origin: "INVOICE", originId: inv.id }, select: { id: true } });
    expect(await reverseEntryCore(o.orgId, ACTOR, { entryId: invEntry.id, reason: "Rechnung gegenbuchen" }, { now: NOW })).toEqual({ ok: false, error: "Eine Buchung dieser Herkunft kann nicht direkt gegengebucht werden." });

    // Januar/Februar schließen, März schließen -> Storno im April
    for (const m of [1, 2, 3]) expect((await closePeriodCore(o.orgId, ACTOR, { year: Y, month: m }, { now: d("04-02") })).ok).toBe(true);
    const r = await reverseEntryCore(o.orgId, ACTOR, { entryId: created.data.id, reason: "Falsches Konto erfasst" }, { now: d("04-02") });
    expect(r).toEqual({ ok: true, data: { fiscalYear: Y, seq: expect.any(Number), bookingDay: `${Y}-04-01`, shifted: true } });
    expect(await reverseEntryCore(o.orgId, ACTOR, { entryId: created.data.id, reason: "Falsches Konto erfasst" }, { now: d("04-02") })).toEqual({ ok: false, error: "Die Buchung ist bereits gegengebucht." });
  }, 60_000);
});
