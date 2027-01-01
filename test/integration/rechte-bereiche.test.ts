/**
 * Rechte je Bereich mit echter Datenbank: eigene Auswahl und "Nur Zeiten" am Proxy, Querzugriffe (Suche, Meldungen, Aufgaben,
 * Anhaenge, Kundenseite), Speichern und Einladen, Verlauf je Person.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { dbInternal } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { NO_RIGHTS, rightsOf, type AreaRights } from "@/lib/auth/areas";

process.env.AUTH_SECRET ??= "test-secret-rechte-bereiche-00000001";

vi.mock("@/lib/auth/action-names", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/action-names")>()),
  resolveActionName: (id: string) => (id.includes("#") ? { file: id.split("#")[0], name: id.split("#")[1] } : null),
}));
const req = vi.hoisted(() => ({ headers: new Headers(), cookie: undefined as string | undefined }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => req.headers,
  cookies: async () => ({ get: () => (req.cookie === undefined ? undefined : { value: req.cookie }) }),
}));

import { proxy } from "@/proxy";
import { completeTaskAction, deleteTaskAction, saveTaskAction } from "@/app/actions/task";
import { GET as searchRoute } from "@/app/api/search/route";
import { GET as notificationsRoute } from "@/app/api/notifications/route";
import { GET as attachmentRoute } from "@/app/api/attachments/[id]/route";
import { acceptInvitation, listInvitations } from "@/domain/auth/invitations";
import { removeUser } from "@/domain/auth/users";
import { customerOverview } from "@/domain/customer/overview";
import { openTasks, openTasksFor } from "@/domain/task/tasks";
import { userHistory } from "@/domain/user-access/history";
import { inviteMember, loadStoredRights, updateMember } from "@/domain/user-access/rights";
import { notificationWhere, taskWhere } from "@/domain/user-access/visible";
import { FORBIDDEN_MESSAGE } from "@/lib/auth/gate";
import { accessViewerFromToken, rightsFor } from "@/lib/auth/viewer-access";
import { sessionTokenFor } from "../helpers/session";

const PW = "ein-gutes-passwort";
const hash = hashPassword(PW);
const NO = "307 /kein-zugriff";
let orgId: string;
let owner: string;
let customerId: string;
let n = 0;

async function account(role: string, rights?: AreaRights) {
  n += 1;
  const email = `bereich-${n}@example.com`;
  const u = await dbInternal.user.create({ data: { email, passwordHash: hash, role, orgId } });
  if (rights) await dbInternal.userAccess.create({ data: { orgId, email, rightsJson: JSON.stringify(rights), updatedBy: "test" } });
  return { id: u.id, email, token: await sessionTokenFor(u.id, u.passwordChangedAt?.getTime() ?? null, u.sessionVersion) };
}

async function ask(token: string, method: string, path: string, headers: Record<string, string> = {}): Promise<string> {
  const res = await proxy(new NextRequest(`http://localhost${path}`, { method, headers: { host: "localhost", "sec-fetch-site": "same-origin", cookie: `oig_session=${token}`, ...headers } }));
  if (res.headers.get("x-middleware-next") === "1") return "ok";
  const to = res.headers.get("location");
  return to ? `${res.status} ${new URL(to).pathname}` : String(res.status);
}
const action = (token: string, id: string, path = "/") => ask(token, "POST", path, { "next-action": `src/app/actions/${id}` });

beforeAll(async () => {
  const org = await dbInternal.organization.create({ data: { legalName: "Muster GmbH", createdAt: new Date("2019-01-01"), addressLine1: "Weg 1", postalCode: "10115", city: "Berlin" } });
  orgId = org.id;
  owner = (await account("INHABER")).id;
  customerId = (await dbInternal.customer.create({ data: { orgId, name: "Muster Kunde", addressLine1: "Weg 2", postalCode: "10115", city: "Berlin" } })).id;
  await dbInternal.product.create({ data: { orgId, name: "Muster Produkt", netPriceCents: 1000 } });
  const quote = await dbInternal.quote.create({ data: { orgId, customerId, kind: "ANGEBOT", status: "DRAFT", number: "AN-Muster-1" } });
  const notice = (type: string, entityId = "x") => dbInternal.notification.create({ data: { orgId, type, title: type, dedupeKey: `${type}-${entityId}`, entityId } });
  const task = (title: string, link = {}) => dbInternal.userTask.create({ data: { orgId, title, createdBy: owner, ...link } });
  await task("Frei");
  const secret = await task("Angebot nachfassen", { quoteId: quote.id });
  await task("Kunde anrufen", { customerId });
  for (const t of ["INVOICE_OVERDUE", "INCOMING_DUE", "BANK_FETCH_ERROR", "VAT_RETURN_DUE", "VON_MORGEN"]) await notice(t);
  await notice("TASK_DUE", secret.id);
  await notice("TASK_DUE", "ohne-bezug");
});

beforeEach(() => {
  req.headers = new Headers();
  req.cookie = undefined;
});

describe("am Proxy", () => {
  it("Nur Zeiten: Projekte und Startseite, sonst nichts", async () => {
    const { token } = await account("ZEITEN");
    for (const p of ["/", "/zeiten", "/aufgaben", "/benachrichtigungen", "/einstellungen/konto"]) expect(await ask(token, "GET", p), p).toBe("ok");
    for (const p of ["/rechnungen", "/kunden", "/produkte", "/eingang", "/bankabgleich", "/buchhaltung", "/buchhaltung/uebersicht", "/emails/abc", "/einstellungen/nummernkreise", "/einstellungen/benutzer", "/mahnwesen"]) expect(await ask(token, "GET", p), p).toBe(NO);
    for (const p of ["/api/invoices/abc/pdf", "/api/incoming-invoices/abc/file", "/api/customers", "/api/exports/rechnungen.csv", "/api/exports/kunden.csv", "/api/datev/abc/file", "/api/documents/abc/share-links/def/token"]) expect(await ask(token, "GET", p), p).toBe("403");
    expect(await action(token, "time.ts#saveTimeAction", "/zeiten")).toBe("ok");
    expect(await action(token, "time.ts#billTimesAction")).toBe("403");
    expect(await action(token, "invoices.ts#finalizeAction")).toBe("403");
  });

  it("ansehen heisst nicht bearbeiten, und jeder Bereich gilt fuer sich", async () => {
    const { token } = await account("INDIVIDUELL", rightsOf("NONE", { KUNDEN: "READ", BELEGE: "WRITE", EINSTELLUNGEN: "READ" }));
    expect([await ask(token, "GET", "/kunden"), await ask(token, "GET", "/kunden/neu"), await ask(token, "GET", "/api/exports/kunden.csv"), await action(token, "customer-notes.ts#addCustomerNoteAction")]).toEqual(["ok", NO, "ok", "403"]);
    expect([await ask(token, "GET", "/eingang"), await ask(token, "POST", "/api/incoming-invoices"), await ask(token, "GET", "/bankabgleich")]).toEqual(["ok", "ok", NO]);
    // Umsatz des Kunden braucht beide Bereiche.
    expect(await ask(token, "GET", "/api/customers/abc/overview")).toBe("403");
    expect([await ask(token, "GET", "/einstellungen"), await action(token, "masterdata.ts#saveOrganization"), await ask(token, "PUT", "/api/settings/print")]).toEqual(["ok", "403", "403"]);
  });

  it("auch mit allen Bereichen kommt niemand an Benutzer, API und Zugangsdaten", async () => {
    const { token } = await account("INDIVIDUELL", rightsOf("WRITE"));
    expect([await ask(token, "GET", "/rechnungen"), await action(token, "masterdata.ts#saveOrganization")]).toEqual(["ok", "ok"]);
    for (const p of ["/einstellungen/benutzer", "/einstellungen/benutzer/abc", "/einstellungen/api", "/einstellungen/email", "/einstellungen/plugins", "/einstellungen/kontoabruf", "/einstellungen/online-zahlung", "/seite/ohne/eintrag"]) expect(await ask(token, "GET", p), p).toBe(NO);
    expect([await action(token, "users.ts#updateUserAction"), await ask(token, "POST", "/api/api-keys"), await action(token, "neu.ts#neuAction")]).toEqual(["403", "403", "403"]);
  });

  it("fehlende oder kaputte Rechte heissen kein Zugriff, eine Aenderung wirkt in der laufenden Sitzung", async () => {
    const a = await account("INDIVIDUELL");
    expect([await ask(a.token, "GET", "/"), await ask(a.token, "GET", "/rechnungen")]).toEqual([NO, NO]);
    await dbInternal.userAccess.create({ data: { orgId, email: a.email, rightsJson: JSON.stringify({ RECHNUNGEN: "READ" }), updatedBy: "test" } });
    expect(await ask(a.token, "GET", "/rechnungen")).toBe("ok");
    await dbInternal.userAccess.update({ where: { orgId_email: { orgId, email: a.email } }, data: { rightsJson: "{kaputt" } });
    expect(await ask(a.token, "GET", "/rechnungen")).toBe(NO);
  });

  it("eine uebrig gebliebene Auswahl aendert an einer festen Rolle nichts", async () => {
    const { token } = await account("STEUERBUERO", rightsOf("WRITE"));
    expect([await ask(token, "GET", "/rechnungen"), await ask(token, "POST", "/api/invoices")]).toEqual(["ok", "403"]);
  });
});

describe("Querzugriffe", () => {
  const search = async () => ((await (await searchRoute(new Request("http://localhost/api/search?q=muster"))).json()) as { groups: { key: string; hits: unknown[] }[] }).groups.filter((g) => g.hits.length > 0).map((g) => g.key);

  it("die Suche zeigt nur Gruppen aus freigegebenen Bereichen", async () => {
    req.cookie = (await account("MITARBEIT")).token;
    expect((await search()).sort()).toEqual(["customers", "documents", "products"]);
    req.cookie = (await account("INDIVIDUELL", rightsOf("NONE", { RECHNUNGEN: "READ" }))).token;
    expect(await search()).toEqual(["documents"]);
    req.cookie = (await account("ZEITEN")).token;
    expect(await search()).toEqual([]);
    req.cookie = "kaputt";
    expect(await search().catch(() => [])).toEqual([]);
  });

  it("Meldungen: nur eigene Bereiche, Aufgaben nach ihrem Beleg, unbekannte Art bleibt verborgen", async () => {
    const types = async (rights: AreaRights) => {
      req.cookie = (await account("INDIVIDUELL", rights)).token;
      const res = await notificationsRoute(new Request("http://localhost/api/notifications"));
      const body = (await res.json()) as { notifications: { type: string; entityId: string }[]; unread?: number; unreadCount?: number };
      expect(body.unreadCount ?? body.unread ?? body.notifications.length).toBe(body.notifications.length);
      return body.notifications.map((x) => (x.type === "TASK_DUE" ? `TASK_DUE ${x.entityId === "ohne-bezug" ? "frei" : "Beleg"}` : x.type)).sort();
    };
    expect(await types(rightsOf("NONE", { PROJEKTE: "WRITE" }))).toEqual(["TASK_DUE frei"]);
    expect(await types(rightsOf("NONE", { BANK: "READ", RECHNUNGEN: "READ" }))).toEqual(["BANK_FETCH_ERROR", "INVOICE_OVERDUE", "TASK_DUE Beleg", "TASK_DUE frei"]);
    // Der Inhaber sieht alles, auch eine noch nicht eingeordnete Art.
    expect(await dbInternal.notification.count({ where: { AND: [{ orgId }, await notificationWhere(orgId, rightsFor("INHABER"))] } })).toBe(7);
  });

  it("Aufgaben zu einem Angebot oder Kunden sieht nur, wer den Bereich ansehen darf", async () => {
    const titles = async (rights: AreaRights | null) => (await openTasks(orgId, new Date(), 500, taskWhere(rightsFor(rights ? { role: "INDIVIDUELL", rights } : null)))).map((t) => t.title).sort();
    expect(await titles(rightsOf("NONE", { PROJEKTE: "WRITE" }))).toEqual(["Frei"]);
    expect(await titles(rightsOf("NONE", { KUNDEN: "READ" }))).toEqual(["Frei", "Kunde anrufen"]);
    expect(await titles(rightsOf("READ"))).toEqual(["Angebot nachfassen", "Frei", "Kunde anrufen"]);
  });

  it("Aufgaben eines Projekts sieht und aendert nur, wer Projekte darf, auch wenn sie am Kunden haengen", async () => {
    const project = await dbInternal.project.create({ data: { orgId, name: "Umbau", createdBy: owner } });
    const t = await dbInternal.userTask.create({ data: { orgId, title: "Umbau planen", createdBy: owner, customerId, projectId: project.id } });
    const notice = await dbInternal.notification.create({ data: { orgId, type: "TASK_DUE", title: "x", dedupeKey: `TASK_DUE-${t.id}`, entityId: t.id } });
    const may = (over: Partial<AreaRights>) => rightsFor({ role: "INDIVIDUELL", rights: rightsOf("NONE", over) });
    const sees = async (m: ReturnType<typeof may>) => [
      (await openTasks(orgId, new Date(), 500, taskWhere(m))).some((x) => x.id === t.id),
      (await openTasksFor(orgId, { type: "CUSTOMER", id: customerId }, taskWhere(m))).some((x) => x.id === t.id),
      (await dbInternal.notification.count({ where: { AND: [{ id: notice.id }, await notificationWhere(orgId, m)] } })) === 1,
    ];
    try {
      expect(await sees(may({ KUNDEN: "WRITE" }))).toEqual([false, false, false]);
      expect(await sees(may({ PROJEKTE: "READ" }))).toEqual([false, false, false]);
      expect(await sees(may({ KUNDEN: "READ", PROJEKTE: "READ" }))).toEqual([true, true, true]);

      req.cookie = (await account("INDIVIDUELL", rightsOf("NONE", { KUNDEN: "WRITE", PROJEKTE: "READ" }))).token;
      const denied = { ok: false, error: FORBIDDEN_MESSAGE };
      expect(await saveTaskAction({ title: "Anders" }, t.id)).toEqual(denied);
      expect(await completeTaskAction(t.id)).toEqual(denied);
      expect(await deleteTaskAction(t.id)).toEqual(denied);
      expect(await saveTaskAction({ title: "Neu", projectId: project.id })).toEqual(denied);
      expect(await saveTaskAction({ title: "Neu", linkType: "CUSTOMER", linkId: customerId })).toMatchObject({ ok: true });
      req.cookie = (await account("INDIVIDUELL", rightsOf("NONE", { KUNDEN: "WRITE", PROJEKTE: "WRITE" }))).token;
      expect(await saveTaskAction({ title: "Anders" }, t.id)).toMatchObject({ ok: true });
    } finally {
      await dbInternal.notification.delete({ where: { id: notice.id } });
      await dbInternal.userTask.deleteMany({ where: { orgId, title: { in: ["Umbau planen", "Anders", "Neu"] } } });
    }
  });

  it("ein Anhang an einer Rechnung ist ohne Rechnungen nicht abrufbar, eine Datei am Kunden ohne Kunden nicht", async () => {
    const file = (docType: string) => dbInternal.documentAttachment.create({ data: { orgId, docType, docId: "x", filename: "a.pdf", mime: "application/pdf", sizeBytes: 1, sha256: docType, storagePath: "gibt/es/nicht", uploadedBy: owner } });
    const [invoice, customer] = [await file("INVOICE"), await file("CUSTOMER")];
    const get = async (id: string) => (await attachmentRoute(new Request("http://localhost/x"), { params: Promise.resolve({ id }) })).status;
    vi.spyOn(console, "error").mockImplementation(() => {});
    req.cookie = (await account("INDIVIDUELL", rightsOf("NONE", { KUNDEN: "WRITE" }))).token;
    // 500: erlaubt, aber die Datei liegt im Test nicht auf der Platte.
    expect([await get(invoice.id), await get(customer.id)]).toEqual([403, 500]);
    req.cookie = (await account("INDIVIDUELL", rightsOf("NONE", { RECHNUNGEN: "WRITE" }))).token;
    expect([await get(invoice.id), await get(customer.id)]).toEqual([500, 403]);
  });

  it("die Kundenseite liest ohne Zugriff auf Rechnungen keine Belege", async () => {
    expect((await customerOverview(orgId, customerId)).quotes).toHaveLength(1);
    const closed = await customerOverview(orgId, customerId, new Date(), { withDocuments: false });
    expect([closed.quotes, closed.invoices, closed.kpis.totalRevenueCents, closed.customer.name]).toEqual([[], [], 0, "Muster Kunde"]);
  });
});

describe("Speichern und Einladen", () => {
  const mine = rightsOf("NONE", { BELEGE: "WRITE", BANK: "READ" });

  it("Einladung mit eigener Auswahl: gilt nach dem Annehmen von selbst", async () => {
    const inv = await inviteMember(orgId, { email: "Neu@Example.com", role: "INDIVIDUELL", rights: mine }, owner);
    expect(await acceptInvitation({ token: inv.token, newPassword: PW, newPasswordRepeat: PW }, { ip: "10.9.0.1" })).toEqual({ status: "ok" });
    const u = await dbInternal.user.findUniqueOrThrow({ where: { email: "neu@example.com" } });
    expect(u.role).toBe("INDIVIDUELL");
    expect(await loadStoredRights(u.id)).toEqual(mine);
    const viewer = await accessViewerFromToken(await sessionTokenFor(u.id, u.passwordChangedAt?.getTime() ?? null, u.sessionVersion));
    expect(viewer?.rights).toEqual(mine);
  });

  it("ohne einen einzigen Bereich geht es nicht, auch nicht mit unbekannter Stufe", async () => {
    const m = await account("MITARBEIT");
    await expect(updateMember(orgId, m.id, { role: "INDIVIDUELL", rights: NO_RIGHTS }, owner)).rejects.toThrow();
    await expect(updateMember(orgId, m.id, { role: "INDIVIDUELL" } as never, owner)).rejects.toThrow();
    await expect(updateMember(orgId, m.id, { role: "INDIVIDUELL", rights: { ...mine, BANK: "ALLES" } } as never, owner)).rejects.toThrow();
    await expect(inviteMember(orgId, { email: "leer@example.com", role: "INDIVIDUELL", rights: NO_RIGHTS }, owner)).rejects.toThrow();
    expect((await listInvitations(orgId)).map((i) => i.email)).not.toContain("leer@example.com");
    expect((await dbInternal.user.findUniqueOrThrow({ where: { id: m.id } })).role).toBe("MITARBEIT");
  });

  it("nur ein Inhaber vergibt Rechte, und nicht an sich selbst; fremde Firmen bleiben unberuehrt", async () => {
    const all = await account("INDIVIDUELL", rightsOf("WRITE"));
    const other = await account("MITARBEIT");
    await expect(updateMember(orgId, other.id, { role: "INDIVIDUELL", rights: rightsOf("WRITE") }, all.id)).rejects.toThrow("Nur der Inhaber");
    await expect(inviteMember(orgId, { email: "x1@example.com", role: "INDIVIDUELL", rights: mine }, all.id)).rejects.toThrow("Nur der Inhaber");
    await expect(updateMember(orgId, owner, { role: "INDIVIDUELL", rights: mine }, owner)).rejects.toThrow("anderer Inhaber");
    expect(await dbInternal.userAccess.count({ where: { orgId, email: other.email } })).toBe(0);
    const foreign = await dbInternal.organization.create({ data: { legalName: "Fremd GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin" } });
    const fu = await dbInternal.user.create({ data: { email: "fremd-b@example.com", passwordHash: hash, role: "MITARBEIT", orgId: foreign.id } });
    await expect(updateMember(orgId, fu.id, { role: "INDIVIDUELL", rights: mine }, owner)).rejects.toThrow("nicht gefunden");
    expect(await dbInternal.userAccess.count({ where: { email: "fremd-b@example.com" } })).toBe(0);
  });

  it("Aendern schreibt vorher und nachher ins Protokoll, ohne Aenderung keinen Eintrag", async () => {
    const m = await account("MITARBEIT");
    const entries = () => dbInternal.changeLog.findMany({ where: { orgId, entityId: m.id, action: "UPDATE_RIGHTS" } });
    await updateMember(orgId, m.id, { role: "INDIVIDUELL", rights: mine }, owner);
    await updateMember(orgId, m.id, { role: "INDIVIDUELL", rights: mine }, owner);
    expect(await entries()).toHaveLength(1);
    await updateMember(orgId, m.id, { role: "INDIVIDUELL", rights: { ...mine, BANK: "NONE" } }, owner);
    expect(JSON.parse((await entries())[1]!.diffJson)).toMatchObject({ rights: { from: { BANK: "READ" }, to: { BANK: "NONE" } } });
    await removeUser(orgId, m.id, owner);
  });
});

describe("Wer hat was getan", () => {
  it("beide Protokolle, ohne Doppelte, mit Ziel und Seiten", async () => {
    const m = await account("MITARBEIT");
    const at = (s: number) => new Date(Date.UTC(2026, 5, 1, 10, 0, s));
    const change = (i: number, entity: string, entityId: string, a: string) => dbInternal.changeLog.create({ data: { orgId, entity, entityId, action: a, actor: m.id, at: at(i), prevHash: `t${i}-${m.id}`, hash: `h${i}-${m.id}` } });
    await change(10, "CUSTOMER", customerId, "UPDATE");
    await change(20, "NEUE_ART", "x", "NEUE_AKTION");
    // Dieselbe Aenderung, zweimal festgehalten.
    await dbInternal.activityLog.create({ data: { orgId, entityType: "CUSTOMER", entityId: customerId, type: "UPDATED", actor: m.id, at: at(11) } });
    await dbInternal.activityLog.create({ data: { orgId, entityType: "CUSTOMER", entityId: customerId, type: "UPDATED", actor: owner, at: at(40) } });
    const all = await userHistory(orgId, m.id);
    expect(all.events.map((e) => [e.what, e.target, e.did, e.href])).toEqual([["Daten", null, "geändert", null], ["Kunde", "Muster Kunde", "geändert", `/kunden/${customerId}`]]);
    const first = await userHistory(orgId, m.id, { limit: 1 });
    expect([first.events.length, first.before]).toEqual([1, at(20).toISOString()]);
    expect((await userHistory(orgId, m.id, { limit: 1, before: new Date(first.before!) })).events.map((e) => e.target)).toEqual(["Muster Kunde"]);
    expect((await userHistory("andere-firma", m.id)).events).toEqual([]);
  });
});
