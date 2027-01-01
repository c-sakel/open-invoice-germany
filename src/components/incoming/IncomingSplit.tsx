"use client";

/** Belegliste mit Vorschau: Eckdaten, naechster Schritt, Original als Bild. */
import { AllowedLink } from "@/components/auth/AllowedLink";
import type { ReactNode } from "react";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { PreviewDocument } from "@/components/list/PreviewDocument";
import { PreviewFacts, PreviewHead, SplitList } from "@/components/list/SplitList";
import { buttonClass } from "@/components/ui/Button";
import type { BulkOptions } from "./IncomingBulkBar";
import { RowPaid } from "./IncomingPaidForm";
import type { CategorySuggestions } from "./incoming-list-core";
import { RowCategorySuggestion } from "./RowCategory";

export interface IncomingPreviewItem {
  id: string;
  name: string;
  /** Belegnummer, sonst Dateiname. */
  reference: string;
  amount: string;
  open: string | null;
  category: string | null;
  /** Kategorievorschlag nachladen. */
  suggest: boolean;
  date: string;
  due: { text: string; date: string; overdue: boolean } | null;
  state: string;
  docType: string;
  format: string;
  validation: string;
  received: string;
  duplicateOfId: string | null;
  /** Naechster Schritt; `null`, wenn nichts mehr zu tun ist. */
  step: string | null;
  payable: boolean;
  /** Buchhaltung an: Die Zahlung braucht ein Konto. */
  accounting: boolean;
  mime: string;
  fileName: string;
}

interface Props {
  items: IncomingPreviewItem[];
  initialOpen: boolean;
  bulk?: BulkOptions;
  suggestions?: Promise<CategorySuggestions>;
  children: ReactNode;
}

function IncomingPreview({ item, bulk, suggestions }: { item: IncomingPreviewItem; bulk?: BulkOptions; suggestions?: Promise<CategorySuggestions> }) {
  const href = `/eingang/${item.id}`;
  const api = `/api/incoming-invoices/${encodeURIComponent(item.id)}`;
  const visible = item.mime === "application/pdf" || item.mime === "image/png" || item.mime === "image/jpeg";
  return (
    <>
      <PreviewHead title={item.name}>{item.reference}</PreviewHead>
      <p className="tabular mt-2 text-2xl font-semibold tracking-tight text-ink">{item.amount}</p>
      <PreviewFacts
        rows={[
          { label: "Status", value: item.state },
          ...(item.open ? [{ label: "Noch offen", value: <span className="tabular font-medium">{item.open}</span> }] : []),
          ...(item.due ? [{ label: "Fällig", value: <span className={item.due.overdue ? "font-medium text-stamp" : undefined}>{`${item.due.text} (${item.due.date})`}</span> }] : []),
          ...(item.category ? [{ label: "Kategorie", value: item.category }] : item.suggest && suggestions ? [{ label: "Kategorie", value: <RowCategorySuggestion id={item.id} suggestions={suggestions} none="noch offen" /> }] : []),
          { label: "Datum", value: item.date },
        ]}
      />
      {item.duplicateOfId ? (
        <p className="mt-3 text-sm">
          <AllowedLink href={`/eingang/${item.duplicateOfId}`} className="text-seal underline">
            Mögliche Dublette ansehen
          </AllowedLink>
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <IfAllowed>
          {item.step ? (
            <AllowedLink hide href={href} className={buttonClass("primary", "sm")}>
              {item.step}
            </AllowedLink>
          ) : null}
          {item.payable && bulk ? <RowPaid id={item.id} label={item.name} today={bulk.today} accounts={item.accounting ? bulk.moneyAccounts : []} lastAccount={bulk.lastAccount} size="sm" /> : null}
        </IfAllowed>
        <a href={visible ? `${api}/preview` : `${api}/file?kind=original`} {...(visible ? { target: "_blank", rel: "noreferrer" } : { download: true })} className={buttonClass("secondary", "sm")}>
          Original
        </a>
        <AllowedLink hide href={href} className={buttonClass("secondary", "sm")}>
          Öffnen
        </AllowedLink>
      </div>
      <PreviewDocument src={`${api}/preview`} mime={item.mime} name={item.fileName} />
      <p className="mt-3 text-xs text-ink-muted [overflow-wrap:anywhere]">
        {item.docType}, {item.format}. Prüfung: {item.validation}. Eingang {item.received}
      </p>
    </>
  );
}

export function IncomingSplit({ items, initialOpen, bulk, suggestions, children }: Props) {
  return (
    <SplitList
      items={items.map((i) => ({ id: i.id, href: `/eingang/${i.id}` }))}
      label="Vorschau"
      initialOpen={initialOpen}
      preview={(id) => {
        const item = items.find((i) => i.id === id);
        return item ? <IncomingPreview item={item} bulk={bulk} suggestions={suggestions} /> : null;
      }}
    >
      {children}
    </SplitList>
  );
}
