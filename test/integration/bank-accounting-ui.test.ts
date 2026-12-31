/**
 * Bankabgleich mit Buchhaltung, Oberfläche: Seite bei AUS/AN, Server-Actions (Zuordnen, Rücknahme, Verknüpfen, Eigenbeleg)
 * mit Sitzung und Ursprung, Doppelabsenden (eine Zuordnung), Rest und Überzuordnung, Nachlese-Upload, Richtungsfilter,
 * Belege-fehlen-Seite. Testjahr 2472.
 */
import { randomUUID } from "node:crypto";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ userId: null as string | null, orgId: "", site: "same-origin" as string }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), notFound: () => { throw new Error("notFound"); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000", "sec-fetch-site": session.site }) }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => session.userId }));
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: session.orgId }) }));

import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { getIncomingAccounting } from "@/domain/accounting/incoming/read";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { assignBankTransaction } from "@/domain/accounting/bank/assign";
import { listMissingReceipts } from "@/domain/accounting/bank/receipts";
import { createBankRule } from "@/domain/accounting/bank/rules";
import { listBankPage } from "@/domain/bank/list";
import { loadAssignContextCore, loadBankCatalog, loadRowAccounting, searchIncomingCore } from "@/components/bank/bank-accounting-core";
import { POST } from "@/app/api/bank-statements/route";
import { mkIncoming } from "../helpers/accounting-incoming";
import { buildCamt } from "../helpers/camt-builder";
import { TEST_IBANS, mkAccountingTx, mkBankAccountingOrg, type BankAccountingOrg } from "../helpers/bank-accounting";

const YEAR = 2472;
const NOW = new Date(`${YEAR}-06-01T08:00:00.000Z`);
const key = () => `k-${randomUUID()}`;
const LINES = [{ categoryKey: "BUEROBEDARF", netCents: 5000, taxCode: "VST19" }] as const;

let o: BankAccountingOrg;
let off: BankAccountingOrg;
let other: BankAccountingOrg;
let tmp = "";
const previous = { dir: process.env.ARCHIVE_DIR, validation: process.env.INCOMING_VALIDATION, secret: process.env.AUTH_SECRET };

const assignedCount = (txId: string) => dbInternal.bankAssignment.count({ where: { transactionId: txId, kind: "ASSIGN" } });
const entryCount = () => dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "BANK" } });

async function actions() {
  return import("@/app/bankabgleich/accounting-actions");
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "bank-accounting-ui-"));
  process.env.ARCHIVE_DIR = tmp;
  process.env.INCOMING_VALIDATION = "off";
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-secret-bank-oberflaeche-0123456789";
  o = await mkBankAccountingOrg({ year: YEAR, name: "Bank Oberfläche" });
  off = await mkBankAccountingOrg({ year: YEAR, enabled: false, name: "Bank Oberfläche Aus" });
  other = await mkBankAccountingOrg({ year: YEAR, name: "Bank Oberfläche Fremd" });
  session.orgId = o.orgId;
  session.userId = "u1";
  session.site = "same-origin";
}, 120_000);

afterAll(async () => {
  vi.useRealTimers();
  if (previous.dir === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = previous.dir;
  if (previous.validation === undefined) delete process.env.INCOMING_VALIDATION;
  else process.env.INCOMING_VALIDATION = previous.validation;
  if (previous.secret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previous.secret;
  await fsp.rm(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  resetRateLimits();
  session.orgId = o.orgId;
  session.userId = "u1";
  session.site = "same-origin";
});

describe("Seite", () => {
  it("bei AUS wie bisher: keine Richtung, kein Saldo-Abgleich, keine neuen Aktionen, keine Nachlese", async () => {
    session.orgId = off.orgId;
    await mkAccountingTx(off, { amountCents: 4200, day: `${YEAR}-05-02`, direction: "CRDT" });
    const { default: Page } = await import("@/app/bankabgleich/page");
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("Zahlungen");
    expect(html).toContain("Zuordnen");
    for (const forbidden of ["Saldo-Abgleich", "Anders zuordnen", "Richtung", "Nachlese", "Belege fehlen", "Kunde hat bezahlt", "Wofür war die Zahlung?", "Vorerfassung"]) {
      expect(html).not.toContain(forbidden);
    }
    expect(await loadBankCatalog(off.orgId)).toEqual({ enabled: false, cashBooks: [], taxCodes: [] });
  });

  it("bei AN mit Richtung, Saldo-Abgleich, Nachlese, Zuordnungsdialog und festem Hinweis", async () => {
    await mkAccountingTx(o, { amountCents: 9900, day: `${YEAR}-05-03`, direction: "DBIT", remittance: "Bürobedarf Mai" });
    const { default: Page } = await import("@/app/bankabgleich/page");
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ dir: "DBIT" }) }));
    for (const expected of ["Saldo-Abgleich", 'aria-label="Richtung"', "Eingänge", "Ausgänge", "Nachlese", "Wofür war die Zahlung?", "Vorerfassung, verbindlich ist die Buchführung der Kanzlei."]) {
      expect(html).toContain(expected);
    }
    expect(html).toContain('name="idempotencyKey"');
  });

  it("Richtungsfilter: Zähler und Zeilen nur der gewählten Richtung; unbekannte Richtung = alle", async () => {
    const org = await mkBankAccountingOrg({ year: YEAR, name: "Bank Richtung" });
    const credit = await mkAccountingTx(org, { amountCents: 100, day: `${YEAR}-05-04`, direction: "CRDT" });
    const debit = await mkAccountingTx(org, { amountCents: 200, day: `${YEAR}-05-04`, direction: "DBIT" });
    const all = await listBankPage(org.orgId, "OPEN", 1);
    const deb = await listBankPage(org.orgId, "OPEN", 1, "DBIT");
    const cre = await listBankPage(org.orgId, "OPEN", 1, "CRDT");
    expect(all.rows.map((r) => r.id).sort()).toEqual([credit, debit].sort());
    expect(deb.rows.map((r) => r.id)).toEqual([debit]);
    expect(deb.counts.OPEN).toBe(1);
    expect(cre.rows.map((r) => r.id)).toEqual([credit]);
  });

  it("Suche: Verwendungszweck und Betrag, Zähler mit Suche, Suchtext bleibt in den Reitern", async () => {
    const org = await mkBankAccountingOrg({ year: YEAR, name: "Bank Suche" });
    const a = await mkAccountingTx(org, { amountCents: 11900, day: `${YEAR}-05-04`, direction: "CRDT", remittance: "Miete Lager" });
    await mkAccountingTx(org, { amountCents: 500, day: `${YEAR}-05-04`, direction: "CRDT", remittance: "Strom" });
    const find = async (q: string) => (await listBankPage(org.orgId, "OPEN", 1, "ALL", q)).rows.map((r) => r.id);
    expect(await find("miete")).toEqual([a]);
    expect(await find("119,00")).toEqual([a]);
    expect(await find("99999999999")).toEqual([]);
    expect((await listBankPage(org.orgId, "OPEN", 1, "ALL", "miete")).counts.OPEN).toBe(1);
    session.orgId = org.orgId;
    const { default: Page } = await import("@/app/bankabgleich/page");
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ q: "miete" }) }));
    expect(html).toContain("Miete Lager");
    expect(html).not.toContain("Strom");
    expect(html).toContain("tab=DONE&amp;q=miete");
  });

  it("beginnt bei den Vorschlägen; alte Reiter führen weiter; Übernehmen über die Action leert den Reiter", async () => {
    const org = await mkBankAccountingOrg({ year: YEAR, name: "Bank Reiter" });
    await createBankRule(org.orgId, { name: "Gebühren", direction: "DBIT", textContains: "kontoführung", categoryKey: "BANKGEBUEHREN", idempotencyKey: key() }, "tester", { now: NOW });
    const tx = await mkAccountingTx(org, { amountCents: 490, day: `${YEAR}-05-02`, direction: "DBIT", remittance: "Kontoführung Mai" });
    await mkAccountingTx(org, { amountCents: 800, day: `${YEAR}-05-02`, direction: "DBIT", remittance: "Etwas anderes", counterpartyIban: TEST_IBANS.C });
    session.orgId = org.orgId;
    const { default: Page } = await import("@/app/bankabgleich/page");
    const open = async (tab?: string) => renderToStaticMarkup(await Page({ searchParams: Promise.resolve(tab ? { tab } : {}) }));
    const first = await open();
    expect(first).toContain("Vorschlag prüfen (1)");
    expect(first).toContain("Offen (2)");
    expect(first).toContain("Kontoführung Mai");
    expect(first).not.toContain("Etwas anderes");
    expect(await open("PARTIAL")).toContain("Etwas anderes");
    const { bankProposals } = await import("@/domain/accounting/bank/proposal");
    const fingerprint = (await bankProposals(org.orgId, [tx])).get(tx)!.fingerprint;
    const a = await actions();
    session.site = "cross-site";
    expect(await a.acceptProposalsAction({ items: [{ transactionId: tx, fingerprint }] })).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    session.site = "same-origin";
    const accepted = await a.acceptProposalsAction({ items: [{ transactionId: tx, fingerprint }], onlySure: true });
    expect(accepted).toEqual({ ok: true, data: [{ transactionId: tx, ok: true, error: null, undo: { matchIds: [], assignmentIds: [expect.any(String)] } }] });
    const after = await open();
    expect(after).toContain("Vorschlag prüfen (0)");
    expect(after).toContain("Etwas anderes");
    expect(await open("MATCHED")).toContain("Kontoführung Mai");
    // „Rückgängig“ in der Meldung: nur von der eigenen Seite, danach steht der Vorschlag wieder da.
    const undo = { items: [{ transactionId: tx, ...(accepted.ok ? accepted.data[0]!.undo! : { matchIds: [], assignmentIds: [] }) }] };
    session.site = "cross-site";
    expect(await a.undoAcceptedAction(undo)).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    session.site = "same-origin";
    expect(await a.undoAcceptedAction(undo)).toEqual({ ok: true, data: [{ transactionId: tx, ok: true, error: null }] });
    expect(await open()).toContain("Vorschlag prüfen (1)");
  });

  it("noch nie ein Umsatz: Anleitung in drei Schritten; mit Umsätzen auch ohne Treffer der Suche die Liste", async () => {
    const org = await mkBankAccountingOrg({ year: YEAR, name: "Bank Leer" });
    session.orgId = org.orgId;
    const { default: Page } = await import("@/app/bankabgleich/page");
    const open = async (params: { q?: string } = {}) => renderToStaticMarkup(await Page({ searchParams: Promise.resolve(params) }));
    const empty = await open();
    for (const expected of ["Hol die Datei aus dem Onlinebanking", "Leg sie hier ab", "Nimm die Vorschläge an", 'href="/einstellungen/kontoabruf"']) expect(empty).toContain(expected);
    expect(empty).not.toContain("Nachlese");
    expect(empty).not.toContain("Alles zugeordnet");
    await mkAccountingTx(org, { amountCents: 100, day: `${YEAR}-05-04`, direction: "CRDT", remittance: "Miete" });
    const searched = await open({ q: "gibt es nicht" });
    expect(searched).not.toContain("Leg sie hier ab");
    expect(searched).toContain("Keine Umsätze in dieser Ansicht.");
  });

  it("Rückgabe eigener Zahlung wird als OWN_RETURN gekennzeichnet; Vorschläge und Zuordnungen nur bei AN", async () => {
    const own = await mkAccountingTx(o, { amountCents: 777, day: `${YEAR}-05-05`, direction: "CRDT", kind: "OWN_RETURN" });
    const on = await loadRowAccounting(o.orgId, [own], true);
    expect(on.kinds.get(own)).toBe("OWN_RETURN");
    expect(on.debit.get(own) ?? []).toEqual([]);
    const offTx = await mkAccountingTx(off, { amountCents: 5, day: `${YEAR}-05-05`, direction: "CRDT" });
    const aus = await loadRowAccounting(off.orgId, [offTx], false);
    expect(aus.kinds.get(offTx)).toBe("REGULAR");
    expect(aus.assignments.size).toBe(0);
    expect(aus.debit.size).toBe(0);
  });
});

describe("Actions: Zuordnen und Rücknahme", () => {
  it("Zuordnen, Doppelabsenden mit gleicher Idempotenz-Id = eine Zuordnung, eine Buchung", async () => {
    const a = await actions();
    const txId = await mkAccountingTx(o, { amountCents: 490, day: `${YEAR}-05-10`, direction: "DBIT" });
    const input = { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 490 }] };
    const before = await entryCount();
    const [r1, r2] = await Promise.all([a.assignAction(txId, input), a.assignAction(txId, input)]);
    const results = [r1, r2];
    expect(results.every((r) => r.ok)).toBe(true);
    expect(await assignedCount(txId)).toBe(1);
    expect(await entryCount()).toBe(before + 1);
    const again = await a.assignAction(txId, input);
    expect(again).toMatchObject({ ok: true, data: { replayed: true, status: "MATCHED", restCents: 0 } });
    expect(await assignedCount(txId)).toBe(1);
    expect(await dbInternal.bankTransaction.findUniqueOrThrow({ where: { id: txId }, select: { status: true, allocatedCents: true } })).toEqual({ status: "MATCHED", allocatedCents: 490 });
  });

  it("Rest und Sperre bei Überzuordnung: feste Meldung, nichts gebucht; Teilzuordnung zeigt den Rest", async () => {
    const a = await actions();
    const txId = await mkAccountingTx(o, { amountCents: 1000, day: `${YEAR}-05-11`, direction: "DBIT" });
    const before = await entryCount();
    const over = await a.assignAction(txId, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 1500 }] });
    expect(over).toEqual({ ok: false, error: "Die Zuordnung übersteigt den offenen Betrag des Bankumsatzes." });
    expect(await entryCount()).toBe(before);
    expect(await assignedCount(txId)).toBe(0);

    const part = await a.assignAction(txId, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 400 }] });
    expect(part).toMatchObject({ ok: true, data: { restCents: 600, status: "PARTIAL" } });
    const ctx = await loadAssignContextCore(o.orgId, txId);
    expect(ctx.ok && ctx.data.restCents).toBe(600);
    expect(ctx.ok && ctx.data.allocatedCents).toBe(400);
    // Veralteter Stand (zweiter Tab): feste Meldung.
    const stale = await a.assignAction(txId, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 100 }] });
    expect(stale).toEqual({ ok: false, error: "Der Bankumsatz wurde inzwischen geändert; bitte neu laden." });
  });

  it("ohne Beleg: Hinweis auf den fehlenden Beleg, oder Eigenbeleg im selben Schritt (auch bei Wiederholung nur einer)", async () => {
    const a = await actions();
    const line = { target: "CATEGORY", categoryKey: "BUEROBEDARF", amountCents: 800 };
    const later = await mkAccountingTx(o, { amountCents: 800, day: `${YEAR}-05-11`, direction: "DBIT" });
    expect(await a.assignAction(later, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [line] })).toMatchObject({ ok: true, data: { receiptMissing: true, ownReceipt: null } });

    const txId = await mkAccountingTx(o, { amountCents: 800, day: `${YEAR}-05-11`, direction: "DBIT" });
    const input = { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ ...line, taxCode: "NO_VST" }] };
    // Unvollstaendige Angaben: nichts gebucht.
    expect(await a.assignAction(txId, input, { payee: "Automat", reason: "kurz" })).toMatchObject({ ok: false });
    expect(await assignedCount(txId)).toBe(0);
    const wish = { payee: "Automat", reason: "Der Automat gibt keine Quittung aus" };
    const r = await a.assignAction(txId, input, wish);
    expect(r).toMatchObject({ ok: true, data: { receiptMissing: false, ownReceipt: { reference: expect.stringMatching(/^EB-/), problem: null } } });
    expect(await a.assignAction(txId, input, wish)).toMatchObject({ ok: true, data: { replayed: true, ownReceipt: r.ok ? r.data.ownReceipt : null } });
    expect(await dbInternal.incomingInvoice.count({ where: { orgId: o.orgId, docType: "OWN_RECEIPT", manualJson: { contains: "Automat" } } })).toBe(1);

    // Mit Vorsteuer gebucht: Die Buchung steht, der Eigenbeleg nicht, und das wird gesagt.
    const vat = await mkAccountingTx(o, { amountCents: 800, day: `${YEAR}-05-11`, direction: "DBIT" });
    const half = await a.assignAction(vat, { ...input, idempotencyKey: key(), assignments: [{ ...line, taxCode: "VST19" }] }, wish);
    expect(half).toMatchObject({ ok: true, data: { status: "MATCHED", receiptMissing: true, ownReceipt: { reference: null, problem: expect.any(String) } } });
  });

  it("ungültige Eingabe: Meldung des Schemas, nie der Servertext", async () => {
    const a = await actions();
    const txId = await mkAccountingTx(o, { amountCents: 100, day: `${YEAR}-05-12`, direction: "DBIT" });
    const bad = await a.assignAction(txId, { expectedAllocatedCents: 0, idempotencyKey: "kurz", assignments: [] });
    expect(bad.ok).toBe(false);
    expect(bad.ok === false && bad.error).toMatch(/^Idempotenz-Schlüssel|^Mindestens 1 Zuordnung/);
    const unknown = await a.assignAction("gibt-es-nicht", { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 1 }] });
    expect(unknown).toEqual({ ok: false, error: "Der Eintrag wurde nicht gefunden." });
  });

  it("Rücknahme mit Grund: Gegenbuchung, Umsatz wieder offen, Wiederholung = Replay; Liste zeigt zurückgenommen", async () => {
    const a = await actions();
    const txId = await mkAccountingTx(o, { amountCents: 250, day: `${YEAR}-05-13`, direction: "DBIT" });
    const r = await a.assignAction(txId, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 250 }] });
    expect(r.ok).toBe(true);
    const asg = await dbInternal.bankAssignment.findFirstOrThrow({ where: { transactionId: txId, kind: "ASSIGN" }, select: { id: true } });
    const listed = await loadRowAccounting(o.orgId, [txId], true);
    expect(listed.assignments.get(txId)).toMatchObject([{ id: asg.id, target: "CATEGORY", categoryName: expect.any(String), undone: false }]);

    const short = await a.undoAssignmentAction(txId, { assignmentId: asg.id, reason: "kurz", idempotencyKey: key() });
    expect(short.ok).toBe(false);
    const undoKey = key();
    const undo = { assignmentId: asg.id, reason: "Falsche Kategorie gewählt", idempotencyKey: undoKey };
    const u1 = await a.undoAssignmentAction(txId, undo);
    expect(u1).toMatchObject({ ok: true, data: { status: "OPEN", replayed: false } });
    const u2 = await a.undoAssignmentAction(txId, undo);
    expect(u2).toMatchObject({ ok: true, data: { replayed: true } });
    expect((await loadRowAccounting(o.orgId, [txId], true)).assignments.get(txId)?.[0]?.undone).toBe(true);
    const gone = await a.undoAssignmentAction(txId, { assignmentId: "fremd", reason: "Falsche Kategorie gewählt", idempotencyKey: key() });
    expect(gone).toEqual({ ok: false, error: "Der Eintrag wurde nicht gefunden." });
  });

  it("Beleg zuordnen (bezahlt gebucht) sperrt das direkte Storno: BOOKED_VIA_BANK in den Sperrgründen", async () => {
    const a = await actions();
    const id = await mkIncoming(o.orgId, { issueDate: new Date(Date.UTC(YEAR, 2, 10, 10)), grossCents: 5950 });
    await saveIncomingAllocation(o.orgId, id, { lines: [...LINES] }, "tester", { now: NOW });
    expect((await getIncomingAccounting(o.orgId, id)).reverseBlockers).not.toContain("BOOKED_VIA_BANK");
    const txId = await mkAccountingTx(o, { amountCents: 5950, day: `${YEAR}-05-14`, direction: "DBIT" });
    const r = await a.assignAction(txId, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "INCOMING_PAID", incomingInvoiceId: id, amountCents: 5950 }] });
    expect(r.ok).toBe(true);
    expect((await getIncomingAccounting(o.orgId, id)).reverseBlockers).toContain("BOOKED_VIA_BANK");
    const sug = await loadRowAccounting(o.orgId, [txId], true);
    expect(sug.assignments.get(txId)?.[0]?.target).toBe("INCOMING_PAID");
  });

  it("Umbuchung: Gegenumsatz-Vorschlag im Dialog, Zuordnung mit Gegenumsatz", async () => {
    const a = await actions();
    await dbInternal.ledgerAccount.create({ data: { orgId: o.orgId, number: 1210, name: "Zweitkonto", kind: "MONEY" }, select: { id: true } });
    const { setLedgerIban } = await import("@/domain/accounting/bank/money-accounts");
    await setLedgerIban(o.orgId, { accountNumber: 1210, iban: TEST_IBANS.B }, "test");
    const out = await mkAccountingTx(o, { amountCents: 12345, day: `${YEAR}-05-15`, direction: "DBIT", accountIban: TEST_IBANS.A });
    const inn = await mkAccountingTx(o, { amountCents: 12345, day: `${YEAR}-05-15`, direction: "CRDT", accountIban: TEST_IBANS.B });
    const ctx = await loadAssignContextCore(o.orgId, out);
    expect(ctx.ok && ctx.data.counterparts.map((c) => c.id)).toContain(inn);
    expect(ctx.ok && ctx.data.categories.some((c) => c.direction === "TRANSFER")).toBe(true);
    const transfer = ctx.ok ? ctx.data.categories.find((c) => c.direction === "TRANSFER") : undefined;
    const r = await a.assignAction(out, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: transfer!.key, amountCents: 12345, counterpartTransactionId: inn }] });
    expect(r.ok).toBe(true);
    const r2 = await a.assignAction(inn, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: transfer!.key, amountCents: 12345, counterpartTransactionId: out }] });
    expect(r2.ok).toBe(true);
  });
});

describe("Review-Auflagen", () => {
  it("Seitenaufbau protokolliert keine Regel-Treffer; die lesende Variante schreibt nichts", async () => {
    const org = await mkBankAccountingOrg({ year: YEAR, name: "Bank Regel lesen" });
    await createBankRule(org.orgId, { name: "Gebühren", direction: "DBIT", textContains: "kontoführung", categoryKey: "BANKGEBUEHREN", idempotencyKey: key() }, "tester", { now: NOW });
    const tx = await mkAccountingTx(org, { amountCents: 490, day: `${YEAR}-05-02`, direction: "DBIT", remittance: "Kontoführung Mai" });
    const read = await loadRowAccounting(org.orgId, [tx], true);
    expect(read.rules.get(tx)?.categoryKey).toBe("BANKGEBUEHREN");
    expect(await dbInternal.bankRuleHit.count({ where: { orgId: org.orgId } })).toBe(0);
  });

  it("freie Belegsuche: Nummer, Lieferant, Betrag; nur eigene Firma und passende Richtung; begrenzt", async () => {
    const a = await mkIncoming(o.orgId, { issueDate: new Date(Date.UTC(YEAR, 2, 1, 10)), grossCents: 23800, number: "SUCHE-4711", supplierName: "Sammelhandel Muster" });
    await saveIncomingAllocation(o.orgId, a, { lines: [{ categoryKey: "BUEROBEDARF", netCents: 20000, taxCode: "VST19" }] }, "tester", { now: NOW });
    await mkIncoming(other.orgId, { issueDate: new Date(Date.UTC(YEAR, 2, 1, 10)), grossCents: 23800, number: "SUCHE-FREMD" });
    const credit = await mkIncoming(o.orgId, { issueDate: new Date(Date.UTC(YEAR, 2, 1, 10)), grossCents: 1000, number: "SUCHE-GUTSCHRIFT", docType: "CREDIT_NOTE" });
    const debitTx = await mkAccountingTx(o, { amountCents: 5000, day: `${YEAR}-05-03`, direction: "DBIT" });
    const byNumber = await searchIncomingCore(o.orgId, debitTx, "suche-4711");
    expect(byNumber.ok && byNumber.data.map((h) => h.incomingInvoiceId)).toEqual([a]);
    expect((await searchIncomingCore(o.orgId, debitTx, "sammelhandel")).ok).toBe(true);
    const byAmount = await searchIncomingCore(o.orgId, debitTx, "238,00");
    expect(byAmount.ok && byAmount.data.map((h) => h.incomingInvoiceId)).toContain(a);
    const all = await searchIncomingCore(o.orgId, debitTx, "SUCHE-");
    expect(all.ok && all.data.map((h) => h.number)).not.toContain("SUCHE-FREMD");
    expect(all.ok && all.data.map((h) => h.incomingInvoiceId)).not.toContain(credit);
    const creditTx = await mkAccountingTx(o, { amountCents: 1000, day: `${YEAR}-05-03`, direction: "CRDT" });
    const credits = await searchIncomingCore(o.orgId, creditTx, "SUCHE-");
    expect(credits.ok && credits.data.map((h) => h.incomingInvoiceId)).toEqual([credit]);
    expect(await searchIncomingCore(o.orgId, "fremd", "x")).toEqual({ ok: false, error: "Der Eintrag wurde nicht gefunden." });
    expect(await searchIncomingCore(other.orgId, debitTx, "SUCHE")).toEqual({ ok: false, error: "Der Eintrag wurde nicht gefunden." });
    expect(await searchIncomingCore(o.orgId, debitTx, "  ")).toEqual({ ok: false, error: "Bitte einen Suchbegriff eingeben." });
    const act = await actions();
    expect((await act.searchIncomingAction(debitTx, "SUCHE-4711")).ok).toBe(true);
    session.site = "cross-site";
    expect(await act.searchIncomingAction(debitTx, "SUCHE-4711")).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
  });

  it("Domain: Rückgabe eigener Zahlung nur als Umbuchung (Ausgaben-Kategorie, Kasse, Beleg abgelehnt)", async () => {
    const a = await actions();
    const own = await mkAccountingTx(o, { amountCents: 777, day: `${YEAR}-05-06`, direction: "CRDT", kind: "OWN_RETURN" });
    const cat = await a.assignAction(own, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "BUEROBEDARF", amountCents: 777 }] });
    expect(cat).toEqual({ ok: false, error: "Die Kategorie kann hier nicht verwendet werden." });
    const cash = await a.assignAction(own, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CASH", cashBookId: "x", amountCents: 777 }] });
    expect(cash.ok).toBe(false);
    expect(await assignedCount(own)).toBe(0);
  });
});

describe("Actions: Belege fehlen", () => {
  it("Eigenbeleg aus dem Formular, verknüpft; gleicher Schlüssel = derselbe Beleg; Liste ohne die Buchung", async () => {
    const a = await actions();
    const txId = await mkAccountingTx(o, { amountCents: 5950, day: `${YEAR}-05-20`, direction: "DBIT" });
    // Eigenbeleg nur an einer Buchung ohne Vorsteuer (§ 15 Abs. 1 Nr. 1 UStG): Zuordnung mit NO_VST.
    const asg = await assignBankTransaction(o.orgId, txId, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "BUEROBEDARF", amountCents: 5950, taxCode: "NO_VST" }] }, "tester", { now: NOW, createdBy: "user" });
    const assignmentId = asg.assignments[0]!.id;
    expect((await listMissingReceipts(o.orgId, { limit: 100 }, { now: NOW })).rows.map((r) => r.id)).toContain(assignmentId);

    const input = { date: `${YEAR}-05-20`, amountCents: 5950, payee: "Papierhandel Muster", reason: "Kassenbon verloren gegangen", categoryKey: "BUEROBEDARF", assignmentId, idempotencyKey: key() };
    const first = await a.ownReceiptAction(input);
    expect(first).toMatchObject({ ok: true, data: { linked: true, replayed: false, linkProblem: null } });
    const again = await a.ownReceiptAction(input);
    expect(again).toMatchObject({ ok: true, data: { replayed: true } });
    expect((await listMissingReceipts(o.orgId, { limit: 100 }, { now: NOW })).rows.map((r) => r.id)).not.toContain(assignmentId);
    // Betrag weicht ab: feste Meldung mit Hinweis, kein Beleg verknüpft.
    const txB = await mkAccountingTx(o, { amountCents: 3000, day: `${YEAR}-05-21`, direction: "DBIT" });
    const asgB = await assignBankTransaction(o.orgId, txB, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "BUEROBEDARF", amountCents: 3000 }] }, "tester", { now: NOW, createdBy: "user" });
    const mismatch = await a.ownReceiptAction({ ...input, amountCents: 2999, assignmentId: asgB.assignments[0]!.id, idempotencyKey: key() });
    expect(mismatch.ok).toBe(false);
    expect(mismatch).toEqual({ ok: false, error: "Der Betrag des Belegs passt nicht zur Zuordnung. Zuordnung zurücknehmen und Beleg kontiert buchen." });
  });

  it("Beleg verknüpfen", async () => {
    const a = await actions();
    const txId = await mkAccountingTx(o, { amountCents: 1190, day: `${YEAR}-05-22`, direction: "DBIT" });
    const asg = await assignBankTransaction(o.orgId, txId, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "BUEROBEDARF", amountCents: 1190 }] }, "tester", { now: NOW, createdBy: "user" });
    const receipt = await mkIncoming(o.orgId, { issueDate: new Date(Date.UTC(YEAR, 4, 22, 10)), grossCents: 1190 });
    const ok = await a.linkReceiptAction({ assignmentId: asg.assignments[0]!.id, incomingInvoiceId: receipt, idempotencyKey: key() });
    expect(ok).toMatchObject({ ok: true, data: { mode: "BANK", replayed: false } });
    const foreign = await a.linkReceiptAction({ assignmentId: asg.assignments[0]!.id, incomingInvoiceId: "fremd", idempotencyKey: key() });
    expect(foreign.ok).toBe(false);
    const missingPage = await listMissingReceipts(other.orgId, {}, { now: NOW });
    expect(missingPage.rows.map((r) => r.id)).not.toContain(asg.assignments[0]!.id);
  });

  it("Seite „Belege fehlen“: bei AUS Hinweis, bei AN Liste mit Eigenbeleg-Knopf", async () => {
    const { default: Page } = await import("@/app/buchhaltung/belege-fehlen/page");
    session.orgId = off.orgId;
    const aus = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    expect(aus).toContain("Die Buchhaltung ist nicht eingeschaltet.");
    session.orgId = o.orgId;
    const txId = await mkAccountingTx(o, { amountCents: 4700, day: `${YEAR}-05-25`, direction: "DBIT" });
    await assignBankTransaction(o.orgId, txId, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "BUEROBEDARF", amountCents: 4700 }] }, "tester", { now: NOW, createdBy: "user" });
    const an = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    expect(an).toContain("Belege fehlen");
    expect(an).toContain("Eigenbeleg erstellen");
    expect(an).toContain("Vorerfassung, verbindlich ist die Buchführung der Kanzlei.");
    // Ungültiger Cursor aus der Adresszeile: Seite beginnt von vorn.
    const bad = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ cursor: "kaputt" }) }));
    expect(bad).toContain("Eigenbeleg erstellen");
  });
});

describe("Actions: Sitzung und Ursprung", () => {
  const calls = async (): Promise<Array<() => Promise<unknown>>> => {
    const a = await actions();
    return [
      () => a.loadAssignContextAction("x"),
      () => a.assignAction("x", {}),
      () => a.undoAssignmentAction("x", {}),
      () => a.linkReceiptAction({}),
      () => a.ownReceiptAction({}),
    ];
  };

  it("ohne Sitzung abgewiesen, keine Schreibwirkung", async () => {
    const txId = await mkAccountingTx(o, { amountCents: 100, day: `${YEAR}-05-26`, direction: "DBIT" });
    session.userId = null;
    const before = await entryCount();
    const a = await actions();
    for (const c of await calls()) await expect(c()).rejects.toThrow("Nicht angemeldet.");
    await expect(a.assignAction(txId, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 100 }] })).rejects.toThrow("Nicht angemeldet.");
    expect(await entryCount()).toBe(before);
    expect(await assignedCount(txId)).toBe(0);
  });

  it("fremder Ursprung mit festem Text abgewiesen, auch mit Sitzung", async () => {
    const txId = await mkAccountingTx(o, { amountCents: 100, day: `${YEAR}-05-27`, direction: "DBIT" });
    session.site = "cross-site";
    const before = await entryCount();
    const a = await actions();
    for (const c of await calls()) expect(await c()).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    expect(await a.assignAction(txId, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 100 }] })).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    expect(await entryCount()).toBe(before);
    expect(await assignedCount(txId)).toBe(0);
  });

  it("fremde Firma: Umsatz nicht gefunden, nichts geschrieben", async () => {
    const a = await actions();
    const txId = await mkAccountingTx(other, { amountCents: 100, day: `${YEAR}-05-28`, direction: "DBIT" });
    const r = await a.assignAction(txId, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 100 }] });
    expect(r).toEqual({ ok: false, error: "Der Eintrag wurde nicht gefunden." });
    expect(await assignedCount(txId)).toBe(0);
  });

  it("bei ausgeschalteter Buchhaltung serverseitig abgelehnt", async () => {
    const a = await actions();
    session.orgId = off.orgId;
    const txId = await mkAccountingTx(off, { amountCents: 100, day: `${YEAR}-05-29`, direction: "DBIT" });
    const r = await a.assignAction(txId, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 100 }] });
    expect(r).toEqual({ ok: false, error: "Die Buchhaltung ist nicht eingeschaltet." });
    expect(await a.loadAssignContextAction(txId)).toEqual({ ok: false, error: "Die Buchhaltung ist nicht eingeschaltet." });
    expect(await assignedCount(txId)).toBe(0);
  });
});

describe("Nachlese-Upload", () => {
  const xml = buildCamt({
    format: "053",
    version: 8,
    iban: TEST_IBANS.C,
    entries: [
      { date: `${YEAR}-04-02`, direction: "CRDT", txs: [{ amountCents: 4200, name: "Kundschaft Muster", iban: "GB82WEST12345698765432", remittance: "RE-1" }] },
      { date: `${YEAR}-04-03`, direction: "DBIT", txs: [{ amountCents: 1500, name: "Lieferant Muster", iban: "GB82WEST12345698765432", remittance: "Miete" }] },
    ],
  });

  async function post(fields: Record<string, string>, bytes = xml): Promise<{ status: number; json: Record<string, unknown> }> {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    form.set("file", new File([new TextEncoder().encode(bytes)], "auszug.xml", { type: "text/xml" }));
    const probe = new Request("http://x/api/bank-statements", { method: "POST", body: form });
    const buf = Buffer.from(await probe.arrayBuffer());
    const res = await POST(new Request("http://x/api/bank-statements", { method: "POST", headers: { "content-type": probe.headers.get("content-type") ?? "", "content-length": String(buf.byteLength) }, body: buf }));
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  it("Vorschau je Richtung, Import der Belastungen nachträglich; bei AUS abgelehnt", async () => {
    const aus = await mkBankAccountingOrg({ year: YEAR, enabled: false, name: "Bank Nachlese" });
    session.orgId = aus.orgId;
    const first = await post({ mode: "commit" });
    expect(first.status).toBe(201);
    expect((first.json.result as { importedCount: number }).importedCount).toBe(1);

    const refused = await post({ mode: "preview", importMode: "SUPPLEMENT" });
    expect(refused).toMatchObject({ status: 409, json: { code: "SUPPLEMENT_NOT_ENABLED" } });
    expect((await post({ mode: "preview", importMode: "KAPUTT" })).status).toBe(400);

    await dbInternal.accountingSettings.update({ where: { orgId: aus.orgId }, data: { enabled: true }, select: { id: true } });
    const dup = await post({ mode: "commit" });
    expect(dup).toMatchObject({ status: 409, json: { code: "ALREADY_IMPORTED", supplementPossible: true } });
    const preview = await post({ mode: "preview", importMode: "SUPPLEMENT" });
    expect(preview.status).toBe(200);
    expect((preview.json.result as { supplement: { debits: number; credits: number } }).supplement).toMatchObject({ debits: 1, credits: 0 });
    const done = await post({ mode: "commit", importMode: "SUPPLEMENT" });
    expect(done.status).toBe(201);
    expect(await dbInternal.bankTransaction.count({ where: { orgId: aus.orgId, direction: "DBIT" } })).toBe(1);
    expect(await dbInternal.bankTransaction.count({ where: { orgId: aus.orgId } })).toBe(2);
  });
});
