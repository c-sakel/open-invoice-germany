import { IfAllowed, IfReadOnly } from "@/components/auth/RoleProvider";
import { AllowedLink } from "@/components/auth/AllowedLink";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import { getActiveOrg } from "@/lib/org";
import { NotFoundError, ArchiveTamperedError } from "@/domain/errors";
import { getIncomingInvoiceDetail } from "@/domain/incoming/list";
import { serializeIncomingDetail } from "@/api/serializers/incoming";
import { TasksCard } from "@/components/task/TasksCard";
import { openTasksFor } from "@/domain/task/tasks";
import { taskWhere } from "@/domain/user-access/visible";
import { pageRights, withoutInternal } from "@/lib/auth/viewer-access";
import { DetailNav } from "@/components/detail/DetailNav";
import { IncomingInvoiceView, IncomingNotices } from "@/components/incoming/IncomingInvoiceView";
import { IncomingDocument } from "@/components/incoming/IncomingDocument";
import { IncomingFacts } from "@/components/incoming/IncomingFacts";
import { IncomingFold } from "@/components/incoming/IncomingFold";
import { CostCenterPicker } from "@/components/cost-center/CostCenterPicker";
import { costCenterOptions } from "@/domain/cost-center/manage";
import { projectOptions } from "@/domain/project/manage";
import { ProjectPicker } from "@/components/project/ProjectPicker";
import { suggestCostCenter } from "@/domain/cost-center/suggest";
import { bookingQueue, incomingNeighbors, nextOpenIncoming, nextUnrecorded, queueNextOpen } from "@/components/incoming/incoming-nav";
import { IncomingQueueBar } from "@/components/incoming/IncomingQueueBar";
import { ValidationResult } from "@/components/incoming/ValidationResult";
import { RevalidateButton } from "@/components/incoming/RevalidateButton";
import { AutoRefresh } from "@/components/incoming/AutoRefresh";
import { IncomingWorkflow } from "@/components/incoming/IncomingWorkflow";
import { IncomingSupplier } from "@/components/incoming/IncomingSupplier";
import { IncomingPayment } from "@/components/incoming/IncomingPayment";
import { IncomingMoneyLinks, IncomingTransferNote, loadMoneyLinks } from "@/components/incoming/IncomingMoneyLinks";
import { IncomingManualHeader } from "@/components/incoming/IncomingManualHeader";
import { IncomingBelegPanel } from "@/components/incoming/IncomingBelegPanel";
import { getIncomingExtractions } from "@/domain/incoming/extract/read";
import { isBeingRead } from "@/domain/incoming/extract/queue";
import { getExtractionStatus } from "@/domain/extraction/status";
import { IncomingBookingPanel } from "@/components/incoming/IncomingBookingPanel";
import { IncomingAccountingPayments } from "@/components/incoming/IncomingAccountingPayments";
import { loadIncomingPanelCore, loadReceiptPaymentsCore } from "@/components/incoming/incoming-accounting-core";
import { taxLinesInEur } from "@/domain/accounting/incoming/fx-amounts";
import { IncomingLearning } from "@/components/incoming/IncomingLearning";
import { loadLearningCore } from "@/components/incoming/incoming-learning-core";
import { IncomingNote } from "@/components/incoming/IncomingNote";
import { IncomingHistory } from "@/components/incoming/IncomingHistory";
import { girocodeImages } from "@/components/incoming/girocode-image";
import { rateBasisPoints } from "@/domain/incoming/extract/from-einvoice";
import { extractionHintText, formatIncomingMoney, formatIsoDay, formatLabel, formatReceivedAt, parseQueuePosition, sizeLabel, statusLabel, validationLabel } from "@/components/incoming/incoming-ui";
import { channelLabel, mailOriginText } from "@/components/mailbox/mailbox-ui";
import { berlinDateKey } from "@/lib/berlin-time";
import { BookedNotice } from "@/components/incoming/BookedNotice";
import { loadBookedNotice } from "@/components/incoming/incoming-book-core";
import { assumedManual } from "@/components/incoming/assumed-manual";
import { numberRequired } from "@/domain/incoming/number-rule";
import { EDITABLE_STATUSES, manualAllowed } from "@/domain/incoming/update";
import { buttonClass } from "@/components/ui/Button";

export const dynamic = "force-dynamic";

export default async function EingangDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<{ zahlung?: string | string[]; reihe?: string | string[]; gebucht?: string | string[] }> }) {
  const { id } = await params;
  const { zahlung, reihe, gebucht } = (await searchParams) ?? {};
  // Aus dem Bankabgleich: die Zahlung, zu der dieser Beleg gehoert.
  const fromBank = typeof zahlung === "string" && zahlung !== "" ? zahlung : null;
  const justBooked = typeof gebucht === "string" && gebucht !== "" ? gebucht : null;
  const queuePos = parseQueuePosition(reihe);
  const org = await getActiveOrg();
  let detail;
  try {
    detail = withoutInternal(await pageRights(), serializeIncomingDetail(await getIncomingInvoiceDetail(org.id, id, { ibanMode: "full" })), "internalNote");
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    if (e instanceof ArchiveTamperedError) {
      return (
        <div className="space-y-6">
          <PageHeader title="Beleg" backHref="/eingang" backLabel="Belege" />
          <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">
            Die archivierte Datei stimmt nicht mit ihrer Prüfsumme überein. Es wird nichts angezeigt und nichts ausgegeben.
          </p>
        </div>
      );
    }
    throw e;
  }

  const manualShown = manualAllowed(detail);
  const plain = detail.kind === "OTHER";
  // Reine XML-Rechnung: Die Lesefassung steht an der Stelle des Belegs.
  const xmlOnly = detail.originalMime === "application/xml";
  const [extractions, aiStatus] = await Promise.all([getIncomingExtractions(org.id, id), getExtractionStatus(org.id)]);
  const runs = extractions.rows.slice(0, 5).map((r) => ({ id: r.id, source: r.source, status: r.status, reason: r.reason, createdAt: r.createdAt.toISOString() }));
  // Kontierung und Buchung nur bei eingeschalteter Buchhaltung.
  // Noch nichts gespeichert: Vorschlag und passende Bankzahlung gelten schon fuer die erkannten Angaben.
  // Fremdwaehrung: Der Kurs gehoert zu gespeicherten Angaben, deshalb gilt hier nichts vorab.
  const recognized = plain && detail.manual === null ? assumedManual(extractions.merged) : null;
  const assumed = recognized?.manual.currency === "EUR" ? recognized : null;
  const assumeManualJson = assumed ? JSON.stringify(assumed.manual) : undefined;
  const panel = await loadIncomingPanelCore(org.id, id, assumeManualJson === undefined ? {} : { assumeManualJson });
  const may = await pageRights();
  const accounting = panel && !may.internal ? { ...panel, view: { ...panel.view, payments: panel.view.payments.map((p) => ({ ...p, note: null })) } } : panel;
  const payments = accounting ? await loadReceiptPaymentsCore(org.id, accounting.view, fromBank ?? undefined, assumeManualJson) : null;
  const learning = accounting ? await loadLearningCore(org.id, id) : null;
  const moneyLinks = await loadMoneyLinks(org.id, id);
  const tasks = await openTasksFor(org.id, { type: "RECEIPT", id }, taskWhere(may));
  const isBooked = accounting?.view.booking != null;
  const costCenters = await costCenterOptions(org.id, detail.costCenterId);
  const costCenterHint = costCenters.length > 0 && detail.costCenterId === null ? await suggestCostCenter(org.id, id) : null;
  const position = { id: detail.id, receivedAt: new Date(detail.receivedAt ?? 0) };
  const [neighbors, anyOpen, queue, unrecorded, bookedNotice] = await Promise.all([
    incomingNeighbors(org.id, position),
    accounting ? nextOpenIncoming(org.id, position) : null,
    accounting && queuePos !== null ? bookingQueue(org.id, position, queuePos) : null,
    accounting ? null : nextUnrecorded(org.id, position),
    accounting && justBooked ? loadBookedNotice(org.id, justBooked) : null,
  ]);
  // In der Reihe geht es nach dem Buchen dort weiter; am Ende der Reihe bleiben die uebersprungenen Belege erreichbar.
  const nextOpen = (queue && queueNextOpen(queue)) ?? anyOpen;
  // Gebuchter Beleg: Zuordnung, Belegtyp und Kopfdaten erst nach Storno der Buchung.
  const editable = EDITABLE_STATUSES.includes(detail.status) && !isBooked;
  const images = detail.payment ? await girocodeImages(detail.payment.girocodes) : [];
  const manual = detail.manual;
  const supplier = detail.supplierName ?? manual?.supplierName ?? detail.supplierContact?.name ?? null;
  const grossCents = detail.grossCents ?? manual?.grossCents ?? null;
  const issueDay = detail.view.issueDate ?? manual?.issueDate ?? null;
  const dueDay = detail.workflow.dueAt ?? detail.view.dueDate ?? manual?.dueDate ?? null;
  // Steuer, die der Beleg ausweist: E-Rechnung, sonst Erfassung von Hand, sonst Auslesen (Reihenfolge wie beim Vorschlag).
  const eTaxes = detail.view.taxes.flatMap((t) => {
    const bp = t.rate === null ? null : rateBasisPoints(t.rate);
    return bp === null || t.basisCents === null || t.taxCents === null ? [] : [{ rateBasisPoints: bp, netCents: t.basisCents, taxCents: t.taxCents, category: t.category }];
  });
  const receiptTaxes = eTaxes.length > 0 ? eTaxes : (manual?.taxes ?? extractions.merged.fields.taxes?.value ?? []);
  // Fehlen die Angaben noch, sind sie der erste Schritt; sonst stehen sie eingeklappt weiter unten.
  const needsHeader = manualShown && editable && manual === null;
  // Mit Buchhaltung stehen die Angaben im Buchungsformular: ein Schritt statt zwei. Fehlt nur noch der Kurs, steht er zuerst da.
  const inForm = accounting !== null && manualShown && editable && !accounting.view.blockers.includes("INCOMING_NOT_BOOKABLE") && accounting.foreign?.current !== null;
  const invalid = detail.validationStatus === "INVALID";
  const suggestion = detail.supplierContact ? null : detail.suggestions[0];

  // Frisch angenommen: kurz auf das Auslesen warten, statt eine leere Maske zu zeigen, die sich gleich von selbst fuellt.
  const reading = needsHeader && plain && isBeingRead(detail.receivedAt ? new Date(detail.receivedAt) : null, runs.length);
  const photoUnread = needsHeader && extractions.rows[0]?.hints.includes("OCR_UNAVAILABLE");

  const header = manualShown && !inForm ? (
    <IncomingManualHeader
      key={`${JSON.stringify(manual)}|${runs[0]?.id ?? ""}`}
      id={detail.id}
      manual={manual}
      editable={editable}
      docType={detail.view.docType}
      merged={extractions.merged}
      prefill={plain}
      nextHref={manual === null && unrecorded ? `/eingang/${unrecorded}` : null}
    />
  ) : null;

  const facts = (
    <IncomingFacts
      facts={{
        supplier,
        number: detail.number ?? manual?.number ?? null,
        numberRequired: numberRequired(detail.view.docType, grossCents, detail.currency ?? manual?.currency ?? null),
        issueDay: issueDay ? formatIsoDay(issueDay) : null,
        dueDay: dueDay ? formatIsoDay(dueDay) : null,
        gross: grossCents === null ? null : formatIncomingMoney(grossCents, detail.currency ?? manual?.currency ?? null),
        status: `${statusLabel(detail.status)}${isBooked ? ", gebucht" : ""}`,
        manual: manualShown && manual !== null,
      }}
    />
  );

  return (
    <div className="space-y-6">
      {justBooked && accounting ? <BookedNotice key={justBooked} id={justBooked} booked={bookedNotice} /> : null}
      {queue ? <IncomingQueueBar queue={queue} booked={isBooked} /> : null}
      <div className="space-y-2">
        <DetailNav
          backHref={fromBank ? "/bankabgleich" : "/eingang"}
          backLabel={fromBank ? "Zahlungen" : "Belege"}
          prevHref={neighbors.prevId ? `/eingang/${neighbors.prevId}` : null}
          nextHref={neighbors.nextId ? `/eingang/${neighbors.nextId}` : null}
        />
        <PageHeader
          title={supplier ?? "Beleg"}
          subtitle={<span className="[overflow-wrap:anywhere]">{`${detail.view.docTypeLabel} · Eingang ${formatReceivedAt(detail.receivedAt)} · ${formatLabel(detail)}`}</span>}
          actions={
            <AllowedLink hide href={`/eingang/${detail.id}/druck`} className={buttonClass("secondary")}>
              Druckansicht
            </AllowedLink>
          }
        />
      </div>
      <AutoRefresh active={detail.validationStatus === "PENDING" || reading} />

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="min-w-0 lg:sticky lg:top-4 lg:h-[calc(100dvh-2rem)]">
          <IncomingDocument
            id={detail.id}
            fileName={detail.originalFileName}
            mime={detail.originalMime}
            size={detail.originalSize}
            reading={xmlOnly ? <IncomingInvoiceView view={detail.view} downloadId={detail.id} notices={false} /> : undefined}
          />
        </div>

        <div className="min-w-0 space-y-4 [&>section]:rounded-[var(--radius-card)] [&>section]:bg-sheet">
          {/* Wer nur lesen darf, sieht statt des Formulars die Angaben. */}
          {inForm ? <IfReadOnly>{facts}</IfReadOnly> : facts}

          {/* Was geprueft werden muss, bleibt immer sichtbar und steht nie in einem eingeklappten Block. */}
          {detail.duplicateOfId ? (
            <p role="note" className="rounded-md bg-seal-tint/12 px-3 py-2 text-sm text-ink">
              Mögliche Dublette: gleiche Rechnungsnummer vom selben Lieferanten.{" "}
              <AllowedLink href={`/eingang/${detail.duplicateOfId}`} className="underline">
                Zum früheren Beleg
              </AllowedLink>
            </p>
          ) : null}
          {invalid ? (
            <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">
              Die E-Rechnung hat die Prüfung nicht bestanden
              {detail.validation ? `: ${detail.validation.formatErrors} Formatfehler, ${detail.validation.ruleErrors} Regelverstöße` : ""}. Einzelheiten stehen unten unter „Prüfergebnis“.
            </p>
          ) : null}
          {/* Ist der Pruefer abgeschaltet, waere der Hinweis an jeder E-Rechnung nur Rauschen; der Stand steht unten. */}
          {detail.validationStatus === "NOT_CHECKED" && detail.validation?.reason !== "ENGINE_OFF" ? (
            <p role="note" className="rounded-md bg-seal-tint/12 px-3 py-2 text-sm text-ink">
              Die E-Rechnung ist noch nicht geprüft.{detail.validation?.reasonText ? ` ${detail.validation.reasonText}` : ""}
            </p>
          ) : null}
          <IncomingNotices view={detail.view} />

          {reading ? (
            <p role="status" className="rounded-md bg-well px-3 py-2 text-sm text-ink-soft">
              Der Beleg wird gerade gelesen. Die Angaben erscheinen gleich hier.
            </p>
          ) : null}
          {photoUnread ? (
            <p role="note" className="text-sm text-ink-muted">
              {extractionHintText("OCR_UNAVAILABLE")}
            </p>
          ) : null}
          {needsHeader && !reading ? <IfAllowed>{header}</IfAllowed> : null}
          <ProjectPicker kind="RECEIPT" docId={detail.id} current={detail.projectId} options={await projectOptions(org.id, detail.projectId)} />
          <CostCenterPicker kind="RECEIPT" docId={detail.id} current={detail.costCenterId} options={costCenters} suggestion={costCenterHint} />
          {accounting ? (
            <>
              <IncomingBookingPanel key={`${detail.id}|${runs[0]?.id ?? ""}`} id={detail.id} dto={accounting} header={inForm ? { manual, merged: extractions.merged, prefill: plain } : null} taxes={taxLinesInEur(receiptTaxes, accounting.view.fx ?? null)} eInvoice={eTaxes.length > 0} nextOpen={nextOpen} payments={payments} fromBank={fromBank} />
              <IncomingAccountingPayments key={`z-${accounting.view.booking?.entryId ?? "ungebucht"}`} id={detail.id} dto={accounting} />
            </>
          ) : null}
          <IncomingWorkflow
            id={detail.id}
            workflow={detail.workflow}
            allowedActions={detail.allowedActions}
            paidNote={detail.paidNote}
            today={berlinDateKey(new Date())}
            secondary={needsHeader || accounting !== null}
          />
          <IncomingTransferNote links={moneyLinks} />
          <IncomingPayment payment={detail.payment} images={images} skonto={detail.skonto} ibanWarning={detail.ibanWarning} />
          <IncomingMoneyLinks id={detail.id} links={moneyLinks} recurring={supplier !== null && grossCents !== null && grossCents > 0 && !["CREDIT_NOTE", "OTHER"].includes(detail.view.docType) && detail.status !== "REJECTED"} />
          <TasksCard link={{ type: "RECEIPT", id: detail.id }} tasks={tasks} today={berlinDateKey(new Date())} />

          <div className="space-y-2">
            <IfAllowed>
              {isBooked ? (
                <p role="note" className="text-sm text-ink-muted">
                  Der Beleg ist gebucht: Lieferanten-Zuordnung, Belegtyp und Angaben zum Beleg sind erst nach dem Storno der Buchung änderbar.
                </p>
              ) : null}
              {learning ? (
                <IncomingFold title="Vorschläge für diesen Lieferanten" summary={learning.pinned !== null ? "Vorgabe" : learning.bookings > 0 ? "gelernt" : "noch nichts gelernt"}>
                  <IncomingLearning id={detail.id} learning={learning} />
                </IncomingFold>
              ) : null}
              {header && !needsHeader ? (
                <IncomingFold title="Angaben zum Beleg" summary={manual ? "von Hand erfasst" : "nicht erfasst"}>
                  {header}
                </IncomingFold>
              ) : null}
              <IncomingFold title="Lieferant zuordnen" summary={detail.supplierContact?.name ?? (suggestion ? `Vorschlag: ${suggestion.name}` : "nicht zugeordnet")}>
                <IncomingSupplier id={detail.id} editable={editable} contact={detail.supplierContact} suggestions={detail.suggestions} />
              </IncomingFold>
              <IncomingFold title="Belegtyp und Auslesen" summary={detail.view.docTypeLabel}>
                <IncomingBelegPanel
                  id={detail.id}
                  docType={detail.view.docType}
                  editable={editable}
                  plain={plain}
                  ai={{ enabled: aiStatus.enabled, host: aiStatus.endpointHost, usedToday: aiStatus.usedToday, dailyLimit: aiStatus.dailyLimit }}
                  runs={runs}
                />
              </IncomingFold>
            </IfAllowed>
            {xmlOnly ? null : (
              <IncomingFold title="Lesefassung" summary="Text aus der Datei">
                <p className="text-xs text-ink-muted">Maßgeblich ist die Originaldatei.</p>
                <IncomingInvoiceView view={detail.view} downloadId={detail.id} notices={false} />
              </IncomingFold>
            )}
            <IncomingFold title="Prüfergebnis" summary={validationLabel(detail.validationStatus)} open={invalid}>
              <ValidationResult status={detail.validationStatus} validation={detail.validation} />
              <RevalidateButton id={detail.id} />
            </IncomingFold>
            <IncomingFold title="Dateien und Herkunft" summary={sizeLabel(detail.originalSize)}>
              <section aria-label="Dateien" className="space-y-2">
                <p className="break-all text-ink-soft">
                  {detail.originalFileName} · {sizeLabel(detail.originalSize)} · SHA-256 <span className="font-mono text-xs">{detail.originalSha256}</span>
                </p>
                <ul className="flex flex-wrap gap-4">
                  <li>
                    <a href={`/api/incoming-invoices/${detail.id}/file?kind=original`} className="underline">
                      Original herunterladen
                    </a>
                  </li>
                  {detail.hasXml ? (
                    <li>
                      <a href={`/api/incoming-invoices/${detail.id}/file?kind=xml`} className="underline">
                        Rechnungs-XML herunterladen
                      </a>
                    </li>
                  ) : null}
                </ul>
                <p className="text-ink-soft [overflow-wrap:anywhere]">
                  {detail.channel === "MAILBOX" && detail.mailSource ? `Herkunft: ${mailOriginText(detail.mailSource, formatReceivedAt)}` : `Eingangskanal: ${channelLabel(detail.channel)}`}
                </p>
              </section>
            </IncomingFold>
            <IfAllowed>
              <IncomingFold title="Interne Notiz" summary={detail.internalNote ? "vorhanden" : undefined} open={!!detail.internalNote}>
                <IncomingNote id={detail.id} initial={detail.internalNote} />
              </IncomingFold>
            </IfAllowed>
            {detail.internalNote ? (
              <IfReadOnly>
                <IncomingFold title="Interne Notiz" open>
                  <p className="text-sm whitespace-pre-line text-ink [overflow-wrap:anywhere]">{detail.internalNote}</p>
                </IncomingFold>
              </IfReadOnly>
            ) : null}
            <IncomingFold title="Verlauf">
              <IncomingHistory history={detail.history} />
            </IncomingFold>
          </div>
        </div>
      </div>
    </div>
  );
}
