/**
 * Oberfläche Auswertungen: Kern der Actions (Meldung markieren, 10-Tage-Regel) mit festen Texten, Doppelabsenden = ein
 * Snapshot, veralteter Hash, Zeitraum nicht beendet, fehlendes Formularjahr, Sitzungs- und Ursprungsprüfung der Actions,
 * Seiten bei ausgeschalteter Buchhaltung, CSV-Routen mit Sitzung und Firma, Abweichungsanzeige. Testjahr 2490.
 */
import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { toGrant } from "@/lib/auth/roles";
import { dbInternal } from "@/lib/db";
import { getEuerReport } from "@/domain/accounting/report/euer/report";
import { listTenDayCandidates } from "@/domain/accounting/report/euer/ten-day";
import { setZmPeriod } from "@/domain/accounting/settings";
import { decideTenDayCore, markSubmittedCore } from "@/components/accounting/report/report-core";
import { bankCategory, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";

const session = vi.hoisted(() => ({ userId: null as string | null, orgId: "", site: "same-origin" as string }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }), usePathname: () => "/buchhaltung/auswertungen" }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000", "sec-fetch-site": session.site }) }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => session.userId }));
vi.mock("@/lib/auth/viewer-access", async (orig) => {
  const real = await orig<typeof import("@/lib/auth/viewer-access")>();
  return { ...real, pageRights: async () => real.rightsFor("INHABER"), getAccessViewer: async () => ({ id: "tester", ...toGrant("INHABER") }) };
});
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: session.orgId }) }));

const Y = 2490;
const NEXT = 2491;
const FORM = 2026;
const NOW = new Date(`${NEXT}-03-01T10:00:00.000Z`);
const k = (): string => `ui-${randomUUID()}`;

let o: ReportTestOrg;
let off: ReportTestOrg;
let other: ReportTestOrg;
let ust: string;

const euer = (orgId: string, year = Y) => getEuerReport(orgId, { year, formYear: FORM, now: NOW });
const markInput = (hash: string, over: Record<string, unknown> = {}) => ({ kind: "EUER", year: Y, periodKey: "YEAR", formYear: FORM, valuesSha256: hash, confirm: true, idempotencyKey: k(), ...over });
const snapshots = (orgId: string) => dbInternal.taxReportSnapshot.count({ where: { orgId, kind: "EUER", year: Y } });
const req = (path: string) => new NextRequest(`http://localhost${path}`);
const props = (sp: Record<string, string> = {}) => ({ searchParams: Promise.resolve(sp) });

beforeAll(async () => {
  o = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Auswertung UI GmbH" });
  off = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Auswertung UI Aus GmbH" });
  other = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Auswertung UI Fremd GmbH" });
  await bankCategory(o, `${Y}-03-10`, "DBIT", 11_900, "BUEROBEDARF");
  ust = await bankCategory(o, `${NEXT}-01-10`, "DBIT", 30_000, "UST_ZAHLUNG");
  await dbInternal.accountingSettings.update({ where: { orgId: off.orgId }, data: { enabled: false }, select: { id: true } });
  session.userId = "user-1";
  session.orgId = o.orgId;
}, 240_000);

describe("Actions", () => {
  it("jede Action ohne Sitzung abgewiesen, keine Schreibwirkung", async () => {
    const a = await import("@/app/actions/accounting-report");
    session.userId = null;
    const before = await dbInternal.taxReportSnapshot.count({ where: { orgId: o.orgId } });
    for (const call of [() => a.markReportSubmittedAction({}), () => a.decideTenDayAction({})]) await expect(call()).rejects.toThrow("Nicht angemeldet.");
    expect(await dbInternal.taxReportSnapshot.count({ where: { orgId: o.orgId } })).toBe(before);
    session.userId = "user-1";
  });

  it("fremder Ursprung wird mit festem Text abgewiesen", async () => {
    const a = await import("@/app/actions/accounting-report");
    session.site = "cross-site";
    expect(await a.markReportSubmittedAction({})).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    expect(await a.decideTenDayAction({})).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    session.site = "same-origin";
  });
});

describe("Meldung markieren", () => {
  it("veralteter Hash: fester Text, nichts geschrieben", async () => {
    const r = await markSubmittedCore(o.orgId, "tester", markInput("0".repeat(64)), { now: NOW });
    expect(r).toEqual({ ok: false, error: "Die Werte haben sich seit der Anzeige geändert. Bitte die Seite neu laden und die Werte erneut prüfen." });
    expect(await snapshots(o.orgId)).toBe(0);
  });

  it("Zeitraum nicht beendet: fester Text des Grundes", async () => {
    const next = await euer(o.orgId, NEXT);
    const r = await markSubmittedCore(o.orgId, "tester", markInput(next.valuesSha256, { year: NEXT }), { now: NOW });
    expect(r).toEqual({ ok: false, error: "Der Zeitraum ist noch nicht abgelaufen; die Meldung kann erst danach als übermittelt markiert werden." });
  });

  it("Formularjahr ohne Tabelle: verständlicher Text mit vorhandenen Jahren", async () => {
    const r = await markSubmittedCore(o.orgId, "tester", markInput("a".repeat(64), { formYear: 2030 }), { now: NOW });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatch(/Formulartabelle/);
      expect(r.error).toMatch(/2026/);
    }
  });

  it("ungültige Eingabe: Zod-Text; Bestätigung fehlt", async () => {
    const h = (await euer(o.orgId)).valuesSha256;
    expect(await markSubmittedCore(o.orgId, "tester", markInput(h, { confirm: false }), { now: NOW })).toEqual({ ok: false, error: "Bestätigung erforderlich" });
    expect(await markSubmittedCore(o.orgId, "tester", markInput("xyz"), { now: NOW })).toEqual({ ok: false, error: "Prüfsumme: 64 Hexadezimalzeichen" });
  });

  it("ausgeschaltete Buchhaltung: gesperrt", async () => {
    const h = (await euer(o.orgId)).valuesSha256;
    expect(await markSubmittedCore(off.orgId, "tester", markInput(h), { now: NOW })).toEqual({ ok: false, error: "Die Buchhaltung ist nicht eingeschaltet." });
    expect(await decideTenDayCore(off.orgId, "tester", { journalEntryId: ust, targetYear: Y, dueDate: `${NEXT}-01-10`, decision: "CONFIRMED", idempotencyKey: k() }, { now: NOW })).toEqual({
      ok: false,
      error: "Die Buchhaltung ist nicht eingeschaltet.",
    });
  });

  it("Doppelabsenden (gleicher Schlüssel, auch gleichzeitig) = ein Snapshot; neue Werte = Berichtigung", async () => {
    const first = await euer(o.orgId);
    const same = markInput(first.valuesSha256);
    const both = await Promise.all([1, 2].map(() => markSubmittedCore(o.orgId, "tester", same, { now: NOW })));
    expect(both.every((r) => r.ok)).toBe(true);
    expect(await snapshots(o.orgId)).toBe(1);
    expect(both.filter((r) => r.ok && r.data.replayed)).toHaveLength(1);
    // Erneut mit neuem Schlüssel und gleichen Werten: nichts Neues.
    const again = await markSubmittedCore(o.orgId, "tester", markInput(first.valuesSha256), { now: NOW });
    expect(again).toMatchObject({ ok: true, data: { replayed: true, corrected: false } });
    expect(await snapshots(o.orgId)).toBe(1);

    // Nachbuchung ändert den Vordruckwert: Berichtigung.
    await bankCategory(o, `${Y}-04-02`, "DBIT", 5_950, "BUEROBEDARF");
    const second = await euer(o.orgId);
    expect(second.valuesSha256).not.toBe(first.valuesSha256);
    const corrected = await markSubmittedCore(o.orgId, "tester", markInput(second.valuesSha256), { now: NOW });
    expect(corrected).toMatchObject({ ok: true, data: { corrected: true, replayed: false } });
    expect(await snapshots(o.orgId)).toBe(2);
  });
});

describe("10-Tage-Regel", () => {
  it("bestätigen, Wiederholung = Replay, Widerruf; Fälligkeitstag ist Pflicht; falsches Fenster mit festem Text", async () => {
    const cand = (await listTenDayCandidates(o.orgId, Y)).find((c) => c.entryId === ust);
    expect(cand).toBeDefined();
    const key = k();
    const input = { journalEntryId: ust, targetYear: Y, dueDate: `${NEXT}-01-10`, decision: "CONFIRMED", idempotencyKey: key };
    expect(await decideTenDayCore(o.orgId, "tester", { ...input, dueDate: "" }, { now: NOW })).toEqual({ ok: false, error: "Datum: Tag im Format JJJJ-MM-TT" });
    const a = await decideTenDayCore(o.orgId, "tester", input, { now: NOW });
    expect(a).toMatchObject({ ok: true, data: { decision: "CONFIRMED", targetYear: Y, replayed: false } });
    expect(await decideTenDayCore(o.orgId, "tester", input, { now: NOW })).toMatchObject({ ok: true, data: { replayed: true } });
    expect(await decideTenDayCore(o.orgId, "tester", { ...input, idempotencyKey: k() }, { now: NOW })).toEqual({
      ok: false,
      error: "Die Zuordnung nach der 10-Tage-Regel ist in diesem Zustand nicht möglich (bereits bestätigt, nicht bestätigt oder Buchung storniert).",
    });
    expect(await decideTenDayCore(o.orgId, "tester", { ...input, decision: "REVOKED", idempotencyKey: k() }, { now: NOW })).toMatchObject({ ok: true, data: { decision: "REVOKED" } });
    expect(await decideTenDayCore(o.orgId, "tester", { ...input, dueDate: `${NEXT}-02-01`, idempotencyKey: k() }, { now: NOW })).toMatchObject({ ok: false });
  });

  it("fremde Buchung: nicht gefunden", async () => {
    expect(await decideTenDayCore(other.orgId, "tester", { journalEntryId: ust, targetYear: Y, dueDate: `${NEXT}-01-10`, decision: "CONFIRMED", idempotencyKey: k() }, { now: NOW })).toEqual({
      ok: false,
      error: "Der Eintrag wurde nicht gefunden.",
    });
  });
});

describe("Seiten", () => {
  type PageModule = { default: (a: ReturnType<typeof props>) => Promise<React.ReactElement> };
  const PAGES: Record<string, () => Promise<PageModule>> = {
    euer: () => import("@/app/buchhaltung/auswertungen/euer/page"),
    umsatzsteuer: () => import("@/app/buchhaltung/auswertungen/umsatzsteuer/page"),
    zm: () => import("@/app/buchhaltung/auswertungen/zm/page"),
    kurzauswertung: () => import("@/app/buchhaltung/auswertungen/kurzauswertung/page"),
    "zehn-tage": () => import("@/app/buchhaltung/auswertungen/zehn-tage/page"),
  };

  it("bei ausgeschalteter Buchhaltung: nur Hinweis, keine Auswertung, kein Markieren", async () => {
    session.orgId = off.orgId;
    for (const load of Object.values(PAGES)) {
      const mod = await load();
      const html = renderToStaticMarkup(await mod.default(props({ year: String(Y), formYear: String(FORM) })));
      expect(html).toContain('data-gate="disabled"');
            expect(html).not.toContain("Meldung festhalten");
    }
    const overview = (await import("@/app/buchhaltung/auswertungen/page")) as { default: (a: ReturnType<typeof props>) => Promise<React.ReactElement> };
    expect(renderToStaticMarkup(await overview.default(props({ year: String(Y) })))).toContain('data-gate="disabled"');
    session.orgId = o.orgId;
  });

  it("EÜR: Kopf, Aufriss, Hash im versteckten Feld, Markieren gesperrt vor Zeitraumende, Abweichung nach Berichtigung", async () => {
    const mod = (await import("@/app/buchhaltung/auswertungen/euer/page")) as { default: (a: ReturnType<typeof props>) => Promise<React.ReactElement> };
    const html = renderToStaticMarkup(await mod.default(props({ year: String(Y), formYear: String(FORM) })));
    expect(html).toContain("Vorerfassung, verbindlich ist die Buchführung der Kanzlei");
    expect(html).toContain("Aufriss");
    expect(html).toContain(`Formularjahr ${FORM}`);
    // Echte Zeit liegt vor dem Testjahr: Zeitraum nicht beendet -> Knopf gesperrt mit festem Text.
    expect(html).toContain("Der Zeitraum ist noch nicht abgelaufen");
    expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*>[^<]*(Berichtigte Meldung als übermittelt markieren|Als übermittelt markieren)/);
    // Zwei festgehaltene Meldungen (Erst- und Berichtigung), aktueller Stand = letzte -> keine Berichtigung nötig.
    expect(html).toContain("Erstmeldung");
    expect(html).toContain("Berichtigung");
    expect(html).not.toContain("data-correction-needed");
    // Nachbuchung nach der letzten Meldung: Abweichung.
    await bankCategory(o, `${Y}-05-02`, "DBIT", 2_380, "BUEROBEDARF");
    const html2 = renderToStaticMarkup(await mod.default(props({ year: String(Y), formYear: String(FORM) })));
    expect(html2).toContain("data-correction-needed");
    expect(html2).toContain("berichtigte Meldung nötig");
  });

  it("Kurzauswertung ohne Formulartabelle: verständlicher Text", async () => {
    const mod = (await import("@/app/buchhaltung/auswertungen/kurzauswertung/page")) as { default: (a: ReturnType<typeof props>) => Promise<React.ReactElement> };
    const html = renderToStaticMarkup(await mod.default(props({ year: String(Y) })));
    expect(html).toContain("data-report-error");
    expect(html).toContain("Formulartabelle");
  });

  it("ZM ohne Meldezeitraum: fester Hinweis; mit Zeitraum Tabelle mit CSV-Knopf", async () => {
    const mod = (await import("@/app/buchhaltung/auswertungen/zm/page")) as { default: (a: ReturnType<typeof props>) => Promise<React.ReactElement> };
    const before = renderToStaticMarkup(await mod.default(props({ year: String(Y) })));
    expect(before).toContain("Der Meldezeitraum der Zusammenfassenden Meldung ist nicht festgelegt");
    await setZmPeriod(o.orgId, { zmPeriod: "QUARTER" }, "tester", { now: NOW });
    const html = renderToStaticMarkup(await mod.default(props({ year: String(Y), period: "Q1" })));
    expect(html).toContain("Zusammenfassende Meldung");
    expect(html).toContain("CSV für das BZSt-Portal herunterladen");
  });

  it("Umsatzsteuer: Zeilen des Vordrucks, Fälligkeit, Kz 83, Markieren gesperrt vor Zeitraumende", async () => {
    const mod = (await import("@/app/buchhaltung/auswertungen/umsatzsteuer/page")) as { default: (a: ReturnType<typeof props>) => Promise<React.ReactElement> };
    const html = renderToStaticMarkup(await mod.default(props({ year: String(Y), period: "Q1", formYear: String(FORM) })));
    expect(html).toContain("Umsatzsteuer-Voranmeldung");
    expect(html).toContain("data-due=");
    expect(html).toContain('data-kz="83"');
    expect(html).toContain("Der Zeitraum ist noch nicht abgelaufen");
  });

  it("10-Tage-Regel: Liste mit Fälligkeitstag-Feld", async () => {
    const mod = (await import("@/app/buchhaltung/auswertungen/zehn-tage/page")) as { default: (a: ReturnType<typeof props>) => Promise<React.ReactElement> };
    const html = renderToStaticMarkup(await mod.default(props({ year: String(Y) })));
    expect(html).toContain(`data-entry="${ust}"`);
    expect(html).toContain("Fälligkeitstag (Pflicht)");
  });
});

describe("CSV-Routen", () => {
  it("ohne Sitzung 401, mit Sitzung nur die eigene Firma", async () => {
    const { GET } = await import("@/app/buchhaltung/auswertungen/euer/csv/route");
    session.userId = null;
    expect((await GET(req(`/buchhaltung/auswertungen/euer/csv?year=${Y}&formYear=${FORM}`))).status).toBe(401);
    session.userId = "user-1";

    const mine = await GET(req(`/buchhaltung/auswertungen/euer/csv?year=${Y}&formYear=${FORM}`));
    expect(mine.status).toBe(200);
    expect(mine.headers.get("content-type")).toContain("text/csv");
    expect(mine.headers.get("content-disposition")).toBe(`attachment; filename="euer-${Y}.csv"`);
    const text = await mine.text();
    expect(text).toContain("Vorerfassung, verbindlich ist die Buchführung der Kanzlei");
    expect(text).toContain("BUEROBEDARF");

    session.orgId = other.orgId;
    const theirs = await (await GET(req(`/buchhaltung/auswertungen/euer/csv?year=${Y}&formYear=${FORM}`))).text();
    expect(theirs).not.toContain("BUEROBEDARF");
    session.orgId = off.orgId;
    const disabled = await GET(req(`/buchhaltung/auswertungen/euer/csv?year=${Y}&formYear=${FORM}`));
    expect(disabled.status).toBe(409);
    expect(await disabled.json()).toEqual({ error: "Die Buchhaltung ist nicht eingeschaltet." });
    // Auch die ZM-Routen (Portal und Prüfansicht) sind bei ausgeschalteter Buchhaltung gesperrt.
    await setZmPeriod(off.orgId, { zmPeriod: "QUARTER" }, "tester", { now: NOW }).catch(() => undefined);
    const z = await import("@/app/buchhaltung/auswertungen/zm/csv/route");
    for (const q of ["", "&ansicht=pruef"]) {
      const r = await z.GET(req(`/x?year=${Y}&period=Q1${q}`));
      expect(r.status).toBe(409);
      expect(await r.json()).toEqual({ error: "Die Buchhaltung ist nicht eingeschaltet." });
    }
    session.orgId = o.orgId;
  });

  it("ungültige Parameter: 400; weitere Routen liefern CSV", async () => {
    const e = await import("@/app/buchhaltung/auswertungen/euer/csv/route");
    expect((await e.GET(req("/x?year=abc"))).status).toBe(400);
    const v = await import("@/app/buchhaltung/auswertungen/umsatzsteuer/csv/route");
    expect((await v.GET(req(`/x?year=${Y}`))).status).toBe(400);
    const vr = await v.GET(req(`/x?year=${Y}&period=Q1&formYear=${FORM}`));
    expect(vr.status).toBe(200);
    expect(vr.headers.get("content-disposition")).toBe(`attachment; filename="umsatzsteuer-${Y}-Q1.csv"`);
    const s = await import("@/app/buchhaltung/auswertungen/kurzauswertung/csv/route");
    const sr = await s.GET(req(`/x?year=${Y}&formYear=${FORM}`));
    expect(sr.status).toBe(200);
    expect(await sr.text()).toContain("Vorerfassung");
    const z = await import("@/app/buchhaltung/auswertungen/zm/csv/route");
    // Vor Ende des Meldezeitraums: Portal-Datei gesperrt, Prüfansicht jederzeit.
    const early = await z.GET(req(`/x?year=${Y}&period=Q1`));
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({ error: "Die Portal-Datei gibt es erst nach Ende des Meldezeitraums; die Prüfansicht ist jederzeit verfügbar." });
    expect((await z.GET(req(`/x?year=${Y}&period=Q1&ansicht=pruef`))).status).toBe(200);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${NEXT}-06-01T10:00:00.000Z`));
    const portal = await z.GET(req(`/x?year=${Y}&period=Q1`));
    vi.useRealTimers();
    expect(portal.status).toBe(200);
    const body = await portal.text();
    expect(body.charCodeAt(0)).not.toBe(0xfeff);
    expect(body).not.toContain("\r");
    const pruef = await z.GET(req(`/x?year=${Y}&period=Q1&ansicht=pruef`));
    expect(pruef.headers.get("content-disposition")).toBe(`attachment; filename="zm-pruefansicht-${Y}-Q1.csv"`);
  });
});
