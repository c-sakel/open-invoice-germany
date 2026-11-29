/**
 * Abruf des Rechnungs-Postfachs je Firma. Mails werden nur gelesen und als gelesen markiert, nie geloescht oder
 * verschoben. Anlagen (XML/PDF/JPEG/PNG) landen in der Zwischenablage zur Sichtung; das Archiv bleibt unberuehrt, es gibt
 * weder Eingangsrechnung noch Aenderungsprotokoll-Eintrag. Server-Texte werden nie gespeichert, nur feste Codes.
 */
import { createHash } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { decryptSecret, INBOUND_MAIL_PASSWORD_PURPOSE } from "@/lib/crypto/secrets";
import { createImapClient } from "@/lib/mailbox/imap-client";
import { MailboxError, type MailboxClient, type MailboxSession } from "@/lib/mailbox/client";
import { parseMailIsolated } from "@/lib/mailbox/parse-mail";
import { applyBounce } from "@/domain/email/bounce";
import { createNotification } from "@/domain/notifications/create";
import { loadNotificationSettings } from "@/domain/notifications/settings";
import { sanitizeFileName } from "@/domain/import/types";
import { detectContainer } from "@/domain/incoming/detect";
import { MAX_INCOMING_BYTES, MIN_MAIL_IMAGE_BYTES } from "@/domain/incoming/limits";
import { previewIncomingFile } from "@/domain/incoming/receive";
import { sha256Hex } from "@/lib/archive/storage";
import {
  INBOX_REMIND_DAYS,
  MAIL_RUN_TIMEOUT_MS,
  MAX_MAIL_BYTES,
  MAX_MAILS_PER_RUN,
  MAX_PARSE_ATTEMPTS,
  MAX_SEARCH_EXCLUDED_DOMAINS,
  MAX_STAGED_PER_DOMAIN_PER_DAY,
  MAX_SUBJECT_CHARS,
} from "./limits";
import { stagingRelPath, writeStagingFile } from "./staging";
import { inboxUsage } from "./settings";

export interface FetchOrgResult {
  messages: number;
  staged: number;
  error: string | null;
}

interface AttachmentRow {
  partIndex: number;
  fileName: string;
  mime: string;
  size: number;
  sha256: string;
  stagingPath: string | null;
  status: "INBOX" | "DUPLICATE" | "SKIPPED";
  skipReason: string | null;
  previewJson: string | null;
  duplicateOfIncomingId: string | null;
  duplicateOfAttachmentId: string | null;
}

const MAX_PREVIEW_XML_BYTES = 2 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const EMPTY_SHA = sha256Hex(Buffer.alloc(0));

/** Zeitueberschreitungen je Mail im Prozess (nach MAX_PARSE_ATTEMPTS wird sie als nicht lesbar vermerkt). */
const ATTEMPTS_KEY = Symbol.for("oig.mailboxFetch.attempts");
function attemptsMap(): Map<string, number> {
  const g = globalThis as { [ATTEMPTS_KEY]?: Map<string, number> };
  g[ATTEMPTS_KEY] ??= new Map<string, number>();
  return g[ATTEMPTS_KEY];
}
function countAttempt(key: string): number {
  const m = attemptsMap();
  if (m.size > 1000) m.clear();
  const n = (m.get(key) ?? 0) + 1;
  m.set(key, n);
  return n;
}

/**
 * Zurueckgestellte Absenderdomains (Tageslimit): je Firma eine eigene Teil-Map Domain -> Ende des Fensters. Ein Eintrag
 * gilt fuer alle Mails dieser Domain, nicht je Mail; die Zahl der Eintraege bleibt so unabhaengig von der Zahl
 * ungelesener Mails. Die Zahl der Teil-Maps ist durch die Zahl der eingerichteten Postfaecher begrenzt; leere oder
 * abgelaufene Teil-Maps werden entfernt.
 */
const DEFERRED_KEY = Symbol.for("oig.mailboxFetch.deferredDomains");
export const MAX_DEFERRED_DOMAINS_PER_ACCOUNT = 1000;
/** Hoechstens so viele Mails je Lauf werden fuer eine Datenbankpruefung des Tageslimits herangezogen. */
const MAX_DEFER_SCANS_PER_RUN = 500;
function deferredStore(): Map<string, Map<string, number>> {
  const g = globalThis as { [DEFERRED_KEY]?: Map<string, Map<string, number>> };
  g[DEFERRED_KEY] ??= new Map();
  return g[DEFERRED_KEY];
}
/** Ende des Fensters, wenn die Domain der Firma zurueckgestellt ist und das Fenster noch laeuft. */
export function getDeferredDomain(orgId: string, domain: string, nowMs: number = Date.now()): number | undefined {
  const store = deferredStore();
  const m = store.get(orgId);
  if (!m) return undefined;
  const until = m.get(domain);
  if (until !== undefined && until <= nowMs) {
    m.delete(domain);
    if (m.size === 0) store.delete(orgId);
    return undefined;
  }
  return until;
}
/** Domains der Firma, die gerade zurueckgestellt sind (hoechstens `max`, die mit dem spaetesten Fensterende zuerst). */
export function activeDeferredDomains(orgId: string, nowMs: number = Date.now(), max: number = MAX_SEARCH_EXCLUDED_DOMAINS): string[] {
  const m = deferredStore().get(orgId);
  if (!m) return [];
  return [...m.entries()]
    .filter(([, until]) => until > nowMs)
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([d]) => d);
}
/** Merkt eine Domain vor. Bei Ueberlauf verliert nur diese Firma Eintraege: zuerst abgelaufene, dann die aeltesten. */
export function parkDeferredDomain(orgId: string, domain: string, until: number, nowMs: number, max: number = MAX_DEFERRED_DOMAINS_PER_ACCOUNT): void {
  const store = deferredStore();
  let m = store.get(orgId);
  if (!m) {
    m = new Map();
    store.set(orgId, m);
  }
  for (const [k, v] of m) if (v <= nowMs) m.delete(k);
  m.delete(domain); // erneutes Vormerken zaehlt als juengster Eintrag
  for (const k of m.keys()) {
    if (m.size < max) break;
    m.delete(k);
  }
  m.set(domain, until);
}

export function senderAllowed(senderDomain: string | null, allowed: string[]): boolean {
  if (allowed.length === 0) return true;
  if (senderDomain === null) return false;
  return allowed.some((d) => senderDomain === d || senderDomain.endsWith(`.${d}`));
}

function parseDomains(json: string): string[] {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function mailboxAccountKey(host: string, port: number, username: string, folder: string): string {
  return createHash("sha256").update(`${host}|${port}|${username}|${folder}`).digest("hex").slice(0, 32);
}

async function notify(orgId: string, now: Date, type: "INBOUND_MAIL_NEW" | "INBOUND_MAIL_ERROR", title: string, keySuffix: string): Promise<void> {
  try {
    const s = await loadNotificationSettings(orgId);
    if (!s.enabledTypes.includes(type)) return;
    await createNotification({ orgId, type, title, link: "/eingang?quelle=postfach", entityType: "INBOUND_MAIL", dedupeKey: `${type}:${orgId}:${keySuffix}`, at: now });
  } catch (e) {
    console.error("Postfach: Meldung nicht angelegt", e instanceof Error ? e.name : "unbekannt");
  }
}

const ERROR_TITLES: Record<string, string> = {
  QUOTA_FULL: "Postfach-Abruf pausiert: Die Sichtung ist voll. Bitte Belege uebernehmen oder verwerfen.",
  SECRET_UNREADABLE: "Postfach-Abruf nicht moeglich: Das gespeicherte Passwort ist nicht lesbar. Bitte neu eingeben.",
  AUTH_FAILED: "Postfach-Abruf: Die Anmeldung wurde abgelehnt.",
  MARK_SEEN_FAILED: "Postfach: Mails konnten nicht als gelesen markiert werden (Ordner nur lesbar?). Bereits abgerufene Mails werden nicht doppelt aufgenommen.",
  OAUTH_REQUIRED: "Dieses Postfach erlaubt keine Anmeldung mit Passwort. Bitte ein App-Passwort oder ein eigenes Postfach fuer Rechnungen verwenden.",
};
function errorTitle(code: string): string {
  return ERROR_TITLES[code] ?? `Postfach-Abruf gestoert (${code}).`;
}

async function saveRun(orgId: string, now: Date, error: string | null, fetched: number): Promise<void> {
  await dbInternal.inboundMailboxSettings.update({
    where: { orgId },
    data: { lastRunAt: now, lastRunOk: error === null, lastRunError: error, lastRunFetched: fetched },
    select: { id: true },
  });
}

async function finish(orgId: string, now: Date, error: string | null, messages: number, staged: number): Promise<FetchOrgResult> {
  await saveRun(orgId, now, error, messages);
  const day = berlinDateKey(now);
  if (error !== null) await notify(orgId, now, "INBOUND_MAIL_ERROR", errorTitle(error), `${error}:${day}`);
  if (staged > 0) await notify(orgId, now, "INBOUND_MAIL_NEW", `${staged} neue Beleg-Anlage(n) im Postfach zur Sichtung`, day);
  const old = await dbInternal.inboundMailAttachment.count({ where: { orgId, status: "INBOX", createdAt: { lt: new Date(now.getTime() - INBOX_REMIND_DAYS * DAY_MS) } } });
  if (old > 0) await notify(orgId, now, "INBOUND_MAIL_NEW", `${old} Anlage(n) warten seit ueber ${INBOX_REMIND_DAYS} Tagen auf Entscheidung`, `REMIND:${day}`);
  return { messages, staged, error };
}

function safeName(name: string, index: number): string {
  return sanitizeFileName(name) ?? `anlage-${index + 1}`;
}

export async function fetchMailboxForOrg(
  orgId: string,
  now: Date,
  client: MailboxClient = createImapClient(),
  opts: { runTimeoutMs?: number } = {},
): Promise<FetchOrgResult> {
  const row = await dbInternal.inboundMailboxSettings.findUnique({
    where: { orgId },
    select: { host: true, port: true, security: true, username: true, passwordEnc: true, folder: true, fetchSince: true, allowedSenderDomainsJson: true },
  });
  if (!row || !row.host || !row.username || !row.passwordEnc) return { messages: 0, staged: 0, error: "NOT_CONFIGURED" };
  const { host, username } = row;

  const usage = await inboxUsage(orgId);
  if (usage.quotaReached) return finish(orgId, now, "QUOTA_FULL", 0, 0);

  let password: string;
  try {
    password = decryptSecret(row.passwordEnc, INBOUND_MAIL_PASSWORD_PURPOSE);
  } catch {
    return finish(orgId, now, "SECRET_UNREADABLE", 0, 0);
  }
  const port: 993 | 143 = row.port === 143 ? 143 : 993;
  const security = row.security === "STARTTLS" ? "STARTTLS" : "TLS";
  const accountKey = mailboxAccountKey(host, port, username, row.folder);
  const allowed = parseDomains(row.allowedSenderDomainsJson);

  let session: MailboxSession | null = null;
  let uidValidity = "";
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    // Harter Abbruch: ein regulaeres Abmelden wuerde hinter dem laufenden Abruf warten.
    const s = session as MailboxSession | null;
    if (s) {
      try {
        s.abort();
      } catch {
        // Verbindung ist ohnehin weg.
      }
    }
  }, opts.runTimeoutMs ?? MAIL_RUN_TIMEOUT_MS);
  const open = async (): Promise<MailboxSession> => {
    const s = await client.open({ host, port, security, username, password, folder: row.folder });
    if (uidValidity !== "" && s.uidValidity !== uidValidity) {
      await s.close().catch(() => undefined);
      throw new MailboxError("PROTOCOL_ERROR");
    }
    uidValidity = s.uidValidity;
    session = s;
    return s;
  };
  /** Jede Sitzung wird nach einem Fehler vom Adapter geschlossen; die naechste Operation oeffnet neu. */
  const op = async <T>(fn: (s: MailboxSession) => Promise<T>): Promise<T> => {
    if (timedOut) throw new MailboxError("TIMEOUT");
    const s = session ?? (await open());
    try {
      return await fn(s);
    } catch (e) {
      session = null;
      throw e;
    }
  };

  let messages = 0;
  let staged = 0;
  let retries = 0;
  let error: string | null = null;
  /** Absenderdomains, deren Tageslimit erreicht ist; ihre Mails bleiben ungelesen und werden spaeter erneut versucht. */
  const limitedDomains = new Set<string>();
  let downloads = 0;
  /** UID, deren Download gerade laeuft (Zeitueberschreitungen zaehlen nur dort als Versuch). */
  let fetchingUid: string | null = null;
  /** Mails ohne lesbaren Inhalt (zu gross, defekt) in diesem Lauf. */
  let unreadable = 0;
  /** Erlaubt der Server das Setzen von \Seen nicht, wird nicht weiter versucht (sonst Neuaufbau je Mail). */
  let markSeenFailed = false;
  const markSeen = async (uid: string): Promise<void> => {
    if (markSeenFailed) return;
    try {
      await op((s) => s.markSeen(uid));
    } catch {
      markSeenFailed = true;
    }
  };
  /** Prueft das Tageslimit der Domain gegen die Datenbank und merkt sie bis zum Fensterende vor; true, wenn erreicht. */
  const deferIfLimited = async (domain: string): Promise<boolean> => {
    const since = new Date(now.getTime() - DAY_MS);
    const times = await dbInternal.inboundMailMessage.findMany({
      where: { orgId, senderDomain: domain, result: "STAGED", fetchedAt: { gt: since } },
      orderBy: { fetchedAt: "asc" },
      select: { fetchedAt: true },
    });
    if (times.length < MAX_STAGED_PER_DOMAIN_PER_DAY) return false;
    // Das Limit unterschreitet der Zaehler, sobald die aelteste noetige Zeile aus dem 24-Stunden-Fenster faellt.
    const freeing = times[times.length - MAX_STAGED_PER_DOMAIN_PER_DAY];
    parkDeferredDomain(orgId, domain, (freeing?.fetchedAt.getTime() ?? now.getTime()) + DAY_MS, now.getTime());
    limitedDomains.add(domain);
    return true;
  };
  try {
    const excluded = activeDeferredDomains(orgId, now.getTime());
    const uids = await op((s) => s.searchUnseen(row.fetchSince, excluded));
    const known = new Set(
      (
        await dbInternal.inboundMailMessage.findMany({
          where: { orgId, accountKey, uidValidity, uid: { in: uids } },
          select: { uid: true },
        })
      ).map((m) => m.uid),
    );
    for (const uid of uids.filter((u) => known.has(u))) {
      // Nach einem Absturz zwischen Speichern und Markieren: nur noch markieren.
      await markSeen(uid);
    }
    const fresh = uids.filter((u) => !known.has(u));
    // Absender aller ungelesenen Mails mit einem einzigen Kommando holen (nur Kopfdaten, kein Inhalt). Mails gesperrter
    // Domains werden ohne weiteren Aufruf und ohne Anrechnung auf die Grenzen uebersprungen.
    const senders = fresh.length > 0 ? await op((s) => s.senders(fresh)).catch(() => new Map<string, string | null>()) : new Map<string, string | null>();
    let handled = 0;
    let deferScans = 0;
    for (const uid of fresh) {
      if (handled >= MAX_MAILS_PER_RUN || downloads >= MAX_MAILS_PER_RUN * 3 || deferScans >= MAX_DEFER_SCANS_PER_RUN) break;
      const domain = senders.get(uid) ?? null;
      if (domain !== null) {
        if (getDeferredDomain(orgId, domain, now.getTime()) !== undefined) {
          limitedDomains.add(domain);
          continue;
        }
        deferScans += 1;
        if (await deferIfLimited(domain)) continue;
      }
      if (timedOut) throw new MailboxError("TIMEOUT");
      // Kontingent je Mail pruefen: ein Lauf darf die Sichtung nicht ueber die Grenze fuellen.
      if ((await inboxUsage(orgId)).quotaReached) {
        error = "QUOTA_FULL";
        break;
      }
      let r: number | null;
      try {
        r = await processUid(uid);
      } catch (e) {
        if (e instanceof ParseRetry) {
          retries += 1;
          continue;
        }
        // Dauerhafter Protokollfehler an genau dieser Mail (z. B. defekte Nachricht): nach mehreren Versuchen
        // vermerken und als gelesen markieren, sonst blockiert sie jeden Folgelauf.
        // Auch Zeitueberschreitungen beim Laden derselben UID zaehlen, sonst blockiert eine dauerhaft zu langsame Mail jeden Lauf.
        const inFetch = fetchingUid === uid;
        const countable =
          e instanceof MailboxError && ((inFetch && (timedOut || e.code === "TIMEOUT" || e.code === "PROTOCOL_ERROR")) || (!timedOut && e.code === "PROTOCOL_ERROR"));
        const poison = countable && uidValidity !== "" && countAttempt(`fetch:${orgId}:${accountKey}:${uidValidity}:${uid}`) >= MAX_PARSE_ATTEMPTS;
        fetchingUid = null;
        if (!poison) throw e;
        r = await commit(uid, { orgId, accountKey, uidValidity, uid, internalDate: null, fetchedAt: now, size: 0, result: "FETCH_FAILED", messageIdHash: null, senderDomain: null, subject: null }, []);
      }
      if (r === null) continue;
      handled += 1;
      messages += 1;
      staged += r;
    }
    if (retries > 0 || (timedOut && error === null)) error = "TIMEOUT";
    if (markSeenFailed && error === null) error = "MARK_SEEN_FAILED";
  } catch (e) {
    error = timedOut ? "TIMEOUT" : e instanceof MailboxError ? e.code : "PROTOCOL_ERROR";
  } finally {
    clearTimeout(timer);
    const s = session as MailboxSession | null;
    if (s) {
      if (timedOut) {
        try {
          s.abort();
        } catch {
          // schon getrennt
        }
      } else await s.close().catch(() => undefined);
    }
  }
  const day = berlinDateKey(now);
  for (const domain of limitedDomains) {
    await notify(orgId, now, "INBOUND_MAIL_ERROR", `Postfach: Das Tageslimit fuer den Absender ${domain} ist erreicht. Weitere Mails bleiben ungelesen und werden spaeter erneut versucht.`, `SENDER_LIMIT:${domain}:${day}`);
  }
  if (unreadable > 0) {
    await notify(orgId, now, "INBOUND_MAIL_ERROR", `Postfach: ${unreadable} Mail(s) konnten nicht gelesen werden (zu groß oder beschädigt). Sie stehen unter "Übersprungen" und liegen als gelesen im Postfach.`, `MAIL_UNREADABLE:${day}`);
  }
  return finish(orgId, now, error, messages, staged);

  /** Liefert die Zahl neuer Anlagen in der Sichtung, oder null, wenn die Mail uebersprungen oder zurueckgestellt wurde. */
  async function processUid(uid: string): Promise<number | null> {
    const meta = await op((s) => s.meta(uid));
    if (meta === null) return null;
    // Vorabpruefung ueber den Envelope (ohne Download): Mails eines Absenders ueber dem Tageslimit gar nicht erst laden.
    if (meta.fromDomain && (await deferIfLimited(meta.fromDomain))) return null;
    const base = { orgId, accountKey, uidValidity, uid, internalDate: meta.internalDate, fetchedAt: now, size: meta.size };
    let raw: Uint8Array | null = null;
    let tooLarge = meta.size > MAX_MAIL_BYTES;
    if (!tooLarge) {
      try {
        downloads += 1;
        fetchingUid = uid;
        raw = await op((s) => s.fetchRaw(uid, MAX_MAIL_BYTES));
        fetchingUid = null;
      } catch (e) {
        if (e instanceof MailboxError && e.code === "TOO_LARGE") {
          fetchingUid = null;
          tooLarge = true;
        } else throw e;
      }
    }
    if (tooLarge || raw === null) return commit(uid, { ...base, result: "TOO_LARGE", messageIdHash: null, senderDomain: null, subject: null }, []);

    const parsed = await parseMailIsolated(raw);
    if (!parsed.ok) {
      if (parsed.code === "TIMEOUT" || parsed.code === "OUT_OF_MEMORY") {
        if (countAttempt(`${orgId}:${accountKey}:${uidValidity}:${uid}`) < MAX_PARSE_ATTEMPTS) throw new ParseRetry();
      }
      return commit(uid, { ...base, result: "PARSE_FAILED", messageIdHash: null, senderDomain: null, subject: null }, []);
    }
    const mail = parsed.mail;
    const head = {
      ...base,
      messageIdHash: mail.messageIdHash,
      senderDomain: mail.senderDomain,
      subject: mail.subject ? mail.subject.slice(0, MAX_SUBJECT_CHARS) : null,
    };
    // Zustellbericht (RFC 3464): vor der Absenderpruefung, denn Ruecklaeufer kommen vom Mailserver des Empfaengers,
    // nicht von einem erlaubten Rechnungsabsender. Die Zuordnung laeuft nur ueber die Message-Id der eigenen Mail;
    // eine Faelschung ohne bekannte zufaellige Message-Id ordnet nichts zu. Keine Anlagen in der Sichtung.
    if (mail.dsn !== null) {
      const outcome = await applyBounce(orgId, mail.dsn, now);
      return commit(uid, { ...head, result: `BOUNCE_${outcome}` }, []);
    }
    // Die Message-Id stammt vom Absender und dient nur als Hinweis im Protokoll, nie zum Verwerfen:
    // Doppelte Abrufe erkennt die Position (Konto, UIDVALIDITY, UID), doppelte Belege der Datei-Hash.
    if (!senderAllowed(mail.senderDomain, allowed)) return commit(uid, { ...head, result: "SENDER_NOT_ALLOWED" }, []);
    if (mail.senderDomain !== null && (await deferIfLimited(mail.senderDomain))) {
      // Weder protokollieren noch als gelesen markieren: die Mail wird nach Ablauf des Fensters erneut versucht.
      return null;
    }

    const rows: AttachmentRow[] = [];
    const seenHashes = new Map<string, number>();
    for (const sk of mail.skipped) {
      rows.push({ partIndex: sk.index, fileName: `anlage-${sk.index + 1}`, mime: "", size: 0, sha256: EMPTY_SHA, stagingPath: null, status: "SKIPPED", skipReason: sk.reason, previewJson: null, duplicateOfIncomingId: null, duplicateOfAttachmentId: null });
    }
    for (const att of mail.attachments) {
      const fileName = safeName(att.fileName, att.index);
      const buf = Buffer.from(att.bytes.buffer, att.bytes.byteOffset, att.bytes.byteLength);
      const sha256 = sha256Hex(buf);
      const skip = (reason: string): AttachmentRow => ({ partIndex: att.index, fileName, mime: att.declaredType.slice(0, 255), size: buf.length, sha256, stagingPath: null, status: "SKIPPED", skipReason: reason, previewJson: null, duplicateOfIncomingId: null, duplicateOfAttachmentId: null });
      let ext: "xml" | "pdf" | "png" | "jpg";
      let mime: string;
      try {
        if (buf.length > MAX_INCOMING_BYTES) {
          rows.push(skip("TOO_LARGE"));
          continue;
        }
        const c = detectContainer(buf);
        if (c.type === "IMAGE") {
          // Kleine Bilder sind Dekoration (Logos, Zaehlpixel), keine Belege.
          if (buf.length < MIN_MAIL_IMAGE_BYTES) {
            rows.push(skip("SMALL_IMAGE"));
            continue;
          }
          ext = c.mime === "image/png" ? "png" : "jpg";
          mime = c.mime;
        } else {
          ext = c.type === "XML" ? "xml" : "pdf";
          mime = c.type === "XML" ? "application/xml" : "application/pdf";
        }
      } catch {
        rows.push(skip("TYPE"));
        continue;
      }
      const common = { partIndex: att.index, fileName, mime, size: buf.length, sha256, skipReason: null, stagingPath: null, previewJson: null };
      const incoming = await dbInternal.incomingInvoice.findUnique({ where: { orgId_originalSha256: { orgId, originalSha256: sha256 } }, select: { id: true } });
      if (incoming) {
        rows.push({ ...common, status: "DUPLICATE", duplicateOfIncomingId: incoming.id, duplicateOfAttachmentId: null });
        continue;
      }
      const sameMail = seenHashes.get(sha256);
      const other = await dbInternal.inboundMailAttachment.findFirst({
        // Verworfene Anlagen ohne Kopie (aufgeraeumt) zaehlen nicht mehr: ein spaeter erneut gesendetes Dokument kommt wieder in die Sichtung.
        where: { orgId, sha256, status: { in: ["INBOX", "DISCARDED"] }, stagingPath: { not: null } },
        select: { id: true },
      });
      if (other || sameMail !== undefined) {
        rows.push({ ...common, status: "DUPLICATE", duplicateOfIncomingId: null, duplicateOfAttachmentId: other?.id ?? null });
        continue;
      }
      seenHashes.set(sha256, att.index);
      const rel = stagingRelPath(orgId, sha256, ext);
      await writeStagingFile(rel, buf);
      let previewJson: string | null = null;
      try {
        // Grosse XML-Dateien werden ohne Nutzeraktion nicht im Hauptprozess ausgewertet; die Vorschau entfaellt.
        if (ext !== "xml" || buf.length <= MAX_PREVIEW_XML_BYTES) previewJson = JSON.stringify(await previewIncomingFile(buf));
      } catch {
        previewJson = null;
      }
      rows.push({ ...common, status: "INBOX", stagingPath: rel, previewJson, duplicateOfIncomingId: null, duplicateOfAttachmentId: null });
    }
    rows.sort((a, b) => a.partIndex - b.partIndex);
    const inbox = rows.filter((r) => r.status === "INBOX").length;
    // Dublette nur, wenn jede Anlage der Mail bereits bekannt ist; Anlagen werden immer einzeln geprueft.
    const allDuplicates = rows.length > 0 && rows.every((r) => r.status === "DUPLICATE");
    return commit(uid, { ...head, result: inbox > 0 ? "STAGED" : allDuplicates ? "DUPLICATE_MESSAGE" : "NO_ATTACHMENT" }, rows);
  }

  async function commit(
    uid: string,
    head: { orgId: string; accountKey: string; uidValidity: string; uid: string; internalDate: Date | null; fetchedAt: Date; size: number; result: string; messageIdHash: string | null; senderDomain: string | null; subject: string | null },
    given: AttachmentRow[],
  ): Promise<number | null> {
    // Mails ohne lesbaren Inhalt bekommen eine sichtbare Zeile im Reiter "Uebersprungen".
    const unreadableMail = given.length === 0 && (head.result === "TOO_LARGE" || head.result === "PARSE_FAILED" || head.result === "FETCH_FAILED");
    const rows: AttachmentRow[] = unreadableMail
      ? [{ partIndex: 0, fileName: `mail-${head.uid}`, mime: "message/rfc822", size: head.size, sha256: EMPTY_SHA, stagingPath: null, status: "SKIPPED", skipReason: head.result === "TOO_LARGE" ? "MAIL_TOO_LARGE" : "MAIL_UNREADABLE", previewJson: null, duplicateOfIncomingId: null, duplicateOfAttachmentId: null }]
      : given;
    let created = true;
    try {
      await dbInternal.$transaction(async (tx) => {
        const msg = await tx.inboundMailMessage.create({ data: head, select: { id: true } });
        for (const r of rows) {
          await tx.inboundMailAttachment.create({ data: { orgId, messageId: msg.id, ...r }, select: { id: true } });
        }
      });
    } catch (e) {
      // Schon verarbeitet (paralleler Lauf): nur noch markieren.
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
      created = false;
    }
    // Fehler beim Markieren sind unkritisch: der naechste Lauf erkennt die Mail an der Protokollzeile.
    await markSeen(uid);
    if (created && unreadableMail) unreadable += 1;
    return created ? rows.filter((r) => r.status === "INBOX").length : null;
  }
}

/** Interne Unterbrechung: die Mail bleibt ungelesen und wird im naechsten Lauf erneut versucht. */
class ParseRetry extends Error {
  constructor() {
    super("PARSE_RETRY");
  }
}
