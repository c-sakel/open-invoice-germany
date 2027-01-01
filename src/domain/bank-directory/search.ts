/**
 * Bank suchen nach Name, Ort, Bankleitzahl, BIC oder IBAN (Verzeichnis `banks.json`, Herkunft in HERKUNFT.md). Nur auf dem
 * Server laden, die Datei ist gross. Die Suche verlaesst den Server nie und wird nicht gespeichert.
 */
import directory from "./banks.json";
import { isValidIban, normalizeIban } from "@/lib/iban";
import { normalizeRuleText } from "@/domain/bank/rule-match";
import { bankGroupOf, NEO_BANKS, type BankGroup } from "./groups";

export interface BankHit {
  name: string;
  city: string;
  /** null = ohne Bankleitzahl (Anbieter ohne FinTS). */
  bankCode: string | null;
  bic: string | null;
  /** Adresse fuer den direkten Abruf bei der Bank (FinTS), sofern bekannt. */
  fintsUrl: string | null;
  group: BankGroup;
}

interface Entry extends BankHit {
  text: string;
  words: string[];
}

const MAX_HITS = 12;

let entries: Entry[] | null = null;

function load(): Entry[] {
  if (entries !== null) return entries;
  const { urls, banks } = directory as unknown as { urls: string[]; banks: Array<[string, string, string, string, number]> };
  const listed = banks.map(([bankCode, name, city, bic, url]): Entry => {
    const text = normalizeRuleText(`${name} ${city}`);
    return { name, city, bankCode, bic: bic || null, fintsUrl: urls[url] ?? null, group: bankGroupOf(name, bankCode), text, words: text.split(/[^\p{L}\p{N}]+/u).filter((w) => w !== "") };
  });
  const more = [...NEO_BANKS, { name: "PayPal", words: "paypal pay pal" }].map(({ name, words }): Entry => ({
    name, city: "", bankCode: null, bic: null, fintsUrl: null, group: bankGroupOf(name, null), text: normalizeRuleText(name), words: words.split(" "),
  }));
  entries = [...more, ...listed];
  return entries;
}

const plain = ({ name, city, bankCode, bic, fintsUrl, group }: Entry): BankHit => ({ name, city, bankCode, bic, fintsUrl, group });

/** Bank zu einer Bankleitzahl. */
export function bankByCode(bankCode: string): BankHit | null {
  const hit = load().find((e) => e.bankCode === bankCode);
  return hit ? plain(hit) : null;
}

/** Hoechstens zwoelf Treffer, die besten zuerst; gleicher Name am gleichen Ort steht nur einmal da. */
export function searchBanks(raw: string): BankHit[] {
  const input = raw.trim().slice(0, 100);
  const compact = input.replace(/\s/g, "");
  if (compact.length < 2) return [];
  const iban = normalizeIban(compact);
  if (/^DE\d{10}/.test(iban)) {
    // Auch eine unvollstaendige IBAN genuegt: die Stellen 5 bis 12 sind die Bankleitzahl.
    if (iban.length === 22 && !isValidIban(iban)) return [];
    const hit = bankByCode(iban.slice(4, 12));
    return hit ? [hit] : [];
  }
  if (/^\d{3,8}$/.test(compact)) return load().filter((e) => e.bankCode?.startsWith(compact) === true).slice(0, MAX_HITS).map(plain);
  if (/^[A-Za-z]{6}[A-Za-z0-9]{2}([A-Za-z0-9]{3})?$/.test(compact)) {
    const bic = compact.toUpperCase();
    const hits = load().filter((e) => e.bic !== null && (e.bic === bic || e.bic.startsWith(bic)));
    if (hits.length > 0) return unique(hits);
  }
  const words = normalizeRuleText(input).split(/[^\p{L}\p{N}]+/u).filter((w) => w !== "");
  if (words.length === 0) return [];
  const scored: Array<{ e: Entry; score: number }> = [];
  for (const e of load()) {
    if (!words.every((w) => e.words.some((x) => x.startsWith(w)) || (w.length >= 4 && e.text.includes(w)))) continue;
    const exact = words.filter((w) => e.words.includes(w)).length;
    const first = e.words[0]?.startsWith(words[0]!) === true ? 2 : 0;
    scored.push({ e, score: exact * 4 + first + (e.bankCode === null ? 6 : 0) + (e.fintsUrl !== null ? 1 : 0) - e.words.length / 100 });
  }
  scored.sort((a, b) => b.score - a.score || a.e.name.localeCompare(b.e.name, "de"));
  return unique(scored.map((s) => s.e));
}

function unique(list: readonly Entry[]): BankHit[] {
  const seen = new Set<string>();
  const out: BankHit[] = [];
  for (const e of list) {
    const key = `${e.name}|${e.city}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(plain(e));
    if (out.length === MAX_HITS) break;
  }
  return out;
}
