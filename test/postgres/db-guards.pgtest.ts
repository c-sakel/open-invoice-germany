import { describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureDbGuards } from "@/lib/db-guards/startup";
import { dbGuardStatus } from "@/lib/db-guards/status";
import { dbGuardScenarios } from "../helpers/db-guard-scenarios";

dbGuardScenarios("postgres");

describe("Programmstart mit mehreren Instanzen (postgres)", () => {
  const drop = () => dbInternal.$executeRawUnsafe('DROP TRIGGER "oig_guard_VatIdCheck_update" ON "VatIdCheck"');

  it("gleichzeitige Starts ergaenzen dieselbe Sperre ohne Fehler; die Entfernung von aussen steht im Protokoll", async () => {
    expect(await ensureDbGuards()).toMatchObject({ ok: true });
    await drop();
    const runs = await Promise.all([1, 2, 3].map(() => ensureDbGuards()));
    expect(runs.every((r) => r.ok)).toBe(true);
    expect(runs.reduce((n, r) => n + r.installed, 0)).toBe(1);
    expect(runs.filter((r) => r.removedOutside)).toHaveLength(1);
    expect((await dbGuardStatus()).ok).toBe(true);
    expect(await dbInternal.changeLog.count({ where: { action: "GUARDS_RESTORED" } })).toBeGreaterThan(0);
  });

  it("haelt ein anderer Vorgang die Tabelle fest, wartet der Start nicht endlos, sondern meldet es", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await drop();
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held = () => {};
    const holding = new Promise<void>((resolve) => (held = resolve));
    const other = dbInternal.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('LOCK TABLE "VatIdCheck" IN ROW EXCLUSIVE MODE');
        held();
        await gate;
      },
      { timeout: 30_000 },
    );
    await holding;
    const started = Date.now();
    const r = await ensureDbGuards();
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(r).toMatchObject({ ok: false, failed: [{ table: "VatIdCheck" }] });
    release();
    await other;
    err.mockRestore();
    expect(await ensureDbGuards()).toMatchObject({ ok: true, installed: 1 });
  });
});
