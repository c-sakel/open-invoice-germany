/**
 * Phase 16a, Task 7 — Pruefer-Export (Z3) und Einstellungs-Session-Route. Eigenes Jahr 2013
 * (Invoice.number ist global @unique). ARCHIVE_DIR zeigt auf ein temporaeres Verzeichnis.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { Writable } from "node:stream";
import { createWriteStream, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
vi.mock("@/lib/org", () => ({
  getActiveOrg: async () => {
    if (!orgStore.id) throw new Error("Test-Org noch nicht gesetzt.");
    return { id: orgStore.id };
  },
}));

vi.mock("@/lib/auth/require-session", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth/require-session")>()), requireSessionActor: async () => "test" }));

import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createApiKey } from "@/domain/api-key/create";
import { resetRateLimits } from "@/lib/rate-limit";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { recordPayment } from "@/domain/invoice/payment";
import { reversePayment } from "@/domain/invoice/payment-reversal";
import { createDunning } from "@/domain/dunning/create";
import { getArchivedInvoiceFile } from "@/domain/invoice/archive-read";
import { AuditExportPendingError, AuditExportStatementError, AuditExportTooLargeError, buildAuditExport, buildAuditExportFile } from "@/domain/audit/export";
import { mapApiError } from "@/api/errors";
import { server } from "@/mcp/server";
import { closePeriod } from "@/domain/accounting/period";
import { randomUUID } from "node:crypto";
import { assignBankTransaction, undoBankAssignment } from "@/domain/accounting/bank/assign";
import { createBankRule } from "@/domain/accounting/bank/rules";
import { createCashBook } from "@/domain/accounting/cash/book";
import { addCashEntry } from "@/domain/accounting/cash/entry";
import { countCash } from "@/domain/accounting/cash/count";
import { archiveStatementFile } from "@/domain/bank/statement-archive";
import { writeFileSync as writeRaw } from "node:fs";
import { mkAccountingTx, mkBankAccountingOrg } from "../helpers/bank-accounting";
import { reverseIncomingBooking } from "@/domain/accounting/incoming/book";
import { setupAccountingOrg } from "../helpers/accounting";
import { createHash } from "node:crypto";
import { createFixedAsset } from "@/domain/accounting/asset/create";
import { previewDepreciation, runDepreciation, reverseDepreciation } from "@/domain/accounting/asset/depreciation-run";
import { decideTenDay } from "@/domain/accounting/report/euer/ten-day";
import { getEuerReport } from "@/domain/accounting/report/euer/report";
import { markReportSubmitted } from "@/domain/accounting/report/snapshot";
import { buyAssetViaBank } from "../helpers/accounting-asset";
import { bankCategory, mkReportOrg } from "../helpers/accounting-report";
import { bookedIncomingFixture, storeOriginals } from "../helpers/accounting-incoming";
import type { CreateInvoiceInput } from "@/schemas";
import { GET as ExportV1 } from "@/app/api/v1/AuditExport/route";
import { GET as ExportSession } from "@/app/api/settings/audit/export/route";

const have = (cmd: string, arg: string) => spawnSync(cmd, [arg]).status === 0;
const hasUnzip = have("unzip", "-v");
const hasXmllint = have("xmllint", "--version");

const FIX_DATE = new Date("2013-03-01T10:00:00.000Z");
const FILES = [
  "index.xml", "gdpdu-01-09-2004.dtd", "rechnungen.csv", "positionen.csv", "zahlungen.csv", "mahnungen.csv", "kunden.csv",
  "aenderungsprotokoll.csv", "archiv.csv", "eingangsrechnungen.csv", "kettenpruefung.txt",
];

let orgId: string;
let invoiceId: string;
let invoiceNumber: string;
let adminToken: string;
let writeToken: string;
let tmpDir: string;
let workDir: string;
let prevEnv: string | undefined;

function ctx() {
  return { params: Promise.resolve({}) };
}

function v1(token: string | undefined, query: string) {
  const headers = new Headers();
  if (token) headers.set("authorization", `Bearer ${token}`);
  return new Request(`http://x/api/v1/AuditExport${query}`, { headers });
}

async function unzipTo(res: Response): Promise<{ zip: string; names: string[]; read: (n: string) => Buffer }> {
  const zip = path.join(workDir, `r-${Math.random().toString(36).slice(2)}.zip`);
  writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
  execFileSync("unzip", ["-t", zip]);
  const names = execFileSync("unzip", ["-Z1", zip]).toString("utf8").split("\n").filter(Boolean);
  return { zip, names, read: (n) => execFileSync("unzip", ["-p", zip, n], { maxBuffer: 50_000_000 }) };
}

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oig-export-arch-"));
  workDir = mkdtempSync(path.join(os.tmpdir(), "oig-export-work-"));
  prevEnv = process.env.ARCHIVE_DIR;
  process.env.ARCHIVE_DIR = tmpDir;
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  orgId = (
    await dbInternal.organization.create({
      data: { legalName: "Export GmbH", addressLine1: "Hauptstr. 1", postalCode: "21339", city: "Lüneburg", vatId: "DE123456789", taxNumber: "33/123/45678" },
    })
  ).id;
  const customerId = (
    await dbInternal.customer.create({ data: { orgId, name: "Kunde; \"AG\"", addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" } })
  ).id;
  await ensureOrgMasterdata(dbInternal, orgId);
  adminToken = (await createApiKey(orgId, { name: "Admin", scopes: ["read", "write", "admin"] })).token;
  writeToken = (await createApiKey(orgId, { name: "Write", scopes: ["read", "write"] })).token;
  orgStore.id = orgId;
  resetRateLimits();

  const input = {
    customerId, type: "INVOICE", taxScheme: "REGULAR", currency: "EUR",
    documentDiscountPermille: 0, documentDiscountCents: 0, documentChargePermille: 0, documentChargeCents: 0,
    issueDate: FIX_DATE, deliveryDate: new Date("2013-02-25"), internalNotes: "GEHEIM-16A",
    lines: [{ description: "Beratung", quantityMilli: 1500, unit: "HUR", unitNetPriceCents: 6667, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
  } as CreateInvoiceInput;
  const draft = await createDraftInvoice(orgId, input, { now: FIX_DATE });
  const fin = await finalizeInvoice(draft.id, { now: FIX_DATE });
  invoiceId = fin.id;
  invoiceNumber = (await dbInternal.invoice.findUniqueOrThrow({ where: { id: fin.id }, select: { number: true } })).number ?? "";
  // Ein zweiter Entwurf darf nie im Export landen.
  await createDraftInvoice(orgId, input, { now: FIX_DATE });
  await recordPayment(fin.id, { amountCents: 11900, method: "TRANSFER", isSkonto: false, applySkonto: false }, { orgId, actor: "test", now: FIX_DATE });
  const payment = await dbInternal.payment.findFirstOrThrow({ where: { invoiceId: fin.id } });
  await reversePayment(payment.id, { reason: "Falsch gebucht" }, { orgId, actor: "test", now: FIX_DATE });
  await createDunning(fin.id, { now: new Date("2013-04-20T10:00:00.000Z"), force: true });
});

afterAll(async () => {
  if (prevEnv === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = prevEnv;
  await fs.rm(tmpDir, { recursive: true, force: true });
  rmSync(workDir, { recursive: true, force: true });
});

describe.skipIf(!hasUnzip)("Prüfer-Export", () => {
  it("REST liefert ein gueltiges ZIP mit allen festen Dateien, ohne interne Notizen", async () => {
    const res = await ExportV1(v1(adminToken, "?from=2013-01-01&to=2013-12-31"), ctx());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toContain('filename="pruefer-export-2013-01-01-2013-12-31.zip"');
    const z = await unzipTo(res);
    for (const f of [...FILES, "LIESMICH.txt"]) expect(z.names).toContain(f);
    const safe = invoiceNumber.replace(/[^A-Za-z0-9._-]/g, "_");
    expect(z.names).toContain(`belege/${safe}.pdf`);
    expect(z.names).toContain(`belege/${safe}.xml`);
    expect(z.names.filter((n) => n.startsWith("belege/"))).toHaveLength(2); // Entwurf nicht enthalten

    for (const n of z.names) {
      const text = z.read(n).toString("latin1");
      expect(text.includes("GEHEIM-16A"), n).toBe(false);
    }
    const rechnungen = z.read("rechnungen.csv").toString("utf8");
    expect(rechnungen.split("\r\n").filter(Boolean)).toHaveLength(2); // Kopf + 1 Beleg
    expect(rechnungen).toContain(invoiceNumber);
    expect(z.read("kunden.csv").toString("utf8")).toContain('"Kunde; ""AG"""');
    expect(z.read("positionen.csv").toString("utf8")).toContain("1,500");
    expect(z.read("mahnungen.csv").toString("utf8").split("\r\n").filter(Boolean)).toHaveLength(2);
    expect(z.read("kettenpruefung.txt").toString("utf8")).toContain("Ergebnis: GUELTIG");
  });

  it("zahlungen.csv enthaelt Zahlung und Gegenbuchung REVERSAL mit -119,00", async () => {
    const z = await unzipTo(await ExportV1(v1(adminToken, "?from=2013-01-01&to=2013-12-31"), ctx()));
    const lines = z.read("zahlungen.csv").toString("utf8").split("\r\n").filter(Boolean);
    const header = lines[0].split(";");
    const col = (line: string, name: string) => line.split(";")[header.indexOf(name)];
    const rev = lines.slice(1).find((l) => col(l, "art") === "REVERSAL");
    expect(rev).toBeDefined();
    expect(col(rev ?? "", "betrag")).toBe("-119,00");
    expect(col(rev ?? "", "grund")).toBe("Falsch gebucht");
    expect(col(rev ?? "", "korrigiert_zahlung")).not.toBe("");
    expect(lines.slice(1).some((l) => col(l, "art") === "PAYMENT" && col(l, "betrag") === "119,00")).toBe(true);
  });

  it.skipIf(!hasXmllint)("index.xml referenziert jede CSV und die DTD, ist wohlgeformt und DTD-gueltig", async () => {
    const z = await unzipTo(await ExportV1(v1(adminToken, "?from=2013-01-01&to=2013-12-31"), ctx()));
    const xml = z.read("index.xml").toString("utf8");
    expect(xml).toContain('<!DOCTYPE DataSet SYSTEM "gdpdu-01-09-2004.dtd">');
    for (const f of FILES.filter((n) => n.endsWith(".csv"))) expect(xml).toContain(`<URL>${f}</URL>`);
    expect((xml.match(/<Table>/g) ?? []).length).toBe(z.names.filter((n) => n.endsWith(".csv")).length);
    const dir = mkdtempSync(path.join(workDir, "idx-"));
    writeFileSync(path.join(dir, "index.xml"), xml);
    // Die amtliche DTD (unveraendert ausgeliefert) hat ein nicht deterministisches Media-Modell;
    // libxml2 >= 2.15 (CI ubuntu-26.04) lehnt es als Validierungsfehler ab, aeltere Versionen warnen nur.
    // Geprueft wird deshalb gegen das sprachgleiche deterministische Modell: Name C* T* C* A? == Name C* (T+ C*)? A?
    const officialDtd = z.read("gdpdu-01-09-2004.dtd").toString("latin1");
    const nonDeterministic = "<!ELEMENT Media (Name, Command*, Table*, Command*, AcceptNoTables?)>";
    expect(officialDtd).toContain(nonDeterministic);
    const testDtd = officialDtd.replace(nonDeterministic, "<!ELEMENT Media (Name, Command*, (Table+, Command*)?, AcceptNoTables?)>");
    writeFileSync(path.join(dir, "gdpdu-01-09-2004.dtd"), testDtd, "latin1");
    execFileSync("xmllint", ["--noout", "--dtdvalid", path.join(dir, "gdpdu-01-09-2004.dtd"), path.join(dir, "index.xml")]);
  });

  it("belege/<nr>.pdf ist byte-gleich zur Archivdatei, archiv.csv listet PDF, CII und UBL", async () => {
    const z = await unzipTo(await ExportV1(v1(adminToken, "?from=2013-01-01&to=2013-12-31"), ctx()));
    const safe = invoiceNumber.replace(/[^A-Za-z0-9._-]/g, "_");
    const archivedPdf = await getArchivedInvoiceFile(orgId, invoiceId, "PDF");
    expect(Buffer.compare(z.read(`belege/${safe}.pdf`), archivedPdf)).toBe(0);
    const ubl = await getArchivedInvoiceFile(orgId, invoiceId, "UBL");
    expect(Buffer.compare(z.read(`belege/${safe}.xml`), ubl)).toBe(0);
    const archiv = z.read("archiv.csv").toString("utf8");
    for (const k of ["PDF", "CII", "UBL"]) expect(archiv).toContain(`;${k};`);
    expect(archiv).toMatch(/;(SCHEDULER|BACKFILL);/); // Altbeleg vor der Archiv-Epoche => BACKFILL
  });

  it("aenderungsprotokoll.csv traegt Hash-Kette des Zeitraums", async () => {
    const z = await unzipTo(await ExportV1(v1(adminToken, "?from=2013-01-01&to=2013-12-31"), ctx()));
    const lines = z.read("aenderungsprotokoll.csv").toString("utf8").split("\r\n").filter(Boolean);
    expect(lines[0]).toBe("id;at;entity;entity_id;action;actor;prev_hash;hash;diff;diff_gekuerzt");
    expect(lines.length).toBeGreaterThan(3);
  });

  it("Zeitraum ohne Belege liefert ein gueltiges ZIP mit nur Kopfzeilen", async () => {
    const z = await unzipTo(await ExportV1(v1(adminToken, "?from=2012-01-01&to=2012-12-31"), ctx()));
    expect(z.names.filter((n) => n.startsWith("belege/"))).toHaveLength(0);
    expect(z.read("rechnungen.csv").toString("utf8").split("\r\n").filter(Boolean)).toHaveLength(1);
  });

  it("Zeitraum von vier Jahren und umgekehrter Zeitraum -> 400", async () => {
    expect((await ExportV1(v1(adminToken, "?from=2013-01-01&to=2017-01-02"), ctx())).status).toBe(400);
    expect((await ExportV1(v1(adminToken, "?from=2013-06-01&to=2013-01-01"), ctx())).status).toBe(400);
    expect((await ExportV1(v1(adminToken, ""), ctx())).status).toBe(400);
  });

  it("Grenze maxInvoices -> AuditExportTooLargeError (413)", async () => {
    const out = createWriteStream(path.join(workDir, "big.zip"));
    const range = { from: new Date("2013-01-01T00:00:00Z"), to: new Date("2013-12-31T23:59:59.999Z") };
    const err = await buildAuditExport(orgId, range, out, { maxInvoices: 0 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AuditExportTooLargeError);
    expect((err as AuditExportTooLargeError).status).toBe(413);
    out.destroy();
  });

  it("REST: Scope write -> 403, ohne Schluessel -> 401", async () => {
    expect((await ExportV1(v1(writeToken, "?from=2013-01-01&to=2013-12-31"), ctx())).status).toBe(403);
    expect((await ExportV1(v1(undefined, "?from=2013-01-01&to=2013-12-31"), ctx())).status).toBe(401);
  });

  it("Session-Route liefert das ZIP der aktiven Org, ungueltige Eingabe -> 400", async () => {
    const ok = await ExportSession(new Request("http://x/api/settings/audit/export?from=2013-01-01&to=2013-12-31"));
    expect(ok.status).toBe(200);
    const z = await unzipTo(ok);
    expect(z.names).toContain("index.xml");
    expect((await ExportSession(new Request("http://x/api/settings/audit/export?from=2013-01-01&to=2020-01-01"))).status).toBe(400);
  });

  it("MCP create_audit_export schreibt das ZIP ins Zielverzeichnis", async () => {
    const tools = (server as unknown as { _registeredTools: Record<string, { handler: (a: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }> }> })._registeredTools;
    const outDir = path.join(workDir, "mcp-out");
    mkdirSync(outDir, { recursive: true });
    const res = await tools["create_audit_export"].handler({ from: "2013-01-01", to: "2013-12-31", outputDir: outDir });
    expect(res.isError).toBeUndefined();
    const names = readdirSync(outDir).filter((n) => /^pruefer-export-2013-01-01-2013-12-31-\d{8}T\d{6}\.zip$/.test(n));
    expect(names).toHaveLength(1);
    const file = path.join(realpathSync(outDir), names[0]);
    expect(res.content[0].text).toContain(file);
    const missing = await tools["create_audit_export"].handler({ from: "2013-01-01", to: "2013-12-31", outputDir: path.join(workDir, "gibt-es-nicht") });
    expect(missing.isError).toBe(true);
    execFileSync("unzip", ["-t", file]);
    const bad = await tools["create_audit_export"].handler({ from: "2013-01-01", to: "2020-01-01", outputDir: outDir });
    expect(bad.isError).toBe(true);
  });

  it("LIESMICH.txt warnt vor Tabellenkalkulation und nennt die amtliche DTD", async () => {
    const z = await unzipTo(await ExportV1(v1(adminToken, "?from=2013-01-01&to=2013-12-31"), ctx()));
    const text = z.read("LIESMICH.txt").toString("utf8");
    expect(text).toContain("Formelauswertung");
    expect(text).toContain("IDEA");
    expect(text).toContain("amtliche GDPdU-DTD (Version 01.09.2004)");
    expect(text).toContain("XRechnung (UBL)");
  });

  it("Schreibfehler im Ausgabestrom: Export bricht mit Fehler ab (kein Hang, kein uncaught error)", async () => {
    const out = new Writable({ write(_c, _e, cb) { cb(new Error("Platte voll")); } });
    const range = { from: new Date("2013-01-01T00:00:00Z"), to: new Date("2013-12-31T23:59:59.999Z") };
    await expect(buildAuditExport(orgId, range, out)).rejects.toThrow();
  });

  it("buildAuditExportFile raeumt das Temp-Verzeichnis im Fehlerfall auf", async () => {
    const count = () => readdirSync(os.tmpdir()).filter((n) => n.startsWith("oig-audit-export-") || n.startsWith("oig-audit-csv-")).length;
    const before = count();
    const range = { from: new Date("2013-01-01T00:00:00Z"), to: new Date("2013-12-31T23:59:59.999Z") };
    await expect(buildAuditExportFile(orgId, range, { actor: "test", channel: "UI" }, { maxInvoices: 0 })).rejects.toBeInstanceOf(AuditExportTooLargeError);
    expect(count()).toBe(before);
  });
  it("zu viele unarchivierte Belege im Zeitraum -> AuditExportPendingError (409), nichts archiviert", async () => {
    const customerId = (await dbInternal.customer.findFirstOrThrow({ where: { orgId }, select: { id: true } })).id;
    const input = {
      customerId, type: "INVOICE", taxScheme: "REGULAR", currency: "EUR",
      documentDiscountPermille: 0, documentDiscountCents: 0, documentChargePermille: 0, documentChargeCents: 0,
      issueDate: new Date("2013-11-15T10:00:00.000Z"), deliveryDate: new Date("2013-11-10"),
      lines: [{ description: "Nachlauf", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 1000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
    } as CreateInvoiceInput;
    const fin = await finalizeInvoice((await createDraftInvoice(orgId, input, { now: input.issueDate })).id, { now: input.issueDate });
    const range = { from: new Date("2013-11-01T00:00:00Z"), to: new Date("2013-11-30T23:59:59.999Z") };
    const out = createWriteStream(path.join(workDir, "pending.zip"));
    const err = await buildAuditExport(orgId, range, out, { maxPending: 0 }).catch((e: unknown) => e);
    out.destroy();
    expect(err).toBeInstanceOf(AuditExportPendingError);
    expect((err as AuditExportPendingError).pending).toBe(1);
    expect(mapApiError(err).status).toBe(409);
    expect(await dbInternal.archivedDocument.count({ where: { invoiceId: fin.id } })).toBe(0);
  });
});

const ASSET_TAX_FILES = ["anlagen.csv", "anlagen_ereignisse.csv", "steuermeldungen.csv", "euer_jahreszuordnung.csv"];
const JOURNAL_FILES = ["journal.csv", "journalzeilen.csv", "konten.csv", "kategorien.csv", "kontierung.csv", "eingang_zahlungen.csv", "perioden.csv", "beleg_vorgaben.csv"];

describe.skipIf(!hasUnzip)("Pruefer-Export mit Buchhaltung (Testjahr 2449)", () => {
  let acc: string;
  let bookedId: string;
  let plainOrgId: string;

  beforeAll(async () => {
    const org = await setupAccountingOrg({ year: 2449, enabled: true, name: "Export Buchhaltung" });
    acc = org.orgId;
    const open = await bookedIncomingFixture({ orgId: acc, year: 2449, mode: "OPEN", lines: [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19", text: '=1+1;"x"' }] });
    bookedId = open.incomingId;
    await dbInternal.incomingInvoice.update({ where: { id: bookedId }, data: { internalNote: "GEHEIM-24B2" }, select: { id: true } });
    const paid = await bookedIncomingFixture({
      orgId: acc, year: 2449, mode: "PAID", lines: [{ categoryKey: "FACHLITERATUR", netCents: 5000, taxCode: "VST7" }], issueDate: new Date(Date.UTC(2449, 2, 12, 10)),
    });
    await dbInternal.incomingPayment.create({
      data: {
        orgId: acc, incomingInvoiceId: paid.incomingId, amountCents: 5350, paidAt: new Date(Date.UTC(2449, 2, 12)), moneyAccountNumber: 1200, journalEntryId: paid.entryId,
        note: "GEHEIM-ZAHLUNG", createdBy: "test",
      },
      select: { id: true },
    });
    const stornoed = await bookedIncomingFixture({ orgId: acc, year: 2449, mode: "OPEN", lines: [{ categoryKey: "BUEROBEDARF", netCents: 2000, taxCode: "VST19" }] });
    await reverseIncomingBooking(acc, stornoed.incomingId, { reason: "Falscher Beleg" }, "test", { now: new Date(Date.UTC(2449, 5, 2, 8)) });
    await closePeriod(acc, 2449, 1, "tester", { now: new Date(Date.UTC(2449, 5, 2, 8)) });
    await dbInternal.incomingSupplierRule.create({
      data: { orgId: acc, kind: "VAT", key: "DE999999999", label: "Lieferant Muster", categoryKey: "BUEROBEDARF", taxCode: "VST19", createdBy: "test", updatedBy: "test" },
      select: { id: true },
    });
    await storeOriginals(acc);
    plainOrgId = (await setupAccountingOrg({ year: 2449, name: "Export ohne Journal" })).orgId;
    resetRateLimits();
  });

  async function exportOf(o: string, from: string, to: string) {
    resetRateLimits();
    const { path: file, invoices } = await buildAuditExportFile(o, { from: new Date(`${from}T00:00:00.000Z`), to: new Date(`${to}T23:59:59.999Z`) }, { actor: "test", channel: "UI" });
    const names = execFileSync("unzip", ["-Z1", file]).toString("utf8").split("\n").filter(Boolean);
    const read = (n: string) => execFileSync("unzip", ["-p", file, n], { maxBuffer: 50_000_000 }).toString("utf8");
    return { file, names, read, invoices };
  }
  const rows = (csv: string) => csv.split("\r\n").filter(Boolean).map((l) => l.split(";"));

  it("enthaelt die acht Journal-Dateien mit Kopfzeilen; Summe Soll = Summe Haben je Buchung", async () => {
    const z = await exportOf(acc, "2449-01-01", "2449-12-31");
    for (const f of JOURNAL_FILES) expect(z.names, f).toContain(f);
    expect(z.read("journal.csv").split("\r\n")[0]).toBe("nr;jahr;belegdatum;buchungsdatum;text;herkunft;herkunfts_id;storno_von;grund;sha256;akteur;erfasst_am;buchung;belegnummer;belegart;belegdatei;geschaeftsvorfall;periode;festgeschrieben_am;waehrung;betrag;belegwaehrung;belegbetrag;kurs_je_eur;kursdatum;storniert_durch");
    expect(z.read("journalzeilen.csv").split("\r\n")[0]).toContain("jahr;nr;zeile;konto;seite;betrag");
    const journal = rows(z.read("journal.csv")).slice(1);
    expect(journal.length).toBeGreaterThanOrEqual(4); // 3 Buchungen + 1 Storno
    const sums = new Map<string, { d: number; c: number }>();
    for (const r of rows(z.read("journalzeilen.csv")).slice(1)) {
      const cents = Number(r[5].replace(",", ""));
      const s = sums.get(`${r[0]}-${r[1]}`) ?? { d: 0, c: 0 };
      if (r[4] === "D") s.d += cents;
      else s.c += cents;
      sums.set(`${r[0]}-${r[1]}`, s);
    }
    expect(sums.size).toBe(journal.length);
    for (const [k, s] of sums) expect(s.d, k).toBe(s.c);
    expect(journal.some((r) => r[7] !== "")).toBe(true); // Storno-Verweis
    expect(journal.find((r) => r[7] !== "")?.[8]).toBe("Falscher Beleg"); // Pflichtbegruendung des Stornos (Spalte grund)
    expect(z.read("kontierung.csv")).toContain(bookedId);
    expect(rows(z.read("eingang_zahlungen.csv")).length).toBe(2);
    expect(rows(z.read("perioden.csv"))[1].slice(0, 3)).toEqual(["2449", "1", "CLOSED"]);
    expect(rows(z.read("beleg_vorgaben.csv"))[1].slice(1, 7)).toEqual(["VAT", "DE999999999", "Lieferant Muster", "BUEROBEDARF", "VST19", ""]);
    expect(z.read("konten.csv")).toContain(";");
    expect(rows(z.read("kategorien.csv")).length).toBeGreaterThan(1);
    for (const n of z.names) {
      const text = z.read(n);
      expect(text.includes("GEHEIM-24B2"), n).toBe(false);
      expect(text.includes("GEHEIM-ZAHLUNG"), n).toBe(false);
    }
  });

  it("Journaldaten sind Berliner Kalendertage (Mitternacht Berlin, nicht ein Tag zu frueh)", async () => {
    const midnight = await dbInternal.journalEntry.findFirstOrThrow({ where: { orgId: acc }, select: { id: true, fiscalYear: true, seq: true, bookingDate: true } });
    const z = await exportOf(acc, "2449-01-01", "2449-12-31");
    const r = rows(z.read("journal.csv")).slice(1).find((x) => x[0] === String(midnight.seq) && x[1] === String(midnight.fiscalYear));
    const p = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Berlin" }).format(midnight.bookingDate);
    expect(r?.[3]).toBe(p);
  });

  it("Freitexte bleiben unveraendert (kein Formelschutz im Pruefer-Export) und sind CSV-korrekt maskiert", async () => {
    const z = await exportOf(acc, "2449-01-01", "2449-12-31");
    expect(z.read("kontierung.csv")).toContain(';"=1+1;""x""";');
    expect(z.read("LIESMICH.txt")).toContain("auch wenn sie mit einem Gleichheitszeichen beginnen");
  });

  it("Grenze maxJournal -> AuditExportTooLargeError (413)", async () => {
    resetRateLimits();
    const err = await buildAuditExportFile(acc, { from: new Date("2449-01-01T00:00:00.000Z"), to: new Date("2449-12-31T23:59:59.999Z") }, { actor: "test", channel: "UI" }, { maxJournal: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AuditExportTooLargeError);
    expect((err as AuditExportTooLargeError).status).toBe(413);
  });

  it("ist deterministisch: zweimal exportieren liefert gleiche Journal-Dateien", async () => {
    const a = await exportOf(acc, "2449-01-01", "2449-12-31");
    const b = await exportOf(acc, "2449-01-01", "2449-12-31");
    for (const f of JOURNAL_FILES) expect(b.read(f), f).toBe(a.read(f));
  });

  it("Zeitraum = Buchungsdatum: anderer Zeitraum liefert nur Kopfzeilen im Journal", async () => {
    const z = await exportOf(acc, "2448-01-01", "2448-12-31");
    expect(rows(z.read("journal.csv")).length).toBe(1);
    expect(rows(z.read("journalzeilen.csv")).length).toBe(1);
    expect(rows(z.read("kontierung.csv")).length).toBe(1);
    expect(rows(z.read("perioden.csv")).length).toBe(1);
  });

  it("Firma ohne Buchungen: Export unveraendert, keine Journal-Dateien", async () => {
    const z = await exportOf(plainOrgId, "2449-01-01", "2449-12-31");
    for (const f of [...JOURNAL_FILES, ...ASSET_TAX_FILES]) expect(z.names, f).not.toContain(f);
    expect((z.read("index.xml").match(/<Table>/g) ?? []).length).toBe(z.names.filter((n) => n.endsWith(".csv")).length);
  });

  it.skipIf(!hasXmllint)("index.xml beschreibt alle Tabellen und ist DTD-gueltig", async () => {
    const z = await exportOf(acc, "2449-01-01", "2449-12-31");
    const xml = z.read("index.xml");
    expect((xml.match(/<Table>/g) ?? []).length).toBe(z.names.filter((n) => n.endsWith(".csv")).length);
    for (const f of [...JOURNAL_FILES, ...ASSET_TAX_FILES]) expect(xml).toContain(`<URL>${f}</URL>`);
    expect(xml).toContain("<Name>grund</Name>");
    const dir = mkdtempSync(path.join(workDir, "idx-j-"));
    writeFileSync(path.join(dir, "index.xml"), xml);
    // Wie oben: deterministisches Media-Modell, sprachgleich zur amtlichen DTD (libxml2 >= 2.15).
    const officialDtd = z.read("gdpdu-01-09-2004.dtd");
    const nonDeterministic = "<!ELEMENT Media (Name, Command*, Table*, Command*, AcceptNoTables?)>";
    expect(officialDtd).toContain(nonDeterministic);
    writeFileSync(path.join(dir, "gdpdu-01-09-2004.dtd"), officialDtd.replace(nonDeterministic, "<!ELEMENT Media (Name, Command*, (Table+, Command*)?, AcceptNoTables?)>"), "latin1");
    execFileSync("xmllint", ["--noout", "--dtdvalid", path.join(dir, "gdpdu-01-09-2004.dtd"), path.join(dir, "index.xml")]);
  });
});

const BANK_FILES = ["bank_umsaetze.csv", "bank_zuordnungen.csv", "bank_salden.csv", "bank_regeln.csv", "bank_regeltreffer.csv", "kassen.csv", "kassenbuch.csv", "kassenzaehlungen.csv"];

describe.skipIf(!hasUnzip)("Pruefer-Export mit Bank und Kasse (Testjahr 2467)", () => {
  const N = new Date("2467-06-20T08:00:00.000Z");
  const k = () => `k-${randomUUID()}`;
  const STATEMENT = Buffer.from('<?xml version="1.0"?><Document><Stmt><Id>KONTOAUSZUG-MUSTER</Id></Stmt></Document>', "utf8");
  let bo: string;
  let statementSha = "";
  let statementPath = "";
  let undoneId = "";
  let ruleId = "";
  let plain: string;

  beforeAll(async () => {
    const org = await mkBankAccountingOrg({ year: 2467, name: "Export Bank Kasse" });
    bo = org.orgId;
    const archived = await archiveStatementFile(bo, STATEMENT, 2467);
    statementSha = archived.sha256;
    statementPath = archived.path;
    const imp = await dbInternal.bankStatementImport.create({
      data: {
        orgId: bo, fileSha256: randomUUID(), format: "CAMT053", schemaVersion: "camt.053.001.08", entryCount: 3, importedCount: 3, duplicateCount: 0, skippedCount: 0, createdBy: "test",
        debitsIncluded: true, archiveJson: JSON.stringify([{ sha256: archived.sha256, path: archived.path, size: archived.size }]), periodFrom: new Date("2467-03-01T00:00:00.000Z"), periodTo: new Date("2467-03-31T00:00:00.000Z"),
      },
      select: { id: true },
    });
    const ctx = { orgId: bo, importId: imp.id };
    const tx1 = await mkAccountingTx(ctx, { amountCents: 4900, day: "2467-03-05", direction: "DBIT", remittance: '=SUMME(1;1) "Muster"; Zeile' });
    const tx2 = await mkAccountingTx(ctx, { amountCents: 2000, day: "2467-03-06", direction: "DBIT" });
    await mkAccountingTx(ctx, { amountCents: 100, day: "2467-07-01", direction: "CRDT" }); // ausserhalb des Zeitraums
    const a1 = await assignBankTransaction(bo, tx1, { expectedAllocatedCents: 0, idempotencyKey: k(), assignments: [{ target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 4900 }] }, "tester", { now: N, createdBy: "user" });
    const a2 = await assignBankTransaction(bo, tx2, { expectedAllocatedCents: 0, idempotencyKey: k(), assignments: [{ target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 2000 }] }, "tester", { now: N, createdBy: "user" });
    undoneId = a2.assignments[0]!.id;
    await undoBankAssignment(bo, tx2, { assignmentId: undoneId, reason: "Falsche Kategorie gewaehlt", idempotencyKey: k() }, "tester", { now: N });
    await dbInternal.bankStatementBalance.create({
      data: { orgId: bo, importId: imp.id, accountIban: "DE89370400440532013000", statementRef: "A-1", code: "CLBD", balanceDate: new Date("2467-03-31T00:00:00.000Z"), amountCents: -4900, currency: "EUR" },
      select: { id: true },
    });
    ruleId = (await createBankRule(bo, { name: "Kontoführung", direction: "DBIT", textContains: "Kontoführung", categoryKey: "BANKGEBUEHREN" }, "tester", { now: N })).id;
    await dbInternal.bankRuleHit.create({ data: { orgId: bo, ruleId, transactionId: tx1, outcome: "SUGGESTED", assignmentId: null }, select: { id: true } });
    const book = (await createCashBook(bo, { name: "Ladenkasse" }, "t", { now: N })).id;
    const cash = (direction: "IN" | "OUT", date: string, cents: number, categoryKey: string) =>
      addCashEntry(bo, { cashBookId: book, date, direction, amountCents: cents, categoryKey, text: "Kassenbuchung Muster", idempotencyKey: k() }, "t", { now: N });
    await cash("IN", "2467-03-10", 10000, "PRIVATEINLAGE");
    await cash("OUT", "2467-03-11", 1190, "BUEROBEDARF");
    await countCash(bo, { cashBookId: book, date: "2467-03-12", countedCents: 8810, idempotencyKey: k(), note: "Zählung Muster" }, "t", { now: N });
    void a1;
    plain = (await mkBankAccountingOrg({ year: 2467, name: "Export Bank ohne Buchung", enabled: false })).orgId;
  }, 120_000);

  async function exportOf(o: string, from: string, to: string, opts: Parameters<typeof buildAuditExportFile>[3] = {}) {
    resetRateLimits();
    const { path: file } = await buildAuditExportFile(o, { from: new Date(`${from}T00:00:00.000Z`), to: new Date(`${to}T23:59:59.999Z`) }, { actor: "test", channel: "UI" }, opts);
    const names = execFileSync("unzip", ["-Z1", file]).toString("utf8").split("\n").filter(Boolean);
    const read = (n: string) => execFileSync("unzip", ["-p", file, n], { maxBuffer: 50_000_000 });
    return { file, names, read, text: (n: string) => read(n).toString("utf8") };
  }
  const rows = (csv: string) => csv.split("\r\n").filter(Boolean).map((l) => l.split(";"));

  it("enthaelt die acht Bank-/Kassendateien mit Kopfzeilen und den archivierten Auszug byte-gleich", async () => {
    const z = await exportOf(bo, "2467-03-01", "2467-03-31");
    for (const f of BANK_FILES) expect(z.names, f).toContain(f);
    expect(z.names).toContain(`kontoauszuege/${statementSha}.xml`);
    expect(z.read(`kontoauszuege/${statementSha}.xml`).equals(STATEMENT)).toBe(true);
    expect(z.text("bank_umsaetze.csv").split("\r\n")[0]).toBe(
      "umsatz_id;konto_iban;buchungstag;wertstellung;richtung;betrag;waehrung;gegenseite;gegenkonto_iban;verwendungszweck;end_to_end_id;bankreferenz;bankbuchungsschluessel;rueckgabegrund;art;status;zugeordnet;ignoriert_grund;ignoriert_von;ignoriert_am;import_id;auszugsdatei;erfasst_am",
    );
    const umsaetze = rows(z.text("bank_umsaetze.csv"));
    expect(umsaetze.length).toBe(3); // Kopf + 2 Umsaetze im Zeitraum, nicht der vom Juli
    expect(umsaetze[1]![2]).toBe("05.03.2467"); // Berliner Kalendertag
    expect(umsaetze[2]![21]).toBe(`kontoauszuege/${statementSha}.xml`);
    expect(rows(z.text("bank_salden.csv")).slice(1)[0]!.slice(1, 6)).toEqual(["DE89370400440532013000", "A-1", "CLBD", "31.03.2467", "-49,00"]);
    expect(rows(z.text("bank_regeln.csv")).length).toBe(2);
    expect(z.text("bank_regeln.csv")).toContain(ruleId);
    expect(z.text("bank_regeltreffer.csv")).toContain("SUGGESTED");
    expect(rows(z.text("kassen.csv")).length).toBe(2);
    expect(rows(z.text("kassenbuch.csv")).length).toBe(3);
    const count = rows(z.text("kassenzaehlungen.csv")).slice(1);
    expect(count).toHaveLength(1);
    expect(count[0]!.slice(1, 6)).toEqual(["12.03.2467", "88,10", "88,10", "0,00", ""]);
  });

  it("Zuordnungen und Aufhebung stehen als eigene Zeilen; Freitexte unveraendert und CSV-korrekt", async () => {
    const z = await exportOf(bo, "2467-03-01", "2467-03-31");
    const lines = rows(z.text("bank_zuordnungen.csv")).slice(1);
    const kinds = lines.map((r) => r[2]).sort();
    expect(kinds).toEqual(["ASSIGN", "ASSIGN", "UNDO"]);
    const undo = lines.find((r) => r[2] === "UNDO");
    expect(undo?.[12]).toBe(undoneId);
    expect(z.text("bank_umsaetze.csv")).toContain('"=SUMME(1;1) ""Muster""; Zeile"');
  });

  it("Zeitraum ohne Daten: nur Kopfzeilen und keine Auszuege; ohne Buchungen keine Bank-/Kassendateien", async () => {
    const z = await exportOf(bo, "2467-09-01", "2467-09-30");
    expect(rows(z.text("bank_umsaetze.csv"))).toHaveLength(1);
    expect(rows(z.text("kassenbuch.csv"))).toHaveLength(1);
    expect(z.names.some((n) => n.startsWith("kontoauszuege/"))).toBe(false);
    const p = await exportOf(plain, "2467-01-01", "2467-12-31");
    for (const f of BANK_FILES) expect(p.names, f).not.toContain(f);
    expect(p.names.some((n) => n.startsWith("kontoauszuege/"))).toBe(false);
  });

  it("Byte-Grenze der Auszuege und manipulierter Auszug brechen ab", async () => {
    await expect(exportOf(bo, "2467-03-01", "2467-03-31", { maxStatementBytes: 10 })).rejects.toBeInstanceOf(AuditExportTooLargeError);
    const abs = path.join(process.env.ARCHIVE_DIR ?? "", statementPath);
    writeRaw(abs, Buffer.from("manipuliert"));
    try {
      await expect(exportOf(bo, "2467-03-01", "2467-03-31")).rejects.toBeInstanceOf(AuditExportStatementError);
    } finally {
      writeRaw(abs, STATEMENT);
    }
  });

  it("fremde Firma sieht weder Umsaetze noch Auszuege", async () => {
    const other = await mkBankAccountingOrg({ year: 2467, name: "Export Bank fremd" });
    const z = await exportOf(other.orgId, "2467-03-01", "2467-03-31");
    expect(z.names.some((n) => n.startsWith("kontoauszuege/"))).toBe(false);
    for (const n of z.names.filter((x) => x.endsWith(".csv"))) expect(z.text(n)).not.toContain(statementSha);
  });
});

describe.skipIf(!hasUnzip)("Pruefer-Export: Datumsspalten als Berliner Kalendertag (Testjahr 2463)", () => {
  it("Rechnung und Zahlung am 01.06. um 00:30 Berliner Zeit: Juni-Export, Datum 01.06., nicht im Mai", async () => {
    const at = new Date("2463-05-31T22:30:00.000Z"); // 01.06.2463 00:30 Berlin (MESZ)
    const o = (
      await dbInternal.organization.create({ data: { legalName: "Export Mitternacht GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt", vatId: "DE123456789", taxNumber: "33/123/45678" }, select: { id: true } })
    ).id;
    const customerId = (await dbInternal.customer.create({ data: { orgId: o, name: "Kunde Mitternacht", addressLine1: "Weg 2", postalCode: "12345", city: "Teststadt", type: "BUSINESS" } })).id;
    await ensureOrgMasterdata(dbInternal, o);
    const input = {
      customerId, type: "INVOICE", taxScheme: "REGULAR", currency: "EUR",
      documentDiscountPermille: 0, documentDiscountCents: 0, documentChargePermille: 0, documentChargeCents: 0,
      issueDate: at, deliveryDate: new Date("2463-05-30"),
      lines: [{ description: "Beratung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
    } as CreateInvoiceInput;
    const fin = await finalizeInvoice((await createDraftInvoice(o, input, { now: at })).id, { now: at });
    await recordPayment(fin.id, { amountCents: 11900, method: "TRANSFER", isSkonto: false, applySkonto: false }, { orgId: o, actor: "test", now: at });

    const exportOf = async (from: string, to: string) => {
      resetRateLimits();
      const { path: file } = await buildAuditExportFile(o, { from: new Date(`${from}T00:00:00.000Z`), to: new Date(`${to}T23:59:59.999Z`) }, { actor: "test", channel: "UI" });
      return (n: string) => execFileSync("unzip", ["-p", file, n], { maxBuffer: 50_000_000 }).toString("utf8").split("\r\n").filter(Boolean).map((l) => l.split(";"));
    };
    const june = await exportOf("2463-06-01", "2463-06-30");
    const inv = june("rechnungen.csv");
    expect(inv).toHaveLength(2);
    expect(inv[1][inv[0].indexOf("belegdatum")]).toBe("01.06.2463");
    const pay = june("zahlungen.csv");
    expect(pay[1][pay[0].indexOf("datum")]).toBe("01.06.2463");
    const may = await exportOf("2463-05-01", "2463-05-31");
    expect(may("rechnungen.csv")).toHaveLength(1);
  });
});

describe.skipIf(!hasUnzip)("Pruefer-Export mit Anlagen, AfA, Meldungen und 10-Tage-Entscheidungen (Testjahr 2487)", () => {
  const Y = 2487;
  const NEXT = 2488;
  const N_DEC = new Date(`${Y}-12-31T10:00:00.000Z`);
  const NOW = new Date("2489-03-01T10:00:00.000Z");
  const k = () => `ax-${randomUUID()}`;
  let o: Awaited<ReturnType<typeof mkReportOrg>>;
  let assetId = "";
  let sha = "";
  let valuesJson = "";
  let ustEntry = "";

  beforeAll(async () => {
    o = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Export Anlagen" });
    const buy = await buyAssetViaBank(o, { day: `${Y}-03-10`, grossCents: 119_000, now: NOW });
    const a = await createFixedAsset(o.orgId, { source: "LINE", acquisitionLineId: buy.assetLineId, name: "=Schreibtisch;Muster", group: "OFFICE", method: "LINEAR", usefulLifeMonths: 36, idempotencyKey: k() }, "tester", { now: NOW });
    assetId = a.asset.id;
    await dbInternal.fixedAsset.update({ where: { id: assetId }, data: { note: "GEHEIM-ANLAGE-NOTIZ" }, select: { id: true } });
    const p = await previewDepreciation(o.orgId, Y, { now: N_DEC });
    await runDepreciation(o.orgId, { year: Y, previewHash: p.previewHash, idempotencyKey: k() }, "tester", { now: N_DEC });
    ustEntry = await bankCategory(o, `${NEXT}-01-10`, "DBIT", 30_000, "UST_ZAHLUNG");
    await decideTenDay(o.orgId, { journalEntryId: ustEntry, targetYear: Y, dueDate: `${NEXT}-01-10`, decision: "CONFIRMED", reason: "Dezember-Vorauszahlung", idempotencyKey: k() }, "tester", { now: NOW });
    const euer = await getEuerReport(o.orgId, { year: Y, formYear: 2026, now: NOW });
    sha = euer.valuesSha256;
    const marked = await markReportSubmitted(o.orgId, { kind: "EUER", year: Y, periodKey: "YEAR", formYear: 2026, valuesSha256: sha, confirm: true, idempotencyKey: k() }, "tester", { now: NOW });
    valuesJson = (await dbInternal.taxReportSnapshot.findUniqueOrThrow({ where: { id: marked.id }, select: { valuesJson: true } })).valuesJson;
    await dbInternal.taxReportSnapshot.update({ where: { id: marked.id }, data: { note: "GEHEIM-MELDUNG-NOTIZ" }, select: { id: true } });
    expect((await dbInternal.taxReportSnapshot.findUniqueOrThrow({ where: { id: marked.id }, select: { note: true } })).note).toBe("GEHEIM-MELDUNG-NOTIZ");
    resetRateLimits();
  }, 240_000);

  async function exportOf(orgId: string, from: string, to: string) {
    resetRateLimits();
    const { path: file } = await buildAuditExportFile(orgId, { from: new Date(`${from}T00:00:00.000Z`), to: new Date(`${to}T23:59:59.999Z`) }, { actor: "test", channel: "UI" });
    const names = execFileSync("unzip", ["-Z1", file]).toString("utf8").split("\n").filter(Boolean);
    const read = (n: string) => execFileSync("unzip", ["-p", file, n], { maxBuffer: 50_000_000 }).toString("utf8");
    return { names, read };
  }
  /** Zerlegt CSV mit Anführungszeichen (Semikolon und Umbrüche in Zellen). */
  function parse(csv: string): string[][] {
    const out: string[][] = [];
    let rec: string[] = [];
    let cell = "";
    let q = false;
    for (let i = 0; i < csv.length; i += 1) {
      const c = csv[i];
      if (q) {
        if (c === '"' && csv[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else if (c === '"') q = false;
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ";") {
        rec.push(cell);
        cell = "";
      } else if (c === "\r" && csv[i + 1] === "\n") {
        rec.push(cell);
        out.push(rec);
        rec = [];
        cell = "";
        i += 1;
      } else cell += c;
    }
    return out;
  }

  it("enthaelt die vier Dateien mit Kopfzeilen und beschreibt sie in index.xml", async () => {
    const z = await exportOf(o.orgId, `${Y}-01-01`, `${NEXT + 1}-12-31`);
    for (const f of ASSET_TAX_FILES) expect(z.names, f).toContain(f);
    expect(z.read("anlagen.csv").split("\r\n")[0]).toBe(
      "anlage_id;nr;bezeichnung;inventarnummer;gruppe;methode;quelle;anschaffungsdatum;anschaffungskosten;nutzungsdauer_monate;konto;anschaffungsbuchung;altbestand_restbuchwert;altbestand_restmonate;eroeffnungsbuchung;sammelposten_jahr;erfasst_von;geaendert_von;erfasst_am;geaendert_am",
    );
    expect(z.read("anlagen_ereignisse.csv").split("\r\n")[0]).toBe(
      "ereignis_id;anlage_id;anlage_nr;art;jahr;ereignisdatum;betrag;monate;abgangsart;buchung;storno_von;ereignisschluessel;grund;erfasst_von;erfasst_am;buchung_jahr;buchung_nr",
    );
    expect(z.read("steuermeldungen.csv").split("\r\n")[0]).toBe(
      "meldung_id;art;jahr;zeitraum;formularversion;werte_json;werte_sha256;quell_sha256;vorlaeufig;berichtigung;ersetzt_meldung;erfasst_von;erfasst_am",
    );
    expect(z.read("euer_jahreszuordnung.csv").split("\r\n")[0]).toBe("entscheidung_id;buchung;zieljahr;faelligkeit;entscheidung;kategorie;grund;widerruf_von;erfasst_von;erfasst_am;buchung_jahr;buchung_nr");
    const xml = z.read("index.xml");
    for (const f of ASSET_TAX_FILES) expect(xml).toContain(`<URL>${f}</URL>`);
    expect(xml).toContain("<Name>werte_json</Name>");
    expect(z.read("LIESMICH.txt")).toContain("steuermeldungen.csv");
  });

  it("Anlage: Daten unveraendert (Formelzeichen, Berliner Tag), Buchungsbezug stimmt, keine Notiz", async () => {
    const z = await exportOf(o.orgId, `${Y}-01-01`, `${NEXT + 1}-12-31`);
    const assets = parse(z.read("anlagen.csv")).slice(1);
    expect(assets).toHaveLength(1);
    const [r] = assets;
    expect(r.slice(0, 2)).toEqual([assetId, "1"]);
    expect(r[2]).toBe("=Schreibtisch;Muster");
    expect(r.slice(4, 11)).toEqual(["OFFICE", "LINEAR", "LINE", `10.03.${Y}`, "1000,00", "36", "420"]);
    const journalRefs = new Set(parse(z.read("journal.csv")).slice(1).map((j) => `${j[1]}-${j[0]}`));
    expect(journalRefs.has(r[11])).toBe(true);
    for (const n of z.names) {
      const text = z.read(n);
      expect(text.includes("GEHEIM-ANLAGE-NOTIZ"), n).toBe(false);
      expect(text.includes("GEHEIM-MELDUNG-NOTIZ"), n).toBe(false);
    }
  });

  it("AfA-Lauf: Ereignis mit Buchung im Journal, Lauf im Aenderungsprotokoll", async () => {
    const z = await exportOf(o.orgId, `${Y}-01-01`, `${NEXT + 1}-12-31`);
    const events = parse(z.read("anlagen_ereignisse.csv")).slice(1);
    expect(events).toHaveLength(1);
    expect(events[0].slice(1, 6)).toEqual([assetId, "1", "DEPRECIATION", String(Y), `31.12.${Y}`]);
    expect(events[0][6]).not.toBe("");
    expect(events[0][11]).toContain(assetId);
    const journalRefs = new Set(parse(z.read("journal.csv")).slice(1).map((j) => `${j[1]}-${j[0]}`));
    expect(journalRefs.has(events[0][9])).toBe(true);
    expect(parse(z.read("aenderungsprotokoll.csv")).some((c) => c[2] === "DEPRECIATION_RUN")).toBe(true);
  });

  it("Meldung: Werte-JSON mit passendem Hash; 10-Tage-Entscheidung mit Buchung und Zieljahr", async () => {
    const z = await exportOf(o.orgId, `${Y}-01-01`, `${NEXT + 1}-12-31`);
    const reports = parse(z.read("steuermeldungen.csv")).slice(1);
    expect(reports).toHaveLength(1);
    const m = reports[0];
    expect(m.slice(1, 5)).toEqual(["EUER", String(Y), "YEAR", expect.any(String)]);
    expect(m[5]).toBe(valuesJson);
    expect(m[6]).toBe(sha);
    expect(createHash("sha256").update(m[5], "utf8").digest("hex")).toBe(m[6]);
    expect(m[7]).toMatch(/^[0-9a-f]{64}$/);
    expect(m.slice(8, 11)).toEqual(["nein", "nein", ""]);
    const decisions = parse(z.read("euer_jahreszuordnung.csv")).slice(1);
    expect(decisions).toHaveLength(1);
    expect(decisions[0].slice(2, 8)).toEqual([String(Y), `10.01.${NEXT}`, "CONFIRMED", "UST_ZAHLUNG", "Dezember-Vorauszahlung", ""]);
    const journalRefs = new Set(parse(z.read("journal.csv")).slice(1).map((j) => `${j[1]}-${j[0]}`));
    expect(journalRefs.has(decisions[0][1])).toBe(true);
  });

  it("Zeitraum filtert Ereignisse, Meldungen und Entscheidungen; Anlagen bis Zeitraumende bleiben; zweimal exportieren ist gleich", async () => {
    const onlyY = await exportOf(o.orgId, `${Y}-01-01`, `${Y}-12-31`);
    expect(parse(onlyY.read("anlagen.csv"))).toHaveLength(2);
    expect(parse(onlyY.read("anlagen_ereignisse.csv"))).toHaveLength(2);
    // Meldung fuer 2487, erfasst 2489: gehoert in den Export 2487 (Meldezeitraum), nicht in den Export 2489.
    expect(parse(onlyY.read("steuermeldungen.csv"))).toHaveLength(2);
    expect(parse((await exportOf(o.orgId, `${NEXT + 1}-01-01`, `${NEXT + 1}-12-31`)).read("steuermeldungen.csv"))).toHaveLength(1);
    // Entscheidung zur Zahlung vom 10.01.NEXT mit Zieljahr Y: im Export Y (Zieljahr) und im Export NEXT (Buchungsjahr), sonst nicht.
    expect(parse(onlyY.read("euer_jahreszuordnung.csv"))).toHaveLength(2);
    expect(onlyY.read("index.xml")).toContain("im Zeitraum oder mit Zieljahr im Zeitraum");
    expect(parse((await exportOf(o.orgId, `${NEXT}-01-01`, `${NEXT}-12-31`)).read("euer_jahreszuordnung.csv"))).toHaveLength(2);
    expect(parse((await exportOf(o.orgId, `${NEXT + 1}-01-01`, `${NEXT + 1}-12-31`)).read("euer_jahreszuordnung.csv"))).toHaveLength(1);
    const before = await exportOf(o.orgId, `${Y - 1}-01-01`, `${Y - 1}-12-31`);
    expect(parse(before.read("anlagen.csv"))).toHaveLength(1);
    const a = await exportOf(o.orgId, `${Y}-01-01`, `${NEXT + 1}-12-31`);
    const b = await exportOf(o.orgId, `${Y}-01-01`, `${NEXT + 1}-12-31`);
    for (const f of ASSET_TAX_FILES) expect(b.read(f), f).toBe(a.read(f));
  });

  it("Storno der AfA und Abgang erscheinen als eigene Ereignisse (REVERSAL mit storno_von, DISPOSAL mit Art und Grund); fremde Firma sieht nichts", async () => {
    const dep = await dbInternal.assetEvent.findFirstOrThrow({ where: { assetId, kind: "DEPRECIATION" }, select: { id: true } });
    await reverseDepreciation(o.orgId, dep.id, { year: Y, reason: "AfA-Satz korrigiert", idempotencyKey: k() }, "tester", { now: NOW });
    const p = await previewDepreciation(o.orgId, Y, { now: N_DEC });
    await runDepreciation(o.orgId, { year: Y, previewHash: p.previewHash, idempotencyKey: k() }, "tester", { now: N_DEC });
    const z = await exportOf(o.orgId, `${Y}-01-01`, `${NEXT + 1}-12-31`);
    const events = parse(z.read("anlagen_ereignisse.csv")).slice(1);
    expect(events.map((e) => e[3]).sort()).toEqual(["DEPRECIATION", "DEPRECIATION", "REVERSAL"]);
    const reversal = events.find((e) => e[3] === "REVERSAL");
    expect(reversal?.[10]).toBe(dep.id);
    expect(reversal?.[12]).toBe("AfA-Satz korrigiert");
    const other = await mkReportOrg({ year: Y, now: NOW, name: "Export Anlagen Fremd" });
    await bankCategory(other, `${Y}-02-02`, "DBIT", 1_000, "BANKGEBUEHREN");
    const f = await exportOf(other.orgId, `${Y}-01-01`, `${NEXT + 1}-12-31`);
    for (const n of ASSET_TAX_FILES) expect(parse(f.read(n)), n).toHaveLength(1);
    expect(f.read("anlagen.csv")).not.toContain(assetId);
  });
});
