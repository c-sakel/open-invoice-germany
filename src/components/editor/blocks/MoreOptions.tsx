"use client";

/**
 * Weitere Angaben in zugeklappten Abschnitten (`EditorSection`), je nach Beleg: Skonto, Betreff und Texte (Kopf-/Fusstext,
 * Bedingungen, Hinweis), Bestellnummer und E-Rechnung, Anzeige auf dem Lieferschein, Hinweise fuer Privatkunden, interne
 * Notiz, Druckoptionen.
 *
 * "Hinweis / Notiz" bindet an `notes`, ein vom Kopftext (`headerText`) unabhaengiges Feld samt Pflichthinweis des
 * Steuerschemas. `PrintOptionsPanel` braucht einen gespeicherten Beleg und speichert sofort (eigener PUT), unabhaengig vom
 * Speichern des Editors; Lieferscheine haben keine Druckoptionen.
 */
import { useId } from "react";
import type { DraftState, DraftAction } from "@/lib/editor/draft";
import type { EditorMode } from "@/lib/editor/constants";
import { schemeNoticeFor } from "@/lib/editor/constants";
import { SCHEME_NOTICE_ACCEPTED, normalizeNotice } from "@/domain/invoice/mandatory";
import type { EffectivePrintOptions } from "@/lib/pdf/theme";
import type { PrintOptionsOverride } from "@/schemas";
import type { LayoutId } from "@/lib/pdf/layouts/ids";
import { EditorField } from "../EditorField";
import { inputCls } from "@/components/forms/fields";
import { TextTemplatePicker } from "../TextTemplatePicker";
import { PrintOptionsPanel } from "@/components/PrintOptionsPanel";
import { CostCenterSelect } from "@/components/cost-center/CostCenterSelect";
import type { CostCenterOption } from "@/domain/cost-center/manage";
import { ProjectSelect } from "@/components/project/ProjectSelect";
import { fittingProjects, type ProjectOption } from "@/domain/project/label";
import { EditorSection, sectionGridCls } from "./EditorSection";
import { HeadTextBlock } from "./HeadTextBlock";
import { FootTextBlock } from "./FootTextBlock";

// M10 (Abschluss-Review): generisch ueber `K`, damit `DraftAction`s Feld/Wert-Korrelation
// (`draft.ts`, `SetAction`) auch durch diesen Helfer hindurch am Aufrufort geprueft wird —
// vorher haette z. B. `set(dispatch, "showPrices", "ja")` unbemerkt kompiliert.
function set<K extends keyof DraftState>(dispatch: (action: DraftAction) => void, field: K, value: DraftState[K]) {
  dispatch({ type: "set", field, value } as DraftAction);
}

/**
 * Label + `TextTemplatePicker` nebeneinander, Textarea darunter — wie `HeadTextBlock`
 * NICHT ueber `EditorField` (das legt Label/Kind strikt untereinander an), aber
 * gleiches Prinzip: eigene `useId()`-Kennung, echtes `<label htmlFor>`.
 */
function TermsField({
  label,
  value,
  onChange,
  docType,
  position,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  docType: string;
  position: "TERMS_DELIVERY" | "TERMS_PAYMENT";
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1 text-sm sm:col-span-2">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="font-medium text-ink-soft">
          {label}
        </label>
        <TextTemplatePicker docType={docType} position={position} onPick={onChange} />
      </div>
      <textarea id={id} className={inputCls} rows={2} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export function MoreOptions({
  mode,
  isEdit,
  draft,
  dispatch,
  effectivePrintOptions,
  printOverride,
  layouts,
  costCenters = [],
  projects = [],
}: {
  mode: EditorMode;
  isEdit: boolean;
  draft: DraftState;
  dispatch: (action: DraftAction) => void;
  effectivePrintOptions?: EffectivePrintOptions;
  printOverride?: PrintOptionsOverride;
  layouts: { id: LayoutId; name: string }[];
  costCenters?: readonly CostCenterOption[];
  projects?: readonly ProjectOption[];
}) {
  const fitting = mode === "DELIVERY_NOTE" ? [] : fittingProjects(projects, draft.customerId || null, draft.projectId || null);
  const printApiKind = mode === "INVOICE" ? "invoices" : "documents";
  const showPrintOptions = mode !== "DELIVERY_NOTE";
  // Kleinunternehmer, Reverse Charge usw.: der Pflichthinweis kommt beim Speichern vor `notes` (`toInvoicePayload`).
  const notice = mode !== "DELIVERY_NOTE" ? schemeNoticeFor(draft.taxScheme, draft.language === "en" ? "en" : "de") : undefined;

  return (
    <>
      {mode === "INVOICE" && (
        <EditorSection id="skonto" draft={draft}>
          <div className="grid grid-cols-1 gap-4 @md:grid-cols-2">
            <EditorField label="Skonto 1, Prozent" hint="z. B. 2">
              {(id) => <input id={id} className={inputCls} value={draft.skonto1Percent} onChange={(e) => set(dispatch, "skonto1Percent", e.target.value)} />}
            </EditorField>
            <EditorField label="Skonto 1, Tage" hint="z. B. 7">
              {(id) => <input id={id} className={inputCls} value={draft.skonto1Days} onChange={(e) => set(dispatch, "skonto1Days", e.target.value)} />}
            </EditorField>
            <EditorField label="Skonto 2, Prozent" hint="optional, z. B. 1">
              {(id) => <input id={id} className={inputCls} value={draft.skonto2Percent} onChange={(e) => set(dispatch, "skonto2Percent", e.target.value)} />}
            </EditorField>
            <EditorField label="Skonto 2, Tage" hint="optional, länger als Skonto 1, z. B. 14">
              {(id) => <input id={id} className={inputCls} value={draft.skonto2Days} onChange={(e) => set(dispatch, "skonto2Days", e.target.value)} />}
            </EditorField>
          </div>
        </EditorSection>
      )}

      <EditorSection id="texts" draft={draft}>
        {mode !== "DELIVERY_NOTE" && (
          <EditorField label="Betreff">
            {(id) => <input id={id} className={inputCls} value={draft.subject} onChange={(e) => set(dispatch, "subject", e.target.value)} />}
          </EditorField>
        )}
        <HeadTextBlock mode={mode} draft={draft} dispatch={dispatch} />
        <FootTextBlock mode={mode} draft={draft} dispatch={dispatch} />
        {mode === "DOCUMENT" && (
          <>
            <TermsField
              label="Lieferbedingungen"
              value={draft.deliveryTerms}
              onChange={(v) => set(dispatch, "deliveryTerms", v)}
              docType={draft.kind}
              position="TERMS_DELIVERY"
            />
            <TermsField label="Zahlungsbedingungen" value={draft.paymentTerms} onChange={(v) => set(dispatch, "paymentTerms", v)} docType={draft.kind} position="TERMS_PAYMENT" />
          </>
        )}
        <EditorField label="Hinweis / Notiz" hint={notice ? `Pflichthinweis „${notice}“ wird automatisch ergänzt.` : undefined}>
          {(id) => <textarea id={id} className={inputCls} rows={2} value={draft.notes} onChange={(e) => set(dispatch, "notes", e.target.value)} />}
        </EditorField>
        {notice && !SCHEME_NOTICE_ACCEPTED[draft.taxScheme]?.some((re) => re.test(normalizeNotice(draft.notes))) && (
          <button
            type="button"
            onClick={() => set(dispatch, "notes", draft.notes ? `${notice} — ${draft.notes}` : notice)}
            className="text-xs text-pen hover:underline"
          >
            Pflichthinweis einfügen
          </button>
        )}
      </EditorSection>

      {mode === "INVOICE" && (
        <EditorSection id="reference" draft={draft}>
          <div className={sectionGridCls}>
            <EditorField label="Bestellnummer">
              {(id) => <input id={id} className={inputCls} value={draft.orderNumber} onChange={(e) => set(dispatch, "orderNumber", e.target.value)} />}
            </EditorField>
            <EditorField label="Interne Referenz">
              {(id) => <input id={id} className={inputCls} value={draft.internalReference} onChange={(e) => set(dispatch, "internalReference", e.target.value)} />}
            </EditorField>
            <EditorField label="Leitweg-ID (Override)" hint="Standard des Kunden, falls leer">
              {(id) => <input id={id} className={inputCls} value={draft.buyerReference} onChange={(e) => set(dispatch, "buyerReference", e.target.value)} />}
            </EditorField>
          </div>
        </EditorSection>
      )}

      {mode === "DOCUMENT" && (
        <EditorSection id="reference" draft={draft}>
          <EditorField label="Kundenreferenz / Bestellnummer">
            {(id) => <input id={id} className={inputCls} value={draft.customerReference} onChange={(e) => set(dispatch, "customerReference", e.target.value)} />}
          </EditorField>
        </EditorSection>
      )}

      {mode === "DELIVERY_NOTE" && (
        <EditorSection id="display" draft={draft}>
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={draft.showArticleNumber} onChange={(e) => set(dispatch, "showArticleNumber", e.target.checked)} className="h-4 w-4 rounded-[var(--radius-control)] border-rule-strong" />
              Artikelnummer anzeigen
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={draft.showDescription} onChange={(e) => set(dispatch, "showDescription", e.target.checked)} className="h-4 w-4 rounded-[var(--radius-control)] border-rule-strong" />
              Beschreibung anzeigen
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={draft.showPrices} onChange={(e) => set(dispatch, "showPrices", e.target.checked)} className="h-4 w-4 rounded-[var(--radius-control)] border-rule-strong" />
              Preise anzeigen
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={draft.showTax} disabled={!draft.showPrices} onChange={(e) => set(dispatch, "showTax", e.target.checked)} className="h-4 w-4 rounded-[var(--radius-control)] border-rule-strong" />
              USt anzeigen
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={draft.showDeliveryAddress}
                onChange={(e) => set(dispatch, "showDeliveryAddress", e.target.checked)}
                className="h-4 w-4 rounded border-rule-strong"
              />
              Lieferadresse anzeigen
            </label>
          </div>
        </EditorSection>
      )}

      {mode === "INVOICE" && (
        <EditorSection id="legal" draft={draft}>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={draft.consumerRetentionHint}
              onChange={(e) => set(dispatch, "consumerRetentionHint", e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-rule-strong"
            />
            <span>
              <span className="font-medium text-ink-soft">Hinweis auf Aufbewahrungspflicht (§ 14b)</span>
              <span className="block text-xs text-ink-muted">Bauleistung an eine Privatperson: „Sie sind verpflichtet, diese Rechnung zwei Jahre aufzubewahren.“</span>
            </span>
          </label>
          <EditorField
            label="Verzugshinweis für Verbraucher"
            hint="§ 286 Abs. 3 BGB. Automatisch: nur bei Kundentyp Verbraucher und eingeschalteter Einstellung (Einstellungen → Belege). Der Wert wird beim Festschreiben festgehalten."
          >
            {(id) => (
              <select
                id={id}
                className={inputCls}
                value={draft.consumerDefaultNotice === null ? "auto" : draft.consumerDefaultNotice ? "yes" : "no"}
                onChange={(e) => set(dispatch, "consumerDefaultNotice", e.target.value === "yes" ? true : e.target.value === "no" ? false : null)}
              >
                <option value="auto">Automatisch</option>
                <option value="yes">Immer</option>
                <option value="no">Nie</option>
              </select>
            )}
          </EditorField>
        </EditorSection>
      )}

      {fitting.length > 0 && (
        <EditorSection id="project" draft={draft}>
          <EditorField label="Projekt" hint={`Nur für dich. Steht nicht auf ${mode === "INVOICE" ? "der Rechnung" : "dem Dokument"}.`}>
            {(id) => <ProjectSelect id={id} value={draft.projectId} onChange={(v) => set(dispatch, "projectId", v)} options={fitting} />}
          </EditorField>
        </EditorSection>
      )}

      {mode === "INVOICE" && costCenters.length > 0 && (
        <EditorSection id="costCenter" draft={draft}>
          <EditorField label="Kostenstelle" hint="Nur für dich. Steht nicht auf der Rechnung.">
            {(id) => <CostCenterSelect id={id} value={draft.costCenterId} onChange={(v) => set(dispatch, "costCenterId", v)} options={costCenters} />}
          </EditorField>
        </EditorSection>
      )}

      <EditorSection id="internal" draft={draft}>
        <EditorField
          label="Interne Notiz"
          hint={<span className="rounded bg-seal-tint/12 px-1.5 py-0.5 text-xs font-normal text-seal">nur intern sichtbar, nie in PDF, XRechnung, ZUGFeRD oder Mails</span>}
        >
          {(id) => <textarea id={id} className={inputCls} rows={2} value={draft.internalNotes} onChange={(e) => set(dispatch, "internalNotes", e.target.value)} />}
        </EditorField>
      </EditorSection>

      {showPrintOptions && (
        <EditorSection id="print" draft={draft}>
          {isEdit && draft.id && effectivePrintOptions ? (
            <PrintOptionsPanel docId={draft.id} apiKind={printApiKind} effective={effectivePrintOptions} initialOverride={printOverride ?? {}} layouts={layouts} />
          ) : (
            <p className="text-sm text-ink-muted">Logo und Layout nur für diesen Beleg kannst du nach dem Speichern einstellen.</p>
          )}
        </EditorSection>
      )}
    </>
  );
}
