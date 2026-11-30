/**
 * EÜR-Rechenkern (rein, aus dem Journal; § 4 Abs. 3, § 11 EStG; Plan 24d D2, Spec 3.6).
 *
 * Vorzeichen: Wirkungen sind Haben-positiv (Einnahmen +, Ausgaben −). Geldfluss einer Buchung = Σ Geldzeilen Soll-positiv
 * (Zufluss +). Invariante D2 (g): je Geldbuchung Σ Wirkungen (inkl. neutraler und Klärposten) = Geldfluss.
 *
 * (a) Geldbuchung = Buchung mit einer Zeile auf einem Konto der Art MONEY. Ihre Zeilen auf Forderungen/Verbindlichkeiten
 *     (Systemschlüssel RECEIVABLES/PAYABLES, „OP-Zeilen“) mit `settlesEntryId` werden auf die Basis der ausgeglichenen
 *     Buchung S verteilt; alle übrigen Nicht-Geld-Zeilen zählen direkt am Buchungstag (Skonto, Kategorie, Steuer, Privat).
 * (b) Basis von S = Nicht-OP-Zeilen von S (ohne eigenen Ausgleichsverweis) plus Zeilen aller geldlosen Buchungen mit
 *     `settlesEntryId` = S (Gutschrift, Ist-Umbuchung, Abschlagsverrechnung), aggregiert je aufgelöstem Ziel
 *     (Zeile + Spalte bzw. EÜR-Schlüssel) und Schlüssel/Kategorie; T = OP-Zeilen derselben Menge.
 * (c) Verteilung kumuliert über alle Zahlungen auf S in der Reihenfolge (Buchungstag, Jahr, Nummer), jahresübergreifend
 *     (`distribute.ts`). P > T → Klärposten OVERPAID.
 * (d) S storniert: genau eine aktive Ersatzbuchung mit gleicher Herkunft und Herkunfts-Id → Zahlungen auf S und Ersatz
 *     gemeinsam über die Basis des Ersatzes verteilt (`redistributed`); sonst Klärposten SETTLED_ENTRY_REVERSED.
 * (e) Geldlose Buchungen ohne OP-Zeile und ohne Ausgleichsverweis (AfA, Restbuchwert, Wertabgabe) zählen am Buchungstag;
 *     geldlose mit OP-Zeile (Rechnung, offener Beleg) nur über (b).
 * (f) Klärposten statt Raten: OVERPAID, OPEN_ITEM_UNSETTLED, EUER_KEY_MISSING, LINE_AMBIGUOUS, SETTLED_ENTRY_MISSING,
 *     SETTLED_ENTRY_REVERSED, GWG_YEAR_MISMATCH, NOT_DEDUCTIBLE_LINE_MISSING (Ruling: Spalte „nicht abziehbar“ nur in
 *     den Zeilen 63/64/68) und BASIS_MISMATCH (Basis ≠ offener Posten, z. B. Teilausgleich; nie anteilig geraten).
 *
 * Jahr einer Wirkung = Buchungsjahr (Berlin) der wirkenden Buchung bzw. das bestätigte Zieljahr (10-Tage-Regel, D10);
 * Monat bei abweichendem Zieljahr: 1 (Folgejahr) bzw. 12 (Vorjahr).
 */
import { berlinParts } from "@/lib/berlin-time";
import type { JournalSide, LedgerKind } from "@/schemas/accounting";
import { formSet } from "../forms";
import { distributeCumulative, sumCents } from "./distribute";
import {
  clarify,
  EUER_CLARIFICATION_CODES,
  EUER_CLARIFICATION_TEXTS,
  resolveEuerTarget,
  targetLineKey,
  type EuerClarificationCode,
  type EuerResolveContext,
  type EuerTarget,
} from "./resolve";

export interface EuerJournalLine {
  id: string;
  side: JournalSide;
  /** Integer-Cent > 0. */
  amountCents: number;
  accountKind: LedgerKind;
  /** Systemschlüssel des Kontos (RECEIVABLES/PAYABLES = offener Posten). */
  systemKey: string | null;
  euerKey: string | null;
  taxCode: string | null;
  categoryKey: string | null;
  deductibleBasisPoints: number;
  settlesEntryId: string | null;
}

export interface EuerJournalEntry {
  id: string;
  origin: string;
  originId: string | null;
  bookingDate: Date;
  documentDate: Date;
  fiscalYear: number;
  seq: number;
  reversesEntryId: string | null;
  reversedById: string | null;
  lines: readonly EuerJournalLine[];
}

export interface EuerComputeInput {
  /** Alle Buchungen der Firma bis zum Ende des Berichtsjahres samt der ausgeglichenen Buchungen (jahresübergreifend). */
  entries: readonly EuerJournalEntry[];
  /** Bestätigte Jahreszuordnungen (10-Tage-Regel): Buchung → Zieljahr. */
  yearDecisions: ReadonlyMap<string, number>;
  formYear: number;
  /** Kleinunternehmer im Berichtsjahr (Pflicht, kein stiller Standard); gilt für die Zuordnung aller Wirkungen. */
  smallBusiness: boolean;
}

export type EuerEffectSource = "DIRECT" | "DISTRIBUTED";

export interface EuerEffect {
  /** Buchung, deren Geldfluss (bzw. Buchungstag bei geldlosen Buchungen) die Wirkung trägt. */
  entryId: string;
  /** Ausgeglichene Buchung (Basis) bei verteilten Wirkungen und Klärposten aus OP-Zeilen, sonst null. */
  settledEntryId: string | null;
  year: number;
  month: number;
  lineKey: string;
  target: EuerTarget;
  euerKey: string | null;
  categoryKey: string | null;
  /** Haben-positiv, Integer-Cent, nie 0. */
  amountCents: number;
  source: EuerEffectSource;
  redistributed: boolean;
}

export interface EuerComputation {
  formYear: number;
  /** false = FORM_YEAR_MISSING: Ziele nur je EÜR-Schlüssel. */
  formAvailable: boolean;
  effects: EuerEffect[];
}

const OP_KEYS: ReadonlySet<string> = new Set(["RECEIVABLES", "PAYABLES"]);

function isOp(l: EuerJournalLine): boolean {
  return l.systemKey !== null && OP_KEYS.has(l.systemKey);
}

function isMoneyLine(l: EuerJournalLine): boolean {
  return l.accountKind === "MONEY";
}

function isMoneyEntry(e: EuerJournalEntry): boolean {
  return e.lines.some(isMoneyLine);
}

function creditSigned(l: EuerJournalLine): number {
  return l.side === "C" ? l.amountCents : -l.amountCents;
}

/** Geldfluss einer Buchung: Σ Geldzeilen, Soll-positiv (Zufluss +). */
export function moneyFlowCents(e: EuerJournalEntry): number {
  return sumCents(e.lines.filter(isMoneyLine).map((l) => -creditSigned(l)));
}

function byBookingOrder(a: EuerJournalEntry, b: EuerJournalEntry): number {
  return a.bookingDate.getTime() - b.bookingDate.getTime() || a.fiscalYear - b.fiscalYear || a.seq - b.seq || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function assertEntries(entries: readonly EuerJournalEntry[]): void {
  const seen = new Set<string>();
  for (const e of entries) {
    if (seen.has(e.id)) throw new RangeError("EÜR: Buchung doppelt in der Eingabe");
    seen.add(e.id);
    for (const l of e.lines) {
      if (!Number.isSafeInteger(l.amountCents) || l.amountCents <= 0) throw new RangeError("EÜR: Zeilenbetrag ist kein positiver Centbetrag");
    }
  }
}

type Group =
  | { kind: "OK"; baseId: string }
  | { kind: "CLARIFY"; code: EuerClarificationCode };

interface BaseItem {
  target: EuerTarget;
  euerKey: string | null;
  categoryKey: string | null;
  /** Haben-positiv. */
  cents: number;
}

interface GroupPayment {
  entry: EuerJournalEntry;
  /** Haben-positive Summe der OP-Zeilen dieser Zahlung auf die Gruppe. */
  cents: number;
  viaReversed: boolean;
}

export function computeEuer(input: EuerComputeInput): EuerComputation {
  assertEntries(input.entries);
  const forms = formSet(input.formYear);
  const ctx = (e: EuerJournalEntry): EuerResolveContext => ({ forms, smallBusiness: input.smallBusiness, flipSide: e.reversesEntryId !== null });
  const entries = [...input.entries].sort(byBookingOrder);
  const byId = new Map(entries.map((e) => [e.id, e]));
  const reversed = new Set<string>();
  for (const e of entries) {
    if (e.reversedById !== null) reversed.add(e.id);
    if (e.reversesEntryId !== null) reversed.add(e.reversesEntryId);
  }
  // Index je Herkunft + Herkunfts-Id: aktive Buchungen und ersetzte (stornierte) Originale (Plan D2 d).
  const originKey = (e: EuerJournalEntry): string | null => (e.originId === null ? null : `${e.origin}\u0000${e.originId}`);
  const activeByOrigin = new Map<string, EuerJournalEntry[]>();
  const replacedByOrigin = new Map<string, string[]>();
  for (const e of entries) {
    const k = originKey(e);
    if (k === null || e.reversesEntryId !== null) continue;
    if (reversed.has(e.id)) {
      const list = replacedByOrigin.get(k) ?? [];
      list.push(e.id);
      replacedByOrigin.set(k, list);
    } else {
      const list = activeByOrigin.get(k) ?? [];
      list.push(e);
      activeByOrigin.set(k, list);
    }
  }
  const membersOf = (base: EuerJournalEntry): Set<string> => {
    const k = originKey(base);
    return new Set<string>([base.id, ...(k === null ? [] : (replacedByOrigin.get(k) ?? []))]);
  };
  // Zeilen geldloser Buchungen mit Ausgleichsverweis, je ausgeglichener Buchung (Buchungsreihenfolge).
  const settlingLines = new Map<string, { e: EuerJournalEntry; l: EuerJournalLine }[]>();
  for (const e of entries) {
    if (isMoneyEntry(e)) continue;
    for (const l of e.lines) {
      if (l.settlesEntryId === null) continue;
      const list = settlingLines.get(l.settlesEntryId) ?? [];
      list.push({ e, l });
      settlingLines.set(l.settlesEntryId, list);
    }
  }

  const groupCache = new Map<string, Group>();
  const groupOf = (settledId: string): Group => {
    const cached = groupCache.get(settledId);
    if (cached) return cached;
    const s = byId.get(settledId);
    let g: Group;
    if (s === undefined) g = { kind: "CLARIFY", code: "SETTLED_ENTRY_MISSING" };
    else {
      let base: EuerJournalEntry | null = s;
      if (reversed.has(s.id)) {
        const k = originKey(s);
        const candidates = k === null ? [] : (activeByOrigin.get(k) ?? []);
        base = candidates.length === 1 ? candidates[0] : null;
      }
      if (base === null) g = { kind: "CLARIFY", code: "SETTLED_ENTRY_REVERSED" };
      else if (isMoneyEntry(base)) g = { kind: "CLARIFY", code: "BASIS_MISMATCH" };
      else g = { kind: "OK", baseId: base.id };
    }
    groupCache.set(settledId, g);
    return g;
  };

  const effects: EuerEffect[] = [];
  const yearMonth = (e: EuerJournalEntry): { year: number; month: number } => {
    const { year, month } = berlinParts(e.bookingDate);
    const target = input.yearDecisions.get(e.id);
    if (target === undefined || target === year) return { year, month };
    return { year: target, month: target > year ? 1 : 12 };
  };
  const push = (
    e: EuerJournalEntry,
    target: EuerTarget,
    cents: number,
    p: { settled: string | null; euerKey: string | null; categoryKey: string | null; source: EuerEffectSource; redistributed: boolean },
  ): void => {
    if (cents === 0) return;
    const { year, month } = yearMonth(e);
    effects.push({
      entryId: e.id,
      settledEntryId: p.settled,
      year,
      month,
      lineKey: targetLineKey(target),
      target,
      euerKey: p.euerKey,
      categoryKey: p.categoryKey,
      amountCents: cents,
      source: p.source,
      redistributed: p.redistributed,
    });
  };
  const direct = (e: EuerJournalEntry, l: EuerJournalLine): void =>
    push(e, resolveEuerTarget(l, ctx(e)), creditSigned(l), {
      settled: null,
      euerKey: l.euerKey,
      categoryKey: l.categoryKey,
      source: "DIRECT",
      redistributed: false,
    });

  // Zahlungen je Gruppe (Reihenfolge = Buchungsreihenfolge) und direkte Wirkungen.
  const payments = new Map<string, GroupPayment[]>();
  for (const e of entries) {
    if (isMoneyEntry(e)) {
      const opBySettled = new Map<string, number>();
      for (const l of e.lines) {
        if (isMoneyLine(l)) continue;
        if (!isOp(l)) {
          direct(e, l);
          continue;
        }
        if (l.settlesEntryId === null) {
          push(e, clarify("OPEN_ITEM_UNSETTLED"), creditSigned(l), { settled: null, euerKey: null, categoryKey: null, source: "DIRECT", redistributed: false });
          continue;
        }
        opBySettled.set(l.settlesEntryId, sumCents([opBySettled.get(l.settlesEntryId) ?? 0, creditSigned(l)]));
      }
      for (const [settledId, cents] of opBySettled) {
        const g = groupOf(settledId);
        if (g.kind === "CLARIFY") {
          push(e, clarify(g.code), cents, { settled: settledId, euerKey: null, categoryKey: null, source: "DISTRIBUTED", redistributed: false });
          continue;
        }
        const list = payments.get(g.baseId) ?? [];
        list.push({ entry: e, cents, viaReversed: settledId !== g.baseId });
        payments.set(g.baseId, list);
      }
      continue;
    }
    // Geldlose Buchung (e): ohne eigene offene OP-Zeile zählen die Zeilen ohne Ausgleichsverweis am Buchungstag.
    const ownOpenItem = e.lines.some((l) => isOp(l) && l.settlesEntryId === null);
    if (ownOpenItem) continue;
    for (const l of e.lines) if (l.settlesEntryId === null) direct(e, l);
  }

  for (const [baseId, list] of payments) {
    const base = byId.get(baseId);
    if (base === undefined) throw new Error("EÜR: Basisbuchung fehlt");
    distributeGroup(base, list);
  }

  function distributeGroup(base: EuerJournalEntry, list: readonly GroupPayment[]): void {
    const members = membersOf(base);
    const setLines: { e: EuerJournalEntry; l: EuerJournalLine }[] = [];
    for (const l of base.lines) if (l.settlesEntryId === null) setLines.push({ e: base, l });
    const settling = [...members].flatMap((m) => settlingLines.get(m) ?? []).sort((a, b) => byBookingOrder(a.e, b.e));
    for (const x of settling) setLines.push(x);

    const items: BaseItem[] = [];
    const index = new Map<string, number>();
    const opParts: number[] = [];
    for (const { e, l } of setLines) {
      if (isOp(l)) {
        opParts.push(-creditSigned(l));
        continue;
      }
      const target = resolveEuerTarget(l, ctx(e));
      const key = `${targetLineKey(target)}|${l.euerKey ?? ""}|${l.categoryKey ?? ""}`;
      const at = index.get(key);
      if (at === undefined) {
        index.set(key, items.length);
        items.push({ target, euerKey: l.euerKey, categoryKey: l.categoryKey, cents: creditSigned(l) });
      } else items[at].cents = sumCents([items[at].cents, creditSigned(l)]);
    }

    // Normierung auf die Richtung des offenen Postens (Forderung: +, Verbindlichkeit: −).
    const tSigned = sumCents(opParts);
    const o = tSigned >= 0 ? 1 : -1;
    const total = o * tSigned;
    const weights = items.map((i) => o * i.cents);
    const redistributed = list.some((p) => p.viaReversed);
    const docYear = berlinParts(base.documentDate).year;
    const meta = (euerKey: string | null, categoryKey: string | null) => ({ settled: base.id, euerKey, categoryKey, source: "DISTRIBUTED" as const, redistributed });

    if (sumCents(weights) !== total) {
      for (const p of list) push(p.entry, clarify("BASIS_MISMATCH"), p.cents, meta(null, null));
      return;
    }
    const steps = distributeCumulative(weights, total, list.map((p) => o * p.cents));
    steps.forEach((step, j) => {
      const p = list[j];
      step.shares.forEach((share, k) => {
        const item = items[k];
        let target = item.target;
        if (target.kind === "LINE" && isGwg(item) && yearMonth(p.entry).year !== docYear) target = clarify("GWG_YEAR_MISMATCH");
        push(p.entry, target, o * share, meta(item.euerKey, item.categoryKey));
      });
      push(p.entry, clarify("OVERPAID"), o * step.overpaid, meta(null, null));
    });
  }

  const violations = invariantViolations(entries, effects);
  // Programmierfehler, nie Eingabefehler: jede Geldbuchung muss vollständig aufgehen.
  if (violations.length > 0) throw new Error("EÜR-Invariante verletzt (Σ Wirkungen ≠ Geldfluss)");
  return { formYear: input.formYear, formAvailable: forms !== null, effects };
}

function isGwg(item: BaseItem): boolean {
  return item.euerKey === "BA_GWG" || item.categoryKey === "GWG";
}

export interface EuerInvariantViolation {
  entryId: string;
  flowCents: number;
  effectCents: number;
}

/** Invariante D2 (g): je Geldbuchung Σ Wirkungen = Geldfluss. Liefert die verletzenden Geldbuchungen (leer = erfüllt). */
export function invariantViolations(entries: readonly EuerJournalEntry[], effects: readonly EuerEffect[]): EuerInvariantViolation[] {
  const byEntry = new Map<string, number[]>();
  for (const f of effects) {
    const list = byEntry.get(f.entryId) ?? [];
    list.push(f.amountCents);
    byEntry.set(f.entryId, list);
  }
  const out: EuerInvariantViolation[] = [];
  for (const e of entries) {
    if (!isMoneyEntry(e)) continue;
    const effectCents = sumCents(byEntry.get(e.id) ?? []);
    const flowCents = moneyFlowCents(e);
    if (effectCents !== flowCents) out.push({ entryId: e.id, flowCents, effectCents });
  }
  return out;
}

export interface EuerTotal {
  lineKey: string;
  target: EuerTarget;
  /** Haben-positiv. */
  amountCents: number;
  /** Wert im Vordruck (Einnahmen und Ausgaben positiv; Entnahmen/Einlagen positiv); null ohne Formularzeile. */
  formCents: number | null;
}

export interface EuerClarificationTotal {
  code: EuerClarificationCode;
  text: string;
  amountCents: number;
  count: number;
  entryIds: string[];
}

export interface EuerYearSummary {
  year: number;
  formYear: number;
  formAvailable: boolean;
  totals: EuerTotal[];
  clarifications: EuerClarificationTotal[];
  /** Zeile 107 bzw. 108, positiv. */
  withdrawalsCents: number;
  depositsCents: number;
  /** Σ Betriebseinnahmen − Σ abziehbare Betriebsausgaben laut Formularzeilen (ohne Klärposten); null ohne Formular. */
  surplusCents: number | null;
  /** false, sobald ein Klärposten ≠ 0 im Jahr liegt. */
  complete: boolean;
}

const KIND_ORDER: Readonly<Record<EuerTarget["kind"], number>> = { LINE: 0, PRIVATE: 1, KEY: 2, NEUTRAL: 3, CLARIFY: 4 };

function compareTargets(a: EuerTarget, b: EuerTarget): number {
  const k = KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
  if (k !== 0) return k;
  if (a.kind === "LINE" && b.kind === "LINE") return a.line - b.line || (a.column === b.column ? 0 : a.column === "ABZ" ? -1 : 1);
  if (a.kind === "CLARIFY" && b.kind === "CLARIFY") return EUER_CLARIFICATION_CODES.indexOf(a.code) - EUER_CLARIFICATION_CODES.indexOf(b.code);
  const ka = targetLineKey(a);
  const kb = targetLineKey(b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

function formValue(t: EuerTarget, cents: number): number | null {
  if (t.kind === "LINE") return t.section === "BE" ? cents : -cents;
  if (t.kind === "PRIVATE") return t.line === null ? null : t.direction === "WITHDRAWAL" ? -cents : cents;
  return null;
}

/** Summen je Zeile/Schlüssel, Klärposten, Entnahmen/Einlagen und Überschuss eines Jahres. */
export function summarizeEuerYear(comp: EuerComputation, year: number): EuerYearSummary {
  const groups = new Map<string, { target: EuerTarget; parts: number[] }>();
  const clar = new Map<EuerClarificationCode, { parts: number[]; entryIds: Set<string> }>();
  for (const f of comp.effects) {
    if (f.year !== year) continue;
    const g = groups.get(f.lineKey) ?? { target: f.target, parts: [] };
    g.parts.push(f.amountCents);
    groups.set(f.lineKey, g);
    if (f.target.kind === "CLARIFY") {
      const c = clar.get(f.target.code) ?? { parts: [], entryIds: new Set<string>() };
      c.parts.push(f.amountCents);
      c.entryIds.add(f.entryId);
      clar.set(f.target.code, c);
    }
  }
  const totals: EuerTotal[] = [...groups.entries()]
    .map(([lineKey, g]) => {
      const amountCents = sumCents(g.parts);
      return { lineKey, target: g.target, amountCents, formCents: formValue(g.target, amountCents) };
    })
    .sort((a, b) => compareTargets(a.target, b.target));
  const clarifications: EuerClarificationTotal[] = EUER_CLARIFICATION_CODES.flatMap((code) => {
    const c = clar.get(code);
    if (c === undefined) return [];
    return [{ code, text: EUER_CLARIFICATION_TEXTS[code], amountCents: sumCents(c.parts), count: c.parts.length, entryIds: [...c.entryIds].sort() }];
  });
  const privateSum = (direction: "WITHDRAWAL" | "DEPOSIT"): number =>
    sumCents(totals.filter((t) => t.target.kind === "PRIVATE" && t.target.direction === direction).map((t) => t.amountCents));
  const surplusCents = comp.formAvailable
    ? sumCents(
        totals
          .filter((t) => t.target.kind === "LINE" && t.target.column === "ABZ" && t.target.section !== "ENTNAHME_EINLAGE")
          .map((t) => t.amountCents),
      )
    : null;
  return {
    year,
    formYear: comp.formYear,
    formAvailable: comp.formAvailable,
    totals,
    clarifications,
    withdrawalsCents: -privateSum("WITHDRAWAL"),
    depositsCents: privateSum("DEPOSIT"),
    surplusCents,
    complete: !comp.effects.some((f) => f.year === year && f.target.kind === "CLARIFY" && f.amountCents !== 0),
  };
}
