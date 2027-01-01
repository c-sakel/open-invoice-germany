/**
 * Auswertung als PDF oder CSV, ein Weg für Download, Versand an die Steuerberatung und Tests. Rein lesend; die Freigabe der
 * Buchhaltung prüfen die Berichte selbst (offene Posten gibt es auch ohne Buchhaltung).
 *
 * - PDF: Briefpapier der Firma (`loadPdfTheme`), CSV: gemeinsamer Schreiber mit BOM.
 * - Dateinamen bestehen nur aus geprüften Zahlen und Zeitraumschlüsseln.
 */
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { isIsoDay } from "@/lib/iso-day";
import { renderReportPdf } from "@/lib/pdf/report-pdf";
import { CSV_BOM } from "@/domain/export/csv-writer";
import { openItems } from "@/domain/reporting/open-items";
import { loadPdfTheme } from "@/domain/settings/theme";
import type { PdfTheme } from "@/lib/pdf/theme";
import { AccountingError } from "../../errors";
import { getAccountSheet } from "../account-sheet";
import { getAccountBalances } from "../balances";
import { getBwa } from "../bwa/bwa";
import { getGuv } from "../bwa/guv";
import { RESULT_PERIOD_PATTERN } from "../bwa/period";
import { euerCsv, isoDayDe, vatReturnCsv, zmOverviewCsv } from "../csv";
import { getEuerReport } from "../euer/report";
import { balancesCsv } from "../journal-export";
import { getVatReturn } from "../vat/report";
import { getZmReport } from "../zm/report";
import { accountSheetCsv, accountSheetDocument, balancesDocument, bwaCsv, bwaDocument, euerDocument, guvCsv, guvDocument, openItemsBothCsv, openItemsDocument, vatDocument, zmDocument, type ReportDocument } from "./documents";
import type { ReportFileFormat, ReportFileKind } from "./kinds";

export interface ReportFileRequest {
  kind: ReportFileKind;
  format: ReportFileFormat;
  /** Jahr und Zeitraum (offene Posten: ohne Bedeutung). */
  year: number;
  /** BWA, GuV, Kontenblatt: Monat, Quartal, YEAR; Umsatzsteuer und ZM: Monat oder Quartal. */
  period?: string;
  formYear?: number;
  /** Nur Kontenblatt. */
  account?: number;
  /** Nur offene Posten: Stichtag, Standard heute. */
  asOf?: string;
}

export interface ReportFile {
  filename: string;
  contentType: string;
  content: Buffer;
  title: string;
  subtitle: string;
}

export const reportFileParamsSchema = z.object({
  year: z.coerce.number().int().min(2000).max(2999),
  period: z.string().regex(RESULT_PERIOD_PATTERN).optional(),
  formYear: z.coerce.number().int().min(2000).max(2999).optional(),
  account: z.coerce.number().int().min(1).max(99_999_999).optional(),
  asOf: z.string().refine(isIsoDay).optional(),
});

interface Loaded {
  document: ReportDocument;
  csv: string;
  /** Dateiname ohne Endung. */
  name: string;
}

async function load(orgId: string, r: ReportFileRequest, now: Date): Promise<Loaded> {
  const period = r.period ?? "YEAR";
  const suffix = period === "YEAR" ? String(r.year) : `${r.year}-${period}`;
  switch (r.kind) {
    case "bwa": {
      const x = await getBwa(orgId, { year: r.year, period, now });
      return { document: bwaDocument(x), csv: bwaCsv(x), name: `bwa-${suffix}` };
    }
    case "guv": {
      const x = await getGuv(orgId, { year: r.year, period, now });
      return { document: guvDocument(x), csv: guvCsv(x), name: `guv-${suffix}` };
    }
    case "euer": {
      const x = await getEuerReport(orgId, { year: r.year, formYear: r.formYear, now });
      return { document: euerDocument(x), csv: euerCsv(x), name: `euer-${r.year}` };
    }
    case "umsatzsteuer": {
      if (period === "YEAR") throw new AccountingError("VALIDATION");
      const x = await getVatReturn(orgId, { year: r.year, period, formYear: r.formYear, now });
      return { document: vatDocument(x), csv: vatReturnCsv(x), name: `umsatzsteuer-${suffix}` };
    }
    case "zm": {
      if (period === "YEAR") throw new AccountingError("VALIDATION");
      const x = await getZmReport(orgId, { year: r.year, period, now });
      return { document: zmDocument(x), csv: zmOverviewCsv(x), name: `zm-${suffix}` };
    }
    case "salden": {
      const x = await getAccountBalances(orgId, r.year);
      return { document: balancesDocument(x), csv: balancesCsv(x), name: `summen-und-salden-${r.year}` };
    }
    case "kontenblatt": {
      if (r.account === undefined) throw new AccountingError("VALIDATION");
      const x = await getAccountSheet(orgId, { account: r.account, year: r.year, period, limit: null });
      return { document: accountSheetDocument(x), csv: accountSheetCsv(x), name: `kontenblatt-${r.account}-${suffix}` };
    }
    case "offene-posten": {
      const [receivable, payable] = [await openItems(orgId, { side: "RECEIVABLE", asOf: r.asOf }, { now, all: true }), await openItems(orgId, { side: "PAYABLE", asOf: r.asOf }, { now, all: true })];
      return { document: openItemsDocument(receivable, payable), csv: openItemsBothCsv(receivable, payable), name: `offene-posten-${receivable.asOf}` };
    }
  }
}

/** `theme` nur für Tests (unkomprimiert). */
export async function buildReportFile(orgId: string, request: ReportFileRequest, opts: { now: Date; theme?: PdfTheme }): Promise<ReportFile> {
  const { document, csv, name } = await load(orgId, request, opts.now);
  const head = { title: document.title, subtitle: document.subtitle };
  if (request.format === "csv") return { ...head, filename: `${name}.csv`, contentType: "text/csv; charset=utf-8", content: Buffer.from(CSV_BOM + csv, "utf8") };
  const org = await dbInternal.organization.findUniqueOrThrow({
    where: { id: orgId },
    select: { legalName: true, addressLine1: true, addressLine2: true, postalCode: true, city: true, country: true, vatId: true, taxNumber: true, email: true, phone: true, iban: true, bic: true, bankName: true, accountHolder: true },
  });
  const content = await renderReportPdf(
    {
      ...document,
      createdText: `Erstellt am ${isoDayDe(berlinDateKey(opts.now))}.`,
      createdAt: opts.now,
      seller: { name: org.legalName, addressLine1: org.addressLine1, addressLine2: org.addressLine2, postalCode: org.postalCode, city: org.city, countryCode: org.country, vatId: org.vatId, taxNumber: org.taxNumber, email: org.email, phone: org.phone },
      bank: { iban: org.iban, bic: org.bic, bankName: org.bankName, accountHolder: org.accountHolder },
    },
    opts.theme ?? (await loadPdfTheme(orgId)),
  );
  return { ...head, filename: `${name}.pdf`, contentType: "application/pdf", content };
}
