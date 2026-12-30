/** Waechter: Pflicht-Alarme fuer stehende Jobs und veraltete Sicherung (Testjahr 2322). */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { dbInternal } from "@/lib/db";
import { loadDisks, runWatchdog } from "@/domain/system/watchdog";
import { directoryUsage } from "@/domain/system/health";
import { GB, type DiskState } from "@/domain/system/disk";
import { runNotificationsJob } from "@/domain/notifications/job";

const NOW = new Date("2322-06-10T12:00:00.000Z");
const STARTED = new Date("2322-06-01T00:00:00.000Z");
let orgId: string;
let dir: string;
const TYPES = ["SCHEDULER_STALE", "BACKUP_STALE"];
const count = (type: string) => dbInternal.notification.count({ where: { orgId, type } });
const prevStatus = process.env.BACKUP_STATUS_FILE;

beforeAll(async () => {
  orgId = (await dbInternal.organization.create({ data: { legalName: "Waechter GmbH", addressLine1: "A", postalCode: "1", city: "A" } })).id;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "oig-watchdog-"));
});

afterAll(async () => {
  if (prevStatus === undefined) delete process.env.BACKUP_STATUS_FILE;
  else process.env.BACKUP_STATUS_FILE = prevStatus;
  await fs.rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  await dbInternal.notification.deleteMany({ where: { type: { in: TYPES } } });
  await dbInternal.schedulerRun.deleteMany({});
  const status = path.join(dir, "status");
  await fs.writeFile(status, "OK 2322-06-07T01:00:00Z\n");
  process.env.BACKUP_STATUS_FILE = status;
  await dbInternal.notificationSettings.deleteMany({ where: { orgId } });
});

describe("runWatchdog", () => {
  it("ohne In-App-Scheduler (Cron-Betrieb) keine SCHEDULER_STALE, Sicherung wird weiter geprueft", async () => {
    const res = await runWatchdog(NOW, { startedAt: STARTED, jobs: ["fx"], schedulerEnabled: false, disks: [] });
    expect(res.map((f) => f.kind)).toEqual(["BACKUP_STALE"]);
    expect(await count("SCHEDULER_STALE")).toBe(0);
  });

  it("Cron-Betrieb: Job mit frueherem OK-Lauf wird weiter gemeldet, nie gelaufener nicht", async () => {
    await dbInternal.schedulerRun.create({
      data: { job: "fx", status: "OK", trigger: "SCHEDULER", startedAt: new Date("2322-06-10T08:00:00Z"), finishedAt: new Date("2322-06-10T08:01:00Z") },
    });
    const res = await runWatchdog(NOW, { startedAt: STARTED, jobs: ["fx", "cleanup"], schedulerEnabled: false, disks: [] });
    const stale = res.filter((f) => f.kind === "SCHEDULER_STALE");
    expect(stale).toHaveLength(1);
    expect(stale[0]).toMatchObject({ job: "fx" });
  });

  it("meldet stehenden Job und alte Sicherung je einmal, am selben Berliner Tag nicht erneut", async () => {
    await dbInternal.schedulerRun.create({
      data: { job: "fx", status: "OK", trigger: "SCHEDULER", startedAt: new Date("2322-06-10T08:00:00Z"), finishedAt: new Date("2322-06-10T08:01:00Z") },
    });
    const first = await runWatchdog(NOW, { startedAt: STARTED, jobs: ["fx"], disks: [] });
    expect(first.map((f) => f.kind).sort()).toEqual(["BACKUP_STALE", "SCHEDULER_STALE"]);
    expect(await count("SCHEDULER_STALE")).toBe(1);
    expect(await count("BACKUP_STALE")).toBe(1);

    await runWatchdog(new Date(NOW.getTime() + 60 * 60_000), { startedAt: STARTED, jobs: ["fx"], disks: [] });
    expect(await count("SCHEDULER_STALE")).toBe(1);
    expect(await count("BACKUP_STALE")).toBe(1);
  });

  it("Pflicht-Typ wird auch bei enabledTypes = [] zugestellt", async () => {
    await dbInternal.notificationSettings.create({ data: { orgId, enabledTypesJson: "[]" } });
    await dbInternal.schedulerRun.create({
      data: { job: "fx", status: "OK", trigger: "SCHEDULER", startedAt: new Date("2322-06-10T08:00:00Z"), finishedAt: new Date("2322-06-10T08:01:00Z") },
    });
    await runWatchdog(NOW, { startedAt: STARTED, jobs: ["fx"], disks: [] });
    expect(await count("SCHEDULER_STALE")).toBe(1);
    expect(await count("BACKUP_STALE")).toBe(1);
  });

  it("knapper Speicher: Pflicht-Alarm DISK_LOW je Datentraeger und Tag einmal, mit Groessenangaben", async () => {
    await dbInternal.notification.deleteMany({ where: { type: "DISK_LOW" } });
    const low: DiskState = { volumes: ["archive"], freeBytes: GB, totalBytes: 10 * GB, ownBytes: 0, ownComplete: true };
    const opts = { startedAt: STARTED, jobs: [], disks: [low, { ...low, volumes: ["attachments"] as DiskState["volumes"], freeBytes: 5 * GB }] };
    await runWatchdog(NOW, opts);
    await runWatchdog(NOW, opts);
    expect(await count("DISK_LOW")).toBe(1);
    expect(await dbInternal.notification.findFirstOrThrow({ where: { orgId, type: "DISK_LOW" }, select: { title: true, body: true } })).toMatchObject({
      title: "Speicherplatz knapp: 1 GB von 10 GB frei",
      body: expect.stringContaining("Belegt oder reserviert sind 9 GB, davon 0 MB durch die Dateien dieses Programms."),
    });
  });

  it("loadDisks: Belegarchiv und Anhaenge auf demselben Datentraeger sind ein Eintrag samt Eigenanteil", async () => {
    const prev = { a: process.env.ARCHIVE_DIR, b: process.env.ATTACHMENTS_DIR };
    process.env.ARCHIVE_DIR = path.join(dir, "archive");
    process.env.ATTACHMENTS_DIR = path.join(dir, "attachments");
    try {
      // Fehlende Verzeichnisse: nichts ermittelbar, kein Befund.
      expect(await loadDisks("always")).toEqual([]);
      await fs.mkdir(path.join(dir, "archive", "2322"), { recursive: true });
      await fs.mkdir(path.join(dir, "attachments"), { recursive: true });
      await fs.writeFile(path.join(dir, "archive", "2322", "a.pdf"), Buffer.alloc(1500));
      await fs.writeFile(path.join(dir, "attachments", "b"), Buffer.alloc(500));
      const disks = await loadDisks("always");
      expect(disks).toHaveLength(1);
      expect(disks[0]).toMatchObject({ volumes: ["archive", "attachments"], ownBytes: 2000, ownComplete: true });
      expect(disks[0]!.totalBytes).toBeGreaterThan(disks[0]!.freeBytes);
      expect(await directoryUsage(path.join(dir, "archive"), 1)).toMatchObject({ complete: false });
    } finally {
      if (prev.a === undefined) delete process.env.ARCHIVE_DIR;
      else process.env.ARCHIVE_DIR = prev.a;
      if (prev.b === undefined) delete process.env.ATTACHMENTS_DIR;
      else process.env.ATTACHMENTS_DIR = prev.b;
    }
  });

  it("frische Sicherung und frischer Job -> keine Meldung", async () => {
    await fs.writeFile(process.env.BACKUP_STATUS_FILE as string, "OK 2322-06-10T01:00:00Z\n");
    await dbInternal.schedulerRun.create({
      data: { job: "fx", status: "OK", trigger: "SCHEDULER", startedAt: new Date("2322-06-10T11:30:00Z"), finishedAt: new Date("2322-06-10T11:31:00Z") },
    });
    expect(await runWatchdog(NOW, { startedAt: STARTED, jobs: ["fx"], disks: [] })).toEqual([]);
  });

  it("runNotificationsJob ruft den Waechter einmal je Lauf auf (Befund auch ohne Organisationsfilter)", async () => {
    await runNotificationsJob(NOW);
    expect(await count("BACKUP_STALE")).toBe(1);
  }, 60_000); // voller Lauf über alle Organisationen der gemeinsamen Test-DB
});
