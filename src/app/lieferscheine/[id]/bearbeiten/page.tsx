import { PRODUCT_OPTIONS_LIMIT } from "@/lib/editor/constants";
import { notFound, redirect } from "next/navigation";
import { getActiveOrg } from "@/lib/org";
import { dbInternal } from "@/lib/db";
import { DocumentEditor } from "@/components/editor/DocumentEditor";
import { draftFromDeliveryNote } from "@/lib/editor/draft";
import { deliveryNoteInitial } from "@/lib/editor/initial";
import { loadEditorCustomerBootstrap } from "@/domain/customer/lookup";
import { loadDocumentSettings } from "@/domain/document/settings";
import { listAttachments } from "@/domain/attachment/manage";
import { listLayouts } from "@/lib/pdf/layouts/registry";
import { deliveryNoteScheme } from "@/lib/small-business";
import { EDITOR_PRODUCT_SELECT } from "@/domain/product/lookup";

export const dynamic = "force-dynamic";

export default async function LieferscheinBearbeitenPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const org = await getActiveOrg();

  const dn = await dbInternal.deliveryNote.findFirst({
    where: { id, orgId: org.id },
    include: { lines: { orderBy: { position: "asc" } } },
  });
  if (!dn) notFound();
  // Nur Entwuerfe sind bearbeitbar (GoBD): erstellte Lieferscheine sind festgeschrieben.
  if (dn.status !== "DRAFT") redirect(`/lieferscheine/${id}`);

  const [bootstrap, products, attachments, docSettings] = await Promise.all([
    // Nur der Kunde des Entwurfs (auch archiviert) samt Kontakten/Adressen.
    loadEditorCustomerBootstrap(org.id, dn.customerId, true),
    dbInternal.product.findMany({
      where: { orgId: org.id, isArchived: false },
      select: EDITOR_PRODUCT_SELECT,
      orderBy: { name: "asc" },
      take: PRODUCT_OPTIONS_LIMIT,
    }),
    listAttachments(org.id, "DELIVERY_NOTE", dn.id),
    loadDocumentSettings(org.id),
  ]);

  const { customers, contacts, addresses } = bootstrap;

  return (
    <DocumentEditor
      mode="DELIVERY_NOTE"
      initial={draftFromDeliveryNote(deliveryNoteInitial(dn), docSettings.taxRates, deliveryNoteScheme(org))}
      customers={customers}
      products={products}
      taxRates={docSettings.taxRates}
      contacts={contacts}
      addresses={addresses}
      layouts={listLayouts()}
      attachments={attachments.map((a) => ({ id: a.id, filename: a.filename, mime: a.mime, sizeBytes: a.sizeBytes }))}
      backHref={`/lieferscheine/${id}`}
      title="Lieferschein-Entwurf bearbeiten"
    />
  );
}
