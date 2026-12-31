/**
 * Hinweis auf faellige Meldungen (Benachrichtigungslauf): je Zeitraum hoechstens einmal, fruehestens
 * `REPORT_NOTIFY_DAYS` Tage vor dem Faelligkeitstag und spaetestens an ihm. Nur bei eingeschalteter Buchhaltung und
 * angelegtem Geschaeftsjahr; nie Betraege, Namen oder USt-IdNrn.
 *
 * - USt-Voranmeldung (`VAT_RETURN_DUE`): jeder Zeitraum des Jahres mit Voranmeldung (MONTH/QUARTER), der nach dem
 *   Buchfuehrungsbeginn endet; auch ohne Werte (die Voranmeldung ist auch dann abzugeben).
 * - Sondervorauszahlung (`VAT_RETURN_DUE`): bei monatlicher Voranmeldung mit Dauerfristverlaengerung, Frist 10.02.
 * - Beide nicht fuer Zeitraeume, die als „schon woanders abgegeben“ vermerkt sind (`elsewhere.ts`).
 * - Zusammenfassende Meldung (`ZM_DUE`): nur bei festgelegtem Meldezeitraum und Werten ≠ 0 im Meldezeitraum (`getZmReport`).
 *
 * Beide Typen sind Pflichttypen (nicht abwaehlbar); ohne eingeschaltete Buchhaltung entsteht nie ein Hinweis.
 */
import { dbInternal } from "@/lib/db";
import { berlinParts } from "@/lib/berlin-time";
import { createNotification } from "@/domain/notifications/create";
import type { NotificationType } from "@/domain/notifications/settings";
import { REPORT_NOTIFY_DAYS } from "../../constants";
import { readFiscalYearVat } from "../../fiscal-year";
import { getZmReport } from "../zm/report";
import { listVatElsewhere } from "./elsewhere";
import { periodRange, reportPeriodsOf, specialPrepaymentDue, vatReturnDue, zmDue, type ReportPeriod } from "../deadlines";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ReportDueResult {
  VAT_RETURN_DUE: number;
  ZM_DUE: number;
}

function periodLabel(year: number, period: ReportPeriod): string {
  return period.startsWith("Q") ? `${period.slice(1)}. Quartal ${year}` : `${period}/${year}`;
}

function germanDay(d: Date): string {
  return `${String(d.getUTCDate()).padStart(2, "0")}.${String(d.getUTCMonth() + 1).padStart(2, "0")}.${d.getUTCFullYear()}`;
}

/** Faelligkeit `due` (UTC-Mitternacht) liegt im Hinweisfenster des Berliner Kalendertags `todayUtc`. */
function inWindow(due: Date, todayUtc: number): boolean {
  return todayUtc >= due.getTime() - REPORT_NOTIFY_DAYS * DAY_MS && todayUtc <= due.getTime();
}

/**
 * Gibt es im Meldezeitraum ZM-Werte ≠ 0? Grundlage ist die ZM selbst (`getZmReport`: Zuordnung nach § 18a Abs. 8 UStG,
 * je USt-IdNr.): Zeilen oder Klaerposten mit Betrag. Kleinunternehmer melden nicht (leer).
 */
async function hasZmValues(orgId: string, year: number, period: ReportPeriod, now: Date): Promise<boolean> {
  const zm = await getZmReport(orgId, { year, period, now });
  return zm.rows.length > 0 || zm.clarify.length > 0;
}

export async function checkReportDueNotifications(orgId: string, now: Date, enabled: ReadonlySet<NotificationType>): Promise<ReportDueResult> {
  const result: ReportDueResult = { VAT_RETURN_DUE: 0, ZM_DUE: 0 };
  const wantVat = enabled.has("VAT_RETURN_DUE");
  const wantZm = enabled.has("ZM_DUE");
  if (!wantVat && !wantZm) return result;
  const settings = await dbInternal.accountingSettings.findUnique({
    where: { orgId },
    select: { enabled: true, setupCompletedAt: true, bookkeepingStart: true, zmPeriod: true },
  });
  if (!settings || !settings.enabled || settings.setupCompletedAt === null) return result;
  const today = berlinParts(now);
  const todayUtc = Date.UTC(today.year, today.month - 1, today.day);
  const start = settings.bookkeepingStart?.getTime() ?? Number.NEGATIVE_INFINITY;
  const zmPeriod = settings.zmPeriod === "MONTH" || settings.zmPeriod === "QUARTER" ? settings.zmPeriod : null;

  const elsewhere = new Set((wantVat ? await listVatElsewhere(orgId, [today.year - 1, today.year]) : []).map((e) => `${e.kind}:${e.year}:${e.period}`));

  // Faelligkeiten reichen hoechstens bis Februar des Folgejahres (Dezember mit Dauerfrist, Sondervorauszahlung).
  for (const year of [today.year - 1, today.year]) {
    const fy = await dbInternal.fiscalYear.findUnique({ where: { orgId_year: { orgId, year } }, select: { id: true } });
    if (!fy) continue;
    const vat = await readFiscalYearVat(dbInternal, orgId, year);

    if (wantVat && vat.vatPeriod !== "NONE") {
      for (const period of reportPeriodsOf(vat.vatPeriod)) {
        if (periodRange(year, period).to.getTime() <= start || elsewhere.has(`USTVA:${year}:${period}`)) continue;
        const due = vatReturnDue(year, period, vat.permanentExtension);
        if (!inWindow(due, todayUtc)) continue;
        const created = await createNotification({
          orgId,
          type: "VAT_RETURN_DUE",
          title: `Umsatzsteuer-Voranmeldung ${periodLabel(year, period)} fällig am ${germanDay(due)}`,
          body: "Unter Buchhaltung, Umsatzsteuer Schritt für Schritt vorbereiten und selbst übermitteln. Vorerfassung, verbindlich ist die Buchführung der Kanzlei.",
          link: `/buchhaltung/umsatzsteuer?year=${year}&period=${period}`,
          entityType: "VAT_RETURN",
          entityId: orgId,
          dedupeKey: `VAT_RETURN_DUE:${year}:${period}`,
          at: now,
        });
        if (created) result.VAT_RETURN_DUE += 1;
      }
    }

    if (wantVat && vat.vatPeriod === "MONTH" && vat.permanentExtension && !elsewhere.has(`SVZ:${year}:SVZ`)) {
      const due = specialPrepaymentDue(year);
      if (inWindow(due, todayUtc)) {
        const created = await createNotification({
          orgId,
          type: "VAT_RETURN_DUE",
          title: `Sondervorauszahlung ${year} fällig am ${germanDay(due)}`,
          body: "Anmeldung der Sondervorauszahlung (Dauerfristverlängerung) prüfen und übermitteln. Vorerfassung, verbindlich ist die Buchführung der Kanzlei.",
          link: `/buchhaltung/auswertungen/umsatzsteuer?year=${year}`,
          entityType: "VAT_RETURN",
          entityId: orgId,
          dedupeKey: `VAT_RETURN_DUE:SVZ:${year}`,
          at: now,
        });
        if (created) result.VAT_RETURN_DUE += 1;
      }
    }

    if (wantZm && zmPeriod !== null) {
      for (const period of reportPeriodsOf(zmPeriod)) {
        if (periodRange(year, period).to.getTime() <= start) continue;
        const due = zmDue(year, period);
        if (!inWindow(due, todayUtc)) continue;
        if (!(await hasZmValues(orgId, year, period, now))) continue;
        const created = await createNotification({
          orgId,
          type: "ZM_DUE",
          title: `Zusammenfassende Meldung ${periodLabel(year, period)} fällig am ${germanDay(due)}`,
          body: "Werte unter Buchhaltung, Auswertungen, ZM prüfen und übermitteln. Vorerfassung, verbindlich ist die Buchführung der Kanzlei.",
          link: `/buchhaltung/auswertungen/zm?year=${year}&period=${period}`,
          entityType: "ZM",
          entityId: orgId,
          dedupeKey: `ZM_DUE:${year}:${period}`,
          at: now,
        });
        if (created) result.ZM_DUE += 1;
      }
    }
  }
  return result;
}
