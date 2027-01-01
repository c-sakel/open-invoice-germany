/**
 * Suche, Seiten und CSV der Listenseiten sowie die aus Belegen abgeleitete Rolle der Kontakte.
 * Testjahr 2338 (keine Belegnummern betroffen), nur erfundene Daten.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { toGrant } from "@/lib/auth/roles";
import { renderToStaticMarkup } from "react-dom/server";

const orgStore: { id: string } = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/org", async () => {
  const { dbInternal } = await import("@/lib/db");
  return { getActiveOrg: async () => dbInternal.organization.findUniqueOrThrow({ where: { id: orgStore.id } }) };
});
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ refresh: () => {}, push: () => {} }), redirect: () => {}, notFound: () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => "tester" }));
vi.mock("@/lib/auth/viewer-access", async (orig) => {
  const real = await orig<typeof import("@/lib/auth/viewer-access")>();
  return { ...real, pageRights: async () => real.rightsFor("INHABER"), getAccessViewer: async () => ({ id: "tester", ...toGrant("INHABER") }) };
});

import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { listCustomersPage } from "@/domain/customer/list";
import { listProductsPage } from "@/domain/product/list";
import { countIncomingByStatus, incomingSearchWhere, listIncomingInvoices } from "@/domain/incoming/list";
import { listInboundPage } from "@/domain/mailbox/list";
import { exportFromPageQuery } from "@/domain/export";

const NOW = new Date("2338-03-01T10:00:00.000Z");
const addr = { addressLine1: "Suchweg 1", postalCode: "10115", city: "Berlin" };
let orgId = "";
let otherOrg = "";
const contact: Record<string, string> = {};
let seq = 0;

async function mkContact(org: string, name: string, extra: Record<string, unknown> = {}): Promise<string> {
  return (await dbInternal.customer.create({ data: { orgId: org, type: "BUSINESS", name, ...addr, ...extra }, select: { id: true } })).id;
}

async function mkIncoming(org: string, data: Record<string, unknown>): Promise<string> {
  const sha = String(++seq).padStart(64, "0");
  return (
    await dbInternal.incomingInvoice.create({
      data: {
        orgId: org,
        receivedAt: NOW,
        channel: "UPLOAD",
        createdBy: "tester",
        originalPath: `incoming/${org}/${sha}`,
        originalFileName: "beleg.pdf",
        originalMime: "application/pdf",
        originalSize: 1,
        originalSha256: sha,
        kind: "OTHER",
        ...data,
      } as never,
      select: { id: true },
    })
  ).id;
}

const mkQuote = (customerId: string) =>
  dbInternal.quote.create({ data: { orgId, customerId, kind: "ANGEBOT", issueDate: NOW, netTotalCents: 0, taxTotalCents: 0, grossTotalCents: 0 } as never });

beforeAll(async () => {
  orgId = (await dbInternal.organization.create({ data: { legalName: "Listensuche GmbH", ...addr }, select: { id: true } })).id;
  otherOrg = (await dbInternal.organization.create({ data: { legalName: "Listensuche Fremd GmbH", ...addr }, select: { id: true } })).id;
  contact.neu = await mkContact(orgId, "Anton Neukunde", { city: "Hamburg" });
  contact.kunde = await mkContact(orgId, "Berta Kunde");
  contact.lieferant = await mkContact(orgId, "Caesar Papierhandel");
  contact.beides = await mkContact(orgId, "Dora Beides");
  const fremd = await mkContact(otherOrg, "Fremder Lieferant");
  await mkQuote(contact.kunde);
  await mkQuote(contact.beides);
  await mkIncoming(orgId, { supplierContactId: contact.lieferant });
  await mkIncoming(orgId, { supplierContactId: contact.beides, supplierName: "Dora in der Datei", number: "RE-77", originalFileName: "scan-mai.pdf", status: "CHECKED" });
  await mkIncoming(orgId, { manualJson: JSON.stringify({ supplierName: "Nummerierte Werke", number: "H-9", issueDate: "2338-02-01", grossCents: 100, currency: "EUR", ibanConfirmed: false }) });
  await mkIncoming(otherOrg, { supplierContactId: fremd, supplierName: "Fremder Lieferant" });
});

beforeEach(() => {
  resetRateLimits();
  orgStore.id = orgId;
});

const names = async (raw: Record<string, string>) => (await listCustomersPage(orgId, raw)).rows.map((r) => r.name);

describe("Kontakte: Rolle aus Belegen", () => {
  it("Rolle je Zeile, Filter Kunden/Lieferanten; ohne Belege gilt ein Kontakt als Kunde", async () => {
    const all = await listCustomersPage(orgId, {});
    expect(all.rows.map((r) => [r.name, r.role])).toEqual([
      ["Anton Neukunde", "KUNDE"],
      ["Berta Kunde", "KUNDE"],
      ["Caesar Papierhandel", "LIEFERANT"],
      ["Dora Beides", "BEIDES"],
    ]);
    expect(await names({ rolle: "kunden" })).toEqual(["Anton Neukunde", "Berta Kunde", "Dora Beides"]);
    expect(await names({ rolle: "lieferanten" })).toEqual(["Caesar Papierhandel", "Dora Beides"]);
    expect(await names({ rolle: "lieferanten", q: "papier" })).toEqual(["Caesar Papierhandel"]);
  });

  it("CSV entspricht der gefilterten Liste (auch Suche nach Ort) und nennt die Rolle", async () => {
    const csv = async (query: string) => exportFromPageQuery(orgId, "contacts", new URLSearchParams(query));
    const l = await csv("rolle=lieferanten");
    expect(l.rows).toBe(2);
    expect(l.csv).toContain("Caesar Papierhandel");
    expect(l.csv).toContain(";Lieferant");
    expect(l.csv).toContain(";Kunde und Lieferant");
    expect(l.csv).not.toContain("Berta");
    expect((await csv("q=Hamburg")).rows).toBe(1);
    await expect(csv("rolle=unsinn")).rejects.toThrow();
  });

  it("Blaettern mit Rollenfilter stimmt auch bei mehr als 1000 Lieferanten", async () => {
    const org = (await dbInternal.organization.create({ data: { legalName: "Viele Lieferanten GmbH", ...addr }, select: { id: true } })).id;
    const n = 1100;
    await dbInternal.customer.createMany({ data: Array.from({ length: n }, (_, i) => ({ orgId: org, type: "BUSINESS", name: `L ${String(i).padStart(4, "0")}`, ...addr })) });
    const ids = await dbInternal.customer.findMany({ where: { orgId: org }, select: { id: true } });
    await dbInternal.incomingInvoice.createMany({
      data: ids.map((c, i) => ({ orgId: org, receivedAt: NOW, channel: "UPLOAD", createdBy: "t", originalPath: `x/${i}`, originalFileName: "a.pdf", originalMime: "application/pdf", originalSize: 1, originalSha256: `v${i}`, kind: "OTHER", supplierContactId: c.id })) as never,
    });
    const page = await listCustomersPage(org, { rolle: "lieferanten", offset: "1050" });
    expect(page.total).toBe(n);
    expect(page.rows.map((r) => r.name)).toEqual(Array.from({ length: 50 }, (_, i) => `L ${1050 + i}`));
    expect((await listCustomersPage(org, { rolle: "kunden" })).total).toBe(0);
  });

  it("Seite: Filterlinks, Hinweis und Suche; ein ungueltiger Wert verwirft die Suche nicht", async () => {
    const { default: Page } = await import("@/app/kunden/page");
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ q: "Dora", rolle: "lieferanten", offset: "abc" }) }));
    expect(html).toContain("Kunde und Lieferant zugleich");
    expect(html).toContain("Dora Beides");
    expect(html).not.toContain("Caesar");
    expect(html).toContain("/api/exports/kunden.csv?q=Dora&amp;rolle=lieferanten");
    expect(html).toContain('name="rolle" value="lieferanten"');
    const none = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ q: "gibtsnicht" }) }));
    expect(none).toContain("Keine Kontakte zu dieser Suche");
    expect(none).not.toContain("Noch keine Kunden");
  });
});

describe("Produkte", () => {
  beforeAll(async () => {
    const p = { orgId, unit: "C62", netPriceCents: 100, taxRate: 19, taxCategory: "S" };
    await dbInternal.product.createMany({ data: Array.from({ length: 60 }, (_, i) => ({ ...p, name: `Artikel ${String(i).padStart(2, "0")}`, articleNumber: `ART-${i}` })) });
    await dbInternal.product.create({ data: { ...p, name: "Broschüre", articleNumber: "BR-1", description: "Fadengeheftet" } });
    await dbInternal.product.create({ data: { ...p, name: "Altes Heft", articleNumber: "ALT-1", isArchived: true } });
    await dbInternal.product.create({ data: { ...p, orgId: otherOrg, name: "Fremde Broschüre", articleNumber: "BR-2" } });
  });

  it("sucht in Name, Artikelnummer und Beschreibung, nur die eigene Firma, seitenweise", async () => {
    const find = async (q: string, extra = {}) => (await listProductsPage(orgId, { q, ...extra })).rows.map((r) => r.name);
    expect(await find("BROSCH")).toEqual(["Broschüre"]);
    expect(await find("br-")).toEqual(["Broschüre"]);
    expect(await find("fadeng")).toEqual(["Broschüre"]);
    expect(await find("Heft")).toEqual(["Broschüre"]);
    expect(await find("Heft", { archiviert: "1" })).toEqual(["Altes Heft", "Broschüre"]);
    const first = await listProductsPage(orgId, {});
    const second = await listProductsPage(orgId, { offset: "50" });
    expect([first.total, first.rows.length, second.rows.length]).toEqual([61, 50, 11]);
  });

  it("CSV folgt Suche und Archivfilter der Seite", async () => {
    const csv = (query: string) => exportFromPageQuery(orgId, "products", new URLSearchParams(query));
    expect((await csv("q=fadeng")).rows).toBe(1);
    expect((await csv("q=heft&archiviert=1&offset=50")).rows).toBe(2);
    expect((await csv("")).rows).toBe(61);
  });

  it("Seite zeigt Suchfeld, Nummer, Seiten und CSV-Link mit Filter", async () => {
    const { default: Page } = await import("@/app/produkte/page");
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('type="search"');
    expect(html).toContain("ART-0");
    expect(html).toContain("/produkte?offset=50");
    const hit = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ q: "heft", archiviert: "1" }) }));
    expect(hit).toContain("/api/exports/produkte.csv?q=heft&amp;archiviert=1");
    expect(hit).toContain("Altes Heft");
    expect(hit).not.toContain("Artikel 00");
  });
});

describe("Belege (Eingang)", () => {
  const count = async (q: string) => (await listIncomingInvoices(orgId, {}, NOW, await incomingSearchWhere(orgId, q))).total;

  it("findet Lieferant (Datei, von Hand, Kontakt), Nummer und Dateiname, nur die eigene Firma", async () => {
    expect(await count("")).toBe(3);
    expect(await count("dora")).toBe(1);
    expect(await count("re-77")).toBe(1);
    expect(await count("scan-mai")).toBe(1);
    expect(await count("papierhandel")).toBe(1);
    expect(await count("werke")).toBe(1);
    expect(await count("Fremder")).toBe(0);
  });

  it("Feldnamen der Kopfdaten von Hand sind keine Treffer", async () => {
    expect(await count("grossCents")).toBe(0);
    expect(await count("number")).toBe(0);
    // Woerter, die auch Feldnamen enthalten, treffen den Anfang des Werts.
    expect(await count("numm")).toBe(1);
  });

  it("Zaehler der Reiter folgen der Suche; Seite filtert nach Kontakt", async () => {
    expect(await countIncomingByStatus(orgId, NOW, await incomingSearchWhere(orgId, "dora"))).toMatchObject({ CHECKED: 1, DUE_SOON: 0 });
    const { default: Page } = await import("@/app/eingang/page");
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ kontakt: contact.lieferant }) }));
    expect(html).toContain("Nur Belege des Lieferanten");
    expect(html.replace(/<[^>]*>/g, "|")).toMatch(/\|Alle\|+1\|/);
    expect(html).not.toContain("Dora in der Datei");
  });
});

describe("Vorlagen, Mahnwesen und Postfach", () => {
  it("Vorlagen: Suche nach Name und Kunde, seitenweise", async () => {
    await dbInternal.documentTemplate.createMany({
      data: Array.from({ length: 55 }, (_, i) => ({ orgId, name: `Vorlage ${String(i).padStart(2, "0")}`, docType: "INVOICE", payloadJson: "{}", customerId: i === 54 ? contact.kunde : null })) as never,
    });
    const { default: Page } = await import("@/app/vorlagen/page");
    const render = async (sp: Record<string, string>) => renderToStaticMarkup(await Page({ searchParams: Promise.resolve(sp) }));
    const first = await render({});
    expect(first).toContain("55 Vorlagen");
    expect(first).toContain("Vorlage 49");
    expect(first).not.toContain("Vorlage 50");
    expect(await render({ offset: "50" })).toContain("Vorlage 54");
    const hit = await render({ q: "berta" });
    expect(hit).toContain("1 Vorlage<");
    expect(hit).toContain("Vorlage 54");
    expect(await render({ q: "gibtsnicht" })).toContain("Keine Vorlagen zu dieser Suche.");
  });

  it("Postfach-Sichtung: mehrere Status, Suche in Dateiname und Betreff", async () => {
    const msg = await dbInternal.inboundMailMessage.create({
      data: { orgId, accountKey: "k", uidValidity: "1", uid: "2338", size: 1, result: "STAGED", subject: "Rechnung März", senderDomain: "lieferant.example", fetchedAt: NOW },
      select: { id: true },
    });
    await dbInternal.inboundMailAttachment.createMany({
      data: (["SKIPPED", "DUPLICATE", "INBOX"] as const).map((status, i) => ({ orgId, messageId: msg.id, partIndex: i, fileName: `anlage-${i}.pdf`, mime: "application/pdf", size: 1, sha256: `m${i}`, status })),
    });
    expect((await listInboundPage(orgId, ["SKIPPED", "DUPLICATE"])).total).toBe(2);
    expect((await listInboundPage(orgId, ["SKIPPED", "DUPLICATE"], { q: "anlage-1" })).rows.map((r) => r.status)).toEqual(["DUPLICATE"]);
    expect((await listInboundPage(orgId, ["INBOX"], { q: "lieferant.ex" })).total).toBe(1);
    expect((await listInboundPage(otherOrg, ["INBOX"])).total).toBe(0);
  });
});
