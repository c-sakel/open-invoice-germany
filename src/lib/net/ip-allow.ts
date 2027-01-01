/**
 * Erlaubte Absenderadressen eines API-Schluessels: einzelne Adressen oder Netze (`203.0.113.7`, `203.0.113.0/24`, `2001:db8::/48`).
 * `null` heisst "von ueberall". Ist eine Liste gesetzt, aber die Adresse unbekannt oder unlesbar, gilt: nicht erlaubt.
 * Ohne `node:net`, weil das Eingabeschema auch im Browser-Bundle landet.
 */

function ipv4Bytes(s: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const parts = m.slice(1);
  // Fuehrende Nullen gelten je nach Programm als Oktalzahl, deshalb nicht erlaubt.
  if (parts.some((p) => (p.length > 1 && p.startsWith("0")) || Number(p) > 255)) return null;
  return parts.map(Number);
}

function ipv6Bytes(s: string): number[] | null {
  let text = s;
  // Letzte 32 Bit in IPv4-Schreibweise (`::ffff:203.0.113.7`).
  const tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail) {
    const v4 = ipv4Bytes(tail[2]!);
    if (!v4) return null;
    text = `${tail[1]}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const groups = (h: string) => (h === "" ? [] : h.split(":"));
  const head = groups(halves[0]!);
  const rest = halves.length === 2 ? groups(halves[1]!) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const all = [...head, ...Array<string>(missing).fill("0"), ...rest];
  if (!all.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  return all.flatMap((g) => {
    const n = parseInt(g, 16);
    return [n >> 8, n & 255];
  });
}

/** 4 oder 16 Bytes; `::ffff:203.0.113.7` ist dieselbe Adresse wie `203.0.113.7`. */
function ipBytes(ip: string): number[] | null {
  const text = ip.trim();
  const v4 = ipv4Bytes(text);
  if (v4) return v4;
  const v6 = ipv6Bytes(text);
  if (!v6) return null;
  return v6.slice(0, 10).every((b) => b === 0) && v6[10] === 255 && v6[11] === 255 ? v6.slice(12) : v6;
}

interface Net {
  text: string;
  bytes: number[];
  prefix: number;
}

function parseEntry(entry: string): Net | null {
  const [address, prefixText, more] = entry.trim().split("/");
  const bytes = address ? ipBytes(address) : null;
  if (!bytes || more !== undefined) return null;
  const max = bytes.length * 8;
  if (prefixText !== undefined && !/^\d{1,3}$/.test(prefixText)) return null;
  const prefix = prefixText === undefined ? max : Number(prefixText);
  // `/0` waere "von ueberall" und damit das Gegenteil einer Sperre.
  if (prefix < 1 || prefix > max) return null;
  const text = bytes.length === 4 ? bytes.join(".") : address!.toLowerCase();
  return { text: prefix === max ? text : `${text}/${prefix}`, bytes, prefix };
}

function covers(net: Net, bytes: readonly number[]): boolean {
  if (net.bytes.length !== bytes.length) return false;
  for (let bit = 0; bit < net.prefix; bit += 8) {
    const mask = net.prefix - bit >= 8 ? 255 : (255 << (8 - (net.prefix - bit))) & 255;
    const i = bit >> 3;
    if ((net.bytes[i]! & mask) !== (bytes[i]! & mask)) return false;
  }
  return true;
}

/** Einheitliche Schreibweise eines Eintrags oder `null`, wenn er keine Adresse und kein Netz ist. */
export const normalizeIpEntry = (entry: string): string | null => parseEntry(entry)?.text ?? null;

export function isIpAllowed(ip: string | null | undefined, allowed: readonly string[] | null): boolean {
  if (allowed === null) return true;
  const bytes = ip ? ipBytes(ip) : null;
  if (!bytes) return false;
  return allowed.some((entry) => {
    const net = parseEntry(entry);
    return net !== null && covers(net, bytes);
  });
}

/** Liegt `entry` ganz in einem der Netze? So kann ein begrenzter Schluessel keinen Schluessel mit weiterem Zugang anlegen. */
export function isIpEntryWithin(entry: string, allowed: readonly string[]): boolean {
  const inner = parseEntry(entry);
  if (!inner) return false;
  return allowed.some((a) => {
    const outer = parseEntry(a);
    return outer !== null && inner.prefix >= outer.prefix && covers(outer, inner.bytes);
  });
}

/** Gespeicherte Liste lesen: `null` = keine Einschraenkung, Unlesbares = niemand. */
export function parseIpList(json: string | null | undefined): string[] | null {
  if (json == null) return null;
  try {
    const raw: unknown = JSON.parse(json);
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
