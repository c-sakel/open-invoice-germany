import { PageHeader } from "@/components/PageHeader";
import { getActiveOrg } from "@/lib/org";
import { dbInternal } from "@/lib/db";
import { ListSearch } from "@/components/list/ListSearch";
import { Pagination } from "@/components/list/Pagination";
import { searchParam } from "@/schemas/list-search";
import { listTemplates } from "@/domain/template/list";
import { TemplateManager, type TemplateManagerItem } from "@/components/templates/TemplateManager";

export const dynamic = "force-dynamic";

/**
 * Vorlagenuebersicht (Phase 13d, Task 4) — Belegvorlagen ueber alle drei Belegarten
 * (INVOICE/QUOTE/DELIVERY_NOTE, src/domain/template/list.ts#listTemplates). Kundennamen
 * werden in EINEM Bulk-Query fuer die ganze Seite aufgeloest (kein N+1) — `customerId` ist
 * bewusst kein FK (Kunde darf geloescht/archiviert sein, siehe prisma/schema.prisma),
 * ein fehlender Treffer zeigt dann "—" statt eines Fehlers.
 */
const PAGE_SIZE = 50;

export default async function VorlagenPage({ searchParams }: { searchParams: Promise<{ q?: string; offset?: string }> }) {
  const { q: rawQ, offset: rawOffset } = await searchParams;
  const q = searchParam(rawQ);
  const org = await getActiveOrg();
  const templates = await listTemplates(org.id);

  const customerIds = [...new Set(templates.map((t) => t.customerId).filter((id): id is string => id != null))];
  const customers = customerIds.length
    ? await dbInternal.customer.findMany({ where: { orgId: org.id, id: { in: customerIds } }, select: { id: true, name: true } })
    : [];
  const customerNameById = new Map(customers.map((c) => [c.id, c.name]));

  const items: TemplateManagerItem[] = templates.map((t) => ({
    id: t.id,
    name: t.name,
    docType: t.docType,
    kind: t.kind,
    customerName: t.customerId ? (customerNameById.get(t.customerId) ?? null) : null,
    usageCount: t.usageCount,
    lastUsedAt: t.lastUsedAt,
  }));
  // `customerId` ist kein FK: der Kundenname steht erst hier fest, deshalb Suche und Seitenschnitt nach dem Laden.
  const needle = q.toLowerCase();
  const hits = needle ? items.filter((t) => t.name.toLowerCase().includes(needle) || (t.customerName ?? "").toLowerCase().includes(needle)) : items;
  const offset = Math.max(0, Math.floor(Number(rawOffset ?? "0")) || 0);

  return (
    <div className="space-y-6">
      <PageHeader title="Vorlagen" subtitle={`${hits.length} ${hits.length === 1 ? "Vorlage" : "Vorlagen"}`} />
      <p className="text-sm text-ink-muted">
        Wiederverwendbare Positionen und Kopf-Metadaten eines Belegs — über „Als Vorlage speichern“ im Beleg-Menü angelegt, hier zu einem neuen
        Entwurf verarbeitet.
      </p>
      {(q !== "" || items.length > 0) && <ListSearch basePath="/vorlagen" q={q} placeholder="Suche nach Name, Kunde…" />}
      <TemplateManager templates={hits.slice(offset, offset + PAGE_SIZE)} emptyText={items.length > 0 ? "Keine Vorlagen zu dieser Suche." : undefined} />
      <Pagination basePath="/vorlagen" searchParams={{ q }} total={hits.length} limit={PAGE_SIZE} offset={offset} />
    </div>
  );
}
