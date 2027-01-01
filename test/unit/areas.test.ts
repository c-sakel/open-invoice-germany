/** Stufen je Bereich: lesen der gespeicherten Rechte, Und/Oder-Regeln, Vorlagen. */
import { describe, expect, it } from "vitest";
import { scopeOfAction, scopeOfSegments } from "@/lib/auth/access-areas";
import { AREAS, NO_RIGHTS, hasScope, parseRights, rightsOf, sameRights } from "@/lib/auth/areas";
import { ROLES, ROLE_RIGHTS, allows, canRead, canWrite, describeGrant } from "@/lib/auth/roles";
import { roleForRights } from "@/components/users/RightsFields";

const scope = (path: string) => scopeOfSegments(path.split("/").filter(Boolean));

describe("gespeicherte Rechte", () => {
  it.each([null, undefined, "", "kaputt", "[]", "\"WRITE\"", "1", "{}", '{"RECHNUNGEN":"write"}', '{"RECHNUNGEN":true}', '{"__proto__":{"RECHNUNGEN":"WRITE"}}', '{"ALLES":"WRITE"}'])("%s gibt keinen Zugriff", (json) => {
    expect(parseRights(json)).toEqual(NO_RIGHTS);
  });

  it("nennt ein Bereich keine Stufe, ist er zu", () => {
    expect(parseRights('{"KUNDEN":"READ","BANK":"WRITE"}')).toEqual(rightsOf("NONE", { KUNDEN: "READ", BANK: "WRITE" }));
  });
});

describe("Regeln", () => {
  const rights = rightsOf("NONE", { KUNDEN: "READ", PROJEKTE: "WRITE" });

  it("aussen und, innen oder; leer heisst nein", () => {
    expect(hasScope(rights, ["KUNDEN"], "READ")).toBe(true);
    expect(hasScope(rights, ["KUNDEN"], "WRITE")).toBe(false);
    expect(hasScope(rights, ["KUNDEN", "PROJEKTE"], "READ")).toBe(true);
    expect(hasScope(rights, ["PROJEKTE", "RECHNUNGEN"], "READ")).toBe(false);
    expect(hasScope(rights, [["RECHNUNGEN", "PROJEKTE"]], "WRITE")).toBe(true);
    expect(hasScope(rightsOf("WRITE"), [], "READ")).toBe(false);
  });

  it("nur Inhaber bleibt nur Inhaber, auch wenn jemand ueberall bearbeiten darf", () => {
    const all = { role: "INDIVIDUELL" as const, rights: rightsOf("WRITE") };
    expect(allows(all, { access: "owner", scope: ["EINSTELLUNGEN"] })).toBe(false);
    expect(allows(all, { access: "work", scope: [] })).toBe(false);
    // Ohne gespeicherte Rechte darf "Eigene Auswahl" nichts; der Inhaber haengt nicht von der Tabelle ab.
    expect(canRead("INDIVIDUELL", "KUNDEN")).toBe(false);
    expect(canWrite({ role: "INHABER", rights: NO_RIGHTS }, "BANK")).toBe(true);
  });

  it("Vorlagen: Mitarbeit bearbeitet, Steuerbuero liest, beide ohne Einstellungen; Nur Zeiten nur Projekte", () => {
    for (const area of AREAS) {
      const open = area !== "EINSTELLUNGEN";
      expect([canWrite("MITARBEIT", area), canRead("STEUERBUERO", area), canWrite("STEUERBUERO", area), canRead("ZEITEN", area)], area).toEqual([open, open, false, area === "PROJEKTE"]);
    }
  });

  it("eine Auswahl, die genau einer Vorlage entspricht, heisst wie die Vorlage", () => {
    for (const r of ROLES.filter((x) => x !== "INHABER" && x !== "INDIVIDUELL" && x !== "PRUEFUNG")) expect(roleForRights(ROLE_RIGHTS[r])).toBe(r);
    expect(roleForRights(rightsOf("WRITE"))).toBe("INDIVIDUELL");
    expect(sameRights(rightsOf("READ"), rightsOf("READ", { BANK: "WRITE" }))).toBe(false);
    expect(describeGrant({ role: "INDIVIDUELL", rights: rightsOf("NONE", { KUNDEN: "READ", BANK: "WRITE" }) })).toBe("Bearbeiten: Bank & Zahlungen. Nur ansehen: Kunden & Produkte.");
  });
});

describe("Zuordnung", () => {
  it("der laengste Pfadanfang zaehlt, neue Unterseiten erben", () => {
    expect(scope("/projekte/abc")).toEqual(["PROJEKTE"]);
    expect(scope("/zeiten/neu/schnell")).toEqual(["PROJEKTE"]);
    expect(scope("/buchhaltung/kasse/abc")).toEqual(["BANK"]);
    expect(scope("/buchhaltung/neue-seite")).toEqual(["STEUERN"]);
    expect(scope("/api/customers/abc/overview")).toEqual(["KUNDEN", "RECHNUNGEN"]);
    // Die Startseite gibt keinen Bereich weiter, ein aehnlicher Name auch nicht.
    expect(scope("/neu")).toBeNull();
    expect(scope("/kundenliste")).toBeNull();
  });

  it("Aktionen: eigene Ausnahme vor Datei, Seite vor Ordner, unbekannt ohne Bereich", () => {
    expect(scopeOfAction("src/app/actions/masterdata.ts", "saveOrganization")).toEqual(["EINSTELLUNGEN"]);
    expect(scopeOfAction("src/app/actions/time.ts", "billTimesAction")).toEqual(["PROJEKTE", "RECHNUNGEN"]);
    expect(scopeOfAction("src/app/kunden/[id]/portal-actions.ts", "x")).toEqual(["KUNDEN", "RECHNUNGEN"]);
    expect(scopeOfAction("src/app/projekte/actions.ts", "x")).toEqual(["PROJEKTE"]);
    for (const f of ["src/app/actions/neu.ts", "src/app/actions/constructor.ts", "src/domain/x.ts", ""]) expect(scopeOfAction(f, "x"), f).toBeNull();
  });
});
