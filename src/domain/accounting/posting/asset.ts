/**
 * Buchungsregeln der Anlagenbuchhaltung (rein, ohne Datenbank). Geld Integer-Cent.
 *
 * - `planDepreciation`: AfA eines Anlageguts, D AfA-Konto / C Anlagekonto, Herkunft `ASSET`, Herkunfts-Id = Anlageereignis.
 *   AfA-Konto je Methode und Gruppe: GWG -> Sofortabschreibung GWG, POOL -> AfA Sammelposten, sonst (linear, Altbestand)
 *   INTANGIBLE -> AfA immaterielle Wirtschaftsgüter, VEHICLE -> AfA Kfz, übrige -> AfA Sachanlagen.
 * - `planDisposal`: Restbuchwert beim Abgang, D Anlagenabgang (Restbuchwert bei Buchverlust) / C Anlagekonto; Restbuchwert 0
 *   -> keine Buchung (null). Den Erlös bucht der Bediener selbst (Kategorie „Anlagenverkauf“).
 * - `planOpening`: Eröffnung eines Altbestands, D Anlagekonto / C Saldenvorträge (`OPENING`), Herkunft `IMPORT` mit dem
 *   Schlüssel `asset-opening:<Anlagegut>` und fester Begründung.
 *
 * Konten werden nie geraten: die Nummer je Zweck stammt aus der Kontenliste des gewählten Kontenrahmens (Plan 24d D17), das
 * Konto muss im Kontenplan der Firma mit dieser Nummer, Art EXPENSE und dem erwarteten EÜR-Schlüssel stehen und darf nicht
 * archiviert sein; sonst `ASSET_ACCOUNT_MISSING`.
 */
import { MAX_JOURNAL_CENTS, POOL_YEARS } from "@/domain/accounting/constants";
import { AccountingError } from "@/domain/accounting/errors";
import type { JournalEntryDraft } from "@/domain/accounting/journal/draft";
import type { EuerKey } from "@/domain/accounting/chart/euer-keys";
import { berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { mulDivRoundHalfUp } from "@/lib/money";
import type { AccountingChart, LedgerKind } from "@/schemas/accounting";
import type { AssetGroup, AssetMethod, AssetSource } from "@/schemas/accounting-report";
import { linearSchedule, openingSchedule, type DepreciationSchedule, type YearAmount, type YearMonth } from "../asset/schedule";
import { poolAssetSchedule } from "../asset/pool";
import { journalText } from "./journal-common";

/** Zweck eines Kontos der Anlagenbuchhaltung. */
export type AssetAccountPurpose =
  | "DEPRECIATION_TANGIBLE"
  | "DEPRECIATION_VEHICLE"
  | "DEPRECIATION_INTANGIBLE"
  | "DEPRECIATION_POOL"
  | "GWG_WRITE_OFF"
  | "DISPOSAL_LOSS";

export interface AssetAccountRef {
  skr03: number;
  skr04: number;
  euerKey: EuerKey;
}

/** Kontonummern je Zweck aus der Kontenliste (SKR03/SKR04, Nummer UND Bezeichnung geprüft, Plan 24d D17). */
export const ASSET_ACCOUNTS: Readonly<Record<AssetAccountPurpose, AssetAccountRef>> = {
  DEPRECIATION_TANGIBLE: { skr03: 4830, skr04: 6220, euerKey: "BA_AFA_BEWEGLICH" },
  DEPRECIATION_VEHICLE: { skr03: 4832, skr04: 6222, euerKey: "BA_AFA_BEWEGLICH" },
  DEPRECIATION_INTANGIBLE: { skr03: 4822, skr04: 6200, euerKey: "BA_AFA_IMMATERIELL" },
  DEPRECIATION_POOL: { skr03: 4862, skr04: 6264, euerKey: "BA_SAMMELPOSTEN" },
  GWG_WRITE_OFF: { skr03: 4855, skr04: 6260, euerKey: "BA_GWG" },
  DISPOSAL_LOSS: { skr03: 2310, skr04: 6895, euerKey: "BA_RESTBUCHWERT" },
};

export interface AssetLedgerAccount {
  number: number;
  kind: LedgerKind;
  systemKey: string | null;
  euerKey: string | null;
  archived: boolean;
}

/** AfA-Konto je Methode und Gruppe (Altbestand wie linear). */
export function depreciationPurpose(method: AssetMethod, group: AssetGroup): AssetAccountPurpose {
  if (method === "GWG") return "GWG_WRITE_OFF";
  if (method === "POOL") return "DEPRECIATION_POOL";
  if (group === "INTANGIBLE") return "DEPRECIATION_INTANGIBLE";
  if (group === "VEHICLE") return "DEPRECIATION_VEHICLE";
  return "DEPRECIATION_TANGIBLE";
}

/** Kontonummer eines Zwecks im Kontenplan der Firma; fehlt das Konto oder passt es nicht -> ASSET_ACCOUNT_MISSING. */
export function resolveAssetAccount(purpose: AssetAccountPurpose, chart: AccountingChart, accounts: readonly AssetLedgerAccount[]): number {
  const ref = ASSET_ACCOUNTS[purpose];
  const number = chart === "SKR03" ? ref.skr03 : ref.skr04;
  const a = accounts.find((x) => x.number === number);
  if (!a || a.archived || a.kind !== "EXPENSE" || a.euerKey !== ref.euerKey || a.systemKey !== null) throw new AccountingError("ASSET_ACCOUNT_MISSING");
  return a.number;
}

/** Anlagekonto des Anlageguts: Art ASSET, nicht archiviert; sonst ASSET_ACCOUNT_MISSING. */
export function assetAccountNumber(accountNumber: number, accounts: readonly AssetLedgerAccount[]): number {
  const a = accounts.find((x) => x.number === accountNumber);
  if (!a || a.archived || a.kind !== "ASSET") throw new AccountingError("ASSET_ACCOUNT_MISSING");
  return a.number;
}

// ---------------------------------------------------------------------------------------------------------------------
// Ereignisschlüssel (eindeutig je Firma, D9)
// ---------------------------------------------------------------------------------------------------------------------

/** AfA eines Anlageguts und Jahres; `generation` = Zahl früherer (gegengebuchter) AfA-Ereignisse desselben Jahres. */
export function depreciationEventKey(assetId: string, year: number, generation: number): string {
  return `DEPR:${assetId}:${year}:${generation}`;
}

export function disposalEventKey(assetId: string): string {
  return `DISP:${assetId}`;
}

export function cancelEventKey(assetId: string): string {
  return `CANCEL:${assetId}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Abschreibungsplan je Anlagegut
// ---------------------------------------------------------------------------------------------------------------------

export interface AssetPlanFacts {
  method: AssetMethod;
  source: AssetSource;
  costCents: number;
  acquisitionDate: Date;
  usefulLifeMonths: number | null;
  openingBookValueCents: number | null;
  openingRemainingMonths: number | null;
  /** Altbestand: Übernahmetag (Buchungstag der Eröffnung); sonst null. */
  openingDate: Date | null;
  poolYear: number | null;
  /** Nachträgliche Minderung der Anschaffungskosten je Jahr der Buchung (Skonto), nur Güter aus einer Buchungszeile. */
  costChanges?: readonly { year: number; cents: number }[];
  /** Gebuchte (aktive) AfA je Jahr und Abgang; nur mit `costChanges` von Belang. */
  bookedByYear?: ReadonlyMap<number, number>;
  disposal?: { year: number; amountCents: number } | null;
}

/**
 * Abschreibungsbasis und Beginn: Altbestand = Restbuchwert ab Übernahmetag (die echten Anschaffungskosten und das echte
 * Anschaffungsdatum bleiben Stammdaten des Verzeichnisses), sonst Anschaffungskosten ab Anschaffungstag.
 */
export function assetBasis(a: AssetPlanFacts): { basisCents: number; startDate: Date } {
  if (a.source === "OPENING") {
    if (a.openingBookValueCents === null || a.openingDate === null) throw new AccountingError("ASSET_STATE");
    return { basisCents: a.openingBookValueCents, startDate: a.openingDate };
  }
  return { basisCents: a.costCents, startDate: a.acquisitionDate };
}

export function acquisitionMonth(d: Date): YearMonth {
  const p = berlinParts(d);
  return { year: p.year, month: p.month };
}

/**
 * Zeitplan nach Monaten für linear, Altbestand und GWG (GWG = ein Monat, voll im Anschaffungsmonat). Sammelposten haben
 * keinen Monatsplan (Fünftel je Jahr) -> null.
 */
export function monthlySchedule(a: AssetPlanFacts): DepreciationSchedule | null {
  if (a.method === "POOL") return null;
  const start = acquisitionMonth(a.acquisitionDate);
  if (a.method === "GWG") return linearSchedule({ costCents: a.costCents, startMonth: start, usefulLifeMonths: 1 });
  if (a.source === "OPENING") {
    if (a.openingRemainingMonths === null) throw new AccountingError("ASSET_STATE");
    const { basisCents, startDate } = assetBasis(a);
    return openingSchedule({ bookValueCents: basisCents, startMonth: acquisitionMonth(startDate), remainingMonths: a.openingRemainingMonths });
  }
  if (a.usefulLifeMonths === null) throw new AccountingError("ASSET_STATE");
  return linearSchedule({ costCents: a.costCents, startMonth: start, usefulLifeMonths: a.usefulLifeMonths });
}

/** Plan eines Jahres nach Änderung der Anschaffungskosten. */
export interface PlanStep extends YearAmount {
  /** Zu verteilender Rest zu Jahresbeginn nach den Änderungen des Jahres. */
  restCents: number;
  /** AfA vom Jahresanfang bis einschließlich Monat 1 bis 12 (Abgang). */
  throughMonth: (month: number) => number;
}

/**
 * Plan mit nachträglichen Änderungen: Eine Minderung wirkt im Jahr ihrer Buchung, als wäre sie zu dessen Beginn (bzw. bei der
 * Anschaffung) eingetreten; der Rest verteilt sich auf die übrigen Monate (Sammelposten: übrige Jahre). Weicht die gebuchte
 * AfA eines Jahres vom Plan ab (Skonto erst nach dem Lauf gebucht), verteilt sich der Unterschied ebenso ab dem Folgejahr. Ist
 * nichts mehr zu verteilen, gleicht das Jahr die Abweichung in einem Betrag aus (negativ = zu viel abgeschrieben).
 */
export function planSteps(a: AssetPlanFacts): PlanStep[] {
  const pool = a.method === "POOL";
  const schedule = pool ? null : monthlySchedule(a);
  const start = schedule?.start ?? { year: a.poolYear ?? acquisitionMonth(a.acquisitionDate).year, month: 1 };
  const months = schedule?.months ?? POOL_YEARS * 12;
  const startIdx = start.year * 12 + start.month - 1;
  const endIdx = startIdx + months - 1;
  const changes = a.costChanges ?? [];
  const disposal = pool ? null : (a.disposal ?? null);
  const lastYear = Math.max(Math.floor(endIdx / 12), ...changes.map((c) => c.year), ...(a.bookedByYear?.keys() ?? []));
  let rest = schedule?.basisCents ?? a.costCents;
  let seg: { basis: number; startIdx: number; months: number } | null = null;
  const out: PlanStep[] = [];
  for (let year = start.year; year <= lastYear || rest !== 0; year++) {
    const change = changes.filter((c) => (year === start.year ? c.year <= year : c.year === year)).reduce((s, c) => s + c.cents, 0);
    rest -= change;
    const from = Math.max(startIdx, year * 12);
    if (seg === null || change !== 0) seg = { basis: rest, startIdx: from, months: endIdx - from + 1 };
    const s = seg;
    const atOnce = s.months <= 0 || s.basis <= 0;
    const through = (idx: number): number => mulDivRoundHalfUp(s.basis, Math.min(s.months, Math.max(0, idx - s.startIdx + 1)), s.months);
    const throughMonth = (month: number): number => (atOnce ? s.basis : through(year * 12 + month - 1) - through(from - 1));
    // Ab dem Abgang gibt es nichts mehr zu verteilen: AfA des Abgangsjahres = Rest ohne den gebuchten Restbuchwert.
    const gone = disposal !== null && year >= disposal.year;
    const goneCents = disposal !== null && year === disposal.year ? disposal.amountCents : 0;
    const planned = gone ? rest - goneCents : throughMonth(12);
    out.push({ year, amountCents: planned, restCents: rest, throughMonth });
    const used = a.bookedByYear?.get(year) ?? planned;
    rest -= used + goneCents;
    if (used !== planned || atOnce || gone) seg = { basis: rest, startIdx: (year + 1) * 12, months: gone ? 0 : endIdx - (year + 1) * 12 + 1 };
  }
  return out;
}

/** Geplante AfA je Jahr (ohne Abgang): linear/Altbestand/GWG aus dem Monatsplan, Sammelposten je Gut in Fünfteln ab Poolyear. */
export function plannedYears(a: AssetPlanFacts): YearAmount[] {
  if ((a.costChanges ?? []).length > 0) return planSteps(a).map(({ year, amountCents }) => ({ year, amountCents }));
  if (a.method === "POOL") return poolAssetSchedule(a.costCents, a.poolYear ?? acquisitionMonth(a.acquisitionDate).year);
  return monthlySchedule(a)?.years ?? [];
}

// ---------------------------------------------------------------------------------------------------------------------
// Buchungsentwürfe
// ---------------------------------------------------------------------------------------------------------------------

export const ASSET_OPENING_REASON = "Eröffnungsbuchung Altbestand Anlagegut";

export interface AssetRef {
  number: number;
  method: AssetMethod;
  group: AssetGroup;
  /** Anlagekonto des Guts (Kontonummer). */
  accountNumber: number;
}

export interface DepreciationPlanInput {
  asset: AssetRef;
  /** Id des Anlageereignisses (Herkunfts-Id). */
  eventId: string;
  year: number;
  amountCents: number;
  /** Buchungstag (Berliner Mitternacht). */
  day: Date;
  chart: AccountingChart;
  accounts: readonly AssetLedgerAccount[];
}

function requireEventId(id: string): string {
  const v = typeof id === "string" ? id.trim() : "";
  if (v.length === 0) throw new AccountingError("ORIGIN_MISSING");
  return v;
}

function checkAmount(amountCents: number, min: number): void {
  if (!Number.isSafeInteger(amountCents) || amountCents === 0 || amountCents < min) throw new AccountingError("AMOUNT_INVALID");
}

/** AfA-Buchung: D AfA-Konto / C Anlagekonto; negativer Betrag (Berichtigung nach Skonto) mit getauschten Seiten. */
export function planDepreciation(input: DepreciationPlanInput): JournalEntryDraft {
  checkAmount(input.amountCents, -MAX_JOURNAL_CENTS);
  const debit = resolveAssetAccount(depreciationPurpose(input.asset.method, input.asset.group), input.chart, input.accounts);
  const credit = assetAccountNumber(input.asset.accountNumber, input.accounts);
  return {
    origin: "ASSET",
    originId: requireEventId(input.eventId),
    documentDate: input.day,
    bookingDate: input.day,
    text: journalText(`Abschreibung ${input.year} Anlagegut Nr. ${input.asset.number}`),
    lines: [
      { accountNumber: input.amountCents > 0 ? debit : credit, side: "D", amountCents: Math.abs(input.amountCents) },
      { accountNumber: input.amountCents > 0 ? credit : debit, side: "C", amountCents: Math.abs(input.amountCents) },
    ],
  };
}

export interface DisposalPlanInput {
  asset: AssetRef;
  eventId: string;
  bookValueCents: number;
  day: Date;
  chart: AccountingChart;
  accounts: readonly AssetLedgerAccount[];
}

/** Restbuchwert beim Abgang: D Anlagenabgang (Buchverlust) / C Anlagekonto; Restbuchwert 0 -> null (keine Buchung). */
export function planDisposal(input: DisposalPlanInput): JournalEntryDraft | null {
  if (!Number.isSafeInteger(input.bookValueCents) || input.bookValueCents < 0) throw new AccountingError("AMOUNT_INVALID");
  if (input.bookValueCents === 0) return null;
  const debit = resolveAssetAccount("DISPOSAL_LOSS", input.chart, input.accounts);
  const credit = assetAccountNumber(input.asset.accountNumber, input.accounts);
  return {
    origin: "ASSET",
    originId: requireEventId(input.eventId),
    documentDate: input.day,
    bookingDate: input.day,
    text: journalText(`Restbuchwert Abgang Anlagegut Nr. ${input.asset.number}`),
    lines: [
      { accountNumber: debit, side: "D", amountCents: input.bookValueCents },
      { accountNumber: credit, side: "C", amountCents: input.bookValueCents },
    ],
  };
}

export interface OpeningPlanInput {
  assetId: string;
  assetNumber: number;
  /** Anlagekonto (Kontonummer). */
  accountNumber: number;
  bookValueCents: number;
  day: Date;
  accounts: readonly AssetLedgerAccount[];
}

/** Idempotenz-Schlüssel der Eröffnungsbuchung (Herkunftsschlüssel `IMPORT:asset-opening:<id>`). */
export function openingKey(assetId: string): string {
  return `asset-opening:${assetId}`;
}

/** Eröffnung Altbestand: D Anlagekonto / C Saldenvorträge (Systemkonto OPENING), Herkunft IMPORT. */
export function planOpening(input: OpeningPlanInput): JournalEntryDraft {
  checkAmount(input.bookValueCents, 1);
  const debit = assetAccountNumber(input.accountNumber, input.accounts);
  const opening = input.accounts.find((a) => a.systemKey === "OPENING");
  if (!opening) throw new AccountingError("ACCOUNT_UNKNOWN");
  if (opening.archived) throw new AccountingError("ACCOUNT_ARCHIVED");
  return {
    origin: "IMPORT",
    originId: null,
    documentDate: input.day,
    bookingDate: input.day,
    text: journalText(`Eröffnung Anlagegut Nr. ${input.assetNumber}`),
    reason: ASSET_OPENING_REASON,
    idempotencyKey: openingKey(input.assetId),
    lines: [
      { accountNumber: debit, side: "D", amountCents: input.bookValueCents },
      { accountNumber: opening.number, side: "C", amountCents: input.bookValueCents },
    ],
  };
}

/** ISO-Tag (YYYY-MM-DD) -> Berliner Mitternacht; ungültiger Kalendertag -> VALIDATION. */
export function assetDay(iso: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) throw new AccountingError("VALIDATION");
  const probe = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (probe.toISOString().slice(0, 10) !== iso) throw new AccountingError("VALIDATION");
  return berlinMidnight(Number(m[1]), Number(m[2]), Number(m[3]));
}

// ---------------------------------------------------------------------------------------------------------------------
// Hinweis „Anlagegut anlegen“ (Bank/Kasse)
// ---------------------------------------------------------------------------------------------------------------------

export const ASSET_HINT_TEXT = "Anlagegut anlegen";

export interface AssetHint {
  code: "ASSET_CREATE";
  text: string;
  /** Buchungszeilen, aus denen ein Anlagegut angelegt werden kann. */
  lineIds: string[];
}

export function assetHint(lineIds: readonly string[]): AssetHint | null {
  return lineIds.length === 0 ? null : { code: "ASSET_CREATE", text: ASSET_HINT_TEXT, lineIds: [...lineIds] };
}
