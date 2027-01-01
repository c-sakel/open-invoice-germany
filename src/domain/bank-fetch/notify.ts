/**
 * Benachrichtigungen des Kontoabrufs. Titel und Texte sind fest; sie nennen weder Bank noch IBAN noch Kennung
 * (Ausnahme: `notifyFetchDoubtful` nennt die Gegenpartei des Umsatzes).
 * Ein Eintrag je Zugang, Anlass und Tag (Berliner Kalendertag), damit der Job nicht jede Stunde dieselbe Meldung erzeugt.
 */
import { createHash } from "node:crypto";
import { berlinDateKey, berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { dbInternal } from "@/lib/db";
import { doubtfulText } from "@/domain/bank/doubtful";
import { createNotification } from "@/domain/notifications/create";
import { loadNotificationSettings } from "@/domain/notifications/settings";
import type { RunSummary } from "./run-types";

const LINK = "/einstellungen/kontoabruf";
const CONNECT_LINK = "/bankabgleich/verbinden";

export type FetchActionKind = "SCA" | "PIN" | "SCA_RENEW";

const ACTION_TITLES: Record<FetchActionKind, string> = {
  SCA: "Der automatische Kontoabruf braucht eine Freigabe. Bitte den Abruf einmal von Hand ausführen.",
  PIN: "Die Bank hat die Anmeldung beim Kontoabruf abgelehnt. Der automatische Abruf ist ausgeschaltet. Bitte die Zugangsdaten prüfen.",
  SCA_RENEW: "Die starke Freigabe für den Kontoabruf läuft bald ab. Bitte den Abruf in den nächsten Tagen von Hand ausführen.",
};

async function enabled(orgId: string, type: "BANK_FETCH_ACTION" | "BANK_FETCH_ERROR"): Promise<boolean> {
  const s = await loadNotificationSettings(orgId);
  return s.enabledTypes.includes(type);
}

/** `dayKey`: bei SCA/PIN der Berliner Tag der Meldung, bei SCA_RENEW der Tag der letzten Freigabe. */
export async function notifyFetchAction(orgId: string, connectionId: string, kind: FetchActionKind, now: Date, lastScaAt?: Date | null): Promise<void> {
  try {
    if (!(await enabled(orgId, "BANK_FETCH_ACTION"))) return;
    const dedupeKey =
      kind === "SCA_RENEW"
        ? `BANK_FETCH_SCA_RENEW:${connectionId}:${lastScaAt ? berlinDateKey(lastScaAt) : "unbekannt"}`
        : `BANK_FETCH_ACTION:${kind}:${connectionId}:${berlinDateKey(now)}`;
    await createNotification({ orgId, type: "BANK_FETCH_ACTION", title: ACTION_TITLES[kind], link: LINK, entityType: "BANK_CONNECTION", entityId: connectionId, dedupeKey, at: now });
  } catch (e) {
    console.error("Kontoabruf: Meldung nicht angelegt", e instanceof Error ? e.name : "unbekannt");
  }
}

/** Fehler vor dem Bankkontakt (Zugang nicht abrufbereit): eine Meldung je Zugang, Code und Stand der Zugangsdaten. */
export async function notifyFetchBlocked(orgId: string, connectionId: string, code: string, now: Date): Promise<void> {
  try {
    if (!(await enabled(orgId, "BANK_FETCH_ACTION"))) return;
    // Nach einer Aenderung der Zugangsdaten gilt derselbe Code wieder als neuer Anlass.
    const conn = await dbInternal.bankConnection.findFirst({ where: { id: connectionId, orgId }, select: { credentialsChangedAt: true } });
    const stand = conn?.credentialsChangedAt ? conn.credentialsChangedAt.getTime() : 0;
    await createNotification({
      orgId,
      type: "BANK_FETCH_ACTION",
      title: `Der automatische Kontoabruf wurde nicht ausgeführt (Code ${code}). Bitte den Zugang prüfen.`,
      link: LINK,
      entityType: "BANK_CONNECTION",
      entityId: connectionId,
      dedupeKey: `BANK_FETCH_ACTION:BLOCKED:${connectionId}:${code}:${stand}`,
      at: now,
    });
  } catch (e) {
    console.error("Kontoabruf: Meldung nicht angelegt", e instanceof Error ? e.name : "unbekannt");
  }
}

/** Der Abruf reichte nicht bis zum gewuenschten Beginn zurueck: Hinweis auf den CAMT-Import, einmal je Zugang und Datum. */
export async function notifyFetchGap(orgId: string, connectionId: string, gapBefore: string, now: Date): Promise<void> {
  try {
    if (!(await enabled(orgId, "BANK_FETCH_ACTION"))) return;
    const [y, m, d] = gapBefore.split("-");
    await createNotification({
      orgId,
      type: "BANK_FETCH_ACTION",
      title: `Umsätze vor dem ${d}.${m}.${y} konnten nicht abgerufen werden. Bitte als CAMT-Datei importieren.`,
      link: LINK,
      entityType: "BANK_CONNECTION",
      entityId: connectionId,
      dedupeKey: `BANK_FETCH_ACTION:GAP:${connectionId}:${gapBefore}`,
      at: now,
    });
  } catch (e) {
    console.error("Kontoabruf: Meldung nicht angelegt", e instanceof Error ? e.name : "unbekannt");
  }
}

const MAX_DOUBTFUL_NOTES = 10;

/**
 * Zweifelhafte Umsaetze eines automatischen Abrufs: je Umsatz eine Meldung mit Tag, Betrag und Gegenpartei. Der Schluessel
 * haengt am Umsatz, nicht am Tag: ueberlappende Abrufe melden ihn nicht noch einmal.
 */
export async function notifyFetchDoubtful(orgId: string, connectionId: string, doubts: Pick<RunSummary, "doubtful" | "doubtfulCount">, now: Date): Promise<void> {
  if (doubts.doubtfulCount === 0) return;
  try {
    if (!(await enabled(orgId, "BANK_FETCH_ACTION"))) return;
    const base = { orgId, type: "BANK_FETCH_ACTION" as const, link: "/bankabgleich", entityType: "BANK_CONNECTION", entityId: connectionId, at: now };
    for (const d of doubts.doubtful.slice(0, MAX_DOUBTFUL_NOTES)) {
      const hash = createHash("sha256").update(JSON.stringify([d.bookingDate, d.amountCents, d.currency, d.direction, d.counterpartyName, d.knownCounterpartyName, d.imported])).digest("hex");
      await createNotification({ ...base, title: `Kontoabruf, bitte prüfen: ${doubtfulText(d)}`, dedupeKey: `BANK_FETCH_ACTION:DOUBTFUL:${hash}` });
    }
    const more = doubts.doubtfulCount - MAX_DOUBTFUL_NOTES;
    if (more > 0) {
      await createNotification({ ...base, title: `Kontoabruf: ${more} weitere zweifelhafte Umsätze. Bitte im Bankabgleich prüfen.`, dedupeKey: `BANK_FETCH_ACTION:DOUBTFUL_MORE:${connectionId}:${more}:${berlinDateKey(now)}` });
    }
  } catch (e) {
    console.error("Kontoabruf: Meldung nicht angelegt", e instanceof Error ? e.name : "unbekannt");
  }
}

/**
 * Verbindung ueber einen Dienst: Freigabe laeuft bald ab (einmal je Konto und Ablauftag), ist abgelaufen (einmal je Konto
 * und Ablauftag) oder die Zugangsdaten gelten nicht mehr (einmal je Zugang und Tag).
 */
export async function notifyFeedAction(orgId: string, connectionId: string, kind: "RENEW_SOON" | "EXPIRED" | "CREDENTIALS", now: Date, account?: { id: string; until: Date }): Promise<void> {
  try {
    if (!(await enabled(orgId, "BANK_FETCH_ACTION"))) return;
    const day = account ? berlinDateKey(account.until) : berlinDateKey(now);
    const title =
      kind === "CREDENTIALS"
        ? "Die Zugangsdaten für den automatischen Kontoabruf gelten nicht mehr. Bitte das Konto neu verbinden."
        : kind === "EXPIRED"
          ? "Die Freigabe deiner Bank ist abgelaufen. Es kommen keine neuen Umsätze mehr. Bitte erneut freigeben."
          : `Die Freigabe deiner Bank läuft am ${day.split("-").reverse().join(".")} ab. Bitte rechtzeitig erneut freigeben.`;
    await createNotification({
      orgId,
      type: "BANK_FETCH_ACTION",
      title,
      link: CONNECT_LINK,
      entityType: "BANK_CONNECTION",
      entityId: connectionId,
      dedupeKey: `BANK_FETCH_ACTION:FEED_${kind}:${account?.id ?? connectionId}:${day}`,
      at: now,
    });
  } catch (e) {
    console.error("Kontoabruf: Meldung nicht angelegt", e instanceof Error ? e.name : "unbekannt");
  }
}

/** War der letzte Abrufversuch vor heute ein Fehlschlag? Dann ist heute der zweite Fehltag in Folge. */
export async function previousDayFailed(orgId: string, connectionId: string, now: Date): Promise<boolean> {
  const { year, month, day } = berlinParts(now);
  const last = await dbInternal.bankFetchRun.findFirst({
    where: { orgId, connectionId, startedAt: { lt: berlinMidnight(year, month, day) } },
    orderBy: { startedAt: "desc" },
    select: { result: true },
  });
  return last !== null && last.result !== "OK";
}

/** Fehlermeldung je Code und Tag, erst ab dem zweiten Fehltag in Folge. */
export async function notifyFetchError(orgId: string, connectionId: string, code: string, now: Date): Promise<void> {
  try {
    if (!(await enabled(orgId, "BANK_FETCH_ERROR"))) return;
    if (!(await previousDayFailed(orgId, connectionId, now))) return;
    await createNotification({
      orgId,
      type: "BANK_FETCH_ERROR",
      title: `Der automatische Kontoabruf schlägt seit dem Vortag fehl (Code ${code}). Bitte den Zugang prüfen.`,
      link: LINK,
      entityType: "BANK_CONNECTION",
      entityId: connectionId,
      dedupeKey: `BANK_FETCH_ERROR:${connectionId}:${code}:${berlinDateKey(now)}`,
      at: now,
    });
  } catch (e) {
    console.error("Kontoabruf: Meldung nicht angelegt", e instanceof Error ? e.name : "unbekannt");
  }
}
