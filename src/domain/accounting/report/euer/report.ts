/**
 * EÜR-Bericht eines Jahres (Lesen, Vorerfassung): Werte je Zeile und Spalte der Anlage EÜR des Formularjahres aus dem
 * Journal (Rechenkern `compute.ts`, Lader `load.ts`), mit Aufriss jeder Zeile bis zur Buchung, Journalzeile und zum Beleg
 * (Herkunft, Id), Summen (Betriebseinnahmen, abziehbare Betriebsausgaben, Überschuss, Entnahmen/Einlagen), Klärposten,
 * Hinweisen und Werte-Hash (`report/canonical.ts`: SHA-256 der Werte mit sortierten Schlüsseln, Cent).
 *
 * - Kopf: fester Text „Vorerfassung, verbindlich ist die Buchführung der Kanzlei“, bei PARTIAL zusätzlich
 *   „unvollständig, nicht zur Abgabe“; `complete` = kein Klärposten ≠ 0 (D2 f). Rundung: Cent (Vordruck Anlage EÜR:
 *   Spalten EUR und Ct), keine Rundung.
 * - Formularjahr: Parameter (Standard = Berichtsjahr; ist dessen Vordruck noch nicht veröffentlicht, die letzte bekannte
 *   Fassung mit Hinweis FORM_YEAR_PENDING). Ausdrücklich angefragtes Formularjahr ohne Tabelle →
 *   FORM_YEAR_MISSING; ohne Anfrage und ohne Tabelle → Schlüsselansicht (Werte je EÜR-Schlüssel) mit Hinweis.
 * - 10-Tage-Regel: nur bestätigte Zuordnungen wirken (D10); offene Vorschläge als Hinweis.
 * - Summen nur in JavaScript (Rechenkern exakt, BigInt-Pfad bei großen Werten), nie in der Datenbank.
 * Liest in einer Lese-Transaktion ohne Sperre.
 */
import { readTransaction } from "@/lib/db-read";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { AccountingError } from "../../errors";
import { valuesSha256 } from "../canonical";
import { reportHeaderTexts, REPORT_TX_OPTIONS } from "../common";
import { defaultEuerFormYear, euerFormPendingText, euerForms, type EuerFormSet } from "../forms";
import type { EuerColumn, EuerFormLine } from "../forms/types";
import { computeEuer, summarizeEuerYear, type EuerEffect, type EuerEffectSource, type EuerJournalEntry, type EuerTotal } from "./compute";
import { sumCents } from "./distribute";
import { euerReadWindow, loadEuerData, type EuerLoadResult } from "./load";
import { resolveEuerParts, targetLineKey, type EuerClarificationCode, type EuerResolveContext } from "./resolve";
import { isoDayBerlin, tenDayCandidatesWithinTx, yearDecisionMap } from "./ten-day";

export const EUER_NOTICE_CODES = [
  "FORM_YEAR_MISSING",
  "FORM_YEAR_DIFFERS",
  "FORM_YEAR_PENDING",
  "GWG_YEAR",
  "TEN_DAY_OPEN",
  "PERIOD_BEFORE_START",
  "PERIOD_NOT_ENDED",
  "LOAD_INCOMPLETE",
] as const;
export type EuerNoticeCode = (typeof EUER_NOTICE_CODES)[number];

/** Feste Hinweistexte (keine Beträge, Namen oder Nummern); FORM_YEAR_PENDING nennt die Jahre (`euerFormPendingText`). */
export const EUER_NOTICE_TEXT: Readonly<Record<Exclude<EuerNoticeCode, "FORM_YEAR_PENDING">, string>> = {
  FORM_YEAR_MISSING: "Für das Berichtsjahr liegt keine Formulartabelle der Anlage EÜR vor; Werte nur je EÜR-Schlüssel.",
  FORM_YEAR_DIFFERS: "Die Werte sind nach der Formulartabelle eines anderen Jahres zugeordnet; Zeilen vor der Übernahme prüfen.",
  GWG_YEAR:
    "Geringwertige Wirtschaftsgüter werden im Jahr der Anschaffung abgezogen (§ 6 Abs. 2 EStG); Zahlungen in einem anderen Jahr stehen als Klärposten.",
  TEN_DAY_OPEN: "Zahlungen vom 22.12. bis 10.01. mit wiederkehrender Kategorie: Zuordnung nach der 10-Tage-Regel prüfen und bestätigen.",
  PERIOD_BEFORE_START: "Das Jahr beginnt vor dem Buchführungsbeginn; Zahlungen davor fehlen.",
  PERIOD_NOT_ENDED: "Das Jahr ist noch nicht beendet; die Werte können sich ändern.",
  LOAD_INCOMPLETE: "Nicht alle verknüpften Zahlungen und Ausgleichsbuchungen konnten geladen werden (Grenze erreicht); die Werte sind unvollständig.",
};

export interface EuerNotice {
  code: EuerNoticeCode;
  text: string;
}

export interface EuerBreakdownItem {
  /** Buchung, deren Geldfluss (bzw. Buchungstag bei geldlosen Buchungen) die Wirkung trägt. */
  entryId: string;
  journalNumber: string;
  bookingDate: string;
  origin: string;
  originId: string | null;
  /** Ausgeglichene Buchung (Beleg) bei verteilten Wirkungen, sonst null. */
  settledEntryId: string | null;
  settled: { journalNumber: string; origin: string; originId: string | null } | null;
  /** Journalzeilen der Buchung mit dieser Wirkung (nur direkte Wirkungen). */
  lineIds: string[];
  categoryKey: string | null;
  euerKey: string | null;
  /** Haben-positiv. */
  amountCents: number;
  source: EuerEffectSource;
  redistributed: boolean;
  /** Jahr nach der 10-Tage-Regel bestätigt (abweichend vom Buchungsjahr). */
  yearShifted: boolean;
}

export interface EuerReportLine {
  /** `Z<zeile>:<spalte>`, `P:WITHDRAWAL|DEPOSIT`, `S:<EÜR-Schlüssel>`. */
  lineKey: string;
  kind: "LINE" | "PRIVATE" | "KEY";
  line: number | null;
  column: EuerColumn | null;
  kz: number | null;
  text: string | null;
  section: EuerFormLine["section"] | null;
  verified: boolean | null;
  /** Begründung der Zuordnung (Vordruck, Anleitung oder Klassifikation). */
  basis: string | null;
  euerKey: string | null;
  /** Haben-positiv (Einnahmen +, Ausgaben −). */
  amountCents: number;
  /** Wert im Vordruck (Einnahmen und Ausgaben positiv); null in der Schlüsselansicht. */
  formCents: number | null;
  breakdown: EuerBreakdownItem[];
}

export interface EuerReportClarification {
  code: EuerClarificationCode;
  text: string;
  amountCents: number;
  count: number;
  breakdown: EuerBreakdownItem[];
}

export interface EuerReport {
  year: number;
  formYear: number;
  formAvailable: boolean;
  header: {
    disclaimer: string;
    partialWarning: string | null;
    partial: boolean;
    complete: boolean;
    formYear: number;
    formAvailable: boolean;
    taxation: "SOLL" | "IST";
    rounding: { mode: "CENT"; verified: boolean; note: string };
  };
  lines: EuerReportLine[];
  totals: {
    /** Σ Betriebseinnahmen (Vordruckwerte). */
    incomeCents: number;
    /** Σ abziehbare Betriebsausgaben (positiv). */
    expensesCents: number;
    /** Σ Spalte „nicht abziehbar“ (positiv, nicht im Überschuss). */
    notDeductibleCents: number;
    /** Überschuss = Einnahmen − abziehbare Ausgaben; null in der Schlüsselansicht. */
    surplusCents: number | null;
    withdrawalsCents: number;
    depositsCents: number;
  };
  /** Neutrale Wirkungen (Umbuchungen, Anlagenkauf, § 13b), nur zur Abstimmung. */
  neutral: { amountCents: number; breakdown: EuerBreakdownItem[] };
  clarifications: EuerReportClarification[];
  notices: EuerNotice[];
  /** true, solange kein Klärposten ≠ 0 ist und die Hülle vollständig geladen wurde. */
  complete: boolean;
  /** Kanonische Werte (Schlüssel nach Zeile und Spalte, Cent) und ihr SHA-256. */
  values: Record<string, number>;
  valuesSha256: string;
}

export interface EuerReportOptions {
  year: number;
  /** Formularjahr; ohne Angabe das Berichtsjahr bzw. die letzte bekannte Fassung (`defaultEuerFormYear`). */
  formYear?: number;
  now: Date;
}

const optionsSchema = z.object({
  year: z.number().int().min(2000).max(2999),
  formYear: z.number().int().min(2000).max(2999).optional(),
});

const ROUNDING_NOTE = "Werte in Euro und Cent wie im Vordruck (Spalten EUR und Ct), ohne Rundung.";


interface BreakdownContext {
  byId: ReadonlyMap<string, EuerJournalEntry>;
  ctx: (e: EuerJournalEntry) => EuerResolveContext;
}

function journalNumber(e: EuerJournalEntry): string {
  return `${e.fiscalYear}-${e.seq}`;
}

/** Aufriss: Wirkungen je Buchung, ausgeglichener Buchung, Kategorie, Schlüssel und Quelle zusammengefasst. */
function breakdownOf(effects: readonly EuerEffect[], bc: BreakdownContext): EuerBreakdownItem[] {
  const groups = new Map<string, { first: EuerEffect; parts: number[] }>();
  for (const f of effects) {
    const key = [f.entryId, f.settledEntryId ?? "", f.categoryKey ?? "", f.euerKey ?? "", f.source, f.redistributed ? "1" : "0"].join("\u0000");
    const g = groups.get(key) ?? { first: f, parts: [] };
    g.parts.push(f.amountCents);
    groups.set(key, g);
  }
  const items: { order: [number, number, number]; item: EuerBreakdownItem }[] = [];
  for (const { first: f, parts } of groups.values()) {
    const e = bc.byId.get(f.entryId);
    // Programmierfehler: jede Wirkung stammt aus einer geladenen Buchung.
    if (e === undefined) throw new Error("EÜR: Buchung der Wirkung fehlt");
    const s = f.settledEntryId === null ? undefined : bc.byId.get(f.settledEntryId);
    const lineIds =
      f.source !== "DIRECT"
        ? []
        : e.lines
            .filter((l) => l.accountKind !== "MONEY" && l.euerKey === f.euerKey && l.categoryKey === f.categoryKey)
            .filter((l) => resolveEuerParts(l, l.side === "C" ? l.amountCents : -l.amountCents, bc.ctx(e)).some((p) => targetLineKey(p.target) === f.lineKey))
            .map((l) => l.id);
    items.push({
      order: [e.bookingDate.getTime(), e.fiscalYear, e.seq],
      item: {
        entryId: e.id,
        journalNumber: journalNumber(e),
        bookingDate: isoDayBerlin(e.bookingDate),
        origin: e.origin,
        originId: e.originId,
        settledEntryId: f.settledEntryId,
        settled: s === undefined ? null : { journalNumber: journalNumber(s), origin: s.origin, originId: s.originId },
        lineIds,
        categoryKey: f.categoryKey,
        euerKey: f.euerKey,
        amountCents: sumCents(parts),
        source: f.source,
        redistributed: f.redistributed,
        yearShifted: berlinParts(e.bookingDate).year !== f.year,
      },
    });
  }
  return items
    .filter((x) => x.item.amountCents !== 0)
    .sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || a.order[2] - b.order[2] || (a.item.entryId < b.item.entryId ? -1 : a.item.entryId > b.item.entryId ? 1 : 0))
    .map((x) => x.item);
}

function reportLine(t: EuerTotal, forms: EuerFormSet | null, breakdown: EuerBreakdownItem[]): EuerReportLine | null {
  const target = t.target;
  if (target.kind === "LINE") {
    const fl = forms?.euer.line(target.line) ?? null;
    return {
      lineKey: t.lineKey,
      kind: "LINE",
      line: target.line,
      column: target.column,
      kz: target.kz,
      text: fl?.text ?? null,
      section: target.section,
      verified: fl?.verified ?? null,
      basis: target.basis,
      euerKey: null,
      amountCents: t.amountCents,
      formCents: t.formCents,
      breakdown,
    };
  }
  if (target.kind === "PRIVATE") {
    const fl = target.line === null ? null : (forms?.euer.line(target.line) ?? null);
    return {
      lineKey: t.lineKey,
      kind: "PRIVATE",
      line: target.line,
      column: target.line === null ? null : "ABZ",
      kz: target.kz,
      text: fl?.text ?? null,
      section: fl?.section ?? null,
      verified: fl?.verified ?? null,
      basis: null,
      euerKey: null,
      amountCents: t.amountCents,
      formCents: t.formCents,
      breakdown,
    };
  }
  if (target.kind === "KEY") {
    return {
      lineKey: t.lineKey,
      kind: "KEY",
      line: null,
      column: null,
      kz: null,
      text: null,
      section: null,
      verified: null,
      basis: null,
      euerKey: target.euerKey,
      amountCents: t.amountCents,
      formCents: null,
      breakdown,
    };
  }
  return null;
}

/** EÜR eines Jahres. Fehler: VALIDATION, NOT_SET_UP/NOT_ENABLED, FISCAL_YEAR_MISSING, FORM_YEAR_MISSING (nur ausdrücklich). */
export async function getEuerReport(orgId: string, raw: EuerReportOptions): Promise<EuerReport> {
  return readTransaction(async (tx) => (await euerReportWithinTx(tx, orgId, raw)).report, REPORT_TX_OPTIONS);
}

/**
 * Wie `getEuerReport`, aber in der Transaktion des Aufrufers (Meldung markieren rechnet unter Org-Sperre neu).
 * `data`: geladene Buchungen samt aktiven Entscheidungen der 10-Tage-Regel (Grundlage des Quell-Hashes).
 */
export async function euerReportWithinTx(tx: Prisma.TransactionClient, orgId: string, raw: EuerReportOptions): Promise<{ report: EuerReport; data: EuerLoadResult }> {
  const parsed = optionsSchema.safeParse({ year: raw.year, formYear: raw.formYear });
  if (!parsed.success) throw new AccountingError("VALIDATION");
  const now = raw.now;
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new AccountingError("VALIDATION");
  const { year } = parsed.data;
  const requested = parsed.data.formYear;
  if (requested !== undefined && euerForms(requested) === null) throw new AccountingError("FORM_YEAR_MISSING");
  const formYear = requested ?? defaultEuerFormYear(year);
  const forms = euerForms(formYear);

  const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true, bookkeepingStart: true } });
  if (!settings || settings.setupCompletedAt === null) throw new AccountingError("NOT_SET_UP");
  if (!settings.enabled) throw new AccountingError("NOT_ENABLED");
  const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year } }, select: { taxation: true, completeness: true } });
  if (!fy) throw new AccountingError("FISCAL_YEAR_MISSING");
  const org = await tx.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true } });
  const smallBusiness = org?.smallBusiness ?? false;

  const data = await loadEuerData(tx, orgId, euerReadWindow(year));
  const comp = computeEuer({ entries: data.entries, yearDecisions: yearDecisionMap(data), formYear, smallBusiness });
  const summary = summarizeEuerYear(comp, year);
  const yearEffects = comp.effects.filter((f) => f.year === year);
  const byLine = new Map<string, EuerEffect[]>();
  for (const f of yearEffects) {
    const list = byLine.get(f.lineKey) ?? [];
    list.push(f);
    byLine.set(f.lineKey, list);
  }
  const bc: BreakdownContext = { byId: data.byId, ctx: (e) => ({ forms, smallBusiness, flipSide: e.reversesEntryId !== null }) };

  const lines: EuerReportLine[] = [];
  let neutral = { amountCents: 0, breakdown: [] as EuerBreakdownItem[] };
  for (const t of summary.totals) {
    const bd = breakdownOf(byLine.get(t.lineKey) ?? [], bc);
    if (t.target.kind === "NEUTRAL") {
      neutral = { amountCents: t.amountCents, breakdown: bd };
      continue;
    }
    if (t.target.kind === "CLARIFY" || t.amountCents === 0) continue;
    const line = reportLine(t, forms, bd);
    if (line !== null) lines.push(line);
  }
  const clarifications: EuerReportClarification[] = summary.clarifications
    .filter((c) => c.amountCents !== 0)
    .map((c) => ({ code: c.code, text: c.text, amountCents: c.amountCents, count: c.count, breakdown: breakdownOf(byLine.get(`K:${c.code}`) ?? [], bc) }));

  const lineTotal = (pick: (l: EuerReportLine) => boolean): number => sumCents(lines.filter(pick).map((l) => l.formCents ?? 0));
  const totals = {
    incomeCents: lineTotal((l) => l.kind === "LINE" && l.section === "BE" && l.column === "ABZ"),
    expensesCents: lineTotal((l) => l.kind === "LINE" && (l.section === "BA" || l.section === "BA_BESCHRAENKT") && l.column === "ABZ"),
    notDeductibleCents: lineTotal((l) => l.kind === "LINE" && l.column === "NICHT_ABZ"),
    surplusCents: summary.surplusCents,
    withdrawalsCents: summary.withdrawalsCents,
    depositsCents: summary.depositsCents,
  };

  const notices: EuerNotice[] = [];
  const notice = (code: keyof typeof EUER_NOTICE_TEXT): void => {
    notices.push({ code, text: EUER_NOTICE_TEXT[code] });
  };
  const pending = euerFormPendingText(year, formYear);
  if (forms === null) notice("FORM_YEAR_MISSING");
  else if (pending !== null) notices.push({ code: "FORM_YEAR_PENDING", text: pending });
  else if (formYear !== year) notice("FORM_YEAR_DIFFERS");
  if (clarifications.some((c) => c.code === "GWG_YEAR_MISMATCH")) notice("GWG_YEAR");
  const candidates = await tenDayCandidatesWithinTx(tx, orgId, year, data, comp.effects);
  // Nur, wenn ein Verschiebungsvorschlag offen ist (sonst gäbe es keine Abhilfe).
  if (candidates.some((c) => c.decision === null && c.suggestion.targetYear !== null)) notice("TEN_DAY_OPEN");
  if (!data.closureComplete) notice("LOAD_INCOMPLETE");
  if (settings.bookkeepingStart !== null && settings.bookkeepingStart.getTime() > berlinMidnight(year, 1, 1).getTime()) notice("PERIOD_BEFORE_START");
  if (now.getTime() < berlinMidnight(year + 1, 1, 1).getTime()) notice("PERIOD_NOT_ENDED");

  const values: Record<string, number> = {};
  for (const l of lines) values[l.lineKey] = l.formCents ?? l.amountCents;
  for (const c of clarifications) values[`K:${c.code}`] = c.amountCents;

  const partial = fy.completeness === "PARTIAL";
  const complete = summary.complete && data.closureComplete;
  const report: EuerReport = {
    year,
    formYear,
    formAvailable: forms !== null,
    header: {
      ...reportHeaderTexts(partial),
      partial,
      complete,
      formYear,
      formAvailable: forms !== null,
      taxation: fy.taxation === "IST" ? "IST" : "SOLL",
      rounding: { mode: "CENT", verified: true, note: ROUNDING_NOTE },
    },
    lines,
    totals,
    neutral,
    clarifications,
    notices,
    complete,
    values,
    valuesSha256: valuesSha256(values),
  };
  return { report, data };
}
