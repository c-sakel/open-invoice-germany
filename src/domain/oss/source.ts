/**
 * Angaben eines Belegs für die Einordnung im One-Stop-Shop (nur lesend). Eine Gutschrift oder ein Storno liefert die Angaben der
 * ursprünglichen Rechnung: Ihre eigenen Zeilen nennen weder Art noch Leistungstag.
 */
import type { Prisma } from "@/generated/prisma/client";
import type { dbInternal } from "@/lib/db";
import { chunkIds } from "@/lib/id-filter";
import { isOssBuyer } from "@/domain/reporting/oss-calc";
import { buyerSnapshotSchema } from "@/schemas";
import type { OssSource } from "./classify";

type Db = Prisma.TransactionClient | typeof dbInternal;

const SELECT = {
  id: true,
  type: true,
  taxScheme: true,
  issueDate: true,
  deliveryDate: true,
  deliveryEnd: true,
  buyerSnapshotJson: true,
  correctsInvoiceId: true,
  lines: { select: { lineType: true, taxCategory: true, taxRate: true, lineNetCents: true, ossCategory: true } },
} as const satisfies Prisma.InvoiceSelect;

type Row = Prisma.InvoiceGetPayload<{ select: typeof SELECT }>;

export interface OssSourceRow {
  /** Beleg, dessen Angaben gelten (bei Gutschriften die ursprüngliche Rechnung). */
  sourceId: string;
  sourceType: string;
  source: OssSource;
}

export function parseOssBuyer(json: string | null): OssSource["buyer"] {
  if (!json) return null;
  try {
    const parsed = buyerSnapshotSchema.safeParse(JSON.parse(json));
    return parsed.success ? { countryCode: parsed.data.countryCode, vatId: parsed.data.vatId } : null;
  } catch {
    return null;
  }
}

async function loadRows(db: Db, orgId: string, ids: readonly string[]): Promise<Map<string, Row>> {
  const out = new Map<string, Row>();
  for (const chunk of chunkIds(ids)) for (const r of await db.invoice.findMany({ where: { orgId, id: { in: chunk } }, select: SELECT })) out.set(r.id, r);
  return out;
}

/** Je Beleg die maßgeblichen Angaben; Belege ohne EU-Privatkunden fehlen im Ergebnis. */
export async function loadOssSources(db: Db, orgId: string, ids: readonly string[]): Promise<Map<string, OssSourceRow>> {
  const rows = await loadRows(db, orgId, ids);
  const missing = [...rows.values()].flatMap((r) => (r.type === "CREDIT_NOTE" && r.correctsInvoiceId !== null && !rows.has(r.correctsInvoiceId) ? [r.correctsInvoiceId] : []));
  const originals = missing.length > 0 ? await loadRows(db, orgId, [...new Set(missing)]) : new Map<string, Row>();
  const pairs: { id: string; row: Row; buyer: OssSource["buyer"] }[] = [];
  for (const id of ids) {
    const own = rows.get(id);
    if (!own) continue;
    const original = own.type === "CREDIT_NOTE" && own.correctsInvoiceId !== null ? (rows.get(own.correctsInvoiceId) ?? originals.get(own.correctsInvoiceId)) : undefined;
    const row = original ?? own;
    const buyer = parseOssBuyer(row.buyerSnapshotJson);
    if (isOssBuyer(buyer)) pairs.push({ id, row, buyer });
  }
  const decisions = new Map<string, OssSource["decision"]>();
  for (const chunk of chunkIds([...new Set(pairs.map((p) => p.row.id))])) {
    for (const d of await db.ossInvoiceDecision.findMany({ where: { orgId, invoiceId: { in: chunk } }, select: { invoiceId: true, decision: true } })) {
      decisions.set(d.invoiceId, d.decision === "OSS" ? "OSS" : "DOMESTIC");
    }
  }
  return new Map(
    pairs.map(({ id, row, buyer }) => [
      id,
      {
        sourceId: row.id,
        sourceType: row.type,
        source: {
          taxScheme: row.taxScheme,
          buyer,
          issueDate: row.issueDate,
          deliveryDate: row.deliveryDate,
          deliveryEnd: row.deliveryEnd,
          lines: row.lines,
          decision: decisions.get(row.id) ?? null,
        },
      },
    ]),
  );
}
