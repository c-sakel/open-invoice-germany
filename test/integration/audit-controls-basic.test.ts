/** Kontrollen ohne Buchhaltung: Belege, Nummern, Schutz der Daten, Zugang. Jede Kontrolle einmal grün und einmal auffällig. */
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { createApiKey } from "@/domain/api-key/create";
import { CONTROLS } from "@/domain/audit/controls/registry";
import { runControls, type RunControlsOptions } from "@/domain/audit/controls/run";
import { explainNumberGap, listGapExplanations } from "@/domain/audit/controls/number-gaps";
import { loadNumberSeries } from "@/domain/audit/controls/number-read";
import { headline, subline } from "@/domain/audit/controls/state-text";
import { recordRestoreTest } from "@/domain/audit/restore-test";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { mkIncoming } from "../helpers/accounting-incoming";

const NOW = new Date("2026-08-15T10:00:00Z");
const ago = (days: number): Date => new Date(NOW.getTime() - days * 86_400_000);
let orgId: string;
let customerId: string;

const control = async (key: string, options: RunControlsOptions = {}) => (await runControls(orgId, { now: NOW, only: [key], ...options })).rows[0];

async function invoice(number: string | null, extra: { type?: string; finalizedAt?: Date; status?: string } = {}): Promise<string> {
  return (await dbInternal.invoice.create({ data: { orgId, customerId, number, status: extra.status ?? "FINALIZED", type: extra.type ?? "INVOICE", issueDate: ago(20), finalizedAt: extra.finalizedAt ?? ago(0), netTotalCents: 100 }, select: { id: true } })).id;
}

beforeAll(async () => {
  process.env.AUTH_SECRET ??= "test-auth-secret-mindestens-16-zeichen";
  orgId = (await dbInternal.organization.create({ data: { legalName: "Kontrolle GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin" } })).id;
  await ensureOrgMasterdata(dbInternal, orgId);
  customerId = (await dbInternal.customer.create({ data: { orgId, name: "Kunde AG", addressLine1: "Weg 2", postalCode: "10115", city: "Berlin" } })).id;
});

afterEach(() => {
  delete process.env.RESTORE_STATUS_FILE;
  delete process.env.BACKUP_STATUS_FILE;
});

describe("Registry", () => {
  it("jede Kontrolle ist vollständig beschrieben, Schlüssel sind eindeutig, Texte ohne Gedankenstrich", () => {
    expect(new Set(CONTROLS.map((c) => c.key)).size).toBe(CONTROLS.length);
    for (const c of CONTROLS) {
      expect(c.rz, c.key).toMatch(/GoBD Rz\. \d+/);
      expect(`${c.title} ${c.why} ${c.action}`, c.key).not.toMatch(/[–—]|zertifiziert|garantiert/i);
      expect(c.href, c.key).toMatch(/^[/#]/);
    }
  });

  it("neue Firma ohne Buchhaltung: nichts Rotes, nichts stürzt ab, nichts über Buchungen", async () => {
    const o = await runControls(orgId, { now: NOW });
    expect(o.action).toBe(0);
    expect(o.rows.filter((r) => r.text.includes("nicht geklappt"))).toEqual([]);
    expect(o.rows.map((r) => r.key)).not.toEqual(expect.arrayContaining(["BOOKINGS_LATE"]));
    for (const k of ["MONTHS_OPEN", "INVOICES_BOOKED", "CASH_DAILY", "CASH_COUNT", "BANK_BALANCE", "RECEIPTS_MISSING"]) expect(o.rows.some((r) => r.key === k), k).toBe(false);
    // Ohne Rechnung und Buchung ist die fehlende Verfahrensdokumentation nur ein Hinweis, danach ein roter Punkt.
    const doc = async () => (await runControls(orgId, { now: NOW, only: ["PROCEDURE_DOC"] })).rows[0].state;
    expect(await doc()).toBe("HINT");
    const first = await invoice("KD-1");
    expect(await doc()).toBe("ACTION");
    await dbInternal.invoice.delete({ where: { id: first } });
  });

  it("eine gescheiterte Kontrolle hält die anderen nicht auf", async () => {
    const o = await runControls(orgId, { now: NOW, only: ["DB_GUARD", "CHAIN"], providers: { dbGuard: () => Promise.reject(new Error("weg")) } });
    expect(o.rows.map((r) => r.state)).toEqual(["HINT", "UNKNOWN"]);
  });

  it("Gesamtstand in einem Satz", () => {
    expect(headline({ action: 3, hint: 1 })).toBe("3 Punkte brauchen dich");
    expect(headline({ action: 1, hint: 0 })).toBe("Ein Punkt braucht dich");
    expect(headline({ action: 0, hint: 2 })).toBe("Nichts Dringendes");
    expect(headline({ action: 0, hint: 0 })).toBe("Alles in Ordnung");
    expect(subline({ action: 0, hint: 0, unknown: 1, total: 12 })).toBe("11 Kontrollen ohne Befund. Eine Sache kann das Programm nicht selbst prüfen.");
  });
});

describe("Nummern", () => {
  it("Lücke bei Rechnungen ist rot, lässt sich genau einmal erklären und ist dann grün; der Zähler bleibt fest", async () => {
    await dbInternal.numberRange.upsert({
      where: { orgId_docType_year: { orgId, docType: "INVOICE", year: 2026 } },
      create: { orgId, docType: "INVOICE", year: 2026, prefix: "RE-", pattern: "{PREFIX}{YYYY}-{SEQ}", seqPadding: 4, currentValue: 4, isActive: true },
      update: { prefix: "RE-", pattern: "{PREFIX}{YYYY}-{SEQ}", seqPadding: 4, currentValue: 4, isActive: true },
    });
    for (const n of [1, 2, 4]) await invoice(`RE-2026-000${n}`);
    await invoice(null, { status: "DRAFT" });
    expect(await control("NUMBER_GAPS")).toMatchObject({ state: "ACTION", count: 1, details: [{ text: "Rechnungen: RE-2026-0003" }] });

    const gap = (await loadNumberSeries(orgId)).find((s) => s.docType === "INVOICE")!.gaps[0];
    const input = { docType: "INVOICE", seriesKey: gap.seriesKey, from: gap.from, to: gap.to, reason: "Beim Test im alten Programm vergeben" };
    await expect(explainNumberGap(orgId, { ...input, to: 9 }, "chef", NOW)).rejects.toThrow("Diese Lücke gibt es so nicht mehr");
    await expect(explainNumberGap(orgId, { ...input, reason: "x" }, "chef", NOW)).rejects.toThrow();
    const { id } = await explainNumberGap(orgId, input, "chef", NOW);
    expect(await control("NUMBER_GAPS")).toMatchObject({ state: "OK", count: 0 });
    expect(await listGapExplanations(orgId)).toMatchObject([{ id, fromNumber: "RE-2026-0003", reason: input.reason, actor: "chef" }]);
    expect(await dbInternal.changeLog.count({ where: { orgId, entity: "NUMBER_GAP", entityId: id, action: "EXPLAIN", actor: "chef" } })).toBe(1);
  });

  it("Lücke bei Angeboten ist nur ein Hinweis, doppelte Mahnnummer auch", async () => {
    for (const number of ["AN-2026-0001", "AN-2026-0003"]) await dbInternal.quote.create({ data: { orgId, customerId, number, kind: "ANGEBOT" } });
    expect(await control("NUMBER_GAPS")).toMatchObject({ state: "HINT", count: 1 });
    expect((await control("NUMBER_DUPLICATES")).state).toBe("OK");
    const invoiceId = (await dbInternal.invoice.findFirstOrThrow({ where: { orgId, number: "RE-2026-0001" } })).id;
    for (let i = 0; i < 2; i++) await dbInternal.dunning.create({ data: { invoiceId, number: "MA-2026-0001", level: i, pdfPath: "x" } });
    expect(await control("NUMBER_DUPLICATES")).toMatchObject({ state: "HINT", count: 1 });
  });
});

describe("Belege ohne Buchhaltung", () => {
  it("zu lange liegen geblieben: erst Hinweis, nach dem Folgemonat rot", async () => {
    const set = (id: string, receivedAt: Date) => dbInternal.$executeRaw`UPDATE "IncomingInvoice" SET "receivedAt" = ${receivedAt} WHERE "id" = ${id}`;
    const id = await mkIncoming(orgId, { issueDate: ago(3), grossCents: 1190, number: "L-1" });
    await set(id, ago(10));
    expect((await control("RECEIPTS_LATE")).state).toBe("OK");
    await set(id, ago(11));
    expect(await control("RECEIPTS_LATE")).toMatchObject({ state: "HINT", count: 1 });
    await set(id, new Date("2026-06-20T10:00:00Z"));
    expect(await control("RECEIPTS_LATE")).toMatchObject({ state: "ACTION", count: 1 });
    await dbInternal.incomingInvoice.update({ where: { id }, data: { status: "CHECKED" } });
    expect((await control("RECEIPTS_LATE")).state).toBe("OK");
  });

  it("fehlende Pflichtangaben; eine Quittung braucht weder Nummer noch Namen", async () => {
    const old = ago(30);
    const bare = { issueDate: null, grossCents: null, number: null, supplierName: null };
    const receipt = await mkIncoming(orgId, { ...bare, issueDate: old, grossCents: 500, docType: "RECEIPT" });
    await dbInternal.$executeRaw`UPDATE "IncomingInvoice" SET "receivedAt" = ${old} WHERE "id" = ${receipt}`;
    expect((await control("RECEIPTS_FIELDS")).state).toBe("OK");
    const inv = await mkIncoming(orgId, bare);
    await dbInternal.$executeRaw`UPDATE "IncomingInvoice" SET "receivedAt" = ${old} WHERE "id" = ${inv}`;
    const r = await control("RECEIPTS_FIELDS");
    expect(r).toMatchObject({ state: "HINT", count: 1 });
    expect(r.details?.[0]).toEqual({ text: "Beleg vom 16.07.2026: Datum, Betrag, Lieferant, Nummer fehlt", href: `/eingang/${inv}` });
  });

  it("gleicher Lieferant und gleiche Nummer; schon als Doppel markierte zählen nicht", async () => {
    const first = await mkIncoming(orgId, { issueDate: ago(3), grossCents: 1190, number: "R 77-1", supplierName: "Holz Muster GmbH", supplierVatId: "DE111111111" });
    expect((await control("RECEIPTS_DUPLICATE")).state).toBe("OK");
    await mkIncoming(orgId, { issueDate: ago(3), grossCents: 1190, number: "r77-1", supplierName: "Anderer Lieferant" });
    expect((await control("RECEIPTS_DUPLICATE")).state).toBe("OK");
    const second = await mkIncoming(orgId, { issueDate: ago(2), grossCents: 1190, number: "r77-1", supplierName: "HOLZ MUSTER GMBH" });
    expect(await control("RECEIPTS_DUPLICATE")).toMatchObject({ state: "HINT", count: 1, details: [{ href: `/eingang/${second}` }] });
    await dbInternal.incomingInvoice.update({ where: { id: second }, data: { duplicateOfId: first } });
    expect((await control("RECEIPTS_DUPLICATE")).state).toBe("OK");
  });
});

describe("Schutz der Daten", () => {
  it("Änderungsprotokoll: nie geprüft, gültig, zu lange her, Abweichung", async () => {
    expect((await control("CHAIN")).state).toBe("HINT");
    await verifyOrgChain(orgId, "UI");
    const fresh = new Date();
    expect((await control("CHAIN", { now: fresh })).state).toBe("OK");
    expect((await control("CHAIN", { now: new Date(fresh.getTime() + 15 * 86_400_000) })).state).toBe("ACTION");
    await dbInternal.chainVerification.create({ data: { orgId, checkedAt: new Date(fresh.getTime() + 1000), valid: false, entries: 3, brokenEntryId: 1, lastHash: "x", durationMs: 1, trigger: "UI" } });
    expect((await control("CHAIN", { now: fresh })).state).toBe("ACTION");
  });

  it("Archiv: frisch ausgestellt ist kein Rückstand, nach Tagen schon", async () => {
    expect((await control("ARCHIVE_COMPLETE")).state).toBe("OK");
    const id = await invoice("RE-2026-0005", { finalizedAt: ago(3) });
    expect(await control("ARCHIVE_COMPLETE")).toMatchObject({ state: "HINT", count: 1 });
    await dbInternal.invoice.update({ where: { id }, data: { finalizedAt: ago(9) } });
    expect((await control("ARCHIVE_COMPLETE")).state).toBe("ACTION");
  });

  it("Sicherung und Probe der Rücksicherung", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ampel-"));
    expect((await control("BACKUP")).state).toBe("UNKNOWN");
    process.env.BACKUP_STATUS_FILE = path.join(dir, "backup.txt");
    expect((await control("BACKUP")).state).toBe("ACTION");
    await writeFile(process.env.BACKUP_STATUS_FILE, `OK ${ago(1).toISOString()}\nFEHLER ${NOW.toISOString()} Platz\n`);
    expect((await control("BACKUP")).state).toBe("OK");

    expect(await control("RESTORE_TEST")).toMatchObject({ state: "HINT", text: "Noch ist keine Probe der Rücksicherung festgehalten." });
    await expect(recordRestoreTest(orgId, { testedOn: "2026-08-16", ok: true }, "chef", NOW)).rejects.toThrow("Zukunft");
    await recordRestoreTest(orgId, { testedOn: "2026-08-01", ok: true, note: "Testrechner" }, "chef", NOW);
    expect(await control("RESTORE_TEST")).toMatchObject({ state: "OK", text: "Zuletzt am 01.08.2026 geprobt, mit Erfolg." });
    expect(await dbInternal.changeLog.count({ where: { orgId, entity: "RESTORE_TEST" } })).toBe(1);
    process.env.RESTORE_STATUS_FILE = path.join(dir, "restore.txt");
    await writeFile(process.env.RESTORE_STATUS_FILE, `OK 2026-07-01T05:30:00Z datei\nFEHLER 2026-08-09T05:30:00Z Anzahl weicht ab\n`);
    expect(await control("RESTORE_TEST")).toMatchObject({ state: "ACTION", text: "Die Probe vom 09.08.2026 ist gescheitert." });
    expect((await control("RESTORE_TEST", { now: new Date("2027-08-01T10:00:00Z") })).state).toBe("ACTION");
    delete process.env.RESTORE_STATUS_FILE;
    expect((await control("RESTORE_TEST", { now: new Date("2027-08-01T10:00:00Z") })).state).toBe("HINT");
  });

  it("Auskünfte anderer Bereiche: Datenbank-Schutz, Archivdateien, Verfahrensdokumentation", async () => {
    const guard = (ok: boolean) => ({ dbGuard: () => Promise.resolve({ ok, expected: 12, active: ok ? 12 : 10, missing: ok ? [] : ["a", "b"] }) });
    expect(await control("DB_GUARD", { providers: guard(true) })).toMatchObject({ state: "OK" });
    expect(await control("DB_GUARD", { providers: guard(false) })).toMatchObject({ state: "ACTION", count: 2 });
    const files = (checkedAt: Date | null, problems = 0) => ({ archiveCheck: () => Promise.resolve({ checkedAt, files: 20, problems, complete: true }) });
    expect((await control("ARCHIVE_FILES", { providers: files(null) })).state).toBe("HINT");
    expect((await control("ARCHIVE_FILES", { providers: files(ago(2)) })).state).toBe("OK");
    expect(await control("ARCHIVE_FILES", { providers: files(ago(2), 3) })).toMatchObject({ state: "ACTION", count: 3 });
    const doc = (state: "none" | "draft" | "approved" | "outdated") => ({ procedureDoc: () => Promise.resolve({ state, version: 2, approvedAt: ago(5), openAnswers: 3, changes: ["Neue Kasse"] }) });
    expect((await control("PROCEDURE_DOC", { providers: doc("none") })).state).toBe("ACTION");
    expect((await control("PROCEDURE_DOC", { providers: doc("draft") })).state).toBe("HINT");
    expect(await control("PROCEDURE_DOC", { providers: doc("outdated") })).toMatchObject({ state: "HINT", details: [{ text: "Neue Kasse" }] });
    expect(await control("PROCEDURE_DOC", { providers: doc("approved") })).toMatchObject({ state: "OK", text: "Fassung 2 vom 10.08.2026 ist aktuell." });
  });
});

describe("Zugang", () => {
  it("Inhaber ohne zweiten Schritt, ungenutzte Konten, geteilte Konten nur als Frage", async () => {
    const owner = await dbInternal.user.create({ data: { email: "chef@example.com", passwordHash: "x", role: "INHABER", orgId, lastLoginAt: ago(1) } });
    expect(await control("OWNER_2FA")).toMatchObject({ state: "HINT", count: 1 });
    await dbInternal.user.update({ where: { id: owner.id }, data: { totpEnabledAt: ago(1) } });
    expect((await control("OWNER_2FA")).state).toBe("OK");
    expect(await control("UNUSED_ACCOUNTS")).toBeUndefined();
    const old = await dbInternal.user.create({ data: { email: "aushilfe@example.com", passwordHash: "x", role: "MITARBEIT", orgId, lastLoginAt: ago(200) } });
    const r = await control("UNUSED_ACCOUNTS");
    expect(r).toMatchObject({ state: "HINT", count: 1 });
    expect(JSON.stringify(r)).not.toContain("example.com");
    await dbInternal.user.update({ where: { id: old.id }, data: { blockedAt: NOW } });
    expect(await control("UNUSED_ACCOUNTS")).toBeUndefined();
    expect((await control("SHARED_ACCOUNTS")).state).toBe("UNKNOWN");
  });

  it("Schlüssel: nur schreibende ohne Enddatum fallen auf", async () => {
    expect(await control("API_KEYS")).toBeUndefined();
    await createApiKey(orgId, { name: "Lesen", scopes: ["read"] });
    expect((await control("API_KEYS")).state).toBe("OK");
    await createApiKey(orgId, { name: "Shop", scopes: ["read", "write"] });
    expect(await control("API_KEYS")).toMatchObject({ state: "HINT", count: 1 });
  });
});
