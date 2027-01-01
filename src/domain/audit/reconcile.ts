/**
 * Abstimmung im Pruefer-Export: Rechnungen und Zahlungen gegen das Journal, Soll gegen Haben, Nummern gegen Luecken. Jede
 * Abweichung wird mit Beleg, Betrag und Grund benannt; verschwiegen wird nichts. Nur Lesen, seitenweise.
 */
import { dbInternal } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { formatCentsDe, type CsvValue } from "./export-csv";
import { incomingInPackage, type Window } from "./export-format";
import type { TableDef } from "./tables/define";

export const RECONCILE_TABLE: TableDef = {
  file: "abstimmung.csv",
  name: "Abstimmung",
  description: "Abgleich des Pakets in sich: erwarteter und gefundener Betrag (oder Anzahl) je Pruefung; Zeilen mit bezug nennen den einzelnen Beleg einer Abweichung und den Grund; ergebnis OK, ERKLAERT (Grund bekannt) oder PRUEFEN",
  key: 1,
  columns: [
    { name: "nr", type: "int" }, { name: "pruefung", type: "text" }, { name: "bezug", type: "text" }, { name: "erwartet", type: "amount" }, { name: "gefunden", type: "amount" }, { name: "differenz", type: "amount" },
    { name: "anzahl_erwartet", type: "int" }, { name: "anzahl_gefunden", type: "int" }, { name: "ergebnis", type: "text" }, { name: "erklaerung", type: "text" },
  ],
};

type Verdict = "OK" | "ERKLAERT" | "PRUEFEN";

export interface ReconcileSummary {
  explained: number;
  open: number;
}

export interface ReconcileInput {
  orgId: string;
  window: Window;
  withJournal: boolean;
  /** Archivierte Dateien, die im Paket fehlen mussten (Anhaenge), mit Grund. */
  missingFiles: readonly { file: string; reason: string }[];
  balances: readonly { year: number; debitCents: number; creditCents: number }[];
  add: (values: CsvValue[]) => Promise<void>;
}

const PAGE = 400;

/** Grund, warum ein Beleg (noch) keine Buchung hat. */
function missingReason(date: Date, start: Date | null, task: { status: string; reasonText: string | null; resolution: string | null; resolutionNote: string | null } | undefined): { verdict: Verdict; text: string } {
  if (start !== null && date.getTime() < start.getTime()) return { verdict: "ERKLAERT", text: "Liegt vor dem Beginn der Buchfuehrung in diesem Programm, deshalb keine Buchung" };
  if (task?.status === "SKIPPED") return { verdict: "ERKLAERT", text: `Ohne Buchung: ${task.reasonText ?? "nichts zu buchen"}` };
  if (task?.resolution === "DISMISSED") return { verdict: "ERKLAERT", text: `Von Hand ohne Buchung erledigt: ${task.resolutionNote ?? "ohne Angabe"}` };
  if (task?.status === "BLOCKED" || task?.status === "PENDING") return { verdict: "PRUEFEN", text: `Noch nicht gebucht: ${task.reasonText ?? "wartet auf die Buchung"}` };
  return { verdict: "PRUEFEN", text: "Keine Buchung gefunden" };
}

export async function writeReconciliation(input: ReconcileInput): Promise<ReconcileSummary> {
  const { orgId, window } = input;
  const summary: ReconcileSummary = { explained: 0, open: 0 };
  let nr = 0;
  const row = async (check: string, ref: string | null, money: [expected: number, found: number] | null, count: [expected: number, found: number] | null, verdict: Verdict, text: string | null) => {
    nr++;
    if (verdict === "PRUEFEN") summary.open++;
    if (verdict === "ERKLAERT") summary.explained++;
    await input.add([
      nr, check, ref, money ? formatCentsDe(money[0]) : null, money ? formatCentsDe(money[1]) : null, money ? formatCentsDe(money[1] - money[0]) : null, count?.[0] ?? null, count?.[1] ?? null, verdict, text,
    ]);
  };

  const invoiceWhere = { orgId, status: { not: "DRAFT" }, number: { not: null }, issueDate: window };
  const files = await dbInternal.archivedDocument.count({ where: { invoice: invoiceWhere, kind: { in: ["PDF", "UBL"] } } });
  const invoiceCount = await dbInternal.invoice.count({ where: invoiceWhere });
  await row("Rechnungen: je eine PDF- und XML-Datei im Ordner belege", null, null, [invoiceCount * 2, files], files === invoiceCount * 2 ? "OK" : "PRUEFEN", null);
  for (const m of input.missingFiles) await row("Datei nicht im Paket", m.file, null, [1, 0], "PRUEFEN", m.reason);

  if (!input.withJournal) {
    await row("Rechnungen gegen Journal", null, null, null, "ERKLAERT", "In diesem Programm wird kein Journal gefuehrt, ein Abgleich ist nicht moeglich");
    return summary;
  }

  const settings = await dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { bookkeepingStart: true } });
  const start = settings?.bookkeepingStart ?? null;
  const taxAccounts = new Set((await dbInternal.ledgerAccount.findMany({ where: { orgId, kind: "TAX" }, select: { number: true } })).map((a) => a.number));
  const tasksOf = async (origin: string, ids: string[]) =>
    new Map((await dbInternal.postingTask.findMany({ where: { orgId, origin, originId: { in: ids } }, select: { originId: true, status: true, reasonText: true, resolution: true, resolutionNote: true, journalEntryId: true } })).map((t) => [t.originId, t]));
  const lines = { select: { side: true, amountCents: true, accountNumber: true, customerId: true, taxCode: true } } as const;
  /** Buchungen zu Belegen: automatische (Herkunft) und von Hand geloeste (Verweis der Aufgabe). */
  const entriesOf = async (origin: string, ids: string[], manual: string[]) => {
    const rows = await dbInternal.journalEntry.findMany({ where: { orgId, OR: [{ origin, originId: { in: ids } }, { id: { in: manual } }] }, select: { id: true, origin: true, originId: true, reversesEntryId: true, lines } });
    return rows;
  };
  /** Forderung einer Buchung: Zeilen mit Kunde, Soll positiv. */
  const receivable = (ls: { side: string; amountCents: number; customerId: string | null }[]): number => ls.reduce((s, l) => s + (l.customerId === null ? 0 : l.side === "D" ? l.amountCents : -l.amountCents), 0);
  const tax = (ls: { side: string; amountCents: number; accountNumber: number; taxCode: string | null }[]): number =>
    ls.reduce((s, l) => s + (l.taxCode !== null && taxAccounts.has(l.accountNumber) ? (l.side === "C" ? l.amountCents : -l.amountCents) : 0), 0);

  // Rechnungen: Forderung und Umsatzsteuer.
  const sum = { gross: 0, booked: 0, tax: 0, bookedTax: 0, count: 0, withEntry: 0 };
  let cursor: string | undefined;
  for (;;) {
    const page = await dbInternal.invoice.findMany({
      where: invoiceWhere,
      orderBy: { id: "asc" },
      take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, number: true, issueDate: true, currency: true, netTotalEurCents: true, taxTotalEurCents: true, taxTotalCents: true, grossTotalCents: true, prepaidCents: true, finalDeductions: { select: { taxCents: true } } },
    });
    if (page.length === 0) break;
    cursor = page[page.length - 1].id;
    const ids = page.map((i) => i.id);
    const tasks = await tasksOf("INVOICE", ids);
    const manual = new Map([...tasks.values()].flatMap((t) => (t.journalEntryId !== null ? [[t.journalEntryId, t.originId] as const] : [])));
    const found = new Map<string, { gross: number; tax: number }>();
    for (const e of await entriesOf("INVOICE", ids, [...manual.keys()])) {
      const key = e.origin === "INVOICE" && e.originId !== null ? e.originId : manual.get(e.id);
      if (key === undefined) continue;
      const f = found.get(key) ?? { gross: 0, tax: 0 };
      f.gross += receivable(e.lines);
      f.tax += tax(e.lines);
      found.set(key, f);
    }
    for (const i of page) {
      const foreign = i.currency !== "EUR" && i.netTotalEurCents !== null && i.taxTotalEurCents !== null;
      const gross = (foreign ? i.netTotalEurCents! + i.taxTotalEurCents! : i.grossTotalCents) - i.prepaidCents;
      const taxCents = (foreign ? i.taxTotalEurCents! : i.taxTotalCents) - i.finalDeductions.reduce((s, x) => s + x.taxCents, 0);
      const f = found.get(i.id);
      sum.count++;
      sum.gross += gross;
      sum.tax += taxCents;
      if (f === undefined) {
        const r = missingReason(i.issueDate, start, tasks.get(i.id));
        if (gross === 0 && taxCents === 0) continue;
        await row("Rechnung ohne Buchung", i.number, [gross, 0], null, r.verdict, r.text);
        continue;
      }
      sum.withEntry++;
      sum.booked += f.gross;
      sum.bookedTax += f.tax;
      if (f.gross !== gross) await row("Rechnung: Betrag gegen Forderung im Journal", i.number, [gross, f.gross], null, "PRUEFEN", manual.size > 0 && tasks.get(i.id)?.resolution ? "Von Hand gebucht, Betrag weicht ab" : foreign ? "Fremdwaehrung, Abweichung aus der Umrechnung moeglich" : "Betrag weicht ab");
      if (f.tax !== taxCents) await row("Rechnung: Umsatzsteuer gegen Steuerkonten im Journal", i.number, [taxCents, f.tax], null, "PRUEFEN", tasks.get(i.id)?.resolution ? "Von Hand gebucht, Steuer weicht ab" : "Steuer weicht ab");
    }
    if (page.length < PAGE) break;
  }
  await row("Rechnungen: Summe brutto in Euro gegen Forderungen im Journal", null, [sum.gross, sum.booked], [sum.count, sum.withEntry], sum.gross === sum.booked ? "OK" : "ERKLAERT", sum.gross === sum.booked ? null : "Abweichung ist die Summe der einzeln genannten Belege");
  await row("Rechnungen: Summe Umsatzsteuer gegen Steuerkonten im Journal", null, [sum.tax, sum.bookedTax], null, sum.tax === sum.bookedTax ? "OK" : "ERKLAERT", sum.tax === sum.bookedTax ? null : "Abweichung ist die Summe der einzeln genannten Belege");

  // Zahlungen zu Rechnungen; Skonto steckt in der Buchung der Zahlung, zu der es gehoert.
  const pay = { paid: 0, booked: 0, count: 0, withEntry: 0 };
  let payCursor: string | undefined;
  for (;;) {
    const page = await dbInternal.payment.findMany({
      where: { paidAt: window, skontoForPaymentId: null, invoice: { orgId, status: { not: "DRAFT" } } },
      orderBy: { id: "asc" },
      take: PAGE,
      ...(payCursor ? { cursor: { id: payCursor }, skip: 1 } : {}),
      select: { id: true, amountCents: true, paidAt: true, reversesPaymentId: true, invoice: { select: { number: true, currency: true } } },
    });
    if (page.length === 0) break;
    payCursor = page[page.length - 1].id;
    const ids = page.map((p) => p.id);
    const skonto = new Map<string, number>();
    for (const s of await dbInternal.payment.findMany({ where: { skontoForPaymentId: { in: ids } }, select: { skontoForPaymentId: true, amountCents: true } })) skonto.set(s.skontoForPaymentId!, (skonto.get(s.skontoForPaymentId!) ?? 0) + s.amountCents);
    const tasks = await tasksOf("PAYMENT", ids);
    const manual = new Map([...tasks.values()].flatMap((t) => (t.journalEntryId !== null ? [[t.journalEntryId, t.originId] as const] : [])));
    const found = new Map<string, number>();
    for (const e of await entriesOf("PAYMENT", ids, [...manual.keys()])) {
      const key = e.origin === "PAYMENT" && e.originId !== null ? e.originId : manual.get(e.id);
      if (key !== undefined) found.set(key, (found.get(key) ?? 0) - receivable(e.lines));
    }
    for (const p of page) {
      const expected = p.amountCents + (skonto.get(p.id) ?? 0);
      pay.count++;
      pay.paid += expected;
      const f = found.get(p.id);
      const ref = `${p.invoice.number} / ${p.id}`;
      if (f === undefined) {
        const r = missingReason(p.paidAt, start, tasks.get(p.id));
        await row("Zahlung ohne Buchung", ref, [expected, 0], null, r.verdict, r.text);
        continue;
      }
      pay.withEntry++;
      pay.booked += f;
      if (f !== expected) {
        const explained = p.invoice.currency !== "EUR" || p.reversesPaymentId !== null;
        await row("Zahlung: Betrag gegen Ausgleich der Forderung im Journal", ref, [expected, f], null, explained ? "ERKLAERT" : "PRUEFEN", p.invoice.currency !== "EUR" ? `Zahlung in ${p.invoice.currency}, Journal in Euro` : p.reversesPaymentId !== null ? "Ruecknahme einschliesslich des gewaehrten Skontos" : "Betrag weicht ab");
      }
    }
    if (page.length < PAGE) break;
  }
  await row("Zahlungen zu Rechnungen gegen Ausgleich der Forderungen im Journal", null, [pay.paid, pay.booked], [pay.count, pay.withEntry], pay.paid === pay.booked ? "OK" : "ERKLAERT", pay.paid === pay.booked ? null : "Abweichung ist die Summe der einzeln genannten Zahlungen");

  // Journal in sich: Soll gegen Haben und lueckenlose Nummern je Geschaeftsjahr.
  for (const b of input.balances) {
    await row(`Journal ${b.year}: Summe Soll gegen Summe Haben`, null, [b.debitCents, b.creditCents], null, b.debitCents === b.creditCents ? "OK" : "PRUEFEN", null);
    const seq = await dbInternal.journalEntry.aggregate({ where: { orgId, fiscalYear: b.year }, _count: { _all: true }, _max: { seq: true } });
    const last = seq._max.seq ?? 0;
    await row(`Journal ${b.year}: fortlaufende Nummern ohne Luecke`, null, null, [last, seq._count._all], last === seq._count._all ? "OK" : "PRUEFEN", null);
  }

  // Eingangsbelege: gebucht oder nicht.
  const incoming = incomingInPackage(orgId, window);
  const [all, booked, rejected] = await Promise.all([
    dbInternal.incomingInvoice.count({ where: incoming }),
    dbInternal.incomingInvoice.count({ where: { ...incoming, bookedEntryId: { not: null } } }),
    dbInternal.incomingInvoice.count({ where: { orgId, receivedAt: window, bookedEntryId: null, OR: [{ status: "REJECTED" }, { duplicateOfId: { not: null } }, { receivedAt: { lt: start ?? berlinMidnight(1970, 1, 1) } }] } }),
  ]);
  await row("Eingangsbelege des Zeitraums mit Buchung", null, null, [all, booked], all === booked ? "OK" : all === booked + rejected ? "ERKLAERT" : "PRUEFEN", all === booked ? null : `${all - booked} ohne Buchung, davon ${rejected} abgelehnt, doppelt oder vor Beginn der Buchfuehrung; die uebrigen stehen in eingangsrechnungen.csv ohne Zeile in kontierung.csv`);
  return summary;
}
