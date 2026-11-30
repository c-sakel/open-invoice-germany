/**
 * Buchungsperioden: schliessen (der Reihe nach), wieder oeffnen, uebergeben, Aufgabenpruefung, Liste, ChangeLog. Testjahre 2441 und 2467.
 */
import { describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { verifyChain } from "@/domain/changelog";
import { AccountingError } from "@/domain/accounting/errors";
import { closePeriod, handOverPeriod, listPeriods, reopenPeriod } from "@/domain/accounting/period";
import { mkPostingInvoice, mkPostingOrg, pay, taskFor } from "../helpers/posting-fixtures";
import { setupAccountingOrg } from "../helpers/accounting";
import { randomUUID } from "node:crypto";
import { assignBankTransaction } from "@/domain/accounting/bank/assign";
import { createCashBook } from "@/domain/accounting/cash/book";
import { addCashEntry } from "@/domain/accounting/cash/entry";
import { mkAccountingTx, mkBankAccountingOrg } from "../helpers/bank-accounting";
import { createFixedAsset } from "@/domain/accounting/asset/create";
import { buyAssetViaBank } from "../helpers/accounting-asset";

const NOW = new Date("2442-03-15T08:00:00.000Z");
const D = (m: number, d: number) => new Date(Date.UTC(2441, m - 1, d, 10));

async function plainOrg(name: string): Promise<string> {
  return (await setupAccountingOrg({ year: 2441, name, enabled: true })).orgId;
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof AccountingError ? e.code : `OTHER:${String(e)}`;
  }
  return "OK";
}

const close = (o: string, m: number, now = NOW) => closePeriod(o, 2441, m, "tester", { now });
const row = (o: string, m: number) => dbInternal.accountingPeriod.findUnique({ where: { orgId_year_month: { orgId: o, year: 2441, month: m } } });

describe("Perioden schliessen", () => {
  it("Monate der Reihe nach; Luecke -> PERIOD_ORDER; nicht abgelaufen -> PERIOD_NOT_ENDED", async () => {
    const o = await plainOrg("Periode Reihe");
    expect(await code(close(o, 2))).toBe("PERIOD_ORDER"); // Januar offen
    expect(await code(close(o, 1))).toBe("OK");
    expect((await row(o, 1))?.status).toBe("CLOSED");
    expect(await code(close(o, 1))).toBe("PERIOD_CLOSED");
    // Luecke: Maerz zu (direkt), Februar offen -> April nicht schliessbar
    await dbInternal.accountingPeriod.create({ data: { orgId: o, year: 2441, month: 3, status: "CLOSED" }, select: { id: true } });
    expect(await code(close(o, 4))).toBe("PERIOD_ORDER");
    expect(await code(close(o, 2))).toBe("OK");
    // Monat noch nicht beendet (Maerz 2441, jetzt mitten im Maerz)
    const o2 = await plainOrg("Periode Frueh");
    expect(await code(close(o2, 1, D(1, 20)))).toBe("PERIOD_NOT_ENDED");
    expect(await code(close(o2, 1, berlinMidnight(2441, 2, 1)))).toBe("OK");
  });

  it("Monat vor dem Buchfuehrungsbeginn und ungueltige Eingaben -> VALIDATION", async () => {
    const o = (await setupAccountingOrg({ year: 2441, name: "Periode Start", start: "2441-03-01", enabled: true })).orgId;
    expect(await code(close(o, 2))).toBe("VALIDATION");
    expect(await code(closePeriod(o, 2441, 13, "tester", { now: NOW }))).toBe("VALIDATION");
    expect(await code(close(o, 3))).toBe("OK"); // erster Monat ab Beginn, keine Vormonate noetig
  });

  it("offene oder blockierte Aufgabe im Monat -> PERIOD_OPEN_TASKS, Aufgabe im Nachbarmonat stoert nicht", async () => {
    const o = await mkPostingOrg({ year: 2441, enabled: true });
    const inv = await mkPostingInvoice(o, D(3, 10));
    const t = await taskFor(o.orgId, "INVOICE", inv.id);
    expect(t?.status).toBe("PENDING");
    await dbInternal.postingTask.update({ where: { id: t?.id ?? "" }, data: { status: "BLOCKED", reasonCode: "X" }, select: { id: true } });
    expect(await code(close(o.orgId, 1))).toBe("OK");
    expect(await code(close(o.orgId, 2))).toBe("OK");
    let details: readonly string[] = [];
    try {
      await close(o.orgId, 3);
    } catch (e) {
      if (e instanceof AccountingError) {
        expect(e.code).toBe("PERIOD_OPEN_TASKS");
        details = e.details;
      }
    }
    expect(details).toEqual(["OPEN_TASKS:1", "BLOCKED_TASKS:1", "UNRESOLVED_TASKS:0"]);
    await dbInternal.postingTask.update({ where: { id: t?.id ?? "" }, data: { status: "SKIPPED", reasonCode: "DISMISSED" }, select: { id: true } });
    const r = await close(o.orgId, 3);
    expect(r).toMatchObject({ year: 2441, month: 3, unbookedDocuments: 0 }); // absichtlich uebergangen: kein Hinweis
  });

  it("Ausweichdatum der Aufgabe zaehlt: Monat des Ausweichdatums nicht schliessbar, solange die Aufgabe offen ist", async () => {
    const o = await mkPostingOrg({ year: 2441, enabled: true });
    const inv = await mkPostingInvoice(o, D(1, 10));
    const t = await taskFor(o.orgId, "INVOICE", inv.id);
    await dbInternal.postingTask.update({ where: { id: t?.id ?? "" }, data: { bookingDateOverride: berlinMidnight(2441, 2, 1) }, select: { id: true } });
    const list = await listPeriods(o.orgId, { year: 2441 });
    expect(list[0]).toMatchObject({ openTasks: 0 });
    expect(list[1]).toMatchObject({ openTasks: 1 });
    expect(await code(close(o.orgId, 1))).toBe("OK");
    expect(await code(close(o.orgId, 2))).toBe("PERIOD_OPEN_TASKS");
  });

  it("eingerichtet, aber ausgeschaltet -> NOT_ENABLED fuer Schliessen, Wiederoeffnen und Uebergeben; nicht eingerichtet -> NOT_SET_UP", async () => {
    const o = (await setupAccountingOrg({ year: 2441, name: "Periode Aus" })).orgId;
    expect(await code(close(o, 1))).toBe("NOT_ENABLED");
    await dbInternal.accountingPeriod.create({ data: { orgId: o, year: 2441, month: 1, status: "CLOSED" }, select: { id: true } });
    expect(await code(reopenPeriod(o, 2441, 1, { reason: "Korrektur der Belege", supplement: false }, "tester", { now: NOW }))).toBe("NOT_ENABLED");
    expect(await code(handOverPeriod(o, 2441, 1, "tester", { now: NOW }))).toBe("NOT_ENABLED");
    expect(await row(o, 1)).toMatchObject({ status: "CLOSED", handedOverAt: null, reopenedAt: null });
    const bare = await dbInternal.organization.create({
      data: { legalName: "Periode Ohne", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" },
      select: { id: true },
    });
    expect(await code(close(bare.id, 1))).toBe("NOT_SET_UP");
  });

  it("Zahlungsaufgabe zaehlt im Monat des Zahlungseingangs", async () => {
    const o = await mkPostingOrg({ year: 2441, enabled: true });
    const inv = await mkPostingInvoice(o, D(1, 10));
    await dbInternal.postingTask.updateMany({ where: { orgId: o.orgId, origin: "INVOICE" }, data: { status: "SKIPPED" } });
    await pay(o, inv.id, inv.grossCents, D(2, 5));
    const pt = await dbInternal.postingTask.findFirst({ where: { orgId: o.orgId, origin: "PAYMENT" }, select: { status: true } });
    expect(pt?.status).toBe("PENDING");
    expect(await code(close(o.orgId, 1))).toBe("OK");
    expect(await code(close(o.orgId, 2))).toBe("PERIOD_OPEN_TASKS");
  });
});

describe("Perioden wieder oeffnen und uebergeben", () => {
  it("Wiederoeffnen: Pflichtgrund, nur aus CLOSED; ohne Uebergabe kein Nachtrag", async () => {
    const o = await plainOrg("Periode Reopen");
    expect(await code(reopenPeriod(o, 2441, 1, { reason: "Korrektur der Belege", supplement: false }, "tester", { now: NOW }))).toBe("PERIOD_NOT_CLOSED");
    await close(o, 1);
    expect(await code(reopenPeriod(o, 2441, 1, { reason: "", supplement: false }, "tester", { now: NOW }))).toBe("VALIDATION");
    expect(await code(reopenPeriod(o, 2441, 1, { reason: "zu kurz", supplement: false }, "tester", { now: NOW }))).toBe("VALIDATION");
    await reopenPeriod(o, 2441, 1, { reason: "Korrektur der Belege", supplement: false }, "tester", { now: NOW });
    expect(await row(o, 1)).toMatchObject({ status: "OPEN", reopenedBy: "tester", reopenReason: "Korrektur der Belege", supplementOpen: false });
  });

  it("uebergebener Monat: Wiederoeffnen nur mit Nachtrag, naechste Uebergabe loescht ihn; Uebergabe aus OPEN abgelehnt", async () => {
    const o = await plainOrg("Periode Handover");
    expect(await code(handOverPeriod(o, 2441, 1, "tester", { now: NOW }))).toBe("PERIOD_NOT_CLOSED");
    await close(o, 1);
    await handOverPeriod(o, 2441, 1, "kanzlei", { now: NOW });
    expect(await row(o, 1)).toMatchObject({ handedOverBy: "kanzlei", supplementOpen: false });
    expect(await code(reopenPeriod(o, 2441, 1, { reason: "Nachtrag Beleg fehlt", supplement: false }, "tester", { now: NOW }))).toBe("SUPPLEMENT_REQUIRED");
    expect((await row(o, 1))?.status).toBe("CLOSED");
    await reopenPeriod(o, 2441, 1, { reason: "Nachtrag Beleg fehlt", supplement: true }, "tester", { now: NOW });
    expect(await row(o, 1)).toMatchObject({ status: "OPEN", supplementOpen: true });
    expect(await code(handOverPeriod(o, 2441, 1, "tester", { now: NOW }))).toBe("PERIOD_NOT_CLOSED");
    await close(o, 1);
    expect((await row(o, 1))?.supplementOpen).toBe(true);
    await handOverPeriod(o, 2441, 1, "tester", { now: NOW });
    expect(await row(o, 1)).toMatchObject({ status: "CLOSED", supplementOpen: false });
  });

  it("ChangeLog je Aktion (ACCOUNTING_PERIOD), Kette gueltig", async () => {
    const o = await plainOrg("Periode Log");
    await close(o, 1);
    await handOverPeriod(o, 2441, 1, "tester", { now: NOW });
    await reopenPeriod(o, 2441, 1, { reason: "Nachtrag Beleg fehlt", supplement: true }, "tester", { now: NOW });
    const logs = await dbInternal.changeLog.findMany({
      where: { orgId: o, entity: "ACCOUNTING_PERIOD" },
      orderBy: { id: "asc" },
      select: { entity: true, entityId: true, action: true, actor: true, at: true, diffJson: true, prevHash: true, hash: true },
    });
    expect(logs.map((l) => l.action)).toEqual(["CLOSE", "HANDOVER", "REOPEN"]);
    expect(JSON.parse(logs[0]?.diffJson ?? "{}")).toEqual({ year: 2441, month: 1 });
    expect(JSON.parse(logs[2]?.diffJson ?? "{}")).toEqual({ year: 2441, month: 1, reason: "Nachtrag Beleg fehlt", supplement: true });
    const all = await dbInternal.changeLog.findMany({
      where: { orgId: o },
      orderBy: { id: "asc" },
      select: { entity: true, entityId: true, action: true, actor: true, at: true, diffJson: true, prevHash: true, hash: true },
    });
    const chain = all.map((l) => ({
      prevHash: l.prevHash,
      hash: l.hash,
      payload: { entity: l.entity, entityId: l.entityId, action: l.action, actor: l.actor, at: l.at.toISOString(), diff: JSON.parse(l.diffJson) as unknown },
    }));
    expect(verifyChain(chain)).toEqual({ valid: true, brokenIndex: null });
  });

  it("fremde Firma sieht und aendert keine Perioden", async () => {
    const a = await plainOrg("Periode Mandant A");
    const b = await plainOrg("Periode Mandant B");
    await close(a, 1);
    expect(await code(reopenPeriod(b, 2441, 1, { reason: "Korrektur der Belege", supplement: false }, "tester", { now: NOW }))).toBe("PERIOD_NOT_CLOSED");
    expect((await listPeriods(b, { year: 2441 }))[0]?.status).toBe("OPEN");
  });
});

describe("Aufgaben ohne aufloesbare Quelle und Eingangsbelege", () => {
  it("Aufgabe mit unbekannter Quelle blockiert das Schliessen (fail-closed)", async () => {
    const o = await plainOrg("Periode Quelle");
    await dbInternal.postingTask.create({ data: { orgId: o, origin: "INVOICE", originId: "gibt-es-nicht", createdBy: "t" }, select: { id: true } });
    let details: readonly string[] = [];
    try {
      await close(o, 1);
    } catch (e) {
      if (e instanceof AccountingError) details = e.code === "PERIOD_OPEN_TASKS" ? e.details : [e.code];
    }
    expect(details).toContain("UNRESOLVED_TASKS:1");
  });

  it("Eingangsrechnung ohne Buchung zaehlt als ungebucht, gebuchte/abgelehnte nicht", async () => {
    const o = await plainOrg("Periode Eingang");
    const base = {
      orgId: o, receivedAt: D(5, 3), channel: "UPLOAD", originalFileName: "r.pdf", originalMime: "application/pdf", originalSize: 1,
      originalPath: "x/r.pdf", kind: "OTHER", createdBy: "t", issueDate: D(5, 2),
    };
    const make = (n: string, status: string) =>
      dbInternal.incomingInvoice.create({ data: { ...base, originalSha256: n.repeat(64), status }, select: { id: true } });
    await make("a", "NEW");
    await make("b", "REJECTED");
    expect((await listPeriods(o, { year: 2441 }))[4]?.unbookedDocuments).toBe(1);
    // Erfassung von Hand (ohne Kopfdaten aus der Datei): Belegdatum aus manualJson
    const manual = { supplierName: "Tankstelle Beispiel", issueDate: "2441-05-05", grossCents: 5000, currency: "EUR" };
    await dbInternal.incomingInvoice.create({
      data: { ...base, originalSha256: "c".repeat(64), status: "NEW", docType: "RECEIPT", issueDate: null, manualJson: JSON.stringify(manual) },
      select: { id: true },
    });
    // Sonstiges Dokument und Dublette zaehlen nicht
    await dbInternal.incomingInvoice.create({ data: { ...base, originalSha256: "d".repeat(64), status: "NEW", docType: "OTHER" }, select: { id: true } });
    const first = await dbInternal.incomingInvoice.findFirstOrThrow({ where: { orgId: o, originalSha256: "a".repeat(64) }, select: { id: true } });
    await dbInternal.incomingInvoice.create({ data: { ...base, originalSha256: "e".repeat(64), status: "NEW", duplicateOfId: first.id }, select: { id: true } });
    expect((await listPeriods(o, { year: 2441 }))[4]?.unbookedDocuments).toBe(2);
  });
});

describe("Periodenliste", () => {
  it("zwoelf Monate mit Status, Uebergabe, Nachtrag und Zaehlern", async () => {
    const o = await mkPostingOrg({ year: 2441, enabled: true });
    const inv1 = await mkPostingInvoice(o, D(1, 10));
    await mkPostingInvoice(o, D(2, 10));
    const t1 = await taskFor(o.orgId, "INVOICE", inv1.id);
    await dbInternal.postingTask.update({ where: { id: t1?.id ?? "" }, data: { status: "BLOCKED", reasonCode: "X" }, select: { id: true } });
    const list = await listPeriods(o.orgId, { year: 2441 });
    expect(list).toHaveLength(12);
    expect(list.map((p) => p.month)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(list[0]).toMatchObject({ status: "OPEN", blockedTasks: 1, openTasks: 0, unbookedDocuments: 1, handedOverAt: null, supplementOpen: false });
    expect(list[1]).toMatchObject({ openTasks: 1, blockedTasks: 0, unbookedDocuments: 1 });
    expect(list[2]).toMatchObject({ openTasks: 0, blockedTasks: 0, unbookedDocuments: 0 });
    await dbInternal.postingTask.updateMany({ where: { orgId: o.orgId }, data: { status: "SKIPPED" } });
    await close(o.orgId, 1);
    await handOverPeriod(o.orgId, 2441, 1, "kanzlei", { now: NOW });
    const after = await listPeriods(o.orgId, { year: 2441 });
    expect(after[0]).toMatchObject({ status: "CLOSED", closedBy: "tester", handedOverBy: "kanzlei" });
    expect(after[0]?.closedAt).toBeInstanceOf(Date);
    expect(await code(listPeriods(o.orgId, { year: 1999 }))).toBe("VALIDATION");
  });
});

describe("Hinweise zu Bank und Kasse (Testjahr 2467)", () => {
  const N = new Date("2467-06-20T08:00:00.000Z");
  const k = () => `k-${randomUUID()}`;

  it("listPeriods und closePeriod zaehlen offene Bankumsaetze und fehlende Belege je Monat, ohne zu sperren", async () => {
    const o = await mkBankAccountingOrg({ year: 2467, name: "Periode Bank Hinweise" });
    await mkAccountingTx(o, { amountCents: 5000, day: "2467-01-10", direction: "CRDT" }); // offen, Januar
    await mkAccountingTx(o, { amountCents: 700, day: "2467-01-11", direction: "DBIT", status: "PARTIAL" }); // teilweise offen
    await mkAccountingTx(o, { amountCents: 100, day: "2467-01-11", direction: "CRDT", status: "MATCHED" });
    await mkAccountingTx(o, { amountCents: 100, day: "2467-01-11", direction: "CRDT", status: "IGNORED" });
    await mkAccountingTx(o, { amountCents: 100, day: "2467-01-11", direction: "CRDT", currency: "USD" });
    await mkAccountingTx(o, { amountCents: 900, day: "2467-02-03", direction: "CRDT" }); // Februar
    const bankTx = await mkAccountingTx(o, { amountCents: 1190, day: "2467-01-12", direction: "DBIT" });
    await assignBankTransaction(o.orgId, bankTx, { expectedAllocatedCents: 0, idempotencyKey: k(), assignments: [{ target: "CATEGORY", categoryKey: "BUEROBEDARF", amountCents: 1190 }] }, "tester", { now: N, createdBy: "user" });
    // Belegpflichtige Kategorie ohne Beleg auf der Bank und in der Kasse; Privatentnahme (ohne Belegpflicht) zaehlt nicht.
    const bankTx2 = await mkAccountingTx(o, { amountCents: 500, day: "2467-01-13", direction: "DBIT" });
    await assignBankTransaction(o.orgId, bankTx2, { expectedAllocatedCents: 0, idempotencyKey: k(), assignments: [{ target: "CATEGORY", categoryKey: "PRIVATENTNAHME", amountCents: 500 }] }, "tester", { now: N, createdBy: "user" });
    const book = (await createCashBook(o.orgId, { name: "Ladenkasse" }, "t", { now: N })).id;
    const cash = (direction: "IN" | "OUT", date: string, cents: number, categoryKey: string) =>
      addCashEntry(o.orgId, { cashBookId: book, date, direction, amountCents: cents, categoryKey, text: "Kassenbuchung Muster", idempotencyKey: k() }, "t", { now: N });
    await cash("IN", "2467-01-15", 50000, "PRIVATEINLAGE");
    await cash("OUT", "2467-01-20", 2380, "BUEROBEDARF");
    await cash("OUT", "2467-02-05", 1190, "BUEROBEDARF");

    const list = await listPeriods(o.orgId, { year: 2467 });
    expect(list[0]).toMatchObject({ month: 1, openBankTransactions: 2, missingReceipts: 2 });
    expect(list[1]).toMatchObject({ month: 2, openBankTransactions: 1, missingReceipts: 1 });
    expect(list[2]).toMatchObject({ openBankTransactions: 0, missingReceipts: 0 });

    const r = await closePeriod(o.orgId, 2467, 1, "tester", { now: N });
    expect(r).toMatchObject({ year: 2467, month: 1, openBankTransactions: 2, missingReceipts: 2 });
    expect((await listPeriods(o.orgId, { year: 2467 }))[0]?.status).toBe("CLOSED");
  });

  it("zaehlt nichts vor dem Buchfuehrungsbeginn und trennt Firmen", async () => {
    const o = await mkBankAccountingOrg({ year: 2467, name: "Periode Bank Beginn" });
    await dbInternal.accountingSettings.update({ where: { orgId: o.orgId }, data: { bookkeepingStart: new Date("2467-01-10T00:00:00.000Z") }, select: { orgId: true } });
    await mkAccountingTx(o, { amountCents: 100, day: "2467-01-09", direction: "CRDT" });
    await mkAccountingTx(o, { amountCents: 100, day: "2467-01-10", direction: "CRDT" });
    expect((await listPeriods(o.orgId, { year: 2467 }))[0]?.openBankTransactions).toBe(1);
    const b = await mkBankAccountingOrg({ year: 2467, name: "Periode Bank Fremd" });
    expect((await listPeriods(b.orgId, { year: 2467 }))[0]).toMatchObject({ openBankTransactions: 0, missingReceipts: 0 });
  });
});

describe("Perioden: Anlagenkäufe ohne Anlagegut (Testjahr 2487)", () => {
  const N = new Date("2488-03-15T08:00:00.000Z");

  it("zählt Kandidatenzeilen je Monat, schließt trotzdem, legt das Anlagegut an -> Hinweis weg; fremde Firma 0", async () => {
    const o = await mkBankAccountingOrg({ year: 2487, name: "Periode Anlagenkauf" });
    const jan = await buyAssetViaBank(o, { day: "2487-01-12", grossCents: 119_000, now: N });
    await buyAssetViaBank(o, { day: "2487-01-20", grossCents: 59_500, now: N });
    await buyAssetViaBank(o, { day: "2487-02-03", grossCents: 119_000, now: N });

    const list = await listPeriods(o.orgId, { year: 2487 });
    expect(list.map((p) => p.assetCandidates).slice(0, 4)).toEqual([2, 1, 0, 0]);

    // Kein Blocker: Schließen gelingt und meldet den Hinweis des Monats.
    const closed = await closePeriod(o.orgId, 2487, 1, "tester", { now: N });
    expect(closed.assetCandidates).toBe(2);
    expect((await listPeriods(o.orgId, { year: 2487 }))[0]?.status).toBe("CLOSED");

    // Anlagegut aus der Zeile der Januar-Buchung -> eine Kandidatenzeile weniger.
    await createFixedAsset(o.orgId, { source: "LINE", acquisitionLineId: jan.assetLineId, name: "Schreibtisch", group: "OFFICE", method: "LINEAR", usefulLifeMonths: 36, idempotencyKey: `pa-${randomUUID()}` }, "tester", { now: N });
    expect((await listPeriods(o.orgId, { year: 2487 }))[0]?.assetCandidates).toBe(1);
    const feb = await closePeriod(o.orgId, 2487, 2, "tester", { now: N });
    expect(feb.assetCandidates).toBe(1);

    const other = await mkBankAccountingOrg({ year: 2487, name: "Periode Anlagenkauf Fremd" });
    expect((await listPeriods(other.orgId, { year: 2487 })).every((p) => p.assetCandidates === 0)).toBe(true);
  });
});
