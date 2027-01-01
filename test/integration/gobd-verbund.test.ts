/** Zusammenspiel der Pruefungs-Bausteine: Nachweise sind in der Datenbank gesperrt, der Pruefzugang sieht keine internen Notizen. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appendChangeLog } from "@/domain/audit";
import { controlProviders } from "@/domain/audit/controls/external";
import { CONTROL_TABLES } from "@/domain/audit/tables/controls";
import { changeLogCsv, listChangeLog } from "@/domain/changelog-view/list";
import { dbInternal } from "@/lib/db";
import { strictDbGuards } from "../helpers/db-guard-bypass";

const NOTE = "Kunde ist schwierig";
let orgId = "";

afterAll(() => strictDbGuards(false));
const at = new Date("2027-01-15T10:00:00Z");

beforeAll(async () => {
  strictDbGuards(true);
  orgId = (await dbInternal.organization.create({ data: { legalName: "Muster GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Musterstadt" } })).id;
  await dbInternal.$transaction((tx) => appendChangeLog(tx, { orgId, entity: "INVOICE", entityId: "r1", action: "UPDATE", actor: "u1", at, diff: { internalNotes: { from: null, to: NOTE }, subject: { from: "Alt", to: "Neu" } } }));
  await dbInternal.$transaction((tx) => appendChangeLog(tx, { orgId, entity: "QUOTE", entityId: "q1", action: "CREATE", actor: "u1", at, diff: { internalNotes: NOTE, subject: "Neu" } }));
});

describe("Änderungsprotokoll für den Prüfzugang", () => {
  it("zeigt dem Inhaber alles, dem Prüfzugang keine internen Notizen", async () => {
    expect(JSON.stringify((await listChangeLog(orgId, {})).rows)).toContain(NOTE);
    const seen = JSON.stringify((await listChangeLog(orgId, {}, { internal: false })).rows);
    expect(seen).not.toContain(NOTE);
    expect(seen).toContain("Neu");
    expect(await changeLogCsv(orgId, {}, { internal: false })).not.toContain(NOTE);
  });
});

describe("Nachweise der Kontrollen", () => {
  it("lassen sich nach dem Anlegen weder ändern noch löschen, auch nicht am Programm vorbei", async () => {
    const report = await dbInternal.controlReport.create({ data: { orgId, kind: "MANUAL", periodKey: at.toISOString(), createdAt: at, actor: "u1", controls: 1, actionCount: 0, hintCount: 0, contentJson: "{}", contentSha256: "x" } });
    const hold = await dbInternal.retentionHold.create({ data: { orgId, year: 2027, active: true, reason: "Einspruch", actor: "u1", createdAt: at } });
    await expect(dbInternal.$executeRawUnsafe(`UPDATE "ControlReport" SET "actionCount" = 9 WHERE "id" = '${report.id}'`)).rejects.toThrow();
    await expect(dbInternal.$executeRawUnsafe(`DELETE FROM "RetentionHold" WHERE "id" = '${hold.id}'`)).rejects.toThrow();
  });

  it("liegen im Prüfpaket", async () => {
    const ctx = { orgId, window: { gte: new Date("2027-01-01T00:00:00Z"), lte: new Date("2027-12-31T22:00:00Z") }, fromDay: "2027-01-01", toDay: "2027-12-31", years: [2027] };
    const counts: Record<string, number> = {};
    for (const t of CONTROL_TABLES) {
      counts[t.file] = 0;
      for await (const rows of t.rows(ctx)) if (rows.length > 0) counts[t.file]!++;
    }
    expect(counts).toMatchObject({ "kontrollberichte.csv": 1, "aufbewahrung.csv": 1, "nummernluecken.csv": 0, "verfahrensdokumentationen.csv": 0 });
  });

  it("Datenbankschutz, Archivprüfung und Verfahrensdokumentation sind angeschlossen", async () => {
    expect(await controlProviders.dbGuard()).toMatchObject({ ok: true, missing: [] });
    expect(await controlProviders.archiveCheck(orgId)).toMatchObject({ checkedAt: null, problems: 0 });
    expect(await controlProviders.procedureDoc(orgId)).toMatchObject({ state: "none" });
  });
});
