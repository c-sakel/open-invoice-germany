/**
 * Journal-Export eines Geschäftsjahres für die Kanzlei: ZIP mit Buchungssätzen (Soll an Haben), Journalzeilen, Summen- und
 * Saldenliste, Kontenplan und Erläuterung. Rein lesend und vollständig (alle Buchungen samt Gegenbuchungen des Jahres).
 *
 * Bewusst ein neutrales CSV-Format und kein DATEV-Buchungsstapel: Netto und Steuer stehen in getrennten Buchungssätzen, das
 * Journal kennt die Steuer schon. Beim Einlesen in ein Programm mit Automatikkonten muss die Automatik aufgehoben werden,
 * sonst rechnet es die Steuer ein zweites Mal. Welcher Schlüssel das tut, legt die Kanzlei fest (nie geraten); der Hinweis
 * steht in der LIESMICH. Der DATEV-Stapel (`accounting/datev`) bleibt davon unberührt.
 */
import { readTransaction } from "@/lib/db-read";
import { incomeRefs } from "@/domain/income/refs";
import { Writable } from "node:stream";
import type { Prisma } from "@/generated/prisma/client";
import { berlinDateKey } from "@/lib/berlin-time";
import { ZipWriter } from "@/lib/zip/writer";
import { col, csvTable, CSV_BOM } from "@/domain/export/csv-writer";
import { AccountingError } from "../errors";
import { accountBalancesWithinTx, type BalanceReport } from "./balances";
import { REPORT_TX_OPTIONS } from "./common";
import { isoDayDe } from "./csv";

type Tx = Prisma.TransactionClient;

const PAGE = 1000;
/** Obergrenze wie beim Prüferexport. */
export const JOURNAL_EXPORT_MAX_ENTRIES = 200_000;

export interface ExportLine {
  lineNo: number;
  accountNumber: number;
  side: string;
  amountCents: number;
  taxCode: string | null;
  vatKz: string | null;
  vatBaseCents: number | null;
  categoryKey: string | null;
  euerKey: string | null;
  text: string | null;
}

export interface PostingPair {
  debitAccount: number;
  creditAccount: number;
  amountCents: number;
  taxCode: string | null;
  vatKz: string | null;
}

/**
 * Zerlegt eine ausgeglichene Buchung in Buchungssätze „Soll an Haben“: zuerst Steuer und Vorsteuer desselben Schlüssels mit
 * gleichem Betrag (§ 13b, innergemeinschaftlicher Erwerb), dann der Rest in Zeilenreihenfolge. Je Konto und Seite bleiben die
 * Summen je Cent gleich. Nicht ausgeglichene Zeilen sind ein Datenfehler und werfen.
 */
export function toPostingPairs(lines: readonly ExportLine[]): PostingPair[] {
  const open = lines.map((l) => ({ ...l, rest: l.amountCents }));
  const out: PostingPair[] = [];
  const pair = (d: (typeof open)[number], c: (typeof open)[number], amountCents: number): void => {
    d.rest -= amountCents;
    c.rest -= amountCents;
    out.push({ debitAccount: d.accountNumber, creditAccount: c.accountNumber, amountCents, taxCode: d.taxCode ?? c.taxCode, vatKz: [d.vatKz, c.vatKz].filter((v) => v !== null).join("/") || null });
  };
  const debits = open.filter((l) => l.side === "D");
  const credits = open.filter((l) => l.side === "C");
  for (const d of debits) {
    if (d.taxCode === null || d.vatKz === null) continue;
    const c = credits.find((x) => x.rest === d.rest && x.rest > 0 && x.taxCode === d.taxCode && x.vatKz !== null);
    if (c) pair(d, c, d.rest);
  }
  let i = 0;
  let j = 0;
  while (true) {
    while (i < debits.length && debits[i].rest === 0) i++;
    while (j < credits.length && credits[j].rest === 0) j++;
    if (i >= debits.length || j >= credits.length) break;
    pair(debits[i], credits[j], Math.min(debits[i].rest, credits[j].rest));
  }
  if (i < debits.length || j < credits.length) throw new AccountingError("UNBALANCED");
  return out;
}

const ENTRY_SELECT = {
  id: true, seq: true, documentDate: true, bookingDate: true, text: true, origin: true, reason: true, contentSha256: true,
  reversesEntry: { select: { seq: true, fiscalYear: true } },
  lines: {
    orderBy: { lineNo: "asc" },
    select: { lineNo: true, accountNumber: true, side: true, amountCents: true, taxCode: true, vatKz: true, vatBaseCents: true, categoryKey: true, euerKey: true, text: true },
  },
} as const;

type ExportEntry = Prisma.JournalEntryGetPayload<{ select: typeof ENTRY_SELECT }>;

/** Belegnummern der Rechnungen und Eingangsbelege je Buchung (Herkunft INVOICE, PAYMENT, INCOMING, …), soweit vorhanden. */
async function documentNumbers(tx: Tx, orgId: string, year: number): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const booked = await tx.incomingInvoice.findMany({ where: { orgId, bookedEntry: { fiscalYear: year } }, select: { bookedEntryId: true, number: true } });
  for (const b of booked) if (b.bookedEntryId !== null && b.number !== null) out.set(b.bookedEntryId, b.number);
  const entries = await tx.journalEntry.findMany({ where: { orgId, fiscalYear: year, origin: { in: ["INVOICE", "PAYMENT", "TAX_TRANSFER", "INCOME", "INCOME_PAYMENT"] }, originId: { not: null } }, select: { id: true, originId: true } });
  const ids = [...new Set(entries.flatMap((e) => (e.originId === null ? [] : [e.originId])))];
  const numbers = new Map<string, string>();
  for (let i = 0; i < ids.length; i += PAGE) {
    const part = ids.slice(i, i + PAGE);
    for (const inv of await tx.invoice.findMany({ where: { orgId, id: { in: part } }, select: { id: true, number: true } })) if (inv.number !== null) numbers.set(inv.id, inv.number);
    for (const p of await tx.payment.findMany({ where: { id: { in: part }, invoice: { orgId } }, select: { id: true, invoice: { select: { number: true } } } })) if (p.invoice.number !== null) numbers.set(p.id, p.invoice.number);
  }
  for (const [id, r] of await incomeRefs(tx, orgId, ids)) if (r.number !== null) numbers.set(id, r.number);
  for (const e of entries) {
    const n = e.originId === null ? undefined : numbers.get(e.originId);
    if (n !== undefined) out.set(e.id, n);
  }
  return out;
}

const readme = (r: BalanceReport, entryCount: number, now: Date): string =>
  [
    `Journal-Export ${r.year}`,
    r.header.disclaimer,
    ...(r.header.partialWarning !== null ? [r.header.partialWarning] : []),
    `Erstellt am ${isoDayDe(berlinDateKey(now))}, ${entryCount} Buchungen.`,
    "",
    "buchungssaetze.csv     Soll an Haben mit Betrag, je Buchung eine oder mehrere Zeilen",
    "journalzeilen.csv      Zeilen des Journals mit Steuerschlüssel, Kennzahl und Bemessungsgrundlage",
    "summen-und-salden.csv  Vortrag, Soll, Haben und Saldo je Konto",
    "kontenplan.csv         Konten der Firma",
    "",
    "Netto und Steuer stehen in getrennten Buchungssätzen. Beim Einlesen in ein Programm mit Automatikkonten",
    "(zum Beispiel DATEV) muss die Automatik für diese Buchungen aufgehoben werden, sonst wird die Steuer",
    "ein zweites Mal gerechnet.",
    "Wurden Buchungen schon mit dem DATEV-Export oder dem DATEV-Stapel übergeben, dürfen sie nicht noch einmal",
    "eingelesen werden. Die Spalte „Schon per DATEV-Export übergeben“ kennzeichnet sie.",
    "",
    "Dateien: UTF-8, Semikolon, Dezimalkomma. Beträge in Euro.",
    "",
  ].join("\r\n");

async function zipOf(files: readonly { name: string; data: string }[], modified: Date): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const out = new Writable({
    write(chunk: Buffer, _enc, cb) {
      chunks.push(chunk);
      cb();
    },
  });
  const zip = new ZipWriter(out, modified);
  for (const f of files) await zip.addFile(f.name, Buffer.from(f.data, "utf8"));
  await zip.finish();
  return Buffer.concat(chunks);
}

/** ZIP des Jahres. Fehler: FISCAL_YEAR_MISSING, UNBALANCED (Datenfehler), VALIDATION (zu viele Buchungen). */
export async function buildJournalExport(orgId: string, year: number, now: Date = new Date()): Promise<{ bytes: Buffer; filename: string; entryCount: number }> {
  const { entries, balances, accounts, numbers, handedOver } = await readTransaction(async (tx) => {
    const report = await accountBalancesWithinTx(tx, orgId, year);
    const where = { orgId, fiscalYear: year } as const;
    if ((await tx.journalEntry.count({ where })) > JOURNAL_EXPORT_MAX_ENTRIES) throw new AccountingError("VALIDATION");
    const rows: ExportEntry[] = [];
    let after = 0;
    while (true) {
      const page = await tx.journalEntry.findMany({ where: { ...where, seq: { gt: after } }, orderBy: { seq: "asc" }, take: PAGE, select: ENTRY_SELECT });
      rows.push(...page);
      if (page.length < PAGE) break;
      after = page[page.length - 1].seq;
    }
    // Storno einer mit dem bisherigen Export uebergebenen Buchung: wie die Buchung selbst.
    const exported = await tx.journalEntry.findMany({ where: { ...where, OR: [{ exportItems: { some: {} } }, { reversesEntry: { is: { exportItems: { some: { kind: "LEGACY" } } } } }] }, select: { id: true } });
    return {
      entries: rows,
      balances: report,
      accounts: await tx.ledgerAccount.findMany({ where: { orgId }, orderBy: { number: "asc" }, select: { number: true, name: true, kind: true, defaultTaxCode: true, archived: true } }),
      numbers: await documentNumbers(tx, orgId, year),
      handedOver: new Set(exported.map((e) => e.id)),
    };
  }, REPORT_TX_OPTIONS);

  const pairs = entries.flatMap((e) => toPostingPairs(e.lines).map((p) => ({ e, p })));
  // Gegenprobe: die Buchungssätze ergeben je Cent die Summen der Saldenliste.
  if (pairs.reduce((s, x) => s + x.p.amountCents, 0) !== balances.totals.debitCents || balances.totals.debitCents !== balances.totals.creditCents) throw new AccountingError("UNBALANCED");
  const reverses = (e: ExportEntry): string | null => (e.reversesEntry === null ? null : `${e.reversesEntry.seq}/${e.reversesEntry.fiscalYear}`);

  const files = [
    { name: "LIESMICH.txt", data: `${CSV_BOM}${readme(balances, entries.length, now)}` },
    {
      name: "buchungssaetze.csv",
      data:
        CSV_BOM +
        csvTable<(typeof pairs)[number]>(
          [
            col("Nr", "text", (r) => `${r.e.seq}/${year}`),
            col("Buchungsdatum", "berlinDate", (r) => r.e.bookingDate),
            col("Belegdatum", "berlinDate", (r) => r.e.documentDate),
            col("Belegnummer", "text", (r) => numbers.get(r.e.id) ?? null),
            col("Soll", "int", (r) => r.p.debitAccount),
            col("Haben", "int", (r) => r.p.creditAccount),
            col("Betrag", "cents", (r) => r.p.amountCents),
            col("Steuerschlüssel", "text", (r) => r.p.taxCode),
            col("Kennzahl", "text", (r) => r.p.vatKz),
            col("Text", "text", (r) => r.e.text),
            col("Storno von", "text", (r) => reverses(r.e)),
            col("Schon per DATEV-Export übergeben", "bool", (r) => handedOver.has(r.e.id)),
          ],
          pairs,
        ),
    },
    {
      name: "journalzeilen.csv",
      data:
        CSV_BOM +
        csvTable<{ e: ExportEntry; l: ExportLine }>(
          [
            col("Nr", "text", (r) => `${r.e.seq}/${year}`),
            col("Zeile", "int", (r) => r.l.lineNo),
            col("Buchungsdatum", "berlinDate", (r) => r.e.bookingDate),
            col("Konto", "int", (r) => r.l.accountNumber),
            col("Seite", "text", (r) => (r.l.side === "D" ? "Soll" : "Haben")),
            col("Betrag", "cents", (r) => r.l.amountCents),
            col("Steuerschlüssel", "text", (r) => r.l.taxCode),
            col("Kennzahl", "text", (r) => r.l.vatKz),
            col("Bemessungsgrundlage", "cents", (r) => r.l.vatBaseCents),
            col("Kategorie", "text", (r) => r.l.categoryKey),
            col("EÜR-Schlüssel", "text", (r) => r.l.euerKey),
            col("Text", "text", (r) => r.l.text ?? r.e.text),
            col("Herkunft", "text", (r) => r.e.origin),
            col("Grund", "text", (r) => r.e.reason),
            col("Prüfsumme der Buchung", "text", (r) => r.e.contentSha256),
          ],
          entries.flatMap((e) => e.lines.map((l) => ({ e, l }))),
        ),
    },
    { name: "summen-und-salden.csv", data: CSV_BOM + balancesCsv(balances) },
    {
      name: "kontenplan.csv",
      data:
        CSV_BOM +
        csvTable<(typeof accounts)[number]>(
          [
            col("Konto", "int", (a) => a.number),
            col("Bezeichnung", "text", (a) => a.name),
            col("Art", "text", (a) => a.kind),
            col("Steuerschlüssel", "text", (a) => a.defaultTaxCode),
            col("Archiviert", "bool", (a) => a.archived),
          ],
          accounts,
        ),
    },
  ];
  return { bytes: await zipOf(files, now), filename: `journal-export-${year}.zip`, entryCount: entries.length };
}

/** Summen- und Saldenliste als CSV (Soll positiv, Haben negativ), mit Summenzeile. */
export function balancesCsv(r: BalanceReport): string {
  type Row = { konto: number | null; name: string; opening: number | null; debit: number; credit: number; balance: number | null };
  const rows: Row[] = [
    ...r.rows.map((x) => ({ konto: x.accountNumber, name: x.name, opening: x.openingCents, debit: x.debitCents, credit: x.creditCents, balance: x.balanceCents })),
    { konto: null, name: `Summe ${r.year}`, opening: null, debit: r.totals.debitCents, credit: r.totals.creditCents, balance: null },
  ];
  return csvTable<Row>(
    [
      col("Konto", "int", (x) => x.konto),
      col("Bezeichnung", "text", (x) => x.name),
      col("Vortrag", "cents", (x) => x.opening),
      col("Soll", "cents", (x) => x.debit),
      col("Haben", "cents", (x) => x.credit),
      col("Saldo", "cents", (x) => x.balance),
    ],
    rows,
  );
}
