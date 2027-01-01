/**
 * Pruefstaende des Aenderungsprotokolls ausserhalb der Datenbank („Anker“).
 *
 * Jede gueltige Kettenpruefung legt Anzahl und Hash des letzten Eintrags einmalig im Belegarchiv ab. Die naechste Pruefung
 * vergleicht gegen diese Dateien: Wird die ganze Datenbank gegen einen anderen Stand getauscht, passt sie nicht mehr dazu, auch
 * wenn sie in sich stimmig ist. Nach einer Ruecksicherung ist das gewollt; der Inhaber bestaetigt sie mit einer Begruendung.
 *
 * Ablage: `kettenanker/<orgId>/<Jahr>/<Zeit>-<Anzahl>-<Hash>[-bestaetigt].json`. Der Vergleich braucht nur die Namen, der Inhalt
 * ist fuer Menschen. Dateien werden nie ueberschrieben oder geloescht.
 *
 * Eine Bestaetigung gilt nur, solange ihr Protokolleintrag (Hash im Dateinamen) in der Datenbank steht; aeltere Anker zaehlen dann
 * nicht mehr. Wird spaeter erneut ein aelterer Stand eingespielt, ist die Bestaetigung damit hinfaellig.
 */
import pkg from "../../../package.json";
import { listArchiveDir, writeArchiveFile } from "@/lib/archive/storage";

export const ANCHOR_DIR = "kettenanker";
const FORMAT = "openinvoice-kettenanker";
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const NAME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z-(\d{1,12})-([0-9a-f]{64})(-bestaetigt)?\.json$/;

export interface ChainAnchor {
  path: string;
  at: Date;
  /** Anzahl der Protokolleintraege; der Hash gehoert zum Eintrag an dieser Stelle. */
  entries: number;
  lastHash: string;
  confirmation: boolean;
}

function orgDir(orgId: string): string {
  if (!SAFE_ID.test(orgId)) throw new Error("Ungültige Firmen-Kennung für den Prüfstand");
  return `${ANCHOR_DIR}/${orgId}`;
}

const stamp = (d: Date): string => d.toISOString().replace(/[-:.]/g, "");

export function parseAnchorName(dir: string, name: string): ChainAnchor | null {
  const m = NAME.exec(name);
  if (!m) return null;
  const at = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${m[7]}Z`);
  if (Number.isNaN(at.getTime())) return null;
  return { path: `${dir}/${name}`, at, entries: Number(m[8]), lastHash: m[9]!, confirmation: m[10] !== undefined };
}

/** Alle Pruefstaende einer Firma, aelteste zuerst. Wirft, wenn das Archiv nicht lesbar ist. */
export async function listAnchors(orgId: string): Promise<ChainAnchor[]> {
  const base = orgDir(orgId);
  const out: ChainAnchor[] = [];
  for (const year of await listArchiveDir(base)) {
    if (!/^\d{4}$/.test(year)) continue;
    const dir = `${base}/${year}`;
    for (const name of await listArchiveDir(dir)) {
      const a = parseAnchorName(dir, name);
      if (a) out.push(a);
    }
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime() || a.entries - b.entries);
}

/** Firmen, fuer die Pruefstaende im Archiv liegen. */
export async function anchoredOrgIds(): Promise<string[]> {
  return (await listArchiveDir(ANCHOR_DIR)).filter((n) => SAFE_ID.test(n));
}

/** Anker, gegen die verglichen wird: ab der juengsten Bestaetigung, deren Protokolleintrag es noch gibt. */
export async function relevantAnchors(anchors: readonly ChainAnchor[], hasEntry: (hash: string) => Promise<boolean>): Promise<ChainAnchor[]> {
  for (let i = anchors.length - 1; i >= 0; i--) {
    if (anchors[i]!.confirmation && (await hasEntry(anchors[i]!.lastHash))) return anchors.slice(i);
  }
  return anchors.filter((a) => !a.confirmation);
}

export interface AnchorFileInput {
  orgId: string;
  entries: number;
  lastHash: string;
  at: Date;
  /** Nur bei einer Bestaetigung. */
  confirmation?: { reason: string; confirmedBy: string; expectedEntries: number; expectedHash: string };
}

/** Schreibt einen Pruefstand einmalig und liefert seinen Pfad. */
export async function writeAnchor(input: AnchorFileInput): Promise<string> {
  const path = `${orgDir(input.orgId)}/${input.at.getUTCFullYear()}/${stamp(input.at)}-${input.entries}-${input.lastHash}${input.confirmation ? "-bestaetigt" : ""}.json`;
  const content = {
    format: FORMAT,
    version: 1,
    kind: input.confirmation ? "CONFIRMATION" : "ANCHOR",
    orgId: input.orgId,
    entries: input.entries,
    lastHash: input.lastHash,
    checkedAt: input.at.toISOString(),
    appVersion: pkg.version,
    ...(input.confirmation ?? {}),
  };
  await writeArchiveFile(path, Buffer.from(JSON.stringify(content, null, 2) + "\n", "utf8"));
  return path;
}

/** Derselbe Stand am selben Tag steht schon im Archiv: kein zweiter Anker. */
export function isAnchoredToday(latest: ChainAnchor | undefined, entries: number, lastHash: string, at: Date): boolean {
  return latest !== undefined && latest.entries === entries && latest.lastHash === lastHash && latest.at.toISOString().slice(0, 10) === at.toISOString().slice(0, 10);
}
