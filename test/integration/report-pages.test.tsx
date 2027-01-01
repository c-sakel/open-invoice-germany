/**
 * Oberfläche von BWA, GuV, Kontenblatt und Versand: Seiten mit Zahlen und ohne Buchhaltung, Datei-Route (PDF, CSV,
 * Parameter, Sitzung, Firma), Aufklappen bis zur Buchung, Aktionen mit Ursprungs- und Sitzungsprüfung. Testjahr 2492.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { bankCategory, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";

const session = vi.hoisted(() => ({ userId: null as string | null, orgId: "", site: "same-origin" as string }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }), usePathname: () => "/buchhaltung/auswertungen" }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000", "sec-fetch-site": session.site }) }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => session.userId }));
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: session.orgId, legalName: "Tischlerei Muster" }) }));

const Y = 2492;
const NOW = new Date(`${Y + 1}-03-01T10:00:00.000Z`);
let o: ReportTestOrg;
let off: ReportTestOrg;
let other: ReportTestOrg;
let office = 0;

const A = "/buchhaltung/auswertungen";
const req = (path: string) => new NextRequest(`http://localhost${path}`);
const props = (sp: Record<string, string> = {}) => ({ searchParams: Promise.resolve(sp) });
const file = async (bericht: string, query: string) => (await import("@/app/buchhaltung/auswertungen/datei/[bericht]/route")).GET(req(`${A}/datei/${bericht}?${query}`), { params: Promise.resolve({ bericht }) });
const drill = async (query: string) => (await import("@/app/buchhaltung/auswertungen/kontenblatt/daten/route")).GET(req(`${A}/kontenblatt/daten?${query}`));
const as = async <T,>(org: ReportTestOrg, run: () => Promise<T>): Promise<T> => {
  session.orgId = org.orgId;
  try {
    return await run();
  } finally {
    session.orgId = o.orgId;
  }
};

beforeAll(async () => {
  o = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Berichte Seiten GmbH" });
  off = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Berichte Seiten Aus GmbH" });
  other = await mkReportOrg({ year: Y, nextYear: true, now: NOW, name: "Berichte Seiten Fremd GmbH" });
  await bankCategory(o, `${Y}-03-10`, "CRDT", 119_000, "EINNAHME_19");
  await bankCategory(o, `${Y}-03-12`, "DBIT", 11_900, "BUEROBEDARF");
  await dbInternal.accountingSettings.update({ where: { orgId: off.orgId }, data: { enabled: false }, select: { id: true } });
  session.userId = "user-1";
  session.orgId = o.orgId;
  const line = await dbInternal.journalLine.findFirstOrThrow({ where: { orgId: o.orgId, ledgerAccount: { kind: "EXPENSE" } }, select: { accountNumber: true } });
  office = line.accountNumber;
}, 240_000);

describe("Seiten", () => {
  it("BWA: Satz, Zeilen, Knöpfe; GuV: Entwurf und Abgrenzung; gleiches Ergebnis", async () => {
    const bwa = renderToStaticMarkup(await (await import("@/app/buchhaltung/auswertungen/bwa/page")).default(props({ year: String(Y), period: "03" })));
    expect(bwa).toContain(`Im März ${Y} blieben dir nach allen gebuchten Kosten`);
    expect(bwa).toContain('data-result="90000"');
    expect(bwa).toContain('data-row="ergebnis"');
    expect(bwa).toContain("/datei/bwa?format=pdf&amp;");
    expect(bwa).toContain("An Steuerberatung senden");
    const guv = renderToStaticMarkup(await (await import("@/app/buchhaltung/auswertungen/guv/page")).default(props({ year: String(Y) })));
    expect(guv).toContain('data-result="90000"');
    expect(guv).toContain("kein Jahresabschluss");
    expect(guv).toContain("Eine GuV braucht, wer bilanziert");
    expect(guv).toContain("§ 275 Abs. 2 HGB");
  });
  it("BWA des Jahres erklärt den Unterschied zur EÜR nur mit hinterlegtem Formular", async () => {
    // Für das Testjahr gibt es kein Formular: die Karte entfällt, die BWA bleibt.
    const html = renderToStaticMarkup(await (await import("@/app/buchhaltung/auswertungen/bwa/page")).default(props({ year: String(Y), period: "YEAR" })));
    expect(html).toContain('data-result="90000"');
  });
  it("leerer Zeitraum: ein Satz statt leerer Tabelle", async () => {
    const html = renderToStaticMarkup(await (await import("@/app/buchhaltung/auswertungen/bwa/page")).default(props({ year: String(Y), period: "07" })));
    expect(html).toContain(`Im Juli ${Y} ist noch nichts gebucht.`);
  });
  it("Kontenblatt: ohne Konto die Auswahl, mit Konto Zeilen und Stand", async () => {
    const Page = (await import("@/app/buchhaltung/auswertungen/kontenblatt/page")).default;
    expect(renderToStaticMarkup(await Page(props({ year: String(Y) })))).toContain(`account=${office}&amp;year=${Y}`);
    const html = renderToStaticMarkup(await Page(props({ year: String(Y), account: String(office) })));
    expect(html).toContain('data-closing="10000"');
    expect(html).toContain("1 Buchung");
    expect(renderToStaticMarkup(await Page(props({ year: String(Y), account: "77777777" })))).toContain("data-report-error");
  });
  it("ohne Buchhaltung: Erklärung und Knopf zur Einrichtung statt Zahlen", async () => {
    await as(off, async () => {
      for (const Page of [(await import("@/app/buchhaltung/auswertungen/bwa/page")).default, (await import("@/app/buchhaltung/auswertungen/guv/page")).default, (await import("@/app/buchhaltung/auswertungen/kontenblatt/page")).default]) {
        const html = renderToStaticMarkup(await Page(props()));
        expect(html).toContain('data-gate="disabled"');
        expect(html).toContain('href="/einstellungen/buchhaltung"');
        expect(html).not.toContain("data-result");
      }
    });
  });
  it("Versand ohne Adresse: erst das Formular, kein Senden", async () => {
    const html = renderToStaticMarkup(await (await import("@/app/buchhaltung/auswertungen/senden/page")).default(props()));
    expect(html).toContain("Wohin sollen die Auswertungen gehen?");
    expect(html).toContain('data-notice="mail"');
    expect(html).not.toContain("Jetzt senden");
  });
});

describe("Datei-Route und Aufklappen", () => {
  it("PDF im Browser, CSV als Anhang, feste Namen, kein Zwischenspeicher", async () => {
    const pdf = await file("bwa", `format=pdf&year=${Y}&period=03`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("content-disposition")).toBe(`inline; filename="bwa-${Y}-03.pdf"`);
    expect(pdf.headers.get("cache-control")).toBe("no-store");
    expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
    const csv = await file("salden", `format=csv&year=${Y}`);
    expect(csv.headers.get("content-disposition")).toBe(`attachment; filename="summen-und-salden-${Y}.csv"`);
  });
  it("ungültige Angaben 400, fehlendes Jahr 409, ohne Sitzung 401", async () => {
    for (const [b, q] of [["bwa", `year=${Y}&period=13`], ["bwa", "period=01"], ["gibtsnicht", `year=${Y}`], ["bwa", `year=${Y}&format=exe`], ["umsatzsteuer", `year=${Y}`], ["kontenblatt", `year=${Y}`], ["offene-posten", `year=${Y}&asOf=2026-02-31`]] as const)
      expect((await file(b, q)).status, `${b}?${q}`).toBe(400);
    expect((await file("bwa", "year=2400")).status).toBe(409);
    session.userId = null;
    expect((await file("bwa", `year=${Y}`)).status).toBe(401);
    expect((await drill(`account=${office}&year=${Y}`)).status).toBe(401);
    session.userId = "user-1";
  });
  it("ohne Buchhaltung: Berichte 409, offene Posten gibt es trotzdem", async () => {
    await as(off, async () => {
      expect((await file("bwa", `year=${Y}`)).status).toBe(409);
      expect((await file("offene-posten", `format=csv&year=${Y}`)).status).toBe(200);
      expect((await drill(`account=${office}&year=${Y}`)).status).toBe(409);
    });
  });
  it("Aufklappen: Buchung mit Beleg und Betrag (Haben positiv); fremde Firma sieht nichts davon", async () => {
    const r = await drill(`account=${office}&year=${Y}&period=03`);
    const data = (await r.json()) as { total: number; rows: { cents: number; day: string; document: { href: string } | null }[] };
    expect(data.total).toBe(1);
    expect(data.rows[0]).toMatchObject({ cents: -10_000, day: `${Y}-03-12` });
    expect(data.rows[0]!.document?.href).toMatch(/^\//);
    const foreign = await as(other, () => drill(`account=${office}&year=${Y}&period=03`));
    expect(await foreign.json()).toMatchObject({ total: 0, rows: [] });
  });
});

describe("Aktionen des Versands", () => {
  const settings = { email: "kanzlei@example.com", kinds: ["bwa" as const], includeCsv: false, autoEnabled: false, autoDay: 10 };
  const mail = { kinds: ["bwa" as const], year: Y, period: "03", includeCsv: false, subject: "Zahlen", text: "Anbei." };
  it("ohne Sitzung und von fremder Seite abgewiesen, nichts gespeichert", async () => {
    const a = await import("@/app/actions/advisor-report");
    session.userId = null;
    for (const call of [() => a.saveAdvisorSettingsAction(settings), () => a.sendAdvisorReportsAction(mail)]) await expect(call()).rejects.toThrow("Nicht angemeldet.");
    session.userId = "user-1";
    session.site = "cross-site";
    expect(await a.saveAdvisorSettingsAction(settings)).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    expect(await a.sendAdvisorReportsAction(mail)).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    session.site = "same-origin";
    expect(await dbInternal.advisorReportSettings.count({ where: { orgId: o.orgId } })).toBe(0);
  });
  it("feste Meldungen: falsche Adresse, keine Adresse, kein Mailversand", async () => {
    const a = await import("@/app/actions/advisor-report");
    expect(await a.sendAdvisorReportsAction(mail)).toEqual({ ok: false, error: "Es ist noch keine E-Mail-Adresse der Steuerberatung hinterlegt." });
    const bad = await a.saveAdvisorSettingsAction({ ...settings, email: "falsch" });
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain("keine gültige E-Mail-Adresse");
    expect(await a.saveAdvisorSettingsAction(settings)).toEqual({ ok: true });
    expect(await a.sendAdvisorReportsAction(mail)).toEqual({ ok: false, error: "Der E-Mail-Versand ist noch nicht eingerichtet." });
    expect(await dbInternal.emailLog.count({ where: { orgId: o.orgId } })).toBe(0);
  });
});
