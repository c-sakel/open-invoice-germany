import { IfAllowed } from "@/components/auth/RoleProvider";
import Link from "next/link";
import { notFound } from "next/navigation";
import { pageRights, withoutInternal } from "@/lib/auth/viewer-access";
import { getActiveOrg } from "@/lib/org";
import { effectiveTaxScheme } from "@/lib/small-business";
import { dbInternal } from "@/lib/db";
import { StatusBadge } from "@/components/StatusBadge";
import { DocumentActions } from "@/components/DocumentActions";
import { DocumentActionsMenuItems } from "@/components/DocumentActionsMenu";
import { ConvertMenu } from "@/components/ConvertMenu";
import { availableActions } from "@/domain/document/actions";
import { ActionMenu, ActionMenuItem, ActionMenuSeparator } from "@/components/detail/ActionMenu";
import { DocumentChain } from "@/components/DocumentChain";
import { SendEmailDialog } from "@/components/SendEmailDialog";
import { EmailHistory } from "@/components/EmailHistory";
import { AttachmentPanel } from "@/components/AttachmentPanel";
import { getAccessViewer } from "@/lib/auth/viewer-access";
import { attachmentPanelData, maySeeRemovedAttachments } from "@/domain/attachment/manage";
import { PrintOptionsPanel } from "@/components/PrintOptionsPanel";
import { loadPrintSettings, effectivePrintOptions } from "@/domain/settings/print";
import { printOptionsOverrideSchema } from "@/schemas";
import { listLayouts } from "@/lib/pdf/layouts/registry";
import { DocumentTimeline } from "@/components/DocumentTimeline";
import { DocumentDetailLayout } from "@/components/detail/DocumentDetailLayout";
import { DetailNav } from "@/components/detail/DetailNav";
import { PdfStack } from "@/components/detail/PdfStack";
import { CollapsibleSection } from "@/components/detail/CollapsibleSection";
import { InternalNotesBox } from "@/components/detail/InternalNotesBox";
import { loadNeighbors } from "@/domain/document/neighbors";
import { listTags } from "@/domain/tag/manage";
import { tagsForDocuments } from "@/domain/tag/list";
import { SaveTemplateDialog } from "@/components/templates/SaveTemplateDialog";
import { DeliveryNoteStatusCard } from "./_parts/DeliveryNoteStatusCard";
import { DeliveryNoteLines } from "./_parts/DeliveryNoteLines";
import { loadDeliveryNoteSource } from "@/domain/delivery-note/source";
import { buttonClass } from "@/components/ui/Button";

export const dynamic = "force-dynamic";

// B11 (Fix-Welle): Client-seitige Kopie von DELIVERY_NOTE_STATUS_ALLOWED
// (src/domain/invoice/partial.ts, dort nicht importierbar wegen dbInternal) — steuert
// nur, ob der ConvertMenu-Einstieg angeboten wird, die eigentliche Pruefung bleibt
// serverseitig (409 bei Regelverstoss).
const DELIVERY_NOTE_PARTIAL_INVOICE_STATUSES = new Set(["CREATED", "SENT", "DELIVERED"]);

export default async function LieferscheinDetail({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ liste?: string | string[] }>;
}) {
  const { id } = await params;
  const liste = firstOf((await searchParams).liste);
  const org = await getActiveOrg();
  const found = await dbInternal.deliveryNote.findFirst({
    where: { id, orgId: org.id },
    include: { lines: { orderBy: { position: "asc" } }, customer: true },
  });
  if (!found) notFound();
  const dn = withoutInternal(await pageRights(), found, "internalNotes");

  const archived = dn.archivedAt !== null;
  const attachments = await attachmentPanelData(org.id, "DELIVERY_NOTE", dn.id, maySeeRemovedAttachments((await getAccessViewer())?.role));
  // Phase 13d, Task 4: TEMPLATE_SAVE ist unabhaengig vom Status verfuegbar (siehe
  // src/domain/document/actions.ts#deliveryNoteActions). Tags der Details-Karte
  // (Fix-Welle 1, should 5) — vorhandene Zuordnungen plus die volle Tag-Liste der Organisation.
  const canSaveTemplate = availableActions({ kind: "DELIVERY_NOTE", type: "DELIVERY_NOTE", status: dn.status, isDraft: dn.status === "DRAFT" }).includes(
    "TEMPLATE_SAVE",
  );
  const [allTags, docTags] = await Promise.all([listTags(org.id), tagsForDocuments(org.id, "DELIVERY_NOTE", [dn.id])]);
  const deliveryNoteTags = docTags.get(dn.id) ?? [];
  const printSettings = await loadPrintSettings(org.id);
  const effectivePrint = effectivePrintOptions(printSettings, dn.printOptionsJson);
  let printOverride: ReturnType<typeof printOptionsOverrideSchema.parse> = {};
  try {
    printOverride = printOptionsOverrideSchema.parse(dn.printOptionsJson ? JSON.parse(dn.printOptionsJson) : {});
  } catch {
    printOverride = {};
  }
  // B11 (Fix-Welle): Teilrechnung-Einstieg nur in einem abrechenbaren Status; Anteils-
  // Modi (PERCENT/NET_AMOUNT/GROSS_AMOUNT) nur, wenn ALLE Positionen einen Preis tragen
  // (preisloser Lieferschein ist der Normalfall, `showPrices` defaultet auf false).
  const canBillDeliveryNote = DELIVERY_NOTE_PARTIAL_INVOICE_STATUSES.has(dn.status);
  const allowShareModes = dn.lines.length > 0 && dn.lines.every((l) => l.unitNetPriceCents != null);

  const source = await loadDeliveryNoteSource(org.id, dn);
  const sourceLabel =
    source &&
    (dn.sourceType === "QUOTE"
      ? { href: `/dokumente/${dn.sourceId}`, text: source.number ?? "Quelldokument" }
      : { href: `/rechnungen/${dn.sourceId}`, text: source.number ?? "Quellrechnung" });

  const { prevId, nextId, backQuery } = await loadNeighbors("DELIVERY_NOTE", org.id, id, liste);
  const navHref = (targetId: string) => `/lieferscheine/${targetId}${liste ? `?liste=${encodeURIComponent(liste)}` : ""}`;

  const title = `Lieferschein ${dn.number ?? "(Entwurf)"}`;

  return (
    <DocumentDetailLayout
      nav={
        <DetailNav
          backHref={`/lieferscheine${backQuery ? `?${backQuery}` : ""}`}
          backLabel="Lieferscheine"
          prevHref={prevId ? navHref(prevId) : null}
          nextHref={nextId ? navHref(nextId) : null}
        />
      }
      title={title}
      badges={
        <>
          <StatusBadge status={dn.status} />
          {archived && <span className="inline-block rounded bg-rule-strong px-2 py-0.5 text-xs font-medium text-ink-soft">Archiviert</span>}
        </>
      }
      actions={
        <>
          {/* Fix-Welle I2: kompakte Kopfzeile — nur der erste verfuegbare Statusuebergang;
              der Rest wandert per DocumentActionsMenuItems ins "Mehr"-Menue. */}
          <DocumentActions type="DELIVERY_NOTE" id={dn.id} status={dn.status} archived={archived} editHref={`/lieferscheine/${dn.id}/bearbeiten`} variant="compact" cancelInfo={{ noun: "Lieferschein", number: dn.number }} />
          {dn.number && (
            <a
              href={`/api/delivery-notes/${dn.id}/pdf`}
              target="_blank"
              className={buttonClass("secondary", "sm")}
            >
              PDF
            </a>
          )}
          {dn.status !== "DRAFT" && <SendEmailDialog docType="DELIVERY_NOTE" docId={dn.id} />}
          <IfAllowed>
            {/* S5 (Fix-Welle 1, Spec C "Primäraktion je Status"): "Neue Rechnung" steht auf
                JEDER Belegseite zusaetzlich als sekundaerer Link zur Verfuegung — bisher nur
                auf der Rechnungsseite selbst umgesetzt. */}
            <Link
              href={`/rechnungen/neu?customerId=${dn.customer.id}`}
              className={buttonClass("secondary", "sm")}
            >
              Neue Rechnung
            </Link>
          </IfAllowed>
        </>
      }
      more={
        <IfAllowed>
          <ActionMenu>
            <DocumentActionsMenuItems type="DELIVERY_NOTE" id={dn.id} status={dn.status} archived={archived} cancelInfo={{ noun: "Lieferschein", number: dn.number }} />
            {canSaveTemplate && (
              <ActionMenuItem>
                <SaveTemplateDialog docType="DELIVERY_NOTE" docId={dn.id} defaultName={dn.number ?? undefined} asMenuItem />
              </ActionMenuItem>
            )}
            {/* canBillDeliveryNote (CREATED/SENT/DELIVERED) und status === DRAFT schliessen sich
                gegenseitig aus — hoechstens einer der beiden folgenden Eintraege erscheint,
                der Trenner davor gilt fuer beide gleichermassen. */}
            {(canBillDeliveryNote || dn.status === "DRAFT") && <ActionMenuSeparator />}
            {canBillDeliveryNote && (
              <ActionMenuItem>
                {/* B11 (Fix-Welle): Teilrechnung aus Lieferschein — Share-Modi nur, wenn
                      alle Positionen einen Preis tragen. */}
                  <ConvertMenu
                    asMenuItem
                    sourceType="DELIVERY_NOTE"
                    sourceId={dn.id}
                    showToDeliveryNote={false}
                    showPartialInvoice={canBillDeliveryNote}
                    allowShareModesInPartialInvoice={allowShareModes}
                  />
              </ActionMenuItem>
            )}
            {dn.status === "DRAFT" && (
              <ActionMenuItem>
                <a href="#druckoptionen">Druckoptionen</a>
              </ActionMenuItem>
            )}
          </ActionMenu>
        </IfAllowed>
      }
      notice={
        <>
          {dn.status === "DRAFT" && (
            <div className="rounded-md bg-seal-tint/12 p-3 text-sm text-seal">
              Entwurf — noch keine Nummer. Erst mit „Lieferschein erstellen&rdquo; wird eine Belegnummer vergeben.
            </div>
          )}
          {sourceLabel && (
            <p className="text-sm text-ink-soft">
              Bezugsbeleg:{" "}
              <Link href={sourceLabel.href} className="font-medium text-pen hover:underline">
                {sourceLabel.text}
              </Link>
            </p>
          )}
        </>
      }
      pdf={
        <PdfStack
          src={dn.number ? `/api/delivery-notes/${dn.id}/pdf` : null}
          title={`${title} — PDF`}
          emptyText="Entwurf — das PDF entsteht mit der Nummernvergabe („Lieferschein erstellen“)."
        />
      }
      aside={
        <>
          <DeliveryNoteStatusCard dn={dn} tags={deliveryNoteTags} tagOptions={allTags} />
          <AttachmentPanel
            docType="DELIVERY_NOTE"
            docId={dn.id}
            {...attachments}
          />
          <DocumentChain orgId={org.id} type="DELIVERY_NOTE" id={dn.id} />
        </>
      }
    >
      <InternalNotesBox notes={dn.internalNotes} />

      <CollapsibleSection title="Positionen" summary={`${dn.lines.length} ${dn.lines.length === 1 ? "Position" : "Positionen"}`}>
        <div className="space-y-4">
          {dn.headerText && <p className="whitespace-pre-line text-sm text-ink-soft">{dn.headerText}</p>}
          <DeliveryNoteLines
            lines={dn.lines}
            currency={source?.currency ?? "EUR"}
            showArticleNumber={dn.showArticleNumber}
            showDescription={dn.showDescription}
            showPrices={dn.showPrices}
            showTax={dn.showTax && effectiveTaxScheme(org) !== "KLEINUNTERNEHMER"}
          />
          {dn.footerText && <p className="whitespace-pre-line text-sm text-ink-soft">{dn.footerText}</p>}
          {dn.notes && <p className="text-sm text-ink-soft">{dn.notes}</p>}
        </div>
      </CollapsibleSection>

      <IfAllowed>
        {dn.status === "DRAFT" && (
          <div id="druckoptionen">
            <PrintOptionsPanel docId={dn.id} apiKind="delivery-notes" effective={effectivePrint} initialOverride={printOverride} layouts={listLayouts()} />
          </div>
        )}
      </IfAllowed>

      <EmailHistory docType="DELIVERY_NOTE" docId={dn.id} />

      <section className="space-y-3">
        <h2 className="font-semibold text-ink">Zeitstrahl</h2>
        <DocumentTimeline kind="DELIVERY_NOTE" docId={dn.id} />
      </section>
    </DocumentDetailLayout>
  );
}

// M11 (Fix-Welle): Next liefert bei doppeltem `?liste=`-Query-Parameter ein `string[]` statt
// `string` — dieselbe Ableitung wie auf den Listenseiten (z. B. `rechnungen/page.tsx`).
function firstOf(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}
