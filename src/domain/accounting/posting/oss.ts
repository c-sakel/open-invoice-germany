/**
 * One-Stop-Shop im Buchungslauf: ordnet die Steuergruppen eines Belegs ein (`domain/oss/classify.ts`) und hängt das Ergebnis an die
 * Buchungseingabe. Nur lesend, innerhalb der Transaktion des Laufs.
 *
 * Gutschriften folgen der Buchung ihrer Rechnung, wenn es sie gibt: Wer das Datum später ändert, bekommt Rechnung und Gutschrift
 * trotzdem auf denselben Konten.
 */
import type { Prisma } from "@/generated/prisma/client";
import { ossKindWeights, ossVerdict, splitOssAmounts, type OssConfig, type OssKind, type OssSource, type OssVerdict } from "@/domain/oss/classify";
import { loadOssSources, type OssSourceRow } from "@/domain/oss/source";
import { loadOssConfig } from "@/domain/oss/config";
import { isOssTaxCode, taxCodeByValue } from "@/domain/accounting/tax-code/codes";
import { account, blocked, type InvoiceLedger, type PostingBlocked, type SystemAccounts } from "./journal-common";
import type { DocInput, DocOss, OssAccounts } from "./outgoing";

type Tx = Prisma.TransactionClient;

/** Alle Konten des One-Stop-Shops oder null, wenn eines fehlt (dann wird nichts geraten). */
export function ossAccountsOf(accounts: SystemAccounts): OssAccounts | null {
  const service = account(accounts, "OSS_REVENUE_SERVICE");
  const goods = account(accounts, "OSS_REVENUE_GOODS");
  const downpayment = account(accounts, "OSS_DOWNPAYMENT");
  if (service === null || goods === null || downpayment === null) return null;
  if (account(accounts, "OSS_TAX_SERVICE") === null || account(accounts, "OSS_TAX_GOODS") === null) return null;
  return { revenue: { SERVICE: service, GOODS: goods }, downpayment };
}

/** Einordnung laut Buchung der korrigierten Rechnung: Steuerschlüssel der Rechnung entscheiden, nicht die heutige Einstellung. */
function verdictFromLedger(ledger: InvoiceLedger, source: OssSource, config: OssConfig): { verdict(c: string, r: number): OssVerdict; kind: OssKind | null } {
  const codes = new Set(ledger.lines.flatMap((l) => (l.taxCode === null ? [] : [l.taxCode])));
  const kinds = ([["OSS_LEISTUNG", "SERVICE"], ["OSS_LIEFERUNG", "GOODS"]] as const).filter(([code]) => codes.has(code)).map(([, kind]) => kind);
  const any = [...codes].some((c) => {
    const code = taxCodeByValue(c);
    return code !== null && isOssTaxCode(code);
  });
  return {
    kind: kinds.length === 1 ? (kinds[0] ?? null) : null,
    verdict: (category, rate) => {
      const booked = rate === 19 ? "UST19" : rate === 7 ? "UST7" : null;
      if (!any || (booked !== null && codes.has(booked))) return "DOMESTIC";
      return ossVerdict({ ...source, decision: "OSS" }, category, rate, { ...config, since: new Date(0) }) === "OSS" ? "OSS" : "DOMESTIC";
    },
  };
}

function docOss(row: OssSourceRow, config: OssConfig, ledger: InvoiceLedger | null, deductions: ReadonlyMap<string, DocOss>): { oss: DocOss; verdict(c: string, r: number): OssVerdict } {
  const fromLedger = ledger === null ? null : verdictFromLedger(ledger, row.source, config);
  const verdict = (category: string, rate: number): OssVerdict => fromLedger?.verdict(category, rate) ?? ossVerdict(row.source, category, rate, config);
  return {
    verdict,
    oss: {
      parts: (category, rate, net, tax) => {
        if (verdict(category, rate) !== "OSS") return null;
        const kind = fromLedger?.kind ?? null;
        const weights = kind === null ? ossKindWeights(row.source, category, rate, config.defaultKind) : { SERVICE: kind === "SERVICE" ? 1 : 0, GOODS: kind === "GOODS" ? 1 : 0 };
        return splitOssAmounts(weights, net, tax);
      },
      deductions,
    },
  };
}

/**
 * Setzt `doc.oss` und liefert einen Klärgrund, wenn ein Mensch entscheiden muss (Einstellung fehlt, Satz unklar, Konto fehlt).
 * `correctedLedger`: Buchung der korrigierten Rechnung bei Gutschrift und Storno.
 */
export async function attachOss(tx: Tx, orgId: string, doc: DocInput, accounts: SystemAccounts, correctedLedger: InvoiceLedger | null): Promise<PostingBlocked | null> {
  if (doc.taxScheme !== "REGULAR") return null;
  const downpaymentIds = [...new Set(doc.deductions.flatMap((d) => (d.downpaymentInvoiceId === undefined ? [] : [d.downpaymentInvoiceId])))];
  const sources = await loadOssSources(tx, orgId, [doc.id, ...downpaymentIds]);
  const own = sources.get(doc.id);
  if (!own) return null;
  const config = await loadOssConfig(orgId, tx);
  const deductions = new Map<string, DocOss>();
  const verdicts: OssVerdict[] = [];
  for (const id of downpaymentIds) {
    const row = sources.get(id);
    if (!row) continue;
    const r = docOss(row, config, null, new Map());
    deductions.set(id, r.oss);
    for (const d of doc.deductions) if (d.downpaymentInvoiceId === id && d.grossCents !== 0) verdicts.push(r.verdict(d.taxCategory, d.taxRate));
  }
  const main = docOss(own, config, doc.type === "CREDIT_NOTE" ? correctedLedger : null, deductions);
  for (const b of doc.breakdown) if (b.netCents !== 0 || b.taxCents !== 0) verdicts.push(main.verdict(b.taxCategory, b.taxRate));
  doc.oss = main.oss;
  if (verdicts.includes("NOT_SET")) {
    return blocked("OSS_NOT_SET", config.since === null ? "Steuersatz eines anderen EU-Lands: Nutzt du den One-Stop-Shop (OSS)?" : "Steuersatz eines anderen EU-Lands, aber die Leistung liegt vor deinem Beginn beim One-Stop-Shop (OSS)");
  }
  if (verdicts.includes("CHECK_RATE")) return blocked("OSS_RATE_CHECK", "Privatkunde in einem anderen EU-Land, aber 19 % oder 7 % Steuer: Ist das die deutsche Steuer?");
  if (verdicts.includes("OSS") && ossAccountsOf(accounts) === null) {
    return blocked("MISSING_TAX_ACCOUNT", "Ein Konto für den One-Stop-Shop fehlt im Kontenplan. Speichere die Einstellung zum One-Stop-Shop noch einmal");
  }
  return null;
}
