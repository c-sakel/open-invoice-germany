/**
 * Projekte und Zeiten: anlegen, ändern, löschen, zuordnen (auch nach dem Festschreiben), Kennzahlen, Übernahme vom Angebot in die
 * Rechnung, Wochentabelle, Abrechnen mit Nachweis, REST und MCP, jeweils mit Mandantentrennung. Testjahr 2695, fiktive Daten.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const active = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: active.id }) }));

import { GET as projectList, POST as projectCreate } from "@/app/api/v1/Project/route";
import { DELETE as projectDelete, GET as projectGet, PATCH as projectPatch } from "@/app/api/v1/Project/[id]/route";
import { GET as timeList, POST as timeCreate } from "@/app/api/v1/TimeEntry/route";
import { DELETE as timeDelete, GET as timeGet, PATCH as timePatch } from "@/app/api/v1/TimeEntry/[id]/route";
import { POST as billPost } from "@/app/api/v1/TimeEntry/bill/route";
import { GET as timerGet } from "@/app/api/v1/TimeEntry/timer/route";
import { POST as timerStart } from "@/app/api/v1/TimeEntry/timer/start/route";
import { POST as timerStop } from "@/app/api/v1/TimeEntry/timer/stop/route";
import { PATCH as invoicePatch } from "@/app/api/v1/Invoice/[id]/route";
import { PATCH as quotePatch } from "@/app/api/v1/Quote/[id]/route";
import { createApiKey } from "@/domain/api-key/create";
import { listAttachments } from "@/domain/attachment/manage";
import { convertDocumentToInvoice } from "@/domain/document/convert";
import { InvalidOperationError, NotFoundError, ValidationError } from "@/domain/errors";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { updateIncomingInvoice } from "@/domain/incoming/update";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { setInvoiceProject, setTravelProject } from "@/domain/project/assign";
import { projectBudget, projectFigures } from "@/domain/project/figures";
import { deleteProject, getProject, listProjects, openProjectId, projectFilterOptions, projectOptions, saveProject } from "@/domain/project/manage";
import { billOpenTimes, discardTimeDraft } from "@/domain/time/bill";
import { getTimeEntry, listTimes, patchTimeEntry, runningTimer, saveTimeEntry, startTimer, stopTimer } from "@/domain/time/entries";
import { timesCsv, timeReportPdf } from "@/domain/time/report";
import { loadWeek, recentRows, saveWeekCell } from "@/domain/time/week";
import { saveTask } from "@/domain/task/tasks";
import { rightsOf, type AreaRights } from "@/lib/auth/areas";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { callTool } from "@/mcp/http/tools";
import { server } from "@/mcp/server";
import { mkIncoming } from "../helpers/accounting-incoming";

const NOW = new Date("2695-05-10T10:00:00.000Z");
let orgId: string;
let otherOrg: string;
let customerId: string;
let second: string;
let userId: string;

const mkOrg = async (name: string) => {
  const { id } = await dbInternal.organization.create({ data: { legalName: name, addressLine1: "Musterweg 1", postalCode: "20095", city: "Hamburg", vatId: "DE123456789", taxNumber: "33/123/45678" } });
  await ensureOrgMasterdata(dbInternal, id);
  return id;
};
const mkCustomer = async (org: string, name: string) => (await dbInternal.customer.create({ data: { orgId: org, name, addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" } })).id;
const mkProject = async (name: string, over: Record<string, unknown> = {}, org = orgId) => (await saveProject(org, { name, ...over }, "t")).id;
const time = (over: Record<string, unknown>) => saveTimeEntry(orgId, { customerId, day: "2695-05-03", minutes: 60, activity: "Montage", rateCents: 6000, ...over }, userId);
const figuresOf = async (id: string) => (await projectFigures(orgId, [id])).get(id)!;

beforeAll(async () => {
  orgId = await mkOrg("Projekte Muster GmbH");
  otherOrg = await mkOrg("Projekte Fremd GmbH");
  customerId = await mkCustomer(orgId, "Badkunde AG");
  second = await mkCustomer(orgId, "Zweiter Kunde");
  userId = (await dbInternal.user.create({ data: { email: `projekte-${randomUUID()}@example.org`, passwordHash: "x", orgId } as never, select: { id: true } })).id;
  active.id = orgId;
});
beforeEach(() => resetRateLimits());

describe("Verwalten", () => {
  it("anlegen, teilweise ändern, leeren; Nummer je Firma eindeutig", async () => {
    const p = await saveProject(orgId, { name: " Bad ", number: "P-1", customerId, budgetMinutes: 600 }, "t");
    expect(p).toMatchObject({ name: "Bad", number: "P-1", status: "ACTIVE", color: "blue", customerName: "Badkunde AG" });
    expect(await saveProject(orgId, { budgetMinutes: null, status: "PAUSED" }, "t", p.id)).toMatchObject({ name: "Bad", number: "P-1", budgetMinutes: null, status: "PAUSED" });
    await expect(mkProject("Zweites", { number: "p-1" })).rejects.toThrow("Diese Nummer gibt es schon.");
    await expect(mkProject("Zweites", { number: "p-1" }, otherOrg)).resolves.toBeTruthy();
    const log = await dbInternal.changeLog.findMany({ where: { orgId, entity: "PROJECT", entityId: p.id }, orderBy: { at: "asc" }, select: { action: true } });
    expect(log.map((l) => l.action).sort()).toEqual(["CREATE", "UPDATE"]);
  });

  it("fremde Firma kommt nicht heran, fremder Kunde wird abgelehnt", async () => {
    const id = await mkProject("Geheim");
    await expect(getProject(otherOrg, id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(saveProject(otherOrg, { name: "x" }, "t", id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteProject(otherOrg, id, "t")).rejects.toBeInstanceOf(NotFoundError);
    await expect(mkProject("x", { customerId }, otherOrg)).rejects.toBeInstanceOf(NotFoundError);
    await expect(saveTimeEntry(otherOrg, { projectId: id, customerId: await mkCustomer(otherOrg, "K"), day: "2695-05-03", minutes: 1, activity: "x", rateCents: 1 }, "t")).rejects.toBeInstanceOf(NotFoundError);
    expect((await listProjects(otherOrg)).rows.some((r) => r.id === id)).toBe(false);
  });

  it("Liste: Suche über Nummer, Kunde und Umlaute, Status, Blättern", async () => {
    await mkProject("Übungsraum Nord", { number: "Ü-7", customerId: second });
    expect((await listProjects(orgId, { q: "übungs ZWEITER" })).rows).toMatchObject([{ number: "Ü-7" }]);
    expect((await listProjects(orgId, { customerId: second })).total).toBe(1);
    expect((await listProjects(orgId, { status: "PAUSED" })).rows.every((r) => r.status === "PAUSED")).toBe(true);
    const page = await listProjects(orgId, { limit: 1, offset: 1 });
    expect(page.rows).toHaveLength(1);
    expect(page.total).toBeGreaterThan(1);
  });

  it("löschen nur unbenutzt; abgeschlossen steht es in keiner Auswahl und nimmt nichts Neues an", async () => {
    await deleteProject(orgId, await mkProject("Versehen"), "t");
    const id = await mkProject("Benutzt", { customerId });
    await time({ projectId: id });
    await expect(deleteProject(orgId, id, "t")).rejects.toBeInstanceOf(InvalidOperationError);
    await saveProject(orgId, { status: "DONE" }, "t", id);
    expect((await projectOptions(orgId)).some((o) => o.id === id)).toBe(false);
    expect((await projectOptions(orgId, id)).some((o) => o.id === id)).toBe(true);
    expect((await projectFilterOptions(orgId)).some((o) => o.id === id)).toBe(true);
    await expect(time({ projectId: id })).rejects.toThrow("abgeschlossen");
    expect(await openProjectId(dbInternal as never, orgId, id)).toBeNull();
  });

  it("Kundenwechsel ist gesperrt, sobald Zeiten für den alten Kunden daran hängen", async () => {
    const id = await mkProject("Wechsel", { customerId });
    await saveProject(orgId, { customerId: second }, "t", id);
    await time({ projectId: id, customerId: second });
    await expect(saveProject(orgId, { customerId }, "t", id)).rejects.toThrow("anderen Kunden");
  });
});

describe("Zeiten", () => {
  it("Kunde und Satz kommen vom Projekt; 0 heißt nicht berechnen; fremder Kunde passt nicht", async () => {
    const paid = await mkProject("Mit Satz", { customerId, rateCents: 8500 });
    const free = await mkProject("Kulanz", { customerId, rateCents: 0 });
    const entry = { day: "2695-05-04", minutes: 30, activity: "Anruf" };
    expect(await getTimeEntry(orgId, await saveTimeEntry(orgId, { ...entry, projectId: paid }, userId))).toMatchObject({ customerId, rateCents: 8500, billable: true, amountCents: 4250, state: "OPEN" });
    expect(await getTimeEntry(orgId, await saveTimeEntry(orgId, { ...entry, projectId: free }, userId))).toMatchObject({ rateCents: 0, billable: false, state: "NOT_BILLABLE" });
    expect(await getTimeEntry(orgId, await saveTimeEntry(orgId, { ...entry, projectId: paid, rateCents: 9900 }, userId))).toMatchObject({ rateCents: 9900 });
    await expect(time({ projectId: paid, customerId: second })).rejects.toThrow("anderen Kunden");
    await expect(saveTimeEntry(orgId, { ...entry, projectId: await mkProject("Ohne Kunde") }, userId)).rejects.toThrow("keinen Kunden");
  });

  it("Teil-Update rechnet Dauer und Uhrzeiten passend nach", async () => {
    const id = await time({ minutes: undefined, startTime: "08:00", endTime: "09:30" });
    expect(await getTimeEntry(orgId, id)).toMatchObject({ minutes: 90 });
    await patchTimeEntry(orgId, id, { endTime: "10:00" }, userId);
    expect(await getTimeEntry(orgId, id)).toMatchObject({ minutes: 120, startTime: "08:00" });
    await patchTimeEntry(orgId, id, { minutes: 300 }, userId);
    expect(await getTimeEntry(orgId, id)).toMatchObject({ minutes: 300, startTime: null, endTime: null, activity: "Montage" });
  });

  it("Uhr: trägt Projekt, Start und Ende ein, auch über die Sommerzeit hinweg nach Berliner Zeit", async () => {
    const id = await mkProject("Uhrprojekt", { customerId, rateCents: 7000, color: "green" });
    await startTimer(orgId, { projectId: id, activity: "Planung" }, "uhr", new Date("2695-07-01T06:30:20.000Z"));
    expect(await runningTimer(orgId, "uhr")).toMatchObject({ projectName: "Uhrprojekt", projectColor: "green", customerId });
    expect(await runningTimer(orgId, "andere")).toBeNull();
    await expect(startTimer(orgId, { projectId: id, activity: "x" }, "uhr")).rejects.toThrow("läuft schon eine Uhr");
    const { id: entry, minutes } = await stopTimer(orgId, "uhr", new Date("2695-07-01T07:15:00.000Z"));
    expect(minutes).toBe(45);
    expect(await getTimeEntry(orgId, entry)).toMatchObject({ projectId: id, day: "2695-07-01", startTime: "08:30", endTime: "09:15", person: "uhr" });
    await expect(stopTimer(orgId, "uhr")).rejects.toThrow("keine Uhr");
  });

  it("Woche: Zellen anlegen, ändern, leeren; mehrere und berechnete Einträge sind gesperrt", async () => {
    const projectId = await mkProject("Wochenprojekt", { customerId });
    const row = { customerId, projectId, activity: "Fliesen", rateCents: 6000, billable: true };
    const cell = (day: string, minutes: number, entryId: string | null = null, who = "woche") => saveWeekCell(orgId, { ...row, day, minutes, entryId }, who);
    const monday = "2695-06-06"; // ein Montag
    const first = await cell("2695-06-06", 90);
    await cell("2695-06-08", 30);
    await expect(cell("2695-06-08", 45)).rejects.toBeInstanceOf(ValidationError);
    let week = await loadWeek(orgId, "woche", monday);
    expect(week.rows).toHaveLength(1);
    expect(week.rows[0]!.cells.map((c) => c.minutes)).toEqual([90, 0, 30, 0, 0, 0, 0]);
    expect(week.minutes).toBe(120);
    expect((await loadWeek(orgId, "andere", monday)).rows).toEqual([]);
    expect(await cell("2695-06-06", 0, first)).toBeNull();
    await saveTimeEntry(orgId, { ...row, day: "2695-06-08", minutes: 10 }, "woche");
    week = await loadWeek(orgId, "woche", monday);
    expect(week.rows[0]!.cells[2]).toEqual({ minutes: 40, entryId: null, locked: "many" });
    expect(await recentRows(orgId, "woche", "2695-06-13", [])).toMatchObject([{ projectId, activity: "Fliesen" }]);
    await saveProject(orgId, { status: "DONE" }, "t", projectId);
    expect(await recentRows(orgId, "woche", "2695-06-13", [])).toEqual([]);
  });
});

describe("Abrechnen", () => {
  it("je Tätigkeit mit Nachweis; Rechnung erbt das Projekt; Verwerfen gibt frei und nimmt den Nachweis mit", async () => {
    const projectId = await mkProject("Abrechnung", { customerId, rateCents: 6000 });
    for (const [day, minutes, activity] of [["2695-08-01", 60, "Fliesen"], ["2695-08-02", 30, "Fugen"], ["2695-08-03", 90, "Fliesen"]] as const) await saveTimeEntry(orgId, { projectId, day, minutes, activity }, userId);
    await time({ day: "2695-08-02", activity: "Anderes Projekt" });
    const r = await billOpenTimes(orgId, { customerId, projectId, grouping: "ACTIVITY", attachReport: true }, "t", { now: NOW });
    expect(r).toMatchObject({ count: 3, reportAttached: true });
    const invoice = await dbInternal.invoice.findUniqueOrThrow({ where: { id: r.invoiceId }, include: { lines: { orderBy: { position: "asc" } } } });
    expect(invoice).toMatchObject({ projectId, status: "DRAFT", netTotalCents: 18000 });
    expect(invoice.lines.map((l) => [l.description, l.quantityMilli])).toEqual([["Fliesen", 2500], ["Fugen", 500]]);
    expect((await listAttachments(orgId, "INVOICE", r.invoiceId)).map((a) => a.filename)).toEqual(["Stundennachweis-2695-08-01-2695-08-03.pdf"]);
    expect(await figuresOf(projectId)).toMatchObject({ minutes: 180, draftMinutes: 180, openMinutes: 0, revenueCents: 0 });
    await expect(patchTimeEntry(orgId, (await listTimes(orgId, { projectId })).rows[0]!.id, { activity: "x" }, userId)).rejects.toThrow("schon auf einer Rechnung");
    await discardTimeDraft(orgId, r.invoiceId, "t");
    expect(await figuresOf(projectId)).toMatchObject({ openMinutes: 180, openCents: 18000 });
    expect(await dbInternal.documentAttachment.count({ where: { orgId, docId: r.invoiceId } })).toBe(0);
  });

  it("Zeiten bis zu einem Tag; gemischte Projekte ergeben eine Rechnung ohne Projekt", async () => {
    const own = await mkCustomer(orgId, "Nur hier");
    const a = await mkProject("A", { customerId: own, rateCents: 6000 });
    const b = await mkProject("B", { customerId: own, rateCents: 6000 });
    for (const [projectId, day] of [[a, "2695-09-01"], [b, "2695-09-02"], [b, "2695-09-30"]] as const) await saveTimeEntry(orgId, { projectId, day, minutes: 60, activity: "x" }, userId);
    const r = await billOpenTimes(orgId, { customerId: own, grouping: "TOTAL", to: "2695-09-15" }, "t", { now: NOW });
    expect(r.count).toBe(2);
    expect((await dbInternal.invoice.findUniqueOrThrow({ where: { id: r.invoiceId } })).projectId).toBeNull();
  });

  it("Nachweis nur für einen Kunden, CSV mit Filter", async () => {
    await expect(timeReportPdf(orgId, {})).rejects.toBeInstanceOf(ValidationError);
    await expect(timeReportPdf(orgId, { from: "2694-01-01", to: "2694-01-02" })).rejects.toBeInstanceOf(NotFoundError);
    const projectId = await mkProject("Export", { customerId });
    await time({ projectId, day: "2695-10-01", minutes: 90, activity: "Besprechung" });
    expect((await timeReportPdf(orgId, { projectId })).pdf.subarray(0, 5).toString()).toBe("%PDF-");
    const csv = await timesCsv(orgId, { projectId });
    expect(csv.trim().split("\n")).toHaveLength(2);
    expect(csv).toContain("01.10.2695;;;1:30;1,5");
  });
});

describe("Zuordnen und Kennzahlen", () => {
  const line = { description: "Arbeit", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 100000, taxRate: 19 };

  it("Umsatz aus fertigen Rechnungen, Kosten aus Belegen und Fahrten, Budget in Stunden und Euro", async () => {
    const id = await mkProject("Kennzahlen", { customerId, budgetMinutes: 60, budgetCents: 100_000 });
    await time({ projectId: id, minutes: 120 });
    await time({ projectId: id, minutes: 30, billable: false });
    await dbInternal.invoice.createMany({
      data: [
        { orgId, customerId, projectId: id, number: "PJ-1", status: "SENT", issueDate: NOW, netTotalCents: 100000, taxTotalCents: 19000, grossTotalCents: 119000 },
        { orgId, customerId, projectId: id, status: "DRAFT", issueDate: NOW, netTotalCents: 50000, taxTotalCents: 0, grossTotalCents: 50000 },
      ],
    });
    const trip = await dbInternal.travelEntry.create({ data: { orgId, kind: "DRIVE", day: "2695-05-01", endDay: "2695-05-01", fromPlace: "Büro", toPlace: "Baustelle", purpose: "Aufmaß", km: 50, vehicle: "CAR", amountCents: 3000, createdBy: "t" }, select: { id: true } });
    await setTravelProject(orgId, trip.id, id);
    const receipt = await mkIncoming(orgId, { issueDate: NOW, grossCents: 11900, taxCents: 1900, status: "CHECKED" });
    await updateIncomingInvoice(orgId, receipt, { projectId: id }, "t");
    const f = await figuresOf(id);
    expect(f).toMatchObject({ minutes: 150, billableMinutes: 120, openMinutes: 120, openCents: 12000, revenueCents: 100000, invoiceCount: 1, receiptCents: 10000, travelCents: 3000, costCents: 13000, resultCents: 87000, missing: 0 });
    // Wird die Fahrt als Eigenbeleg desselben Projekts gebucht, zählt nur der Beleg.
    await dbInternal.travelEntry.update({ where: { id: trip.id }, data: { receiptId: receipt }, select: { id: true } });
    expect(await figuresOf(id)).toMatchObject({ receiptCents: 10000, travelCents: 0 });
    expect(projectBudget({ budgetMinutes: 60, budgetCents: 100_000 }, f)).toMatchObject({ hours: { percent: 250, level: "over" }, euro: { used: 25000, percent: 25, level: "ok" }, level: "over" });
    expect((await projectFigures(otherOrg, [id])).get(id)).toMatchObject({ minutes: 0, revenueCents: 0 });
  });

  it("Beleg und Aufgabe zuordnen; fremdes Projekt wird abgelehnt", async () => {
    const id = await mkProject("Belegprojekt");
    const foreign = await mkProject("Fremd", {}, otherOrg);
    const receipt = await mkIncoming(orgId, { issueDate: NOW, grossCents: 11900, status: "CHECKED" });
    expect(await updateIncomingInvoice(orgId, receipt, { projectId: id }, "t")).toMatchObject({ projectId: id });
    await expect(updateIncomingInvoice(orgId, receipt, { projectId: foreign }, "t")).rejects.toBeInstanceOf(NotFoundError);
    expect(await saveTask(orgId, { title: "Material bestellen", projectId: id }, "t")).toMatchObject({ project: { id } });
    await expect(saveTask(orgId, { title: "x", projectId: foreign }, "t")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("vom Angebot in die Rechnung, auch wenn das Projekt schon abgeschlossen ist; nach dem Festschreiben noch änderbar", async () => {
    const id = await mkProject("Übernahme", { customerId });
    const quote = await dbInternal.quote.create({ data: { orgId, customerId, projectId: id, kind: "ANGEBOT", status: "ACCEPTED", number: "PJ-AN-1", issueDate: NOW, netTotalCents: 100000, taxTotalCents: 19000, grossTotalCents: 119000, lines: { create: [{ position: 1, ...line, lineNetCents: 100000 }] } } as never });
    await saveProject(orgId, { status: "DONE" }, "t", id);
    const invoice = await convertDocumentToInvoice(orgId, quote.id, { actor: "t", now: NOW } as never);
    expect(invoice.projectId).toBe(id);
    await finalizeInvoice(invoice.id, { actor: "t", now: NOW } as never);
    await setInvoiceProject(orgId, invoice.id, null, "t");
    const next = await mkProject("Danach");
    await setInvoiceProject(orgId, invoice.id, next, "t");
    await expect(setInvoiceProject(orgId, invoice.id, id, "t")).rejects.toThrow("abgeschlossen");
    await expect(setInvoiceProject(otherOrg, invoice.id, null, "t")).rejects.toBeInstanceOf(NotFoundError);
    expect(await dbInternal.changeLog.count({ where: { orgId, entity: "INVOICE", entityId: invoice.id, action: "PROJECT" } })).toBe(2);
  });
});

describe("REST", () => {
  type Handler = (req: never, ctx: never) => Promise<Response>;
  const call = async (token: string, handler: unknown, method: string, body?: unknown, id = "", query = "", path = "x") => {
    const req = new Request(`http://x/api/v1/${path}${query}`, { method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const res = await (handler as Handler)(req as never, { params: Promise.resolve({ id }) } as never);
    return { status: res.status, json: (await res.json()) as { data: never; total?: number } };
  };
  const key = async (org: string, scopes: ("read" | "write")[]) => (await createApiKey(org, { name: `Projekte ${randomUUID().slice(0, 6)}`, scopes, expiresAt: null })).token;

  it("Projekt: anlegen, lesen, ändern, löschen; Rechte und Firma geprüft", async () => {
    const rw = await key(orgId, ["read", "write"]);
    const created = await call(rw, projectCreate, "POST", { name: "Per API", customerId, budgetMinutes: 60 });
    expect(created).toMatchObject({ status: 201, json: { data: { objectName: "Project", status: "ACTIVE", figures: { minutes: 0, budgetMinutesPercent: 0, budgetCentsPercent: null } } } });
    const { id } = created.json.data as { id: string };
    expect((await call(rw, projectPatch, "PATCH", { status: "PAUSED", budgetMinutes: null }, id)).json.data).toMatchObject({ name: "Per API", status: "PAUSED", budgetMinutes: null });
    expect(await call(rw, projectList, "GET", undefined, "", "?q=per%20api&status=PAUSED")).toMatchObject({ status: 200, json: { total: 1, data: [{ id }] } });
    expect((await call(rw, projectCreate, "POST", { name: "" })).status).toBe(400);
    expect((await call(await key(orgId, ["read"]), projectCreate, "POST", { name: "x" })).status).toBe(403);
    const foreign = await key(otherOrg, ["read", "write"]);
    for (const [h, m, b] of [[projectGet, "GET"], [projectPatch, "PATCH", { name: "x" }], [projectDelete, "DELETE"]] as const) expect((await call(foreign, h, m, b, id)).status).toBe(404);
    expect((await call(rw, projectDelete, "DELETE", undefined, id)).json.data).toEqual({ deleted: true });
  });

  it("Umsatz, Kosten und Budget in Euro nur mit Rechnungen und Belegen, wie in der Oberfläche; Stunden immer", async () => {
    const id = await mkProject("Sichtbar77", { customerId, budgetMinutes: 120, budgetCents: 100000, rateCents: 6000 });
    await time({ projectId: id });
    await dbInternal.invoice.create({ data: { orgId, customerId, projectId: id, number: "PJ-Z1", status: "SENT", issueDate: NOW, netTotalCents: 50000, taxTotalCents: 0, grossTotalCents: 50000 } });
    const money = ["revenueCents", "receiptCents", "travelCents", "costCents", "resultCents", "missing", "budgetCentsPercent"];
    const limited = async (rights: Partial<AreaRights>) => (await createApiKey(orgId, { name: "Begrenzt", scopes: ["read", "write"], rights: rightsOf("NONE", rights) })).token;
    const access = (rights: AreaRights | null) => ({ kinds: new Set(["read", "write"] as const), rights });
    const viaMcp = async (rights: AreaRights | null, tool: string, args: object) => {
      const r = await callTool(access(rights), orgId, tool, args);
      if (!r.known || r.result.isError) throw new Error(JSON.stringify(r));
      const body = JSON.parse(r.result.content[0]!.text);
      return (body.projects?.[0] ?? body).figures as Record<string, unknown>;
    };
    const answers = async (token: string, rights: AreaRights | null) => [
      (await call(token, projectGet, "GET", undefined, id, "", `Project/${id}`)).json.data,
      (await call(token, projectPatch, "PATCH", { note: "x" }, id, "", `Project/${id}`)).json.data,
      ((await call(token, projectList, "GET", undefined, "", "?q=Sichtbar77", "Project")).json.data as unknown[])[0],
      { figures: await viaMcp(rights, "get_project", { project: id }) },
      { figures: await viaMcp(rights, "list_projects", { q: "Sichtbar77" }) },
      { figures: await viaMcp(rights, "update_project", { project: id, note: "y" }) },
    ].map((x) => (x as unknown as { figures: Record<string, unknown> }).figures);

    for (const rights of [{ PROJEKTE: "WRITE" }, { PROJEKTE: "WRITE", RECHNUNGEN: "READ" }, { PROJEKTE: "WRITE", BELEGE: "READ" }] as const)
      for (const f of await answers(await limited(rights), rightsOf("NONE", rights))) {
        expect(money.map((k) => f[k])).toEqual(money.map(() => null));
        expect(f).toMatchObject({ minutes: 60, openCents: 6000, budgetMinutesPercent: 50, budgetLevel: "ok" });
      }
    const both = { PROJEKTE: "WRITE", RECHNUNGEN: "READ", BELEGE: "READ" } as const;
    for (const f of [...(await answers(await limited(both), rightsOf("NONE", both))), ...(await answers(await key(orgId, ["read", "write"]), null))]) expect(f).toMatchObject({ revenueCents: 50000, resultCents: 50000, budgetCentsPercent: 6 });
  });

  it("Zeiten und Uhr gehören dem einzigen Benutzer; abrechnen ergibt einen Entwurf", async () => {
    // Nur ein Benutzer ohne Firma wäre hier mehrdeutig; die Person wird deshalb genannt.
    const person = userId;
    const rw = await key(orgId, ["read", "write"]);
    const projectId = await mkProject("API-Zeiten", { customerId, rateCents: 6000 });
    const created = await call(rw, timeCreate, "POST", { projectId, day: "2695-11-02", minutes: 90, activity: "Montage", person });
    expect(created).toMatchObject({ status: 201, json: { data: { objectName: "TimeEntry", person, customerId, rateCents: 6000, amountCents: 9000, state: "OPEN" } } });
    const { id } = created.json.data as { id: string };
    expect((await call(rw, timePatch, "PATCH", { minutes: 60 }, id)).json.data).toMatchObject({ minutes: 60, activity: "Montage", person });
    expect((await call(rw, timeCreate, "POST", { projectId, day: "2695-11-02", activity: "x", person })).status).toBe(400);
    expect((await call(rw, timeCreate, "POST", { projectId, day: "2695-11-02", minutes: 5, activity: "x", person: "niemand" })).status).toBeGreaterThanOrEqual(400);

    expect(await call(rw, timerStart, "POST", { projectId, activity: "Vor Ort", person })).toMatchObject({ status: 201, json: { data: { objectName: "Timer", projectId, person } } });
    expect((await call(rw, timerGet, "GET", undefined, "", `?person=${person}`)).json.data).toMatchObject({ activity: "Vor Ort" });
    expect(await runningTimer(orgId, userId)).not.toBeNull();
    const stopped = await call(rw, timerStop, "POST", { person });
    expect(stopped).toMatchObject({ status: 201, json: { data: { activity: "Vor Ort", minutes: 1 } } });
    expect((await call(rw, timerGet, "GET", undefined, "", `?person=${person}`)).json.data).toBeNull();
    expect((await call(rw, timeDelete, "DELETE", undefined, (stopped.json.data as { id: string }).id)).status).toBe(200);

    expect((await call(rw, timeList, "GET", undefined, "", `?projectId=${projectId}&state=open`)).json).toMatchObject({ total: 1, data: [{ id }] });
    const foreign = await key(otherOrg, ["read", "write"]);
    expect((await call(foreign, timeGet, "GET", undefined, id)).status).toBe(404);
    expect((await call(foreign, timeDelete, "DELETE", undefined, id)).status).toBe(404);
    const billed = await call(rw, billPost, "POST", { customerId, projectId });
    expect(billed).toMatchObject({ status: 201, json: { data: { count: 1, reportAttached: false } } });
    expect((await call(rw, timeDelete, "DELETE", undefined, id)).status).toBeGreaterThanOrEqual(400);
  });

  it("PATCH nur mit projectId geht auch an fertiger Rechnung und versendetem Angebot", async () => {
    const rw = await key(orgId, ["read", "write"]);
    const projectId = await mkProject("Nachträglich");
    const invoice = await dbInternal.invoice.create({ data: { orgId, customerId, number: "PJ-2", status: "SENT", issueDate: NOW, netTotalCents: 1, taxTotalCents: 0, grossTotalCents: 1 } });
    const quote = await dbInternal.quote.create({ data: { orgId, customerId, kind: "ANGEBOT", status: "SENT", number: "PJ-AN-2", issueDate: NOW, netTotalCents: 1, taxTotalCents: 0, grossTotalCents: 1 } });
    expect((await call(rw, invoicePatch, "PATCH", { projectId }, invoice.id)).json.data).toMatchObject({ projectId });
    expect((await call(rw, quotePatch, "PATCH", { projectId }, quote.id)).json.data).toMatchObject({ projectId });
    expect((await call(rw, invoicePatch, "PATCH", { projectId, subject: "x" }, invoice.id)).status).toBeGreaterThanOrEqual(400);
    expect((await call(rw, invoicePatch, "PATCH", { projectId: "gibt-es-nicht" }, invoice.id)).status).toBe(404);
  });
});

describe("MCP", () => {
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await (server as unknown as { _registeredTools: Record<string, { handler: (a: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }> }> })._registeredTools[name]!.handler(args);
    return { text: r.content[0]!.text, error: r.isError === true };
  };

  it("„Starte die Uhr für das Projekt Dachausbau“, anhalten, eintragen, abrechnen", async () => {
    expect((await tool("create_project", { name: "Dachausbau", number: "D-9", customer: "Badkunde", budgetHours: 10, rateEuro: 65.5 })).error).toBe(false);
    const person = userId;
    expect((await tool("start_timer", { project: "dachausbau", person })).text).toContain("Die Uhr läuft: Dachausbau (D-9 Dachausbau)");
    expect((await tool("get_timer", { person })).text).toContain("Dachausbau");
    expect((await tool("start_timer", { project: "D-9", person }))).toMatchObject({ error: true, text: expect.stringContaining("läuft schon eine Uhr") });
    expect((await tool("stop_timer", { person, discard: false })).text).toContain("0:01 Std. eingetragen");
    const entry = JSON.parse((await tool("create_time_entry", { project: "D-9", activity: "Dämmung", duration: "1,5", day: "2695-12-01", person })).text) as { id: string };
    expect(entry).toMatchObject({ minutes: 90, rateCents: 6550, day: "2695-12-01" });
    expect(JSON.parse((await tool("update_time_entry", { id: entry.id, duration: 2 })).text)).toMatchObject({ minutes: 120, activity: "Dämmung" });
    expect(JSON.parse((await tool("list_time_entries", { project: "Dachausbau", state: "open", limit: 50 })).text)).toMatchObject({ total: 2, minutes: 121, duration: "2:01 Std." });
    expect((await tool("bill_time_entries", { project: "Dachausbau", grouping: "TOTAL", attachReport: true })).text).toMatch(/Rechnungsentwurf \S+ mit 2 Zeiten angelegt\. Der Stundennachweis hängt daran/);
    expect(JSON.parse((await tool("get_project", { project: "D-9" })).text)).toMatchObject({ budgetMinutes: 600, figures: { draftMinutes: 121 } });
    expect(JSON.parse((await tool("update_project", { project: "D-9", status: "DONE", budgetHours: null })).text)).toMatchObject({ status: "DONE", budgetMinutes: null });
    expect(await tool("delete_project", { project: "D-9" })).toMatchObject({ error: true, text: expect.stringContaining("wird benutzt") });
  });

  it("Beleg zuordnen und klare Fehler bei unklaren Namen", async () => {
    await mkProject("Küche Nord");
    await mkProject("Küche Süd");
    await dbInternal.invoice.create({ data: { orgId, customerId, number: "PJ-3", status: "SENT", issueDate: NOW, netTotalCents: 1, taxTotalCents: 0, grossTotalCents: 1 } });
    expect((await tool("assign_project", { docType: "INVOICE", ref: "PJ-3", project: "Küche Nord" })).text).toContain("Küche Nord");
    expect(await dbInternal.invoice.findFirstOrThrow({ where: { orgId, number: "PJ-3" }, select: { project: { select: { name: true } } } })).toEqual({ project: { name: "Küche Nord" } });
    expect(await tool("get_project", { project: "Küche" })).toMatchObject({ error: true, text: expect.stringContaining("Mehrere Projekte") });
    expect(await tool("get_project", { project: "Nirgendwo" })).toMatchObject({ error: true, text: expect.stringContaining("Kein Projekt") });
    expect(await tool("create_time_entry", { project: "Küche Nord", activity: "x", duration: "abc" })).toMatchObject({ error: true, text: expect.stringContaining("nicht lesbar") });
  });
});
