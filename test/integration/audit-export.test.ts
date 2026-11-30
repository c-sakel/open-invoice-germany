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
import { AuditExportPendingError, AuditExportTooLargeError, buildAuditExport, buildAuditExportFile } from "@/domain/audit/export";
import { mapApiError } from "@/api/errors";
import { server } from "@/mcp/server";
import { closePeriod } from "@/domain/accounting/period";
import { reverseIncomingBooking } from "@/domain/accounting/incoming/book";
import { setupAccountingOrg } from "../helpers/accounting";
import { bookedIncomingFixture } from "../helpers/accounting-incoming";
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

describe.skipIf(!hasUnzip)("Pruefer-Export", () => {
  it("REST liefert ein gueltiges ZIP mit allen festen Dateien, ohne interne Notizen", async () => {
    const res = await ExportV1(v1(adminToken, "?from=2013-01-01&to=2013-12-31"), ctx());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toContain('filename="pruefer-export-2013-01-01-2013-12-31.zip"');
    const z = await unzipTo(res);
    for (const f of [...FILES, "liesmich.txt"]) expect(z.names).toContain(f);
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
    expect((xml.match(/<Table>/g) ?? []).length).toBe(8);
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
    expect(lines[0]).toBe("id;at;entity;entity_id;action;actor;prev_hash;hash;diff");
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

  it("liesmich.txt warnt vor Tabellenkalkulation und nennt die amtliche DTD", async () => {
    const z = await unzipTo(await ExportV1(v1(adminToken, "?from=2013-01-01&to=2013-12-31"), ctx()));
    const text = z.read("liesmich.txt").toString("utf8");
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
    await expect(buildAuditExportFile(orgId, range, { maxInvoices: 0 })).rejects.toBeInstanceOf(AuditExportTooLargeError);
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

const JOURNAL_FILES = ["journal.csv", "journalzeilen.csv", "konten.csv", "kategorien.csv", "kontierung.csv", "eingang_zahlungen.csv", "perioden.csv"];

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
    plainOrgId = (await setupAccountingOrg({ year: 2449, name: "Export ohne Journal" })).orgId;
    resetRateLimits();
  });

  async function exportOf(o: string, from: string, to: string) {
    resetRateLimits();
    const { path: file, invoices } = await buildAuditExportFile(o, { from: new Date(`${from}T00:00:00.000Z`), to: new Date(`${to}T23:59:59.999Z`) });
    const names = execFileSync("unzip", ["-Z1", file]).toString("utf8").split("\n").filter(Boolean);
    const read = (n: string) => execFileSync("unzip", ["-p", file, n], { maxBuffer: 50_000_000 }).toString("utf8");
    return { file, names, read, invoices };
  }
  const rows = (csv: string) => csv.split("\r\n").filter(Boolean).map((l) => l.split(";"));

  it("enthaelt die sieben Journal-Dateien mit Kopfzeilen; Summe Soll = Summe Haben je Buchung", async () => {
    const z = await exportOf(acc, "2449-01-01", "2449-12-31");
    for (const f of JOURNAL_FILES) expect(z.names, f).toContain(f);
    expect(z.read("journal.csv").split("\r\n")[0]).toBe("nr;jahr;belegdatum;buchungsdatum;text;herkunft;herkunfts_id;storno_von;grund;sha256;akteur;erfasst_am");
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
    expect(z.read("liesmich.txt")).toContain("keine Neutralisierung von Formelzeichen");
  });

  it("Grenze maxJournal -> AuditExportTooLargeError (413)", async () => {
    resetRateLimits();
    const err = await buildAuditExportFile(acc, { from: new Date("2449-01-01T00:00:00.000Z"), to: new Date("2449-12-31T23:59:59.999Z") }, { maxJournal: 1 }).catch((e: unknown) => e);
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

  it("Firma ohne Buchungen: Export unveraendert, keine Journal-Dateien, acht Tabellen", async () => {
    const z = await exportOf(plainOrgId, "2449-01-01", "2449-12-31");
    for (const f of JOURNAL_FILES) expect(z.names, f).not.toContain(f);
    expect((z.read("index.xml").match(/<Table>/g) ?? []).length).toBe(8);
  });

  it.skipIf(!hasXmllint)("index.xml beschreibt alle 15 Tabellen und ist DTD-gueltig", async () => {
    const z = await exportOf(acc, "2449-01-01", "2449-12-31");
    const xml = z.read("index.xml");
    expect((xml.match(/<Table>/g) ?? []).length).toBe(15);
    for (const f of JOURNAL_FILES) expect(xml).toContain(`<URL>${f}</URL>`);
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
      const { path: file } = await buildAuditExportFile(o, { from: new Date(`${from}T00:00:00.000Z`), to: new Date(`${to}T23:59:59.999Z`) });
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
