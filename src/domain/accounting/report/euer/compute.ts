/**
 * EÜR-Rechenkern (rein, aus dem Journal; § 4 Abs. 3, § 11 EStG; Plan 24d D2, Spec 3.6; Rulings P3/P4 des Ledgers).
 *
 * Vorzeichen: Wirkungen sind Haben-positiv (Einnahmen +, Ausgaben −). Geldfluss einer Buchung = Σ Geldzeilen Soll-positiv
 * (Zufluss +). Invariante D2 (g): je Geldbuchung Σ Wirkungen (inkl. neutraler und Klärposten) = Geldfluss.
 *
 * (a) Geldbuchung = Buchung mit einer Zeile auf einem Konto der Art MONEY oder Zahlung eines offenen Postens über ein
 *     Privatkonto (privat bezahlter Beleg: Ausgabe und Einlage am Zahltag, Geldfluss 0). Ihre Zeilen auf Forderungen/Verbindlichkeiten
 *     (Systemschlüssel RECEIVABLES/PAYABLES, „OP-Zeilen“) mit `settlesEntryId` werden auf die Basis der ausgeglichenen
 *     Buchung S verteilt; alle übrigen Nicht-Geld-Zeilen zählen direkt am Buchungstag (Skonto, Kategorie, Steuer, Privat).
 * (b) Basis von S = Nicht-OP-Zeilen von S plus ALLE Zeilen jeder geldlosen Buchung mit einem Ausgleichsverweis auf S
 *     (Gutschrift, Ist-Umbuchung, Abschlagsverrechnung, Teilausgleich per Handbuchung; Ruling P4: buchungs-, nicht
 *     zeilenbezogen), aggregiert je aufgelöstem Ziel (Zeile + Spalte bzw. EÜR-Schlüssel), Schlüssel und Kategorie;
 *     T = OP-Zeilen derselben Menge. Jede Buchung ist ausgeglichen, daher gilt Σ Basis = T.
 * (c) Zeitbezug (Rulings P3/P5): die Wirkung von Zahlung j ergibt sich aus dem Stand zu ihrem Zeitpunkt — Basis_j/T_j aus S
 *     selbst (immer, auch bei Vorkasse vor dem Buchungstag von S) und den übrigen Buchungen der Gruppe mit Reihenfolge
 *     (Buchungstag, Jahr, Nummer) ≤ j; Anteil = Stand(Basis_j, P_j) − Stand(Basis_{j−1},
 *     P_{j−1}) mit P kumuliert (größter Rest, `distribute.ts`). Spätere geldlose Buchungen ändern nie Wirkungen früherer
 *     Zahlungen; sie wirken über die Differenz bei der nächsten Zahlung bzw. Erstattung. Stand außerhalb [0, T] → OVERPAID.
 * (d) Gruppe = Buchungen gleicher Herkunft + Herkunfts-Id (Original, Storno, Ersatzbuchung) samt ihrer Ausgleichsbuchungen.
 *     Nach einem Storno mit genau einer aktiven Ersatzbuchung verteilt die nächste Zahlung über deren Basis (`redistributed`);
 *     ohne aktive Buchung → Überschuss als SETTLED_ENTRY_REVERSED, mehrere aktive → ganze Zahlung SETTLED_ENTRY_REVERSED.
 * (e) Geldlose Buchungen ohne OP-Zeile und ohne Ausgleichsverweis (AfA, Restbuchwert, Wertabgabe) zählen am Buchungstag;
 *     geldlose mit OP-Zeile (Rechnung, offener Beleg) oder mit Ausgleichsverweis nur über (b).
 * (f) Klärposten statt Raten: OVERPAID, OPEN_ITEM_UNSETTLED, EUER_KEY_MISSING, LINE_AMBIGUOUS, SETTLED_ENTRY_MISSING (S existiert nicht),
 *     SETTLED_ENTRY_REVERSED, GWG_YEAR_MISMATCH, NOT_DEDUCTIBLE_LINE_MISSING (Spalte „nicht abziehbar“ nur in den
 *     Zeilen 63/64/68) und BASIS_MISMATCH (ausgeglichene Buchung ist selbst eine Geldbuchung; Schutz: eine geldlose
 *     Buchung, die mehrere Gruppen zugleich ausgleicht).
 *
 * Jahr einer Wirkung = Buchungsjahr (Berlin) der wirkenden Buchung bzw. das bestätigte Zieljahr (10-Tage-Regel, D10);
 * Monat bei abweichendem Zieljahr: 1 (Folgejahr) bzw. 12 (Vorjahr).
 */
import { berlinParts } from "@/lib/berlin-time";
import type { JournalSide, LedgerKind } from "@/schemas/accounting";
import { euerForms } from "../forms";
import { standAt, sumCents } from "./distribute";
import { CLASSIFICATION_BASIS } from "./lines-2026";
import {
  clarify,
  EUER_CLARIFICATION_CODES,
  EUER_CLARIFICATION_TEXTS,
  resolveEuerParts,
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
  /** Nur informativ: der Rechenkern wertet Stornos zeitbezogen über die Storno-Buchung selbst aus (Ruling P3). */
  reversedById: string | null;
  lines: readonly EuerJournalLine[];
}

export interface EuerComputeInput {
  /**
   * Buchungen der Firma mindestens bis zum Ende des Berichtsjahres, jahresübergreifend (Vorjahre nötig für den kumulierten
   * Stand), samt der von Zahlungen ausgeglichenen Buchungen auch nach dem Berichtsjahr (Vorkasse, Ruling P5). Spätere geldlose
   * Ausgleichsbuchungen ändern das Berichtsjahr nicht (Ruling P3, Eigenschaftstest).
   */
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

/**
 * Zahlung eines offenen Postens aus dem Privatvermögen (Einlage- statt Geldkonto): Die Ausgabe ist mit der Zahlung
 * abgeflossen (§ 11 Abs. 2 EStG), der gleich hohe Zufluss ist die Einlage. Geldfluss des Betriebs 0, Wirkungen heben sich auf.
 */
function isPrivatePayment(e: EuerJournalEntry): boolean {
  return e.lines.some((l) => isOp(l) && l.settlesEntryId !== null) && e.lines.some((l) => l.accountKind === "PRIVATE");
}

function isMoneyEntry(e: EuerJournalEntry): boolean {
  return e.lines.some(isMoneyLine) || isPrivatePayment(e);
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

interface BaseItem {
  target: EuerTarget;
  euerKey: string | null;
  categoryKey: string | null;
  /** Haben-positiv. */
  cents: number;
}

type GroupEvent =
  | { kind: "SET"; entry: EuerJournalEntry; lines: EuerJournalLine[]; member: boolean }
  | { kind: "PAY"; entry: EuerJournalEntry; cents: number; settledId: string };

interface EffectMeta {
  settled: string | null;
  euerKey: string | null;
  categoryKey: string | null;
  source: EuerEffectSource;
  redistributed: boolean;
}

/** Gruppe einer Buchung: Herkunft + Herkunfts-Id (Original, Storno, Ersatz), sonst die Buchung bzw. ihr Original. */
function groupKey(e: EuerJournalEntry): string {
  return e.originId === null ? `#${e.reversesEntryId ?? e.id}` : `${e.origin}\u0000${e.originId}`;
}

/** Stand (Haben-positiv je Basisschlüssel) bei kumuliert gezahltem P (Haben-positiv) und offenem Posten T (Soll-positiv). */
function standOf(items: readonly BaseItem[], tSigned: number, paidCredit: number): number[] {
  if (tSigned === 0) return items.map(() => 0);
  const o = tSigned > 0 ? 1 : -1;
  const total = o * tSigned;
  const paid = Math.min(Math.max(o * paidCredit, 0), total);
  return standAt(
    items.map((i) => o * i.cents),
    total,
    paid,
  ).map((v) => o * v);
}

export function computeEuer(input: EuerComputeInput): EuerComputation {
  assertEntries(input.entries);
  const forms = euerForms(input.formYear);
  const ctx = (e: EuerJournalEntry): EuerResolveContext => ({ forms, smallBusiness: input.smallBusiness, flipSide: e.reversesEntryId !== null });
  const entries = [...input.entries].sort(byBookingOrder);
  const byId = new Map(entries.map((e) => [e.id, e]));
  /** Gruppe, deren Basis eine Zahlung auf S verteilt: bei einer Ausgleichsbuchung (z. B. Gutschrift) die Gruppe des Ausgeglichenen. */
  const homeGroup = (s: EuerJournalEntry): string => {
    for (const l of s.lines) {
      const t = l.settlesEntryId === null ? undefined : byId.get(l.settlesEntryId);
      if (t !== undefined) return groupKey(t);
    }
    return groupKey(s);
  };

  const effects: EuerEffect[] = [];
  const yearMonth = (e: EuerJournalEntry): { year: number; month: number } => {
    const { year, month } = berlinParts(e.bookingDate);
    const target = input.yearDecisions.get(e.id);
    if (target === undefined || target === year) return { year, month };
    return { year: target, month: target > year ? 1 : 12 };
  };
  const push = (e: EuerJournalEntry, target: EuerTarget, cents: number, p: EffectMeta): void => {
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
  const direct = (e: EuerJournalEntry, l: EuerJournalLine): void => {
    for (const part of resolveEuerParts(l, creditSigned(l), ctx(e))) {
      push(e, part.target, part.cents, { settled: null, euerKey: l.euerKey, categoryKey: l.categoryKey, source: "DIRECT", redistributed: false });
    }
  };

  // Ereignisse je Gruppe in Buchungsreihenfolge; Gruppen ohne Zahlung bleiben ohne Wirkung.
  const events = new Map<string, GroupEvent[]>();
  const addEvent = (key: string, ev: GroupEvent): void => {
    const list = events.get(key) ?? [];
    list.push(ev);
    events.set(key, list);
  };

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
        const s = byId.get(settledId);
        const meta: EffectMeta = { settled: settledId, euerKey: null, categoryKey: null, source: "DISTRIBUTED", redistributed: false };
        if (s === undefined) push(e, clarify("SETTLED_ENTRY_MISSING"), cents, meta);
        else if (isMoneyEntry(s)) push(e, clarify("BASIS_MISMATCH"), cents, meta);
        else addEvent(homeGroup(s), { kind: "PAY", entry: e, cents, settledId });
      }
      continue;
    }
    // Geldlose Buchung: mit Ausgleichsverweis ganz in die Gruppe der ausgeglichenen Buchung (P4), mit eigener OP-Zeile
    // in die eigene Gruppe, sonst am Buchungstag (e).
    const routed = new Map<string, EuerJournalLine[]>();
    const route = (key: string, l: EuerJournalLine): void => {
      const list = routed.get(key) ?? [];
      list.push(l);
      routed.set(key, list);
    };
    let home: string | null = null;
    // Verweis auf eine nicht vorhandene (bzw. nicht geladene) Buchung: nie einer anderen Gruppe zuschlagen, sondern
    // Klärposten am Buchungstag (nie still).
    const missing = e.lines.filter((l) => l.settlesEntryId !== null && !byId.has(l.settlesEntryId));
    for (const l of missing) {
      push(e, clarify("SETTLED_ENTRY_MISSING"), creditSigned(l), { settled: l.settlesEntryId, euerKey: l.euerKey, categoryKey: l.categoryKey, source: "DIRECT", redistributed: false });
    }
    const rest = missing.length === 0 ? e.lines : e.lines.filter((l) => !missing.includes(l));
    for (const l of rest) {
      const s = l.settlesEntryId === null ? undefined : byId.get(l.settlesEntryId);
      if (s === undefined) continue;
      home ??= groupKey(s);
      route(groupKey(s), l);
    }
    if (home !== null) {
      // Zeilen ohne Verweis gehören zur Gruppe des ersten Verweises. Gleicht eine Buchung mehrere Gruppen
      // aus, passt Basis ≠ T ab hier → BASIS_MISMATCH für spätere Zahlungen dieser Gruppen (zeitbezogen, nie rückwirkend).
      for (const l of rest) if (l.settlesEntryId === null) route(home, l);
      for (const [key, lines] of routed) addEvent(key, { kind: "SET", entry: e, lines, member: false });
    } else if (missing.length === 0 && e.lines.some(isOp)) {
      addEvent(groupKey(e), { kind: "SET", entry: e, lines: [...e.lines], member: true });
    } else {
      for (const l of rest) direct(e, l);
    }
  }

  for (const list of events.values()) runGroup(list);

  function runGroup(events: readonly GroupEvent[]): void {
    // Ruling P5: die ausgeglichene Buchung S selbst gehört immer zur Basis (Vorkasse: Zahlung vor dem Buchungstag von S).
    // S rückt dazu unmittelbar vor die erste Zahlung, die auf S verweist; geldlose Ausgleichsbuchungen, Storno und
    // Ersatzbuchung bleiben an ihrem Platz in der Zeitleiste (P3).
    const firstPay = new Map<string, number>();
    events.forEach((ev, i) => {
      if (ev.kind === "PAY" && !firstPay.has(ev.settledId)) firstPay.set(ev.settledId, i);
    });
    const list = events
      .map((ev, i) => {
        const p = ev.kind === "SET" && ev.member && ev.entry.reversesEntryId === null ? firstPay.get(ev.entry.id) : undefined;
        return { ev, at: p !== undefined && p < i ? p - 0.5 : i, i };
      })
      .sort((a, b) => a.at - b.at || a.i - b.i)
      .map((x) => x.ev);
    const items: BaseItem[] = [];
    const index = new Map<string, number>();
    let tSigned = 0;
    let paid = 0;
    let prevStand: number[] = [];
    let live = 0;
    let reversalSeen = false;
    let memberSeen = false;
    let baseEntry: EuerJournalEntry | null = null;

    for (const ev of list) {
      if (ev.kind === "SET") {
        for (const l of ev.lines) {
          if (isOp(l)) {
            tSigned = sumCents([tSigned, -creditSigned(l)]);
            continue;
          }
          for (const part of resolveEuerParts(l, creditSigned(l), ctx(ev.entry))) {
            const key = `${targetLineKey(part.target)}|${l.euerKey ?? ""}|${l.categoryKey ?? ""}`;
            const at = index.get(key);
            if (at === undefined) {
              index.set(key, items.length);
              items.push({ target: part.target, euerKey: l.euerKey, categoryKey: l.categoryKey, cents: part.cents });
            } else items[at].cents = sumCents([items[at].cents, part.cents]);
          }
        }
        if (ev.member) {
          memberSeen = true;
          if (ev.entry.reversesEntryId === null) {
            live += 1;
            baseEntry = ev.entry;
          } else {
            live -= 1;
            reversalSeen = true;
          }
        }
        continue;
      }

      const settled = live === 1 && baseEntry !== null ? baseEntry.id : ev.settledId;
      const redistributed = reversalSeen && live === 1;
      const meta = (euerKey: string | null, categoryKey: string | null): EffectMeta => ({ settled, euerKey, categoryKey, source: "DISTRIBUTED", redistributed });
      if (live > 1) {
        // Mehrere aktive Buchungen derselben Herkunft: keine eindeutige Basis, Zahlung zählt nicht zum Stand.
        push(ev.entry, clarify("SETTLED_ENTRY_REVERSED"), ev.cents, meta(null, null));
        continue;
      }
      if (sumCents(items.map((i) => i.cents)) !== tSigned) {
        // Jede Buchung ist ausgeglichen; Abweichung nur, wenn eine Buchung mehrere Gruppen ausgleicht.
        push(ev.entry, clarify("BASIS_MISMATCH"), ev.cents, meta(null, null));
        continue;
      }
      paid = sumCents([paid, ev.cents]);
      const stand = standOf(items, tSigned, paid);
      const shares = stand.map((v, k) => v - (prevStand[k] ?? 0));
      prevStand = stand;
      const payYear = yearMonth(ev.entry).year;
      const docYear = baseEntry === null ? null : berlinParts(baseEntry.documentDate).year;
      shares.forEach((share, k) => {
        const item = items[k];
        let target = item.target;
        if (target.kind === "LINE" && isGwg(item) && docYear !== null && payYear !== docYear) target = clarify("GWG_YEAR_MISMATCH");
        push(ev.entry, target, share, meta(item.euerKey, item.categoryKey));
      });
      const over = ev.cents - sumCents(shares);
      // Überschuss benannt nach dem Stand zum Zahlungszeitpunkt: storniert ohne Ersatz oder überzahlt.
      // Ohne gebuchten offenen Posten in der Gruppe (verwiesene Buchung ohne OP-Zeile, z. B. eine AfA) passt die Basis nicht.
      const code: EuerClarificationCode = !memberSeen ? "BASIS_MISMATCH" : live === 0 && reversalSeen ? "SETTLED_ENTRY_REVERSED" : "OVERPAID";
      push(ev.entry, clarify(code), over, meta(null, null));
    }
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
  /** false, sobald die Summe eines Klärposten-Codes im Jahr ≠ 0 ist (D2 f). */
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

/**
 * Begründung einer Zeile aus allen Wirkungen: jede Begründung einmal, Vordruck/Anleitung vor Klassifikation (sortiert), damit
 * das Kennzeichen „Klassifikation, durch die Kanzlei zu bestätigen“ bei gemischten Zeilen erhalten bleibt.
 */
export function mergeEuerBases(bases: Iterable<string>): string {
  const unique = [...new Set(bases)];
  const isClassified = (b: string) => b.startsWith(CLASSIFICATION_BASIS);
  const sorted = (xs: string[]) => [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return [...sorted(unique.filter((b) => !isClassified(b))), ...sorted(unique.filter(isClassified))].join("; ");
}

/** true, wenn die Begründung (ganz oder teilweise) auf einer Klassifikation beruht. */
export function isClassifiedBasis(basis: string | null): boolean {
  return basis !== null && basis.includes(CLASSIFICATION_BASIS);
}

/** Summen je Zeile/Schlüssel, Klärposten, Entnahmen/Einlagen und Überschuss eines Jahres. */
export function summarizeEuerYear(comp: EuerComputation, year: number): EuerYearSummary {
  const groups = new Map<string, { target: EuerTarget; parts: number[]; bases: Set<string> }>();
  const clar = new Map<EuerClarificationCode, { parts: number[]; entryIds: Set<string> }>();
  for (const f of comp.effects) {
    if (f.year !== year) continue;
    const g = groups.get(f.lineKey) ?? { target: f.target, parts: [], bases: new Set<string>() };
    g.parts.push(f.amountCents);
    if (f.target.kind === "LINE") g.bases.add(f.target.basis);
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
      const target: EuerTarget = g.target.kind === "LINE" ? { ...g.target, basis: mergeEuerBases(g.bases) } : g.target;
      return { lineKey, target, amountCents, formCents: formValue(target, amountCents) };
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
    complete: clarifications.every((c) => c.amountCents === 0),
  };
}
