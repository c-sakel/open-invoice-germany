/** Jede Tabelle der Datenbank ist fuer die Datenueberlassung eingestuft: im Pruefpaket oder begruendet nicht. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EXPORT_COVERAGE } from "@/domain/audit/export-coverage";
import { ALL_PACKAGE_TABLES } from "@/domain/audit/export";

const models = [...readFileSync("prisma/schema.prisma", "utf8").matchAll(/^model (\w+) \{/gm)].map((m) => m[1]);

describe("Einstufung für die Datenüberlassung", () => {
  it("kennt jede Tabelle aus dem Schema und keine andere", () => {
    const known = Object.keys(EXPORT_COVERAGE);
    const missing = models.filter((m) => !known.includes(m));
    expect(missing, "Neue Tabelle: in src/domain/audit/export-coverage.ts eintragen, als Datei im Prüfpaket oder mit Begründung, warum sie nicht steuerlich bedeutsam ist").toEqual([]);
    expect(known.filter((m) => !models.includes(m))).toEqual([]);
  });

  it("nennt nur Dateien, die es im Paket gibt, und jede Datei mindestens einmal", () => {
    const files = new Set(ALL_PACKAGE_TABLES.map((t) => t.file));
    const named = new Set(Object.values(EXPORT_COVERAGE).flatMap((c) => ("files" in c ? c.files : [])));
    expect([...named].filter((f) => !files.has(f))).toEqual([]);
    // Ohne eigene Tabelle in der Datenbank: Erklaerung der Steuerschluessel.
    expect([...files].filter((f) => !named.has(f))).toEqual(["steuerschluessel.csv"]);
  });

  it("begründet jede Auslassung in Worten", () => {
    for (const [model, c] of Object.entries(EXPORT_COVERAGE)) if ("reason" in c) expect(c.reason.length, model).toBeGreaterThan(20);
  });

  it("Schlüssel und Verknüpfungen zeigen auf vorhandene Spalten", () => {
    const byFile = new Map(ALL_PACKAGE_TABLES.map((t) => [t.file, t]));
    expect(byFile.size).toBe(ALL_PACKAGE_TABLES.length);
    expect(new Set(ALL_PACKAGE_TABLES.map((t) => t.name)).size).toBe(ALL_PACKAGE_TABLES.length);
    for (const t of ALL_PACKAGE_TABLES) {
      const names = t.columns.map((c) => c.name);
      expect(new Set(names).size, t.file).toBe(names.length);
      for (const ref of t.refs ?? []) {
        const target = byFile.get(ref.file);
        expect(target, `${t.file} -> ${ref.file}`).toBeDefined();
        const key = target!.columns.slice(0, target!.key ?? 0).map((c) => c.name);
        expect(key.length, `${t.file} -> ${ref.file}`).toBe(ref.columns.length);
        for (const c of ref.columns) expect(names, t.file).toContain(c);
        // Verknuepfte Spalten haben dieselbe Art, sonst scheitert der Import in der Pruefsoftware.
        const to = ref.to ?? key;
        expect([...to].sort(), `${t.file} -> ${ref.file}`).toEqual([...key].sort());
        ref.columns.forEach((c, i) => expect(t.columns.find((x) => x.name === c)!.type, `${t.file}.${c}`).toBe(target!.columns.find((x) => x.name === to[i])!.type));
      }
    }
  });
});
