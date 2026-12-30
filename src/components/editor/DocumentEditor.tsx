"use client";

/**
 * Gemeinsamer Beleg-Editor-Rahmen (Phase 11c, Task 4 + Task 5) fuer Rechnung/Dokument/
 * Lieferschein: `useReducer(draftReducer, ...)` (Task 1) + Kopfbloecke (Task 4) +
 * Positionen/Summen/Fusstext (Task 5) + Weitere Optionen/Anhaenge (Task 4) +
 * PDF-Vorschau-Sheet (Task 5). Noch NICHT in eine Seite eingebunden — das uebernimmt
 * Task 6.
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { finalizeAction } from "@/app/actions/invoices";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { draftReducer, emptyDraft, toInvoicePayload, toDocumentPayload, toDeliveryNotePayload, validateDraft, shouldSkipQuickSave, mergeSavedDraft, draftFromInvoice, draftFromDocument, draftFromDeliveryNote, type DraftState, type InvoiceInitialLike, type DocumentInitialLike, type DeliveryNoteInitialLike } from "@/lib/editor/draft";
import { computeDraftTotals } from "@/lib/editor/totals";
import type { EditorMode } from "@/lib/editor/constants";
import type { EffectivePrintOptions } from "@/lib/pdf/theme";
import type { PrintOptionsOverride } from "@/schemas";
import type { EditorCustomerContext } from "@/schemas/lookup";
import type { LayoutId } from "@/lib/pdf/layouts/ids";
import type { ProductOption } from "./ProductPicker";
import type { AttachmentItem } from "@/components/AttachmentPanel";
import { ErrorBanner } from "@/components/forms/fields";
import { useShell } from "@/components/shell/ShellProvider";
import { createSaveGuard } from "@/lib/editor/save-guard";
import { EditorHeader } from "./blocks/EditorHeader";
import { RecipientBlock, type RecipientCustomerOption, type ContactOption, type AddressOption } from "./blocks/RecipientBlock";
import { draftSmallAmount } from "@/lib/editor/checks";
import { MetaBlock, type PaymentMethodOption } from "./blocks/MetaBlock";
import { HeadTextBlock } from "./blocks/HeadTextBlock";
import { LineItemsEditor } from "./blocks/LineItemsEditor";
import { DocumentAdjustmentFields } from "./blocks/DocumentAdjustmentFields";
import { TotalsBlock } from "./blocks/TotalsBlock";
import { FootTextBlock } from "./blocks/FootTextBlock";
import { PreviewSheet } from "./blocks/PreviewSheet";
import { MoreOptions } from "./blocks/MoreOptions";
import { AttachmentsBlock } from "./blocks/AttachmentsBlock";
import { EditorCurrencyContext } from "./currency-context";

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

const PRIMARY_LABEL: Record<EditorMode, { create: string; edit: string }> = {
  INVOICE: { create: "Als Entwurf speichern", edit: "Änderungen speichern" },
  DOCUMENT: { create: "Dokument anlegen", edit: "Änderungen speichern" },
  // Phase 17b: Lieferscheine werden als Entwurf gespeichert; "Lieferschein erstellen"
  // (Statuswechsel MARK_CREATED, Nummernvergabe) ist die Zweitaktion in der Kopfleiste.
  DELIVERY_NOTE: { create: "Als Entwurf speichern", edit: "Änderungen speichern" },
};

const DETAIL_BASE_PATH: Record<EditorMode, string> = {
  INVOICE: "/rechnungen",
  DOCUMENT: "/dokumente",
  DELIVERY_NOTE: "/lieferscheine",
};

/** Rohe Zod-`issues` (nicht `.flatten()`), wie sie `/api/invoices`, `/api/documents` und
 *  `/api/delivery-notes` bei einem 400 zurueckgeben (`{ error, issues: e.issues }`). */
interface SaveErrorIssue {
  path: (string | number)[];
  message: string;
}

/** I4 (Abschluss-Review): dieselbe Idee wie `PreviewSheet`s `flattenDetails` — Zod-Issues
 *  mit Feldbezug auflisten statt nur "Validierung fehlgeschlagen" ohne jeden Hinweis zu
 *  zeigen. Andere Response-Form als PreviewSheet (rohe `issues`, kein `.flatten()`), daher
 *  ein eigener kleiner Helfer statt Wiederverwendung von `flattenDetails`. */
/** Lesbare Feldnamen fuer die Kartenfelder (statt Feldpfad wie "cardPanTruncated"). */
const ISSUE_FIELD_LABELS: Record<string, string> = {
  cardPanTruncated: "Letzte 4 Ziffern",
  cardNetwork: "Kartennetz",
  cardHolderName: "Karteninhaber",
};

function flattenIssues(issues: SaveErrorIssue[] | undefined): string[] {
  if (!issues) return [];
  return issues.map((i) => {
    const label = i.path.length > 0 ? ISSUE_FIELD_LABELS[String(i.path[i.path.length - 1])] : undefined;
    if (label) return `${label}: ${i.message}`;
    return i.path.length > 0 ? `${i.path.join(".")}: ${i.message}` : i.message;
  });
}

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
  const [previewOpen, setPreviewOpen] = useState(false);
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
  // Anzeige: Belegwert > Kundenvorgabe (steckt im Draft, sobald gewaehlt) > Einstellung > EUR.
  const displayCurrency = draft.currency || defaultCurrency || "EUR";
  // Task-5-Fix (Minor): einmal pro `draft`-Aenderung berechnet statt zusaetzlich ein
  // zweites Mal in `LineItemsEditor` — `totals` wandert als Prop weiter.
  const totals = useMemo(() => computeDraftTotals(draft), [draft]);
  // Kennzeichen Kleinbetragsrechnung (§ 33 UStDV): dieselbe Domainfunktion wie beim Beleg, nur Kennzeichnung.
  const smallAmount = totals.error === null && draftSmallAmount(draft, totals.grossCents, displayCurrency, customers.find((c) => c.id === draft.customerId) ?? null);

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

  // Beide Vorbelegungs-Effekte unten (DOCUMENT/INVOICE) nutzen `replace` auf Basis des
  // jeweils AKTUELLEN Entwurfs (`draftRef`, hier bei jedem Render synchron gehalten —
  // NICHT die Closure-Variable `draft`, die beim Mount eingefroren waere), damit weder
  // zwischenzeitliche Nutzereingaben noch ein zwischenzeitlich bereits gesetztes `dirty`
  // ueberschrieben werden.
  const draftRef = useRef(draft);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  // DOCUMENT: Kopf-/Fusstext/Bedingungen bei Neuanlage vorbelegen, sobald sich die Art
  // (draft.kind) aendert — nur solange das jeweilige Feld noch leer ist und kein
  // Bearbeiten-Fall vorliegt (Kontext §1).
  // Bewusst HIER statt in `HeadTextBlock` (das nur `headerText` rendert): deckt
  // zusaetzlich `footerText` (Task 5, FootTextBlock) und `deliveryTerms`/`paymentTerms`
  // (MoreOptions, Task 4) mit ab — ein Effekt nur innerhalb eines einzelnen Blocks
  // koennte die anderen drei Felder nicht mit vorbelegen.
  //
  // Fix-Welle M2 (Abschluss-Review): nutzt jetzt — wie der INVOICE-Effekt unten — `replace`
  // auf `draftRef.current` statt der "set"-Aktion (die IMMER `dirty: true` setzt). Vorher
  // zeigte `/dokumente/neu` sofort das "ungespeichert"-Badge samt Verlassen-Bestaetigung,
  // ohne dass der Nutzer etwas getan hatte — reine Vorbelegung leerer Felder darf das nicht
  // ausloesen. Die vier Ladevorgaenge laufen sequenziell (nicht parallel per `void`), damit
  // `draftRef` zwischen den Dispatches aktuell ist — sonst koennte ein spaeterer Dispatch
  // einen frueheren mit einem veralteten Snapshot ueberschreiben (identische Begruendung wie
  // beim INVOICE-Effekt).
  useEffect(() => {
    if (mode !== "DOCUMENT" || initial) return;
    let cancelled = false;
    async function loadDefault(
      position: "HEAD" | "FOOT" | "TERMS_DELIVERY" | "TERMS_PAYMENT",
      field: "headerText" | "footerText" | "deliveryTerms" | "paymentTerms",
    ) {
      if (draftRef.current[field].trim() !== "") return;
      const res = await fetch(`/api/text-templates/pick?docType=${draftRef.current.kind}&position=${position}`);
      if (!res.ok || cancelled) return;
      const j = (await res.json()) as { body: string | null };
      if (j.body && !cancelled) dispatch({ type: "replace", state: { ...draftRef.current, [field]: j.body } });
    }
    void (async () => {
      await loadDefault("HEAD", "headerText");
      await loadDefault("FOOT", "footerText");
      await loadDefault("TERMS_DELIVERY", "deliveryTerms");
      await loadDefault("TERMS_PAYMENT", "paymentTerms");
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, initial, draft.kind]);

  // INVOICE: Kopf-/Fusstext bei Neuanlage EBENSO vorbelegen (Koordinator-Ruling, Task 5
  // — vorher zeigte nur DOCUMENT eine Client-Vorschau des Vorlagentexts vor dem ersten
  // Speichern, siehe Task-4-Report "offene Punkte"; serverseitig belegt
  // `createDraftInvoice` `headerText`/`footerText` ohnehin automatisch, wenn sie im
  // Payload fehlen — dieser Effekt macht den Text nur schon VOR dem Speichern sichtbar).
  // Nur Kopf-/Fusstext (kein `deliveryTerms`/`paymentTerms`-Vorlagenpaar wie DOCUMENT)
  // und nur einmalig bei Neuanlage (kein `draft.kind`-Wechsel wie bei DOCUMENT).
  useEffect(() => {
    if (mode !== "INVOICE" || initial) return;
    let cancelled = false;
    async function loadDefault(position: "HEAD" | "FOOT", field: "headerText" | "footerText") {
      if (draftRef.current[field].trim() !== "") return;
      const res = await fetch(`/api/text-templates/pick?docType=INVOICE&position=${position}`);
      if (!res.ok || cancelled) return;
      const j = (await res.json()) as { body: string | null };
      if (j.body && !cancelled) dispatch({ type: "replace", state: { ...draftRef.current, [field]: j.body } });
    }
    void (async () => {
      await loadDefault("HEAD", "headerText");
      await loadDefault("FOOT", "footerText");
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, initial]);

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
    const problems = validateDraft(draft);
    if (problems.length > 0) {
      setError(problems.join("\n"));
      return null;
    }
    setSaving(true);
    setError(null);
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
        const j = (await res.json().catch(() => ({}))) as { error?: string; issues?: SaveErrorIssue[] };
        setError([j.error ?? "Speichern fehlgeschlagen.", ...flattenIssues(j.issues)].join("\n"));
        setSaving(false);
        return null;
      }
      const saved = (await res.json()) as { id: string; initial: unknown };
      const id = saved.id;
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
        setSaving(false);
        return;
      }
      router.push(`${DETAIL_BASE_PATH[mode]}/${id}`);
      router.refresh();
    } catch {
      setError("Lieferschein konnte nicht erstellt werden (Netzwerkfehler). Der Entwurf ist gespeichert.");
      setSaving(false);
    }
  }

  return (
    <EditorCurrencyContext.Provider value={displayCurrency}>
      <div className="space-y-6 pb-10">
        <EditorHeader
          backHref={backHref}
          title={title}
          dirty={draft.dirty}
          saving={saving}
          primaryLabel={isEdit ? PRIMARY_LABEL[mode].edit : PRIMARY_LABEL[mode].create}
          onSave={() => void save()}
          secondaryLabel={mode === "DELIVERY_NOTE" ? "Lieferschein erstellen" : undefined}
          onSecondary={mode === "DELIVERY_NOTE" ? () => void createDeliveryNote() : undefined}
          onPreview={() => setPreviewOpen(true)}
          onQuickSave={() => void quickSave()}
          onSaveAndFinalize={mode === "INVOICE" ? () => void saveAndFinalize() : undefined}
        />

        <ErrorBanner message={error ?? undefined} />
        {justSaved && (
          <p role="status" className="text-sm text-ink-muted">
            Entwurf gespeichert.
          </p>
        )}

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
        />
        <MetaBlock mode={mode} isEdit={isEdit} draft={draft} dispatch={dispatch} customers={customers} paymentMethods={paymentMethods} invoiceDueDays={invoiceDueDays} taxCents={totals.taxCents} />

        <HeadTextBlock mode={mode} draft={draft} dispatch={dispatch} />

        <LineItemsEditor
          draft={draft}
          dispatch={dispatch}
          products={productList}
          taxRates={taxRates}
          mode={mode}
          totals={totals}
          onProductCreated={(p) => setProductList((list) => [...list, p])}
        />

        {/* Task-5-Fix 2 / Task 3: DELIVERY_NOTE kennt weder Beleg-Rabatt/-Aufschlag noch
            eine Summenanzeige — TotalsBlock wuerde hier eine Rabattzeile zeigen, die der
            Server fuer Lieferscheine gar nicht kennt; DocumentAdjustmentFields (Phase 13b,
            Task 3, aus MoreOptions verschoben) bedient dieselbe Bedingung. */}
        {mode !== "DELIVERY_NOTE" && <DocumentAdjustmentFields draft={draft} dispatch={dispatch} />}
        {mode !== "DELIVERY_NOTE" && <TotalsBlock totals={totals} draft={draft} smallAmount={smallAmount} />}

        <FootTextBlock mode={mode} draft={draft} dispatch={dispatch} />

        <MoreOptions mode={mode} isEdit={isEdit} draft={draft} dispatch={dispatch} effectivePrintOptions={effectivePrintOptions} printOverride={printOverride} layouts={layouts} />

        <AttachmentsBlock mode={mode} docId={draft.id} attachments={attachments} onEnsureDocId={() => save({ navigate: false })} />
      </div>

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
      <PreviewSheet open={previewOpen} onClose={() => setPreviewOpen(false)} mode={mode} draft={draft} layoutId={printOverride?.layoutId} />
    </EditorCurrencyContext.Provider>
  );
}
