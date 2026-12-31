/**
 * Der eine Vorschlag je Bankumsatz (rein, ohne Datenbank): Kundenrechnung, Eingangsbeleg, Buchungsregel oder gelernte
 * Kategorie. `SURE` darf gesammelt uebernommen werden, `CHECK` nur einzeln nach Ansicht.
 *
 * Reihenfolge: sichere Kundenrechnung, Eingangsbeleg mit passendem Betrag (auch mit Skonto oder Kursdifferenz) oder passender Nummer,
 * uebrige Kundenrechnung, Regel, gelernte Kategorie. Belege, bei denen nur Name oder Konto passt, sind kein Vorschlag.
 * SURE nur ohne Widerspruch:
 * - Rechnung: genau ein sicherer Treffer ohne Skonto und kein Eingangsbeleg mit gleichem Betrag.
 * - Einnahme ohne eigene Rechnung: wie Rechnung, dazu keine eigene Rechnung, die auch passt. Passen beide sicher, geht die
 *   eigene Rechnung vor, aber nur zur Ansicht (moegliche doppelte Erfassung).
 * - Beleg: Betrag genau, dazu Nummer, Konto oder Name, zeitnah, besser als jeder andere Beleg und von keinem anderen Umsatz
 *   ebenso beansprucht (zwei gleiche Abbuchungen, ein Beleg).
 * - Regel und einstimmig gelernte Kategorie: keine offene Rechnung und kein Beleg, die zum Umsatz passen koennten.
 */
import type { Suggestion, SuggestionReason } from "@/domain/bank/match";
import type { IncomingReason } from "@/domain/bank/match-incoming";
import type { LearnedBankSuggestion } from "./learn";
import type { RuleSuggestion } from "./rule-run";
import type { DebitSuggestion } from "./suggest-debit";

export type ProposalLevel = "SURE" | "CHECK";

export type RankedProposal =
  | { kind: "INVOICE"; level: ProposalLevel; suggestion: Suggestion }
  | { kind: "INCOME"; level: ProposalLevel; suggestion: Suggestion }
  | { kind: "RECEIPT"; level: ProposalLevel; suggestion: DebitSuggestion }
  | { kind: "RULE"; level: ProposalLevel; suggestion: RuleSuggestion }
  | { kind: "LEARNED"; level: ProposalLevel; suggestion: LearnedBankSuggestion };

export interface RankInput {
  transactionId: string;
  invoices: readonly Suggestion[];
  /** Offene Einnahmen ohne eigene Rechnung (`invoiceId` = Id der Einnahme). */
  incomes?: readonly Suggestion[];
  receipts: readonly DebitSuggestion[];
  rule: RuleSuggestion | null;
  learned: LearnedBankSuggestion | null;
  /** Schluessel `<Umsatz>:<Beleg>` aus `contestedClaims`. */
  contested: ReadonlySet<string>;
  /** Eine offene Ausgangsrechnung hat genau den freien Betrag (auch ohne weiteren Hinweis). */
  invoiceWithSameAmount: boolean;
}

export const BACKING: ReadonlySet<IncomingReason> = new Set(["NUMBER", "IBAN", "NAME"]);
const AMOUNT_REASONS: ReadonlySet<SuggestionReason | IncomingReason> = new Set(["AMOUNT", "SKONTO", "FX", "SPLIT"]);

const claimKey = (transactionId: string, incomingInvoiceId: string): string => `${transactionId}:${incomingInvoiceId}`;

/** Betrag genau, durch Belegnummer, Konto oder Name gestuetzt und zeitnah. */
export function isStrongReceipt(reasons: readonly IncomingReason[]): boolean {
  return reasons.includes("AMOUNT") && !reasons.includes("DATE_FAR") && reasons.some((r) => BACKING.has(r));
}

/** Belege, die mehrere Umsaetze gleich gut beanspruchen; die einzige Zahlung mit der Belegnummer im Zweck gewinnt. */
export function contestedClaims(receipts: ReadonlyMap<string, readonly DebitSuggestion[]>): Set<string> {
  const claims = new Map<string, Array<{ transactionId: string; numbered: boolean }>>();
  for (const [transactionId, list] of receipts) {
    for (const s of list) {
      if (!isStrongReceipt(s.reasons)) continue;
      const cur = claims.get(s.incomingInvoiceId) ?? [];
      cur.push({ transactionId, numbered: s.reasons.includes("NUMBER") });
      claims.set(s.incomingInvoiceId, cur);
    }
  }
  const out = new Set<string>();
  for (const [incomingInvoiceId, list] of claims) {
    if (list.length < 2) continue;
    const numbered = list.filter((c) => c.numbered);
    for (const c of list) if (!(numbered.length === 1 && c.numbered)) out.add(claimKey(c.transactionId, incomingInvoiceId));
  }
  return out;
}

export function rankProposal(i: RankInput): RankedProposal | null {
  const receiptAmount = i.receipts.some((s) => s.reasons.includes("AMOUNT"));
  const incomes = i.incomes ?? [];
  const sureIncomes = incomes.filter((s) => s.confidence === "SICHER");
  const sure = i.invoices.filter((s) => s.confidence === "SICHER");
  if (sure.length === 1 && !sure[0]!.allocations.some((a) => a.applySkonto)) {
    return { kind: "INVOICE", level: receiptAmount || sureIncomes.length > 0 ? "CHECK" : "SURE", suggestion: sure[0]! };
  }
  if (sureIncomes.length === 1) return { kind: "INCOME", level: receiptAmount || i.invoices.length > 0 ? "CHECK" : "SURE", suggestion: sureIncomes[0]! };
  // Ein Beleg mit passendem Betrag geht einem vor, bei dem nur die Nummer passt.
  const receipt = i.receipts.find((s) => s.reasons.some((r) => AMOUNT_REASONS.has(r))) ?? i.receipts.find((s) => s.reasons.includes("NUMBER"));
  if (receipt !== undefined) {
    const rival = i.receipts.some((s) => s !== receipt && s.reasons.includes("AMOUNT") && s.score >= receipt.score);
    const clear = isStrongReceipt(receipt.reasons) && !rival && i.invoices.length === 0 && incomes.length === 0 && !i.contested.has(claimKey(i.transactionId, receipt.incomingInvoiceId));
    return { kind: "RECEIPT", level: clear ? "SURE" : "CHECK", suggestion: receipt };
  }
  if (i.invoices[0] !== undefined && i.invoices[0].score >= (incomes[0]?.score ?? 0)) return { kind: "INVOICE", level: "CHECK", suggestion: i.invoices[0] };
  if (incomes[0] !== undefined) return { kind: "INCOME", level: "CHECK", suggestion: incomes[0] };
  const free = !i.invoiceWithSameAmount;
  if (i.rule !== null) return { kind: "RULE", level: free ? "SURE" : "CHECK", suggestion: i.rule };
  if (i.learned !== null) return { kind: "LEARNED", level: free && i.learned.unanimous ? "SURE" : "CHECK", suggestion: i.learned };
  return null;
}
