/**
 * Seed der Buchhaltung: Konten und Kategorien aus dem Kontenrahmen anlegen. Nur fehlende Zeilen werden angelegt,
 * vorhandene nie ueberschrieben (Bezeichnungen, Archivierung und Kategorien bleiben Sache des Bedieners).
 * Konten ohne belegte Nummer im Rahmen werden nie geraten: der Assistent fragt sie ab (`missingAccounts`).
 */
import type { Prisma } from "@/generated/prisma/client";
import type { AccountingChart, CategoryDirection, LedgerKind } from "@/schemas/accounting";
import { categoryRows, chartRows, type ChartRow } from "./chart";
import { isSystemKey } from "./chart/system-keys";
import { AccountingError } from "./errors";

/**
 * Kontenarten, an die eine Kategorie der Richtung gebunden werden darf. Ein eigenes Konto gleicher Nummer, aber anderer
 * Art (z. B. Aufwandskonto auf der Nummer eines Erlöskontos) bleibt unberührt, die Kategorie dann ohne Konto
 * (der Assistent fragt nach). Nie raten.
 */
const CATEGORY_ACCOUNT_KINDS: Readonly<Record<CategoryDirection, readonly LedgerKind[]>> = {
  INCOME: ["REVENUE"],
  EXPENSE: ["EXPENSE"],
  ASSET: ["ASSET"],
  WITHDRAWAL: ["REVENUE"],
  PRIVATE: ["PRIVATE"],
  TRANSFER: ["MONEY"],
  TAX: ["TAX", "EXPENSE"],
};

/** Systemkonten ohne Nummer im Rahmen, die nur bei Bedarf gebraucht werden: fehlen sie, blockiert die Buchung der betroffenen Vorgaenge. */
export const OPTIONAL_SYSTEM_KEYS: readonly string[] = ["VAT_OUT_IGE_7", "INPUT_VAT_IGE_7"];

/** Systemkonten fuer Umsatzsteuer, die erst bei Zahlung faellig wird (nur Ist-Versteuerung). */
export const NOT_DUE_SYSTEM_KEYS: readonly string[] = ["VAT_OUT_NOT_DUE_19", "VAT_OUT_NOT_DUE_7"];

export interface MissingAccountInput {
  systemKey?: string;
  number: number;
  name: string;
  kind?: LedgerKind;
}

export interface SeedResult {
  accountsCreated: number;
  categoriesCreated: number;
}

/** Vorlagenzeilen ohne Nummer, die zwingend genannt werden muessen (ohne optionale; Nicht-faellig-Konten nur bei Ist-Jahr). */
export function requiredUnnumberedRows(rows: readonly ChartRow[], hasIstYear: boolean): ChartRow[] {
  return rows.filter(
    (r) =>
      r.number === null &&
      r.systemKey !== undefined &&
      !OPTIONAL_SYSTEM_KEYS.includes(r.systemKey) &&
      (hasIstYear || !NOT_DUE_SYSTEM_KEYS.includes(r.systemKey)),
  );
}

function boundAccountId(direction: CategoryDirection, number: number | null, byNumber: ReadonlyMap<number, { id: string; kind: string }>): string | null {
  if (number === null) return null;
  const account = byNumber.get(number);
  if (account === undefined) return null;
  return CATEGORY_ACCOUNT_KINDS[direction].some((k) => k === account.kind) ? account.id : null;
}

/**
 * Legt fehlende Konten (Vorlage + `missingAccounts`) und Kategorien an. Reihenfolge: Vorlagenkonten, genannte Konten,
 * Kategorien (Kontenaufloesung ueber die Nummer). Gibt die Zahl neu angelegter Zeilen zurueck.
 */
export async function seedAccountsAndCategories(
  tx: Prisma.TransactionClient,
  orgId: string,
  chart: AccountingChart,
  missing: readonly MissingAccountInput[],
  rows: readonly ChartRow[] = chartRows(chart),
): Promise<SeedResult> {
  const existing = await tx.ledgerAccount.findMany({ where: { orgId }, select: { number: true, systemKey: true } });
  const numbers = new Set(existing.map((a) => a.number));
  const keys = new Set(existing.flatMap((a) => (a.systemKey ? [a.systemKey] : [])));
  const pending: Prisma.LedgerAccountCreateManyInput[] = [];

  const queue = (a: { number: number; name: string; kind: LedgerKind; systemKey?: string; euerKey?: string; defaultTaxCode?: string }) => {
    pending.push({
      orgId,
      number: a.number,
      name: a.name,
      kind: a.kind,
      systemKey: a.systemKey ?? null,
      euerKey: a.euerKey ?? null,
      defaultTaxCode: a.defaultTaxCode ?? null,
      system: a.systemKey !== undefined,
    });
    numbers.add(a.number);
    if (a.systemKey) keys.add(a.systemKey);
  };

  for (const r of rows) {
    if (r.number === null) continue;
    if (numbers.has(r.number)) continue;
    if (r.systemKey !== undefined && keys.has(r.systemKey)) continue; // Schluessel bereits mit anderer Nummer belegt
    queue({ number: r.number, name: r.name, kind: r.kind, systemKey: r.systemKey, euerKey: r.euerKey, defaultTaxCode: r.defaultTaxCode });
  }

  for (const m of missing) {
    if (m.systemKey === undefined && numbers.has(m.number)) continue; // vorhanden (auch aus Vorlage): nie ueberschreiben
    let kind = m.kind;
    let euerKey: string | undefined;
    let defaultTaxCode: string | undefined;
    if (m.systemKey !== undefined) {
      if (!isSystemKey(m.systemKey)) throw new AccountingError("VALIDATION");
      if (keys.has(m.systemKey)) continue; // Schluessel bereits vergeben: Luecke ist tatsaechlich geschlossen
      if (numbers.has(m.number)) throw new AccountingError("VALIDATION"); // Nummer gehoert einem anderen Konto
      const row = rows.find((r) => r.systemKey === m.systemKey);
      if (!row) throw new AccountingError("VALIDATION");
      kind = kind ?? row.kind;
      euerKey = row.euerKey;
      defaultTaxCode = row.defaultTaxCode;
    }
    if (kind === undefined) throw new AccountingError("VALIDATION");
    queue({ number: m.number, name: m.name, kind, systemKey: m.systemKey, euerKey, defaultTaxCode });
  }
  if (pending.length > 0) await tx.ledgerAccount.createMany({ data: pending });
  const accountsCreated = pending.length;

  const accounts = await tx.ledgerAccount.findMany({ where: { orgId }, select: { id: true, number: true, kind: true } });
  const accountByNumber = new Map(accounts.map((a) => [a.number, a]));
  const haveCategories = new Set((await tx.bookingCategory.findMany({ where: { orgId }, select: { key: true } })).map((c) => c.key));
  const toCreate = categoryRows(chart).filter((c) => !haveCategories.has(c.key));
  if (toCreate.length > 0) {
    await tx.bookingCategory.createMany({
      data: toCreate.map((c) => ({
        orgId,
        key: c.key,
        name: c.name,
        direction: c.direction,
        ledgerAccountId: boundAccountId(c.direction, c.accountNumber, accountByNumber),
        defaultTaxCode: c.defaultTaxCode,
        deductibleBasisPoints: c.deductibleBasisPoints,
        receiptRequired: c.receiptRequired,
        recurring: c.recurring,
        system: true,
      })),
    });
  }
  return { accountsCreated, categoriesCreated: toCreate.length };
}
