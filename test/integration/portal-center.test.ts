/**
 * Kundencenter: Angebote und Auftragsbestaetigungen im Kundenportal (Sichtbarkeit, PDF, Annahme ueber die vorhandene
 * Angebotsannahme) und die Abfrage der Postleitzahl mit dauerhaftem Zaehler. Eigenes Jahr 2194.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const req = vi.hoisted(() => ({ headers: new Headers(), cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  headers: async () => req.headers,
  cookies: async () => ({
    get: (n: string) => (req.cookies.has(n) ? { name: n, value: req.cookies.get(n)! } : undefined),
    set: (n: string, v: string) => void req.cookies.set(n, v),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createBusinessDocument } from "@/domain/document/create";
import { setQuoteStatus } from "@/domain/document/status";
import { saveDocumentSettings } from "@/domain/document/settings";
import { createPortalLink, getPortalLinkStatus, resolvePortalToken, type ResolvedPortalLink } from "@/domain/portal/link";
import { savePortalSettings } from "@/domain/portal/settings";
import { isVisible, loadPortalView } from "@/domain/portal/view";
import { getPortalFile } from "@/domain/portal/files";
import { listPortalEvents } from "@/domain/portal/access";
import { labelPortalEvents } from "@/domain/portal/event-labels";
import { enterPostalCode, normalizePostalCode, portalGate, postalCookieName, postalLockState, POSTAL_MAX_FAILS } from "@/domain/portal/postal";
import { createShareLink, offerFingerprint, loadQuoteForShare } from "@/domain/quote-share/link";
import { resetRateLimits } from "@/lib/rate-limit";
import PortalPage from "@/app/portal/[token]/page";
import PortalOfferPage from "@/app/portal/[token]/angebot/[id]/page";
import { decidePortalOfferAction, enterPostalCodeAction } from "@/app/portal/[token]/actions";
import { GET } from "@/app/api/public/portal/[token]/[docType]/[docId]/[fileKind]/route";

const SECRET = "GEHEIM-INTERN";
const BASE = "https://rechnung.example.org";
const NOW = new Date("2194-03-01T10:00:00.000Z");
const MINUTE = 60_000;
const at = (min: number) => new Date(NOW.getTime() + min * MINUTE);

let orgId = "";
let customerId = "";
let strangerId = "";
let token = "";
let link: ResolvedPortalLink;

const line = { description: "Zaun streichen", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 10000, taxRate: 19 as const, taxCategory: "S" as const, discountPermille: 0 };

async function quote(opts: { kind?: "ANGEBOT" | "AUFTRAGSBESTAETIGUNG" | "PROFORMA"; customer?: string; status?: "DRAFT" | "SENT" | "CANCELLED"; validUntil?: Date } = {}) {
  const q = await createBusinessDocument(
    orgId,
    { kind: opts.kind ?? "ANGEBOT", customerId: opts.customer ?? customerId, taxScheme: "REGULAR", currency: "EUR", internalNotes: SECRET, lines: [line], ...(opts.validUntil ? { validUntil: opts.validUntil } : {}) },
    { now: NOW },
  );
  if ((opts.status ?? "SENT") !== "DRAFT") await setQuoteStatus(orgId, q.id, "SENT", { now: NOW });
  if (opts.status === "CANCELLED") await setQuoteStatus(orgId, q.id, "CANCELLED", { now: NOW });
  return dbInternal.quote.findUniqueOrThrow({ where: { id: q.id } });
}

const reload = async () => (link = (await resolvePortalToken(token, NOW))!);
const offerIds = async () => (await loadPortalView(link, NOW)).offers.map((o) => o.id);
const page = async (t = token) => renderToStaticMarkup(await PortalPage({ params: Promise.resolve({ token: t }) }));
const offerPage = async (id: string) => renderToStaticMarkup(await PortalOfferPage({ params: Promise.resolve({ token, id }) }));
const seen = async (id: string) => offerFingerprint((await loadQuoteForShare(id))!);
function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ lang: "de", email: "", ...fields })) fd.set(k, v);
  return fd;
}
const download = (docType: string, docId: string, cookie = "") =>
  GET(new Request(`http://localhost/api/public/portal/${token}/${docType}/${docId}/PDF`, { headers: { "x-forwarded-for": "203.0.113.9", cookie } }), {
    params: Promise.resolve({ token, docType, docId, fileKind: "PDF" }),
  });

beforeAll(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  orgId = (
    await dbInternal.organization.create({
      data: { legalName: "Kundencenter GmbH", addressLine1: "Weg 1", postalCode: "21339", city: "Teststadt", vatId: "DE123456789", taxNumber: "33/123/45678" },
      select: { id: true },
    })
  ).id;
  await ensureOrgMasterdata(dbInternal, orgId);
  const customer = async (name: string) => (await dbInternal.customer.create({ data: { orgId, name, addressLine1: "Weg 2", postalCode: "20095", city: "Hamburg" }, select: { id: true } })).id;
  customerId = await customer("Kundin Eins");
  strangerId = await customer("Kunde Zwei");
  await savePortalSettings(orgId, { enabled: true }, "t");
  token = (await createPortalLink(orgId, customerId, {}, { actor: "t", now: NOW, baseUrl: BASE })).url.slice(`${BASE}/portal/`.length);
});

beforeEach(async () => {
  resetRateLimits();
  req.headers = new Headers({ "x-forwarded-for": "198.51.100.9" });
  req.cookies.clear();
  await savePortalSettings(orgId, { showQuotes: true, requirePostalCode: false }, "t");
  await dbInternal.customerPortalLink.updateMany({ where: { orgId }, data: { postalFails: 0, postalLockedUntil: null } });
  await reload();
});

describe("Angebote im Kundenportal", () => {
  it("zeigt verschickte Angebote und Auftragsbestätigungen, nie Entwürfe, Storniertes, Archiviertes, Proforma oder Fremdes", async () => {
    const sent = await quote();
    const ab = await quote({ kind: "AUFTRAGSBESTAETIGUNG" });
    const archived = await quote();
    await dbInternal.quote.update({ where: { id: archived.id }, data: { archivedAt: NOW } });
    const hidden = [archived, await quote({ status: "DRAFT" }), await quote({ status: "CANCELLED" }), await quote({ kind: "PROFORMA" }), await quote({ customer: strangerId })];
    const ids = await offerIds();
    expect(ids).toEqual(expect.arrayContaining([sent.id, ab.id]));
    for (const q of hidden) {
      expect(ids).not.toContain(q.id);
      expect(await isVisible(link, "QUOTE", q.id)).toBe(false);
      expect(await getPortalFile(link, "QUOTE", q.id, "PDF")).toBeNull();
      expect((await download("QUOTE", q.id)).status).toBe(404);
      await expect(offerPage(q.id)).rejects.toThrow();
      expect((await decidePortalOfferAction(token, q.id, { ok: false }, form({ decision: "ACCEPTED", name: "Kim", seen: await seen(q.id) }))).ok).toBe(false);
    }
    const html = (await page()) + (await offerPage(sent.id));
    expect(html).toContain(sent.number);
    expect(html).toContain("Zaun streichen");
    expect(html).not.toContain(SECRET);
  });

  it("offene Angebote stehen oben, die Auftragsbestätigung hat kein Formular", async () => {
    const open = await quote();
    const ab = await quote({ kind: "AUFTRAGSBESTAETIGUNG" });
    const { offers } = await loadPortalView(link, NOW);
    expect(offers.findIndex((o) => o.id === open.id)).toBeLessThan(offers.findIndex((o) => o.id === ab.id));
    expect(await offerPage(open.id)).toContain("Angebot annehmen");
    expect(await offerPage(ab.id)).not.toContain("Angebot annehmen");
  });

  it("PDF kommt als Download und steht mit Belegnummer im Abrufprotokoll", async () => {
    const q = await quote();
    const res = await download("QUOTE", q.id);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 4).toString()).toBe("%PDF");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const rows = await labelPortalEvents(orgId, (await listPortalEvents(orgId, customerId)).items);
    expect(rows.some((r) => r.kind === "DOWNLOAD" && r.docNumber === q.number)).toBe(true);
  });

  it("abgeschaltet: keine Liste, keine Ansicht, kein Download, keine Annahme", async () => {
    const q = await quote();
    await savePortalSettings(orgId, { showQuotes: false }, "t");
    await reload();
    expect(await offerIds()).toEqual([]);
    expect((await download("QUOTE", q.id)).status).toBe(404);
    expect((await decidePortalOfferAction(token, q.id, { ok: false }, form({ decision: "ACCEPTED", name: "Kim", seen: await seen(q.id) }))).ok).toBe(false);
    expect((await dbInternal.quote.findUniqueOrThrow({ where: { id: q.id } })).status).toBe("SENT");
  });
});

describe("Annehmen und Ablehnen im Kundenportal", () => {
  it("läuft über die vorhandene Angebotsannahme: Protokoll, Name und Automatik, genau einmal", async () => {
    await saveDocumentSettings(orgId, { onQuoteAccept: "ORDER_CONFIRMATION", shareLinkDays: 30, storeAcceptIp: false });
    const q = await quote();
    const fd = form({ decision: "ACCEPTED", name: "Kim Muster", email: "", seen: await seen(q.id) });
    expect(await decidePortalOfferAction(token, q.id, { ok: false }, fd)).toEqual({ ok: true });
    expect((await dbInternal.quote.findUniqueOrThrow({ where: { id: q.id } })).status).toBe("ACCEPTED");
    expect(await dbInternal.quoteShareLink.findMany({ where: { quoteId: q.id }, select: { decision: true, deciderName: true } })).toEqual([{ decision: "ACCEPTED", deciderName: "Kim Muster" }]);
    expect(await dbInternal.changeLog.count({ where: { orgId, entityId: q.id, action: "ACCEPTED_ONLINE" } })).toBe(1);
    expect(await dbInternal.quote.count({ where: { orgId, customerId, kind: "AUFTRAGSBESTAETIGUNG", status: "DRAFT" } })).toBe(1);
    const again = await decidePortalOfferAction(token, q.id, { ok: false }, fd);
    expect(again.error).toContain("bereits eine Entscheidung");
    expect(await offerPage(q.id)).toContain("angenommen");
  });

  it("nutzt einen noch gültigen Annahme-Link aus der Angebotsmail weiter", async () => {
    const q = await quote();
    // Die Portalaktion rechnet mit der echten Uhr: der Link muss auch dann noch gelten.
    const { link: share } = await createShareLink(orgId, q.id, { expiresInDays: 30 }, { now: NOW });
    expect(await decidePortalOfferAction(token, q.id, { ok: false }, form({ decision: "REJECTED", name: "Kim", seen: await seen(q.id) }))).toEqual({ ok: true });
    expect((await dbInternal.quoteShareLink.findMany({ where: { quoteId: q.id }, select: { id: true, decision: true } }))).toEqual([{ id: share.id, decision: "REJECTED" }]);
  });

  it("eine geänderte Fassung oder ein fehlender Name wird nicht angenommen", async () => {
    const q = await quote();
    const old = await seen(q.id);
    expect((await decidePortalOfferAction(token, q.id, { ok: false }, form({ decision: "ACCEPTED", name: "", seen: old }))).error).toContain("Namen");
    expect(await dbInternal.quoteShareLink.count({ where: { quoteId: q.id } })).toBe(0);
    await dbInternal.quoteLine.updateMany({ where: { quoteId: q.id }, data: { description: "Anderes" } });
    expect((await decidePortalOfferAction(token, q.id, { ok: false }, form({ decision: "ACCEPTED", name: "Kim", seen: old }))).error).toContain("inzwischen geändert");
    expect((await dbInternal.quote.findUniqueOrThrow({ where: { id: q.id } })).status).toBe("SENT");
  });

  it("ein abgelaufenes Angebot bleibt sichtbar, hat aber kein Formular", async () => {
    const q = await quote({ validUntil: new Date("2020-01-31T00:00:00.000Z") });
    const html = await offerPage(q.id);
    expect(html).toContain("abgelaufen");
    expect(html).not.toContain("Angebot annehmen");
    expect((await decidePortalOfferAction(token, q.id, { ok: false }, form({ decision: "ACCEPTED", name: "Kim", seen: await seen(q.id) }))).error).toContain("nicht mehr beantwortet");
  });
});

describe("Postleitzahl", () => {
  const lock = async () => {
    await savePortalSettings(orgId, { requirePostalCode: true }, "t");
    await reload();
  };
  const wrong = (now: Date) => enterPostalCode(link, "99999", now);

  it("die Abfrage bekommt nur Texte: Funktionen lassen sich nicht an den Browser geben", async () => {
    await lock();
    const el = (await PortalPage({ params: Promise.resolve({ token }) })) as ReactElement;
    const strings: unknown[] = [];
    const walk = (n: unknown): void => {
      if (Array.isArray(n)) return n.forEach(walk);
      if (typeof n !== "object" || n === null || !("props" in n)) return;
      const props = n.props as { strings?: object; children?: unknown };
      if (props.strings) strings.push(...Object.values(props.strings));
      walk(props.children);
    };
    walk(el);
    expect(strings.length).toBeGreaterThan(3);
    expect(strings.every((x) => typeof x === "string")).toBe(true);
  });

  it("Schreibweisen: Leerzeichen, Landeskürzel, Kleinbuchstaben", () => {
    expect([" 20 095", "D-20095", "de 20095", "20095"].map(normalizePostalCode)).toEqual(["20095", "20095", "20095", "20095"]);
    expect(normalizePostalCode("sw1a 1aa")).toBe("SW1A1AA");
  });

  it("einschalten wirkt sofort auf einen schon verschickten Link: kein Kundenname, kein Beleg, kein Download, keine Annahme", async () => {
    const q = await quote();
    await lock();
    const before = await dbInternal.customerPortalEvent.count({ where: { orgId } });
    const html = (await page()) + (await offerPage(q.id));
    expect(html).toContain("Kundencenter GmbH");
    expect(html).toContain("Postleitzahl");
    for (const s of ["Kundin Eins", q.number!, "Zaun streichen"]) expect(html).not.toContain(s);
    const res = await download("QUOTE", q.id);
    expect([res.status, res.headers.get("location")]).toEqual([303, `/portal/${token}`]);
    expect((await decidePortalOfferAction(token, q.id, { ok: false }, form({ decision: "ACCEPTED", name: "Kim", seen: await seen(q.id) }))).ok).toBe(false);
    expect(await dbInternal.customerPortalEvent.count({ where: { orgId } })).toBe(before);
  });

  it("die richtige Postleitzahl öffnet Seite und Download, ausschalten öffnet wieder für alle", async () => {
    const q = await quote();
    await lock();
    expect(await enterPostalCodeAction(token, { ok: false }, form({ postalCode: "d-20095" }))).toEqual({ ok: true });
    const name = postalCookieName(link);
    expect(await page()).toContain("Kundin Eins");
    expect((await download("QUOTE", q.id, `a=b; ${name}=${req.cookies.get(name)}`)).status).toBe(200);
    req.cookies.clear();
    await savePortalSettings(orgId, { requirePostalCode: false }, "t");
    expect(await page()).toContain("Kundin Eins");
  });

  it("das Cookie gilt nur für diesen Link, diese Postleitzahl und 30 Tage", async () => {
    await lock();
    const { cookie } = await enterPostalCode(link, "20095", NOW);
    expect(await portalGate(link, cookie!.value, NOW)).toEqual({ open: true });
    expect((await portalGate(link, cookie!.value, at(31 * 24 * 60))).open).toBe(false);
    expect((await portalGate(link, `${Number(cookie!.value.split(".")[0]) + 1}.${cookie!.value.split(".")[1]}`, NOW)).open).toBe(false);
    const other = await createPortalLink(orgId, strangerId, {}, { actor: "t", now: NOW, baseUrl: BASE });
    expect((await portalGate((await resolvePortalToken(other.url.slice(`${BASE}/portal/`.length), NOW))!, cookie!.value, NOW)).open).toBe(false);
    await dbInternal.customer.update({ where: { id: customerId }, data: { postalCode: "20096" } });
    expect((await portalGate(link, cookie!.value, NOW)).open).toBe(false);
    await dbInternal.customer.update({ where: { id: customerId }, data: { postalCode: "20095" } });
  });

  it("Bremse: Pause nach 5, 10 und 15 Fehlern, nach 20 gesperrt; der Zähler steht in der Datenbank", async () => {
    await lock();
    for (let i = 1; i <= 4; i++) expect((await wrong(NOW)).gate).toEqual({ open: false, reason: "WRONG" });
    expect((await wrong(NOW)).gate).toEqual({ open: false, reason: "LOCKED", until: at(15) });
    // Auch die richtige Postleitzahl hilft in der Pause nicht, und der Zaehler bleibt stehen.
    expect((await enterPostalCode(link, "20095", at(14))).gate).toMatchObject({ open: false, reason: "LOCKED" });
    const status = (await getPortalLinkStatus(orgId, customerId, NOW))!;
    expect(status.postalFails).toBe(5);
    expect(postalLockState(status, NOW)).toBe(at(15).toISOString());
    for (let i = 6; i <= 9; i++) await wrong(at(16));
    expect((await wrong(at(16))).gate).toEqual({ open: false, reason: "LOCKED", until: at(76) });
    for (let i = 11; i <= 14; i++) await wrong(at(80));
    expect((await wrong(at(80))).gate).toEqual({ open: false, reason: "LOCKED", until: at(80 + 24 * 60) });
    for (let i = 16; i <= 19; i++) await wrong(at(3000));
    expect((await wrong(at(3000))).gate).toEqual({ open: false, reason: "BLOCKED" });
    expect((await enterPostalCode(link, "20095", at(1_000_000))).gate).toEqual({ open: false, reason: "BLOCKED" });
    expect(postalLockState((await getPortalLinkStatus(orgId, customerId, NOW))!, NOW)).toBe("BLOCKED");
  });

  it("die richtige Eingabe setzt den Zähler zurück, ein leeres Feld zählt nicht", async () => {
    await lock();
    await wrong(NOW);
    await enterPostalCode(link, "  ", NOW);
    expect((await getPortalLinkStatus(orgId, customerId, NOW))!.postalFails).toBe(1);
    expect((await enterPostalCode(link, "20095", NOW)).gate).toEqual({ open: true });
    expect((await getPortalLinkStatus(orgId, customerId, NOW))!.postalFails).toBe(0);
  });

  it("gleichzeitige Versuche zählen alle", async () => {
    await lock();
    const results = await Promise.all(Array.from({ length: 12 }, () => wrong(NOW)));
    const fails = (await getPortalLinkStatus(orgId, customerId, NOW))!.postalFails;
    expect(fails).toBe(results.filter((r) => !r.gate.open && (r.gate.reason === "WRONG")).length + 1);
    expect(fails).toBeLessThanOrEqual(5);
    expect(POSTAL_MAX_FAILS).toBeGreaterThan(5);
  });

  it("fehlt beim Kunden die Postleitzahl, sagt die Seite, an wen er sich wenden soll", async () => {
    await dbInternal.customer.update({ where: { id: customerId }, data: { postalCode: "" } });
    await lock();
    expect(await page()).toContain("Bitte melden Sie sich bei Kundencenter GmbH");
    expect((await enterPostalCode(link, "", NOW)).gate).toEqual({ open: false, reason: "NO_CODE" });
    await dbInternal.customer.update({ where: { id: customerId }, data: { postalCode: "20095" } });
  });
});
