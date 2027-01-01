/**
 * Ursprungsbeleg je Journalbuchung fuer den Pruefer-Export: die Nummer, unter der der Beleg beim Aussteller gefuehrt wird, nicht
 * die interne Id. Dazu Art, Datei im Paket, Belegwaehrung und Kurs. Jede Buchung bekommt eine Belegnummer; hat sie keinen
 * eigenen Beleg (Handbuchung, Import), ist die Buchung selbst der Beleg und traegt ihre eigene Nummer.
 */
import { dbInternal } from "@/lib/db";
import { effectiveHeader, INCOMING_EXPORT_SELECT, type IncomingExportRow } from "@/domain/incoming/export-rows";
import { incomeRefs } from "@/domain/income/refs";
import { formatBerlinDayDe } from "./export-format";
import { parseArchiveJson, statementName } from "./statements";

export interface EntryDocument {
  kind: string;
  number: string;
  /** Gleiche Kennung = derselbe Vorgang (Rechnung, Zahlung und Storno gehoeren zusammen). */
  process: string;
  file: string | null;
  currency: string | null;
  amountCents: number | null;
  rateMicros: number | null;
  rateDate: Date | null;
}

export interface EntryHead {
  id: string;
  fiscalYear: number;
  seq: number;
  origin: string;
  originId: string | null;
}

/** Dateien im Paket je Beleg-Id (Rechnung: PDF, Eingangsbeleg und Einnahme: Original). */
export type PackageFiles = ReadonlyMap<string, string>;

const INVOICE = { id: true, number: true, currency: true, grossTotalCents: true, fxRateMicros: true, fxOverrideMicros: true, fxRateDate: true } as const;
/** Kopfdaten eines Eingangsbelegs wie in eingangsrechnungen.csv: von Hand erfasste Angaben fuellen, was in der Datei fehlt. */
const INCOMING = INCOMING_EXPORT_SELECT;

export async function entryDocuments(orgId: string, entries: readonly EntryHead[], files: PackageFiles): Promise<Map<string, EntryDocument>> {
  const ids = (...origins: string[]): string[] => [...new Set(entries.flatMap((e) => (e.originId !== null && origins.includes(e.origin) ? [e.originId] : [])))];
  const byOrigin = new Map<string, EntryDocument>();

  type InvoiceRow = { id: string; number: string | null; currency: string; grossTotalCents: number; fxRateMicros: number | null; fxOverrideMicros: number | null; fxRateDate: Date | null };
  const invoice = (i: InvoiceRow, kind: string): EntryDocument => ({
    kind, number: i.number ?? i.id, process: `RECHNUNG-${i.number ?? i.id}`, file: files.get(i.id) ?? null, currency: i.currency, amountCents: i.grossTotalCents, rateMicros: i.fxOverrideMicros ?? i.fxRateMicros, rateDate: i.fxRateDate,
  });
  const incoming = (i: IncomingExportRow, kind: string): EntryDocument => {
    const head = effectiveHeader(i);
    return { kind, number: head.number ?? i.id, process: `EINGANG-${i.id}`, file: files.get(i.id) ?? null, currency: i.fxCurrency ?? head.currency, amountCents: head.grossCents, rateMicros: i.fxRateMicros, rateDate: i.fxRateDate };
  };
  const plain = (kind: string, number: string, process: string, file: string | null = null): EntryDocument => ({ kind, number, process, file, currency: null, amountCents: null, rateMicros: null, rateDate: null });

  const [invoices, payments, incomings, incomingPayments, assets, bank, cash] = await Promise.all([
    dbInternal.invoice.findMany({ where: { orgId, id: { in: ids("INVOICE", "TAX_TRANSFER") } }, select: INVOICE }),
    dbInternal.payment.findMany({ where: { id: { in: ids("PAYMENT", "TAX_TRANSFER") }, invoice: { orgId } }, select: { id: true, invoice: { select: INVOICE } } }),
    dbInternal.incomingInvoice.findMany({ where: { orgId, id: { in: ids("INCOMING") } }, select: INCOMING }),
    dbInternal.incomingPayment.findMany({ where: { orgId, id: { in: ids("INCOMING_PAYMENT") } }, select: { id: true, incomingInvoice: { select: INCOMING } } }),
    dbInternal.assetEvent.findMany({ where: { orgId, id: { in: ids("ASSET") } }, select: { id: true, asset: { select: { number: true } } } }),
    dbInternal.bankAssignment.findMany({
      where: { orgId, id: { in: ids("BANK") } },
      select: {
        id: true, transactionId: true, incomingInvoice: { select: INCOMING }, incomeId: true,
        transaction: { select: { acctSvcrRef: true, endToEndId: true, bookingDate: true, import: { select: { statementId: true, seqNo: true, archiveJson: true } } } },
      },
    }),
    dbInternal.cashEntry.findMany({ where: { orgId, journalEntryId: { in: entries.filter((e) => e.origin === "CASH").map((e) => e.id) } }, select: { journalEntryId: true, seq: true, cashBook: { select: { name: true } } } }),
  ]);
  for (const i of invoices) byOrigin.set(i.id, invoice(i, "Ausgangsrechnung"));
  for (const p of payments) byOrigin.set(p.id, invoice(p.invoice, "Zahlung zu Ausgangsrechnung"));
  for (const i of incomings) byOrigin.set(i.id, incoming(i, "Eingangsbeleg"));
  for (const p of incomingPayments) byOrigin.set(p.id, incoming(p.incomingInvoice, "Zahlung zu Eingangsbeleg"));
  for (const a of assets) byOrigin.set(a.id, plain("Anlagegut", `Anlage ${a.asset.number}`, `ANLAGE-${a.asset.number}`));

  const incomeIds = entries.flatMap((e) => (e.originId !== null && ["INCOME", "INCOME_PAYMENT", "TAX_TRANSFER"].includes(e.origin) && !byOrigin.has(e.originId) ? [e.originId] : []));
  const bankIncomes = bank.flatMap((b) => b.incomeId ?? []);
  const incomes = await incomeRefs(dbInternal, orgId, [...incomeIds, ...bankIncomes]);
  const income = (key: string): EntryDocument | null => {
    const r = incomes.get(key);
    return r === undefined ? null : { ...plain(r.origin === "INCOME" ? "Einnahme" : "Zahlung zu Einnahme", r.number ?? r.id, `EINNAHME-${r.id}`, files.get(r.id) ?? null), currency: "EUR", amountCents: r.amountCents };
  };
  for (const id of incomeIds) {
    const doc = income(id);
    if (doc !== null) byOrigin.set(id, doc);
  }
  for (const b of bank) {
    const own = b.incomingInvoice !== null ? incoming(b.incomingInvoice, "Zahlung zu Eingangsbeleg") : b.incomeId !== null ? income(b.incomeId) : null;
    const t = b.transaction;
    byOrigin.set(b.id, own ?? plain("Kontoauszug", t.import.statementId ?? t.import.seqNo ?? t.acctSvcrRef ?? t.endToEndId ?? `Umsatz ${formatBerlinDayDe(t.bookingDate)}`, `BANKUMSATZ-${b.transactionId}`, parseArchiveJson(t.import.archiveJson).map((f) => statementName(f.sha256))[0] ?? null));
  }
  const byEntry = new Map(cash.map((c) => [c.journalEntryId, plain("Kassenbuch", `${c.cashBook.name} ${c.seq}`, `KASSE-${c.cashBook.name}-${c.seq}`)]));

  return new Map(
    entries.map((e) => {
      const own = `${e.fiscalYear}-${e.seq}`;
      return [e.id, byEntry.get(e.id) ?? (e.originId === null ? undefined : byOrigin.get(e.originId)) ?? plain(e.origin === "MANUAL" ? "Handbuchung" : e.origin === "IMPORT" ? "Import" : "Buchung ohne eigenen Beleg", own, `BUCHUNG-${own}`)];
    }),
  );
}
