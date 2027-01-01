/**
 * Abstimmung: Warum hat die EÜR ein anderes Ergebnis als BWA und GuV? Rein lesend, für ein ganzes Geschäftsjahr.
 *
 * Herleitung (alle Beträge Haben positiv, jede Buchung ist ausgeglichen):
 * - Ergebnis der BWA = Veränderung aller übrigen Konten (Soll positiv).
 * - Wirkungen der EÜR eines Jahres (samt neutraler und Klärposten) = Geldfluss des Jahres ± Verschiebung durch die 10-Tage-Regel.
 * - Der Unterschied ist damit: offene Posten (Forderungen, Verbindlichkeiten, Anzahlungen), Umsatzsteuer, nicht abziehbare
 *   Kosten, 10-Tage-Regel, Klärposten. Es bleibt ein Rest, wenn Anlagen in einem anderen Jahr bezahlt als gebucht werden.
 * Die Schritte ergeben in Summe immer genau den Überschuss der EÜR; der Rest ist ein eigener, sichtbarer Schritt.
 */
import { readTransaction } from "@/lib/db-read";
import { REPORT_TX_OPTIONS } from "../common";
import { AccountingError } from "../../errors";
import { computeEuer, summarizeEuerYear } from "../euer/compute";
import { euerReadWindow, loadEuerData } from "../euer/load";
import { yearDecisionMap } from "../euer/ten-day";
import { defaultEuerFormYear, euerForms } from "../forms";
import { RESULT_KINDS, loadResultInput, type Tx } from "./load";

export type ReconcileStepKey = "receivables" | "payables" | "other_open" | "vat" | "not_deductible" | "ten_day" | "clarify" | "rest";

export interface ReconcileStep {
  key: ReconcileStepKey;
  label: string;
  help: string;
  /** Was zum Ergebnis der BWA dazukommt (+) oder abgeht (−). */
  cents: number;
}

export interface ReconcileReport {
  year: number;
  /** Vorläufiges Ergebnis der BWA = Jahresergebnis der GuV = Erfolgskonten in Summen und Salden. */
  resultCents: number;
  /** Überschuss der EÜR. */
  surplusCents: number;
  /** Nur Schritte ≠ 0. */
  steps: ReconcileStep[];
}

const TEXT: Readonly<Record<ReconcileStepKey, { label: string; help: string }>> = {
  receivables: { label: "Rechnungen, die noch offen oder erst später bezahlt sind", help: "Die BWA zählt eine Rechnung am Rechnungstag, die EÜR erst bei Zahlung." },
  payables: { label: "Belege, die du noch nicht oder erst später bezahlt hast", help: "Die BWA zählt den Beleg am Belegtag, die EÜR erst bei Zahlung." },
  other_open: { label: "Anzahlungen und andere offene Posten", help: "Die EÜR zählt Anzahlungen bei Zahlung, die BWA erst mit der Schlussrechnung." },
  vat: { label: "Umsatzsteuer", help: "In der EÜR zählen eingenommene und gezahlte Umsatzsteuer mit, in der BWA nicht." },
  not_deductible: { label: "Kosten, die du nicht abziehen darfst", help: "Zum Beispiel ein Teil der Bewirtung. Die BWA zeigt die Kosten ganz." },
  ten_day: { label: "10-Tage-Regel", help: "Regelmäßige Zahlungen um den Jahreswechsel zählen in der EÜR im Jahr, zu dem sie gehören." },
  clarify: { label: "Zahlungen, die noch zu klären sind", help: "Sie fehlen in der EÜR, bis du sie geklärt hast." },
  rest: { label: "Übrige Unterschiede", help: "Meist Anlagen, die in einem anderen Jahr bezahlt als gekauft wurden." },
};

export interface ReconcileOptions {
  year: number;
  /** Formularjahr der EÜR; ohne Angabe wie in der EÜR selbst. */
  formYear?: number;
  now: Date;
}

export async function getReconciliation(orgId: string, opts: ReconcileOptions): Promise<ReconcileReport> {
  return readTransaction((tx) => reconciliationWithinTx(tx, orgId, opts), REPORT_TX_OPTIONS);
}

export async function reconciliationWithinTx(tx: Tx, orgId: string, opts: ReconcileOptions): Promise<ReconcileReport> {
  const input = await loadResultInput(tx, orgId, { year: opts.year, now: opts.now, period: "YEAR" });
  const { year } = input;
  const resultCents = input.current.accounts.reduce((s, a) => s + a.months.reduce((t, c) => t + c, 0), 0);

  const formYear = opts.formYear ?? defaultEuerFormYear(year);
  if (euerForms(formYear) === null) throw new AccountingError("FORM_YEAR_MISSING");
  const org = await tx.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true } });
  const data = await loadEuerData(tx, orgId, euerReadWindow(year));
  const comp = computeEuer({ entries: data.entries, yearDecisions: yearDecisionMap(data), formYear, smallBusiness: org?.smallBusiness ?? false });
  const summary = summarizeEuerYear(comp, year);
  const bookedIn = new Map(data.entries.map((e) => [e.id, e.fiscalYear]));
  let surplusCents = 0;
  let notDeductible = 0;
  let tenDay = 0;
  for (const f of comp.effects) {
    if (f.target.kind === "LINE" && f.target.section !== "ENTNAHME_EINLAGE" && f.year === year) {
      if (f.target.column === "ABZ") surplusCents += f.amountCents;
      else notDeductible += f.amountCents;
    }
    const entryYear = bookedIn.get(f.entryId);
    if (f.year === year && entryYear !== year) tenDay += f.amountCents;
    else if (f.year !== year && entryYear === year) tenDay -= f.amountCents;
  }
  const clarify = summary.clarifications.reduce((s, c) => s + c.amountCents, 0);

  // Veränderung der übrigen Konten im Jahr, Soll positiv.
  const accounts = await tx.ledgerAccount.findMany({ where: { orgId, kind: { notIn: [...RESULT_KINDS] } }, select: { id: true, kind: true, systemKey: true, euerKey: true } });
  const bucketOf = new Map<string, "receivables" | "payables" | "other_open" | "vat">();
  for (const a of accounts) {
    if (a.systemKey === "RECEIVABLES") bucketOf.set(a.id, "receivables");
    else if (a.systemKey === "PAYABLES") bucketOf.set(a.id, "payables");
    else if (a.kind === "TAX") bucketOf.set(a.id, "vat");
    else if ((a.kind === "ASSET" || a.kind === "LIABILITY") && !(a.euerKey ?? "").startsWith("NEUTRAL_")) bucketOf.set(a.id, "other_open");
  }
  const moved = { receivables: 0, payables: 0, other_open: 0, vat: 0 };
  const groups = await tx.journalLine.groupBy({
    by: ["ledgerAccountId", "side", "amountCents"],
    where: { orgId, ledgerAccount: { kind: { in: ["ASSET", "LIABILITY", "TAX"] } }, entry: { fiscalYear: year } },
    _count: { _all: true },
  });
  for (const g of groups) {
    const bucket = bucketOf.get(g.ledgerAccountId);
    if (bucket !== undefined) moved[bucket] += (g.side === "D" ? 1 : -1) * g.amountCents * g._count._all;
  }

  const cents: Record<Exclude<ReconcileStepKey, "rest">, number> = {
    receivables: -moved.receivables,
    payables: -moved.payables,
    other_open: -moved.other_open,
    vat: -moved.vat,
    not_deductible: -notDeductible,
    ten_day: tenDay,
    clarify: -clarify,
  };
  const rest = surplusCents - resultCents - Object.values(cents).reduce((s, c) => s + c, 0);
  const steps = (Object.entries({ ...cents, rest }) as [ReconcileStepKey, number][]).filter(([, c]) => c !== 0).map(([key, c]): ReconcileStep => ({ key, ...TEXT[key], cents: c }));
  return { year, resultCents, surplusCents, steps };
}
