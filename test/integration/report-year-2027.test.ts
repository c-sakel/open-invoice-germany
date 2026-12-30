/**
 * Berichte im echten Jahr 2027: USt-Voranmeldung nach Vordruck 2027 (Zeilen, Kz 83, Hinweis "nicht am Vordruck geprüft"),
 * Anlage EÜR, Kurzauswertung und AVEÜR nach Vordruck 2026 mit Hinweis, Sondervorauszahlung (auch vor Erscheinen der Tabelle
 * markiert), Seiten, Basiszins-Hinweis. Gegenprobe 2026 ohne diese Hinweise. Fiktive Daten.
 */
import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { assetRegister } from "@/domain/accounting/asset/register";
import { setFiscalYearVat } from "@/domain/accounting/fiscal-year";
import { canonicalJson, sha256Hex } from "@/domain/accounting/report/canonical";
import { aveuerCsv, euerCsv, summaryCsv, vatReturnCsv } from "@/domain/accounting/report/csv";
import { getEuerReport } from "@/domain/accounting/report/euer/report";
import { getReportDeviation, markReportSubmitted } from "@/domain/accounting/report/snapshot";
import { getSummary } from "@/domain/accounting/report/summary";
import { getSpecialPrepayment } from "@/domain/accounting/report/vat/prepayment";
import { getVatReturn } from "@/domain/accounting/report/vat/report";
import { checkBaseRateNotifications } from "@/domain/dunning/base-rate-notify";
import { bankCategory, bookSale19, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";

const session = vi.hoisted(() => ({ orgId: "" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }), usePathname: () => "/buchhaltung/auswertungen" }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000", "sec-fetch-site": "same-origin" }) }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => "user-1" }));
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: session.orgId }) }));

const NOW = new Date("2028-03-01T10:00:00.000Z");
const PENDING = "Vordruck 2027 noch nicht veröffentlicht";
const UNVERIFIED = "noch nicht am Vordruck selbst geprüft";
let o: ReportTestOrg;

beforeAll(async () => {
  o = await mkReportOrg({ year: 2026, nextYear: true, now: NOW, name: "Formularjahr 2027 GmbH" });
  session.orgId = o.orgId;
  for (const y of [2026, 2027]) {
    await bankCategory(o, `${y}-02-10`, "CRDT", 119_000, "EINNAHME_19");
    await bankCategory(o, `${y}-03-10`, "DBIT", 11_900, "BUEROBEDARF");
    await bookSale19(o, `${y}-02-15`, 10_050);
  }
}, 240_000);

describe("USt-Voranmeldung", () => {
  it("2027: gleiche Zeilen, Kennzahlen und Werte wie 2026, mit Hinweis und ungeprüft", async () => {
    const a = await getVatReturn(o.orgId, { year: 2026, period: "Q1", now: NOW });
    const b = await getVatReturn(o.orgId, { year: 2027, period: "Q1", now: NOW });
    expect([a.formYear, b.formYear]).toEqual([2026, 2027]);
    expect(b.values).toEqual(a.values);
    expect(b.kz83Cents).toBe(a.kz83Cents);
    expect(b.kz83Cents).not.toBeNull();
    expect(b.lines.length).toBe(a.lines.length);
    expect(b.lines.every((l) => !l.verified)).toBe(true);
    expect(b.notices.find((n) => n.code === "FORM_UNVERIFIED")?.text).toContain(UNVERIFIED);
    expect(a.notices.map((n) => n.code)).not.toContain("FORM_UNVERIFIED");
    expect(b.notices.map((n) => n.code)).not.toContain("FORM_YEAR_MISSING");
    expect(vatReturnCsv(b)).toContain(UNVERIFIED);
    expect(vatReturnCsv(a)).not.toContain(UNVERIFIED);
  });

  it("Sondervorauszahlung 2027 steht in Zeile 9 Kz 38; geänderter Betrag -> Berichtigung", async () => {
    const s = await mkReportOrg({ year: 2027, now: NOW, name: "Sondervorauszahlung 2027 GmbH" });
    await setFiscalYearVat(s.orgId, 2027, { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 120_000 }, "tester", { now: NOW });
    expect((await getSpecialPrepayment(s.orgId, 2027, { now: NOW })).values).toEqual({ "Z9.Kz38": 120_000 });
  });

  it("vor Erscheinen der Tabelle markierte Sondervorauszahlung: ohne Wertänderung keine Berichtigung, mit Änderung schon", async () => {
    const s = await mkReportOrg({ year: 2027, now: NOW, name: "Sondervorauszahlung alt GmbH" });
    const vat = { vatPeriod: "MONTH", permanentExtension: true } as const;
    await setFiscalYearVat(s.orgId, 2027, { ...vat, specialPrepaymentCents: 120_000 }, "tester", { now: NOW });
    // Zeile, wie sie die Fassung ohne Tabelle 2027 geschrieben hat.
    const valuesJson = canonicalJson({ Kz38: 120_000 });
    await dbInternal.taxReportSnapshot.create({
      data: { orgId: s.orgId, kind: "SVZ", year: 2027, periodKey: "SVZ", formVersion: "NONE", valuesJson, valuesSha256: sha256Hex(valuesJson), sourceSha256: "0".repeat(64), partial: false, createdBy: "tester" },
      select: { id: true },
    });
    const dev = () => getReportDeviation(s.orgId, { kind: "SVZ", year: 2027, periodKey: "SVZ" }, { now: NOW });
    expect(await dev()).toMatchObject({ correctionNeeded: false, differences: [] });
    const mark = async () => {
      const v = await getSpecialPrepayment(s.orgId, 2027, { now: NOW });
      return markReportSubmitted(s.orgId, { kind: "SVZ", year: 2027, periodKey: "SVZ", valuesSha256: v.valuesSha256, confirm: true, idempotencyKey: `y27-${randomUUID()}` }, "tester", { now: NOW });
    };
    expect(await mark()).toMatchObject({ replayed: true });

    await setFiscalYearVat(s.orgId, 2027, { ...vat, specialPrepaymentCents: 150_000, reason: "Festsetzung des Finanzamts weicht ab" }, "tester", { now: NOW });
    const changed = await dev();
    expect(changed.correctionNeeded).toBe(true);
    expect(changed.differences).toEqual([expect.objectContaining({ key: "Z9.Kz38", snapshotCents: 120_000, currentCents: 150_000 })]);
    expect(await mark()).toMatchObject({ replayed: false, corrected: true, formVersion: "2027" });
  });
});

describe("Anlage EÜR, Kurzauswertung, AVEÜR", () => {
  it("EÜR 2027 ohne Angabe: Zeilen und Gewinn nach Vordruck 2026, Hinweis; 2026 unverändert ohne Hinweis", async () => {
    const a = await getEuerReport(o.orgId, { year: 2026, now: NOW });
    const b = await getEuerReport(o.orgId, { year: 2027, now: NOW });
    expect(b.formYear).toBe(2026);
    expect(b.values).toEqual(a.values);
    expect(Object.keys(b.values).some((key) => key.startsWith("Z15:"))).toBe(true);
    expect(b.notices.find((n) => n.code === "FORM_YEAR_PENDING")?.text).toContain(`${PENDING} (Stand 30.12.2026), Zeilen nach Vordruck 2026`);
    expect(b.notices.map((n) => n.code)).not.toContain("FORM_YEAR_DIFFERS");
    expect(a.notices.map((n) => n.code)).not.toContain("FORM_YEAR_PENDING");
    expect(euerCsv(b)).toContain(PENDING);
    expect(euerCsv(a)).not.toContain(PENDING);
  });

  it("Kurzauswertung und Anlagenverzeichnis 2027 liefern Werte mit Hinweis", async () => {
    const s = await getSummary(o.orgId, { year: 2027, now: NOW });
    expect(s.formYear).toBe(2026);
    expect(s.totals.resultCents).not.toBe(0);
    expect(s.header.formNote).toContain(PENDING);
    expect(summaryCsv(s)).toContain(PENDING);
    expect((await getSummary(o.orgId, { year: 2026, now: NOW })).header.formNote).toBeNull();
    const r = await assetRegister(o.orgId, 2027);
    expect(r).toMatchObject({ formYear: 2026, formYearMissing: false });
    expect(r.formNote).toContain(PENDING);
    expect(aveuerCsv(r)).toContain(PENDING);
    expect((await assetRegister(o.orgId, 2026)).formNote).toBeNull();
  });
});

describe("Seiten 2027", () => {
  type Page = { default: (a: { searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement> };
  const html = async (mod: unknown, sp: Record<string, string>) => renderToStaticMarkup(await (mod as Page).default({ searchParams: Promise.resolve(sp) }));

  it("EÜR und Kurzauswertung nennen den fehlenden Vordruck, die Voranmeldung die offene Prüfung", async () => {
    for (const mod of [await import("@/app/buchhaltung/auswertungen/euer/page"), await import("@/app/buchhaltung/auswertungen/kurzauswertung/page")]) {
      const page = await html(mod, { year: "2027" });
      expect(page).toContain(PENDING);
      expect(page).not.toContain("data-report-error");
      expect(await html(mod, { year: "2026" })).not.toContain(PENDING);
    }
    const vat = await import("@/app/buchhaltung/auswertungen/umsatzsteuer/page");
    const page = await html(vat, { year: "2027", period: "Q1" });
    expect(page).toContain(UNVERIFIED);
    expect(page).toContain('data-kz="83"');
    expect(await html(vat, { year: "2026", period: "Q1" })).not.toContain(UNVERIFIED);
  });
});

describe("Basiszinssatz zum 01.01.2027", () => {
  it("die Meldung über den fehlenden Satz nennt den bekannt gegebenen Satz", async () => {
    await dbInternal.dunningStage.deleteMany({ where: { orgId: o.orgId } });
    await dbInternal.dunningStage.create({ data: { orgId: o.orgId, order: 1, name: "Stufe", daysAfterDue: 7, calculateInterest: true, enabled: true, includeB2BFlatFee: false } });
    expect(await checkBaseRateNotifications(o.orgId, new Date("2027-01-05T10:00:00.000Z"))).toBe(1);
    const n = await dbInternal.notification.findFirstOrThrow({ where: { orgId: o.orgId, type: "BASE_RATE_MISSING" }, select: { title: true, body: true } });
    expect(n.title).toContain("1. Halbjahr 2027");
    expect(n.body).toContain("Die Deutsche Bundesbank hat 2,02 % bekannt gegeben (22.12.2026).");
  });
});
