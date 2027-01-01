/** Manipulationsschutz beim Programmstart und im Hintergrundlauf: nachruesten, melden, nie den Start aufhalten. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { strictDbGuards } from "../helpers/db-guard-bypass";
import { GUARD_PREFIX } from "@/lib/db-guards/sql";
import { ensureDbGuards, startDbGuards } from "@/lib/db-guards/startup";
import { dbGuardStatus } from "@/lib/db-guards/status";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { dbInternal } from "@/lib/db";

const T = (min: number) => new Date(Date.UTC(2473, 0, 1, 0, min));
let orgId = "";

const drop = (name: string) => dbInternal.$executeRawUnsafe(`DROP TRIGGER "${GUARD_PREFIX}${name}"`);
const restored = () => dbInternal.changeLog.findMany({ where: { orgId, action: "GUARDS_RESTORED" }, orderBy: { id: "asc" } });

beforeAll(async () => {
  strictDbGuards(true);
  orgId = (await dbInternal.organization.create({ data: { legalName: "Schutz GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
});
afterAll(() => strictDbGuards(false));
beforeEach(async () => {
  await ensureDbGuards(T(0));
});

describe("Manipulationsschutz im Betrieb", () => {
  it("vollstaendig: aendert nichts und schreibt nichts ins Protokoll", async () => {
    const status = await dbGuardStatus();
    expect(status).toMatchObject({ ok: true, missing: [] });
    expect(status.expected).toBeGreaterThan(100);
    expect(status.active).toBe(status.expected);
    expect(await ensureDbGuards(T(1))).toEqual({ ok: true, installed: 0, failed: [], removedOutside: false });
    expect(await restored()).toHaveLength(0);
  });

  it("von aussen entfernte oder veraenderte Sperren kommen zurueck und stehen im Aenderungsprotokoll", async () => {
    await drop("ChangeLog_update");
    // Gleicher Name, aber wirkungslos: in einer Transaktion, damit beide Befehle dieselbe Verbindung nutzen.
    await dbInternal.$transaction([drop("JournalLine_delete"), dbInternal.$executeRawUnsafe(`CREATE TRIGGER "${GUARD_PREFIX}JournalLine_delete" BEFORE DELETE ON "JournalLine" BEGIN SELECT 1; END`)]);
    expect(await dbGuardStatus()).toMatchObject({ ok: false, missing: expect.arrayContaining([`${GUARD_PREFIX}ChangeLog_update`, `${GUARD_PREFIX}JournalLine_delete`]) });
    expect(await ensureDbGuards(T(2))).toMatchObject({ ok: true, installed: 2, removedOutside: true });
    expect((await dbGuardStatus()).ok).toBe(true);
    const [entry] = await restored();
    expect(JSON.parse(entry!.diffJson)).toMatchObject({ count: 2, lastComplete: T(0).toISOString() });
    expect((await verifyOrgChain(orgId, "UI")).valid).toBe(true);
  });

  it("nach einem Update der Datenbank gehoert das Nachruesten zum Ablauf: kein Eintrag", async () => {
    const before = (await restored()).length;
    await dbInternal.$executeRawUnsafe(`UPDATE "_prisma_migrations" SET "finished_at" = ${T(5).getTime()} WHERE "migration_name" LIKE '20270102100000%'`);
    await drop("ChangeLog_update");
    expect(await ensureDbGuards(T(6))).toMatchObject({ ok: true, installed: 1, removedOutside: false });
    expect(await restored()).toHaveLength(before);
    // Danach zaehlt wieder der neue Stand.
    await drop("ChangeLog_update");
    expect(await ensureDbGuards(T(7))).toMatchObject({ removedOutside: true });
  });

  it("laesst sich eine Sperre nicht einrichten: Meldung an die Firma, kein Fehler nach aussen", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await drop("ChangeLog_update");
    const tx = vi.spyOn(dbInternal, "$transaction").mockRejectedValue(new Error("permission denied"));
    const r = await ensureDbGuards(T(8));
    tx.mockRestore();
    expect(r).toMatchObject({ ok: false, failed: [{ table: "ChangeLog", error: "permission denied" }] });
    expect(err.mock.calls.flat().join(" ")).toContain("permission denied");
    err.mockRestore();
    const note = await dbInternal.notification.findFirstOrThrow({ where: { orgId, type: "DB_GUARDS_MISSING" } });
    expect(note.title).toBe("Schutz der Datenbank vor Änderungen unvollständig");
    expect(await ensureDbGuards(T(9))).toMatchObject({ ok: true, installed: 1 });
  });

  it("der Start wartet hoechstens die angegebene Zeit und versucht es nach einem Fehler erneut", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const never = startDbGuards(1000, () => new Promise(() => void calls++));
      await vi.advanceTimersByTimeAsync(1000);
      await never;
      const results = [false, false, true];
      const ensure = vi.fn(async () => ({ ok: results.shift() ?? true, installed: 0, failed: [], removedOutside: false }));
      await startDbGuards(1000, ensure);
      expect(ensure).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(ensure).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(600_000);
      expect(ensure).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
