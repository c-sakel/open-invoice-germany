import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import { getActiveOrg } from "@/lib/org";
import { NotFoundError, ArchiveTamperedError } from "@/domain/errors";
import { getIncomingInvoiceDetail } from "@/domain/incoming/list";
import { serializeIncomingDetail } from "@/api/serializers/incoming";
import { IncomingInvoiceView } from "@/components/incoming/IncomingInvoiceView";
import { IncomingDocument } from "@/components/incoming/IncomingDocument";
import { ValidationResult } from "@/components/incoming/ValidationResult";
import { RevalidateButton } from "@/components/incoming/RevalidateButton";
import { AutoRefresh } from "@/components/incoming/AutoRefresh";
import { IncomingWorkflow } from "@/components/incoming/IncomingWorkflow";
import { IncomingSupplier } from "@/components/incoming/IncomingSupplier";
import { IncomingPayment } from "@/components/incoming/IncomingPayment";
import { IncomingManualHeader } from "@/components/incoming/IncomingManualHeader";
import { IncomingBelegPanel } from "@/components/incoming/IncomingBelegPanel";
import { getIncomingExtractions } from "@/domain/incoming/extract/read";
import { getExtractionStatus } from "@/domain/extraction/status";
import { IncomingBookingPanel } from "@/components/incoming/IncomingBookingPanel";
import { IncomingAccountingPayments } from "@/components/incoming/IncomingAccountingPayments";
import { loadIncomingPanelCore } from "@/components/incoming/incoming-accounting-core";
import { IncomingNote } from "@/components/incoming/IncomingNote";
import { IncomingHistory } from "@/components/incoming/IncomingHistory";
import { girocodeImages } from "@/components/incoming/girocode-image";
import { formatLabel, formatReceivedAt, sizeLabel, statusLabel } from "@/components/incoming/incoming-ui";
import { channelLabel, mailOriginText } from "@/components/mailbox/mailbox-ui";
import { berlinDateKey } from "@/lib/berlin-time";
import { EDITABLE_STATUSES, manualAllowed } from "@/domain/incoming/update";

export const dynamic = "force-dynamic";

export default async function EingangDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const org = await getActiveOrg();
  let detail;
  try {
    detail = serializeIncomingDetail(await getIncomingInvoiceDetail(org.id, id, { ibanMode: "full" }));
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
  const accounting = await loadIncomingPanelCore(org.id, id);
  const isBooked = accounting?.view.booking != null;
  // Gebuchter Beleg: Zuordnung, Belegtyp und Kopfdaten erst nach Storno der Buchung.
  const editable = EDITABLE_STATUSES.includes(detail.status) && !isBooked;
  const images = detail.payment ? await girocodeImages(detail.payment.girocodes) : [];
  const title = detail.supplierName ?? detail.manual?.supplierName ?? detail.supplierContact?.name ?? "Beleg";

  return (
    <div className="space-y-6">
      <PageHeader
        title={title}
        subtitle={
          <span className="[overflow-wrap:anywhere]">
            {`${statusLabel(detail.status)} · ${detail.view.docTypeLabel} · Nummer ${detail.number ?? detail.manual?.number ?? "–"} · Eingang ${formatReceivedAt(detail.receivedAt)} · ${formatLabel(detail)}`}
          </span>
        }
        backHref="/eingang"
        backLabel="Belege"
        actions={
          <Link href={`/eingang/${detail.id}/druck`} className="rounded-md border border-rule-strong px-4 py-2 text-sm font-medium text-ink-soft hover:bg-paper">
            Druckansicht
          </Link>
        }
      />
      <AutoRefresh active={detail.validationStatus === "PENDING"} />

      <div className="grid gap-6 lg:grid-cols-2">
      <div className="min-w-0 lg:sticky lg:top-4 lg:h-[calc(100dvh-2rem)]">
        <IncomingDocument
          id={detail.id}
          fileName={detail.originalFileName}
          mime={detail.originalMime}
          size={detail.originalSize}
          reading={xmlOnly ? <IncomingInvoiceView view={detail.view} downloadId={detail.id} /> : undefined}
        />
      </div>
      <div className="min-w-0 space-y-6">
      {detail.channel === "MAILBOX" && detail.mailSource ? (
        <p role="note" className="rounded-md border border-rule bg-paper px-3 py-2 text-sm text-ink-soft [overflow-wrap:anywhere]">
          Herkunft: {mailOriginText(detail.mailSource, formatReceivedAt)}
        </p>
      ) : detail.channel !== "UPLOAD" ? (
        <p className="text-xs text-ink-muted">Eingangskanal: {channelLabel(detail.channel)}</p>
      ) : null}

      {detail.duplicateOfId ? (
        <p role="note" className="rounded-md border border-seal/30 bg-seal/10 px-3 py-2 text-sm text-ink">
          Mögliche Dublette: gleiche Rechnungsnummer vom selben Lieferanten.{" "}
          <Link href={`/eingang/${detail.duplicateOfId}`} className="underline">
            Zum früheren Beleg
          </Link>
        </p>
      ) : null}

      <IncomingWorkflow id={detail.id} workflow={detail.workflow} allowedActions={detail.allowedActions} paidNote={detail.paidNote} today={berlinDateKey(new Date())} />
      {isBooked ? (
        <p role="note" className="rounded-md border border-rule bg-paper px-3 py-2 text-sm text-ink-soft">
          Der Beleg ist gebucht: Lieferanten-Zuordnung, Belegtyp und Kopfdaten sind erst nach dem Storno der Buchung änderbar.
        </p>
      ) : null}
      <IncomingSupplier id={detail.id} editable={editable} contact={detail.supplierContact} suggestions={detail.suggestions} />
      <IncomingPayment payment={detail.payment} images={images} skonto={detail.skonto} ibanWarning={detail.ibanWarning} />
      <IncomingBelegPanel
        id={detail.id}
        docType={detail.view.docType}
        editable={editable}
        plain={plain}
        ai={{ enabled: aiStatus.enabled, host: aiStatus.endpointHost, usedToday: aiStatus.usedToday, dailyLimit: aiStatus.dailyLimit }}
        runs={runs}
      />
      {manualShown ? (
        <IncomingManualHeader
          key={`${JSON.stringify(detail.manual)}|${runs[0]?.id ?? ""}`}
          id={detail.id}
          manual={detail.manual}
          editable={editable}
          docType={detail.view.docType}
          merged={extractions.merged}
          prefill={plain}
        />
      ) : null}
      {accounting ? (
        <>
          <IncomingBookingPanel key={accounting.view.booking?.entryId ?? "ungebucht"} id={detail.id} dto={accounting} />
          <IncomingAccountingPayments key={`z-${accounting.view.booking?.entryId ?? "ungebucht"}`} id={detail.id} dto={accounting} />
        </>
      ) : null}
      <IncomingNote id={detail.id} initial={detail.internalNote} />

      <ValidationResult status={detail.validationStatus} validation={detail.validation} />
      <RevalidateButton id={detail.id} />

      <section aria-label="Dateien" className="space-y-2 rounded-md border border-rule bg-paper p-4 text-sm">
        <h2 className="text-sm font-medium text-ink">Dateien</h2>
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
      </section>

      {xmlOnly ? null : (
        <section aria-label="Lesefassung" className="space-y-3">
          <h2 className="text-base font-medium text-ink">Lesefassung</h2>
          <p className="text-xs text-ink-muted">Maßgeblich ist die Originaldatei.</p>
          <IncomingInvoiceView view={detail.view} downloadId={detail.id} />
        </section>
      )}

      <IncomingHistory history={detail.history} />
      </div>
      </div>
    </div>
  );
}
