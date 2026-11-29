/**
 * Fixture fuer Buchhaltungstests: Firma mit Kontenrahmen SKR03, Konten, Kategorien, Geschaeftsjahren und (optional)
 * eingeschalteter Buchhaltung, aufgebaut ueber die echten Dienste (Einrichtung, DATEV-Bestaetigung, Einschalten).
 * Fiktive Daten, kein Netz.
 */
import { dbInternal } from "@/lib/db";
import { berlinYear } from "@/lib/berlin-time";
import { confirmDatevMapping, saveDatevSettings } from "@/domain/export/datev/settings";
import { completeAccountingSetup, previewAccountingSetup } from "@/domain/accounting/setup";
import { setAccountingEnabled } from "@/domain/accounting/settings";
import type { AccountingChart, AccountingTaxation } from "@/schemas/accounting";

export interface AccountingTestOrg {
  orgId: string;
  year: number;
  /** Einrichtungsdatum (Tag `JJJJ-MM-TT`). */
  start: string;
  /** Zeitpunkt, der der Einrichtung zugrunde lag (Mitte des Jahres `year`). */
  now: Date;
}

export interface SetupAccountingOrgOptions {
  year: number;
  taxation?: AccountingTaxation;
  /** Standard: 01.01. des Jahres. Liegt der Start spaeter im Jahr, ist das Jahr PARTIAL. */
  start?: string;
  chart?: AccountingChart;
  enabled?: boolean;
  name?: string;
  /** Eroeffnungswerte (Geldkonten) zum Beginn. */
  openingBalances?: { accountNumber: number; cents: number; side: "D" | "C" }[];
}

/** Legt eine Firma an und richtet die Buchhaltung ein; fehlende Pflichtkonten werden mit Platzhalterbezeichnung ergaenzt. */
export async function setupAccountingOrg(opts: SetupAccountingOrgOptions): Promise<AccountingTestOrg> {
  const { year } = opts;
  const taxation = opts.taxation ?? "SOLL";
  const start = opts.start ?? `${year}-01-01`;
  const chart = opts.chart ?? "SKR03";
  const now = new Date(Date.UTC(year, 5, 1, 8, 0, 0));
  const org = await dbInternal.organization.create({
    data: { legalName: opts.name ?? `Buchhaltung ${year}`, addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" },
    select: { id: true },
  });
  const startYear = Number(start.slice(0, 4));
  const years = [];
  for (let y = startYear; y <= Math.max(startYear, berlinYear(now)); y++) {
    years.push({ year: y, taxation, completeness: "COMPLETE" as const });
  }
  const input = {
    chart,
    bookkeepingStart: start,
    years,
    vatPeriod: "QUARTER" as const,
    permanentExtension: false,
    creditorMode: "COLLECTIVE" as const,
    missingAccounts: [] as { systemKey?: string; number: number; name: string; kind?: "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE" | "TAX" | "PRIVATE" | "MONEY" }[],
    openingBalances: opts.openingBalances ?? [],
  };
  const preview = await previewAccountingSetup(org.id, input, { now });
  let next = 90_000_000;
  for (const g of preview.gaps.system) input.missingAccounts.push({ systemKey: g.systemKey, number: next++, name: g.name });
  for (const g of preview.gaps.datev) input.missingAccounts.push({ number: g.number, name: `Konto ${g.number}`, kind: g.kind });
  await completeAccountingSetup(org.id, input, "test", { now });
  if (opts.enabled) {
    await saveDatevSettings(org.id, { consultantNumber: 1001, clientNumber: 1 }, "test");
    await confirmDatevMapping(org.id, "Zuordnung geprüft", "test");
    await setAccountingEnabled(org.id, true, "test", { env: { ACCOUNTING_ENABLE: "1" }, now });
  }
  return { orgId: org.id, year, start, now };
}
