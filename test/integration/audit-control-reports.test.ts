/** Kontrollberichte, Meldung, Startseite, Aufbewahrung, REST und MCP. */
import { beforeAll, describe, expect, it, vi } from "vitest";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
vi.mock("@/lib/org", () => ({
  getActiveOrg: async () => {
    if (!orgStore.id) throw new Error("Test-Org noch nicht gesetzt.");
    return { id: orgStore.id };
  },
}));

import { dbInternal, prisma } from "@/lib/db";
import { createApiKey } from "@/domain/api-key/create";
import { openAuditActions, refreshControls, reportMonth, runControlsJob } from "@/domain/audit/controls/job";
import { controlProviders } from "@/domain/audit/controls/external";
import { explainNumberGap } from "@/domain/audit/controls/number-gaps";
import { loadNumberSeries } from "@/domain/audit/controls/number-read";
import { acknowledgeControlReport, getControlReport, listControlReports } from "@/domain/audit/controls/report";
import { controlReportFile } from "@/domain/audit/controls/report-file";
import { retentionEnd, retentionOverview, setRetentionHold } from "@/domain/audit/retention";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { server } from "@/mcp/server";
import { resetRateLimits } from "@/lib/rate-limit";
import { GET as controlsV1 } from "@/app/api/v1/AuditControl/route";
import { GET as reportsV1 } from "@/app/api/v1/AuditControl/reports/route";
import { GET as download } from "@/app/api/settings/audit/controls/[id]/route";
import { mkIncoming } from "../helpers/accounting-incoming";

const day = (iso: string): Date => new Date(`${iso}T10:00:00Z`);
let orgId: string;
let otherOrgId: string;
let customerId: string;

async function mkOrg(name: string, createdAt: Date): Promise<string> {
  const id = (await dbInternal.organization.create({ data: { legalName: name, addressLine1: "Weg 1", postalCode: "10115", city: "Berlin", createdAt } })).id;
  await ensureOrgMasterdata(dbInternal, id);
  return id;
}
const notes = () => dbInternal.notification.findMany({ where: { orgId, type: "AUDIT_CONTROL" }, orderBy: { createdAt: "asc" } });
const invoice = (number: string, at: Date) => dbInternal.invoice.create({ data: { orgId, customerId, number, status: "FINALIZED", type: "INVOICE", issueDate: at, finalizedAt: at, pdfPath: "x", netTotalCents: 100 } });

beforeAll(async () => {
  process.env.AUTH_SECRET ??= "test-auth-secret-mindestens-16-zeichen";
  // Hier zaehlen nur die Punkte, die der Test selbst ausloest.
  controlProviders.procedureDoc = async () => null;
  orgId = await mkOrg("Bericht GmbH", day("2046-01-10"));
  otherOrgId = await mkOrg("Andere GmbH", day("2046-04-10"));
  customerId = (await dbInternal.customer.create({ data: { orgId, name: "Kunde AG", addressLine1: "Weg 2", postalCode: "10115", city: "Berlin" } })).id;
  orgStore.id = orgId;
  resetRateLimits();
});

describe("Kontrollbericht im Hintergrund", () => {
  it("fällig ist immer der vorige Berliner Monat", () => {
    expect(reportMonth(new Date("2046-03-31T22:30:00Z")).periodKey).toBe("2046-03");
    expect(reportMonth(new Date("2046-03-31T21:30:00Z")).periodKey).toBe("2046-02");
    expect(reportMonth(day("2046-01-05")).periodKey).toBe("2045-12");
  });

  it("je Monat genau ein Bericht, erst nach dem ersten vollen Monatswechsel der Firma", async () => {
    await refreshControls(orgId, { now: day("2046-01-20") });
    expect(await listControlReports(orgId)).toHaveLength(0);
    expect((await refreshControls(orgId, { now: day("2046-02-01") })).report).toBe(true);
    expect((await refreshControls(orgId, { now: day("2046-02-02") })).report).toBe(false);
    expect((await listControlReports(orgId)).map((r) => [r.kind, r.periodKey, r.actor])).toEqual([["MONTHLY", "2046-01", "scheduler"]]);
  });

  it("der Job rechnet höchstens alle sechs Stunden, zum Monatswechsel sofort", async () => {
    await runControlsJob(new Date("2046-02-28T20:00:00Z"));
    expect((await runControlsJob(new Date("2046-02-28T22:00:00Z"))).checked).toBe(0);
    const r = await runControlsJob(new Date("2046-02-28T23:30:00Z"));
    expect(r).toMatchObject({ failed: 0 });
    expect((await listControlReports(orgId)).map((x) => x.periodKey)).toEqual(["2046-02", "2046-01"]);
    expect(await listControlReports(otherOrgId)).toHaveLength(0);
  });

  it("Prüfsumme: eine Änderung am Bericht fällt auf, auch wenn die Prüfsumme daneben mit geändert wird", async () => {
    const { id } = (await listControlReports(orgId))[0];
    const r = await getControlReport(orgId, id);
    expect(r.verified).toBe(true);
    expect(r.rows.length).toBe(r.controls);
    await expect(getControlReport(otherOrgId, id)).rejects.toThrow("nicht gefunden");
    const before = await dbInternal.controlReport.findUniqueOrThrow({ where: { id } });
    await dbInternal.controlReport.update({ where: { id }, data: { contentJson: before.contentJson.replace("HINT", "OK") } });
    expect((await getControlReport(orgId, id)).verified).toBe(false);
    const { createHash } = await import("node:crypto");
    const forged = before.contentJson.replace("HINT", "OK");
    await dbInternal.controlReport.update({ where: { id }, data: { contentJson: forged, contentSha256: createHash("sha256").update(forged).digest("hex") } });
    expect((await getControlReport(orgId, id)).verified).toBe(false);
    await dbInternal.controlReport.update({ where: { id }, data: { contentJson: before.contentJson, contentSha256: before.contentSha256 } });
    expect((await getControlReport(orgId, id)).verified).toBe(true);
  });

  it("gesehen mit Bemerkung: eigene Zeile, protokolliert, nicht für fremde Firmen", async () => {
    const { id } = (await listControlReports(orgId))[0];
    await expect(acknowledgeControlReport(otherOrgId, { reportId: id }, "x")).rejects.toThrow("nicht gefunden");
    await acknowledgeControlReport(orgId, { reportId: id, note: "Archiv nachgeholt" }, "chef");
    expect((await listControlReports(orgId))[0].acks).toMatchObject([{ note: "Archiv nachgeholt", actor: "chef" }]);
    expect((await getControlReport(orgId, id)).verified).toBe(true);
    expect(await dbInternal.changeLog.count({ where: { orgId, entity: "CONTROL_REPORT", action: "ACKNOWLEDGE" } })).toBe(1);
  });

  it("PDF und Tabelle; die Route weist Unbekanntes ab", async () => {
    const { id } = (await listControlReports(orgId))[0];
    const pdf = await controlReportFile(orgId, id, "pdf");
    expect(pdf.body.subarray(0, 5).toString()).toBe("%PDF-");
    const csv = (await controlReportFile(orgId, id, "csv")).body.toString("utf8");
    expect(csv).toContain("Kontrolle");
    expect(csv).toContain("GoBD Rz.");
    const get = (reportId: string, q = "") => download(new Request(`http://x/api/settings/audit/controls/${reportId}${q}`), { params: Promise.resolve({ id: reportId }) });
    const ok = await get(id, "?format=csv");
    expect([ok.status, ok.headers.get("cache-control")]).toEqual([200, "no-store"]);
    expect((await get("fremd")).status).toBe(404);
    expect((await get(id, "?format=exe")).status).toBe(400);
  });
});

describe("Meldung und Startseite", () => {
  it("nichts Rotes: keine Meldung, kein Hinweis", async () => {
    expect(await notes()).toHaveLength(0);
    expect(await openAuditActions(orgId, day("2046-03-02"))).toBe(0);
    expect(await openAuditActions("gibt-es-nicht")).toBe(0);
  });

  it("neue rote Punkte: eine Meldung, sie wird ergänzt statt vermehrt und verschwindet mit dem Grund", async () => {
    const range = { prefix: "RX-", pattern: "{PREFIX}{YYYY}-{SEQ}", seqPadding: 4, currentValue: 3, isActive: true };
    await dbInternal.numberRange.upsert({ where: { orgId_docType_year: { orgId, docType: "INVOICE", year: 2046 } }, create: { orgId, docType: "INVOICE", year: 2046, ...range }, update: range });
    await invoice("RX-2046-0001", day("2046-03-05"));
    await invoice("RX-2046-0003", day("2046-03-05"));
    await refreshControls(orgId, { now: day("2046-03-06") });
    await refreshControls(orgId, { now: day("2046-03-07") });
    expect(await notes()).toMatchObject([{ title: "Prüfung: Ein Punkt braucht dich", link: "/einstellungen/pruefung", readAt: null }]);
    expect(await openAuditActions(orgId, day("2046-03-07"))).toBe(1);

    const late = await mkIncoming(orgId, { issueDate: day("2046-01-12"), grossCents: 100, number: "L-9" });
    await dbInternal.$executeRaw`UPDATE "IncomingInvoice" SET "receivedAt" = ${day("2046-01-12")} WHERE "id" = ${late}`;
    await refreshControls(orgId, { now: day("2046-03-08") });
    expect(await notes()).toMatchObject([{ title: "Prüfung: 2 Punkte brauchen dich", readAt: null }]);

    await dbInternal.notification.updateMany({ where: { orgId, type: "AUDIT_CONTROL" }, data: { readAt: day("2046-03-08") } });
    await refreshControls(orgId, { now: day("2046-03-09") });
    expect(await notes()).toHaveLength(1);

    const s = (await loadNumberSeries(orgId)).find((x) => x.docType === "INVOICE" && x.gaps.length > 0)!;
    await explainNumberGap(orgId, { docType: "INVOICE", seriesKey: s.gaps[0].seriesKey, from: s.gaps[0].from, to: s.gaps[0].to, reason: "Im alten Programm vergeben" }, "chef");
    await dbInternal.incomingInvoice.update({ where: { id: late }, data: { status: "CHECKED" } });
    // Erledigtes verschwindet von der Startseite sofort, nicht erst mit dem naechsten Lauf.
    expect(await openAuditActions(orgId, day("2046-03-09"))).toBe(0);
  });

  it("Sicherung und Änderungsprotokoll haben eigene Meldungen und lösen hier keine aus", async () => {
    await dbInternal.chainVerification.create({ data: { orgId, checkedAt: day("2046-03-10"), valid: false, entries: 1, brokenEntryId: 1, lastHash: "x", durationMs: 1, trigger: "SCHEDULER" } });
    const before = (await notes()).length;
    const r = await refreshControls(orgId, { now: day("2046-03-10") });
    expect(r.overview.rows.find((x) => x.key === "CHAIN")?.state).toBe("ACTION");
    expect(await notes()).toHaveLength(before);
    await dbInternal.$executeRaw`DELETE FROM "ChainVerification" WHERE "orgId" = ${orgId}`;
  });

  it("alle Nachweise hängen gültig in der Kette", async () => {
    expect((await verifyOrgChain(orgId, "UI")).valid).toBe(true);
  });
});

describe("Aufbewahrung", () => {
  it("Fristen, ältestes Jahr und frühestes Ende", async () => {
    expect([retentionEnd(2026, 10), retentionEnd(2026, 8), retentionEnd(2026, 6)]).toEqual(["2036-12-31", "2034-12-31", "2032-12-31"]);
    const v = await retentionOverview(orgId, day("2046-03-10"));
    expect(v.rows.find((r) => r.key === "INVOICES")).toMatchObject({ years: 8, oldestYear: 2046, earliestEnd: "2054-12-31", over: false });
    expect(v.rows.find((r) => r.key === "RECEIPTS")).toMatchObject({ years: 8, oldestYear: 2046 });
    expect(v.rows.find((r) => r.key === "BANK")).toMatchObject({ oldestYear: null, earliestEnd: null });
    expect((await retentionOverview(orgId, day("2055-01-02"))).rows.find((r) => r.key === "INVOICES")?.over).toBe(true);
  });

  it("Frist läuft weiter: mit Grund, protokolliert, umkehrbar; nichts doppelt", async () => {
    await expect(setRetentionHold(orgId, { year: 2046, active: true, reason: " " }, "chef")).rejects.toThrow();
    await setRetentionHold(orgId, { year: 2046, active: true, reason: "Einspruch gegen Bescheid" }, "chef", day("2055-01-02"));
    await expect(setRetentionHold(orgId, { year: 2046, active: true, reason: "noch einmal" }, "chef")).rejects.toThrow("läuft die Frist schon weiter");
    const held = await retentionOverview(orgId, day("2055-01-02"));
    expect(held.rows.find((r) => r.key === "INVOICES")).toMatchObject({ held: true, over: false });
    expect(held.years.find((y) => y.year === 2046)?.hold).toMatchObject({ active: true, reason: "Einspruch gegen Bescheid", actor: "chef" });
    expect((await retentionOverview(otherOrgId, day("2055-01-02"))).years.every((y) => y.hold === null)).toBe(true);
    await setRetentionHold(orgId, { year: 2046, active: false, reason: "Bescheid ist rechtskräftig" }, "chef", day("2055-02-02"));
    expect(await dbInternal.retentionHold.count({ where: { orgId } })).toBe(2);
    expect(await dbInternal.changeLog.count({ where: { orgId, entity: "RETENTION_HOLD" } })).toBe(2);
  });

  it("Rechnung und Kunde mit Rechnung lassen sich nicht löschen", async () => {
    const inv = await dbInternal.invoice.findFirstOrThrow({ where: { orgId, number: "RX-2046-0001" } });
    await expect(prisma.invoice.delete({ where: { id: inv.id } })).rejects.toThrow("unveränderbar");
    await expect(prisma.customer.delete({ where: { id: customerId } })).rejects.toThrow();
    expect(await dbInternal.customer.count({ where: { id: customerId } })).toBe(1);
  });
});

describe("REST und MCP", () => {
  const call = async (handler: typeof controlsV1, path: string, token?: string) => {
    const res = await handler(new Request(`http://x/api/v1/${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }), { params: Promise.resolve({}) });
    return { status: res.status, body: (await res.json()) as { data?: unknown } };
  };

  it("nur mit Schlüssel, nur die eigene Firma, ohne Angaben zum Zugang", async () => {
    const { token } = await createApiKey(orgId, { name: "Lesen", scopes: ["read"] });
    const other = await createApiKey(otherOrgId, { name: "Lesen", scopes: ["read"] });
    expect((await call(controlsV1, "AuditControl")).status).toBe(401);
    const r = await call(controlsV1, "AuditControl", token);
    expect(r.status).toBe(200);
    const data = r.body.data as { controls: { key: string; group: string; state: string }[]; action: number };
    expect(data.controls.length).toBeGreaterThan(5);
    expect(data.controls.some((c) => c.group === "ZUGANG")).toBe(false);
    const list = await call(reportsV1, "AuditControl/reports?limit=1", token);
    expect(list.body.data).toMatchObject([{ kind: "MONTHLY", period: "2046-02" }]);
    expect((await call(reportsV1, "AuditControl/reports", other.token)).body.data).toEqual([]);
    expect((await call(reportsV1, "AuditControl/reports?limit=0", token)).status).toBe(400);
  });

  it("MCP get_audit_controls", async () => {
    const tools = (server as unknown as { _registeredTools: Record<string, { handler: (a: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }> }> })._registeredTools;
    const res = await tools["get_audit_controls"].handler({ reports: 1 });
    expect(res.isError).toBeUndefined();
    const out = JSON.parse(res.content[0].text);
    expect(out.reports).toHaveLength(1);
    expect(out.controls.find((c: { key: string }) => c.key === "NUMBER_GAPS")).toMatchObject({ state: "OK" });
  });
});
