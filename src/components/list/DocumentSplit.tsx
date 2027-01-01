"use client";

/** Belegliste (Rechnungen, Angebote ...) mit Vorschau: Eckdaten, Hauptaktionen je Zustand, erste Seite des PDF. */
import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { finalizeAction } from "@/app/actions/invoices";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { SendEmailDialog } from "@/components/SendEmailDialog";
import { StatusBadge } from "@/components/StatusBadge";
import { buttonClass } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { requestDunning } from "./dunning-request";
import { PreviewDocument } from "./PreviewDocument";
import type { RowActionsMenu } from "./RowActionsMenu";
import { RowPaymentButton } from "./RowPaymentButton";
import { PreviewFacts, PreviewHead, SplitList } from "./SplitList";

export interface DocumentPreviewItem {
  /** Dieselben Angaben wie das Zeilenmenue: Aktionen, Adressen, Zahlung. */
  menu: ComponentProps<typeof RowActionsMenu>;
  /** Detailseite samt Listenfilter (Blaettern). */
  href: string;
  title: string;
  customerName: string;
  status: string;
  partiallyPaid?: boolean;
  amount: string;
  /** Offener Betrag, nur wenn etwas offen ist. */
  open?: string | null;
  due?: { text: string; date: string; overdue: boolean } | null;
  date: string;
}

/** Festschreiben ist endgültig: hier fragt es immer nach, weil die Vorschau eine Zeile auch ohne Klick zeigt. */
function FinalizeButton({ id, title }: { id: string; title: string }) {
  const dialog = useRef<ConfirmDialogHandle>(null);
  const [busy, setBusy] = useState(false);
  async function finalize() {
    setBusy(true);
    const fd = new FormData();
    fd.set("id", id);
    try {
      await finalizeAction(fd);
    } finally {
      setBusy(false);
      dialog.current?.close();
    }
  }
  return (
    <>
      <button type="button" className={buttonClass("primary", "sm")} onClick={() => dialog.current?.open()}>
        Festschreiben
      </button>
      <ConfirmDialog
        ref={dialog}
        title="Rechnung festschreiben?"
        message={`${title}: Nach dem Festschreiben bekommt die Rechnung ihre Nummer und kann nicht mehr geändert werden, nur noch storniert oder korrigiert.`}
        confirmLabel="Festschreiben"
        busy={busy}
        onConfirm={() => void finalize()}
      />
    </>
  );
}

/** Mahnung anlegen und gleich den Versand anbieten, wie "Zahlungserinnerung senden" im Zeilenmenue. */
function DunningButton({ route, first }: { route: string; first: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  async function create() {
    setBusy(true);
    setError(null);
    try {
      const r = await requestDunning(route);
      if (r.ok) {
        setCreated(r.dunningId);
        router.refresh();
      } else setError(r.error);
    } catch {
      setError("Keine Antwort vom Server. Bitte nachsehen, ob die Mahnung angelegt wurde.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" disabled={busy} onClick={() => void create()} className={buttonClass("secondary", "sm")}>
        {busy ? "Wird angelegt …" : first ? "Erinnern" : "Mahnen"}
      </button>
      {created ? <SendEmailDialog key={created} docType="DUNNING" docId={created} autoOpen hideTrigger /> : null}
      {error ? (
        <p role="alert" className="order-last w-full text-sm text-stamp">
          {error}
        </p>
      ) : null}
    </>
  );
}

function DocumentPreview({ item }: { item: DocumentPreviewItem }) {
  const { menu } = item;
  const has = (a: (typeof menu.actions)[number]) => menu.actions.includes(a);
  const draftInvoice = menu.kind === "INVOICE" && has("EDIT");
  const pay = has("PAYMENT") && menu.payment !== undefined;
  const secondary = buttonClass("secondary", "sm");
  return (
    <>
      <PreviewHead title={item.title}>{item.customerName}</PreviewHead>
      <p className="tabular mt-2 text-2xl font-semibold tracking-tight text-ink">{item.amount}</p>
      <PreviewFacts
        rows={[
          { label: "Status", value: <StatusBadge status={item.status} partiallyPaid={item.partiallyPaid} /> },
          ...(item.open ? [{ label: "Noch offen", value: <span className="tabular font-medium">{item.open}</span> }] : []),
          ...(item.due ? [{ label: "Fällig", value: <span className={item.due.overdue ? "font-medium text-stamp" : undefined}>{`${item.due.text} (${item.due.date})`}</span> }] : []),
          { label: "Datum", value: item.date },
        ]}
      />
      <div className="mt-3 flex flex-wrap items-center gap-1.5 [&>a]:px-2.5 [&>button]:px-2.5">
        <IfAllowed>
          {draftInvoice ? (
            <FinalizeButton id={menu.id} title={`${item.title}, ${item.customerName}, ${item.amount}`} />
          ) : null}
          {pay ? <RowPaymentButton invoiceId={menu.id} payment={menu.payment!} label="Zahlung erfassen" className={buttonClass("primary", "sm")} /> : null}
          {has("EDIT") && menu.editHref ? (
            <Link href={menu.editHref} className={secondary}>
              Bearbeiten
            </Link>
          ) : null}
          {(has("SEND") || has("RESEND")) && menu.emailDocType ? (
            <SendEmailDialog docType={menu.emailDocType} docId={menu.id} label={menu.hasEmailLog ? "Erneut senden" : "Senden"} triggerClassName={secondary} />
          ) : null}
          {has("DUNNING") && menu.dunningRoute ? <DunningButton route={menu.dunningRoute} first={(menu.dunningCount ?? 0) === 0} /> : null}
        </IfAllowed>
        {has("PDF") && menu.pdfHref ? (
          <a href={menu.pdfHref} target="_blank" rel="noreferrer" className={secondary}>
            PDF
          </a>
        ) : null}
        <Link href={item.href} className={secondary}>
          Öffnen
        </Link>
      </div>
      {menu.pdfHref ? <PreviewDocument src={menu.pdfHref} name={item.title} /> : null}
    </>
  );
}

export function DocumentSplit({ items, initialOpen, children }: { items: DocumentPreviewItem[]; initialOpen: boolean; children: ReactNode }) {
  return (
    <SplitList
      items={items.map((i) => ({ id: i.menu.id, href: i.href }))}
      label="Vorschau"
      initialOpen={initialOpen}
      preview={(id) => {
        const item = items.find((i) => i.menu.id === id);
        return item ? <DocumentPreview item={item} /> : null;
      }}
    >
      {children}
    </SplitList>
  );
}
