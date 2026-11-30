/**
 * Import 2.0: Belastungen, Rueckgaben eigener Zahlungen, Salden und write-once-Archiv der Auszugsdatei nur bei
 * eingeschalteter Buchhaltung; bei AUS exakt wie bisher. Testjahr 2456.
 */
import { createHash } from "node:crypto";
import { promises as fsp, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { BankImportConflictError, BankImportDuplicateError, importBankDocuments, importBankStatement, type BankImportResult } from "@/domain/bank/import";
import { archiveStatementFile, BankStatementArchiveError, statementArchivePath } from "@/domain/bank/statement-archive";
import { buildCamt } from "../helpers/camt-builder";
import { setupAccountingOrg } from "../helpers/accounting";

const IBAN = "DE89370400440532013000";
const NOW = new Date("2456-06-01T08:00:00.000Z");
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const sha = (b: Uint8Array | Buffer): string => createHash("sha256").update(b).digest("hex");
const FIXTURE = readFileSync(path.join(__dirname, "../fixtures/camt/camt053-v08-belastungen.xml"));
const opts = { actor: "tester", source: "UI" as const, now: NOW };

let tmp: string;
let prevDir: string | undefined;
let onOrg: string;
let offOrg: string;
let plainOrg: string;

async function txRows(orgId: string, importId: string) {
  return dbInternal.bankTransaction.findMany({
    where: { orgId, importId },
    select: { amountCents: true, direction: true, status: true, kind: true, returnReason: true },
    orderBy: [{ bookingDate: "asc" }, { amountCents: "asc" }, { direction: "asc" }, { status: "asc" }, { kind: "asc" }],
  });
}

async function importRow(id: string) {
  return dbInternal.bankStatementImport.findUniqueOrThrow({
    where: { id },
    select: { debitsIncluded: true, archiveJson: true, warningsJson: true, skippedCount: true, importedCount: true, mode: true },
  });
}

async function exists(p: string): Promise<boolean> {
  try {
    await fsp.stat(p);
    return true;
  } catch {
    return false;
  }
}

function statementWith(date: string, txs: Array<{ cents: number; ref: string; dir?: "CRDT" | "DBIT" }>, balances = ""): Uint8Array {
  const xml = buildCamt({
    format: "053",
    version: 8,
    iban: IBAN,
    entries: txs.map((t) => ({ date, direction: t.dir, txs: [{ amountCents: t.cents, remittance: t.ref }] })),
  });
  return enc(balances ? xml.replace("</Acct>", `</Acct>${balances}`) : xml);
}

describe("Import mit Belastungen, Salden und Archiv", () => {
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "bank-debits-"));
    prevDir = process.env.ARCHIVE_DIR;
    process.env.ARCHIVE_DIR = path.join(tmp, "archiv");
    onOrg = (await setupAccountingOrg({ year: 2456, enabled: true, name: "Bank Belastung AN 2456" })).orgId;
    offOrg = (await setupAccountingOrg({ year: 2456, enabled: false, name: "Bank Belastung AUS 2456" })).orgId;
    plainOrg = (
      await dbInternal.organization.create({
        data: { legalName: "Bank Belastung ohne Buchhaltung 2456", addressLine1: "Weg 2", postalCode: "12345", city: "Teststadt" },
        select: { id: true },
      })
    ).id;
  }, 60_000);
  afterAll(async () => {
    vi.useRealTimers();
    if (prevDir === undefined) delete process.env.ARCHIVE_DIR;
    else process.env.ARCHIVE_DIR = prevDir;
    await fsp.rm(tmp, { recursive: true, force: true });
  });
  beforeEach(() => resetRateLimits());

  it("AUS (Buchhaltung aus oder nicht eingerichtet): Ergebnis wie bisher, keine Salden, kein Archiv", async () => {
    const results: BankImportResult[] = [];
    for (const orgId of [offOrg, plainOrg]) {
      const preview = await importBankStatement(orgId, FIXTURE, { ...opts, dryRun: true });
      expect(preview.importedCount).toBe(5);
      const r = await importBankStatement(orgId, FIXTURE, opts);
      results.push(r);
      expect(r.status).toBe("imported");
      expect(r.entryCount).toBe(11);
      expect(r.importedCount).toBe(5);
      expect(r.duplicateCount).toBe(0);
      expect(r.skippedCount).toBe(6);
      expect(r.skippedReasons).toEqual({ OUTGOING: 3, RETURN_OF_OUTGOING: 2, NOT_BOOKED: 1 });
      expect(r.returnCount).toBe(3);
      expect(r.warnings).toEqual(["UNKNOWN_ACCOUNT", "RETURNS"]);
      expect((await txRows(orgId, r.importId!)).map((t) => [t.amountCents, t.direction, t.status, t.kind])).toEqual([
        [11900, "CRDT", "OPEN", "REGULAR"],
        [11900, "DBIT", "RETURN", "REGULAR"],
        [2000, "CRDT", "RETURN", "REGULAR"],
        [3000, "CRDT", "OPEN", "REGULAR"],
        [700, "DBIT", "RETURN", "REGULAR"],
      ]);
      const row = await importRow(r.importId!);
      expect(row).toMatchObject({ debitsIncluded: false, archiveJson: null, mode: "NORMAL", skippedCount: 6, importedCount: 5 });
      expect(await dbInternal.bankStatementBalance.count({ where: { orgId } })).toBe(0);
      expect(await exists(path.join(tmp, "archiv", "bank-statements", orgId))).toBe(false);
    }
    expect(results[0]).toEqual({ ...results[1], importId: results[0]!.importId });
  });

  it("AN: Belastung OPEN, Rueckgabe eigener Zahlung OWN_RETURN, Ruecklastschrift RETURN, Salden mit Vorzeichen, Archiv", async () => {
    const preview = await importBankStatement(onOrg, FIXTURE, { ...opts, dryRun: true });
    expect(preview.importedCount).toBe(9);
    expect(await exists(path.join(tmp, "archiv", "bank-statements", onOrg))).toBe(false);

    const r = await importBankStatement(onOrg, FIXTURE, opts);
    expect(r.importedCount).toBe(9);
    expect(r.skippedCount).toBe(2);
    expect(r.skippedReasons).toEqual({ ZERO_AMOUNT: 1, NOT_BOOKED: 1 });
    expect(r.returnCount).toBe(3);
    expect(r.warnings).not.toContain("BALANCE_OUT_OF_RANGE");
    expect((await txRows(onOrg, r.importId!)).map((t) => [t.amountCents, t.direction, t.status, t.kind])).toEqual([
      [11900, "CRDT", "OPEN", "REGULAR"],
      [490, "DBIT", "OPEN", "REGULAR"],
      [5000, "CRDT", "OPEN", "OWN_RETURN"],
      [11900, "DBIT", "RETURN", "REGULAR"],
      [2000, "CRDT", "RETURN", "REGULAR"],
      [3000, "CRDT", "OPEN", "OWN_RETURN"],
      [3000, "CRDT", "OPEN", "REGULAR"],
      [700, "DBIT", "OPEN", "REGULAR"],
      [700, "DBIT", "RETURN", "REGULAR"],
    ]);

    const balances = await dbInternal.bankStatementBalance.findMany({
      where: { orgId: onOrg },
      select: { importId: true, accountIban: true, statementRef: true, code: true, balanceDate: true, amountCents: true, currency: true },
      orderBy: { balanceDate: "asc" },
    });
    expect(balances).toEqual([
      { importId: r.importId, accountIban: IBAN, statementRef: "STMT-2456-03-001", code: "OPBD", balanceDate: new Date("2456-03-01T00:00:00.000Z"), amountCents: -25000, currency: "EUR" },
      { importId: r.importId, accountIban: IBAN, statementRef: "STMT-2456-03-001", code: "CLBD", balanceDate: new Date("2456-04-01T00:00:00.000Z"), amountCents: 123456, currency: "EUR" },
    ]);

    const row = await importRow(r.importId!);
    expect(row.debitsIncluded).toBe(true);
    const archive = JSON.parse(row.archiveJson!) as Array<{ sha256: string; path: string; size: number }>;
    const fileSha = sha(FIXTURE);
    expect(archive).toEqual([{ sha256: fileSha, path: `bank-statements/${onOrg}/2456/${fileSha}.xml`, size: FIXTURE.length }]);
    const stored = await fsp.readFile(path.join(tmp, "archiv", ...archive[0]!.path.split("/")));
    expect(sha(stored)).toBe(fileSha);
  });

  it("zweiter Import derselben Datei: Duplikat, Archivdatei wird nicht neu geschrieben", async () => {
    const fileSha = sha(FIXTURE);
    const abs = path.join(tmp, "archiv", "bank-statements", onOrg, "2456", `${fileSha}.xml`);
    const before = await fsp.stat(abs);
    await expect(importBankStatement(onOrg, FIXTURE, opts)).rejects.toBeInstanceOf(BankImportDuplicateError);
    const after = await fsp.stat(abs);
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    // Direkt: gleicher Inhalt = vorhanden ok, nichts neu angelegt.
    const again = await archiveStatementFile(onOrg, FIXTURE, 2456);
    expect(again).toEqual({ sha256: fileSha, path: `bank-statements/${onOrg}/2456/${fileSha}.xml`, size: FIXTURE.length, created: false });
    expect((await fsp.stat(abs)).ino).toBe(before.ino);
  });

  it("Archivfehler (abweichender Inhalt unter dem Zielnamen) -> kein Import (fail-closed)", async () => {
    const bytes = statementWith("2456-04-02", [{ cents: 1500, ref: "Archivfehler" }]);
    const target = path.join(tmp, "archiv", ...statementArchivePath(onOrg, 2456, sha(bytes)).split("/"));
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, "fremder Inhalt");
    const importsBefore = await dbInternal.bankStatementImport.count({ where: { orgId: onOrg } });
    const txBefore = await dbInternal.bankTransaction.count({ where: { orgId: onOrg } });
    const err = await importBankStatement(onOrg, bytes, opts).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BankStatementArchiveError);
    expect((err as Error).message).not.toContain(onOrg);
    expect(await dbInternal.bankStatementImport.count({ where: { orgId: onOrg } })).toBe(importsBefore);
    expect(await dbInternal.bankTransaction.count({ where: { orgId: onOrg } })).toBe(txBefore);
    expect(await fsp.readFile(target, "utf8")).toBe("fremder Inhalt");
  });

  it("Archivfehler (Archivverzeichnis nicht beschreibbar) -> kein Import; Vorschau archiviert nie", async () => {
    const bytes = statementWith("2456-04-03", [{ cents: 1600, ref: "Kein Verzeichnis" }]);
    const blocker = path.join(tmp, "blockiert");
    await fsp.writeFile(blocker, "keine Verzeichnis");
    process.env.ARCHIVE_DIR = blocker;
    try {
      const preview = await importBankStatement(onOrg, bytes, { ...opts, dryRun: true });
      expect(preview.importedCount).toBe(1);
      await expect(importBankStatement(onOrg, bytes, opts)).rejects.toBeInstanceOf(BankStatementArchiveError);
    } finally {
      process.env.ARCHIVE_DIR = path.join(tmp, "archiv");
    }
    expect(await dbInternal.bankTransaction.count({ where: { orgId: onOrg, remittance: "Kein Verzeichnis" } })).toBe(0);
  });

  it("Saldo ueber int4: Warnung BALANCE_OUT_OF_RANGE, Saldo nicht gespeichert, Import laeuft", async () => {
    const big =
      '<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">30000000.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2456-04-30</Dt></Dt></Bal>';
    const bytes = statementWith("2456-04-10", [{ cents: 1700, ref: "Gross" }, { cents: 250, ref: "Gebuehr", dir: "DBIT" }], big);
    const r = await importBankStatement(onOrg, bytes, opts);
    expect(r.importedCount).toBe(2);
    expect(r.warnings).toContain("BALANCE_OUT_OF_RANGE");
    expect(JSON.parse((await importRow(r.importId!)).warningsJson!)).toContain("BALANCE_OUT_OF_RANGE");
    expect(await dbInternal.bankStatementBalance.count({ where: { importId: r.importId! } })).toBe(0);
  });

  it("FinTS mit mehreren Dokumenten: jedes Dokument einzeln archiviert", async () => {
    const docs = [
      enc(buildCamt({ format: "052", version: 8, iban: IBAN, entries: [{ date: "2456-05-02", txs: [{ amountCents: 1800, remittance: "Abruf 1" }] }] })),
      enc(buildCamt({ format: "052", version: 8, iban: IBAN, entries: [{ date: "2456-05-03", direction: "DBIT", txs: [{ amountCents: 900, remittance: "Abruf 2" }] }] })),
    ];
    const r = await importBankDocuments(onOrg, docs, { actor: "tester", source: "FINTS", now: NOW, expectedIban: IBAN });
    expect(r.importedCount).toBe(2);
    const row = await importRow(r.importId!);
    expect(row.debitsIncluded).toBe(true);
    const archive = JSON.parse(row.archiveJson!) as Array<{ sha256: string; path: string; size: number }>;
    expect(archive).toEqual(docs.map((d) => ({ sha256: sha(d), path: `bank-statements/${onOrg}/2456/${sha(d)}.xml`, size: d.length })));
    for (const [i, a] of archive.entries()) {
      expect(sha(await fsp.readFile(path.join(tmp, "archiv", ...a.path.split("/"))))).toBe(sha(docs[i]!));
    }
  });

  it("Schalter zwischen Lesen und Transaktion umgelegt -> Konflikt, kein Import", async () => {
    const bytes = statementWith("2456-04-20", [{ cents: 1900, ref: "Umgelegt" }, { cents: 300, ref: "Umgelegt Gebuehr", dir: "DBIT" }]);
    // Erster Lesezugriff (vor dem Parsen) sieht "an", die Transaktion liest den echten Stand (aus).
    const spy = vi.spyOn(dbInternal.accountingSettings, "findUnique").mockResolvedValueOnce({ enabled: true } as never);
    try {
      await expect(importBankStatement(offOrg, bytes, opts)).rejects.toBeInstanceOf(BankImportConflictError);
    } finally {
      spy.mockRestore();
    }
    expect(await dbInternal.bankTransaction.count({ where: { orgId: offOrg, remittance: { startsWith: "Umgelegt" } } })).toBe(0);
    expect(await dbInternal.bankStatementImport.count({ where: { orgId: offOrg, fileSha256: sha(bytes) } })).toBe(0);
  });

  it("FinTS bei AUS: Belastung verworfen, kein Archiv", async () => {
    const docs = [enc(buildCamt({ format: "052", version: 8, iban: IBAN, entries: [{ date: "2456-05-04", direction: "DBIT", txs: [{ amountCents: 900, remittance: "Abruf AUS" }] }] }))];
    const r = await importBankDocuments(offOrg, docs, { actor: "tester", source: "FINTS", now: NOW, expectedIban: IBAN });
    expect(r.importedCount).toBe(0);
    expect(r.skippedReasons).toEqual({ OUTGOING: 1 });
    const row = await importRow(r.importId!);
    expect(row).toMatchObject({ debitsIncluded: false, archiveJson: null });
  });
});
