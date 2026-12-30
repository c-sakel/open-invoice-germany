/**
 * Liest einen DATEV-Stapel aus dem Journal so, wie DATEV ihn bucht: Automatikkonten und Steuerschluessel ergeben eigene
 * Steuerbetraege. Bewusst unabhaengig vom Erzeuger (eigene kleine Kontentabellen SKR03/SKR04), damit die Kontensummen gegenpruefen.
 */
import { dbInternal } from "@/lib/db";
import { getDatevExport, readDatevExportFile } from "@/domain/export/datev/run";
import { parseExtf, unzipBuffer } from "./datev-fixtures";

type Effect = { rate: number; tax: number; reverse?: number };
const VST19 = { rate: 19, tax: 1576 };
const VST7 = { rate: 7, tax: 1571 };
const UST19 = { rate: 19, tax: 1776 };
const UST7 = { rate: 7, tax: 1771 };
const NONE = { rate: 0, tax: 0 };
/** Automatikkonten der Tests (SKR03). */
const AUTOMATIC: Record<number, Effect> = {
  8400: UST19, 8300: UST7, 1718: UST19, 1711: UST7, 3400: VST19, 3300: VST7, 8910: UST19, 8915: UST7, 8921: UST19, 8922: UST19, 8925: UST19, 8932: UST7, 8820: UST19, 8736: UST19, 8731: UST7, 8120: NONE, 8125: NONE, 8336: NONE, 8337: NONE,
};
/** Dieselben Konten im SKR04. */
const AUTOMATIC_04: Record<number, Effect> = {
  4400: { rate: 19, tax: 3806 }, 3272: { rate: 19, tax: 3806 }, 4736: { rate: 19, tax: 3806 }, 4620: { rate: 19, tax: 3806 }, 4645: { rate: 19, tax: 3806 }, 4646: { rate: 19, tax: 3806 }, 4660: { rate: 19, tax: 3806 }, 4845: { rate: 19, tax: 3806 },
  4300: { rate: 7, tax: 3801 }, 3260: { rate: 7, tax: 3801 }, 4731: { rate: 7, tax: 3801 }, 4650: { rate: 7, tax: 3801 },
  5400: { rate: 19, tax: 1406 }, 5736: { rate: 19, tax: 1406 }, 5300: { rate: 7, tax: 1401 }, 5731: { rate: 7, tax: 1401 },
  4120: NONE, 4125: NONE, 4336: NONE, 4337: NONE,
};
const KEYS_04: Record<string, Effect> = {
  "0009": { rate: 19, tax: 1406 }, "0008": { rate: 7, tax: 1401 }, "0003": { rate: 19, tax: 3806 }, "0002": { rate: 7, tax: 3801 },
  "0019": { rate: 19, tax: 1404, reverse: 3804 }, "0506": { rate: 19, tax: 1407, reverse: 3837 }, "0511": { rate: 19, tax: 1407, reverse: 3837 },
};
const KEYS: Record<string, Effect> = {
  "0009": VST19, "0008": VST7, "0003": UST19, "0002": UST7,
  "0019": { rate: 19, tax: 1574, reverse: 1774 }, "0506": { rate: 19, tax: 1577, reverse: 1787 }, "0511": { rate: 19, tax: 1577, reverse: 1787 },
};

export interface BatchRow {
  cents: number;
  side: string;
  account: number;
  counter: number;
  bu: string;
  day: string;
  number: string;
  text: string;
  cells: string[];
}

export const unquote = (s: string): string => (s.startsWith('"') ? s.slice(1, -1).replace(/""/g, '"') : s);

export function batchRowsOf(buf: Buffer): BatchRow[] {
  return parseExtf(buf).rows.map((c) => ({
    cents: Number(c[0].replace(",", "")), side: unquote(c[1]), account: Number(c[6]), counter: Number(c[7]), bu: unquote(c[8]), day: c[9], number: unquote(c[10]), text: unquote(c[13]), cells: c,
  }));
}

/** Saldo (Soll minus Haben) je Sachkonto, Personenkonten auf Forderungen bzw. Verbindlichkeiten verdichtet. */
export function datevBalances(rows: readonly BatchRow[], chart: "SKR03" | "SKR04" = "SKR03"): Map<number, number> {
  const [automatic, keys, receivable, payable] = chart === "SKR03" ? [AUTOMATIC, KEYS, 1400, 1600] : [AUTOMATIC_04, KEYS_04, 1200, 3300];
  const out = new Map<number, number>();
  const add = (n: number, cents: number): void => {
    const key = n >= 70000 ? payable : n >= 10000 ? receivable : n;
    out.set(key, (out.get(key) ?? 0) + cents);
  };
  for (const r of rows) {
    const debit = r.side === "S" ? r.cents : -r.cents;
    const auto = automatic[r.counter];
    if (automatic[r.account]) throw new Error(`Automatikkonto ${r.account} im Feld Konto`);
    if (r.bu !== "" && r.bu !== "0040" && auto) throw new Error(`Steuerschlüssel ${r.bu} auf Automatikkonto ${r.counter}`);
    if (r.bu === "0040" && !auto) throw new Error(`Schlüssel 40 auf ${r.counter} ohne Automatik`);
    const effect = r.bu === "0040" ? undefined : r.bu !== "" ? keys[r.bu] : auto;
    if (r.bu !== "" && r.bu !== "0040" && !effect) throw new Error(`Unbekannter Schlüssel ${r.bu}`);
    add(r.account, debit);
    if (!effect || effect.rate === 0) add(r.counter, -debit);
    else if (effect.reverse !== undefined) {
      const tax = Math.sign(debit) * Math.round((Math.abs(debit) * effect.rate) / 100);
      add(r.counter, -debit);
      add(effect.tax, -tax);
      add(effect.reverse, tax);
    } else {
      const tax = Math.sign(debit) * Math.round((Math.abs(debit) * effect.rate) / (100 + effect.rate));
      add(r.counter, -(debit - tax));
      add(effect.tax, -tax);
    }
  }
  for (const [k, v] of out) if (v === 0) out.delete(k);
  return out;
}

/** Saldo je Sachkonto im Journal fuer bestimmte Buchungen. */
export async function journalBalances(orgId: string, entryIds: readonly string[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  for (const l of await dbInternal.journalLine.findMany({ where: { orgId, entryId: { in: [...entryIds] } }, select: { accountNumber: true, side: true, amountCents: true } })) {
    out.set(l.accountNumber, (out.get(l.accountNumber) ?? 0) + (l.side === "D" ? l.amountCents : -l.amountCents));
  }
  for (const [k, v] of out) if (v === 0) out.delete(k);
  return out;
}

/** Dateien eines Laufs. */
export async function batchFiles(orgId: string, exportId: string): Promise<Map<string, Buffer>> {
  const view = await getDatevExport(orgId, exportId);
  const zip = unzipBuffer((await readDatevExportFile(orgId, exportId)).bytes);
  try {
    const out = new Map(zip.names.map((n) => [n, zip.read(n)]));
    if (zip.names.length !== view.files.length) throw new Error("Dateiliste weicht ab");
    return out;
  } finally {
    zip.cleanup();
  }
}

export const exportedEntryIds = async (orgId: string, exportId: string): Promise<string[]> =>
  (await dbInternal.journalExportItem.findMany({ where: { orgId, datevExportId: exportId, kind: "JOURNAL" }, select: { journalEntryId: true } })).map((i) => i.journalEntryId);
