/**
 * Postfach nimmt Bildanlagen an (JPEG/PNG): Zwischenablage, Inline-Bilder und Kleinstbilder werden uebersprungen,
 * Uebernahme mit Belegtyp. Testjahr 2414. Nie ein echtes Netz (Attrappe).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { saveMailboxSettings } from "@/domain/mailbox/settings";
import { fetchMailboxForOrg } from "@/domain/mailbox/fetch";
import { acceptInboundAttachment, acceptInboundAttachments } from "@/domain/mailbox/decide";
import { readStagingFile } from "@/domain/mailbox/staging";
import { sha256Hex } from "@/lib/archive/storage";
import { buildMail, type FixtureAttachment } from "../helpers/mail-fixtures";
import { FakeMailboxClient, type FakeMail } from "../helpers/fake-mailbox-client";

const NOW = new Date("2414-03-01T10:00:00.000Z");

let tmpAtt = "";
let tmpArch = "";
let prevAtt: string | undefined;
let prevArch: string | undefined;
let prevSecret: string | undefined;

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const GIF_HEAD = Buffer.from("GIF89a");
/** Bild-Attrappe: gueltige Kennung, Fuellbytes (je Seed eindeutig). */
function img(head: Buffer, size: number, seed: number): Buffer {
  const b = Buffer.alloc(size, seed % 251);
  head.copy(b);
  b.writeUInt32BE(seed, head.length);
  return b;
}

async function mkOrg(name: string): Promise<string> {
  const orgId = (await dbInternal.organization.create({ data: { legalName: `Bilder ${name} GmbH`, addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
  await saveMailboxSettings(orgId, { host: "imap.example.org", port: 993, security: "TLS", username: "rechnungen@example.org", password: "Geheim-2414", folder: "INBOX", fetchSince: "2414-02-20" }, "tester", NOW);
  await dbInternal.inboundMailboxSettings.update({ where: { orgId }, data: { enabled: true, lastTestOk: true, lastTestAt: NOW }, select: { id: true } });
  return orgId;
}
const mail = (uid: string, attachments: FixtureAttachment[], html?: string): FakeMail => ({
  uid,
  raw: buildMail({ messageId: `<m-${uid}-${Math.random()}@lieferant.example.org>`, attachments, ...(html !== undefined ? { html } : {}) }),
});
const rowsOf = (orgId: string) => dbInternal.inboundMailAttachment.findMany({ where: { orgId }, orderBy: { partIndex: "asc" } });

beforeAll(async () => {
  tmpAtt = await fsp.mkdtemp(path.join(os.tmpdir(), "mailbox-img-att-"));
  tmpArch = await fsp.mkdtemp(path.join(os.tmpdir(), "mailbox-img-arch-"));
  prevAtt = process.env.ATTACHMENTS_DIR;
  prevArch = process.env.ARCHIVE_DIR;
  prevSecret = process.env.AUTH_SECRET;
  process.env.ATTACHMENTS_DIR = tmpAtt;
  process.env.ARCHIVE_DIR = tmpArch;
  process.env.AUTH_SECRET = "mailbox-images-secret-0123456789";
});
afterAll(async () => {
  const restore = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
  restore("ATTACHMENTS_DIR", prevAtt);
  restore("ARCHIVE_DIR", prevArch);
  restore("AUTH_SECRET", prevSecret);
  await fsp.rm(tmpAtt, { recursive: true, force: true });
  await fsp.rm(tmpArch, { recursive: true, force: true });
});
beforeEach(() => resetRateLimits());

describe("Bildanlagen im Postfach", () => {
  it("JPEG und PNG kommen in die Sichtung mit Vorschau und Endung aus der Erkennung", async () => {
    const orgId = await mkOrg("Annahme");
    const jpg = img(JPG_HEAD, 20 * 1024, 1);
    const png = img(PNG_HEAD, 20 * 1024, 2);
    const c = new FakeMailboxClient({ mails: [mail("1", [{ name: "beleg.jpg", type: "image/jpeg", data: jpg }, { name: "scan", type: "image/png", data: png }])] });
    const r = await fetchMailboxForOrg(orgId, NOW, c);
    expect(r.staged).toBe(2);
    const rows = await rowsOf(orgId);
    expect(rows.map((x) => [x.status, x.mime, x.stagingPath?.split(".").pop()])).toEqual([
      ["INBOX", "image/jpeg", "jpg"],
      ["INBOX", "image/png", "png"],
    ]);
    expect(rows.every((x) => x.previewJson !== null && (JSON.parse(x.previewJson as string) as { kind: string }).kind === "OTHER")).toBe(true);
    expect(await readStagingFile(rows[0]!.stagingPath as string, sha256Hex(jpg))).toEqual(jpg);
    const msg = await dbInternal.inboundMailMessage.findFirstOrThrow({ where: { orgId } });
    expect(msg.result).toBe("STAGED");
    // Mail wird nur als gelesen markiert, nie verschoben oder geloescht.
    expect(c.markedSeen).toEqual(["1"]);
  });

  it("Inline-Logo mit Content-ID, im HTML referenziert, wird uebersprungen (INLINE), ein angehaengtes Bild mit Content-ID nicht", async () => {
    const orgId = await mkOrg("Inline");
    const logo = img(PNG_HEAD, 20 * 1024, 3);
    const real = img(JPG_HEAD, 20 * 1024, 4);
    const c = new FakeMailboxClient({
      mails: [mail("1", [
        { name: "logo.png", type: "image/png", data: logo, disposition: "inline", contentId: "logo@lieferant.example.org" },
        { name: "foto.jpg", type: "image/jpeg", data: real, disposition: "attachment", contentId: "foto@lieferant.example.org" },
      ], '<p>Gruss</p><img src="cid:logo@lieferant.example.org">')],
    });
    await fetchMailboxForOrg(orgId, NOW, c);
    const rows = await rowsOf(orgId);
    expect(rows.map((x) => [x.status, x.skipReason])).toEqual([["SKIPPED", "INLINE"], ["INBOX", null]]);
  });

  it("Handy-Foto mit Content-ID und Dateiname, im Text nicht referenziert (auch ohne HTML-Teil), wird als Bildanlage angeboten", async () => {
    const orgId = await mkOrg("Handyfoto");
    const photo = (seed: number) => img(JPG_HEAD, 20 * 1024, seed);
    const withHtml = mail("1", [{ name: "IMG_0001.jpg", type: "image/jpeg", data: photo(7), disposition: "inline", contentId: "ii_abc123" }], "<div>Kassenbon anbei</div>");
    const noHtml = mail("2", [{ name: "IMG_0002.jpg", type: "image/jpeg", data: photo(8), disposition: "inline", contentId: "ii_def456" }]);
    const c = new FakeMailboxClient({ mails: [withHtml, noHtml] });
    await fetchMailboxForOrg(orgId, NOW, c);
    const rows = await rowsOf(orgId);
    expect(rows.map((x) => [x.status, x.skipReason])).toEqual([["INBOX", null], ["INBOX", null]]);
  });

  it("Content-ID wird exakt verglichen: ein HTML-Verweis auf eine laengere ID macht das Foto nicht zum Inline-Bild", async () => {
    const orgId = await mkOrg("CidExakt");
    const c = new FakeMailboxClient({
      mails: [mail("1", [
        { name: "IMG_1.jpg", type: "image/jpeg", data: img(JPG_HEAD, 20 * 1024, 31), disposition: "inline", contentId: "ii_abc" },
        { name: "logo.png", type: "image/png", data: img(PNG_HEAD, 20 * 1024, 32), disposition: "inline", contentId: "Logo@X.example" },
      ], '<img src="cid:ii_abc123"><img src="cid:LOGO%40x.example">')],
    });
    await fetchMailboxForOrg(orgId, NOW, c);
    expect((await rowsOf(orgId)).map((x) => [x.status, x.skipReason])).toEqual([["INBOX", null], ["SKIPPED", "INLINE"]]);
  });

  it("Kleinstbild (2 KB) wird uebersprungen (SMALL_IMAGE), GIF bleibt TYPE", async () => {
    const orgId = await mkOrg("Klein");
    const c = new FakeMailboxClient({
      mails: [mail("1", [
        { name: "pixel.png", type: "image/png", data: img(PNG_HEAD, 2 * 1024, 5) },
        { name: "anim.gif", type: "image/gif", data: img(GIF_HEAD, 20 * 1024, 6) },
      ])],
    });
    const r = await fetchMailboxForOrg(orgId, NOW, c);
    expect(r.staged).toBe(0);
    const rows = await rowsOf(orgId);
    expect(rows.map((x) => [x.status, x.skipReason, x.stagingPath])).toEqual([["SKIPPED", "SMALL_IMAGE", null], ["SKIPPED", "TYPE", null]]);
  });

  it("Dublette per Hash: dasselbe Bild in zwei Mails kommt nur einmal in die Sichtung", async () => {
    const orgId = await mkOrg("Dublette");
    const data = img(JPG_HEAD, 20 * 1024, 7);
    const c = new FakeMailboxClient({ mails: [mail("1", [{ name: "a.jpg", type: "image/jpeg", data }]), mail("2", [{ name: "b.jpg", type: "image/jpeg", data }])] });
    await fetchMailboxForOrg(orgId, NOW, c);
    expect((await rowsOf(orgId)).map((x) => x.status).sort()).toEqual(["DUPLICATE", "INBOX"]);
  });

  it("Uebernahme mit docType RECEIPT: Eingangsrechnung kind OTHER, Original = Anlagebytes", async () => {
    const orgId = await mkOrg("Uebernahme");
    const data = img(JPG_HEAD, 20 * 1024, 8);
    await fetchMailboxForOrg(orgId, NOW, new FakeMailboxClient({ mails: [mail("1", [{ name: "kasse.jpg", type: "image/jpeg", data }])] }));
    const [a] = await rowsOf(orgId);
    const r = await acceptInboundAttachment(orgId, a!.id, "tester", NOW, { docType: "RECEIPT" });
    const inc = await dbInternal.incomingInvoice.findFirstOrThrow({ where: { id: r.incomingInvoiceId, orgId }, select: { kind: true, docType: true, originalSha256: true, originalMime: true, channel: true } });
    expect(inc).toEqual({ kind: "OTHER", docType: "RECEIPT", originalSha256: sha256Hex(data), originalMime: "image/jpeg", channel: "MAILBOX" });
    expect((await dbInternal.inboundMailAttachment.findUniqueOrThrow({ where: { id: a!.id } })).status).toBe("ACCEPTED");
  });

  it("Sammel-Uebernahme mit Belegtyp gilt fuer alle Bilder; ohne Angabe INVOICE", async () => {
    const orgId = await mkOrg("Sammel");
    const mails = [mail("1", [{ name: "a.jpg", type: "image/jpeg", data: img(JPG_HEAD, 20 * 1024, 21) }]), mail("2", [{ name: "b.png", type: "image/png", data: img(PNG_HEAD, 20 * 1024, 22) }]), mail("3", [{ name: "c.jpg", type: "image/jpeg", data: img(JPG_HEAD, 20 * 1024, 23) }])];
    await fetchMailboxForOrg(orgId, NOW, new FakeMailboxClient({ mails }));
    const [a, b, c] = await rowsOf(orgId);
    const res = await acceptInboundAttachments(orgId, [a!.id, b!.id], "tester", { docType: "OWN_RECEIPT" });
    expect(res.every((r) => r.ok)).toBe(true);
    const rest = await acceptInboundAttachments(orgId, [c!.id], "tester");
    const types = await dbInternal.incomingInvoice.findMany({ where: { id: { in: [...res, ...rest].map((r) => r.incomingInvoiceId as string) } }, select: { id: true, docType: true } });
    const byId = new Map(types.map((t) => [t.id, t.docType]));
    expect([...res, ...rest].map((r) => byId.get(r.incomingInvoiceId as string))).toEqual(["OWN_RECEIPT", "OWN_RECEIPT", "INVOICE"]);
  });

  it("Tageslimit je Absenderdomain gilt auch fuer Mails mit Bildanlagen", async () => {
    const orgId = await mkOrg("Limit");
    await dbInternal.inboundMailMessage.createMany({
      data: Array.from({ length: 50 }, (_, i) => ({ orgId, accountKey: "i".repeat(32), uidValidity: "1", uid: `s${i}`, fetchedAt: new Date(NOW.getTime() - 3600_000), size: 1, result: "STAGED", senderDomain: "lieferant.example.org" })),
    });
    const photo = mail("1", [{ name: "bon.jpg", type: "image/jpeg", data: img(JPG_HEAD, 20 * 1024, 24) }]);
    await fetchMailboxForOrg(orgId, NOW, new FakeMailboxClient({ mails: [photo] }));
    expect(await rowsOf(orgId)).toHaveLength(0);
    expect(await dbInternal.inboundMailMessage.count({ where: { orgId, uid: "1" } })).toBe(0);
  });

  it("Uebernahme ohne docType ergibt INVOICE; ungueltiger docType wird abgelehnt", async () => {
    const orgId = await mkOrg("Standard");
    const data = img(PNG_HEAD, 20 * 1024, 9);
    await fetchMailboxForOrg(orgId, NOW, new FakeMailboxClient({ mails: [mail("1", [{ name: "x.png", type: "image/png", data }])] }));
    const [a] = await rowsOf(orgId);
    await expect(acceptInboundAttachment(orgId, a!.id, "tester", NOW, { docType: "EGAL" })).rejects.toThrow();
    const r = await acceptInboundAttachment(orgId, a!.id, "tester", NOW);
    const inc = await dbInternal.incomingInvoice.findFirstOrThrow({ where: { id: r.incomingInvoiceId, orgId }, select: { docType: true } });
    expect(inc.docType).toBe("INVOICE");
  });
});
