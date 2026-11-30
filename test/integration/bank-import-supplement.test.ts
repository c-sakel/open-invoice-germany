/**
 * Nachlese: dieselbe Datei erneut einlesen, nur fehlende Umsaetze ergaenzen (eigener Import mit abgeleitetem Datei-Hash,
 * Unique-Index unveraendert). Testjahr 2461.
 */
import { createHash } from "node:crypto";
import { promises as fsp, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import {
  BankImportDuplicateError,
  BankSupplementNotEnabledError,
  importBankStatement,
  supplementFileSha256,
} from "@/domain/bank/import";
import { bankImportInputSchema } from "@/schemas/bank";
import { bankImportResultSchema, serializeBankImportResult } from "@/api/serializers/bank";
import { buildCamt } from "../helpers/camt-builder";
import { setupAccountingOrg } from "../helpers/accounting";

const IBAN = "DE89370400440532013000";
const NOW = new Date("2461-06-01T08:00:00.000Z");
const FIXTURE = readFileSync(path.join(__dirname, "../fixtures/camt/camt053-v08-belastungen.xml"));
const sha = (b: Uint8Array | Buffer): string => createHash("sha256").update(b).digest("hex");
const opts = { actor: "tester", source: "UI" as const, now: NOW };
const supp = { ...opts, mode: "SUPPLEMENT" as const };

let tmp: string;
let prevDir: string | undefined;

async function mkOrg(name: string, enabled: boolean): Promise<string> {
  return (await setupAccountingOrg({ year: 2461, enabled, name: `Nachlese ${name} 2461` })).orgId;
}
const setEnabled = async (orgId: string, enabled: boolean): Promise<void> => {
  await dbInternal.accountingSettings.update({ where: { orgId }, data: { enabled }, select: { id: true } });
};
const count = (orgId: string): Promise<number> => dbInternal.bankTransaction.count({ where: { orgId } });

describe("Nachlese", () => {
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "bank-supp-"));
    prevDir = process.env.ARCHIVE_DIR;
    process.env.ARCHIVE_DIR = path.join(tmp, "archiv");
  });
  afterAll(async () => {
    vi.useRealTimers();
    if (prevDir === undefined) delete process.env.ARCHIVE_DIR;
    else process.env.ARCHIVE_DIR = prevDir;
    await fsp.rm(tmp, { recursive: true, force: true });
  });
  beforeEach(() => resetRateLimits());

  it("bei AUS importiert, spaeter AN: Nachlese ergaenzt nur Belastungen und Rueckgaben, Gutschriften sind Dubletten", async () => {
    const orgId = await mkOrg("Aufbau", false);
    const first = await importBankStatement(orgId, FIXTURE, opts);
    expect(first.importedCount).toBe(5);
    expect(await count(orgId)).toBe(5);
    await setEnabled(orgId, true);

    // Normaler Import der bekannten Datei: Duplikat mit Hinweis auf die Nachlese.
    const dup = await importBankStatement(orgId, FIXTURE, opts).catch((e: unknown) => e);
    expect(dup).toBeInstanceOf(BankImportDuplicateError);
    expect((dup as BankImportDuplicateError).supplementPossible).toBe(true);
    const previewDup = await importBankStatement(orgId, FIXTURE, { ...opts, dryRun: true });
    expect(previewDup.duplicateOf).toMatchObject({ importId: first.importId, supplementPossible: true });

    const preview = await importBankStatement(orgId, FIXTURE, { ...supp, dryRun: true });
    expect(preview).toMatchObject({ status: "preview", importedCount: 4, duplicateCount: 5, supplement: { debits: 2, credits: 0, ownReturns: 2 } });
    expect(await count(orgId)).toBe(5);

    const r = await importBankStatement(orgId, FIXTURE, supp);
    expect(r).toMatchObject({ status: "imported", importedCount: 4, duplicateCount: 5, supplement: { debits: 2, credits: 0, ownReturns: 2 } });
    expect(await count(orgId)).toBe(9);
    const row = await dbInternal.bankStatementImport.findUniqueOrThrow({
      where: { id: r.importId! },
      select: { mode: true, sourceSha256: true, fileSha256: true, debitsIncluded: true, archiveJson: true, importedCount: true },
    });
    const source = sha(FIXTURE);
    expect(row).toMatchObject({ mode: "SUPPLEMENT", sourceSha256: source, fileSha256: supplementFileSha256(source, 1), debitsIncluded: true, importedCount: 4 });
    expect(row.fileSha256).toBe(sha(Buffer.from(`supplement\n${source}\n1`)));
    expect(JSON.parse(row.archiveJson ?? "[]")).toEqual([expect.objectContaining({ sha256: source })]);
    // Ergaenzte Umsaetze: Belastung OPEN, eigene Rueckgabe OWN_RETURN.
    const added = await dbInternal.bankTransaction.findMany({ where: { orgId, importId: r.importId! }, select: { direction: true, kind: true, status: true } });
    expect(added.filter((t) => t.kind === "OWN_RETURN")).toHaveLength(2);
    expect(added.filter((t) => t.direction === "DBIT").every((t) => t.status === "OPEN")).toBe(true);
    // Ersterfassung unveraendert, Unique-Index unveraendert (ein Eintrag mit dem Datei-Hash).
    expect(await dbInternal.bankStatementImport.count({ where: { orgId, fileSha256: source } })).toBe(1);
  });

  it("zweite Nachlese: nichts Neues, eigener Import-Eintrag mit naechster Nummer", async () => {
    const orgId = await mkOrg("Zweite", false);
    await importBankStatement(orgId, FIXTURE, opts);
    await setEnabled(orgId, true);
    await importBankStatement(orgId, FIXTURE, supp);
    const again = await importBankStatement(orgId, FIXTURE, supp);
    expect(again).toMatchObject({ status: "imported", importedCount: 0, duplicateCount: 9, supplement: { debits: 0, credits: 0, ownReturns: 0 } });
    expect(again.warnings).toContain("NOTHING_NEW");
    expect(await count(orgId)).toBe(9);
    const rows = await dbInternal.bankStatementImport.findMany({ where: { orgId, mode: "SUPPLEMENT" }, select: { fileSha256: true, sourceSha256: true }, orderBy: { createdAt: "asc" } });
    const source = sha(FIXTURE);
    expect(rows.map((x) => x.fileSha256).sort()).toEqual([supplementFileSha256(source, 1), supplementFileSha256(source, 2)].sort());
    expect(rows.every((x) => x.sourceSha256 === source)).toBe(true);
  });

  it("bei AN schon beim ersten Mal importiert: kein Hinweis auf Nachlese, Nachlese ergaenzt nichts", async () => {
    const orgId = await mkOrg("Gleich", true);
    await importBankStatement(orgId, FIXTURE, opts);
    const dup = await importBankStatement(orgId, FIXTURE, opts).catch((e: unknown) => e);
    expect(dup).toBeInstanceOf(BankImportDuplicateError);
    expect((dup as BankImportDuplicateError).supplementPossible).toBe(false);
    const r = await importBankStatement(orgId, FIXTURE, supp);
    expect(r.importedCount).toBe(0);
    expect(await count(orgId)).toBe(9);
  });

  it("bei AUS: Nachlese und Vorschau der Nachlese scheitern mit SUPPLEMENT_NOT_ENABLED, nichts gespeichert", async () => {
    const orgId = await mkOrg("Aus", false);
    for (const dryRun of [false, true]) {
      const e = await importBankStatement(orgId, FIXTURE, { ...supp, dryRun }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(BankSupplementNotEnabledError);
      expect(e).toMatchObject({ code: "SUPPLEMENT_NOT_ENABLED", status: 409 });
    }
    expect(await dbInternal.bankStatementImport.count({ where: { orgId } })).toBe(0);
    expect(await count(orgId)).toBe(0);
    // Ohne eingerichtete Buchhaltung ebenso.
    const plain = (await dbInternal.organization.create({ data: { legalName: "Nachlese ohne Buchhaltung 2461", addressLine1: "Weg 2", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
    await expect(importBankStatement(plain, FIXTURE, supp)).rejects.toBeInstanceOf(BankSupplementNotEnabledError);
  });

  it("Nachlese ohne vorherigen Import einer neuen Datei wirkt wie ein Import (Datei-Hash bleibt abgeleitet)", async () => {
    const orgId = await mkOrg("Direkt", true);
    const r = await importBankStatement(orgId, FIXTURE, supp);
    expect(r.importedCount).toBe(9);
    expect(r.supplement).toEqual({ debits: 4, credits: 3, ownReturns: 2 });
  });

  it("parallele Nachlesen derselben Datei: keine doppelten Umsaetze, verschiedene Nummern", async () => {
    const orgId = await mkOrg("Parallel", false);
    await importBankStatement(orgId, FIXTURE, opts);
    await setEnabled(orgId, true);
    const results = await Promise.all([importBankStatement(orgId, FIXTURE, supp), importBankStatement(orgId, FIXTURE, supp)]);
    expect(results.reduce((n, r) => n + r.importedCount, 0)).toBe(4);
    expect(await count(orgId)).toBe(9);
    const fingerprints = await dbInternal.bankTransaction.findMany({ where: { orgId }, select: { fingerprint: true } });
    expect(new Set(fingerprints.map((f) => f.fingerprint)).size).toBe(9);
    const hashes = await dbInternal.bankStatementImport.findMany({ where: { orgId, mode: "SUPPLEMENT" }, select: { fileSha256: true } });
    expect(new Set(hashes.map((h) => h.fileSha256)).size).toBe(2);
  });

  it("Nachlese mit ueberlappender anderer Datei ergaenzt nur die Fingerabdruecke, die fehlen", async () => {
    const orgId = await mkOrg("Ueberlapp", false);
    const xml = (refs: string[]): Uint8Array =>
      new TextEncoder().encode(
        buildCamt({ format: "053", version: 8, iban: IBAN, entries: refs.map((r) => ({ date: "2461-05-02", direction: r.startsWith("A") ? "DBIT" : "CRDT", txs: [{ amountCents: 1234, remittance: r }] })) }),
      );
    const a = xml(["C1", "A1"]);
    await importBankStatement(orgId, a, opts);
    expect(await count(orgId)).toBe(1);
    await setEnabled(orgId, true);
    const r = await importBankStatement(orgId, a, supp);
    expect(r.supplement).toEqual({ debits: 1, credits: 0, ownReturns: 0 });
    expect(await count(orgId)).toBe(2);
  });

  it("Serialisierung: supplement und supplementPossible werden ausgegeben und passen zum Schema", async () => {
    const orgId = await mkOrg("Ausgabe", false);
    await importBankStatement(orgId, FIXTURE, opts);
    await setEnabled(orgId, true);
    const dupPreview = serializeBankImportResult(await importBankStatement(orgId, FIXTURE, { ...opts, dryRun: true }));
    expect(bankImportResultSchema.parse(dupPreview).duplicateOf).toMatchObject({ supplementPossible: true });
    const r = bankImportResultSchema.parse(serializeBankImportResult(await importBankStatement(orgId, FIXTURE, supp)));
    expect(r.supplement).toEqual({ debits: 2, credits: 0, ownReturns: 2 });
    expect(bankImportResultSchema.parse(serializeBankImportResult(await importBankStatement(orgId, FIXTURE, opts).catch(() => importBankStatement(orgId, FIXTURE, { ...opts, dryRun: true })))).supplement).toBeNull();
  });

  it("Eingabeschema: mode Standard NORMAL, nur NORMAL oder SUPPLEMENT", () => {
    expect(bankImportInputSchema.parse({ contentBase64: "QQ==" }).mode).toBe("NORMAL");
    expect(bankImportInputSchema.parse({ contentBase64: "QQ==", mode: "SUPPLEMENT" }).mode).toBe("SUPPLEMENT");
    expect(() => bankImportInputSchema.parse({ contentBase64: "QQ==", mode: "X" })).toThrow();
  });
});
