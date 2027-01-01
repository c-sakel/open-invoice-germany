/**
 * Pruefpaket: Inhalt ueber Rechnungen hinaus (Geschaeftsbriefe, Zeiten, Anhaenge), Pflichtangaben im Journal, Abstimmung mit
 * benannten Abweichungen, Schwaerzung interner Notizen, Protokoll jeder Ueberlassung. Testjahr 2471, fiktive Daten.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { dbInternal } from "@/lib/db";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { buildAuditExportFile, removeAuditExportFile, type AuditExportOptions } from "@/domain/audit/export";
import { resetRateLimits } from "@/lib/rate-limit";
import { bookSale19, invoiceBooked, invoicePaid, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";
import { bookedIncomingFixture, storeOriginals } from "../helpers/accounting-incoming";

const hasUnzip = spawnSync("unzip", ["-v"]).status === 0;
const Y = 2471;
const SECRET = "GEHEIM-NOTIZ-2471";
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/** CSV mit Anfuehrungszeichen lesen. */
function parse(csv: string): Record<string, string>[] {
  const rows: string[][] = [[""]];
  let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i];
    const row = rows[rows.length - 1];
    if (quoted) {
      if (c === '"' && csv[i + 1] === '"') { row[row.length - 1] += '"'; i++; }
      else if (c === '"') quoted = false;
      else row[row.length - 1] += c;
    } else if (c === '"') quoted = true;
    else if (c === ";") row.push("");
    else if (c === "\r" && csv[i + 1] === "\n") { rows.push([""]); i++; }
    else row[row.length - 1] += c;
  }
  const [head, ...body] = rows.filter((r) => r.length > 1 || r[0] !== "");
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

describe.skipIf(!hasUnzip)("Prüfpaket: vollständiger Inhalt", () => {
  let org: ReportTestOrg;
  let invoice: { id: string; number: string };
  let incomingId: string;
  let dir: string;
  const env = { archive: process.env.ARCHIVE_DIR, files: process.env.ATTACHMENTS_DIR };

  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "oig-paket-"));
    process.env.ARCHIVE_DIR = path.join(dir, "archiv");
    process.env.ATTACHMENTS_DIR = path.join(dir, "anhaenge");
    const now = new Date(Date.UTC(Y, 5, 1, 8));
    org = await mkReportOrg({ year: Y, now, name: "Paket GmbH" });
    const { orgId } = org;
    const inv = await invoiceBooked(org, `${Y}-03-10`, 10_000, 19);
    await invoicePaid(org, inv.id, 11_900, `${Y}-03-20`);
    const row = await dbInternal.invoice.findUniqueOrThrow({ where: { id: inv.id }, select: { number: true, customerId: true } });
    invoice = { id: inv.id, number: row.number! };
    incomingId = (await bookedIncomingFixture({ orgId, year: Y, mode: "OPEN", lines: [{ categoryKey: "BUEROBEDARF", netCents: 10_000, taxCode: "VST19" }] })).incomingId;
    await storeOriginals(orgId);
    await bookSale19(org, `${Y}-04-02`, 5_000);

    // Angebot, Zeit, interne Notizen und Anhaenge.
    const quote = await dbInternal.quote.create({
      data: {
        orgId, customerId: row.customerId, number: `AN-${Y}-1`, status: "SENT", issueDate: new Date(Date.UTC(Y, 1, 1, 10)), internalNotes: SECRET, netTotalCents: 10_000, taxTotalCents: 1_900, grossTotalCents: 11_900,
        lines: { create: [{ position: 1, description: "Dachrinne reinigen", quantityMilli: 1000, unitNetPriceCents: 10_000, taxRate: 19, lineNetCents: 10_000 }] },
      },
    });
    await dbInternal.quote.create({ data: { orgId, customerId: row.customerId, status: "DRAFT", issueDate: new Date(Date.UTC(Y, 1, 2, 10)), subject: "Entwurf ohne Nummer" } });
    const project = await dbInternal.project.create({ data: { orgId, name: "Umbau Lager", number: "P1", customerId: row.customerId, note: SECRET, createdBy: "test" } });
    await dbInternal.timeEntry.create({ data: { orgId, customerId: row.customerId, projectId: project.id, day: `${Y}-03-09`, minutes: 90, activity: "Montage", rateCents: 6_000, invoiceId: inv.id, createdBy: "test" } });
    await dbInternal.timeEntry.create({ data: { orgId, customerId: row.customerId, day: `${Y - 1}-12-31`, minutes: 15, activity: "Vorjahr", rateCents: 6_000, createdBy: "test" } });
    const good = Buffer.from("Lageplan");
    await fs.mkdir(path.join(dir, "anhaenge", orgId), { recursive: true });
    await fs.writeFile(path.join(dir, "anhaenge", orgId, "gut"), good);
    await fs.writeFile(path.join(dir, "anhaenge", orgId, "anders"), "nachtraeglich geaendert");
    const attach = (docType: string, docId: string, filename: string, sha256: string, file: string) =>
      dbInternal.documentAttachment.create({ data: { orgId, docType, docId, filename, mime: "text/plain", sizeBytes: 8, sha256, storagePath: `${orgId}/${file}`, uploadedBy: "test" } });
    await attach("QUOTE", quote.id, "lageplan.txt", sha(good), "gut");
    await attach("INVOICE", inv.id, "veraendert.txt", sha("urspruenglich"), "anders");
    await attach("INVOICE", inv.id, "weg.txt", sha("weg"), "fehlt");
    await withChangeLogRetry(() => dbInternal.$transaction((tx) => appendChangeLog(tx, { orgId, entity: "QUOTE", entityId: quote.id, action: "UPDATE", actor: "test", at: new Date(Date.UTC(Y, 1, 3)), diff: { internalNotes: SECRET, subject: "Neuer Betreff" } })));
  }, 60_000);

  beforeEach(() => resetRateLimits());

  afterAll(() => {
    process.env.ARCHIVE_DIR = env.archive;
    process.env.ATTACHMENTS_DIR = env.files;
    if (env.archive === undefined) delete process.env.ARCHIVE_DIR;
    if (env.files === undefined) delete process.env.ATTACHMENTS_DIR;
    rmSync(dir, { recursive: true, force: true });
  });

  async function pack(opts: AuditExportOptions = {}) {
    const r = await buildAuditExportFile(org.orgId, { from: new Date(`${Y}-01-01T00:00:00.000Z`), to: new Date(`${Y}-12-31T23:59:59.999Z`) }, { actor: "pruefung-test", channel: "UI" }, opts);
    const names = execFileSync("unzip", ["-Z1", r.path]).toString("utf8").split("\n").filter(Boolean);
    const raw = new Map(names.map((n) => [n, execFileSync("unzip", ["-p", r.path, n], { maxBuffer: 50_000_000 })]));
    const bytes = readFileSync(r.path);
    await removeAuditExportFile(r.path);
    return { ...r, names, raw, bytes, csv: (n: string) => parse(raw.get(n)!.toString("utf8")) };
  }

  it("enthält Geschäftsbriefe, Zeiten und Stammdaten, aber nichts ohne Nummer und nichts aus anderen Jahren", async () => {
    const z = await pack();
    expect(z.csv("angebote.csv").map((r) => r.nummer)).toEqual([`AN-${Y}-1`]);
    expect(z.csv("angebot_positionen.csv")[0].beschreibung).toBe("Dachrinne reinigen");
    expect(z.csv("zeiten.csv").map((r) => r.taetigkeit)).toEqual(["Montage"]);
    expect(z.csv("projekte.csv").map((r) => r.name)).toEqual(["Umbau Lager"]);
    for (const f of ["firma.csv", "einstellungen.csv", "nummernkreise.csv", "steuerschluessel.csv", "kundenstamm.csv", "lieferanten.csv", "summen_salden.csv", "kontenblaetter.csv"]) expect(z.names, f).toContain(f);
    expect(z.csv("steuerschluessel.csv").every((r) => Object.values(r)[1] !== "")).toBe(true);
  });

  it("legt keine interne Notiz bei und schwärzt sie im Änderungsprotokoll, der Rest bleibt lesbar", async () => {
    const z = await pack();
    for (const [name, data] of z.raw) expect(data.toString("latin1").includes(SECRET), name).toBe(false);
    const row = z.csv("aenderungsprotokoll.csv").find((r) => r.diff?.includes("Neuer Betreff"));
    expect(row?.diff).toContain("[interne Notiz entfernt]");
    expect(row?.diff_gekuerzt).toBe("ja");
  });

  it("Journal trägt die Pflichtangaben: Nummer des Ursprungsbelegs, Gegenkonto, Steuersatz und -betrag, Periode, Festschreibung", async () => {
    const z = await pack();
    const journal = z.csv("journal.csv");
    const sale = journal.find((r) => r.herkunft === "INVOICE")!;
    expect(sale).toMatchObject({ belegnummer: invoice.number, periode: `${Y}-03`, waehrung: "EUR", betrag: "119,00" });
    expect(z.names).toContain(sale.belegdatei);
    expect(sale.festgeschrieben_am).toBe(sale.erfasst_am);
    const payment = journal.find((r) => r.herkunft === "PAYMENT")!;
    expect(payment.belegnummer).toBe(invoice.number);
    expect(payment.geschaeftsvorfall).toBe(sale.geschaeftsvorfall);
    for (const r of journal) for (const f of ["belegnummer", "belegdatum", "buchungsdatum", "erfasst_am", "festgeschrieben_am", "periode", "waehrung", "betrag", "geschaeftsvorfall"]) expect(r[f], `${r.buchung} ${f}`).not.toBe("");

    const lines = z.csv("journalzeilen.csv").filter((r) => r.nr === sale.nr);
    const tax = lines.find((r) => r.steuerbetrag !== "")!;
    expect(tax).toMatchObject({ steuersatz: "19", steuerbetrag: "19,00", haben: "19,00", belegnummer: invoice.number });
    expect(tax.gegenkonto).not.toBe("");
    // Forderung an zwei Konten: kein einzelnes Gegenkonto, aber beide genannt.
    expect(lines.find((r) => r.seite === "D")!.gegenkonten.split(",")).toHaveLength(2);
    const incoming = journal.find((r) => r.herkunfts_id === incomingId);
    expect(incoming?.belegdatei).toMatch(/^eingang\//);
  });

  it("Kontenblätter enden beim Saldo der Summen- und Saldenliste, deren Soll gleich Haben ist", async () => {
    const z = await pack();
    const cents = (s: string) => Number(s.replace(",", ""));
    const balances = z.csv("summen_salden.csv");
    expect(balances.reduce((s, r) => s + cents(r.soll) - cents(r.haben), 0)).toBe(0);
    const last = new Map(z.csv("kontenblaetter.csv").map((r) => [r.konto, r.saldo]));
    for (const b of balances) if (last.has(b.konto)) expect(last.get(b.konto), b.konto).toBe(b.saldo);
  });

  it("nennt fehlende und veränderte Anhänge beim Namen, statt das Paket abzubrechen", async () => {
    const z = await pack();
    const files = z.csv("anhaenge.csv");
    expect(files).toHaveLength(3);
    expect(z.raw.get(files.find((f) => f.dateiname === "lageplan.txt")!.datei_im_export)?.toString()).toBe("Lageplan");
    const notes = z.csv("abstimmung.csv").filter((r) => r.pruefung === "Datei nicht im Paket");
    expect(notes.map((r) => [r.bezug, r.ergebnis, r.erklaerung]).sort()).toEqual([
      [`Anhang veraendert.txt zu ${invoice.number}`, "PRUEFEN", "Die Datei stimmt nicht mehr mit ihrer Pruefsumme ueberein"],
      [`Anhang weg.txt zu ${invoice.number}`, "PRUEFEN", "Die Datei ist nicht mehr lesbar"],
    ]);
    expect(z.reconcile.open).toBeGreaterThanOrEqual(2);
  });

  it("stimmt Rechnungen gegen das Journal ab und benennt eine Abweichung mit Beleg und Betrag", async () => {
    const before = await pack();
    expect(before.csv("abstimmung.csv").find((r) => r.pruefung.startsWith("Rechnungen: Summe brutto"))).toMatchObject({ erwartet: "119,00", gefunden: "119,00", differenz: "0,00", ergebnis: "OK" });
    // Eine zweite Rechnung kommt dazu und ist gebucht.
    const open = await invoiceBooked(org, `${Y}-05-05`, 20_000, 19);
    const ok = await pack();
    expect(ok.csv("abstimmung.csv").find((r) => r.pruefung.startsWith("Rechnungen: Summe brutto"))).toMatchObject({ erwartet: "357,00", gefunden: "357,00", ergebnis: "OK" });
    // Der Beleg weicht vom Journal ab: Betrag und Nummer stehen in der Abstimmung.
    await dbInternal.invoice.update({ where: { id: open.id }, data: { grossTotalCents: 24_000 } });
    const z = await pack();
    const { number } = await dbInternal.invoice.findUniqueOrThrow({ where: { id: open.id }, select: { number: true } });
    expect(z.csv("abstimmung.csv").find((r) => r.pruefung === "Rechnung: Betrag gegen Forderung im Journal")).toMatchObject({ bezug: number, erwartet: "240,00", gefunden: "238,00", differenz: "-2,00", ergebnis: "PRUEFEN" });
  }, 60_000);

  it("pruefsummen.csv nennt jede andere Datei mit richtigem SHA-256 und richtiger Zahl der Datensätze", async () => {
    const z = await pack();
    const sums = new Map(z.csv("pruefsummen.csv").map((r) => [r.datei, r]));
    for (const name of z.names.filter((n) => !["pruefsummen.csv", "index.xml", "LIESMICH.txt"].includes(n))) {
      const row = sums.get(name);
      expect(row, name).toBeDefined();
      expect(row!.sha256, name).toBe(sha(z.raw.get(name)!));
      if (name.endsWith(".csv") && !name.includes("/")) expect(Number(row!.datensaetze), name).toBe(z.csv(name).length);
    }
  });

  it("legt die freigegebenen Fassungen der Verfahrensdokumentation bei", async () => {
    const doc = (version: number) => ({ version, approvedAt: new Date(), fileName: `verfahrensdokumentation-${version}.pdf`, read: async () => Buffer.from(`Fassung ${version}`) });
    const z = await pack({ procedureDocs: async (orgId) => (orgId === org.orgId ? [doc(1), doc(2)] : []) });
    expect(z.raw.get("verfahrensdokumentation/verfahrensdokumentation-2.pdf")?.toString()).toBe("Fassung 2");
    expect(z.raw.get("LIESMICH.txt")!.toString("utf8")).toContain("verfahrensdokumentation/");
    expect((await pack()).raw.get("LIESMICH.txt")!.toString("utf8")).toContain("Eine freigegebene Verfahrensdokumentation liegt nicht bei.");
  });

  it("hält jede Überlassung mit Zeitraum, Benutzer und SHA-256 des Pakets im Änderungsprotokoll fest", async () => {
    const z = await pack();
    const row = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: org.orgId, entity: "AUDIT_EXPORT" }, orderBy: { id: "desc" } });
    expect(row).toMatchObject({ action: "EXPORT", actor: "pruefung-test" });
    expect(JSON.parse(row.diffJson ?? "{}")).toMatchObject({ from: `${Y}-01-01`, to: `${Y}-12-31`, sha256: sha(z.bytes), channel: "UI" });
  });

  it("index.xml verknüpft die Tabellen und nennt Zeichensatz, Komma und Datumsform", async () => {
    const xml = (await pack()).raw.get("index.xml")!.toString("utf8");
    expect(xml).toContain("<UTF8/>");
    expect(xml).toContain("<DecimalSymbol>,</DecimalSymbol>");
    expect(xml).toContain("<Format>DD.MM.YYYY</Format>");
    const lines = xml.slice(xml.indexOf("<URL>journalzeilen.csv</URL>"), xml.indexOf("</Table>", xml.indexOf("<URL>journalzeilen.csv</URL>")));
    expect((lines.match(/<VariablePrimaryKey>/g) ?? []).length).toBe(3);
    expect(lines).toMatch(/<ForeignKey>\s*<Name>jahr<\/Name>\s*<Name>nr<\/Name>\s*<References>Journal<\/References>/);
  });
});
