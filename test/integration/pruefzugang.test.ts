/** Pruefzugang mit echter Datenbank: Einladung, Anmeldung, Zeitgrenze am Proxy je Belegart, Protokoll, interne Notizen. Fiktive Daten. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { dbInternal } from "@/lib/db";

process.env.AUTH_SECRET ??= "test-secret-pruefzugang-000000000001";

vi.mock("@/lib/auth/action-names", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/action-names")>()),
  resolveActionName: (id: string) => (id.includes("#") ? { file: id.split("#")[0], name: id.split("#")[1] } : null),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { proxy } from "@/proxy";
import { auditorViewLabels } from "@/domain/audit/auditor-view-label";
import { listAuditorViews } from "@/domain/audit/auditor-log";
import { acceptInvitation, listInvitations } from "@/domain/auth/invitations";
import { openSession } from "@/domain/auth/sessions";
import { listUsers, setUserBlocked } from "@/domain/auth/users";
import { userHistory } from "@/domain/user-access/history";
import { inviteMember, updateMember } from "@/domain/user-access/rights";
import { taskWhere } from "@/domain/user-access/visible";
import { rightsFor, accessViewerFromToken, withoutInternal } from "@/lib/auth/viewer-access";
import { rightsOf } from "@/lib/auth/areas";
import { sessionTokenFor } from "../helpers/session";

const PW = "ein-gutes-passwort";
const Y = 2472;
const FAR = `${Y + 5}-12-31`;
const NO = "307 /kein-zugriff";
const day = (year: number, m = 3, d = 10) => new Date(Date.UTC(year, m - 1, d, 10));
let orgId: string;
let owner: string;
let auditor: { id: string; token: string };
const ids: Record<string, { inside: string; outside: string }> = {};

async function token(id: string) {
  const u = await dbInternal.user.findUniqueOrThrow({ where: { id } });
  return sessionTokenFor(id, u.passwordChangedAt?.getTime() ?? null, u.sessionVersion);
}
async function ask(t: string, method: string, path: string, headers: Record<string, string> = {}): Promise<string> {
  const res = await proxy(new NextRequest(`http://localhost${path}`, { method, headers: { host: "localhost", "sec-fetch-site": "same-origin", cookie: `oig_session=${t}`, ...headers } }));
  if (res.headers.get("x-middleware-next") === "1") return "ok";
  const to = res.headers.get("location");
  return to ? `${res.status} ${new URL(to).pathname}${new URL(to).search}` : String(res.status);
}
const get = (path: string, headers?: Record<string, string>) => ask(auditor.token, "GET", path, headers);

beforeAll(async () => {
  const org = await dbInternal.organization.create({ data: { legalName: "Prüf GmbH", createdAt: new Date("2018-01-01"), addressLine1: "Weg 1", postalCode: "10115", city: "Berlin" } });
  orgId = org.id;
  owner = (await dbInternal.user.create({ data: { email: "chef-pruef@example.com", passwordHash: "x", role: "INHABER", orgId } })).id;
  const customerId = (await dbInternal.customer.create({ data: { orgId, name: "Muster Kunde", addressLine1: "Weg 2", postalCode: "10115", city: "Berlin" } })).id;
  const pair = async (kind: string, make: (year: number) => Promise<{ id: string }>) => {
    ids[kind] = { inside: (await make(Y)).id, outside: (await make(Y - 1)).id };
  };
  await pair("invoice", (y) => dbInternal.invoice.create({ data: { orgId, customerId, issueDate: day(y), number: `RE-${y}-1`, internalNotes: "nur intern" } }));
  await pair("quote", (y) => dbInternal.quote.create({ data: { orgId, customerId, issueDate: day(y), number: `AN-${y}-1` } }));
  await pair("delivery", (y) => dbInternal.deliveryNote.create({ data: { orgId, customerId, issueDate: day(y), number: `LS-${y}-1` } }));
  await pair("attachment", (y) =>
    dbInternal.documentAttachment.create({ data: { orgId, docType: "INVOICE", docId: y === Y ? ids.invoice!.inside : ids.invoice!.outside, filename: "plan.pdf", mime: "application/pdf", uploadedBy: "test", sizeBytes: 1, sha256: `${y}`, storagePath: `x/${y}` } }),
  );
  await pair("incoming", (y) =>
    dbInternal.incomingInvoice.create({ data: { orgId, receivedAt: day(y), channel: "UPLOAD", originalFileName: "r.pdf", originalMime: "application/pdf", originalSize: 1, originalSha256: `${y}-e`, originalPath: `x/${y}`, kind: "OTHER", number: `ER-${y}`, createdBy: "test" } }),
  );
  const contactFile = await dbInternal.documentAttachment.create({ data: { orgId, docType: "CUSTOMER", docId: customerId, filename: "a.pdf", mime: "application/pdf", uploadedBy: "test", sizeBytes: 1, sha256: "k", storagePath: "x/k" } });
  ids.contact = { inside: contactFile.id, outside: contactFile.id };

  const inv = await inviteMember(orgId, { email: "Pruefer@Example.com", role: "PRUEFUNG", accessUntil: FAR, auditFromYear: Y, auditToYear: Y + 1 }, owner);
  expect((await listInvitations(orgId))[0]).toMatchObject({ role: "PRUEFUNG", auditFromYear: Y, auditToYear: Y + 1, accessUntil: FAR });
  expect(await acceptInvitation({ token: inv.token, newPassword: PW, newPasswordRepeat: PW }, { ip: "10.9.9.1" })).toEqual({ status: "ok" });
  const user = (await listUsers(orgId)).find((u) => u.email === "pruefer@example.com")!;
  expect(user).toMatchObject({ role: "PRUEFUNG", auditFromYear: Y, auditToYear: Y + 1, accessUntil: FAR });
  auditor = { id: user.id, token: await token(user.id) };
});

describe("am Proxy", () => {
  it("Startseite ist die Seite der Prüfung", async () => {
    expect(await get("/")).toBe("307 /pruefung");
    expect(await get("/pruefung")).toBe("ok");
    expect(await get("/einstellungen")).toBe("307 /einstellungen/konto");
  });

  it("Listen und Auswertungen werden auf die Jahre umgeleitet", async () => {
    expect(await get("/rechnungen")).toBe(`307 /rechnungen?from=${Y}-01-01&to=${Y + 1}-12-31`);
    expect(await get(`/rechnungen?from=${Y}-01-01&to=${Y + 1}-12-31`)).toBe("ok");
    expect(await get(`/buchhaltung/journal?year=${Y - 1}`)).toBe(`307 /buchhaltung/journal?year=${Y}`);
    expect(await get(`/api/exports/rechnungen.csv?from=${Y - 3}-01-01&to=${Y}-12-31`)).toBe(`307 /api/exports/rechnungen.csv?from=${Y}-01-01&to=${Y}-12-31`);
  });

  it("ein Beleg aus einem anderen Jahr ist gesperrt, je Belegart", async () => {
    const paths: [string, (id: string) => string, string][] = [
      ["invoice", (id) => `/rechnungen/${id}`, NO], ["invoice", (id) => `/api/invoices/${id}/pdf`, "403"], ["quote", (id) => `/dokumente/${id}`, NO], ["delivery", (id) => `/lieferscheine/${id}`, NO],
      ["incoming", (id) => `/eingang/${id}`, NO], ["incoming", (id) => `/api/incoming-invoices/${id}/file`, "403"], ["attachment", (id) => `/api/attachments/${id}`, "403"],
    ];
    for (const [kind, path, denied] of paths) {
      expect(await get(path(ids[kind]!.inside)), `${kind} im Zeitraum`).toBe("ok");
      expect(await get(path(ids[kind]!.outside)), `${kind} davor`).toBe(denied);
    }
    expect(await get(`/api/attachments/${ids.contact!.inside}`)).toBe("403");
  });

  it("nichts schreiben: Aktionen und Routen antworten 403, auch von einer erlaubten Seite aus", async () => {
    for (const a of ["invoices.ts#finalizeAction", "users.ts#inviteUserAction", "audit-package.ts#startAuditPackageAction", "masterdata.ts#saveOrganization", "accounting.ts#loadClarifyCountAction"]) expect(await ask(auditor.token, "POST", "/pruefung", { "next-action": `src/app/actions/${a}` }), a).toBe("403");
    for (const p of ["/api/invoices", "/api/incoming-invoices", "/api/api-keys"]) expect(await ask(auditor.token, "POST", p), p).toBe("403");
    expect(await get("/api/search?q=muster")).toBe("403");
  });

  it("ohne Jahre, nach Ablauf und nach dem Beenden gibt es keine Sitzung", async () => {
    const make = async (data: object) => token((await dbInternal.user.create({ data: { email: `p-${Math.random()}@example.com`, passwordHash: "x", role: "PRUEFUNG", orgId, ...data } })).id);
    expect(await accessViewerFromToken(await make({}))).toBeNull();
    expect(await accessViewerFromToken(await make({ auditFromYear: Y, auditToYear: Y, accessExpiresAt: new Date("2020-01-01") }))).toBeNull();
    const t = await make({ auditFromYear: Y, auditToYear: Y });
    const viewer = await accessViewerFromToken(t);
    expect(viewer?.auditYears).toEqual({ from: Y, to: Y });
    await setUserBlocked(orgId, viewer!.id, true, owner);
    expect(await accessViewerFromToken(t)).toBeNull();
  });

  it("andere Rollen bleiben ohne Zeitgrenze", async () => {
    const office = await dbInternal.user.create({ data: { email: "buero-pruef@example.com", passwordHash: "x", role: "STEUERBUERO", orgId } });
    const t = await token(office.id);
    expect(await ask(t, "GET", "/rechnungen")).toBe("ok");
    expect(await ask(t, "GET", `/rechnungen/${ids.invoice!.outside}`)).toBe("ok");
    expect(await ask(t, "GET", "/pruefung")).toBe(NO);
    expect((await listAuditorViews(orgId, office.id)).total).toBe(0);
  });
});

describe("Protokoll", () => {
  it("jede geöffnete Seite steht da, Vorladen und Umleitungen nicht", async () => {
    const before = (await listAuditorViews(orgId, auditor.id)).total;
    await get(`/rechnungen/${ids.invoice!.inside}`);
    await get(`/buchhaltung/journal?year=${Y}`);
    await get("/buchhaltung/journal");
    await get(`/rechnungen/${ids.quote!.inside}`, { "next-router-prefetch": "1" });
    const { rows, total } = await listAuditorViews(orgId, auditor.id, 2);
    expect(total - before).toBe(2);
    expect((await auditorViewLabels(orgId, rows.map((r) => r.path))).sort()).toEqual([`Journal, ${Y}`, `Rechnung RE-${Y}-1`]);
    const events = (await userHistory(orgId, auditor.id)).events.map((e) => e.did);
    expect(events).toContain(`angesehen: Rechnung RE-${Y}-1`);
  });

  it("Beschriftungen: Dateien, Tabellen, Zeitraum, Unbekanntes", async () => {
    expect(
      await auditorViewLabels(orgId, [`/api/invoices/${ids.invoice!.inside}/pdf`, `/buchhaltung/auswertungen/salden/csv?year=${Y}`, `/rechnungen?from=${Y}-01-01&to=${Y + 1}-12-31`, `/eingang/${ids.incoming!.inside}`, "/pruefung", "/unbekannt"]),
    ).toEqual([`Rechnung RE-${Y}-1 (Datei)`, `Summen und Salden als Tabelle, ${Y}`, `Rechnungen, ${Y} bis ${Y + 1}`, `Beleg ER-${Y}`, "Startseite der Prüfung", "/unbekannt"]);
  });

  it("jede Anmeldung steht im verketteten Änderungsprotokoll, bei anderen Rollen nicht", async () => {
    const count = (id: string) => dbInternal.changeLog.count({ where: { orgId, entity: "USER", entityId: id, action: "AUDITOR_LOGIN" } });
    await openSession(auditor.id, { method: "PASSWORT", device: "Firefox auf Windows", ip: "10.0.0.9" });
    await openSession(owner, { method: "PASSWORT", device: "Firefox auf Windows", ip: "10.0.0.9" });
    expect([await count(auditor.id), await count(owner)]).toEqual([1, 0]);
  });

  it("geänderte Jahre stehen im Protokoll und beenden offene Sitzungen", async () => {
    const t = await token(auditor.id);
    await updateMember(orgId, auditor.id, { role: "PRUEFUNG", accessUntil: FAR, auditFromYear: Y, auditToYear: Y }, owner);
    expect(await accessViewerFromToken(t)).toBeNull();
    const row = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId, entityId: auditor.id, action: "UPDATE_ACCESS" }, orderBy: { id: "desc" } });
    expect(JSON.parse(row.diffJson)).toMatchObject({ auditYears: { from: `${Y}-${Y + 1}`, to: `${Y}-${Y}` } });
    // Zurueck zu einer anderen Rolle: die Jahre fallen weg.
    await updateMember(orgId, auditor.id, { role: "STEUERBUERO" }, owner);
    expect(await dbInternal.user.findUniqueOrThrow({ where: { id: auditor.id }, select: { role: true, auditFromYear: true, auditToYear: true } })).toEqual({ role: "STEUERBUERO", auditFromYear: null, auditToYear: null });
  });
});

describe("interne Notizen", () => {
  it("fehlen beim Prüfzugang, sonst bleiben sie", async () => {
    const row = { number: "RE-1", internalNotes: "nur intern" as string | null };
    expect(withoutInternal(rightsFor("PRUEFUNG"), row, "internalNotes")).toEqual({ number: "RE-1", internalNotes: null });
    expect(withoutInternal(rightsFor("STEUERBUERO"), row, "internalNotes")).toBe(row);
    await dbInternal.userTask.create({ data: { orgId, title: "Nachfassen", createdBy: owner } });
    expect(await dbInternal.userTask.count({ where: { orgId, AND: [taskWhere(rightsFor("PRUEFUNG"))] } })).toBe(0);
    expect(await dbInternal.userTask.count({ where: { orgId, AND: [taskWhere(rightsFor({ role: "INDIVIDUELL", rights: rightsOf("READ") }))] } })).toBe(1);
  });
});
