/**
 * Auswertungen an die Steuerberatung: Vorgaben (nichts hinterlegt, Automatik aus), Auswahl der Zeiträume, Versand mit PDF
 * und CSV samt Protokoll, Grenzen und feste Fehler, Monatsautomatik (höchstens einmal je Monat, nie sofort beim Einschalten,
 * Meldung bei Fehlschlag), Firmentrennung. Testjahr 2749. Attrappe statt Mailserver, kein Netz.
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { dbInternal } from "@/lib/db";
import { createMemoryProvider } from "@/lib/mail/memory";
import { RateLimitError } from "@/lib/rate-limit";
import { MailNotConfiguredError, saveMailSettings } from "@/domain/email/settings";
import { runAdvisorReportJob } from "@/domain/accounting/report/advisor/job";
import { advisorMailText } from "@/domain/accounting/report/advisor/mail-text";
import { AdvisorSendError, listSentReports, planAdvisorFiles, REPORT_MAIL_MAX_PER_HOUR, sendAdvisorReports, taxPeriodsWithin } from "@/domain/accounting/report/advisor/send";
import { getAdvisorSettings, nextAutoSend, saveAdvisorSettings } from "@/domain/accounting/report/advisor/settings";
import type { AdvisorSendInput } from "@/schemas/advisor-report";
import { bankCategory, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";

const Y = 2749;
const now = new Date(`${Y}-11-15T10:00:00.000Z`);
const at = (iso: string): Date => new Date(`${iso}T10:00:00.000Z`);
const MAIL = { host: "localhost", port: 2525, security: "NONE" as const, fromName: "Tischlerei Muster", fromEmail: "buero@example.org", defaultCc: "", defaultBcc: "", copyToSelf: false };
const INPUT: AdvisorSendInput = { kinds: ["bwa", "umsatzsteuer"], year: Y, period: "10", includeCsv: true, subject: "Auswertungen", text: "Guten Tag" };

let o: ReportTestOrg;

beforeAll(async () => {
  o = await mkReportOrg({ year: Y, now, name: "Tischlerei Muster" });
  await dbInternal.accountingSettings.update({ where: { orgId: o.orgId }, data: { vatPeriod: "MONTH" } });
  await bankCategory(o, `${Y}-10-04`, "DBIT", 59_500, "MIETE");
}, 120_000);

describe("Einstellungen", () => {
  it("ohne Eintrag: keine Adresse, Automatik aus, kein Versand", async () => {
    expect(await getAdvisorSettings(o.orgId)).toEqual({ email: null, kinds: ["bwa", "umsatzsteuer", "salden", "offene-posten"], includeCsv: true, autoEnabled: false, autoDay: 10, lastAutoPeriod: null });
    await expect(sendAdvisorReports(o.orgId, INPUT, { actor: "t", now, provider: createMemoryProvider() })).rejects.toThrow("Es ist noch keine E-Mail-Adresse der Steuerberatung hinterlegt.");
    expect(await dbInternal.emailLog.count({ where: { orgId: o.orgId } })).toBe(0);
  });

  it("prüft die Eingaben und hält Änderungen im Protokoll fest", async () => {
    const base = { kinds: ["bwa" as const], includeCsv: false };
    await expect(saveAdvisorSettings(o.orgId, { ...base, email: "keine-adresse" }, "t", { now })).rejects.toBeInstanceOf(ZodError);
    await expect(saveAdvisorSettings(o.orgId, { ...base, email: "a@example.org", kinds: [] }, "t", { now })).rejects.toBeInstanceOf(ZodError);
    await expect(saveAdvisorSettings(o.orgId, { ...base, email: "a@example.org", autoDay: 31 }, "t", { now })).rejects.toBeInstanceOf(ZodError);
    const s = await saveAdvisorSettings(o.orgId, { ...base, email: " kanzlei@example.org " }, "t", { now });
    expect(s).toMatchObject({ email: "kanzlei@example.org", kinds: ["bwa"], includeCsv: false, autoEnabled: false });
    expect(await dbInternal.changeLog.count({ where: { orgId: o.orgId, entity: "ADVISOR_REPORT_SETTINGS" } })).toBe(1);
  });

  it("nächster Versand: ab dem Stichtag dieser Monat, sonst der nächste; Jahreswechsel", () => {
    const s = { autoEnabled: true, autoDay: 10, lastAutoPeriod: null };
    expect(nextAutoSend({ ...s, autoEnabled: false }, now)).toBeNull();
    expect(nextAutoSend(s, at(`${Y}-11-03`))).toEqual({ day: `${Y}-11-10`, period: `${Y}-10` });
    expect(nextAutoSend({ ...s, lastAutoPeriod: `${Y}-10` }, now)).toEqual({ day: `${Y}-12-10`, period: `${Y}-11` });
    expect(nextAutoSend({ ...s, lastAutoPeriod: `${Y}-11` }, at(`${Y}-12-15`))).toEqual({ day: `${Y + 1}-01-10`, period: `${Y}-12` });
  });
});

describe("Zeiträume und Vorschau", () => {
  it("Meldezeiträume, die im Zeitraum enden", () => {
    expect(taxPeriodsWithin("MONTH", "Q4")).toEqual(["10", "11", "12"]);
    expect(taxPeriodsWithin("QUARTER", "11")).toEqual([]);
    expect(taxPeriodsWithin("QUARTER", "12")).toEqual(["Q4"]);
    expect(taxPeriodsWithin("QUARTER", "YEAR")).toEqual(["Q1", "Q2", "Q3", "Q4"]);
  });

  it("sagt, was mitgeht und was nicht und warum", async () => {
    const p = await planAdvisorFiles(o.orgId, { kinds: ["bwa", "euer", "umsatzsteuer", "zm", "offene-posten"], year: Y, period: "10" }, now);
    expect(p.files.map((f) => f.label)).toEqual([`BWA, Oktober ${Y}`, `Einnahmenüberschussrechnung (EÜR), Jahr ${Y}`, `Umsatzsteuer-Voranmeldung, Werte, Oktober ${Y}`, `Offene Posten, Stand 31.10.${Y}`]);
    expect(p.missing).toEqual([{ kind: "zm", label: "Zusammenfassende Meldung", reason: "Es ist noch kein Meldezeitraum festgelegt." }]);
    const running = await planAdvisorFiles(o.orgId, { kinds: ["offene-posten"], year: Y, period: "11" }, now);
    expect(running.files[0].label).toBe(`Offene Posten, Stand 15.11.${Y}`);
    const mail = advisorMailText("Tischlerei Muster", p.files, "10", Y);
    expect(mail.subject).toBe(`Auswertungen Oktober ${Y}, Tischlerei Muster`);
    expect(mail.text).toContain(`- BWA, Oktober ${Y}`);
  });

  it("ohne Buchhaltung bleiben die offenen Posten", async () => {
    const plain = await dbInternal.organization.create({ data: { legalName: "Ohne Buchhaltung", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } });
    const p = await planAdvisorFiles(plain.id, { kinds: ["bwa", "offene-posten"], year: Y, period: "10" }, now);
    expect(p.files.map((f) => f.kind)).toEqual(["offene-posten"]);
    expect(p.missing[0].reason).toBe("Dafür muss die Buchhaltung eingeschaltet sein.");
  });
});

describe("Senden", () => {
  beforeEach(async () => {
    await dbInternal.emailLog.deleteMany({ where: { orgId: o.orgId } });
  });

  it("ohne Mailserver ein klarer Fehler; danach PDF und CSV an die hinterlegte Adresse, mit Protokoll", async () => {
    const provider = createMemoryProvider();
    await expect(sendAdvisorReports(o.orgId, INPUT, { actor: "t", now, provider })).rejects.toBeInstanceOf(MailNotConfiguredError);
    await saveMailSettings(o.orgId, MAIL);
    // USt-Formular gibt es für das Testjahr nicht: dann geht gar nichts hinaus, mit Namen der Datei.
    const r = await sendAdvisorReports(o.orgId, { ...INPUT, kinds: ["bwa", "salden", "offene-posten"] }, { actor: "t", now, provider });
    expect(r).toMatchObject({ status: "SENT", to: "kanzlei@example.org" });
    expect(provider.sent).toHaveLength(1);
    const mail = provider.sent[0];
    expect(mail.to).toEqual(["kanzlei@example.org"]);
    expect(mail.attachments.map((a) => a.filename)).toEqual([`bwa-${Y}-10.pdf`, `bwa-${Y}-10.csv`, `summen-und-salden-${Y}.pdf`, `summen-und-salden-${Y}.csv`, `offene-posten-${Y}-10-31.pdf`, `offene-posten-${Y}-10-31.csv`]);
    expect(mail.attachments[0].content.subarray(0, 5).toString()).toBe("%PDF-");
    expect(mail.attachments[1].content.toString("utf8")).toContain("Raumkosten");
    const [log] = await listSentReports(o.orgId);
    expect(log).toMatchObject({ to: "kanzlei@example.org", status: "SENT", fileCount: 6 });
  });

  it("eine Datei lässt sich nicht erstellen: nichts geht hinaus", async () => {
    const provider = createMemoryProvider();
    await dbInternal.fiscalYear.updateMany({ where: { orgId: o.orgId }, data: { year: Y + 50 } });
    try {
      await expect(sendAdvisorReports(o.orgId, { ...INPUT, kinds: ["bwa", "offene-posten"] }, { actor: "t", now, provider })).rejects.toThrow(`„BWA, Oktober ${Y}“ lässt sich nicht erstellen`);
    } finally {
      await dbInternal.fiscalYear.updateMany({ where: { orgId: o.orgId }, data: { year: Y } });
    }
    expect(provider.sent).toHaveLength(0);
    expect(await dbInternal.emailLog.count({ where: { orgId: o.orgId } })).toBe(0);
  });

  it("Mailserver lehnt ab: FAILED im Protokoll; höchstens zehn Sendungen je Stunde", async () => {
    const broken = { send: async () => Promise.reject(new Error("550 abgelehnt")) } as never;
    const r = await sendAdvisorReports(o.orgId, { ...INPUT, kinds: ["offene-posten"], includeCsv: false }, { actor: "t", now, provider: broken });
    expect(r).toMatchObject({ status: "FAILED", error: "550 abgelehnt" });
    for (let i = 1; i < REPORT_MAIL_MAX_PER_HOUR; i += 1) await dbInternal.emailLog.create({ data: { orgId: o.orgId, docType: "REPORT", docId: "x", subject: "x", bodySnapshot: "x" } });
    const provider = createMemoryProvider();
    await expect(sendAdvisorReports(o.orgId, { ...INPUT, kinds: ["offene-posten"] }, { actor: "t", now, provider })).rejects.toBeInstanceOf(RateLimitError);
    expect(provider.sent).toHaveLength(0);
  });
});

describe("Monatsautomatik", () => {
  const set = (autoEnabled: boolean, when: Date, autoDay = 10) => saveAdvisorSettings(o.orgId, { email: "kanzlei@example.org", kinds: ["bwa", "offene-posten"], includeCsv: false, autoEnabled, autoDay }, "t", { now: when });
  const mine = async () => (await listSentReports(o.orgId, 50)).length;
  beforeEach(async () => {
    await dbInternal.emailLog.deleteMany({ where: { orgId: o.orgId } });
    await dbInternal.advisorReportSettings.update({ where: { orgId: o.orgId }, data: { autoEnabled: false, lastAutoPeriod: null } });
  });

  it("aus: nichts. Einschalten nach dem Stichtag sendet nicht sofort, erst im nächsten Monat, und nur einmal", async () => {
    const provider = createMemoryProvider();
    expect(await runAdvisorReportJob(now, { provider })).toEqual({ sent: 0, failed: 0 });
    const s = await set(true, now);
    expect(s.lastAutoPeriod).toBe(`${Y}-10`);
    expect(await runAdvisorReportJob(now, { provider })).toEqual({ sent: 0, failed: 0 });
    expect(await runAdvisorReportJob(at(`${Y}-12-09`), { provider })).toEqual({ sent: 0, failed: 0 });
    expect(await runAdvisorReportJob(at(`${Y}-12-10`), { provider })).toEqual({ sent: 1, failed: 0 });
    expect(await runAdvisorReportJob(at(`${Y}-12-10`), { provider })).toEqual({ sent: 0, failed: 0 });
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0].subject).toBe(`Auswertungen November ${Y}, Tischlerei Muster`);
    expect(provider.sent[0].attachments.map((a) => a.filename)).toEqual([`bwa-${Y}-11.pdf`, `offene-posten-${Y}-11-30.pdf`]);
    expect(await mine()).toBe(1);
  });

  it("Einschalten vor dem Stichtag: am Stichtag geht der Vormonat; zwei Läufe zugleich senden einmal", async () => {
    await set(true, at(`${Y}-11-02`));
    const provider = createMemoryProvider();
    const runs = await Promise.all([runAdvisorReportJob(now, { provider }), runAdvisorReportJob(now, { provider })]);
    expect(runs.reduce((n, r) => n + r.sent, 0)).toBe(1);
    expect(provider.sent).toHaveLength(1);
  });

  it("Fehlschlag: eine Benachrichtigung mit Weg, kein zweiter Versuch", async () => {
    await set(true, at(`${Y}-11-02`));
    const broken = { send: async () => Promise.reject(new Error("geheimer Servertext")) } as never;
    expect(await runAdvisorReportJob(now, { provider: broken })).toEqual({ sent: 0, failed: 1 });
    expect(await runAdvisorReportJob(now, { provider: broken })).toEqual({ sent: 0, failed: 0 });
    const n = await dbInternal.notification.findMany({ where: { orgId: o.orgId, type: "ADVISOR_REPORT_FAILED" } });
    expect(n).toHaveLength(1);
    expect(n[0].link).toBe(`/buchhaltung/auswertungen/senden?year=${Y}&period=10`);
    expect(n[0].body).not.toContain("geheimer");
  });

  it("Fehlerklasse trägt feste Texte", () => {
    expect(new AdvisorSendError("x").name).toBe("AdvisorSendError");
  });
});
