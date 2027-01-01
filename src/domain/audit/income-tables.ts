/**
 * Pruefer-Export: Einnahmen, deren Rechnung nicht in diesem Programm entstanden ist (ExternalIncome), mit Betraegen je
 * Steuersatz, Zahlungen und den unveraendert abgelegten Originalen. Eigene Datei, damit export.ts lesbar bleibt.
 * Buchungen verweisen ueber journal.csv (herkunft INCOME / INCOME_PAYMENT, herkunfts_id) auf diese Tabellen.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { formatTaxRate } from "@/lib/tax-rate";
import { berlinParts } from "@/lib/berlin-time";
import { getIncomeFile } from "@/domain/income/receive";
import type { TableDef } from "./tables/define";
import { formatCentsDe, formatDateTimeDe, type CsvColumn, type CsvValue } from "./export-csv";

const PAGE = 500;

const t = (name: string): CsvColumn => ({ name, type: "text" });
const amount = (name: string): CsvColumn => ({ name, type: "amount" });
const date = (name: string): CsvColumn => ({ name, type: "date" });
const int = (name: string): CsvColumn => ({ name, type: "int" });
const dt = (name: string): CsvColumn => ({ name, type: "datetime" });

export const INCOME_TABLES: readonly TableDef[] = [
  {
    file: "einnahmen.csv",
    name: "Einnahmen",
    description: "Einnahmen ohne eigene Rechnung aus diesem Programm mit Belegdatum im Zeitraum (ohne Belegdatum: Erfassung im Zeitraum), auch Entwuerfe und verworfene; Originale im Ordner einnahmen/",
    columns: [
      t("einnahme_id"), t("art"), t("status"), t("fremde_nummer"), date("belegdatum"), date("leistung_von"), date("leistung_bis"), date("faellig"), t("kunde_id"), t("kunde"), t("kunde_ust_id"), t("kunde_land"), t("oss_art"),
      t("steuerschema"), amount("netto"), amount("steuer"), amount("brutto"), t("beschreibung"), t("korrigiert_einnahme"), t("kanal"), t("datei_im_export"), t("original_dateiname"), t("mime"),
      int("groesse"), t("sha256"), dt("bestaetigt_am"), t("bestaetigt_von"), t("erfasst_von"), dt("erfasst_am"),
    ],
    key: 1,
    refs: [{ columns: ["kunde_id"], file: "kundenstamm.csv" }],
  },
  {
    file: "einnahmen_betraege.csv",
    name: "Einnahmen Betraege",
    description: "Betraege der Einnahmen je Steuersatz (immer positiv, bei art CREDIT_NOTE mindernd)",
    columns: [t("einnahme_id"), int("position"), t("steuerkategorie"), { name: "steuersatz", type: "rate" }, amount("netto"), amount("steuer")],
    key: 2,
    refs: [{ columns: ["einnahme_id"], file: "einnahmen.csv" }],
  },
  {
    file: "einnahmen_zahlungen.csv",
    name: "Einnahmen Zahlungen",
    description: "Zahlungen zu Einnahmen mit Zahlungsdatum im Zeitraum; eine Ruecknahme ist eine eigene Zeile (storno_von nennt die zurueckgenommene Zahlung)",
    columns: [t("zahlung_id"), t("einnahme_id"), amount("betrag"), amount("skonto"), date("gezahlt_am"), t("methode"), t("storno_von"), t("erfasst_von"), dt("erfasst_am")],
    key: 1,
    refs: [{ columns: ["einnahme_id"], file: "einnahmen.csv" }],
  },
];

type Window = { gte: Date; lte: Date };

function day(v: Date | null): string | null {
  if (v === null) return null;
  const p = berlinParts(v);
  return `${String(p.day).padStart(2, "0")}.${String(p.month).padStart(2, "0")}.${p.year}`;
}

export function incomeExportWhere(orgId: string, window: Window): Prisma.ExternalIncomeWhereInput {
  return { orgId, OR: [{ issueDate: window }, { issueDate: null, createdAt: window }] };
}

/** Hat die Firma ueberhaupt Einnahmen erfasst? Sonst bleiben Tabellen und Ordner weg. */
export async function incomeExportScope(orgId: string, window: Window): Promise<{ any: boolean; count: number; bytes: number }> {
  if ((await dbInternal.externalIncome.count({ where: { orgId } })) === 0) return { any: false, count: 0, bytes: 0 };
  const where = incomeExportWhere(orgId, window);
  const [count, sum] = await Promise.all([dbInternal.externalIncome.count({ where }), dbInternal.externalIncome.aggregate({ where, _sum: { originalSize: true } })]);
  return { any: true, count, bytes: sum._sum.originalSize ?? 0 };
}

const EXTENSIONS: Record<string, string> = { "application/pdf": "pdf", "application/xml": "xml", "text/xml": "xml", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic" };

/** Schreibt die Tabellen und legt die Originale (hash-geprueft) in den Ordner einnahmen/. */
export async function writeIncomeTables(
  orgId: string,
  window: Window,
  add: (file: string, values: CsvValue[]) => Promise<void>,
  addFile: (name: string, bytes: Buffer) => Promise<void>,
): Promise<void> {
  let cursor: string | undefined;
  for (;;) {
    const page = await dbInternal.externalIncome.findMany({
      where: incomeExportWhere(orgId, window),
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      // Interne Notizen (note) werden bewusst nicht gelesen.
      select: {
        id: true, kind: true, status: true, number: true, issueDate: true, deliveryDate: true, deliveryEnd: true, dueDate: true, customerId: true, buyerName: true, buyerVatId: true, buyerCountry: true, ossKind: true, taxScheme: true,
        netCents: true, taxCents: true, grossCents: true, description: true, correctsId: true, channel: true, originalFileName: true, originalMime: true, originalSize: true, originalSha256: true,
        confirmedAt: true, confirmedBy: true, createdBy: true, createdAt: true,
        lines: { orderBy: { position: "asc" }, select: { position: true, taxCategory: true, taxRate: true, netCents: true, taxCents: true } },
      },
    });
    if (page.length === 0) break;
    cursor = page[page.length - 1].id;
    for (const r of page) {
      let rel: string | null = null;
      if (r.originalSha256 !== null) {
        rel = `einnahmen/${r.id}.${EXTENSIONS[r.originalMime ?? ""] ?? "bin"}`;
        await addFile(rel, (await getIncomeFile(orgId, r.id)).bytes);
      }
      await add("einnahmen.csv", [
        r.id, r.kind, r.status, r.number, day(r.issueDate), day(r.deliveryDate), day(r.deliveryEnd), day(r.dueDate), r.customerId, r.buyerName, r.buyerVatId, r.buyerCountry, r.ossKind,
        r.taxScheme, formatCentsDe(r.netCents), formatCentsDe(r.taxCents), formatCentsDe(r.grossCents), r.description, r.correctsId, r.channel, rel, r.originalFileName, r.originalMime,
        r.originalSize, r.originalSha256, r.confirmedAt ? formatDateTimeDe(r.confirmedAt) : null, r.confirmedBy, r.createdBy, formatDateTimeDe(r.createdAt),
      ]);
      for (const l of r.lines) await add("einnahmen_betraege.csv", [r.id, l.position, l.taxCategory, formatTaxRate(l.taxRate), formatCentsDe(l.netCents), formatCentsDe(l.taxCents)]);
    }
    if (page.length < PAGE) break;
  }

  let payCursor: string | undefined;
  for (;;) {
    const page = await dbInternal.externalIncomePayment.findMany({
      where: { orgId, paidAt: window },
      orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      take: PAGE,
      ...(payCursor ? { cursor: { id: payCursor }, skip: 1 } : {}),
      select: { id: true, incomeId: true, amountCents: true, skontoCents: true, paidAt: true, method: true, reversesPaymentId: true, createdBy: true, createdAt: true },
    });
    if (page.length === 0) break;
    payCursor = page[page.length - 1].id;
    for (const p of page) {
      await add("einnahmen_zahlungen.csv", [
        p.id, p.incomeId, formatCentsDe(p.amountCents), formatCentsDe(p.skontoCents), day(p.paidAt), p.method, p.reversesPaymentId, p.createdBy, formatDateTimeDe(p.createdAt),
      ]);
    }
    if (page.length < PAGE) break;
  }
}
