"use client";

/**
 * Gemeinsamer Beleg-Editor fuer Rechnung, Angebot/Auftragsbestaetigung/Proforma und Lieferschein.
 *
 * Aufbau: links das Formular, ab 1280 px rechts die Live-Vorschau (`PreviewPane`), darunter als Blatt ueber den Knopf
 * "Vorschau". Offen sind nur Kunde, Zahlungsziel bzw. Termine, Positionen und Summe; alles Weitere steht in zugeklappten
 * Abschnitten (`EditorSection`), deren Titel den Wert zeigt. Speichern und Hauptaktion stehen in der Leiste unten.
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { finalizeAction } from "@/app/actions/invoices";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { draftReducer, emptyDraft, toInvoicePayload, toDocumentPayload, toDeliveryNotePayload, draftProblems, shouldSkipQuickSave, mergeSavedDraft, draftFromInvoice, draftFromDocument, draftFromDeliveryNote, type DraftProblem, type DraftState, type InvoiceInitialLike, type DocumentInitialLike, type DeliveryNoteInitialLike } from "@/lib/editor/draft";
import { computeDraftTotals } from "@/lib/editor/totals";
import type { EditorMode } from "@/lib/editor/constants";
import type { EffectivePrintOptions } from "@/lib/pdf/theme";
import type { PrintOptionsOverride } from "@/schemas";
import type { EditorCustomerContext } from "@/schemas/lookup";
import type { LayoutId } from "@/lib/pdf/layouts/ids";
import type { CostCenterOption } from "@/domain/cost-center/manage";
import type { ProjectOption } from "@/domain/project/label";
import type { ProductOption } from "./ProductPicker";
import type { AttachmentItem } from "@/components/AttachmentPanel";
import { currencySymbol } from "@/lib/currencies";
import { sectionOfIssue, type SectionContext, type TemplateTextField } from "@/lib/editor/sections";
import { ErrorBanner } from "@/components/forms/fields";
import { useShell } from "@/components/shell/ShellProvider";
import { createSaveGuard } from "@/lib/editor/save-guard";
import { EditorHeader } from "./blocks/EditorHeader";
import { RecipientBlock, type RecipientCustomerOption, type ContactOption, type AddressOption } from "./blocks/RecipientBlock";
import { draftSmallAmount } from "@/lib/editor/checks";
import { DocumentDatesFields, MetaBlock, type PaymentMethodOption } from "./blocks/MetaBlock";
import { PaymentTermField } from "./blocks/PaymentTermField";
import { EditorActionBar } from "./blocks/EditorActionBar";
import { EditorSectionsContext } from "./blocks/EditorSection";
import { LineItemsEditor } from "./blocks/LineItemsEditor";
import { DocumentAdjustmentFields } from "./blocks/DocumentAdjustmentFields";
import { TotalsBlock } from "./blocks/TotalsBlock";
import { PreviewPane } from "./blocks/PreviewPane";
import { PreviewSheet } from "./blocks/PreviewSheet";
import { MoreOptions } from "./blocks/MoreOptions";
import { AttachmentsBlock } from "./blocks/AttachmentsBlock";
import { issueText, responseErrorText, type IssueLike } from "@/lib/forms/issue-text";
import { EditorCurrencyContext } from "./currency-context";
import { useLivePreview, usePreviewBeside } from "./use-live-preview";

// M4 (Abschluss-Review): kein `export` mehr — kein Importer (die Seiten importieren nur
// `DocumentEditor` selbst, der Props-Typ wird nirgends separat referenziert).
interface DocumentEditorProps {
  mode: EditorMode;
  /** aus `draftFromInvoice`/`draftFromDocument` (Bearbeiten) oder `undefined` (Neu, dann
   *  `emptyDraft(mode)`). M14 (Abschluss-Review): fuer DELIVERY_NOTE bei Neuanlage
   *  ausnahmsweise auch gesetzt — `emptyDraft("DELIVERY_NOTE", { showPrices, ... })` mit
   *  den Org-Anzeigedefaults (siehe `lieferscheine/neu/page.tsx`); `isEdit` bleibt dabei
   *  `false` (kein `id` im Draft), die beiden Textvorlagen-Vorbelegungs-Effekte unten
   *  betreffen ohnehin nur INVOICE/DOCUMENT. */
  initial?: DraftState;
  customers: RecipientCustomerOption[];
  products: ProductOption[];
  /** Phase 12c — org-eigene Steuersatz-Liste (`DocumentSettings.taxRates`), Basis fuer
   *  `taxRateOptions` im Editor. Faellt beim `emptyDraft`-Fallback (kein `initial`) in
   *  `draft.allowedTaxRates`; wird zusaetzlich direkt an `LineItemsEditor` durchgereicht,
   *  damit ein spaeteres, zum Draft-Aufbau eingefrorenes `allowedTaxRates` die Anzeige
   *  nicht von der aktuellen Serverliste abkoppelt. */
  taxRates: number[];
  /** Steuerschema neuer Belege aus den Stammdaten (`effectiveTaxScheme`); greift nur ohne `initial`. */
  defaultTaxScheme?: DraftState["taxScheme"];
  paymentMethods?: PaymentMethodOption[];
  /** Fix-Welle 1, M2 (Abschluss-Review Phase 13b): `DocumentSettings.invoiceDueDays` —
   *  dritte Stufe der Faelligkeits-Vorbelegungskette in `MetaBlock` (Kunde > Zahlungs-
   *  methode > diese Einstellung > 14 Tage, dieselbe Reihenfolge wie `createDraftInvoice`). */
  invoiceDueDays?: number;
  /** `DocumentSettings.defaultCurrency` — Anzeige-/Auswahlvorbelegung, wenn weder Beleg noch Kunde eine Waehrung tragen. */
  defaultCurrency?: string;
  /** Fix-Welle 1, S2 (Abschluss-Review Phase 13b): `DocumentSettings.autoDeliveryDate` —
   *  Neuanlage-Default fuer die Leistungsdatum-Kopplung (`deliveryDateFollowsIssue`), nur
   *  wirksam ohne `initial` (Neuanlage; Bearbeiten setzt die Kopplung ueber `draftFromInvoice`
   *  ohnehin fest auf `false`). Default `true`, spiegelt den bisherigen Festwert in
   *  `emptyDraft` fuer Aufrufer, die die Einstellung (noch) nicht durchreichen. */
  autoDeliveryDate?: boolean;
  contacts?: ContactOption[];
  addresses?: AddressOption[];
  layouts: { id: LayoutId; name: string }[];
  /** Nur Rechnung; leer = kein Feld. */
  costCenters?: readonly CostCenterOption[];
  /** Rechnung, Angebot, Auftragsbestaetigung; leer = kein Feld. */
  projects?: readonly ProjectOption[];
  /** nur Bearbeiten */
  effectivePrintOptions?: EffectivePrintOptions;
  /** nur Bearbeiten */
  printOverride?: PrintOptionsOverride;
  /** nur Bearbeiten */
  attachments?: AttachmentItem[];
  offerLastDocument?: boolean;
  backHref: string;
  title: string;
}

const NO_PROBLEMS: readonly DraftProblem[] = [];
const NO_COST_CENTERS: readonly CostCenterOption[] = [];
const NO_PROJECTS: readonly ProjectOption[] = [];

const DETAIL_BASE_PATH: Record<EditorMode, string> = {
  INVOICE: "/rechnungen",
  DOCUMENT: "/dokumente",
  DELIVERY_NOTE: "/lieferscheine",
};

/** Antwort der Speicher-Routen (`initial`, siehe src/lib/editor/initial.ts) als Entwurf. */
function draftFromSaved(initial: unknown, draft: DraftState, taxRates: readonly number[]): DraftState {
  if (draft.mode === "INVOICE") return draftFromInvoice(initial as InvoiceInitialLike, taxRates);
  if (draft.mode === "DOCUMENT") return draftFromDocument(initial as DocumentInitialLike, taxRates);
  return draftFromDeliveryNote(initial as DeliveryNoteInitialLike, taxRates, draft.taxScheme);
}

export function DocumentEditor({
  mode,
  initial,
  customers: initialCustomers,
  products,
  taxRates,
  defaultTaxScheme = "REGULAR",
  paymentMethods = [],
  invoiceDueDays,
  defaultCurrency,
  autoDeliveryDate = true,
  contacts: initialContacts = [],
  addresses: initialAddresses = [],
  layouts,
  costCenters = NO_COST_CENTERS,
  projects = NO_PROJECTS,
  effectivePrintOptions,
  printOverride,
  attachments,
  offerLastDocument = false,
  backHref,
  title,
}: DocumentEditorProps) {
  const router = useRouter();
  const { setUnsaved } = useShell();
  const [draft, dispatch] = useReducer(draftReducer, initial ?? emptyDraft(mode, { taxScheme: defaultTaxScheme, allowedTaxRates: taxRates, deliveryDateFollowsIssue: autoDeliveryDate }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Meldungen nach einem gescheiterten Speichern: die der Vorabpruefung folgen dem Entwurf, die des Servers bleiben bis zum
  // naechsten Versuch. `attempt` zaehlt die Fehlversuche und oeffnet die betroffenen Abschnitte.
  const [attempt, setAttempt] = useState(0);
  const [checking, setChecking] = useState(false);
  const [serverProblems, setServerProblems] = useState<readonly DraftProblem[]>(NO_PROBLEMS);
  const bannerRef = useRef<HTMLDivElement>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const closePreview = useCallback(() => setPreviewOpen(false), []);
  // Neu angelegte Produkte (`ProductPicker.onCreated`, in `LineItemsEditor`) landen hier,
  // damit sie noch IN DERSELBEN Sitzung ueber die Produktsuche wiederverwendbar sind,
  // ohne einen Seiten-Reload — die `products`-Prop selbst ist unveraendert vom Server.
  const [productList, setProductList] = useState<ProductOption[]>(products);
  // Kundenkontext: nur vorbelegte bzw. im Editor gewaehlte Kunden samt Ansprechpartnern/Adressen
  // (kein Gesamtbestand); jede Auswahl im Kunden-Picker ersetzt den Eintrag dieses Kunden.
  const [customers, setCustomers] = useState<RecipientCustomerOption[]>(initialCustomers);
  const [contacts, setContacts] = useState<ContactOption[]>(initialContacts);
  const [addresses, setAddresses] = useState<AddressOption[]>(initialAddresses);
  const registerCustomerContext = useCallback((ctx: EditorCustomerContext) => {
    const id = ctx.customer.id;
    setCustomers((list) => [...list.filter((c) => c.id !== id), ctx.customer]);
    setContacts((list) => [...list.filter((c) => c.customerId !== id), ...ctx.contacts.map((c) => ({ ...c, customerId: id }))]);
    setAddresses((list) => [...list.filter((a) => a.customerId !== id), ...ctx.addresses.map((a) => ({ ...a, customerId: id }))]);
  }, []);
  const isEdit = Boolean(draft.id);
  // Neuanlage, auch mit vorgewaehltem Kunden (`initial` ohne Id); bleibt nach dem ersten Speichern stehen.
  const isNew = !initial?.id;
  // Anzeige: Belegwert > Kundenvorgabe (steckt im Draft, sobald gewaehlt) > Einstellung > EUR.
  const displayCurrency = draft.currency || defaultCurrency || "EUR";
  // Task-5-Fix (Minor): einmal pro `draft`-Aenderung berechnet statt zusaetzlich ein
  // zweites Mal in `LineItemsEditor` — `totals` wandert als Prop weiter.
  const totals = useMemo(() => computeDraftTotals(draft), [draft]);
  // Kennzeichen Kleinbetragsrechnung (§ 33 UStDV): dieselbe Domainfunktion wie beim Beleg, nur Kennzeichnung.
  const smallAmount = totals.error === null && draftSmallAmount(draft, totals.grossCents, displayCurrency, customers.find((c) => c.id === draft.customerId) ?? null);

  const draftIssues = useMemo(() => (checking ? draftProblems(draft) : NO_PROBLEMS), [checking, draft]);
  const problems = useMemo(() => [...draftIssues, ...serverProblems], [draftIssues, serverProblems]);
  const message = error ?? (draftIssues.length > 0 ? draftIssues.map((p) => p.text).join("\n") : undefined);
  /** Fehlversuch: Abschnitte oeffnen und die Meldung oben zeigen (gespeichert wird aus der Leiste unten). */
  function showFailure() {
    setAttempt((n) => n + 1);
    requestAnimationFrame(() => {
      bannerRef.current?.scrollIntoView({ block: "center" });
      bannerRef.current?.focus({ preventScroll: true });
    });
  }

  // Live-Vorschau: nur rechnen, solange sie zu sehen ist.
  const previewBeside = usePreviewBeside();
  const preview = useLivePreview(draft, printOverride?.layoutId, previewBeside || previewOpen);

  // Kurztexte und "weicht ab" der zugeklappten Abschnitte.
  const [templateTexts, setTemplateTexts] = useState<Partial<Record<TemplateTextField, string>>>({});
  const [attachmentCount, setAttachmentCount] = useState(attachments?.length ?? 0);
  const sections = useMemo(() => {
    const customer = customers.find((c) => c.id === draft.customerId);
    const address = (id: string) => (id ? addresses.find((a) => a.id === id)?.label : undefined);
    const context: SectionContext = {
      currency: displayCurrency,
      defaultCurrency: defaultCurrency || "EUR",
      symbol: currencySymbol(displayCurrency),
      defaultTaxScheme,
      paymentMethod: paymentMethods.find((m) => m.id === draft.paymentMethodId),
      customerPaymentMethodId: customer?.defaultPaymentMethodId,
      contactName: draft.contactPersonId ? contacts.find((c) => c.id === draft.contactPersonId)?.name : undefined,
      billingLabel: address(draft.billingAddressId),
      shippingLabel: address(draft.shippingAddressId),
      templateTexts,
      attachmentCount,
      costCenterLabel: costCenters.find((c) => c.id === draft.costCenterId)?.label ?? null,
      projectLabel: projects.find((p) => p.id === draft.projectId)?.label ?? null,
    };
    return { context, problems, attempt };
  }, [customers, contacts, addresses, paymentMethods, draft.customerId, draft.paymentMethodId, draft.contactPersonId, draft.billingAddressId, draft.shippingAddressId, displayCurrency, defaultCurrency, defaultTaxScheme, templateTexts, attachmentCount, costCenters, draft.costCenterId, projects, draft.projectId, problems, attempt]);

  // Unsaved-Guard (Verhalten laut Brief): natives `beforeunload` bei ungespeicherten
  // Aenderungen (Browser-Standarddialog) — fuer den Zurueck-LINK uebernimmt
  // `EditorHeader` stattdessen einen eigenen kleinen Bestaetigungs-`<dialog>`.
  useEffect(() => {
    if (!draft.dirty) return;
    function onBeforeUnload(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = "";
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [draft.dirty]);

  // Unsaved-Guard der Befehlspalette (Phase 13b, Task 7, Backlog 12e): meldet
  // `draft.dirty` an den `ShellProvider`, damit `CommandPalette.go()` vor `router.push`
  // nachfragen kann (siehe Kommentar dort) — der a[href]-Abfangjaeger in `EditorHeader`
  // erfasst nur echte Link-Klicks, nicht die Palettennavigation. Beim Unmount (Editor
  // verlassen, z.B. ueber den eigenen Bestaetigungs-Dialog) explizit `false`, sonst
  // bliebe der Guard nach dem Verlassen faelschlich aktiv.
  useEffect(() => {
    setUnsaved(draft.dirty);
    return () => setUnsaved(false);
  }, [draft.dirty, setUnsaved]);

  // Aktueller Stand fuer Antworten, die spaeter eintreffen (Speichern, Vorlagentexte).
  const draftRef = useRef(draft);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  // Neuanlage: leere Texte mit den Standard-Vorlagen vorbelegen, bei Angebot/AB/Proforma erneut, wenn sich die Art aendert.
  // "prefillText" setzt nur leere Felder und macht den Entwurf nicht "ungespeichert"; der Server belegt fehlende Texte beim
  // Speichern genauso vor. `templateTexts` merkt sich die eingesetzten Texte: sie gelten nicht als abweichend.
  useEffect(() => {
    if (mode === "DELIVERY_NOTE" || !isNew) return;
    let cancelled = false;
    const docType = mode === "INVOICE" ? "INVOICE" : draft.kind;
    async function loadDefault(position: "HEAD" | "FOOT" | "TERMS_DELIVERY" | "TERMS_PAYMENT", field: TemplateTextField) {
      if (cancelled || draftRef.current[field].trim() !== "") return;
      const res = await fetch(`/api/text-templates/pick?docType=${docType}&position=${position}`).catch(() => null);
      if (!res?.ok || cancelled) return;
      const text = ((await res.json()) as { body: string | null }).body;
      if (!text || cancelled) return;
      setTemplateTexts((t) => ({ ...t, [field]: text }));
      dispatch({ type: "prefillText", field, value: text });
    }
    void loadDefault("HEAD", "headerText");
    void loadDefault("FOOT", "footerText");
    if (mode === "DOCUMENT") {
      void loadDefault("TERMS_DELIVERY", "deliveryTerms");
      void loadDefault("TERMS_PAYMENT", "paymentTerms");
    }
    return () => {
      cancelled = true;
    };
  }, [mode, isNew, draft.kind]);

  // Re-Entrancy-Guard (Fix-Welle, Review Task 6): zwei schnelle Trigger VOR dem ersten
  // `draft.id` (z. B. Speichern-Knopf + AttachmentsBlock.ensureDocId, oder zwei
  // gleichzeitige Uploads ueber ensureDocId) duerfen nicht zwei POSTs und damit zwei
  // Entwuerfe erzeugen. `saveGuardRef` (persistiert ueber Renders hinweg, siehe
  // `createSaveGuard`) sorgt dafuer, dass ein zweiter Aufruf waehrend `performSave()`
  // noch laeuft DASSELBE Promise zurueckbekommt (wartet mit), statt eine eigene Anfrage
  // zu starten — dessen eigene `opts` (z. B. `navigate`) werden dabei ignoriert,
  // massgeblich ist der zuerst gestartete Aufruf. Getestet ohne DOM in
  // test/unit/save-guard.test.ts.
  const saveGuardRef = useRef(createSaveGuard<string | null>());
  function save(opts: { navigate?: boolean } = {}): Promise<string | null> {
    return saveGuardRef.current.run(() => performSave(opts));
  }

  // Task 6 (Phase 13b): Rueckgabewert (die gespeicherte Id) fuer `AttachmentsBlock`s
  // `ensureDocId` — der Nutzer laedt im Neuanlage-Editor eine Datei hoch, BEVOR er
  // explizit speichert; der Upload loest denselben Speicherweg wie der Speichern-Button
  // aus, nur ohne Navigation (`navigate: false`). Bei Fehlern weiterhin `setError` und
  // `null` (kein Beleg, kein Anhang, keine zweite Upload-Route — Koordinator-Ruling).
  async function performSave(opts: { navigate?: boolean } = {}): Promise<string | null> {
    setError(null);
    setServerProblems(NO_PROBLEMS);
    setChecking(true);
    if (draftProblems(draft).length > 0) {
      showFailure();
      return null;
    }
    setSaving(true);
    try {
      let res: Response;
      if (mode === "INVOICE") {
        const payload = toInvoicePayload(draft, isEdit);
        res = isEdit
          ? await fetch(`/api/invoices/${draft.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) })
          : await fetch("/api/invoices", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      } else if (mode === "DOCUMENT") {
        const payload = toDocumentPayload(draft, isEdit);
        res = isEdit
          ? await fetch(`/api/documents/${draft.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) })
          : await fetch("/api/documents", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      } else {
        const payload = toDeliveryNotePayload(draft, isEdit);
        res = isEdit
          ? await fetch(`/api/delivery-notes/${draft.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) })
          : await fetch("/api/delivery-notes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      }
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string; issues?: IssueLike[] };
        setError(responseErrorText(j, "Speichern fehlgeschlagen."));
        setServerProblems(
          (j.issues ?? []).flatMap((issue) => {
            const where = sectionOfIssue(issue.path ?? [], mode);
            return where ? [{ text: issueText(issue), where }] : [];
          }),
        );
        showFailure();
        setSaving(false);
        return null;
      }
      const saved = (await res.json()) as { id: string; initial: unknown };
      const id = saved.id;
      setChecking(false);
      // `replace` statt `set` — `set` setzt IMMER dirty:true, und ein gerade gespeicherter
      // Entwurf ist nicht "ungespeichert". Der gespeicherte Stand kommt vom Server (Kundenvorgaben,
      // Vorlagentexte), Eingaben waehrend des Speicherns bleiben (`mergeSavedDraft`).
      dispatch({ type: "replace", state: mergeSavedDraft(draft, draftRef.current, draftFromSaved(saved.initial, draft, taxRates)) });
      if (opts.navigate !== false) {
        router.push(`${DETAIL_BASE_PATH[mode]}/${id}`);
        router.refresh();
      } else {
        // Kein Navigieren (Aufruf ueber `ensureDocId`) — anders als der normale
        // Speichern-Button, der `saving` bis zur Navigation "true" laesst, bleibt der
        // Editor hier sichtbar und braucht den zurueckgesetzten Status.
        setSaving(false);
      }
      return id;
    } catch {
      setError("Speichern fehlgeschlagen (Netzwerkfehler).");
      showFailure();
      setSaving(false);
      return null;
    }
  }

  // Strg+S: speichern ohne Navigation, mit kurzer Rueckmeldung.
  const [justSaved, setJustSaved] = useState(false);
  useEffect(() => {
    if (!justSaved) return;
    const t = setTimeout(() => setJustSaved(false), 3000);
    return () => clearTimeout(t);
  }, [justSaved]);
  async function quickSave(): Promise<void> {
    // Ohne Aenderung nichts schreiben (kein ChangeLog-/Aktivitaetseintrag mit leerem Diff).
    if (shouldSkipQuickSave(draft)) {
      setJustSaved(true);
      return;
    }
    const id = await save({ navigate: false });
    if (id) setJustSaved(true);
  }

  // "Speichern und festschreiben" (nur Rechnungen): erst speichern; bei Fehler (Validierung,
  // Server) bleibt es beim Fehlerbanner und es wird NICHT festgeschrieben. Danach immer die
  // Bestaetigung; erst "Festschreiben" ruft die vorhandene Server-Action (finalizeInvoice) auf.
  const finalizeDialogRef = useRef<ConfirmDialogHandle>(null);
  const [finalizeId, setFinalizeId] = useState<string | null>(null);
  const [finalizing, setFinalizing] = useState(false);
  async function saveAndFinalize(): Promise<void> {
    const id = await save({ navigate: false });
    if (!id) return;
    setFinalizeId(id);
    finalizeDialogRef.current?.open();
  }
  async function confirmFinalize(): Promise<void> {
    if (!finalizeId) return;
    setFinalizing(true);
    const fd = new FormData();
    fd.set("id", finalizeId);
    try {
      await finalizeAction(fd);
    } finally {
      setFinalizing(false);
      finalizeDialogRef.current?.close();
    }
  }

  // Phase 17b: Zweitaktion "Lieferschein erstellen" — Entwurf speichern (ohne Navigation),
  // dann Statuswechsel MARK_CREATED. Bei 409 (z. B. Restmenge unterschritten) bleibt der
  // Editor offen, der Entwurf ist gespeichert.
  async function createDeliveryNote(): Promise<void> {
    const id = await save({ navigate: false });
    if (!id) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/delivery-notes/${id}/status`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "MARK_CREATED" }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        setError(j.error ?? "Lieferschein konnte nicht erstellt werden. Der Entwurf ist gespeichert.");
        showFailure();
        setSaving(false);
        return;
      }
      router.push(`${DETAIL_BASE_PATH[mode]}/${id}`);
      router.refresh();
    } catch {
      setError("Lieferschein konnte nicht erstellt werden (Netzwerkfehler). Der Entwurf ist gespeichert.");
      showFailure();
      setSaving(false);
    }
  }

  const card = "card px-4 py-1";
  // Kleinunternehmer: ein Betrag ohne Steuer, netto und brutto.
  const hideTax = draft.taxScheme === "KLEINUNTERNEHMER";
  const meta = { mode, isEdit, draft, dispatch, paymentMethods, taxCents: totals.taxCents };

  return (
    <EditorCurrencyContext.Provider value={displayCurrency}>
      <EditorSectionsContext.Provider value={sections}>
        <EditorHeader backHref={backHref} title={title} dirty={draft.dirty} saving={saving} onQuickSave={() => void quickSave()} />

        <div className="pb-6 xl:grid xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] xl:items-start xl:gap-6">
          {/* Abstand beim Fokus: die Leiste unten soll kein Feld verdecken. */}
          <div className="min-w-0 space-y-4 [&_button]:scroll-mb-32 [&_input]:scroll-mb-32 [&_select]:scroll-mb-32 [&_summary]:scroll-mb-32 [&_textarea]:scroll-mb-32">
            <div ref={bannerRef} tabIndex={-1} role="alert" className="outline-none empty:hidden">
              {message && <ErrorBanner message={message} />}
            </div>

            <RecipientBlock
              mode={mode}
              isEdit={isEdit}
              draft={draft}
              dispatch={dispatch}
              customers={customers}
              contacts={contacts}
              addresses={addresses}
              onCustomerContext={registerCustomerContext}
              offerLastDocument={offerLastDocument}
              aside={
                mode === "INVOICE" ? (
                  <PaymentTermField isEdit={isEdit} draft={draft} dispatch={dispatch} customers={customers} paymentMethods={paymentMethods} invoiceDueDays={invoiceDueDays} />
                ) : (
                  <DocumentDatesFields mode={mode} isEdit={isEdit} draft={draft} dispatch={dispatch} />
                )
              }
            >
              <MetaBlock {...meta} part="dates" />
            </RecipientBlock>

            <LineItemsEditor
              draft={draft}
              dispatch={dispatch}
              products={productList}
              taxRates={taxRates}
              mode={mode}
              totals={totals}
              onProductCreated={(p) => setProductList((list) => [...list, p])}
            />

            {/* Lieferscheine kennen weder Beleg-Rabatt noch eine Summe. */}
            {mode !== "DELIVERY_NOTE" && (
              <section aria-label="Summe" className={card}>
                <DocumentAdjustmentFields draft={draft} dispatch={dispatch} />
                <div className="border-t border-rule py-3">
                  <TotalsBlock totals={totals} draft={draft} smallAmount={smallAmount} />
                </div>
              </section>
            )}

            <section aria-label="Weitere Angaben" className={card}>
              <MetaBlock {...meta} part="payment" />
              <MoreOptions mode={mode} isEdit={isEdit} draft={draft} dispatch={dispatch} effectivePrintOptions={effectivePrintOptions} printOverride={printOverride} layouts={layouts} costCenters={costCenters} projects={projects} />
              <MetaBlock {...meta} part="tax" />
              <AttachmentsBlock mode={mode} draft={draft} docId={draft.id} attachments={attachments} onEnsureDocId={() => save({ navigate: false })} onCountChange={setAttachmentCount} />
            </section>
          </div>

          <PreviewPane state={preview.state} onRetry={preview.retry} onEnlarge={() => setPreviewOpen(true)} />
        </div>

        <EditorActionBar
          totals={mode === "DELIVERY_NOTE" ? undefined : totals}
          hideTax={hideTax}
          saving={saving}
          note={justSaved ? "Entwurf gespeichert." : null}
          save={
            mode === "DOCUMENT"
              ? { label: isEdit ? "Änderungen speichern" : "Dokument anlegen", onClick: () => void save() }
              : { label: "Entwurf speichern", onClick: () => void save() }
          }
          main={
            mode === "INVOICE"
              ? { label: "Festschreiben", title: "Speichern und festschreiben", onClick: () => void saveAndFinalize() }
              : mode === "DELIVERY_NOTE"
                ? { label: "Lieferschein erstellen", onClick: () => void createDeliveryNote() }
                : undefined
          }
          onPreview={() => setPreviewOpen(true)}
        />
      </EditorSectionsContext.Provider>

      {mode === "INVOICE" && (
        <ConfirmDialog
          ref={finalizeDialogRef}
          title="Rechnung festschreiben?"
          message="Der Entwurf ist gespeichert. Nach dem Festschreiben bekommt die Rechnung ihre Nummer und kann nicht mehr geändert werden, nur noch storniert oder korrigiert. Pflichtangaben-Hinweise zeigt die Rechnung danach an."
          confirmLabel="Festschreiben"
          busy={finalizing}
          onConfirm={() => void confirmFinalize()}
        />
      )}
      <PreviewSheet open={previewOpen} onClose={closePreview} state={preview.state} onRetry={preview.retry} />
    </EditorCurrencyContext.Provider>
  );
}
