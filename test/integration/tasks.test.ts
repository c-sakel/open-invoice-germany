/**
 * Eigene Aufgaben: anlegen, aendern, verknuepfen, Wiederholung samt Ruecknahme, Meldung am Faelligkeitstag, Listen, REST-API,
 * jeweils mit Mandantentrennung. Testjahr 2697.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as listGet, POST as listPost } from "@/app/api/v1/Task/route";
import { DELETE as itemDelete, GET as itemGet, PATCH as itemPatch } from "@/app/api/v1/Task/[id]/route";
import { POST as completePost } from "@/app/api/v1/Task/[id]/complete/route";
import { POST as reopenPost } from "@/app/api/v1/Task/[id]/reopen/route";
import { createApiKey } from "@/domain/api-key/create";
import { NotFoundError } from "@/domain/errors";
import { runNotificationsJob } from "@/domain/notifications/job";
import { loadNotificationSettings, saveNotificationSettings } from "@/domain/notifications/settings";
import { checkTaskReminders, completeTask, deleteTask, doneTasks, getTask, openTasks, openTasksFor, reopenTask, saveTask, type TaskLink } from "@/domain/task/tasks";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { mkIncoming } from "../helpers/accounting-incoming";

const NOW = new Date("2697-03-10T10:00:00.000Z");
let orgId: string;
let otherOrg: string;
let links: Record<"customer" | "invoice" | "quote" | "receipt", TaskLink>;

const mkOrg = async (name: string) =>
  (await dbInternal.organization.create({ data: { legalName: name, addressLine1: "Musterweg 1", postalCode: "20095", city: "Hamburg", vatId: "DE123456789", taxNumber: "33/123/45678" } })).id;
const mkCustomer = async (org: string, name: string) =>
  (await dbInternal.customer.create({ data: { orgId: org, name, addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" } })).id;
const add = (title: string, over: Record<string, unknown> = {}, org = orgId) => saveTask(org, { title, ...over }, "test");
const seriesOf = async (title: string) => (await openTasks(orgId, NOW)).filter((t) => t.title === title);

beforeAll(async () => {
  orgId = await mkOrg("Aufgaben Muster GmbH");
  otherOrg = await mkOrg("Aufgaben Fremd GmbH");
  const customerId = await mkCustomer(orgId, "Muster Kunde AG");
  const invoice = await dbInternal.invoice.create({ data: { orgId, customerId, status: "DRAFT", issueDate: NOW, dueDate: NOW, netTotalCents: 0, taxTotalCents: 0, grossTotalCents: 0 } as never });
  const quote = await dbInternal.quote.create({ data: { orgId, customerId, kind: "ANGEBOT", status: "DRAFT", issueDate: NOW, netTotalCents: 0, taxTotalCents: 0, grossTotalCents: 0 } as never });
  links = {
    customer: { type: "CUSTOMER", id: customerId },
    invoice: { type: "INVOICE", id: invoice.id },
    quote: { type: "QUOTE", id: quote.id },
    receipt: { type: "RECEIPT", id: await mkIncoming(orgId, { issueDate: NOW, grossCents: 100 }) },
  };
});
beforeEach(() => resetRateLimits());

describe("Anlegen und Ändern", () => {
  it("Pflichtangaben, Teiländerung lässt den Rest stehen, null leert", async () => {
    await expect(add("   ")).rejects.toThrow(/was zu tun ist/);
    await expect(add("x", { dueOn: "2697-02-30" })).rejects.toThrow();
    await expect(add("x", { repeat: "MONTHLY" })).rejects.toThrow(/braucht die Aufgabe ein Datum/);
    const t = await add("  Heizung warten  ", { note: "Firma anrufen", dueOn: "2697-04-01" });
    expect(t).toMatchObject({ title: "Heizung warten", note: "Firma anrufen", dueOn: "2697-04-01", repeat: null, link: null, doneAt: null });
    expect(await saveTask(orgId, { title: "Heizung prüfen" }, "test", t.id)).toMatchObject({ title: "Heizung prüfen", note: "Firma anrufen", dueOn: "2697-04-01" });
    expect(await saveTask(orgId, { note: null, dueOn: null }, "test", t.id)).toMatchObject({ title: "Heizung prüfen", note: null, dueOn: null });
  });

  it("genau eine Verknüpfung, nur in der eigenen Firma; beim Ändern des Titels bleibt sie", async () => {
    for (const [name, link] of Object.entries(links)) {
      const t = await add(`Link ${name}`, { linkType: link.type, linkId: link.id });
      expect(t.link).toMatchObject({ ...link, label: { customer: "Muster Kunde AG", invoice: "Rechnung (Entwurf)", quote: "Angebot (Entwurf)", receipt: "Beleg von Lieferant Muster GmbH" }[name] });
      expect((await openTasksFor(orgId, link)).map((x) => x.id)).toEqual([t.id]);
      expect(await openTasksFor(otherOrg, link)).toEqual([]);
      expect((await saveTask(orgId, { title: "Neu" }, "test", t.id)).link).toMatchObject(link);
      await expect(add("Fremd", { linkType: link.type, linkId: link.id }, otherOrg)).rejects.toBeInstanceOf(NotFoundError);
    }
    await expect(add("Halb", { linkType: "CUSTOMER" })).rejects.toThrow(/gehören zusammen/);
    const t = await add("Umhängen", { linkType: "CUSTOMER", linkId: links.customer.id });
    expect((await saveTask(orgId, { linkType: "RECEIPT", linkId: links.receipt.id }, "test", t.id)).link).toMatchObject(links.receipt);
    expect(await dbInternal.userTask.findUniqueOrThrow({ where: { id: t.id } })).toMatchObject({ customerId: null, incomingInvoiceId: links.receipt.id });
  });

  it("gelöschter Kunde: die Aufgabe bleibt, nur ohne Verknüpfung", async () => {
    const id = await mkCustomer(orgId, "Kurz da GmbH");
    const t = await add("Bleibt", { linkType: "CUSTOMER", linkId: id });
    await dbInternal.customer.delete({ where: { id } });
    expect((await getTask(orgId, t.id)).link).toBeNull();
  });

  it("fremde Firma kommt nicht heran", async () => {
    const t = await add("Geheim");
    const calls = [() => getTask(otherOrg, t.id), () => saveTask(otherOrg, { title: "x" }, "test", t.id), () => deleteTask(otherOrg, t.id), () => completeTask(otherOrg, t.id, "test"), () => reopenTask(otherOrg, t.id)];
    for (const call of calls) await expect(call()).rejects.toBeInstanceOf(NotFoundError);
    expect(await openTasks(otherOrg, NOW)).toEqual([]);
    expect(await getTask(orgId, t.id)).toMatchObject({ title: "Geheim", doneAt: null });
  });
});

describe("Erledigen und Wiederholen", () => {
  it("einmalige Aufgabe: erledigt mit Zeit und Person, zweites Mal ohne Wirkung, Rückgängig", async () => {
    const t = await add("Einmal", { dueOn: "2697-03-10" });
    expect(await completeTask(orgId, t.id, "anna", NOW)).toEqual({ nextDueOn: null });
    await completeTask(orgId, t.id, "ben", new Date(NOW.getTime() + 1000));
    expect(await getTask(orgId, t.id)).toMatchObject({ doneAt: NOW, doneBy: "anna" });
    expect((await doneTasks(orgId, 10)).map((x) => x.id)).toContain(t.id);
    await reopenTask(orgId, t.id);
    expect(await getTask(orgId, t.id)).toMatchObject({ doneAt: null, doneBy: null });
  });

  it("Monatsende bleibt Monatsende, Notiz und Verknüpfung wandern mit", async () => {
    const t = await add("Miete", { dueOn: "2697-01-31", repeat: "MONTHLY", note: "Konto prüfen", linkType: "CUSTOMER", linkId: links.customer.id });
    expect(await completeTask(orgId, t.id, "test", NOW)).toEqual({ nextDueOn: "2697-02-28" });
    const [feb] = await seriesOf("Miete");
    expect(feb).toMatchObject({ dueOn: "2697-02-28", repeat: "MONTHLY", note: "Konto prüfen", link: links.customer });
    expect(await completeTask(orgId, feb!.id, "test", NOW)).toEqual({ nextDueOn: "2697-03-31" });
    const q = await add("Quartal", { dueOn: "2697-01-10", repeat: "QUARTERLY" });
    expect(await completeTask(orgId, q.id, "test", NOW)).toEqual({ nextDueOn: "2697-04-10" });
    const y = await add("Jahr", { dueOn: "2696-02-29", repeat: "YEARLY" });
    expect(await completeTask(orgId, y.id, "test", NOW)).toEqual({ nextDueOn: "2697-02-28" });
  });

  it("gleichzeitiges Erledigen ergibt genau eine nächste; Rückgängig nimmt sie zurück, geänderte bleibt", async () => {
    const t = await add("Doppelt", { dueOn: "2697-05-01", repeat: "MONTHLY" });
    const res = await Promise.all([completeTask(orgId, t.id, "a", NOW), completeTask(orgId, t.id, "b", NOW)]);
    expect(res.filter((r) => r.nextDueOn !== null)).toHaveLength(1);
    expect(await seriesOf("Doppelt")).toHaveLength(1);
    await reopenTask(orgId, t.id);
    expect((await seriesOf("Doppelt")).map((x) => [x.id, x.dueOn])).toEqual([[t.id, "2697-05-01"]]);

    await completeTask(orgId, t.id, "a", NOW);
    const [next] = await seriesOf("Doppelt");
    await saveTask(orgId, { note: "selbst ergänzt" }, "test", next!.id);
    await reopenTask(orgId, t.id);
    expect((await seriesOf("Doppelt")).map((x) => x.id)).toEqual([t.id, next!.id]);
    // Erneut erledigen legt keine zweite nächste an.
    expect(await completeTask(orgId, t.id, "a", NOW)).toEqual({ nextDueOn: null });
    expect(await seriesOf("Doppelt")).toHaveLength(1);
  });
});

describe("Listen und Meldungen", () => {
  it("openTasks: überfällig, heute, später, ohne Datum; mit Grenze", async () => {
    const org = await mkOrg("Aufgaben Reihenfolge GmbH");
    await add("ohne", {}, org);
    await add("später", { dueOn: "2697-03-11" }, org);
    await add("heute", { dueOn: "2697-03-10" }, org);
    await add("alt", { dueOn: "2697-03-09" }, org);
    expect((await openTasks(org, NOW)).map((t) => [t.title, t.due])).toEqual([["alt", "OVERDUE"], ["heute", "TODAY"], ["später", "LATER"], ["ohne", "NONE"]]);
    expect((await openTasks(org, NOW, 2)).map((t) => t.title)).toEqual(["alt", "heute"]);
    // Berliner Tag: 23:30 UTC ist in Berlin schon der nächste Tag.
    expect((await openTasks(org, new Date("2697-03-10T23:30:00.000Z"))).find((t) => t.title === "später")?.due).toBe("TODAY");
  });

  it("Meldung am Fälligkeitstag genau einmal je Termin; Erledigen und Löschen räumen sie auf; abschaltbar", async () => {
    const org = await mkOrg("Aufgaben Meldung GmbH");
    expect((await loadNotificationSettings(org)).enabledTypes).toContain("TASK_DUE");
    const t = await add("Filter tauschen", { dueOn: "2697-03-10" }, org);
    await add("Ohne Termin", {}, org);
    const rows = () => dbInternal.notification.findMany({ where: { orgId: org, type: "TASK_DUE" }, orderBy: { createdAt: "asc" } });
    expect(await checkTaskReminders(org, new Date("2697-03-09T10:00:00.000Z"))).toBe(0);
    const res = await runNotificationsJob(NOW, { orgId: org });
    expect(res.errors).toEqual([]);
    expect(res.byType.TASK_DUE).toBe(1);
    expect(await checkTaskReminders(org, new Date("2697-03-11T10:00:00.000Z"))).toBe(0);
    expect(await rows()).toMatchObject([{ title: "Aufgabe fällig: Filter tauschen", link: "/aufgaben", readAt: null }]);
    await saveTask(org, { dueOn: "2697-03-12" }, "test", t.id);
    expect(await rows()).toEqual([]);
    expect(await checkTaskReminders(org, new Date("2697-03-12T10:00:00.000Z"))).toBe(1);
    await completeTask(org, t.id, "test", NOW);
    expect((await rows())[0]?.readAt).not.toBeNull();
    await deleteTask(org, t.id);
    expect(await rows()).toEqual([]);

    await saveNotificationSettings(org, { enabledTypes: ["INVOICE_OVERDUE"], emailDigest: false });
    await add("Still", { dueOn: "2697-03-10" }, org);
    await runNotificationsJob(NOW, { orgId: org });
    expect(await rows()).toEqual([]);
  });
});

describe("REST-API", () => {
  const call = async (token: string, method: string, path: string, body?: unknown) => {
    const req = new Request(`http://x/api/v1/Task${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const [id, sub] = path.split("?")[0]!.split("/").filter(Boolean);
    const params = { params: Promise.resolve({ id: id ?? "" }) } as never;
    const res = await (id === undefined ? (method === "GET" ? listGet : listPost)(req, { params: Promise.resolve({}) } as never) : sub === "complete" ? completePost(req, params) : sub === "reopen" ? reopenPost(req, params) : { GET: itemGet, PATCH: itemPatch, DELETE: itemDelete }[method]!(req, params));
    return { status: res.status, json: (await res.json()) as { data: never; total?: number } };
  };
  const key = async (org: string, scopes: ("read" | "write")[]) => (await createApiKey(org, { name: `Aufgaben ${randomUUID().slice(0, 6)}`, scopes, expiresAt: null })).token;

  it("anlegen, lesen, ändern, erledigen, öffnen, löschen; Rechte und Firma geprüft", async () => {
    const org = await mkOrg("Aufgaben API GmbH");
    const token = await key(org, ["read", "write"]);
    const created = await call(token, "POST", "", { title: "Per API", dueOn: "2697-06-30", repeat: "MONTHLY" });
    expect(created).toMatchObject({ status: 201, json: { data: { objectName: "Task", title: "Per API", dueOn: "2697-06-30", repeat: "MONTHLY", done: false, linkType: null } } });
    const { id } = created.json.data as { id: string };
    expect((await call(token, "PATCH", `/${id}`, { note: "Notiz" })).json.data).toMatchObject({ title: "Per API", note: "Notiz" });
    expect((await call(token, "POST", `/${id}/complete`)).json.data).toMatchObject({ done: true });
    expect((await call(token, "GET", "")).json.data).toMatchObject([{ title: "Per API", dueOn: "2697-07-31" }]);
    expect((await call(token, "GET", "?status=done")).json.data).toMatchObject([{ id }]);
    expect((await call(token, "GET", "?status=all")).json.data).toHaveLength(2);
    expect((await call(token, "GET", "?dueTo=2697-07-01")).json.data).toHaveLength(0);
    expect((await call(token, "POST", `/${id}/reopen`)).json.data).toMatchObject({ done: false });
    expect((await call(token, "GET", "?status=all")).json.data).toHaveLength(1);

    expect((await call(token, "POST", "", { title: "" })).status).toBe(400);
    expect((await call(token, "POST", "", { title: "x", linkType: "CUSTOMER", linkId: links.customer.id })).status).toBe(404);
    expect((await call(await key(org, ["read"]), "POST", "", { title: "x" })).status).toBe(403);
    const foreign = await key(otherOrg, ["read", "write"]);
    for (const [m, p, b] of [["GET", "", undefined], ["PATCH", "", { title: "x" }], ["DELETE", "", undefined], ["POST", "/complete", undefined], ["POST", "/reopen", undefined]] as const) expect((await call(foreign, m, `/${id}${p}`, b)).status, `${m} ${p}`).toBe(404);

    expect((await call(token, "DELETE", `/${id}`)).json.data).toEqual({ deleted: true });
    expect((await call(token, "GET", `/${id}`)).status).toBe(404);
  });

  it("Filter nach Verknüpfung", async () => {
    const token = await key(orgId, ["read"]);
    const t = await add("Filter", { linkType: "QUOTE", linkId: links.quote.id });
    const ids = async (q: string) => ((await call(token, "GET", `?limit=200&${q}`)).json.data as { id: string }[]).map((x) => x.id);
    expect(await ids(`linkType=QUOTE&linkId=${links.quote.id}`)).toContain(t.id);
    expect(await ids(`linkId=${links.quote.id}`)).toContain(t.id);
    expect(await ids("linkType=QUOTE")).toContain(t.id);
    expect(await ids("linkType=CUSTOMER")).not.toContain(t.id);
  });
});
