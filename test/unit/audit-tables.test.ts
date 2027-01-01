/** Feldlisten des Änderungsprotokolls gegen das Datenbankschema: jedes Feld ist bewusst eingestuft, Geheimnisse nie mit Inhalt. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AUDIT_TABLES, type AuditTable } from "@/domain/audit/logged-fields";
import { changesOf } from "@/domain/audit/record";
import { changeFieldLabel } from "@/domain/changelog-view/fields";
import { CHANGE_TARGETS } from "@/domain/changelog-view/labels";

const schema = readFileSync(path.resolve(__dirname, "../../prisma/schema.prisma"), "utf8");
const SCALAR = new Set(["String", "Int", "Float", "Boolean", "DateTime", "BigInt", "Decimal", "Bytes", "Json"]);

function scalarFields(model: string): string[] {
  const name = model.charAt(0).toUpperCase() + model.slice(1);
  const body = new RegExp(`^model ${name} \\{([\\s\\S]*?)^\\}`, "m").exec(schema)?.[1];
  if (!body) throw new Error(`Modell ${name} fehlt`);
  return [...body.matchAll(/^ {2}(\w+) +(\w+)(\[\])?\??/gm)].filter((m) => SCALAR.has(m[2]!)).map((m) => m[1]!);
}

const SECRET = /Enc$|Hash$|[sS]ecret|[pP]assword|[tT]oken|Hmac$/;

describe.each(Object.entries(AUDIT_TABLES) as [string, AuditTable][])("%s", (_key, t) => {
  const lists = [...t.value, ...(t.changed ?? []), ...(t.skip ?? [])];

  it("jedes Feld steht in genau einer Liste", () => {
    const fields = scalarFields(t.model);
    expect(fields.filter((f) => !lists.includes(f)), "Neues Feld: bitte in src/domain/audit/logged-fields.ts einstufen").toEqual([]);
    expect(lists.filter((f) => !fields.includes(f)), "Dieses Feld gibt es nicht mehr").toEqual([]);
    expect(lists.filter((f, i) => lists.indexOf(f) !== i)).toEqual([]);
  });

  it("Geheimnisse stehen nie mit Inhalt im Protokoll", () => {
    // Prüfwert der bestätigten DATEV-Einstellungen: kein Geheimnis.
    expect(t.value.filter((f) => SECRET.test(f) && f !== "confirmedHash")).toEqual([]);
  });

  it("Ziel und alle Felder haben einen deutschen Namen", () => {
    expect(CHANGE_TARGETS[t.entity]).toBeDefined();
    expect([...t.value, ...(t.changed ?? [])].filter((f) => changeFieldLabel(f) === null)).toEqual([]);
  });
});

describe("changesOf", () => {
  it("nennt nur Unterschiede; verborgene Felder ohne Inhalt", () => {
    expect(changesOf({ values: { a: 1, b: "x" }, hidden: { s: "alt", n: "gleich" } }, { values: { a: 2, b: "x" }, hidden: { s: "neu", n: "gleich" } })).toEqual({ a: { from: 1, to: 2 }, s: { changed: true } });
  });
  it("neu: überall von leer; gelöscht: überall nach leer", () => {
    expect(changesOf(null, { values: { a: 1, leer: null }, hidden: { s: "x" } })).toEqual({ a: { from: null, to: 1 }, s: { changed: true } });
    expect(changesOf({ values: { a: 1 }, hidden: {} }, null)).toEqual({ a: { from: 1, to: null } });
  });
});
