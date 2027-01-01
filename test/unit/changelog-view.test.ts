/** Änderungsprotokoll in Alltagsdeutsch: jede gespeicherte Form bleibt lesbar, Verborgenes bleibt verborgen. */
import { describe, expect, it } from "vitest";
import { actionLabel, describeChange } from "@/domain/changelog-view/describe";
import { changeValue } from "@/domain/changelog-view/fields";
import { actionsOf, CHANGE_ACTIONS, CHANGE_AREAS, CHANGE_KINDS, CHANGE_TARGETS, entitiesOf } from "@/domain/changelog-view/labels";
import { changeLogQueryString, parseChangeLogQuery, toChangeLogFilter } from "@/lib/changelog-query";
import { changeLogFilterSchema } from "@/schemas/changelog";

const ctx = { nameOf: (entity: string, id: string) => (entity === "CUSTOMER" && id === "k1" ? "Muster GmbH" : undefined) };
const pairs = (d: ReturnType<typeof describeChange>) => d.changes.map((c) => [c.label, c.from, c.to]);

describe("describeChange", () => {
  it("einheitliche Form: alter und neuer Wert, Reihenfolge wie in der Feldliste", () => {
    const d = describeChange("PRODUCT", "UPDATE", { name: "Brot", changes: { taxRate: { from: 19, to: 7 }, netPriceCents: { from: 4990, to: 5990 } } }, ctx);
    expect(d.name).toBe("Brot");
    expect(pairs(d)).toEqual([["Preis", "49,90\u00a0€", "59,90\u00a0€"], ["Steuersatz", "19 %", "7 %"]]);
  });
  it("Geheimnisse: nur die Tatsache", () => {
    const d = describeChange("USER", "PASSWORD", { name: "a@example.com", changes: { passwordHash: { changed: true } } }, ctx);
    expect(d.changes).toEqual([{ field: "passwordHash", label: "Passwort", from: "", to: "", hidden: true }]);
  });
  it("ältere Formen: before/after, from/to, einzelne Felder, geänderte Feldnamen", () => {
    expect(pairs(describeChange("SETTINGS", "UPDATE", { before: { prefix: "A-", seqPadding: 4 }, after: { prefix: "B-", seqPadding: 4 } }, ctx))).toEqual([["Anfang der Nummer", "A-", "B-"]]);
    expect(pairs(describeChange("FISCAL_YEAR", "TAXATION", { year: 2026, from: "IST", to: "SOLL" }, ctx))).toEqual([["Besteuerung", "Ist (nach Zahlung)", "Soll (nach Rechnung)"]]);
    expect(pairs(describeChange("QUOTE", "STATUS_ACCEPTED", { from: "SENT", to: "ACCEPTED", note: null }, ctx))).toEqual([["Status", "Versendet", "Angenommen"]]);
    expect(pairs(describeChange("INCOMING_INVOICE", "UPDATE", { manual: { from: null, to: { currency: "USD", grossCents: 2000 } } }, ctx))).toEqual([["Währung", "leer", "USD"], ["Brutto", "leer", "20,00\u00a0$"]]);
    expect(describeChange("INVOICE", "UPDATE", { changedFields: ["issueDate", "headerText"], lineCount: null }, ctx).facts).toEqual([{ label: "Geänderte Angaben", value: "Belegdatum, Kopftext" }]);
  });
  it("Bankverbindung nennt, wem sie gehört; Rechte stehen in Worten", () => {
    expect(describeChange("SETTINGS", "BANK_DETAILS", { target: "ORGANIZATION", changes: { iban: { from: null, to: "DE02" } } }, ctx).name).toBe("Bankverbindung der Firma");
    const rights = { from: null, to: { RECHNUNGEN: "WRITE", BELEGE: "READ", BANK: "NONE" } };
    expect(pairs(describeChange("USER", "UPDATE_RIGHTS", { email: "a@example.com", rights }, ctx))[0]![2]).toMatch(/Bearbeiten.*Ansehen/);
  });
  it("Unlesbares wirft nicht", () => {
    for (const v of [null, 5, "x", [], {}]) expect(describeChange("INVOICE", "UPDATE", v, ctx)).toEqual({ name: null, changes: [], facts: [] });
  });
});

describe("changeValue", () => {
  it.each([
    ["netPriceCents", -5, "-0,05\u00a0€"], ["unitNetPriceMilliCents", 200, "0,002 €"], ["rateBp", 127, "1,27 %"], ["discountPermille", 25, "2,5 %"], ["rateMicros", 1084000, "1,084"], ["minutes", 90, "1 Std. 30 Min."], ["year", 2027, "2027"],
    ["day", "2027-01-04", "04.01.2027"], ["validFrom", "2026-12-31T23:00:00.000Z", "01.01.2027"], ["revokedAt", "2026-12-31T23:30:00.000Z", "01.01.2027, 00:30 Uhr"], ["smallBusiness", true, "Ja"], ["city", "", "leer"], ["customerId", "k1", "Muster GmbH"], ["customerId", "weg", "weg"],
  ])("%s %s", (field, v, out) => expect(changeValue(field, v, ctx).replaceAll("\u00a0", " ")).toBe(out.replaceAll("\u00a0", " ")));
  it("Positionen: eine Zeile je Eintrag", () => {
    expect(changeValue("lines", [{ position: 1, description: "Wartung", quantityMilli: 1000 }, { position: 2, description: "Anfahrt", quantityMilli: 2000 }], ctx).split("\n")).toHaveLength(2);
  });
});

describe("Beschriftungen und Filter", () => {
  it("jeder Bereich und jede Gruppe hat Einträge; Unbekanntes bleibt verständlich", () => {
    for (const a of Object.keys(CHANGE_AREAS) as (keyof typeof CHANGE_AREAS)[]) expect(entitiesOf(a).length).toBeGreaterThan(0);
    for (const k of Object.keys(CHANGE_KINDS) as (keyof typeof CHANGE_KINDS)[]) expect(actionsOf(k).length).toBeGreaterThan(0);
    for (const t of Object.values(CHANGE_TARGETS)) expect(t.label).toMatch(/^[A-ZÄÖÜ]/);
    for (const a of Object.values(CHANGE_ACTIONS)) expect(a.label).not.toMatch(/_/);
    expect(actionLabel("STATUS_ACCEPTED")).toBe("Status: Angenommen");
    expect(actionLabel("KUENFTIG")).toBe("geändert");
  });
  it("Adresszeile: Ungültiges entfällt, Tage gelten in deutscher Zeit, ein neuer Filter beginnt vorn", () => {
    const q = parseChangeLogQuery({ q: " RE-1 ", von: "2027-01-01", bis: "2027-02-30", bereich: "quatsch", aktion: "neu", seite: "3", wer: ["u1", "u2"] });
    expect(q).toEqual({ q: "RE-1", wer: "u1", bereich: "", aktion: "neu", von: "2027-01-01", bis: "", seite: 3 });
    const f = changeLogFilterSchema.parse(toChangeLogFilter(q));
    expect(f).toMatchObject({ q: "RE-1", actor: "u1", kind: "neu", offset: 100, limit: 50 });
    expect(f.from?.toISOString()).toBe("2026-12-31T23:00:00.000Z");
    expect(changeLogQueryString(q, { bereich: "stamm" })).toBe("?q=RE-1&wer=u1&bereich=stamm&aktion=neu&von=2027-01-01");
    expect(toChangeLogFilter(parseChangeLogQuery({ q: "x" }))).not.toHaveProperty("q");
  });
});
