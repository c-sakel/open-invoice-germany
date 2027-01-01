import { IfAllowed } from "@/components/auth/RoleProvider";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getActiveOrg } from "@/lib/org";
import { dbInternal } from "@/lib/db";
import { formatCents } from "@/lib/money";
import { effectiveQuoteStatus } from "@/domain/document/status";
import { billingStateFor } from "@/domain/document/billing-state";
import { convertTargets, availableActions } from "@/domain/document/actions";
import { StatusBadge, BillingStateBadge } from "@/components/StatusBadge";
import { DocumentActions } from "@/components/DocumentActions";
import { DocumentActionsMenuItems } from "@/components/DocumentActionsMenu";
import { SendEmailDialog } from "@/components/SendEmailDialog";
import { EmailHistory } from "@/components/EmailHistory";
import { ShareLinkPanel } from "@/components/ShareLinkPanel";
import { AttachmentPanel } from "@/components/AttachmentPanel";
import { ProjectPicker } from "@/components/project/ProjectPicker";
import { projectOptions } from "@/domain/project/manage";
import { TasksCard } from "@/components/task/TasksCard";
import { openTasksFor } from "@/domain/task/tasks";
import { taskWhere } from "@/domain/user-access/visible";
import { getAccessViewer, pageRights, withoutInternal } from "@/lib/auth/viewer-access";
import { berlinDateKey } from "@/lib/berlin-time";
import { attachmentPanelData, maySeeRemovedAttachments } from "@/domain/attachment/manage";
import { LineItemsTable } from "@/components/LineItemsTable";
import { DocumentChain } from "@/components/DocumentChain";
import { DocumentTimeline } from "@/components/DocumentTimeline";
import { DocumentDetailLayout } from "@/components/detail/DocumentDetailLayout";
import { DetailNav } from "@/components/detail/DetailNav";
import { PdfStack } from "@/components/detail/PdfStack";
import { CollapsibleSection } from "@/components/detail/CollapsibleSection";
import { InternalNotesBox } from "@/components/detail/InternalNotesBox";
import { ActionMenu, ActionMenuItem } from "@/components/detail/ActionMenu";
import { NavHint } from "@/components/shell/NavHint";
import { loadNeighbors } from "@/domain/document/neighbors";
import { listTags } from "@/domain/tag/manage";
import { tagsForDocuments } from "@/domain/tag/list";
import { SaveTemplateDialog } from "@/components/templates/SaveTemplateDialog";
import type { EmailDocType } from "@/schemas/email";
import { DocumentStatusCard } from "./_parts/DocumentStatusCard";
import { ConvertToInvoiceButton } from "@/components/ConvertToInvoiceButton";
import { DocumentMoreMenu } from "./_parts/DocumentMoreMenu";
import { buttonClass } from "@/components/ui/Button";

export const dynamic = "force-dynamic";

const KIND_TITLE: Record<string, string> = {
  ANGEBOT: "Angebot",
  AUFTRAGSBESTAETIGUNG: "Auftragsbestätigung",
  PROFORMA: "Proforma-Rechnung",
};
// Plural fuers Zurueck-Label der DetailNav (11a-M12-Nachbar, Task-4-Ruling).
const KIND_TITLE_PLURAL: Record<string, string> = {
  ANGEBOT: "Angebote",
  AUFTRAGSBESTAETIGUNG: "Auftragsbestätigungen",
  PROFORMA: "Proforma",
};

export default async function DokumentDetail({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ liste?: string | string[] }>;
}) {
  const { id } = await params;
  const liste = firstOf((await searchParams).liste);
  const org = await getActiveOrg();
  const found = await dbInternal.quote.findFirst({
    where: { id, orgId: org.id },
    include: { lines: { orderBy: { position: "asc" } }, customer: true, contactPerson: true, billingAddress: true },
  });
  if (!found) notFound();
  const q = withoutInternal(await pageRights(), found, "internalNotes");
  const isSmallBusiness = q.taxScheme === "KLEINUNTERNEHMER";

  const status = effectiveQuoteStatus({ status: q.status, validUntil: q.validUntil });
  const billing = q.kind !== "PROFORMA" ? await billingStateFor(org.id, "QUOTE", q.id) : null;
  // Task 7 ("eine Aktionsmatrix"): einzige Quelle fuer AB-/Rechnungs-/Lieferschein-Sichtbarkeit —
  // ersetzt die vier lokalen Status-Sets, die hier vorher standen (RowActionsMenu nutzt dieselbe
  // Funktion).
  const convert = convertTargets({
    kind: "QUOTE",
    type: q.kind,
    status,
    isDraft: status === "DRAFT",
    convertedToInvoiceId: q.convertedToInvoiceId,
    hasBilling: billing != null && billing.state !== "NONE",
  });
  // Task 4: Teil-/Abschlags-/Schlussrechnung nur fuer Angebot/AB, solange noch nicht voll
  // abgerechnet — Teil- und Abschlagsrechnungen werden nie gemischt (Task-2-Ruling).
  // Fix-Welle M5: eigenstaendig aus `billing` gebildet statt `convert.deliveryNote`
  // gleichzusetzen — seit M5 folgt `convert.deliveryNote` der serverseitigen Regel in
  // `convert.ts` (Status, unabhaengig vom Abrechnungsstand), waehrend Teil-/Abschlags-
  // rechnungen weiterhin nur bis zur vollen Abrechnung sinnvoll sind. `billing` ist nur
  // fuer Angebot/AB gesetzt (PROFORMA: `null` oben) — deckt die Kind-Einschraenkung mit ab.
  // Task 5 (Smoke-Befund): `billing.state` allein blendete Teilrechnung/Abschlagsrechnung
  // NICHT aus, sobald das Angebot storniert/abgelehnt war — server-seitig lehnen
  // createPartialInvoice/createDownpaymentInvoice (QUOTE_STATUS_ALLOWED = DRAFT/SENT/
  // ACCEPTED, `src/domain/invoice/{partial,downpayment}.ts`) das zwar mit 409 ab, das Menue
  // bot den Einstieg aber weiterhin sichtbar an. `status` ist der ueber effectiveQuoteStatus
  // gebildete Wert — fuer CANCELLED/REJECTED deckungsgleich mit dem rohen `quote.status`,
  // den die Domainfunktionen pruefen (effectiveQuoteStatus veraendert nur DRAFT/SENT bei
  // abgelaufenem validUntil zu EXPIRED, das die Domainfunktionen serverseitig ueber den
  // weiterhin rohen DRAFT/SENT-Wert zulassen — hier deshalb bewusst NICHT zusaetzlich
  // ausgeschlossen, sonst Diskrepanz zum tatsaechlich erlaubten Server-Verhalten).
  const canBillQuote = billing != null && billing.state !== "FULL" && status !== "CANCELLED" && status !== "REJECTED";
  const hasPartialInvoices = billing != null && billing.state === "PARTIAL" && billing.downpaymentGrossCents === 0;
  const hasDownpayments = billing != null && billing.downpaymentGrossCents > 0;
  const archived = q.archivedAt !== null;
  const attachments = await attachmentPanelData(org.id, "QUOTE", q.id, maySeeRemovedAttachments((await getAccessViewer())?.role));
  const tasks = await openTasksFor(org.id, { type: "QUOTE", id: q.id }, taskWhere(await pageRights()));

  // Phase 13d, Task 4: TEMPLATE_SAVE ist unabhaengig vom Status verfuegbar (siehe
  // src/domain/document/actions.ts#quoteActions) — ueber availableActions statt einer
  // eigenen, zweiten Bedingung ermittelt.
  const canSaveTemplate = availableActions({ kind: "QUOTE", type: q.kind, status, isDraft: status === "DRAFT" }).includes("TEMPLATE_SAVE");
  // Tags der Details-Karte (Fix-Welle 1, should 5) — vorhandene Zuordnungen plus die volle
  // Tag-Liste der Organisation (Auswahlfeld in TagPicker).
  const [allTags, docTags] = await Promise.all([listTags(org.id), tagsForDocuments(org.id, "QUOTE", [q.id])]);
  const quoteTags = docTags.get(q.id) ?? [];

  const { prevId, nextId, backQuery } = await loadNeighbors("QUOTE", org.id, id, liste);
  const navHref = (targetId: string) => `/dokumente/${targetId}${liste ? `?liste=${encodeURIComponent(liste)}` : ""}`;

  const title = `${KIND_TITLE[q.kind] ?? "Dokument"} ${q.number ?? "(Entwurf)"}`;

  return (
    <>
      <NavHint href={`/dokumente?kind=${q.kind}`} />
      <DocumentDetailLayout
        nav={
          <DetailNav
            backHref={`/dokumente${backQuery ? `?${backQuery}` : ""}`}
            backLabel={KIND_TITLE_PLURAL[q.kind] ?? "Dokumente"}
            prevHref={prevId ? navHref(prevId) : null}
            nextHref={nextId ? navHref(nextId) : null}
          />
        }
        title={title}
        badges={
          <>
            <StatusBadge status={status} />
            {billing && <BillingStateBadge state={billing.state} billedPermille={billing.billedPermille} />}
            {archived && <span className="inline-block rounded bg-rule-strong px-2 py-0.5 text-xs font-medium text-ink-soft">Archiviert</span>}
            {q.snapshotSource === "MIGRATION" && (
              <span className="inline-block rounded bg-seal-tint/12 px-2 py-0.5 text-xs font-medium text-seal">
                Adressstand per Migration eingefroren
              </span>
            )}
          </>
        }
        actions={
          <>
            {/* Fix-Welle I2: kompakte Kopfzeile — nur Bearbeiten + der erste verfuegbare
                Statusuebergang; der Rest wandert per DocumentActionsMenuItems ins "Mehr"-Menue. */}
            <DocumentActions type="QUOTE" id={q.id} status={status} archived={archived} editHref={`/dokumente/${q.id}/bearbeiten`} variant="compact"
              cancelInfo={{ noun: KIND_TITLE[q.kind] ?? "Beleg", number: q.number, linkedInvoices: (billing != null && billing.invoiceIds.length > 0) || q.convertedToInvoiceId !== null }}
            />
            <a
              href={`/api/documents/${q.id}/pdf`}
              target="_blank"
              className={buttonClass("secondary", "sm")}
            >
              PDF
            </a>
            <SendEmailDialog docType={q.kind as EmailDocType} docId={q.id} />
            <IfAllowed>
              {/* Der naechste Schritt am Angebot: Rechnung mit allen Positionen, sonst der Weg zur schon erstellten. */}
              {convert.invoice ? (
                <ConvertToInvoiceButton quoteId={q.id} />
              ) : q.convertedToInvoiceId !== null ? (
                <Link href={`/rechnungen/${q.convertedToInvoiceId}`} className={buttonClass("secondary", "sm")}>
                  Zur Rechnung
                </Link>
              ) : null}
            </IfAllowed>
          </>
        }
        more={
          <IfAllowed>
            <ActionMenu>
              <DocumentActionsMenuItems
                type="QUOTE"
                id={q.id}
                status={status}
                archived={archived}
                cancelInfo={{ noun: KIND_TITLE[q.kind] ?? "Beleg", number: q.number, linkedInvoices: (billing != null && billing.invoiceIds.length > 0) || q.convertedToInvoiceId !== null }}
              />
              {canSaveTemplate && (
                <ActionMenuItem>
                  <SaveTemplateDialog docType="QUOTE" docId={q.id} defaultName={q.number ?? undefined} asMenuItem />
                </ActionMenuItem>
              )}
              <DocumentMoreMenu
                quoteId={q.id}
                convertedToInvoiceId={q.convertedToInvoiceId}
                showToOrderConfirmation={convert.orderConfirmation}
                showToInvoice={convert.invoice}
                showToDeliveryNote={convert.deliveryNote}
                // Task 4 (Phase 5, §13-15 UStG): nur solange die Gesamtleistung noch nicht voll
                // abgerechnet ist; hasDownpayments/hasPartialInvoices blenden hier nur die
                // jeweils andere Art aus, die endgueltige Pruefung bleibt serverseitig (409).
                showPartialInvoice={canBillQuote && !hasDownpayments}
                showDownpaymentInvoice={canBillQuote && !hasPartialInvoices}
                showFinalInvoice={billing != null && hasDownpayments && !billing.hasActiveFinal}
              />
            </ActionMenu>
          </IfAllowed>
        }
        notice={
          q.kind === "PROFORMA" ? (
            <div className="rounded-md bg-seal-tint/12 p-3 text-sm text-seal">
              Proforma-Rechnung — keine Rechnung im Sinne des § 14 UStG, berechtigt nicht zum Vorsteuerabzug.
            </div>
          ) : billing && billing.viaChain.length > 0 ? (
            <div className="rounded-md bg-seal-tint/12 p-3 text-sm text-seal">
              {billing.viaChain.map((d) => (
                <p key={d.id}>
                  Ganz oder teilweise berechnet über {KIND_TITLE[d.kind] ?? "Beleg"}{" "}
                  <Link className="underline" href={`/dokumente/${d.id}`}>{d.number ?? "(Entwurf)"}</Link>:{" "}
                  {d.invoices.map((i, n) => (
                    <span key={i.id}>
                      {n > 0 && ", "}
                      <Link className="underline" href={`/rechnungen/${i.id}`}>{i.number ?? "Rechnungsentwurf"}</Link>
                    </span>
                  ))}
                  . Die Leistung wird nur einmal berechnet.
                </p>
              ))}
            </div>
          ) : undefined
        }
        pdf={<PdfStack src={`/api/documents/${q.id}/pdf`} title={`${title} — PDF`} />}
        aside={
          <>
            <DocumentStatusCard q={q} status={status} tags={quoteTags} tagOptions={allTags} />
            {q.kind === "ANGEBOT" && (status === "DRAFT" || status === "SENT" || status === "EXPIRED") && (
              <ShareLinkPanel documentId={q.id} />
            )}
            <AttachmentPanel
              docType="QUOTE"
              docId={q.id}
              {...attachments}
            />
            <ProjectPicker kind="QUOTE" docId={q.id} current={q.projectId} options={await projectOptions(org.id, q.projectId)} customerId={q.customerId} />
            <TasksCard link={{ type: "QUOTE", id: q.id }} tasks={tasks} today={berlinDateKey(new Date())} />
            <DocumentChain orgId={org.id} type="QUOTE" id={q.id} />
          </>
        }
      >
        <InternalNotesBox notes={q.internalNotes} />

        <CollapsibleSection
          title="Positionen"
          summary={`${q.lines.length} ${q.lines.length === 1 ? "Position" : "Positionen"} · ${isSmallBusiness ? "" : "Netto "}${formatCents(q.netTotalCents, q.currency)}`}
        >
          <div className="space-y-4">
            {q.headerText && <p className="whitespace-pre-line text-sm text-ink-soft">{q.headerText}</p>}
            <LineItemsTable lines={q.lines} currency={q.currency} hideTax={isSmallBusiness} />
            <div className="ml-auto max-w-xs space-y-1 text-sm">
              {!isSmallBusiness && (
                <>
                  <div className="flex justify-between">
                    <span className="text-ink-soft">Netto</span>
                    <span className="tabular font-medium">{formatCents(q.netTotalCents, q.currency)}</span>
                  </div>
                  <div className="flex justify-between text-ink-soft">
                    <span>zzgl. USt</span>
                    <span className="tabular">{formatCents(q.taxTotalCents, q.currency)}</span>
                  </div>
                </>
              )}
              <div className="flex justify-between border-t border-rule pt-1 text-base font-semibold">
                <span>Gesamt</span>
                <span className="tabular">{formatCents(q.grossTotalCents, q.currency)}</span>
              </div>
            </div>
            {q.footerText && <p className="whitespace-pre-line text-sm text-ink-soft">{q.footerText}</p>}
            {q.notes && <p className="text-sm text-ink-soft">{q.notes}</p>}
          </div>
        </CollapsibleSection>

        <EmailHistory docType={q.kind as EmailDocType} docId={q.id} />

        <section className="space-y-3">
          <h2 className="font-semibold text-ink">Zeitstrahl</h2>
          <DocumentTimeline kind="QUOTE" docId={q.id} />
        </section>
      </DocumentDetailLayout>
    </>
  );
}

// M11 (Fix-Welle): Next liefert bei doppeltem `?liste=`-Query-Parameter ein `string[]` statt
// `string` — dieselbe Ableitung wie auf den Listenseiten (z. B. `rechnungen/page.tsx`).
function firstOf(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}
