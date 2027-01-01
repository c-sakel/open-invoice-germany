/**
 * Aendert ein bestehendes Abo (Phase 8b, Task 4, §43) — Task 1/2 kannten nur
 * `createRecurring` (Anlage) und `updateRecurringStatusSchema` (reiner Statuswechsel).
 * Teil-Update: nur uebergebene Felder werden geaendert. Die Vorlage selbst ist KEIN
 * Beleg, die daraus erzeugten Rechnungen bleiben von dieser Aenderung unberuehrt. Alter und
 * neuer Stand stehen im Aenderungsprotokoll.
 */
import { resolveLineOssCategories } from "@/domain/product/oss-snapshot";
import { berlinDayStart } from "@/lib/berlin-time";
import { calendarDay } from "@/lib/date-only";
import { dbInternal } from "@/lib/db";
import { itemTaxRates, planLineSync, toRecurringLineRows } from "@/domain/recurring/lines";
import { lockRow } from "@/lib/db-lock";
import { addDays, isInitialSchedule, isMonthBased, normalizeToNoon, periodRange, rescheduleInterval, type BillingTiming, type RecurInterval } from "@/lib/recurring";
import { assertTimingFitsLines, resolveFirstSchedule, timingChangeDetails } from "@/domain/recurring/timing";
import { RecurringMissedPeriodsError, RecurringTimingChangeError } from "@/domain/recurring/errors";
import { resumePausedRecurringWithinTx } from "@/domain/recurring/resume";
import { countMissedStichtage } from "@/domain/payment-rule/resume-plan";
import { effectiveAnchorDay } from "@/domain/recurring/usage-period";
import { findLastBilled, findLastBilledEnd } from "@/domain/recurring/last-billed";
import { updateRecurringSchema, resolveLineCategories, type TaxScheme as TaxSchemeValue, type UpdateRecurringInput } from "@/schemas";
import { NotFoundError, InvalidOperationError } from "@/domain/errors";
import { RecurringError } from "@/domain/recurring/create";
import { formatDocDate } from "@/lib/i18n/doc";
import { logActivity } from "@/domain/activity/log";
import { assertAllowedTaxRates, ratesOfLines } from "@/domain/settings/tax-rates";
import { recordedChange } from "@/domain/audit/record";

export async function updateRecurringInvoice(orgId: string, id: string, raw: unknown, actor = "system", opts: { now?: Date } = {}) {
  const input: UpdateRecurringInput = updateRecurringSchema.parse(raw);

  return recordedChange({ orgId, actor }, { table: "RECURRING", where: { id, orgId } }, async (tx) => {
    // Phase 16e: OSS-Kategorie-Snapshot (explizit > Produkt der Org > null) fuer den Abo-Lauf.
    // Phase 18f: Sperre vor dem Lesen der Zeilen/Verbraeuche (serialisiert gegen Erfassung und Lauf).
    await lockRow(tx, "RecurringInvoice", id, orgId);
    const existing = await tx.recurringInvoice.findFirst({
      where: { id, orgId },
      select: {
        id: true,
        startDate: true,
        endDate: true,
        issuedCount: true,
        status: true,
        autoSend: true,
        interval: true,
        intervalCount: true,
        anchorDay: true,
        billingTiming: true,
        nextRunDate: true,
        maxRuns: true,
        taxScheme: true,
        collectiveBilling: true,
        invoiceHeading: true,
        lines: { select: { id: true, taxRate: true, lineType: true, billing: true } },
      },
    });
    if (!existing) throw new NotFoundError("Abo nicht gefunden.");

    // Sammelrechnung: der resultierende Zustand (gespeichert + Patch) braucht eine Blockueberschrift.
    const effectiveCollective = input.collectiveBilling !== undefined ? input.collectiveBilling : existing.collectiveBilling;
    const effectiveHeading = input.invoiceHeading !== undefined ? input.invoiceHeading : existing.invoiceHeading;
    if (effectiveCollective && (effectiveHeading === null || effectiveHeading.trim() === "")) {
      throw new RecurringError("Blocküberschrift ist für Sammelrechnungen Pflicht.");
    }

    // Fix-Welle (Nit): ein aus ENDED reaktiviertes Abo (status -> ACTIVE) behaelt sein
    // bisheriges maxRuns unveraendert bei — war das Abo bereits ENDED, WEIL issuedCount
    // >= maxRuns erreicht war (siehe recurring/run.ts), wuerde die Reaktivierung ohne
    // gleichzeitige maxRuns-Erhoehung den naechsten Lauf sofort wieder auf ENDED setzen
    // (stiller Zyklus statt eines Fehlers). Effektives maxRuns = neuer Wert (falls in
    // diesem Aufruf mitgegeben) sonst der bestehende.
    const effectiveMaxRuns = input.maxRuns !== undefined ? input.maxRuns : existing.maxRuns;
    if (input.status === "ACTIVE" && existing.status === "ENDED" && effectiveMaxRuns != null && existing.issuedCount >= effectiveMaxRuns) {
      throw new InvalidOperationError(
        `Abo kann nicht reaktiviert werden: issuedCount (${existing.issuedCount}) hat maxRuns (${effectiveMaxRuns}) bereits erreicht. Zuerst maxRuns erhöhen oder entfernen.`,
      );
    }

    // Versand setzt Festschreibung voraus (wie bei der Anlage): autoSend erzwingt autoFinalize. Nur das Abschalten
    // der Festschreibung bei weiter eingeschaltetem Versand ist ein Widerspruch und wird gemeldet.
    if (input.autoFinalize === false && input.autoSend === undefined && existing.autoSend) {
      throw new RecurringError("Automatischer Versand setzt die automatische Festschreibung voraus. Zuerst autoSend ausschalten.");
    }
    const autoFinalize = input.autoSend === true ? true : input.autoFinalize;

    const endDate = input.endDate === undefined ? undefined : input.endDate ? normalizeToNoon(input.endDate) : null;
    const effectiveEndDate = endDate === undefined ? existing.endDate : endDate;
    const activating = input.status === "ACTIVE" && existing.status !== "ACTIVE";
    if (activating && existing.status === "ENDED" && effectiveEndDate && existing.nextRunDate > effectiveEndDate) {
      throw new InvalidOperationError("Abo kann nicht reaktiviert werden: Das Enddatum liegt vor dem nächsten Stichtag. Zuerst das Enddatum ändern oder entfernen.");
    }

    let resumedWithMissed = false;
    // Fortsetzen (PAUSED/ENDED -> ACTIVE) mit Rueckstand: Auswahl Pflicht, Umsetzung ueber den gemeinsamen Fortsetzen-Pfad.
    if (activating) {
      const now = opts.now ?? new Date();
      const missed = countMissedStichtage({
        nextRunDate: existing.nextRunDate,
        interval: existing.interval as RecurInterval,
        intervalCount: existing.intervalCount,
        anchorDay: effectiveAnchorDay(existing, existing.lines.some((l) => l.billing === "USAGE")),
        now,
      });
      if (missed > 0) {
        if (input.missedPeriods === undefined) throw new RecurringMissedPeriodsError(missed, existing.status === "ENDED" ? "beendet" : "pausiert");
        const res = await resumePausedRecurringWithinTx(tx, orgId, id, { missedPeriods: input.missedPeriods, now, actor, strict: true, allowEnded: true, endDate });
        if (!res.resumed && res.ended) throw new RecurringError(res.note);
        if (!res.resumed && res.blocked) {
          throw new InvalidOperationError(
            "Offener Verbrauch in übersprungenen Zeiträumen: Verbräuche zuerst abrechnen oder stornieren, oder die versäumten Zeiträume nachträglich abrechnen (BILL).",
          );
        }
        if (!res.resumed) throw new InvalidOperationError(`Das Abo wurde nicht fortgesetzt: ${res.note}.`);
        resumedWithMissed = true;
      }
    }

    // Fix-Runde 1 (Koordinator, Abo-Bearbeiten-UI): startDate ist nachtraeglich aenderbar.
    const startDate = input.startDate === undefined ? undefined : normalizeToNoon(input.startDate);
    const effectiveStartDate = startDate ?? existing.startDate;

    if (effectiveEndDate && effectiveEndDate < effectiveStartDate) {
      throw new RecurringError("Enddatum liegt vor dem Startdatum.");
    }

    // Abrechnungsart (R10): Wechsel nur ohne offene Verbraeuche; bei bereits erzeugten Rechnungen nur bestaetigt.
    const currentTiming = existing.billingTiming as BillingTiming;
    const effectiveTiming: BillingTiming = input.billingTiming ?? currentTiming;
    const timingChanged = effectiveTiming !== currentTiming;
    const effectiveInterval = (input.interval ?? existing.interval) as RecurInterval;
    const effectiveCount = input.intervalCount ?? existing.intervalCount;

    // Verbrauchspositionen vertragen sich nicht mit Abrechnung im Voraus (Zustand nach dem Zeilenabgleich).
    const storedBilling = new Map(existing.lines.map((l) => [l.id, l.billing]));
    const hasUsageLines = input.lines
      ? input.lines.some((l) => (l.billing ?? (l.id !== undefined ? storedBilling.get(l.id) : undefined)) === "USAGE")
      : existing.lines.some((l) => l.billing === "USAGE");
    assertTimingFitsLines(effectiveTiming, hasUsageLines);

    // nextRunDate/Ankertag NUR neu berechnen, wenn noch keine Rechnung erzeugt wurde (issuedCount===0) —
    // sonst wuerde eine nachtraegliche Aenderung den bereits fortgeschrittenen Erzeugungsplan eines
    // laufenden Abos zurueckspulen. Vor dem ersten Lauf gilt dieselbe Ableitung wie bei der Anlage.
    // Bestandsabo (vor der Abrechnungsart angelegt: nachträglich, kein Anker, Stichtag = Start) bleibt bei reinen
    // Intervall-/Ankeränderungen auf der alten Semantik (sonst würden Starttage 29.–31. plötzlich abgelehnt).
    const legacySchedule =
      existing.billingTiming === "ARREARS" && existing.anchorDay === null && calendarDay(existing.nextRunDate) === calendarDay(existing.startDate);
    // Ankertag nur bei monats-/quartals-/jahresbasiertem Rhythmus; bei DAY/WEEKLY wird eine Angabe ignoriert.
    const anchorInput = isMonthBased(effectiveInterval) ? input.anchorDay : undefined;
    const intervalChanged =
      (input.interval !== undefined && input.interval !== existing.interval) ||
      (input.intervalCount !== undefined && input.intervalCount !== existing.intervalCount);
    const currentAnchor = effectiveAnchorDay(existing, existing.lines.some((l) => l.billing === "USAGE"));
    const currentSchedule = {
      timing: currentTiming,
      nextRunDate: existing.nextRunDate,
      interval: existing.interval as RecurInterval,
      intervalCount: existing.intervalCount,
      anchorDay: currentAnchor,
    };
    // Ohne Rechnung, aber mit bereits weitergerücktem Stichtag (übersprungene Zeiträume, Perioden ohne Verbrauch):
    // ein reiner Intervallwechsel schließt an, statt die übersprungenen Zeiträume wieder zu öffnen.
    const advancedWithoutInvoice = existing.issuedCount === 0 && !legacySchedule && !isInitialSchedule(currentSchedule, existing.startDate);
    const reschedule =
      existing.issuedCount === 0 &&
      (startDate !== undefined || timingChanged || (!legacySchedule && ((intervalChanged && !advancedWithoutInvoice) || anchorInput != null)));
    // Intervallwechsel im laufenden Abo: der nächste Zeitraum schließt lückenlos an den letzten an.
    const continueSchedule = intervalChanged && !reschedule && (existing.issuedCount > 0 || advancedWithoutInvoice);
    if (resumedWithMissed && (reschedule || continueSchedule)) {
      throw new InvalidOperationError(
        "Fortsetzen mit versäumten Zeiträumen und Änderung von Startdatum, Intervall, Ankertag oder Abrechnungsart sind nicht in einem Schritt möglich. Zuerst fortsetzen, dann ändern.",
      );
    }
    let nextRunDate: Date | undefined;
    let derivedAnchorDay: number | null | undefined;
    if (reschedule) {
      const first = resolveFirstSchedule(effectiveTiming, effectiveStartDate, effectiveInterval, effectiveCount, anchorInput);
      nextRunDate = first.stichtag;
      derivedAnchorDay = first.anchorDay;
    } else if (continueSchedule) {
      // Beim gleichzeitigen Wechsel der Abrechnungsart bleibt der Stichtag stehen (Rückfrage unten zeigt Lücke/Überlappung).
      const previousEnd = !timingChanged && currentTiming === "ARREARS" && currentAnchor === null ? await findLastBilledEnd(tx, orgId, id) : null;
      const cont = rescheduleInterval(
        { ...currentSchedule, timing: timingChanged ? "ADVANCE" : currentTiming, previousEnd },
        { interval: effectiveInterval, intervalCount: effectiveCount },
      );
      nextRunDate = cont.nextRunDate;
      derivedAnchorDay = cont.anchorDay;
      if (existing.status !== "ENDED" && effectiveEndDate && cont.nextRunDate > effectiveEndDate && existing.nextRunDate <= effectiveEndDate) {
        throw new RecurringError(
          `Mit dem neuen Intervall liegt der nächste Stichtag (${formatDocDate(cont.nextRunDate, "de")}) nach dem Enddatum. Der offene Zeitraum bis zum Enddatum ließe sich so nicht abrechnen: Enddatum anpassen oder ein kürzeres Intervall wählen.`,
        );
      }
      if (activating) {
        const now = opts.now ?? new Date();
        if (countMissedStichtage({ nextRunDate: cont.nextRunDate, interval: effectiveInterval, intervalCount: effectiveCount, anchorDay: cont.anchorDay, now }) > 0) {
          throw new InvalidOperationError("Fortsetzen und Intervall ändern sind hier nicht in einem Schritt möglich: Nach dem Wechsel gäbe es versäumte Zeiträume. Zuerst fortsetzen, dann ändern.");
        }
      }
    }
    if (!reschedule && anchorInput != null && anchorInput !== (derivedAnchorDay !== undefined ? derivedAnchorDay : existing.anchorDay)) {
      // Ohne Neuberechnung gilt dieselbe Regel wie bei der Anlage: Ankertag nur wie berechnet.
      throw new RecurringError("Ankertag muss dem Tag des ersten Stichtags entsprechen.");
    }

    if (timingChanged) {
      const openForTiming = await tx.recurringUsage.count({ where: { recurringInvoiceId: id, orgId, invoiceId: null, voidedAt: null } });
      if (openForTiming > 0) {
        throw new RecurringError("Die Abrechnungsart kann nicht geändert werden, solange offene Verbräuche existieren. Verbräuche zuerst abrechnen oder stornieren.");
      }
      if (existing.issuedCount > 0 && input.acknowledgeTimingChange !== true) {
        // Einzel- und Sammelrechnungen (Entwürfe/stornierte zählen nicht); Bestand ohne Zeitraum: Leistungsdatum = Stichtag.
        const last = await findLastBilled(tx, orgId, id);
        let lastBilled: { start: Date; end: Date } | null = null;
        if (last?.period) {
          lastBilled = last.period;
        } else if (last?.deliveryDate) {
          // Bestand ohne Leistungszeitraum: Leistungsdatum = Stichtag (Ende), Beginn = voriger Stichtag + 1 Tag.
          // Mit den ALTEN Intervallwerten gerechnet, die diese Rechnung erzeugt haben (nicht mit einem im selben Patch geänderten).
          lastBilled = { start: addDays(periodRange(last.deliveryDate, existing.interval as RecurInterval, existing.intervalCount, existing.anchorDay).start, 1), end: last.deliveryDate };
        }
        throw new RecurringTimingChangeError(
          timingChangeDetails(lastBilled, {
            timing: effectiveTiming,
            stichtag: existing.nextRunDate,
            interval: effectiveInterval,
            count: effectiveCount,
            anchorDay: derivedAnchorDay !== undefined ? derivedAnchorDay : anchorInput !== undefined ? anchorInput : existing.anchorDay,
            endDate: effectiveEndDate,
          }),
        );
      }
    }

    // Phase 18f: Perioden offener Verbraeuche haengen an Stichtag/Intervall/Anker — Aenderung waere veraltet.
    const newAnchorDay = derivedAnchorDay !== undefined ? derivedAnchorDay : anchorInput;
    const scheduleChanged =
      (input.interval !== undefined && input.interval !== existing.interval) ||
      (input.intervalCount !== undefined && input.intervalCount !== existing.intervalCount) ||
      (newAnchorDay !== undefined && newAnchorDay !== existing.anchorDay) ||
      (nextRunDate !== undefined && calendarDay(nextRunDate) !== calendarDay(existing.nextRunDate));
    if (scheduleChanged) {
      const openUsage = await tx.recurringUsage.count({ where: { recurringInvoiceId: id, orgId, invoiceId: null, voidedAt: null } });
      if (openUsage > 0) {
        throw new RecurringError("Stichtag, Intervall oder Ankertag können nicht geändert werden, solange offene Verbräuche existieren. Verbräuche zuerst abrechnen oder stornieren.");
      }
    }
    // Phase 18f: Ein frueheres Enddatum oder das Beenden des Abos wuerde offene Verbraeuche nach dem neuen
    // Ende bzw. ueberhaupt nie mehr abrechnen — ablehnen statt still offen stehen lassen.
    const endsEarlier = endDate !== undefined && endDate !== null && (existing.endDate === null || calendarDay(endDate) < calendarDay(existing.endDate));
    const endsNow = input.status === "ENDED" && existing.status !== "ENDED";
    if (endsEarlier || endsNow) {
      const stranded = await tx.recurringUsage.count({
        where: {
          recurringInvoiceId: id,
          orgId,
          invoiceId: null,
          voidedAt: null,
          ...(endsNow ? {} : { periodEnd: { gte: berlinDayStart(endDate as Date, 1) } }),
        },
      });
      if (stranded > 0) {
        throw new RecurringError(
          endsNow
            ? "Das Abo kann nicht beendet werden, solange offene Verbräuche existieren. Verbräuche zuerst abrechnen oder stornieren."
            : "Das Enddatum liegt vor offenen Verbräuchen, die dann nie abgerechnet würden. Verbräuche zuerst abrechnen oder stornieren.",
        );
      }
    }
    const ossCategories = input.lines ? await resolveLineOssCategories(tx, orgId, input.lines) : [];
    let lineRows: ReturnType<typeof toRecurringLineRows> = [];
    let sync: ReturnType<typeof planLineSync> | null = null;
    if (input.lines) {
      await assertAllowedTaxRates(tx, orgId, ratesOfLines(input.lines), { existing: itemTaxRates(existing.lines) });
      // Phase 18f: Zeilen behalten ihre Id (Verbrauchssaetze verweisen darauf) — Abgleich statt deleteMany.
      const stored = await tx.recurringInvoiceLine.findMany({ where: { recurringInvoiceId: id }, select: { id: true, billing: true } });
      // Fehlt `billing` bei vorhandener Zeilen-Id, gilt der bisherige Wert (nicht still FIXED).
      const storedBilling = new Map(stored.map((l) => [l.id, l.billing]));
      const inputLines = input.lines.map((l) => {
        const prev = l.id !== undefined ? storedBilling.get(l.id) : undefined;
        if (l.billing !== undefined || prev === undefined) return l;
        // Verbrauchszeile bleibt Verbrauchszeile; ihre Menge ergibt sich aus den Verbraeuchen (immer 0 gespeichert).
        return prev === "USAGE" ? { ...l, billing: "USAGE" as const, quantityMilli: 0 } : { ...l, billing: "FIXED" as const };
      });
      lineRows = toRecurringLineRows(resolveLineCategories(inputLines, existing.taxScheme as TaxSchemeValue), ossCategories);
      const open = await tx.recurringUsage.groupBy({
        by: ["recurringLineId"],
        where: { recurringInvoiceId: id, invoiceId: null, voidedAt: null, recurringLineId: { not: null } },
        _count: { _all: true },
      });
      const openByLine = new Map(open.flatMap((g) => (g.recurringLineId ? [[g.recurringLineId, g._count._all] as const] : [])));
      sync = planLineSync(
        stored.map((l) => ({ id: l.id, billing: l.billing, openUsage: openByLine.get(l.id) ?? 0 })),
        inputLines.map((l) => ({ id: l.id, billing: l.billing })),
      );
      if (sync.delete.length > 0) await tx.recurringInvoiceLine.deleteMany({ where: { recurringInvoiceId: id, id: { in: sync.delete } } });
      for (const [index, row] of lineRows.entries()) {
        const lineId = input.lines[index]?.id;
        if (lineId !== undefined) await tx.recurringInvoiceLine.update({ where: { id: lineId }, data: row });
      }
    }

    return tx.recurringInvoice.update({
      where: { id },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.interval !== undefined ? { interval: input.interval } : {}),
        ...(input.intervalCount !== undefined ? { intervalCount: input.intervalCount } : {}),
        ...(newAnchorDay !== undefined ? { anchorDay: newAnchorDay } : {}),
        ...(timingChanged ? { billingTiming: effectiveTiming } : {}),
        ...(startDate !== undefined ? { startDate } : {}),
        ...(nextRunDate !== undefined ? { nextRunDate } : {}),
        ...(endDate !== undefined ? { endDate } : {}),
        ...(input.maxRuns !== undefined ? { maxRuns: input.maxRuns } : {}),
        ...(input.paymentTermsDays !== undefined ? { paymentTermsDays: input.paymentTermsDays } : {}),
        ...(autoFinalize !== undefined ? { autoFinalize } : {}),
        ...(input.autoSend !== undefined ? { autoSend: input.autoSend } : {}),
        ...(input.emailTemplateId !== undefined ? { emailTemplateId: input.emailTemplateId } : {}),
        ...(input.showPeriodText !== undefined ? { showPeriodText: input.showPeriodText } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
        ...(input.collectiveBilling !== undefined ? { collectiveBilling: input.collectiveBilling } : {}),
        ...(input.invoiceHeading !== undefined ? { invoiceHeading: input.invoiceHeading } : {}),
        ...(input.language !== undefined ? { language: input.language } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(sync && sync.create.length > 0 ? { lines: { create: sync.create.flatMap((index) => (lineRows[index] ? [lineRows[index]] : [])) } } : {}),
      },
      include: { lines: { orderBy: { position: "asc" } } },
    });
  }).then(async (updated) => {
    // Fix-Welle (Nit): RECURRING ist eine deklarierte ActivityEntityType, hatte aber
    // keinen Schreiber fuer Abo-Bearbeitungen — die Timeline eines Abos zeigte bisher
    // keinerlei UPDATED-Eintraege. Ausserhalb der Transaktion (logActivity() wirft nie,
    // siehe S8) — die Aenderung ist zu diesem Zeitpunkt bereits committet.
    await logActivity(dbInternal, { orgId, entityType: "RECURRING", entityId: id, type: "UPDATED", actor });
    return updated;
  });
}
