/**
 * Etiketten fuer Artikel und Lagerorte: Inhalte laden, auf Blaetter verteilen, Hinweise sammeln. Liefert die Seiten als
 * Elemente in mm; PDF und Vorschau zeichnen dasselbe.
 */
import QRCode from "qrcode";
import { prisma } from "@/lib/db";
import { NotFoundError } from "@/domain/errors";
import { loadDocumentSettings } from "@/domain/document/settings";
import { chunkIds } from "@/lib/id-filter";
import { appBaseUrlFromEnv } from "@/lib/http/base-url";
import { formatCents } from "@/lib/money";
import { effectiveTaxScheme, productEndPriceCents } from "@/lib/small-business";
import { unitLabel } from "@/lib/units";
import { canEncodeCode128, code128 } from "@/lib/label/code128";
import { ean } from "@/lib/label/ean";
import { layoutLabel, moveMarks, type LabelContent, type LabelMark, type LabelPart, type QrMatrix } from "@/lib/label/label-layout";
import { labelMeasure, type LabelPage } from "@/lib/label/label-pdf";
import { slotPosition, type LabelTemplate } from "@/lib/label/templates";
import { labelRequestSchema, requestTemplate, type LabelRequest } from "@/schemas/labels";
import { locationPath, productStockPath } from "./scan";

export interface LabelPlan {
  pages: LabelPage[];
  /** Was anders ist als bestellt, in Alltagssprache. */
  notices: string[];
}

function qrMatrix(text: string): QrMatrix {
  const { size, data } = QRCode.create(text, { errorCorrectionLevel: "M" }).modules;
  return { size, isDark: (row, col) => data[row * size + col] === 1 };
}

type ProductRow = Awaited<ReturnType<typeof loadProducts>>[number];

async function loadProducts(orgId: string, ids: readonly string[]) {
  const out = [];
  for (const chunk of chunkIds(ids)) {
    out.push(
      ...(await prisma.product.findMany({
        where: { orgId, id: { in: chunk } },
        select: { id: true, name: true, articleNumber: true, gtin: true, unit: true, netPriceCents: true, priceIncludesTax: true, taxRate: true, differential: true, defaultLocation: { select: { name: true } } },
      })),
    );
  }
  return out;
}

/** Preis, den der Kunde zahlt: Endpreis samt Umsatzsteuer, bei Kleinunternehmern und § 25a der gepflegte Verkaufspreis. */
export function labelPriceCents(p: Pick<ProductRow, "netPriceCents" | "priceIncludesTax" | "taxRate" | "differential">, smallBusiness: boolean): number {
  return p.differential && !smallBusiness ? p.netPriceCents : productEndPriceCents(p);
}

/** Strichcode eines Artikels: EAN, wenn eine GTIN gepflegt ist, sonst die Artikelnummer als Code 128. */
function productBarcode(p: Pick<ProductRow, "gtin" | "articleNumber">): LabelContent["barcode"] | null {
  const code = p.gtin ? ean(p.gtin) : null;
  if (code) return { bars: code.bars, text: code.digits, minModuleMm: 0.25 };
  const text = p.gtin ?? p.articleNumber;
  return text && canEncodeCode128(text) ? { bars: code128(text), text, minModuleMm: 0.19 } : null;
}

const PART_TEXT: Record<LabelPart, string> = {
  qr: "Der QR-Code passt nicht lesbar auf dieses Etikett und fehlt",
  barcode: "Der Strichcode passt nicht lesbar auf dieses Etikett und fehlt",
  text: "Der Text ist gekürzt",
};
const listed = (names: readonly string[]) => `${names.slice(0, 3).join(", ")}${names.length > 3 ? ` und ${names.length - 3} weitere` : ""}`;

async function loadContents(orgId: string, req: LabelRequest): Promise<{ contents: Map<string, LabelContent>; notices: string[] }> {
  const ids = (kind: string) => [...new Set(req.items.filter((i) => i.kind === kind).map((i) => i.id))];
  const productIds = ids("PRODUCT");
  const locationIds = ids("LOCATION");
  const [org, settings, products, locations] = await Promise.all([
    prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { smallBusiness: true, defaultTaxScheme: true } }),
    loadDocumentSettings(orgId),
    loadProducts(orgId, productIds),
    prisma.storageLocation.findMany({ where: { orgId, id: { in: locationIds } }, select: { id: true, name: true, code: true } }),
  ]);
  if (products.length < productIds.length) throw new NotFoundError("Einen der gewählten Artikel gibt es nicht mehr.");
  if (locations.length < locationIds.length) throw new NotFoundError("Einen der gewählten Lagerorte gibt es nicht mehr.");

  const base = appBaseUrlFromEnv();
  const smallBusiness = effectiveTaxScheme(org) === "KLEINUNTERNEHMER";
  const { show } = req;
  const contents = new Map<string, LabelContent>();
  const noBarcode: string[] = [];
  const noQr: string[] = [];
  const qr = (path: string, code: string | null, name: string): QrMatrix | undefined => {
    const text = base ? `${base}${path}` : code;
    if (!text) noQr.push(name);
    return text ? qrMatrix(text) : undefined;
  };

  for (const p of products) {
    const barcode = show.barcode ? productBarcode(p) : undefined;
    if (barcode === null) noBarcode.push(p.name);
    const unit = p.unit === "C62" ? "" : ` / ${unitLabel(p.unit)}`;
    contents.set(p.id, {
      title: show.name ? p.name : undefined,
      number: show.number ? (p.articleNumber ?? undefined) : undefined,
      price: show.price ? `${formatCents(labelPriceCents(p, smallBusiness), settings.defaultCurrency)}${unit}` : undefined,
      place: show.place ? p.defaultLocation?.name : undefined,
      qr: show.qr ? qr(productStockPath(p.id), p.articleNumber ?? p.gtin, p.name) : undefined,
      barcode: barcode ?? undefined,
    });
  }
  for (const l of locations) {
    contents.set(l.id, {
      title: show.name ? l.name : undefined,
      number: show.number ? l.code : undefined,
      numberFirst: true,
      qr: show.qr ? qr(locationPath(l.id), l.code, l.name) : undefined,
      barcode: show.barcode ? { bars: code128(l.code), text: l.code, minModuleMm: 0.19 } : undefined,
    });
  }

  const notices: string[] = [];
  if (show.qr && !base && contents.size > 0) notices.push("Der QR-Code enthält nur die Nummer, weil die Adresse dieser Installation nicht hinterlegt ist (APP_BASE_URL). Mit Adresse öffnet das Handy beim Scannen gleich die Seite.");
  if (noQr.length > 0) notices.push(`Ohne QR-Code, weil die Artikelnummer fehlt: ${listed(noQr)}.`);
  if (noBarcode.length > 0) notices.push(`Ohne Strichcode, weil die Artikelnummer fehlt oder Umlaute enthält: ${listed(noBarcode)}.`);
  return { contents, notices };
}

/** Testblatt: Rahmen aller Etiketten und ein 100-mm-Massstab, um den Drucker zu pruefen. */
function testMarks(t: LabelTemplate, measure: ReturnType<typeof labelMeasure>): LabelMark[] {
  const marks: LabelMark[] = [];
  for (let i = 0; i < t.cols * t.rows; i++) marks.push({ kind: "frame", ...slotPosition(t, i), w: t.w, h: t.h });
  const length = t.pageW >= 120 ? 100 : 50;
  const text = `Dieser Strich ist genau ${length} mm lang`;
  const size = Math.min(3, t.h * 0.3);
  if (t.pageW < length + 6) return marks;
  const x = (t.pageW - length) / 2;
  const y = t.top + t.h * 0.7;
  const width = measure(text, size, false);
  marks.push({ kind: "area", rects: [x, y, length, 0.3, x, y - 1.5, 0.3, 3, x + length - 0.3, y - 1.5, 0.3, 3] }, { kind: "text", text, x: (t.pageW - width) / 2, y: y - 2, size, bold: false, width });
  return marks;
}

export async function planLabels(orgId: string, raw: unknown): Promise<LabelPlan> {
  const req = labelRequestSchema.parse(raw);
  const t = requestTemplate(req);
  const measure = labelMeasure();
  if (req.test) return { pages: [{ w: t.pageW, h: t.pageH, marks: moveMarks(testMarks(t, measure), req.offsetX, req.offsetY) }], notices: [] };

  const { contents, notices } = await loadContents(orgId, req);
  const dropped = new Map<LabelPart, string[]>();
  const drawn = new Map<string, LabelMark[]>();
  for (const [id, content] of contents) {
    const { marks, dropped: parts } = layoutLabel(content, t.w, t.h, measure);
    for (const part of parts) dropped.set(part, [...(dropped.get(part) ?? []), content.title ?? content.number ?? "Etikett"]);
    drawn.set(id, [...marks, ...(req.frames ? [{ kind: "frame" as const, x: 0, y: 0, w: t.w, h: t.h }] : [])]);
  }
  for (const [part, names] of dropped) notices.push(`${PART_TEXT[part]}: ${listed(names)}.`);

  const perPage = t.cols * t.rows;
  const pages: LabelPage[] = [];
  let slot = perPage === 1 ? 0 : req.start % perPage;
  for (const item of req.items) {
    for (let n = 0; n < item.count; n++, slot++) {
      if (pages.length === 0 || slot === perPage) {
        if (pages.length > 0) slot = 0;
        pages.push({ w: t.pageW, h: t.pageH, marks: [] });
      }
      const pos = slotPosition(t, slot);
      pages[pages.length - 1].marks.push(...moveMarks(drawn.get(item.id) ?? [], pos.x + req.offsetX, pos.y + req.offsetY));
    }
  }
  return { pages, notices };
}
