/**
 * Pruefzugang: schreibt nirgends, sieht nur die Positivliste, Zeitraum in der Adresse wird begrenzt. Geprueft werden alle Aktionen,
 * Seiten und Routen der Anwendung, nicht eine Auswahl: was neu dazukommt, ist fuer den Pruefer gesperrt.
 */
import { describe, expect, it } from "vitest";
import { createActionsFor } from "@/components/shell/CreateMenu";
import { mobileItemsFor } from "@/components/shell/BottomNav";
import { navGroupsFor } from "@/components/shell/Sidebar";
import { PACKAGE_STEPS, packagePercent } from "@/domain/audit/package-steps";
import { ACTION_ACCESS, actionNeed } from "@/lib/auth/access-actions";
import { PAGE_ACCESS, ROUTE_ACCESS, auditorLimit, canAccess, routeNeed } from "@/lib/auth/access-routes";
import { AUDITOR_HOME, AUDITOR_PATHS, clampAuditorQuery } from "@/lib/auth/auditor";
import { allows } from "@/lib/auth/roles";
import { findPages } from "@/lib/nav";
import { inviteUserSchema, memberRightsSchema } from "@/schemas/user";

const may = (method: string, path: string) => allows("PRUEFUNG", routeNeed(method, path));
const open = (a: string) => a === "public" || a === "self";

/** Seiten anderer Teile der Pruefung, die auf der Liste stehen, sobald es sie gibt. */
const LATER = ["/einstellungen/pruefung/protokoll", "/api/settings/audit/log", "/api/settings/procedure-doc/[version]"];

describe("Prüfzugang", () => {
  it("keine einzige Server-Aktion ist erlaubt, außer denen ohne Anmeldung", () => {
    const allowed = Object.entries(ACTION_ACCESS).flatMap(([file, names]) => Object.entries(names).filter(([name, a]) => a !== "public" && allows("PRUEFUNG", actionNeed({ file, name }))).map(([name]) => `${file}#${name}`));
    expect(allowed).toEqual([]);
    expect(allows("PRUEFUNG", actionNeed(null))).toBe(false);
    expect(allows("PRUEFUNG", actionNeed({ file: "src/app/actions/neu.ts", name: "neuAction" }))).toBe(false);
  });

  it("schreibende Routen sind gesperrt, außer dem eigenen Konto und dem Kundenportal", () => {
    const allowed = Object.entries(ROUTE_ACCESS).flatMap(([p, ms]) => Object.entries(ms).filter(([m, a]) => m !== "GET" && !open(a) && may(m, p)).map(([m]) => `${m} ${p}`));
    expect(allowed).toEqual([]);
    const own = Object.entries(ROUTE_ACCESS).flatMap(([p, ms]) => Object.entries(ms).filter(([, a]) => a === "self").map(() => p));
    expect(own.every((p) => p.startsWith("/api/account/"))).toBe(true);
    for (const m of ["POST", "PUT", "PATCH", "DELETE"]) for (const p of Object.keys(AUDITOR_PATHS)) if (!p.startsWith("/api/account/")) expect(may(m, p), `${m} ${p}`).toBe(false);
  });

  it("lesbar ist genau die Positivliste", () => {
    const pages = Object.entries(PAGE_ACCESS).filter(([p, a]) => !open(a) && may("GET", p)).map(([p]) => p);
    const routes = Object.entries(ROUTE_ACCESS).filter(([p, ms]) => ms.GET && !open(ms.GET) && may("GET", p)).map(([p]) => p);
    expect([...pages, ...routes].sort()).toEqual(Object.keys(AUDITOR_PATHS).filter((p) => !LATER.includes(p) || p in PAGE_ACCESS || p in ROUTE_ACCESS).sort());
    for (const p of ["/", "/kunden/abc", "/projekte", "/zeiten", "/einstellungen", "/einstellungen/benutzer", "/einstellungen/api", "/einstellungen/pruefung", "/einstellungen/pruefung/export", "/emails", "/aufgaben", "/benachrichtigungen", "/api/search", "/api/settings/audit/packages", "/api/settings/audit/packages/abc/file", "/rechnungen/neu", "/rechnungen/abc/bearbeiten", "/seite/ohne/eintrag"]) expect(may("GET", p), p).toBe(false);
  });

  it("andere Rollen merken von der Liste nichts", () => {
    expect([allows("STEUERBUERO", routeNeed("GET", "/kunden/abc")), allows("STEUERBUERO", routeNeed("GET", AUDITOR_HOME)), allows("INHABER", routeNeed("GET", AUDITOR_HOME)), allows("ZEITEN", routeNeed("GET", "/rechnungen"))]).toEqual([true, false, true, false]);
  });

  it("Menü: eigene Startseite, kein Knopf zum Anlegen, nur erlaubte Seiten", () => {
    const groups = navGroupsFor("PRUEFUNG", true);
    const links = groups.flatMap((g) => g.items.map((i) => i.href));
    expect(groups[0]!.href).toBe(AUDITOR_HOME);
    expect(links.every((h) => h === "/einstellungen" || canAccess("PRUEFUNG", h))).toBe(true);
    expect(links).toContain("/buchhaltung/journal");
    expect(groups.at(-1)!.href).toBe("/einstellungen/konto");
    expect(createActionsFor("PRUEFUNG")).toEqual([]);
    expect(mobileItemsFor("PRUEFUNG")[0]!.href).toBe(AUDITOR_HOME);
    for (const r of ["INHABER", "STEUERBUERO", "MITARBEIT"] as const) expect(navGroupsFor(r, true).flatMap((g) => g.items.map((i) => i.href))).not.toContain(AUDITOR_HOME);
    expect(findPages("gdpdu").map((p) => p.href)).toEqual(["/einstellungen/pruefung"]);
  });
});

describe("Zeitraum in der Adresse", () => {
  const years = { from: 2024, to: 2025 };
  const clamp = (path: string, query = "") => {
    const r = clampAuditorQuery(auditorLimit("GET", path)!, new URLSearchParams(query), years);
    return r === null ? null : r.toString();
  };

  it("ohne Angabe gelten die Jahre der Prüfung", () => {
    expect(clamp("/rechnungen")).toBe("from=2024-01-01&to=2025-12-31");
    expect(clamp("/buchhaltung/journal")).toBe("year=2025");
    expect(clamp("/buchhaltung/offene-posten")).toBe("stichtag=2025-12-31");
    expect(clamp("/buchhaltung/umsaetze")).toBe("von=2025-01-01&bis=2025-12-31");
    expect(clamp("/buchhaltung/fahrten")).toBe("jahr=2025");
  });

  it("innerhalb bleibt die Adresse, wie sie ist; außerhalb wird begrenzt, übrige Filter bleiben", () => {
    expect(clamp("/rechnungen", "from=2024-03-01&to=2024-03-31&q=Muster")).toBeNull();
    expect(clamp("/rechnungen", "q=Muster&from=2020-01-01&to=2030-01-01")).toBe("q=Muster&from=2024-01-01&to=2025-12-31");
    expect(clamp("/buchhaltung/journal", "year=2023")).toBe("year=2024");
    expect(clamp("/buchhaltung/journal", "year=2024&month=3")).toBeNull();
    expect(clamp("/buchhaltung/offene-posten", "stichtag=2026-06-30")).toBe("stichtag=2025-12-31");
  });

  it("ungültige, doppelte und vertauschte Angaben heben die Grenze nicht auf", () => {
    for (const q of ["from=2024-02-31&to=2025-12-31", "from=heute&to=2025-12-31", "from=2024-01-01&from=1990-01-01&to=2025-12-31", "from=2025-12-31&to=2024-01-01"]) expect(clamp("/rechnungen", q), q).toBe("from=2024-01-01&to=2025-12-31");
    for (const q of ["year=", "year=99999", "year=2025&year=2001", "year=abcd"]) expect(clamp("/buchhaltung/journal", q), q).toBe("year=2025");
  });
});

describe("Eingabe", () => {
  const base = { email: "pruefung@example.com", role: "PRUEFUNG" as const, accessUntil: "2027-03-01", auditFromYear: 2024, auditToYear: 2026 };
  const message = (v: object) => inviteUserSchema.safeParse({ ...base, ...v }).error?.issues[0]?.message;

  it("Ablauf und Jahre sind Pflicht, andere Rollen haben keine Jahre", () => {
    expect(inviteUserSchema.safeParse(base).success).toBe(true);
    expect(message({ accessUntil: "" })).toContain("bis wann");
    expect(message({ auditFromYear: null })).toContain("welche Jahre");
    expect(message({ auditToYear: 2023 })).toContain("nicht vor dem ersten");
    expect(message({ auditFromYear: 1999 })).toContain("ab 2000");
    expect(message({ role: "STEUERBUERO" })).toContain("nur beim Zugang");
    expect(memberRightsSchema.safeParse({ role: "STEUERBUERO" }).success).toBe(true);
    expect(memberRightsSchema.safeParse({ role: "PRUEFUNG" }).success).toBe(false);
  });
});

describe("Fortschritt", () => {
  it("steigt mit den Schritten und erreicht 100 erst am Ende", () => {
    expect(packagePercent(null, 0, 0)).toBe(0);
    const at = PACKAGE_STEPS.map((s) => packagePercent(s, 1, 2));
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(packagePercent(PACKAGE_STEPS.at(-1)!, 9, 9)).toBe(99);
  });
});
