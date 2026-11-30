import Link from "next/link";
import { getActiveOrg } from "@/lib/org";
import { dbInternal } from "@/lib/db";
import { PageHeader } from "@/components/PageHeader";
import { listMissingReceipts } from "@/domain/accounting/bank/receipts";
import { loadBankCatalog } from "@/components/bank/bank-accounting-core";
import { MissingReceiptsList } from "@/components/bank/MissingReceiptsList";
import { ACCOUNTING_DISCLAIMER } from "@/components/accounting/accounting-ui";
import { AccountingError } from "@/domain/accounting/errors";

export const dynamic = "force-dynamic";

export default async function MissingReceiptsPage({ searchParams }: { searchParams: Promise<{ cursor?: string }> }) {
  const org = await getActiveOrg();
  const { cursor } = await searchParams;
  const catalog = await loadBankCatalog(org.id);
  if (!catalog.enabled) {
    return (
      <div className="space-y-6">
        <PageHeader title="Belege fehlen" subtitle={ACCOUNTING_DISCLAIMER} />
        <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">
          Die Buchhaltung ist nicht eingeschaltet.{" "}
          <Link href="/einstellungen/buchhaltung" className="font-medium text-pen hover:underline">
            Zu den Einstellungen
          </Link>
        </p>
      </div>
    );
  }
  let page;
  try {
    page = await listMissingReceipts(org.id, { limit: 50, ...(cursor ? { cursor } : {}) });
  } catch (e) {
    // Ein ungueltiger oder fremder Cursor aus der Adresszeile: von vorn beginnen.
    if (!(e instanceof AccountingError)) throw e;
    page = await listMissingReceipts(org.id, { limit: 50 });
  }
  const categories = (
    await dbInternal.bookingCategory.findMany({ where: { orgId: org.id, direction: "EXPENSE", archived: false }, orderBy: { name: "asc" }, select: { key: true, name: true }, take: 500 })
  ).map((c) => ({ key: c.key, name: c.name }));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Belege fehlen"
        subtitle={`Buchungen mit Belegpflicht, zu denen noch kein Beleg hängt: Beleg verknüpfen oder einen Eigenbeleg erstellen. ${ACCOUNTING_DISCLAIMER}`}
      />
      <MissingReceiptsList rows={page.rows} nextCursor={page.nextCursor} categories={categories} taxCodes={catalog.taxCodes} />
    </div>
  );
}
