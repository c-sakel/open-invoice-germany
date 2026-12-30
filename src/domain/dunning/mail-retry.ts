/**
 * Automatische Mahn-Mail: gescheiterten Versand melden und wiederholen. Ohne eigene Tabelle — massgeblich sind die
 * Versandprotokolle (`EmailLog`) der Mahnung und der dort im ChangeLog festgehaltene Ausgang.
 *
 * Wie beim Abo-Versand (`recurring/auto-send.ts`): wiederholt wird nur, wenn JEDER bisherige Versuch von der Automatik kam
 * und sicher nicht angenommen wurde (`NOT_SENT`); hoechstens drei Wiederholungen nach 15 Minuten, 1 und 4 Stunden. Bei
 * unklarem Ausgang bleibt es bei der Meldung, sonst ginge die Mahnung womoeglich doppelt raus.
 */
import { dbInternal } from "@/lib/db";
import { dunningBlockedReason } from "@/domain/dunning/sendable";
import { latestDunning } from "@/domain/dunning/schedule";
import { notifyPostal } from "@/domain/postal/events";

const MIN_MS = 60 * 1000;
const BACKOFF_MS = [15 * MIN_MS, 60 * MIN_MS, 240 * MIN_MS] as const;
/** Aeltere Mahnungen werden nicht mehr automatisch nachversendet (z. B. Scheduler laenger aus). */
const RETRY_WINDOW_MS = 24 * 60 * MIN_MS;
const SCHEDULER = "scheduler";

/** Rein: darf der naechste Versuch jetzt laufen? `attempts` = bisherige Versuche. */
export function dunningMailRetryDue(attempts: number, lastAttemptAt: Date, now: Date): boolean {
  const wait = BACKOFF_MS[attempts - 1];
  return wait !== undefined && now.getTime() >= lastAttemptAt.getTime() + wait;
}

/** Meldung nach gescheitertem automatischem Versand (nie Servertext); eine je Mahnung, eine zweite beim Aufgeben. */
export async function notifyDunningMailFailed(
  orgId: string,
  i: { invoiceId: string; dunningId: string; outcome: "NOT_SENT" | "UNKNOWN" | undefined; now: Date },
): Promise<void> {
  const attempts = await dbInternal.emailLog.count({ where: { orgId, docType: "DUNNING", docId: i.dunningId } });
  const retry = i.outcome === "NOT_SENT" && attempts >= 1 && attempts <= BACKOFF_MS.length;
  const body = retry
    ? "Die Mahnung konnte nicht per E-Mail versendet werden. Es folgen bis zu drei weitere Versuche."
    : i.outcome === "UNKNOWN"
      ? "Beim E-Mail-Versand der Mahnung ist unklar, ob sie angekommen ist. Bitte prüfen und bei Bedarf erneut senden."
      : "Die Mahnung konnte nicht per E-Mail versendet werden. Bitte Mail-Einstellungen prüfen und manuell versenden.";
  await notifyPostal(orgId, {
    type: "DUNNING_NOT_SENT",
    title: "Mahnung nicht versendet",
    body,
    invoiceId: i.invoiceId,
    dedupeKey: `dunning-mail-failed:${i.dunningId}${retry ? "" : ":final"}`,
    at: i.now,
  });
}

/** Automatisch erzeugte Mahnungen, deren Mailversand sicher gescheitert und jetzt wieder faellig ist. */
export async function dunningMailRetries(orgId: string, now: Date): Promise<{ dunningId: string; invoiceId: string }[]> {
  const rows = await dbInternal.dunning.findMany({
    where: {
      createdBy: SCHEDULER,
      createdAt: { gte: new Date(now.getTime() - RETRY_WINDOW_MS) },
      stage: { autoSend: true },
      invoice: { orgId, dunningState: "ACTIVE" },
    },
    select: {
      id: true,
      invoiceId: true,
      invoice: {
        select: {
          status: true,
          grossTotalCents: true,
          paidAmountCents: true,
          payableCents: true,
          dunnings: { select: { id: true, createdAt: true, level: true, stage: { select: { order: true } } } },
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });
  const open = rows.filter((d) => !dunningBlockedReason(d.invoice) && latestDunning(d.invoice.dunnings)?.id === d.id);
  if (open.length === 0) return [];
  const logs = await dbInternal.emailLog.findMany({
    where: { orgId, docType: "DUNNING", docId: { in: open.map((d) => d.id) } },
    select: { id: true, docId: true, status: true, sentByUserId: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  const failures = await dbInternal.changeLog.findMany({
    where: { orgId, entity: "EMAIL", entityId: { in: logs.map((l) => l.id) }, action: "FAILED" },
    select: { entityId: true, diffJson: true },
  });
  const notSent = new Set(failures.filter((f) => (JSON.parse(f.diffJson) as { outcome?: string }).outcome === "NOT_SENT").map((f) => f.entityId));
  return open
    .filter((d) => {
      const own = logs.filter((l) => l.docId === d.id);
      const last = own.at(-1);
      return (
        last !== undefined &&
        own.every((l) => l.status === "FAILED" && l.sentByUserId === SCHEDULER && notSent.has(l.id)) &&
        dunningMailRetryDue(own.length, last.createdAt, now)
      );
    })
    .map((d) => ({ dunningId: d.id, invoiceId: d.invoiceId }));
}
