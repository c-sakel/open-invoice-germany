/**
 * Hinweise auf fällige Meldungen im Benachrichtigungslauf: USt-Voranmeldung, Sondervorauszahlung und ZM je Zeitraum
 * genau einmal, frühestens 7 Tage vor Fälligkeit, ohne Beträge, nur bei eingeschalteter Buchhaltung; Pflichttypen
 * (nicht abwählbar); ZM nur mit Werten ≠ 0 laut ZM-Bericht. Testjahre 2483–2484.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { setVatElsewhere } from "@/domain/accounting/report/vat/elsewhere-mark";
import { createFiscalYear, setFiscalYearVat } from "@/domain/accounting/fiscal-year";
import { runNotificationsJob } from "@/domain/notifications/job";
import { ALL_NOTIFICATION_TYPES, isMandatoryNotificationType, loadNotificationSettings, saveNotificationSettings } from "@/domain/notifications/settings";
import { setupAccountingOrg } from "../helpers/accounting";

const Y = 2483;
const SETUP_NOW = new Date("2483-06-01T08:00:00.000Z");
const run = (orgId: string, iso: string) => runNotificationsJob(new Date(iso), { orgId });
const notes = (orgId: string, type: string) =>
  dbInternal.notification.findMany({ where: { orgId, type }, orderBy: { dedupeKey: "asc" }, select: { title: true, body: true, link: true, dedupeKey: true } });

async function bookIgl(orgId: string, m: number, d: number, customerId: string, base: number): Promise<void> {
  await withChangeLogRetry(() =>
    dbInternal.$transaction((tx) =>
      writeJournalEntryWithinTx(
        tx,
        orgId,
        {
          origin: "IMPORT",
          documentDate: berlinMidnight(Y, m, d),
          bookingDate: berlinMidnight(Y, m, d),
          text: "Testbuchung",
          reason: "Testbuchung für die Meldefristen",
          idempotencyKey: `t9n-${randomUUID()}`,
          lines: [
            { accountNumber: 1400, side: base > 0 ? "D" : "C", amountCents: Math.abs(base), customerId },
            { accountNumber: 8125, side: base > 0 ? "C" : "D", amountCents: Math.abs(base), taxCode: "UST0_IGL", vatKz: "41", vatBaseCents: base, customerId },
          ],
        },
        { actor: "tester", now: SETUP_NOW },
      ),
    ),
  );
}

let monthly: string;
let extension: string;

beforeAll(async () => {
  monthly = (await setupAccountingOrg({ year: Y, enabled: true, name: "Fristen Monat" })).orgId;
  await setFiscalYearVat(monthly, Y, { vatPeriod: "MONTH", permanentExtension: false }, "tester", { now: SETUP_NOW });
  await dbInternal.accountingSettings.update({ where: { orgId: monthly }, data: { zmPeriod: "MONTH" }, select: { id: true } });
  await bookIgl(monthly, 1, 15, "kd-a", 50_000);
  // Februar: Lieferung und Minderung an denselben Kunden heben sich auf -> keine ZM-Werte.
  await bookIgl(monthly, 2, 10, "kd-b", 20_000);
  await bookIgl(monthly, 2, 20, "kd-b", -20_000);

  extension = (await setupAccountingOrg({ year: Y, enabled: true, name: "Fristen Dauerfrist" })).orgId;
  await setFiscalYearVat(extension, Y, { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 1_000 }, "tester", { now: SETUP_NOW });
  await createFiscalYear(extension, { year: Y + 1, taxation: "SOLL", completeness: "COMPLETE" }, "tester", { now: SETUP_NOW });
  await setFiscalYearVat(extension, Y + 1, { vatPeriod: "MONTH", permanentExtension: true }, "tester", { now: SETUP_NOW });
}, 180_000);

describe("USt-Voranmeldung", () => {
  it("frühestens 7 Tage vor Fälligkeit, genau einmal, ohne Beträge", async () => {
    // Januar fällig Mittwoch 10.02.: Fenster ab 03.02.
    expect((await run(monthly, "2483-02-02T09:00:00.000Z")).byType.VAT_RETURN_DUE ?? 0).toBe(0);
    expect((await run(monthly, "2483-02-03T09:00:00.000Z")).byType.VAT_RETURN_DUE).toBe(1);
    expect((await run(monthly, "2483-02-04T09:00:00.000Z")).byType.VAT_RETURN_DUE ?? 0).toBe(0);
    expect((await run(monthly, "2483-02-10T20:00:00.000Z")).byType.VAT_RETURN_DUE ?? 0).toBe(0);
    const n = await notes(monthly, "VAT_RETURN_DUE");
    expect(n).toEqual([
      {
        title: "Umsatzsteuer-Voranmeldung 01/2483 fällig am 10.02.2483",
        body: "Unter Buchhaltung, Umsatzsteuer Schritt für Schritt vorbereiten und selbst übermitteln. Vorerfassung, verbindlich ist die Buchführung der Kanzlei.",
        link: "/buchhaltung/umsatzsteuer?year=2483&period=01",
        dedupeKey: "VAT_RETURN_DUE:2483:01",
      },
    ]);
    expect(n[0].title).not.toMatch(/\d,\d{2}|EUR|€/);
  });

  it("nach Fälligkeit verspätet gestartet: kein Hinweis mehr; Wochenende verschiebt die Frist", async () => {
    // März fällig 10.04.2483 (Samstag) -> 12.04.2483 (Montag); Fenster 05.04.–12.04.
    expect((await run(monthly, "2483-04-04T09:00:00.000Z")).byType.VAT_RETURN_DUE ?? 0).toBe(0);
    expect((await run(monthly, "2483-04-12T09:00:00.000Z")).byType.VAT_RETURN_DUE).toBe(1);
    expect((await notes(monthly, "VAT_RETURN_DUE")).map((x) => x.title)).toContain("Umsatzsteuer-Voranmeldung 03/2483 fällig am 12.04.2483");
    // Februar (fällig 10.03.) wurde verpasst und wird danach nicht nachgeholt.
    expect((await notes(monthly, "VAT_RETURN_DUE")).map((x) => x.dedupeKey)).not.toContain("VAT_RETURN_DUE:2483:02");
  });

  it("Dauerfrist: Sondervorauszahlung 10.02., Dezember des Vorjahres im Februar des Folgejahres", async () => {
    expect((await run(extension, "2483-02-03T09:00:00.000Z")).byType.VAT_RETURN_DUE).toBe(1);
    expect((await notes(extension, "VAT_RETURN_DUE")).map((x) => [x.dedupeKey, x.title])).toEqual([["VAT_RETURN_DUE:SVZ:2483", "Sondervorauszahlung 2483 fällig am 10.02.2483"]]);
    // Januar mit Dauerfrist fällig 10.03.2483.
    expect((await run(extension, "2483-03-03T09:00:00.000Z")).byType.VAT_RETURN_DUE).toBe(1);
    // Februar 2484: Dezember 2483 (10.02.2484) und Sondervorauszahlung 2484.
    expect((await run(extension, "2484-02-04T09:00:00.000Z")).byType.VAT_RETURN_DUE).toBe(2);
    expect((await notes(extension, "VAT_RETURN_DUE")).map((x) => x.dedupeKey)).toEqual([
      "VAT_RETURN_DUE:2483:01",
      "VAT_RETURN_DUE:2483:12",
      "VAT_RETURN_DUE:SVZ:2483",
      "VAT_RETURN_DUE:SVZ:2484",
    ]);
  });
});

describe("Zusammenfassende Meldung", () => {
  it("nur mit Werten ≠ 0, einmal je Zeitraum, 25. Tag", async () => {
    // Januar fällig 25.02.2483; Fenster ab 18.02.
    expect((await run(monthly, "2483-02-17T09:00:00.000Z")).byType.ZM_DUE ?? 0).toBe(0);
    expect((await run(monthly, "2483-02-18T09:00:00.000Z")).byType.ZM_DUE).toBe(1);
    expect((await run(monthly, "2483-02-19T09:00:00.000Z")).byType.ZM_DUE ?? 0).toBe(0);
    // Februar: Werte heben sich auf -> kein Hinweis.
    expect((await run(monthly, "2483-03-20T09:00:00.000Z")).byType.ZM_DUE ?? 0).toBe(0);
    expect(await notes(monthly, "ZM_DUE")).toEqual([
      {
        title: "Zusammenfassende Meldung 01/2483 fällig am 25.02.2483",
        body: "Werte unter Buchhaltung, Auswertungen, ZM prüfen und übermitteln. Vorerfassung, verbindlich ist die Buchführung der Kanzlei.",
        link: "/buchhaltung/auswertungen/zm?year=2483&period=01",
        dedupeKey: "ZM_DUE:2483:01",
      },
    ]);
  });

  it("ohne festgelegten Meldezeitraum kein ZM-Hinweis", async () => {
    const o = (await setupAccountingOrg({ year: Y, enabled: true, name: "Fristen ohne ZM" })).orgId;
    await setFiscalYearVat(o, Y, { vatPeriod: "QUARTER", permanentExtension: false }, "tester", { now: SETUP_NOW });
    await bookIgl(o, 1, 15, "kd-c", 30_000);
    const r = await run(o, "2483-02-18T09:00:00.000Z");
    expect(r.byType.ZM_DUE ?? 0).toBe(0);
    expect(r.byType.VAT_RETURN_DUE ?? 0).toBe(0);
    // Quartal: 1. Quartal fällig 10.04.2483 (Samstag) -> 12.04.2483.
    expect((await run(o, "2483-04-05T09:00:00.000Z")).byType.VAT_RETURN_DUE).toBe(1);
    expect((await notes(o, "VAT_RETURN_DUE"))[0].title).toBe("Umsatzsteuer-Voranmeldung 1. Quartal 2483 fällig am 12.04.2483");
  });
});

describe("Schalter", () => {
  it("ausgeschaltete Buchhaltung: keine Hinweise", async () => {
    const off = (await setupAccountingOrg({ year: Y, enabled: false, name: "Fristen aus" })).orgId;
    const r = await run(off, "2483-04-05T09:00:00.000Z");
    expect(r.byType.VAT_RETURN_DUE ?? 0).toBe(0);
    expect(await notes(off, "VAT_RETURN_DUE")).toEqual([]);
  });

  it("Pflichttypen: abgewählt oder in alten Einstellungen unbekannt -> Hinweis kommt trotzdem", async () => {
    expect(isMandatoryNotificationType("VAT_RETURN_DUE")).toBe(true);
    expect(isMandatoryNotificationType("ZM_DUE")).toBe(true);
    const muted = (await setupAccountingOrg({ year: Y, enabled: true, name: "Fristen stumm" })).orgId;
    await saveNotificationSettings(muted, { enabledTypes: ALL_NOTIFICATION_TYPES.filter((t) => t !== "VAT_RETURN_DUE" && t !== "ZM_DUE"), emailDigest: false });
    expect((await loadNotificationSettings(muted)).enabledTypes).toEqual(expect.arrayContaining(["VAT_RETURN_DUE", "ZM_DUE"]));
    // Bestandszeile aus der Zeit vor den Fristhinweisen (Typ fehlt in der gespeicherten Liste).
    await dbInternal.notificationSettings.update({ where: { orgId: muted }, data: { enabledTypesJson: JSON.stringify(["INVOICE_OVERDUE"]) }, select: { id: true } });
    const r = await run(muted, "2483-04-05T09:00:00.000Z");
    expect(r.byType.VAT_RETURN_DUE).toBe(1);
    expect(r.errors).toEqual([]);
  });

  it("woanders abgegeben: kein Hinweis für Voranmeldung und Sondervorauszahlung", async () => {
    const { orgId } = await setupAccountingOrg({ year: Y, enabled: true, name: "Fristen Woanders" });
    await setFiscalYearVat(orgId, Y, { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 1_000 }, "tester", { now: SETUP_NOW });
    const early = new Date(`${Y}-02-01T09:00:00.000Z`);
    await setVatElsewhere(orgId, { kind: "USTVA", year: Y, period: "01" }, true, "tester", early);
    await setVatElsewhere(orgId, { kind: "SVZ", year: Y, period: "SVZ" }, true, "tester", early);
    expect((await run(orgId, `${Y}-02-08T09:00:00.000Z`)).byType.VAT_RETURN_DUE ?? 0).toBe(0);
    expect((await run(orgId, `${Y}-03-08T09:00:00.000Z`)).byType.VAT_RETURN_DUE ?? 0).toBe(0);
    await setVatElsewhere(orgId, { kind: "USTVA", year: Y, period: "01" }, false, "tester", early);
    expect((await run(orgId, `${Y}-03-08T10:00:00.000Z`)).byType.VAT_RETURN_DUE).toBe(1);
  });

  it("vor dem Buchführungsbeginn endende Zeiträume: kein Hinweis", async () => {
    const late = (await setupAccountingOrg({ year: Y, start: `${Y}-05-01`, enabled: true, name: "Fristen Spätstart" })).orgId;
    // Q1 endet vor dem Start -> kein Hinweis zum 12.04.; Q2 fällig 12.07.2483 (10.07. Samstag? siehe vatReturnDue).
    expect((await run(late, "2483-04-05T09:00:00.000Z")).byType.VAT_RETURN_DUE ?? 0).toBe(0);
  });
});
