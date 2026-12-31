/**
 * Durchsetzung der Rollen mit echter Datenbank: je Rolle und je Eingangsart (Seite, Download, Route, Server-Aktion, API-Doku),
 * sofortige Wirkung von Sperre, Ablauf und Rollenwechsel, Umgehungsversuche.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { dbInternal } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { createSessionToken } from "@/lib/auth/session";
import type { Role } from "@/lib/auth/roles";

// Kennung im Test: "datei#name". Die Uebersetzung aus dem Manifest prueft action-names.test.ts.
vi.mock("@/lib/auth/action-names", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/action-names")>()),
  resolveActionName: (id: string) => (id.includes("#") ? { file: id.split("#")[0], name: id.split("#")[1] } : null),
}));
const req = vi.hoisted(() => ({ headers: new Headers(), cookie: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  headers: async () => req.headers,
  cookies: async () => ({ get: () => (req.cookie === undefined ? undefined : { value: req.cookie }) }),
}));

import { config, proxy } from "@/proxy";
import { requireSessionOrApiKey } from "@/api/docs-auth";
import { AccessDeniedError, requireSessionActor } from "@/lib/auth/require-session";
import { viewerFromToken } from "@/lib/auth/server";

const FINALIZE = "src/app/actions/invoices.ts#finalizeAction";
const SAVE_ORG = "src/app/actions/masterdata.ts#saveOrganization";
const INVITE = "src/app/actions/users.ts#inviteUserAction";
const COUNT = "src/app/actions/accounting.ts#loadClarifyCountAction";
const OFFER = "src/app/angebot/[token]/actions.ts#decideOfferAction";

let orgId: string;
let otherOrgId: string;
let n = 0;

async function user(role: string, data: Record<string, unknown> = {}) {
  n += 1;
  return dbInternal.user.create({ data: { email: `rechte-${n}@example.com`, passwordHash: hash, role, orgId, ...data } });
}
const hash = hashPassword("nur-fuer-den-test-1");
const tokenOf = (u: { id: string; passwordChangedAt: Date | null; sessionVersion: number }) => createSessionToken(u.id, u.passwordChangedAt?.getTime() ?? null, u.sessionVersion);

function request(token: string | null, method: string, path: string, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: { host: "localhost", "sec-fetch-site": "same-origin", ...(token ? { cookie: `oig_session=${token}` } : {}), ...headers },
  });
}
/** Durchgelassen oder abgelehnt, mit dem Ziel einer Umleitung. */
async function ask(token: string | null, method: string, path: string, headers: Record<string, string> = {}): Promise<string> {
  const res = await proxy(request(token, method, path, headers));
  if (res.headers.get("x-middleware-next") === "1") return "ok";
  const to = res.headers.get("location");
  return to ? `${res.status} ${new URL(to).pathname}` : String(res.status);
}
const action = (token: string | null, path: string, id: string, extra: Record<string, string> = {}) => ask(token, "POST", path, { "next-action": id, ...extra });

const tokens = {} as Record<Role, string>;

beforeAll(async () => {
  const base = { addressLine1: "Weg 1", postalCode: "10115", city: "Berlin" };
  orgId = (await dbInternal.organization.create({ data: { legalName: "Muster GmbH", createdAt: new Date("2020-01-01"), ...base } })).id;
  otherOrgId = (await dbInternal.organization.create({ data: { legalName: "Zweite Muster GmbH", createdAt: new Date("2021-01-01"), ...base } })).id;
  for (const role of ["INHABER", "MITARBEIT", "STEUERBUERO"] as const) tokens[role] = await tokenOf(await user(role));
});

beforeEach(() => {
  req.headers = new Headers();
  req.cookie = undefined;
});

const NO = "307 /kein-zugriff";

describe("je Rolle und Eingangsart", () => {
  // [Methode, Pfad, Inhaber, Mitarbeit, Steuerbüro]
  it.each([
    ["GET", "/", "ok", "ok", "ok"],
    ["GET", "/rechnungen", "ok", "ok", "ok"],
    ["GET", "/rechnungen/abc?liste=1", "ok", "ok", "ok"],
    ["GET", "/rechnungen/neu", "ok", "ok", NO],
    ["GET", "/buchhaltung/journal", "ok", "ok", "ok"],
    ["GET", "/buchhaltung/datev", "ok", "ok", "ok"],
    ["GET", "/buchhaltung/handbuchung", "ok", "ok", NO],
    ["GET", "/emails/abc", "ok", "ok", NO],
    ["GET", "/einstellungen/konto", "ok", "ok", "ok"],
    ["GET", "/einstellungen/tags", "ok", "ok", NO],
    ["GET", "/einstellungen", "ok", "307 /einstellungen/konto", "307 /einstellungen/konto"],
    ["GET", "/einstellungen/benutzer", "ok", NO, NO],
    ["GET", "/einstellungen/api", "ok", NO, NO],
    ["GET", "/einstellungen/webhooks", "ok", NO, NO],
    ["GET", "/einstellungen/plugins/tesla", "ok", NO, NO],
    ["GET", "/seite/ohne/eintrag", "ok", NO, NO],
    // Downloads
    ["GET", "/api/invoices/abc/pdf", "ok", "ok", "ok"],
    ["GET", "/api/incoming-invoices/abc/file", "ok", "ok", "ok"],
    ["GET", "/api/datev/abc/file", "ok", "ok", "ok"],
    ["GET", "/api/datev/abc/receipts", "ok", "ok", "ok"],
    ["GET", "/buchhaltung/auswertungen/journal-export?jahr=2026", "ok", "ok", "ok"],
    ["GET", "/api/exports/rechnungen.csv", "ok", "ok", "ok"],
    ["GET", "/api/settings/audit/export", "ok", "403", "403"],
    // Geheimnisse
    ["GET", "/api/documents/abc/share-links/def/token", "ok", "ok", "403"],
    ["GET", "/api/api-keys", "ok", "403", "403"],
    ["GET", "/api/webhooks", "ok", "403", "403"],
    // Schreiben
    ["POST", "/api/invoices", "ok", "ok", "403"],
    ["POST", "/api/invoices/abc/finalize", "ok", "ok", "403"],
    ["POST", "/api/emails/send", "ok", "ok", "403"],
    ["DELETE", "/api/attachments/abc", "ok", "ok", "403"],
    ["POST", "/api/api-keys", "ok", "403", "403"],
    ["PUT", "/api/settings/print", "ok", "403", "403"],
    ["PATCH", "/api/webhooks/abc", "ok", "403", "403"],
    ["POST", "/api/route/ohne/eintrag", "ok", "403", "403"],
    // Schreibende GET-Route
    ["GET", "/api/plugins/oauth/callback?code=x&state=y", "ok", "403", "403"],
    // Eigenes Konto
    ["POST", "/api/account/totp/setup", "ok", "ok", "ok"],
    ["POST", "/api/auth/logout", "ok", "ok", "ok"],
  ])("%s %s", async (method, path, owner, work, read) => {
    expect([await ask(tokens.INHABER, method, path), await ask(tokens.MITARBEIT, method, path), await ask(tokens.STEUERBUERO, method, path)]).toEqual([owner, work, read]);
  });

  it.each([
    ["Rechnung festschreiben", FINALIZE, "ok", "ok", "403"],
    ["Stammdaten speichern", SAVE_ORG, "ok", "403", "403"],
    ["Benutzer einladen", INVITE, "ok", "403", "403"],
    ["Zaehler im Menue", COUNT, "ok", "ok", "ok"],
    ["neue Aktion ohne Einstufung", "src/app/actions/neu.ts#neuAction", "ok", "403", "403"],
    ["unbekannte Kennung", "4011223344", "ok", "403", "403"],
  ])("Server-Aktion: %s", async (_what, id, owner, work, read) => {
    expect([await action(tokens.INHABER, "/rechnungen", id), await action(tokens.MITARBEIT, "/rechnungen", id), await action(tokens.STEUERBUERO, "/rechnungen", id)]).toEqual([owner, work, read]);
  });

  it("die Ablehnung einer Aktion ist lesbarer Text, die einer Route JSON", async () => {
    const a = await proxy(request(tokens.STEUERBUERO, "POST", "/rechnungen", { "next-action": FINALIZE }));
    expect([a.status, a.headers.get("content-type")]).toEqual([403, "text/plain"]);
    expect(await a.text()).toContain("fehlt dir die Berechtigung");
    const r = await proxy(request(tokens.STEUERBUERO, "POST", "/api/invoices"));
    expect(((await r.json()) as { error: string }).error).toContain("fehlt dir die Berechtigung");
  });

  it("API-Dokumentation: jede gueltige Sitzung, aber keine beendete", async () => {
    const u = await user("MITARBEIT");
    const t = await tokenOf(u);
    const docs = () => requireSessionOrApiKey(new Request("http://localhost/api/docs", { headers: { cookie: `oig_session=${t}` } }));
    expect(await docs()).toBe(true);
    await dbInternal.user.update({ where: { id: u.id }, data: { blockedAt: new Date() } });
    expect(await docs()).toBe(false);
  });

  it("API v1 nimmt keine Sitzung an: der Proxy reicht nur durch, ohne API-Schluessel antwortet die Route 401", async () => {
    const { GET } = await import("@/app/api/v1/Invoice/route");
    const res = await GET(new Request("http://localhost/api/v1/Invoice", { headers: { cookie: `oig_session=${tokens.INHABER}` } }) as never, { params: Promise.resolve({}) } as never);
    expect(res.status).toBe(401);
  });
});

describe("Umgehungsversuche", () => {
  it("eine erlaubte Aktion oeffnet keine verbotene Route und keine verbotene Seite", async () => {
    // Die Route ignoriert die Kopfzeile und wuerde sonst ausgefuehrt.
    expect(await action(tokens.MITARBEIT, "/api/api-keys", FINALIZE)).toBe("403");
    expect(await action(tokens.STEUERBUERO, "/api/invoices", COUNT)).toBe("403");
    // Next.js liefert mit dem Ergebnis der Aktion die Seite hinter dem Pfad aus.
    expect(await action(tokens.MITARBEIT, "/einstellungen/api", FINALIZE)).toBe("403");
    // Interne Weitergabe von Next.js gibt die Seite nicht aus; eine Route bleibt trotzdem zu.
    expect(await action(tokens.MITARBEIT, "/einstellungen/api", FINALIZE, { "x-action-forwarded": "1" })).toBe("ok");
    expect(await action(tokens.MITARBEIT, "/api/api-keys", FINALIZE, { "x-action-forwarded": "1" })).toBe("403");
  });

  it("Aktionen laufen auch ueber oeffentliche Pfade nur mit Rechten", async () => {
    for (const path of ["/", "/login", "/angebot/abc", "/setup"]) {
      expect(await action(tokens.STEUERBUERO, path, FINALIZE), path).toBe("403");
      expect(await action(null, path, FINALIZE), path).toBe("401");
      expect(await action(null, path, "4011223344"), path).toBe("401");
    }
    expect(await action(null, "/angebot/abc", OFFER)).toBe("ok");
    expect(await action(tokens.STEUERBUERO, "/angebot/abc", OFFER)).toBe("ok");
  });

  it("Formular ohne JavaScript (multipart ohne Kennung im Kopf) ist fuer alle ausser Inhaber gesperrt", async () => {
    const form = { "content-type": "multipart/form-data; boundary=x" };
    expect(await ask(tokens.INHABER, "POST", "/rechnungen", form)).toBe("ok");
    expect(await ask(tokens.MITARBEIT, "POST", "/rechnungen", form)).toBe("403");
    expect(await ask(tokens.STEUERBUERO, "POST", "/angebot/abc", form)).toBe("403");
  });

  it("kein Pfad kommt am Proxy vorbei, auch nicht mit Bildendung oder unter /_next", () => {
    const hits = (url: string, headers: Record<string, string> = {}) => unstable_doesMiddlewareMatch({ config, nextConfig: {}, url, headers });
    for (const p of ["/kunden/x.png", "/api/webhooks/x.svg", "/einstellungen/benutzer", "/", "/api/v1/Invoice", "/icons/app-180.png"]) expect(hits(p), p).toBe(true);
    expect(hits("/_next/static/chunks/a.js")).toBe(false);
    for (const p of ["/_next/static/x", "/favicon.ico", "/_next/image"]) {
      expect(hits(p, { "next-action": "x" }), p).toBe(true);
      expect(hits(p, { "content-type": "multipart/form-data; boundary=x" }), p).toBe(true);
    }
  });

  it("Bilder aus public/ brauchen keine Anmeldung, eine Seite mit Bildendung schon", async () => {
    expect(await ask(null, "GET", "/icons/app-180.png")).toBe("ok");
    expect(await ask(null, "GET", "/layouts/modern.svg")).toBe("ok");
    expect(await ask(null, "GET", "/kunden/x.png")).toBe("307 /login");
    expect(await ask(tokens.STEUERBUERO, "DELETE", "/api/attachments/x.png")).toBe("403");
    expect(await ask(null, "POST", "/icons/app-180.png", { "next-action": FINALIZE })).toBe("307 /login");
  });

  it("zweite Pruefung in der Aktion selbst, falls eine Anfrage den Proxy umgeht", async () => {
    req.headers = new Headers({ "next-action": FINALIZE });
    req.cookie = tokens.STEUERBUERO;
    await expect(requireSessionActor()).rejects.toBeInstanceOf(AccessDeniedError);
    req.headers = new Headers({ "next-action": "src/app/actions/neu.ts#neuAction" });
    req.cookie = tokens.MITARBEIT;
    await expect(requireSessionActor()).rejects.toBeInstanceOf(AccessDeniedError);
    req.headers = new Headers({ "next-action": FINALIZE });
    expect(await requireSessionActor()).toBe((await viewerFromToken(tokens.MITARBEIT))!.id);
  });
});

describe("sofortige Wirkung", () => {
  const both = async (t: string) => [await ask(t, "GET", "/rechnungen"), await ask(t, "GET", "/api/invoices/abc/pdf")];
  const OUT = ["307 /login", "401"];

  it("Sperre beendet die Sitzung, Entsperren belebt sie nicht wieder", async () => {
    const u = await user("MITARBEIT");
    const t = await tokenOf(u);
    expect(await both(t)).toEqual(["ok", "ok"]);
    await dbInternal.user.update({ where: { id: u.id }, data: { blockedAt: new Date(), sessionVersion: { increment: 1 } } });
    expect(await both(t)).toEqual(OUT);
    await dbInternal.user.update({ where: { id: u.id }, data: { blockedAt: null, sessionVersion: { increment: 1 } } });
    expect(await both(t)).toEqual(OUT);
  });

  it("die Rolle kommt aus der Datenbank, nicht aus dem Token", async () => {
    const u = await user("INHABER");
    const t = await tokenOf(u);
    expect(await ask(t, "POST", "/api/api-keys")).toBe("ok");
    await dbInternal.user.update({ where: { id: u.id }, data: { role: "STEUERBUERO" } });
    expect(await ask(t, "POST", "/api/api-keys")).toBe("403");
  });

  it("Ablaufdatum: davor ja, ab dem Zeitpunkt nein", async () => {
    const end = new Date("2027-01-01T00:00:00Z");
    const t = await tokenOf(await user("STEUERBUERO", { accessExpiresAt: end }));
    expect(await viewerFromToken(t, new Date(end.getTime() - 1))).not.toBeNull();
    expect(await viewerFromToken(t, end)).toBeNull();
  });

  it("geloeschtes Konto und unbekannte Rolle haben keine Rechte", async () => {
    const gone = await user("INHABER");
    const t = await tokenOf(gone);
    await dbInternal.user.delete({ where: { id: gone.id } });
    expect(await both(t)).toEqual(OUT);
    expect(await both(await tokenOf(await user("ADMIN")))).toEqual(OUT);
  });

  it("neues Konto ohne Angabe hat die wenigsten Rechte", async () => {
    n += 1;
    const u = await dbInternal.user.create({ data: { email: `rechte-${n}@example.com`, passwordHash: hash } });
    expect(u.role).toBe("STEUERBUERO");
  });

  it("Mandantentrennung: ein Konto eines anderen Unternehmens hat hier keine Sitzung", async () => {
    expect(await both(await tokenOf(await user("INHABER", { orgId: otherOrgId })))).toEqual(OUT);
    // Konto aus der Einrichtung, bevor es das Unternehmen gab.
    expect(await both(await tokenOf(await user("INHABER", { orgId: null })))).toEqual(["ok", "ok"]);
  });

  it("2FA verlangt: bis zur Einrichtung nur das eigene Konto", async () => {
    const u = await user("MITARBEIT", { totpRequired: true });
    const t = await tokenOf(u);
    expect(await ask(t, "GET", "/")).toBe("307 /einstellungen/konto");
    expect(await ask(t, "GET", "/rechnungen")).toBe("307 /einstellungen/konto");
    expect(await ask(t, "POST", "/api/invoices")).toBe("403");
    expect(await action(t, "/einstellungen/konto", FINALIZE)).toBe("403");
    expect(await ask(t, "GET", "/einstellungen/konto?pflicht=2fa")).toBe("ok");
    expect(await ask(t, "POST", "/api/account/totp/setup")).toBe("ok");
    await dbInternal.user.update({ where: { id: u.id }, data: { totpEnabledAt: new Date() } });
    expect(await ask(t, "GET", "/rechnungen")).toBe("ok");
  });
});
