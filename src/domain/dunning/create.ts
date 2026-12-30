/**
 * Erstellt die naechste Mahnstufe zu einer ueberfaelligen, offenen Rechnung. Ab Phase 6
 * (Task 2) stufenbasiert (`DunningStage`, konfigurierbar) statt der fest verdrahteten
 * vier Level aus Phase <6 — Fristen/Zinsen/Gebuehren kommen aus der jeweiligen Stufe,
 * nicht mehr aus `opts`. `dunningScheduleFor` (schedule.ts, rein) entscheidet, welche
 * Stufe dran ist und ob sie bereits faellig ist.
 */
import { dbInternal } from "@/lib/db";
import { berlinCalendarDay } from "@/lib/berlin-time";
import { assignDocumentNumber } from "@/domain/numbering/ranges";
import { computeInterestSegments } from "@/lib/dunning";
import { loadBaseRates } from "@/domain/dunning/base-rate";
import { verzugStart, type Dispatch } from "@/domain/dunning/verzug";
import { dunningScheduleFor, latestDunning, reachedStageIds, type StageLike } from "@/domain/dunning/schedule";
import { loadDunningSettings } from "@/domain/dunning/settings";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { logActivity } from "@/domain/activity/log";
import { emitEvent } from "@/domain/webhook/emit";
import { serializeDunning } from "@/api/serializers/dunning";
import { openAmountCents as computeOpenAmountCents } from "@/domain/invoice/amounts";
import { buildSellerSnapshot, parseContactSnapshot } from "@/domain/snapshot";
import { resolveBuyerSnapshot } from "@/domain/document/snapshot-input";
import { fromEurCents } from "@/domain/fx/convert";
import { formatDateDe } from "@/lib/template/format";
import { NotFoundError } from "@/domain/errors";
import { loadBrandingSettings } from "@/domain/settings/branding";
import { resolveLayoutId } from "@/domain/settings/layout";
import { resolveLayoutSelection } from "@/domain/layout-design/resolve";

// B7 (Fix-Welle, Ruling Koordinator): Teil-/Abschlags-/Schlussrechnungen sind reguläre,
// enforceable Forderungen und muessen mahnbar sein wie eine normale Rechnung.
// Exportiert fuer den Scheduler (Task 3, dunning/auto.ts) — dieselbe Kandidatenmenge,
// keine zweite, potenziell abweichende Liste.
export const DUNNABLE_TYPES = new Set(["INVOICE", "CORRECTION", "PARTIAL", "DOWNPAYMENT", "FINAL"]);

export class DunningError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DunningError";
  }
}

/** Fremdwaehrungsrechnung ohne eingefrorenen Kurs: EUR-Betraege der Stufe sind nicht umrechenbar (nie 1:1 uebernehmen). */
export class DunningFxError extends DunningError {
  constructor(currency: string) {
    super(
      `Für die Rechnung in ${currency} ist kein Wechselkurs gespeichert: 40-€-Pauschale und Mahnkosten lassen sich nicht umrechnen. Mahnung erst ohne Pauschale und Mahnkosten an der Mahnstufe möglich.`,
    );
    this.name = "DunningFxError";
  }
}

/** § 288 Abs. 5 BGB: 40 EUR. */
const FLAT_FEE_EUR_CENTS = 4000;

export interface DunningOptions {
  actor?: string;
  now?: Date;
  /** Konkrete Zusatzkosten in der Waehrung der Rechnung (kein pauschaler AGB-Betrag!), nur wirksam ab Stufe order >= 2. */
  lateFeeCents?: number;
  /** Manuelle Erstellung vor Faelligkeit der naechsten Stufe erzwingen. */
  force?: boolean;
  createdBy?: "user" | "scheduler" | "mcp" | "api";
  /** Fix-Runde 1 (Koordinator-Ruling b, 2026-09-04): wenn gesetzt, muss invoiceId zu
   *  dieser Organisation gehoeren, sonst NotFoundError — bisher ungeprueft (vorbestehende
   *  Luecke, siehe frueher src/app/api/invoices/[id]/dunning/route.ts). Optional, damit
   *  interne Aufrufer ohne Organisationskontext nicht brechen. */
  orgId?: string;
}

interface DunningStageRow extends StageLike {
  id: string;
  name: string;
  feeCents: number;
  newDueDays: number;
  calculateInterest: boolean;
  includeB2BFlatFee: boolean;
}

export async function createDunning(invoiceId: string, opts: DunningOptions = {}) {
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? "system";
  const force = opts.force ?? false;
  const createdBy = opts.createdBy ?? "user";

  const inv0 = await dbInternal.invoice.findUnique({ where: { id: invoiceId }, select: { orgId: true } });
  // Fix-Runde (Koordinator-Ruling a, Task 3): eine voellig unbekannte invoiceId ist
  // "nicht gefunden" (404), kein Zustandskonflikt (409) — vorher DunningError.
  if (!inv0) throw new NotFoundError("Rechnung nicht gefunden.");
  if (opts.orgId && inv0.orgId !== opts.orgId) throw new NotFoundError("Rechnung nicht gefunden.");
  // Basiszinssatz aus den org-weiten Mahnwesen-Einstellungen (Selbstheilung legt sie
  // bei Bedarf an) — AUSSERHALB der Transaktion, da hier nur gelesen wird und der Upsert
  // (Anlegen der Default-Zeile) keine GoBD-relevante Schreibaktion ist.
  // Hinweis Kettenretry: Einstellungen/Branding werden vor der Transaktion gelesen und bei einem
  // Wiederholungsversuch nicht neu geladen (ms-Fenster; die Layoutversion wird in der Tx aufgeloest).
  const settings = await loadDunningSettings(inv0.orgId);
  // Phase 16g: Design der Mahnung (Typ-Map DUNNING > Organisationsstandard); die Version wird in der Tx eingefroren.
  const brand = await loadBrandingSettings(inv0.orgId);
  const layoutRef = resolveLayoutId({ overrideLayoutId: null, layoutByType: brand.layoutByType, orgDefault: brand.layoutId, docType: "DUNNING" });

  return withChangeLogRetry(() => dbInternal.$transaction(async (tx) => {
    const inv = await tx.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        customer: true,
        org: true,
        // Nit (Fix-Welle): kein `take: 1` mehr — `latestDunning` (schedule.ts) bestimmt
        // die "letzte Mahnung" jetzt einheitlich ueber alle drei Aufrufer hinweg (siehe
        // dort), nicht mehr per DB-seitigem orderBy+take.
        dunnings: {
          select: { id: true, createdAt: true, dueDate: true, sentAt: true, level: true, stageId: true, stage: { select: { order: true } } },
        },
      },
    });
    if (!inv) throw new NotFoundError("Rechnung nicht gefunden.");
    if (!DUNNABLE_TYPES.has(inv.type)) throw new DunningError("Nur Rechnungen können gemahnt werden.");
    if (inv.status === "DRAFT") throw new DunningError("Die Rechnung muss zuerst festgeschrieben werden.");
    if (inv.status === "CANCELLED") throw new DunningError("Die Rechnung ist storniert.");
    if (inv.status === "PAID") throw new DunningError("Die Rechnung ist bereits vollständig bezahlt.");

    // Mahnprozess-Status (Phase 6): PAUSED mit abgelaufener Frist wird in DERSELBEN
    // Transaktion wieder auf ACTIVE gesetzt (Neuerstellung darf dann stattfinden);
    // STOPPED ist dauerhaft und wirft immer; ACTIVE erlaubt normal weiter.
    let dunningState = inv.dunningState;
    if (dunningState === "STOPPED") {
      throw new DunningError("Der Mahnprozess dieser Rechnung wurde dauerhaft angehalten.");
    }
    if (dunningState === "PAUSED") {
      // S1 (Fix-Welle): `pausedUntil` ist am Schema (dunningStateInputSchema) fuer
      // state=PAUSED inzwischen Pflicht — ueber die API kann PAUSED ohne Datum also nicht
      // mehr entstehen. Dieser Zweig bleibt trotzdem defensiv: fehlt `dunningPausedUntil`
      // dennoch (z. B. Altdaten, direkter DB-Zugriff), BLOCKIERT er weiterhin (kein Datum
      // = kein belegbares Ende der Pause), statt die Pause stillschweigend aufzuheben und
      // die Mahnung trotzdem zu erstellen.
      if (!inv.dunningPausedUntil) {
        throw new DunningError("Der Mahnprozess ist pausiert (ohne Enddatum) — bitte zuerst ein Enddatum setzen oder aktiv schalten.");
      }
      if (inv.dunningPausedUntil.getTime() > now.getTime()) {
        throw new DunningError(`Der Mahnprozess ist bis ${formatDateDe(inv.dunningPausedUntil)} pausiert.`);
      }
      dunningState = "ACTIVE";
      await tx.invoice.update({ where: { id: invoiceId }, data: { dunningState: "ACTIVE", dunningPausedUntil: null } });
    }

    const openAmount = computeOpenAmountCents(inv);
    if (openAmount <= 0) throw new DunningError("Kein offener Betrag.");

    const dueDate = inv.dueDate ?? inv.issueDate;

    const stages: DunningStageRow[] = await tx.dunningStage.findMany({
      where: { orgId: inv.orgId },
      select: { id: true, name: true, order: true, enabled: true, daysAfterDue: true, feeCents: true, newDueDays: true, calculateInterest: true, includeB2BFlatFee: true },
    });
    const last = latestDunning(inv.dunnings);
    const lastOrder = last ? (last.stage?.order ?? last.level) : null;
    const schedule = dunningScheduleFor({
      invoiceDueDate: dueDate,
      lastDunning: last ? { order: lastOrder!, dueDate: last.dueDate, sentAt: last.sentAt } : null,
      stages,
      reachedStageIds: reachedStageIds(inv.dunnings),
      gracePeriodDays: settings.gracePeriodDays,
      now,
    });

    const stage = schedule.nextStage;
    if (!stage) throw new DunningError("Keine weitere Mahnstufe konfiguriert.");
    if (!schedule.isDue && !force) {
      throw new DunningError(`Nächste Mahnstufe erst ab ${formatDateDe(schedule.dueAt)} fällig.`);
    }

    const isConsumer = inv.customer.type === "CONSUMER";
    const charging = stage.order >= 2;
    // B1 (Fix-Welle): das `take: 1`-Fenster oben zeigt nur die LETZTE Mahnung — reicht
    // nicht, um "hoechstens einmal je Rechnung" zu pruefen (Stufe 3 saehe sonst nur Stufe 2,
    // die selbst schon 0 war, und wuerde die Pauschale ein zweites Mal buchen). Deshalb hier
    // ZUSAETZLICH ueber ALLE bisherigen Mahnungen dieser Rechnung zaehlen, in derselben Tx.
    const flatFeeCount = await tx.dunning.count({ where: { invoiceId, flatFee40Cents: { gt: 0 } } });
    const alreadyHasFlat = flatFeeCount > 0;

    // Zinsen laufen erst ab Verzugseintritt (§ 286 BGB), nicht ab Rechnungsfaelligkeit: durch
    // Mahnung nach Faelligkeit (Zugang) oder 30 Tage nach Faelligkeit und Zugang der Rechnung
    // (Verbraucher nur mit dem beim Festschreiben eingefrorenen Hinweis). Zugangstag laut
    // `verzugStart`; erster Zinstag (`interestFrom`) ist der Tag NACH Zugang (Mahnung) bzw. nach Fristende (30 Tage), § 187 Abs. 1 BGB analog. Faellt der Fristablauf auf einen
    // Sa/So/bundesweiten Feiertag, endet die 30-Tage-Frist erst am naechsten Werktag (§ 193 BGB).
    // Je Mahnung neu auf die gesamte
    // Zeit seit Verzugsbeginn berechnet und ersetzt den zuvor ausgewiesenen Betrag (nicht kumulativ).
    // Basiszinssatz-HISTORIE (`loadBaseRates` heilt eine fehlende Historie idempotent); Zinszeitraum
    // `v.from` -> `now`, an jeder Halbjahresgrenze gestueckelt. Ohne Verzug: 0 Cent, keine Abschnitte.
    const rates = await loadBaseRates(tx, inv.orgId);
    const priorIds = inv.dunnings.map((x) => x.id);
    const invoiceMails = await tx.emailLog.findMany({
      where: { orgId: inv.orgId, docType: "INVOICE", docId: invoiceId, status: { in: ["SENT", "DELIVERED"] }, sentAt: { not: null } },
      select: { sentAt: true },
    });
    const dunningMails = priorIds.length
      ? await tx.emailLog.findMany({
          where: { orgId: inv.orgId, docType: "DUNNING", docId: { in: priorIds }, status: { in: ["SENT", "DELIVERED"] }, sentAt: { not: null } },
          select: { docId: true, sentAt: true },
        })
      : [];
    const postJobs = await tx.postalJob.findMany({
      where: {
        orgId: inv.orgId,
        mode: "LIVE",
        submittedAt: { not: null },
        // Positivliste: nur nachweislich eingereichte/zugestellte Auftraege (nicht DRAFT, HOLD,
        // PENDING, SUBMITTING, UNKNOWN, CANCELLED, FAILED). Lieber zu spaet als zu frueh verzinsen.
        status: { in: ["QUEUED", "DONE"] },
        OR: [
          { docType: "INVOICE", docId: invoiceId },
          ...(priorIds.length ? [{ docType: "DUNNING", docId: { in: priorIds } }] : []),
        ],
      },
      select: { docType: true, docId: true, submittedAt: true },
    });
    const invoiceDispatches: Dispatch[] = [
      ...invoiceMails.flatMap((m) => (m.sentAt ? [{ channel: "EMAIL" as const, at: m.sentAt }] : [])),
      ...postJobs.flatMap((j) => (j.docType === "INVOICE" && j.submittedAt ? [{ channel: "POST" as const, at: j.submittedAt }] : [])),
    ];
    const dispatchesOfDunning = (id: string): Dispatch[] => [
      ...dunningMails.flatMap((m) => (m.docId === id && m.sentAt ? [{ channel: "EMAIL" as const, at: m.sentAt }] : [])),
      ...postJobs.flatMap((j) => (j.docType === "DUNNING" && j.docId === id && j.submittedAt ? [{ channel: "POST" as const, at: j.submittedAt }] : [])),
    ];
    const v = verzugStart({
      isConsumer,
      consumerNotice: inv.consumerDefaultNotice,
      dueDate,
      serviceDate: inv.deliveryEnd ?? inv.deliveryDate,
      issueDate: inv.issueDate,
      invoiceDispatches,
      priorDunnings: inv.dunnings.map((x) => ({ createdAt: x.createdAt, dispatches: dispatchesOfDunning(x.id) })),
      now,
    });
    // Pauschale (§ 288 Abs. 5 BGB: "bei Verzug") und Mahnkosten (Verzugsschaden) nur, wenn der Verzug zum Mahnzeitpunkt
    // eingetreten ist; sonst 0 (der Hinweis auf fehlenden Verzug bleibt). Unabhaengig vom Zinsschalter der Stufe.
    const inVerzug = v.verzugAt !== null;
    const applyFlatFee = stage.includeB2BFlatFee && !isConsumer && !alreadyHasFlat && inVerzug;
    // Berliner Kalendertag der Mahnung (date-only): Zinsende (exklusiv, d. h. Zinsen bis einschliesslich Vortag wie bisher)
    // und Basis der neuen Zahlungsfrist. Zwischen 0 und 2 Uhr Berliner Zeit liegt der UTC-Tag noch einen Tag zurueck.
    const mahnDay = berlinCalendarDay(now);
    const seg = computeInterestSegments({
      openAmountCents: openAmount,
      from: v.from ?? mahnDay,
      to: mahnDay,
      isConsumer,
      rates,
    });
    const interestCents = stage.calculateInterest ? seg.interestCents : 0;
    // interestSegmentsJson NUR, wenn diese Stufe ueberhaupt verzinst (sonst waere die
    // gespeicherte Aufschluesselung inkonsistent zu interestAmountCents=0) — Snapshot,
    // wird nach dem Schreiben nie neu berechnet (R8, GoBD).
    const interestSegmentsJson = stage.calculateInterest ? JSON.stringify(seg.segments) : null;
    // Pauschale (Gesetz) und Mahnkosten (Stammdaten der Stufe) sind EUR-Betraege; die Mahnung laeuft in der Waehrung der
    // Rechnung, also zum eingefrorenen Kurs der Rechnung umrechnen.
    const eurToInvoice = (eurCents: number): number => {
      if (eurCents === 0 || inv.currency === "EUR") return eurCents;
      if (inv.fxRateMicros === null) throw new DunningFxError(inv.currency);
      return fromEurCents(eurCents, inv.fxRateMicros);
    };
    const flatFee = eurToInvoice(applyFlatFee && !isConsumer ? FLAT_FEE_EUR_CENTS : 0);
    const feeCents = eurToInvoice(charging && inVerzug ? stage.feeCents : 0);
    const lateFeeCents = charging && inVerzug ? (opts.lateFeeCents ?? 0) : 0;

    // B3 (Final-Review): ueber assignDocumentNumber() — siehe invoice/finalize.ts.
    const number = await assignDocumentNumber(tx, inv.orgId, "DUNNING", now);

    const newDueDate = new Date(mahnDay.getTime() + stage.newDueDays * 24 * 60 * 60 * 1000);

    const sellerSnapshotJson = JSON.stringify(buildSellerSnapshot(inv.org));
    // Anschrift der Mahnung (Entscheidung): hat die Rechnung eine eigene Rechnungsadresse, gilt deren AKTUELLER Stand,
    // sonst die aktuelle Stammadresse des Kunden — bewusst nicht der Snapshot der Rechnung, damit ein umgezogener Kunde
    // die Mahnung unter der neuen Adresse bekommt. Der Ansprechpartner kommt von der Rechnung (deren Snapshot, falls die
    // Person inzwischen geloescht ist).
    const buyer = await resolveBuyerSnapshot(tx, inv.orgId, inv.customer, null, inv.billingAddressId);
    const contact = parseContactSnapshot(inv.contactSnapshotJson, null, `dunning-create:${invoiceId}`);
    if (contact) buyer.contactName = `${contact.firstName} ${contact.lastName}`.trim();
    const buyerSnapshotJson = JSON.stringify(buyer);

    const layoutSelection = await resolveLayoutSelection(tx, inv.orgId, { ref: layoutRef });

    const dunning = await tx.dunning.create({
      data: {
        invoiceId,
        layoutVersionId: layoutSelection.layoutVersionId,
        language: inv.language,
        number,
        level: stage.order,
        stageId: stage.id,
        sentAt: now,
        dueDate: newDueDate,
        // Tagegewichteter Mittelwert der Abschnitte (R8) — bei genau einem Abschnitt (der
        // Regelfall ohne Satzwechsel in der Verzugsperiode) identisch zum bisherigen
        // Einzelwert, Alt-Anzeige/Alt-Mahnungen bleiben dadurch unveraendert lesbar.
        baseInterestRatePermille: seg.baseRateBpWeighted,
        interestRatePoints: isConsumer ? 5 : 9,
        interestAmountCents: interestCents,
        interestSegmentsJson,
        interestFrom: stage.calculateInterest ? v.from : null,
        interestBasis: stage.calculateInterest ? v.basis : null,
        lateFeeCents,
        flatFee40Cents: flatFee,
        feeCents,
        claimBaseCents: openAmount,
        invoiceNumber: inv.number,
        invoiceDueDate: dueDate,
        sellerSnapshotJson,
        buyerSnapshotJson,
        snapshotSource: "CREATE",
        createdBy,
      },
    });

    await appendChangeLog(tx, {
      orgId: inv.orgId,
      entity: "INVOICE",
      entityId: invoiceId,
      action: "DUNNING_CREATE",
      actor,
      at: now,
      diff: {
        number,
        stage: stage.name,
        order: stage.order,
        claimBaseCents: openAmount,
        interestCents,
        interestFrom: stage.calculateInterest && v.from ? v.from.toISOString().slice(0, 10) : null,
        interestBasis: stage.calculateInterest ? v.basis : null,
        flatFee40Cents: flatFee,
        feeCents,
        createdBy,
      },
    });
    await logActivity(tx, {
      orgId: inv.orgId,
      entityType: "INVOICE",
      entityId: invoiceId,
      type: "DUNNING_CREATED",
      actor,
      at: now,
      data: { number, stage: stage.name, order: stage.order },
    });

    // Webhook-Outbox (Phase 10, Task 5): "dunning.created" — IN DERSELBEN Tx.
    await emitEvent(tx, {
      orgId: inv.orgId,
      type: "dunning.created",
      objectName: "Dunning",
      objectId: dunning.id,
      data: serializeDunning(dunning),
      now,
    });

    return {
      dunning,
      openAmountCents: openAmount,
      currency: inv.currency,
      totalCents: openAmount + interestCents + flatFee + feeCents + lateFeeCents,
      daysOverdue: schedule.daysOverdue,
      stage,
      // Rueckwaertskompatibel (Route/MCP, Task 3/4 passen die Aufrufer an): `level` war
      // vor Phase 6 das Feld, ueber das die Stufe identifiziert wurde.
      level: stage.order,
    };
  }));
}
