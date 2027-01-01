/** Phase 16a, Task 6 — Kettenpruefung (Domain) gegen eine In-Memory-Datenquelle. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const broken = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/domain/notifications/hooks", () => ({ onChainBroken: broken, onForeignAnchors: vi.fn() }));
// Belegarchiv im Speicher: Die Pruefstaende („Anker“) liegen ausserhalb der Datenbank.
const archive = vi.hoisted(() => ({ files: new Map<string, string>(), fail: null as null | "read" | "write" }));
vi.mock("@/lib/archive/storage", async (orig) => ({
  ...(await orig<typeof import("@/lib/archive/storage")>()),
  listArchiveDir: async (dir: string) => {
    if (archive.fail === "read") throw new Error("EIO");
    return [...new Set([...archive.files.keys()].filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1).split("/")[0]!))].sort();
  },
  writeArchiveFile: async (path: string, bytes: Buffer) => {
    if (archive.fail === "write") throw new Error("EROFS");
    archive.files.set(path, bytes.toString("utf8"));
    return true;
  },
}));

import { canonicalize, computeEntryHash, computeStoredEntryHash, type ChangeLogPayload } from "@/domain/changelog";
import { CHAIN_VERIFY_BLOCK, verifyOrgChain } from "@/domain/audit/verify-chain";
import { writeAnchor } from "@/domain/audit/anchor";
import type { dbInternal } from "@/lib/db";

interface Row {
  id: number;
  entity: string;
  entityId: string;
  action: string;
  actor: string;
  at: Date;
  diffJson: string;
  prevHash: string;
  hash: string;
}

/** Baut Eintraege exakt wie appendChangeLog (Payload mit at.toISOString(), diffJson = canonicalize). */
function build(n: number): Row[] {
  const rows: Row[] = [];
  let prev = "";
  for (let i = 1; i <= n; i++) {
    const at = new Date(Date.UTC(2090, 0, 1, 0, 0, i));
    const diff = { n: i, text: `Eintrag ${i}` };
    const payload: ChangeLogPayload = { entity: "INVOICE", entityId: `inv-${i}`, action: "UPDATE", actor: "test", at: at.toISOString(), diff };
    const hash = computeEntryHash(prev, payload);
    rows.push({ id: i * 3, entity: "INVOICE", entityId: `inv-${i}`, action: "UPDATE", actor: "test", at, diffJson: canonicalize(diff), prevHash: prev, hash });
    prev = hash;
  }
  return rows;
}

function fakeDb(rows: Row[], previous: { valid: boolean; entries: number; lastHash: string }[] = []) {
  const created: unknown[] = [...previous];
  const db = {
    changeLog: {
      findFirst: async (args: { where: { hash: string } }) => rows.find((r) => r.hash === args.where.hash) ?? null,
      findMany: async (args: { where: { id: { gt: number } }; take: number }) =>
        rows.filter((r) => r.id > args.where.id.gt).sort((a, b) => a.id - b.id).slice(0, args.take),
    },
    // Journalpruefung: Org ohne Journal (keine Buchungen, keine Journal-Protokolleintraege).
    journalEntry: { findMany: async () => [] },
    chainVerification: {
      create: async (args: { data: unknown }) => void created.push(args.data),
      findFirst: async () => [...(previous as { valid: boolean }[])].reverse().find((p) => p.valid) ?? null,
    },
  };
  return { db: db as unknown as typeof dbInternal, created };
}

beforeEach(() => {
  archive.files.clear();
  archive.fail = null;
});

describe("verifyOrgChain", () => {
  it("intakte Kette ist gueltig und wird protokolliert", async () => {
    const rows = build(5);
    const { db, created } = fakeDb(rows);
    const r = await verifyOrgChain("o", "API", db);
    expect(r).toMatchObject({ valid: true, entries: 5, brokenEntryId: null, lastHash: rows[4].hash });
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ orgId: "o", valid: true, entries: 5, trigger: "API" });
  });

  it("leere Kette ist gueltig", async () => {
    const r = await verifyOrgChain("o", "UI", fakeDb([]).db);
    expect(r).toMatchObject({ valid: true, entries: 0, lastHash: "" });
  });

  it("geaenderter diffJson -> Bruch an dieser Zeile, Alarm", async () => {
    const rows = build(5);
    rows[2] = { ...rows[2], diffJson: canonicalize({ n: 3, text: "manipuliert" }) };
    broken.mockClear();
    const r = await verifyOrgChain("o", "API", fakeDb(rows).db);
    expect(r).toMatchObject({ valid: false, brokenEntryId: rows[2].id, entries: 2 });
    expect(broken).toHaveBeenCalledWith("o", expect.objectContaining({ brokenEntryId: rows[2].id }));
  });

  it("geloeschte Zeile -> Bruch an der Folgezeile", async () => {
    const rows = build(5);
    const folge = rows[3].id;
    rows.splice(2, 1);
    const r = await verifyOrgChain("o", "API", fakeDb(rows).db);
    expect(r).toMatchObject({ valid: false, brokenEntryId: folge });
  });

  it("vertauschte Reihenfolge -> Bruch", async () => {
    const rows = build(5);
    const a = rows[1].id;
    const b = rows[2].id;
    rows[1] = { ...rows[1], id: b };
    rows[2] = { ...rows[2], id: a };
    const r = await verifyOrgChain("o", "API", fakeDb(rows).db);
    expect(r.valid).toBe(false);
    expect(r.brokenEntryId).toBe(a); // an Position 2 steht jetzt die urspruengliche Zeile 3 (id a)
  });

  it("Kette ueber die Blockgrenze (> 1000) bleibt gueltig", async () => {
    const rows = build(CHAIN_VERIFY_BLOCK * 2 + 37);
    const r = await verifyOrgChain("o", "SCHEDULER", fakeDb(rows).db);
    expect(r).toMatchObject({ valid: true, entries: rows.length, lastHash: rows[rows.length - 1].hash });
  });

  it("Bruch hinter der Blockgrenze wird gefunden", async () => {
    const rows = build(CHAIN_VERIFY_BLOCK + 5);
    const idx = CHAIN_VERIFY_BLOCK + 2;
    rows[idx] = { ...rows[idx], diffJson: "{}" };
    const r = await verifyOrgChain("o", "SCHEDULER", fakeDb(rows).db);
    expect(r).toMatchObject({ valid: false, brokenEntryId: rows[idx].id, entries: idx });
  });

  it("unparsebarer diffJson ist sofort ein Bruch", async () => {
    const rows = build(4);
    rows[1] = { ...rows[1], diffJson: "{kaputt" };
    const r = await verifyOrgChain("o", "API", fakeDb(rows).db);
    expect(r).toMatchObject({ valid: false, brokenEntryId: rows[1].id, entries: 1 });
  });

  describe("Abschneiden gegenueber der letzten gueltigen Pruefung", () => {
    it("letzte Zeilen geloescht -> Bruch an der letzten verbleibenden Zeile, Alarm", async () => {
      const rows = build(6);
      const prevOk = { valid: true, entries: 6, lastHash: rows[5].hash };
      const truncated = rows.slice(0, 4);
      broken.mockClear();
      const r = await verifyOrgChain("o", "SCHEDULER", fakeDb(truncated, [prevOk]).db);
      expect(r).toMatchObject({ valid: false, brokenEntryId: truncated[3].id, entries: 4 });
      expect(broken).toHaveBeenCalledTimes(1);
    });

    it("alle Zeilen geloescht -> Bruch (id 0)", async () => {
      const rows = build(3);
      const r = await verifyOrgChain("o", "SCHEDULER", fakeDb([], [{ valid: true, entries: 3, lastHash: rows[2].hash }]).db);
      expect(r).toMatchObject({ valid: false, brokenEntryId: 0, entries: 0 });
    });

    it("mittlere Zeile geloescht -> Bruch", async () => {
      const rows = build(6);
      const prevOk = { valid: true, entries: 6, lastHash: rows[5].hash };
      const folge = rows[3].id;
      rows.splice(2, 1);
      const r = await verifyOrgChain("o", "SCHEDULER", fakeDb(rows, [prevOk]).db);
      expect(r).toMatchObject({ valid: false, brokenEntryId: folge });
    });

    it("anderer Hash an der frueheren Endposition -> Bruch; gewachsene Kette bleibt gueltig", async () => {
      const rows = build(6);
      const wrong = await verifyOrgChain("o", "API", fakeDb(rows, [{ valid: true, entries: 4, lastHash: "falsch" }]).db);
      expect(wrong).toMatchObject({ valid: false, brokenEntryId: rows[3].id, entries: 3 });
      const grown = await verifyOrgChain("o", "API", fakeDb(rows, [{ valid: true, entries: 4, lastHash: rows[3].hash }]).db);
      expect(grown).toMatchObject({ valid: true, entries: 6 });
    });

    it("eine fruehere ungueltige Pruefung dient nicht als Anker", async () => {
      const rows = build(3);
      const r = await verifyOrgChain("o", "API", fakeDb(rows, [{ valid: false, entries: 9, lastHash: "x" }]).db);
      expect(r.valid).toBe(true);
    });
  });
});

describe("Pruefstaende im Belegarchiv", () => {
  const names = () => [...archive.files.keys()].sort();
  /** Andere Datenbank mit derselben Firma: in sich stimmig, aber anderer Inhalt ab Eintrag `from`. */
  function other(n: number, from: number): Row[] {
    const rows = build(n);
    let prev = from > 1 ? rows[from - 2]!.hash : "";
    for (const r of rows.slice(from - 1)) {
      const diff = { n: r.id, text: "anderer Inhalt" };
      const hash = computeEntryHash(prev, { entity: r.entity, entityId: r.entityId, action: r.action, actor: r.actor, at: r.at.toISOString(), diff });
      Object.assign(r, { diffJson: canonicalize(diff), prevHash: prev, hash });
      prev = hash;
    }
    return rows;
  }

  it("jede gueltige Pruefung legt Anzahl, Hash, Zeit und Programmversion ab; derselbe Stand am selben Tag nur einmal", async () => {
    const rows = build(3);
    const r = await verifyOrgChain("o", "UI", fakeDb(rows).db);
    expect(r).toMatchObject({ valid: true, anchorFile: "WRITTEN", message: null, anchor: null });
    expect(names()).toHaveLength(1);
    expect(names()[0]).toMatch(new RegExp(`^kettenanker/o/\\d{4}/\\d{8}T\\d{9}Z-3-${rows[2]!.hash}\\.json$`));
    expect(JSON.parse(archive.files.get(names()[0]!)!)).toMatchObject({ kind: "ANCHOR", orgId: "o", entries: 3, lastHash: rows[2]!.hash, appVersion: expect.stringMatching(/^\d+\./), checkedAt: r.checkedAt.toISOString() });
    expect((await verifyOrgChain("o", "UI", fakeDb(rows).db)).anchorFile).toBe("UNCHANGED");
    expect((await verifyOrgChain("o", "UI", fakeDb(build(4)).db)).anchorFile).toBe("WRITTEN");
    expect(names()).toHaveLength(2);
  });

  it("leere Kette, Befund und Probe einer Sicherung legen nichts ab", async () => {
    await verifyOrgChain("o", "UI", fakeDb([]).db);
    await verifyOrgChain("o", "UI", fakeDb([{ ...build(1)[0]!, hash: "falsch" }]).db);
    await verifyOrgChain("o", "CLI", fakeDb(build(2)).db, { writeAnchor: false });
    expect(names()).toEqual([]);
  });

  it("aeltere Datenbank (auch ihre eigenen Pruefungen sind alt): verstaendlicher Befund, kein Bruch der Kette", async () => {
    const rows = build(8);
    await verifyOrgChain("o", "UI", fakeDb(rows.slice(0, 3)).db);
    await verifyOrgChain("o", "UI", fakeDb(rows).db);
    broken.mockClear();
    const { db, created } = fakeDb(rows.slice(0, 5), [{ valid: true, entries: 3, lastHash: rows[2]!.hash }]);
    const r = await verifyOrgChain("o", "UI", db);
    expect(r).toMatchObject({ valid: false, reason: "DATABASE_OLDER", brokenEntryId: null, entries: 5, anchor: { entries: 8, lastHash: rows[7]!.hash }, anchorFile: "SKIPPED" });
    expect(r.matchingAnchorAt).not.toBeNull();
    expect(r.message).toMatch(/^Die Datenbank ist älter als der letzte Prüfstand im Belegarchiv vom .* Uhr: dort 8 Einträge, jetzt 5 Einträge\. Vermutlich wurde eine Sicherung zurückgespielt\./);
    expect(created.at(-1)).toMatchObject({ valid: false, reason: "DATABASE_OLDER" });
    expect(broken).toHaveBeenCalledWith("o", expect.objectContaining({ anchor: expect.objectContaining({ entries: 8 }), message: r.message }));
    expect(names()).toHaveLength(2);
  });

  it("ausgetauschte Datenbank mit gleich vielen oder mehr Eintraegen faellt auf", async () => {
    await verifyOrgChain("o", "UI", fakeDb(build(4)).db);
    const swapped = other(6, 3);
    const r = await verifyOrgChain("o", "UI", fakeDb(swapped).db);
    expect(r).toMatchObject({ valid: false, reason: "ANCHOR_MISMATCH", brokenEntryId: swapped[3]!.id, entries: 6, matchingAnchorAt: null });
    expect(r.message).toContain("anderen Inhalt");
  });

  it("abgeschnittenes Ende bei vorhandener eigener Pruefung bleibt ein Bruch und ist keine Ruecksicherung", async () => {
    const rows = build(5);
    await verifyOrgChain("o", "UI", fakeDb(rows).db);
    const r = await verifyOrgChain("o", "UI", fakeDb(rows.slice(0, 3), [{ valid: true, entries: 5, lastHash: rows[4]!.hash }]).db);
    expect(r).toMatchObject({ valid: false, reason: null, brokenEntryId: rows[2]!.id, anchor: null });
  });

  it("Bestaetigung: aeltere Pruefstaende zaehlen nicht mehr, solange ihr Protokolleintrag da ist", async () => {
    const rows = build(8);
    await verifyOrgChain("o", "UI", fakeDb(rows).db);
    const restored = other(5, 4);
    const confirm = { reason: "Festplatte defekt", confirmedBy: "u1", expectedEntries: 8, expectedHash: rows[7]!.hash };
    await writeAnchor({ orgId: "o", entries: 5, lastHash: restored[4]!.hash, at: new Date(Date.now() + 5), confirmation: confirm });
    expect(await verifyOrgChain("o", "UI", fakeDb(restored).db)).toMatchObject({ valid: true });
    // Noch einmal ein Stand vor der Bestaetigung eingespielt: wieder ein Befund.
    expect(await verifyOrgChain("o", "UI", fakeDb(restored.slice(0, 4)).db)).toMatchObject({ valid: false, reason: "DATABASE_OLDER" });
  });

  it("Archiv nicht lesbar oder nicht beschreibbar: die Pruefung selbst laeuft, der fehlende Pruefstand wird gemeldet", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const fail of ["read", "write"] as const) {
      archive.fail = fail;
      expect(await verifyOrgChain("o", "UI", fakeDb(build(2)).db)).toMatchObject({ valid: true, anchorFile: "FAILED" });
    }
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("Eintraege aus einer anderen Sortierung der Schluessel gelten weiter", async () => {
    const diffJson = '{"b":1,"aa":2}'; // so sortiert ein daenisch eingestellter Server
    const at = new Date("2090-01-01T00:00:00.000Z");
    const hash = computeStoredEntryHash("", { entity: "X", entityId: "1", action: "CREATE", actor: "t", at: at.toISOString(), diffJson });
    const row: Row = { id: 1, entity: "X", entityId: "1", action: "CREATE", actor: "t", at, diffJson, prevHash: "", hash };
    expect(await verifyOrgChain("o", "UI", fakeDb([row]).db)).toMatchObject({ valid: true, entries: 1 });
    expect(await verifyOrgChain("o", "UI", fakeDb([{ ...row, diffJson: '{"b":1,"aa":3}' }]).db)).toMatchObject({ valid: false, brokenEntryId: 1 });
  });
});
