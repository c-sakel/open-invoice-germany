/**
 * Hinweis auf eine neuere Version. Der Scheduler fragt hoechstens einmal taeglich bei GitHub nach; Seiten lesen nur den
 * zuletzt gemerkten Stand und warten nie auf das Netz. Fehler stehen nur im Log. Abschaltbar mit UPDATE_CHECK=off.
 *
 * - Alle Images: neuestes Release (Entwuerfe und Vorabversionen zaehlen nicht).
 * - Images vom main-Branch (Build-Argument APP_COMMIT): zusaetzlich, ob main inzwischen weiter ist.
 *
 * Aus der Antwort wird nur ein streng geprueftes Tag bzw. eine Zahl uebernommen, Links entstehen immer aus Konstanten.
 * Uebertragen wird nichts ueber die Installation; nur die main-Abfrage nennt den (oeffentlichen) Commit des Images.
 * Der Stand liegt im Prozess (`globalThis`, damit Scheduler und Seiten denselben sehen): nach einem Neustart prueft der
 * erste Scheduler-Lauf nach 60 s erneut, eine Tabelle braucht es dafuer nicht.
 */
import { z } from "zod";
import { externalRequest } from "@/lib/http/external";
import { describeError } from "@/lib/safe-error";

const REPO = "c-sakel/open-invoice-germany";
const API = `https://api.github.com/repos/${REPO}`;
const WEB = `https://github.com/${REPO}`;
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 8_000;
const MAX_BYTES = 512 * 1024;
const OFF_VALUES = new Set(["off", "false", "0", "no"]);

export type UpdateNotice = { kind: "release"; version: string; url: string } | { kind: "main"; url: string };

interface UpdateState {
  attemptedAt: number | null;
  /** Geprueftes Tag des neuesten Releases, z. B. "v1.4.0". */
  releaseTag: string | null;
  releaseEtag: string | null;
  mainAhead: boolean;
  mainEtag: string | null;
}

declare global {
  var __oigUpdateCheck: UpdateState | undefined;
}

function state(): UpdateState {
  globalThis.__oigUpdateCheck ??= { attemptedAt: null, releaseTag: null, releaseEtag: null, mainAhead: false, mainEtag: null };
  return globalThis.__oigUpdateCheck;
}

type Env = Readonly<Record<string, string | undefined>>;

export function isUpdateCheckEnabled(env: Env = process.env): boolean {
  return !OFF_VALUES.has(env.UPDATE_CHECK?.trim().toLowerCase() ?? "");
}

/** Commit des Images (nur bei main-Images gesetzt); alles ausser 40 Hex-Zeichen zaehlt als nicht gesetzt. */
export function appCommit(env: Env = process.env): string | null {
  const c = env.APP_COMMIT?.trim().toLowerCase() ?? "";
  return /^[0-9a-f]{40}$/.test(c) ? c : null;
}

/** "v1.4.0" oder "1.4.0" -> [1, 4, 0]; alles andere (auch Vorabversionen) -> null. */
export function parseVersion(raw: string): [number, number, number] | null {
  const m = /^v?(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.exec(raw);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** true, wenn `candidate` eine hoehere Version als `current` ist; bei unlesbaren Angaben false. */
export function isNewerVersion(candidate: string, current: string): boolean {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

const releaseSchema = z.object({
  tag_name: z.string().max(40).refine((t) => parseVersion(t) !== null),
  draft: z.boolean(),
  prerelease: z.boolean(),
});
const compareSchema = z.object({ ahead_by: z.number().int().min(0) });

/** Antwort als JSON, null bei 304 (unveraendert seit dem letzten ETag). */
async function getJson(url: string, etag: string | null, fetchImpl?: typeof fetch): Promise<{ json: unknown; etag: string | null } | null> {
  const res = await externalRequest(url, {
    method: "GET",
    headers: { accept: "application/vnd.github+json", "user-agent": "OpenInvoice-Update-Check", ...(etag ? { "if-none-match": etag } : {}) },
    timeoutMs: TIMEOUT_MS,
    maxBytes: MAX_BYTES,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  if (res.status === 304) return null;
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  return { json: JSON.parse(res.text) as unknown, etag: res.etag ?? null };
}

async function attempt(what: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (e) {
    // Zod-Meldungen koennen Inhalte der Antwort tragen: nur die Art des Fehlers.
    console.warn(`Update-Pruefung (${what}) fehlgeschlagen:`, e instanceof z.ZodError ? "unerwartete Antwort" : describeError(e));
  }
}

/** Fragt hoechstens alle 24 Stunden nach (auch Fehlversuche zaehlen). Wirft nie. */
export async function checkForUpdate(opts: { now?: Date; env?: Env; fetchImpl?: typeof fetch } = {}): Promise<void> {
  const env = opts.env ?? process.env;
  if (!isUpdateCheckEnabled(env)) return;
  const s = state();
  const now = (opts.now ?? new Date()).getTime();
  if (s.attemptedAt !== null && now - s.attemptedAt < CHECK_INTERVAL_MS) return;
  s.attemptedAt = now;

  await attempt("Release", async () => {
    const res = await getJson(`${API}/releases/latest`, s.releaseEtag, opts.fetchImpl);
    if (!res) return;
    const release = releaseSchema.parse(res.json);
    if (release.draft || release.prerelease) return;
    s.releaseTag = release.tag_name;
    s.releaseEtag = res.etag;
  });

  const commit = appCommit(env);
  if (commit === null) return;
  await attempt("main", async () => {
    // Ab Seite 2 liefert GitHub keine geaenderten Dateien mit; die erste Seite waere mehrere Megabyte gross.
    const res = await getJson(`${API}/compare/${commit}...main?per_page=1&page=2`, s.mainEtag, opts.fetchImpl);
    if (!res) return;
    s.mainAhead = compareSchema.parse(res.json).ahead_by > 0;
    s.mainEtag = res.etag;
  });
}

/** Gemerkter Hinweis fuer die Seitenleiste; liest nur den Speicher. Ein neues Release geht dem Stand von main vor. */
export function getUpdateNotice(currentVersion: string, env: Env = process.env): UpdateNotice | null {
  if (!isUpdateCheckEnabled(env)) return null;
  const s = state();
  if (s.releaseTag !== null && isNewerVersion(s.releaseTag, currentVersion)) {
    return { kind: "release", version: s.releaseTag.replace(/^v/, ""), url: `${WEB}/releases/tag/${s.releaseTag}` };
  }
  const commit = appCommit(env);
  if (commit !== null && s.mainAhead) return { kind: "main", url: `${WEB}/compare/${commit}...main` };
  return null;
}
