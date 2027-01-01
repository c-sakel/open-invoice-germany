import { IfAllowed } from "@/components/auth/RoleProvider";
import Link from "next/link";
import { AllowedLink } from "@/components/auth/AllowedLink";
import { buttonClass } from "@/components/ui/Button";
import { chipClass } from "@/components/ui/chip";
import { PageHeader } from "@/components/PageHeader";
import { CsvLink } from "@/components/ui/CsvLink";
import { StatusBadge } from "@/components/StatusBadge";
import { getActiveOrg } from "@/lib/org";
import { dbInternal } from "@/lib/db";
import { ensureCustomerNumbers } from "@/domain/numbering/ranges";
import { ArchiveCustomerButton } from "./ArchiveCustomerButton";
import { Pagination } from "@/components/list/Pagination";
import { CUSTOMER_LIST_PAGE_SIZE, listCustomersPage } from "@/domain/customer/list";
import { customerListPageSchema } from "@/schemas/customer-list";
import { Avatar } from "@/components/ui/Avatar";
import { DataTable, nameCellCls } from "@/components/ui/DataTable";
import { ListSearch } from "@/components/list/ListSearch";
import { CONTACT_ROLE_LABEL } from "@/domain/customer/roles";
import { dropInvalidFilterKeys, listHref } from "@/lib/list-query";
import { searchParam } from "@/schemas/list-search";

export const dynamic = "force-dynamic";

const ROLE_TABS = [
  { value: undefined, label: "Alle" },
  { value: "kunden", label: "Kunden" },
  { value: "lieferanten", label: "Lieferanten" },
] as const;

export default async function KundenPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const raw = { q: searchParam(sp.q), offset: sp.offset || undefined, archiviert: sp.archiviert || undefined, rolle: sp.rolle || undefined };
  const parsed = customerListPageSchema.safeParse(raw);
  // Ein ungueltiger Wert aus der Adresszeile verwirft nur sich selbst, nicht die Suche.
  const input = parsed.success ? parsed.data : customerListPageSchema.parse(dropInvalidFilterKeys(raw, parsed.error));
  const query = input.q ?? "";
  const filters = { q: query, archiviert: input.archiviert, rolle: input.rolle };
  const filtered = query !== "" || input.rolle !== undefined;

  let page: Awaited<ReturnType<typeof listCustomersPage>> = { rows: [], total: 0, limit: CUSTOMER_LIST_PAGE_SIZE, offset: 0, q: query };
  const org = await getActiveOrg().catch(() => null);
  // Ohne eingerichtete Organisation gibt es keine Kunden, die Liste bleibt leer. Alle uebrigen
  // Fehler (Datenbank, Validierung) gehen an die Fehlerseite statt als "0 Kunden" angezeigt zu werden.
  if (org) {
    // Selbstheilung (Phase 7, §34): Bestandskunden ohne Kundennummer bekommen beim ersten
    // Laden der Liste eine — idempotent, kein Effekt bei bereits vergebenen Nummern.
    // Die Abfrage nach fehlenden Nummern ist billiger als der Heilungslauf: nur bei Bedarf aufrufen.
    const withoutNumber = await dbInternal.customer.findFirst({ where: { orgId: org.id, customerNumber: null }, select: { id: true } });
    if (withoutNumber) await ensureCustomerNumbers(org.id);
    page = await listCustomersPage(org.id, input);
  }
  const customers = page.rows;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Kunden und Lieferanten"
        subtitle={`${page.total} ${page.total === 1 ? "Kontakt" : "Kontakte"}`}
        actions={
          <>
            <CsvLink href={listHref("/api/exports/kunden.csv", filters)} what="Kunden" />
            <IfAllowed href="/kunden/import">
              <Link href="/kunden/import" className={buttonClass("quiet", "sm")}>
                Importieren
              </Link>
            </IfAllowed>
            <IfAllowed href="/kunden/neu">
              <Link href="/kunden/neu" className={buttonClass("primary")}>
                Neuer Kunde
              </Link>
            </IfAllowed>
          </>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-ink-muted">
          Ein Kontakt kann Kunde und Lieferant zugleich sein. Die Rolle ergibt sich aus den Belegen: Lieferant ist, wem ein Eingangsbeleg zugeordnet ist.
        </p>
        <Link href={listHref("/kunden", { ...filters, archiviert: input.archiviert ? undefined : "1" })} className="text-sm font-medium text-pen hover:underline">
          {input.archiviert ? "Archivierte ausblenden" : "Archivierte anzeigen"}
        </Link>
      </div>

      <nav aria-label="Rolle" className="flex flex-wrap gap-2 text-sm">
        {ROLE_TABS.map((t) => (
          <Link
            key={t.label}
            href={listHref("/kunden", { ...filters, rolle: t.value })}
            aria-current={t.value === input.rolle ? "page" : undefined}
            className={chipClass(t.value === input.rolle)}
          >
            {t.label}
          </Link>
        ))}
      </nav>

      <ListSearch basePath="/kunden" q={query} placeholder="Suche nach Name, Nr., E-Mail, Ort, USt-IdNr.…" keep={{ archiviert: input.archiviert, rolle: input.rolle }} />

      <div className="card p-2 sm:p-3">
        <DataTable
          caption="Kunden und Lieferanten"
          rows={customers}
          rowKey={(c) => c.id}
          empty={
            filtered || page.total > 0
              ? { text: "Keine Kontakte zu dieser Suche oder diesem Filter.", action: { label: "Alle anzeigen", href: "/kunden" } }
              : { text: "Noch keine Kunden. Lege deinen ersten Kunden an.", action: { label: "Neu anlegen", href: "/kunden/neu" } }
          }
          columns={[
            { key: "nr", header: "Nr.", mobile: "meta", cell: (c) => <span className="whitespace-nowrap text-ink-muted">{c.customerNumber ?? "—"}</span> },
            {
              key: "name",
              header: "Name",
              mobile: "title",
              cell: (c) => (
                <span className="flex items-center gap-3">
                  <Avatar name={c.name} />
                  <span className="min-w-0">
                    <AllowedLink prefetch={false} href={`/kunden/${c.id}`} className={`${nameCellCls} font-medium text-pen hover:underline`}>
                      {c.name}
                    </AllowedLink>
                    {c.isArchived && <span className="ml-2 inline-block"><StatusBadge status="ARCHIVED" /></span>}
                  </span>
                </span>
              ),
            },
            { key: "city", header: "Ort", mobile: "meta", cell: (c) => <span className="text-ink-soft">{c.city}</span> },
            { key: "role", header: "Rolle", mobile: "meta", cell: (c) => <span className="text-ink-soft">{CONTACT_ROLE_LABEL[c.role]}</span> },
            { key: "type", header: "Typ", mobile: "hidden", wideOnly: true, cell: (c) => <span className="text-ink-soft">{c.type === "BUSINESS" ? "B2B" : "B2C"}</span> },
            {
              key: "contact",
              header: "Standardkontakt",
              mobile: "hidden",
              wideOnly: true,
              cell: (c) => <span className="text-ink-soft">{c.contacts[0] ? `${c.contacts[0].firstName} ${c.contacts[0].lastName}` : "—"}</span>,
            },
            { key: "vat", header: "USt-IdNr.", mobile: "hidden", cell: (c) => <span className="text-ink-muted">{c.vatId ?? "—"}</span> },
            {
              key: "action",
              header: "Aktion",
              align: "right",
              mobile: "action",
              // Einen Weg zurueck aus dem Archiv gibt es nicht: archivierte Kunden zeigen nur das Kennzeichen am Namen.
              cell: (c) => (c.isArchived ? <span className="text-xs text-ink-muted">—</span> : <ArchiveCustomerButton id={c.id} name={c.name} />),
            },
          ]}
        />
        <Pagination basePath="/kunden" searchParams={filters} total={page.total} limit={page.limit} offset={page.offset} />
      </div>
    </div>
  );
}
