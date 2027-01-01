/** Ruecksicherung: Die Datenbank ist aelter als der Pruefstand im Belegarchiv; der Inhaber bestaetigt das mit einer Begruendung. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: orgStore.id }) }));
vi.mock("@/lib/auth/require-session", async (orig) => ({ ...(await orig<typeof import("@/lib/auth/require-session")>()), requireSessionActor: async () => "inhaber-1" }));

import { POST as Confirm } from "@/app/api/settings/audit/chain/confirm/route";
import { GET as History } from "@/app/api/settings/audit/chain/route";
import { appendChangeLog } from "@/domain/audit";
import { ANCHOR_DIR, listAnchors, writeAnchor } from "@/domain/audit/anchor";
import { runAuditJob, verifyOrgChain } from "@/domain/audit/verify-chain";
import { routeAccess } from "@/lib/auth/access-routes";
import { archiveRoot } from "@/lib/archive/storage";
import { dbInternal } from "@/lib/db";

const REASON = "Festplatte defekt, Sicherung vom Vortag eingespielt";
let orgId = "";

async function log(n: number, text = "Eintrag"): Promise<void> {
  for (let i = 0; i < n; i++) {
    await dbInternal.$transaction((tx) => appendChangeLog(tx, { orgId, entity: "CUSTOMER", entityId: `k${i}`, action: "UPDATE", actor: "t", at: new Date(Date.UTC(2471, 0, 1, 0, 0, i)), diff: { text, i } }));
  }
}

/** Spielt den Stand nach `keep` Eintraegen wieder ein: neuere Eintraege und ihre Pruefungen gibt es dort nicht. */
async function restoreTo(keep: number): Promise<void> {
  const rows = await dbInternal.changeLog.findMany({ where: { orgId }, orderBy: { id: "asc" }, select: { id: true }, skip: keep });
  await dbInternal.changeLog.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
  await dbInternal.chainVerification.deleteMany({ where: { orgId, entries: { gt: keep } } });
}

const confirm = (body: unknown) => Confirm(new Request("http://x/api/settings/audit/chain/confirm", { method: "POST", body: JSON.stringify(body) }));

beforeEach(async () => {
  orgId = (await dbInternal.organization.create({ data: { legalName: "Anker GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt", vatId: "DE111111111" }, select: { id: true } })).id;
  orgStore.id = orgId;
});

describe("Ruecksicherung bestaetigen", () => {
  it("nur der Inhaber erreicht die Route", () => {
    expect(routeAccess("POST", "/api/settings/audit/chain/confirm")).toBe("owner");
  });

  it("aeltere Datenbank: Meldung, Bestaetigung mit Begruendung, danach wieder gueltig; Begruendung in Protokoll und Archiv", async () => {
    await log(3);
    expect(await verifyOrgChain(orgId, "UI")).toMatchObject({ valid: true, anchorFile: "WRITTEN" });
    await log(4);
    await verifyOrgChain(orgId, "UI");
    await restoreTo(3);

    expect(await verifyOrgChain(orgId, "SCHEDULER")).toMatchObject({ valid: false, reason: "DATABASE_OLDER", entries: 3, anchor: { entries: 7 } });
    const note = await dbInternal.notification.findFirstOrThrow({ where: { orgId, type: "CHAIN_BROKEN" } });
    expect(note).toMatchObject({ title: "Datenbank passt nicht zum letzten Prüfstand", link: "/einstellungen/pruefung" });
    expect(note.body).toContain("Vermutlich wurde eine Sicherung zurückgespielt");
    const history = (await (await History(new Request("http://x/api/settings/audit/chain?limit=1"))).json()) as { data: { reason: string }[] };
    expect(history.data[0]!.reason).toBe("DATABASE_OLDER");

    expect((await confirm({ reason: "kurz" })).status).toBe(400);
    expect((await confirm({})).status).toBe(400);
    const res = await confirm({ reason: `  ${REASON}  ` });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: unknown }).data).toMatchObject({ valid: true, entries: 4 });

    const entry = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId, action: "RESTORE_CONFIRMED" } });
    expect(entry.actor).toBe("inhaber-1");
    expect(JSON.parse(entry.diffJson)).toMatchObject({ reason: REASON, finding: "DATABASE_OLDER", anchorEntries: 7, databaseEntries: 3 });
    const file = (await listAnchors(orgId)).find((a) => a.confirmation)!;
    expect(file).toMatchObject({ entries: 4, lastHash: entry.hash });
    expect(JSON.parse(fs.readFileSync(path.join(archiveRoot(), file.path), "utf8"))).toMatchObject({ kind: "CONFIRMATION", reason: REASON, confirmedBy: "inhaber-1", expectedEntries: 7 });

    // Weiterarbeiten geht, und ein zweites Mal gibt es nichts zu bestaetigen.
    await log(5, "danach");
    expect(await verifyOrgChain(orgId, "UI")).toMatchObject({ valid: true, entries: 9 });
    expect((await confirm({ reason: REASON })).status).toBe(409);
    expect(await dbInternal.changeLog.count({ where: { orgId, action: "RESTORE_CONFIRMED" } })).toBe(1);
  });

  it("nach der Ruecksicherung weitergearbeitet: anderer Inhalt als im Pruefstand, ebenfalls bestaetigbar", async () => {
    await log(5);
    await verifyOrgChain(orgId, "UI");
    await restoreTo(2);
    await log(6, "neu erfasst");
    expect(await verifyOrgChain(orgId, "UI")).toMatchObject({ valid: false, reason: "ANCHOR_MISMATCH", entries: 8 });
    expect((await confirm({ reason: REASON })).status).toBe(200);
    expect(await verifyOrgChain(orgId, "UI")).toMatchObject({ valid: true });
  });

  it("ein wirklich veraendertes Protokoll laesst sich nicht wegbestaetigen", async () => {
    await log(4);
    await verifyOrgChain(orgId, "UI");
    const row = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId }, orderBy: { id: "asc" } });
    await dbInternal.changeLog.update({ where: { id: row.id }, data: { diffJson: '{"text":"veraendert"}' } });
    const res = await confirm({ reason: REASON });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("NOT_CONFIRMABLE");
    expect(await dbInternal.changeLog.count({ where: { orgId, action: "RESTORE_CONFIRMED" } })).toBe(0);
  });

  it("vorgehende Serveruhr: die Bestaetigung zaehlt trotzdem", async () => {
    await log(3);
    await verifyOrgChain(orgId, "UI");
    const dir = path.join(archiveRoot(), ANCHOR_DIR, orgId);
    const year = fs.readdirSync(dir)[0]!;
    const name = fs.readdirSync(path.join(dir, year))[0]!;
    fs.mkdirSync(path.join(dir, "2471"));
    fs.renameSync(path.join(dir, year, name), path.join(dir, "2471", name.replace(/^\d{8}/, "24710101")));
    await restoreTo(1);
    expect((await confirm({ reason: REASON })).status).toBe(200);
    expect(await verifyOrgChain(orgId, "UI")).toMatchObject({ valid: true });
  });

  it("ganze Datenbank ersetzt: Pruefstaende unbekannter Firmen im Archiv werden einmal gemeldet", async () => {
    const real = process.env.ARCHIVE_DIR;
    process.env.ARCHIVE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "oig-anker-"));
    try {
      await writeAnchor({ orgId: "frueherefirma1", entries: 5, lastHash: "a".repeat(64), at: new Date() });
      await runAuditJob(new Date());
      await runAuditJob(new Date());
      const notes = await dbInternal.notification.findMany({ where: { orgId, type: "CHAIN_BROKEN" } });
      expect(notes.map((n) => n.title)).toEqual(["Belegarchiv gehört zu einer anderen Datenbank"]);
    } finally {
      fs.rmSync(process.env.ARCHIVE_DIR!, { recursive: true, force: true });
      process.env.ARCHIVE_DIR = real;
    }
  });
});
