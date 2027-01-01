/**
 * Basiszinssatz-Historie (Phase 14a, Task 2) — § 288 Abs. 1 Satz 2 BGB: der
 * Basiszinssatz aendert sich zum 1. Januar und 1. Juli eines jeden Jahres. Diese
 * Tabelle ersetzt DunningSettings.baseInterestRateBp/-baseRateValidFrom als Quelle der
 * Verzugszinsberechnung (Task 3) — die alten Spalten bleiben bestehen (nichts
 * Destruktives), werden aber von keiner Berechnung mehr gelesen.
 *
 * `listBaseRates`/`upsertBaseRate`/`deleteBaseRate` sind die CRUD-Operationen fuer die
 * Verwaltung (REST/MCP/UI, Task 4); jede Aenderung steht im Aenderungsprotokoll.
 *
 * `loadBaseRates` ist der Lesepfad fuer die Zinsberechnung selbst: er heilt fehlende
 * Historien selbst (eine Organisation ohne einen einzigen Eintrag bekaeme sonst nie
 * einen Satz zum Rechnen) — Quelle des einmaligen Backfill-Werts ist die bestehende
 * DunningSettings-Zeile, oder, falls auch die fehlt (Organisation ganz ohne
 * Mahnwesen-Zeile), der Systemdefault 127 bp (DEFAULT_DUNNING_SETTINGS).
 *
 * `rateForDate` ist rein (kein DB-Zugriff) und wird von src/lib/dunning.ts (Task 3,
 * segmentierte Zinsrechnung) sowie von loadBaseRates-Aufrufern verwendet.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { baseInterestRateInputSchema, type BaseInterestRateInput } from "@/schemas";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { DEFAULT_DUNNING_SETTINGS } from "@/domain/dunning/settings";
import { berlinParts } from "@/lib/berlin-time";
import { recordChanges, recordedChange, recordedTx } from "@/domain/audit/record";

type Db = PrismaClient | Prisma.TransactionClient;

// Keine Zinsluecke vor dem ersten gepflegten Datum (siehe rateForDate) — derselbe Wert,
// den die Migration fuer Bestandszeilen ohne baseRateValidFrom verwendet hat.
const EPOCH = new Date("1970-01-01T00:00:00.000Z");

export interface BaseRateEntry {
  validFrom: Date;
  rateBp: number;
}

/** Alle Basiszinssaetze einer Organisation, aufsteigend nach validFrom. */
export async function listBaseRates(orgId: string) {
  return dbInternal.baseInterestRate.findMany({
    where: { orgId },
    orderBy: { validFrom: "asc" },
    select: { id: true, validFrom: true, rateBp: true, source: true, createdAt: true, updatedAt: true },
  });
}

/**
 * Legt einen Basiszinssatz an oder ueberschreibt den bestehenden Eintrag mit
 * demselben `validFrom` (Unique auf (orgId, validFrom)) — ein zweiter Eintrag zum
 * gleichen Stichtag waere fachlich unsinnig (welcher Satz gilt dann?) und wuerde sonst
 * den Unique-Constraint verletzen statt die Korrektur eines Tippfehlers zu erlauben.
 *
 * Aufrufer mit einem zweiten, davon abhaengigen Schreibvorgang (`saveDunningSettings`)
 * nehmen `upsertBaseRateWithinTx`, damit beide atomar sind.
 */
export function upsertBaseRate(orgId: string, rawInput: unknown, actor: string = "system") {
  return recordedTx(orgId, (tx) => upsertBaseRateWithinTx(tx, orgId, rawInput, actor));
}

/** Wie `upsertBaseRate`, in der Transaktion des Aufrufers. */
export async function upsertBaseRateWithinTx(tx: Prisma.TransactionClient, orgId: string, rawInput: unknown, actor: string) {
  const input: BaseInterestRateInput = baseInterestRateInputSchema.parse(rawInput);
  const validFrom = new Date(input.validFrom);
  return recordChanges(tx, { orgId, actor }, { table: "BASE_INTEREST_RATE", where: { orgId, validFrom } }, () => tx.baseInterestRate.upsert({
    where: { orgId_validFrom: { orgId, validFrom } },
    create: { orgId, validFrom, rateBp: input.rateBp, source: input.source ?? null },
    update: { rateBp: input.rateBp, source: input.source ?? null },
    select: { id: true, validFrom: true, rateBp: true, source: true, createdAt: true, updatedAt: true },
  }));
}

/**
 * Loescht einen Basiszinssatz — nicht, wenn er der letzte verbleibende Eintrag der
 * Organisation ist (ValidationError, 400): die Verzugszinsberechnung darf nie ohne
 * Satz dastehen (rateForDate erwartet mindestens einen Eintrag).
 */
export async function deleteBaseRate(orgId: string, id: string, actor: string = "system"): Promise<void> {
  const existing = await dbInternal.baseInterestRate.findFirst({ where: { id, orgId }, select: { id: true } });
  if (!existing) throw new NotFoundError("Basiszinssatz nicht gefunden.");
  const count = await dbInternal.baseInterestRate.count({ where: { orgId } });
  if (count <= 1) {
    throw new ValidationError(
      "Der letzte verbleibende Basiszinssatz kann nicht gelöscht werden — für die Verzugszinsberechnung ist mindestens ein Eintrag erforderlich.",
    );
  }
  await recordedChange({ orgId, actor }, { table: "BASE_INTEREST_RATE", where: { id, orgId } }, (tx) => tx.baseInterestRate.delete({ where: { id } }));
}

/**
 * Lesepfad fuer die Zinsberechnung: liefert die Basiszinssatz-Historie einer
 * Organisation, aufsteigend nach validFrom, und heilt eine fehlende Historie selbst
 * (idempotenter Upsert gegen den Unique-Index, kollisionssicher bei Nebenlaeufigkeit).
 * Quelle des einmaligen Werts: die bestehende DunningSettings-Zeile (Bestandswert),
 * sonst der Systemdefault 127 bp fuer Organisationen ganz ohne Mahnwesen-Zeile.
 */
export async function loadBaseRates(db: Db, orgId: string): Promise<BaseRateEntry[]> {
  const existing = await db.baseInterestRate.findMany({
    where: { orgId },
    orderBy: { validFrom: "asc" },
    select: { validFrom: true, rateBp: true },
  });
  if (existing.length > 0) return existing;

  const settings = await db.dunningSettings.findUnique({
    where: { orgId },
    select: { baseInterestRateBp: true, baseRateValidFrom: true },
  });
  const rateBp = settings?.baseInterestRateBp ?? DEFAULT_DUNNING_SETTINGS.baseInterestRateBp;
  const validFrom = settings?.baseRateValidFrom ?? EPOCH;

  const created = await db.baseInterestRate.upsert({
    where: { orgId_validFrom: { orgId, validFrom } },
    // Hotfix (A9, Tiefenanalyse UI/Ausgabe/Bedienung): "source" ist das Quellenfeld des
    // Basiszinssatzes auf der Oberflaeche (Beispiel daneben: "Deutsche Bundesbank") und
    // damit § 288 BGB-relevant — ein Entwicklervermerk ("Selbstheilung Phase 14a") gehoert
    // dort nicht hin. Neutraler deutscher Text statt Implementierungsdetail.
    create: { orgId, validFrom, rateBp, source: "Übernommen aus den Mahnwesen-Einstellungen" },
    update: {},
    select: { validFrom: true, rateBp: true },
  });
  return [created];
}

/**
 * Der fuer `date` gueltige Basiszinssatz: der Eintrag mit dem groessten
 * `validFrom <= date`; existiert keiner (date liegt vor dem ersten Eintrag), der
 * aelteste Eintrag — es wird nie ohne Satz gerechnet. `rates` muss mindestens einen
 * Eintrag enthalten (garantiert durch loadBaseRates); ein leeres Array ist ein
 * Programmierfehler des Aufrufers, keine fachliche Eingabe, daher ValidationError.
 */
export function rateForDate<T extends BaseRateEntry>(rates: readonly T[], date: Date): T {
  if (rates.length === 0) {
    throw new ValidationError("Keine Basiszinssätze vorhanden — Verzugszins kann nicht berechnet werden.");
  }
  const sorted = [...rates].sort((a, b) => a.validFrom.getTime() - b.validFrom.getTime());
  let candidate = sorted[0];
  for (const entry of sorted) {
    if (entry.validFrom.getTime() <= date.getTime()) {
      candidate = entry;
    } else {
      break;
    }
  }
  return candidate;
}

/**
 * Von der Deutschen Bundesbank bekannt gegebene Saetze (§ 247 Abs. 2 BGB), nur als Vorschlag im Hinweis auf einen
 * fehlenden Satz: gerechnet wird allein mit der gepflegten Historie. Der Satz zum 01.01.2027 ist an der Pressemitteilung
 * vom 22.12.2026 geprueft (https://www.bundesbank.de/de/presse/pressemitteilungen/bekanntgabe-des-basiszinssatzes-zum-1-januar-2027-anpassung-auf-2-02--1019710,
 * abgerufen 2026-12-30; sie nennt 1,52 % als bisherigen Satz, bekannt gegeben am 30.06.2026).
 */
const PUBLISHED_BASE_RATES: Readonly<Record<string, { rateBp: number; announced: string }>> = {
  "2026-07-01": { rateBp: 152, announced: "30.06.2026" },
  "2027-01-01": { rateBp: 202, announced: "22.12.2026" },
};

/** Satzteil zum bekannt gegebenen Satz eines Halbjahres, z. B. fuer Hinweise; "" ohne hinterlegten Satz. */
export function publishedBaseRateHint(validFrom: Date): string {
  const p = PUBLISHED_BASE_RATES[validFrom.toISOString().slice(0, 10)];
  return p === undefined ? "" : ` Die Deutsche Bundesbank hat ${(p.rateBp / 100).toFixed(2).replace(".", ",")} % bekannt gegeben (${p.announced}).`;
}

export interface MissingBaseRateHalfYear {
  /** Halbjahresbeginn (1.1./1.7.) als UTC-Mitternacht des Kalendertags, wie `validFrom`. */
  validFrom: Date;
  /** z. B. "1. Halbjahr 2311". */
  label: string;
}

/**
 * Fehlt fuer das laufende Halbjahr (Berliner Kalender, § 288 Abs. 1 Satz 2 BGB) ein Eintrag mit
 * genau dem Halbjahresbeginn als `validFrom`? Dann liefert die Funktion dieses Halbjahr, sonst
 * `null`. Rein; die Berechnung selbst rechnet bei fehlendem Eintrag unveraendert mit dem letzten
 * Satz weiter (`rateForDate`).
 */
export function missingBaseRateHalfYear(rates: readonly BaseRateEntry[], now: Date): MissingBaseRateHalfYear | null {
  const { year, month } = berlinParts(now);
  const half = month <= 6 ? 1 : 2;
  const validFrom = new Date(Date.UTC(year, half === 1 ? 0 : 6, 1));
  if (rates.some((r) => r.validFrom.getTime() === validFrom.getTime())) return null;
  return { validFrom, label: `${half}. Halbjahr ${year}` };
}
