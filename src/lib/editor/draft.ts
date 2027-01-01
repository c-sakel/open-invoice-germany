/**
 * Gemeinsamer Entwurfszustand für Rechnung/Dokument/Lieferschein (Phase 11c). Reiner
 * Reducer + Payload-Mapper — keine React-Imports hier (siehe `src/components/editor/`
 * für die Anbindung in Task 6).
 *
 * Die Payload-Mapper (`toInvoicePayload`/`toDocumentPayload`/`toDeliveryNotePayload`)
 * erzeugen bewusst exakt dieselben Objekte, die die vor Phase 11c bestehenden
 * Einzelformulare fuer Rechnung/Dokument/Lieferschein an die Domain-Aktionen
 * schickten — inklusive `optionalSelectValue`-Semantik (Anlage: leer -> `undefined`,
 * damit Kundenvorgaben greifen; Bearbeiten: leer -> `null`, damit eine Referenz aktiv
 * entfernt werden kann) und dem "leer -> 0 bei Bearbeiten, sonst undefined"-Muster bei
 * Beleg-Rabatt (Kundenkomfort-Facts).
 */
import { optionalSelectValue } from "@/lib/forms/optional-select";
import { SCHEME_CATEGORY, schemeNoticeFor, defaultTaxRate, FALLBACK_TAX_RATES, type EditorMode } from "./constants";
import type { DocLanguage } from "@/lib/i18n/doc/types";
import { notesStateDeliveryTime, stripSchemeNotice, swapSchemeNotice, withSchemeNotice } from "@/domain/invoice/mandatory";
import { toCents, toMilli, toPermille, fromCents, fromPrice, fromMilli, fromPermille, centsOrZero, milliOrZero, permilleOrZero, priceFieldError, priceFieldsOrZero, normalizePriceInput, toPrice, PRICE_FIELD_ERROR } from "./parse";
import { newLineKey } from "./ids";
import type { EditorSectionId } from "./sections";
import { blockRange, isNoopMove, slotToMoveTarget } from "./reorder";
import { LONG_TEXT_MAX, type TaxScheme } from "@/schemas";
import { productPriceForScheme, type ProductPrice } from "@/lib/small-business";

export type LineType = "ITEM" | "HEADING" | "TEXT" | "SUBTOTAL";

export interface DraftLine {
  key: string;
  lineType: LineType;
  description: string;
  descriptionLong: string;
  articleNumber: string;
  quantity: string;
  unit: string;
  price: string;
  taxRate: number;
  discountPercent: string;
  discountAmount: string;
  productId?: string | null;
  /** Phase 16e: OSS-Kategorie-Snapshot der Position (aus dem gespeicherten Beleg); `undefined` = aus Produkt ableiten. */
  ossCategory?: string;
  /** Preis und Steuersatz des uebernommenen Produkts (nur in dieser Sitzung) — Grundlage der Umrechnung beim Schemawechsel. */
  productPrice?: ProductPrice;
  /** Phase 17b: Quellbezug einer Lieferschein-Zeile (Teillieferung); bleibt beim Bearbeiten erhalten. */
  source?: { type: "QUOTE" | "INVOICE"; id: string; lineId: string } | null;
  /** Phase 18f (nur Abo-Editor): Abrechnungsart; `undefined` = fest. */
  billing?: "FIXED" | "USAGE";
  /** Phase 18f (nur Abo-Editor): Anzeigeeinheit des Verbrauchs, z. B. "Aufrufe". */
  usageUnitLabel?: string;
  /** Phase 18f (nur Abo-Editor): Id der gespeicherten Abo-Zeile; haelt den Verbrauch beim Speichern. */
  recurringLineId?: string;
  /** Leistungszeitraum der Position (`yyyy-mm-dd`, nur Rechnungen). */
  servicePeriodStart?: string;
  servicePeriodEnd?: string;
  /** Herkunft der Position aus einem Abo (Sammelrechnung); bleibt beim Bearbeiten erhalten. */
  recurringInvoiceId?: string;
  /** Gespeicherte Steuerkategorie; gilt nur, solange Schema, Satz und Zeilentyp unveraendert sind (z. B. Z bei 0 %). */
  storedTax?: { scheme: TaxScheme; rate: number; lineType: LineType; category: string };
  /** Nur Lieferschein: die gespeicherte Position hat keinen Steuersatz; bis der Nutzer einen waehlt, bleibt das so. */
  taxRateUnset?: boolean;
}

export interface DraftState {
  mode: EditorMode;
  id?: string;
  kind: "ANGEBOT" | "AUFTRAGSBESTAETIGUNG" | "PROFORMA";
  type: "INVOICE" | "CREDIT_NOTE";
  customerId: string;
  taxScheme: TaxScheme;
  /** ISO-4217-Code der Belegwaehrung. Leer = bei Neuanlage nicht gewaehlt: `toInvoicePayload`/
   *  `toDocumentPayload` senden dann `undefined`, und die Server-Kette
   *  `input.currency ?? customer.defaultCurrency ?? settings.defaultCurrency ?? Standardwaehrung` greift. */
  currency: string;
  /** `true`, sobald der Nutzer die Waehrung selbst gewaehlt hat (Reducer `set`/`currency`) —
   *  dann ueberschreibt ein spaeterer Kundenwechsel sie nicht mehr. */
  currencyTouched: boolean;
  /** Phase 16b: Belegsprache. Leer = Sprache des Kunden (Server-Kette, Snapshot am Beleg). */
  language: "" | DocLanguage;
  /** `true`, sobald der Nutzer die Sprache selbst gewaehlt hat — dann ueberschreibt ein spaeterer
   *  Kundenwechsel sie nicht mehr (analog `currencyTouched`). */
  languageTouched: boolean;
  /** Phase 16b (nur INVOICE, Fremdwaehrung): Kurs manuell, Einheiten Fremdwaehrung je 1 EUR
   *  (Anzeigeform, z. B. "1,25"); leer = Kurs aus der Kurstabelle. */
  fxOverride: string;
  /** Beim Laden gespeicherter manueller Kurs — nur dann sendet das Bearbeiten `null` zum Loeschen. */
  fxOverrideSaved: string;
  subject: string;
  headerText: string;
  footerText: string;
  deliveryTerms: string;
  paymentTerms: string;
  notes: string;
  internalNotes: string;
  /** § 14 Abs. 4 Nr. 9 / § 14b Abs. 1 S. 5 UStG — nur INVOICE (Phase 12b, Task 5). */
  consumerRetentionHint: boolean;
  /** § 286 Abs. 3 BGB (nur INVOICE): `null` = automatisch (Kundentyp Verbraucher und Einstellung), `true` = immer, `false` = nie. */
  consumerDefaultNotice: boolean | null;
  orderNumber: string;
  customerReference: string;
  internalReference: string;
  /** Kostenstelle, nur INVOICE und rein intern; leer = ohne. */
  costCenterId: string;
  /** Projekt (Rechnung, Angebot, Auftragsbestaetigung), rein intern; leer = ohne. */
  projectId: string;
  buyerReference: string;
  contactPersonId: string;
  billingAddressId: string;
  shippingAddressId: string;
  /** Phase 13b — nur INVOICE; leer bei Neuanlage bedeutet "Datum der Anlage"
   *  (`createDraftInvoice` setzt dafuer `input.issueDate ?? now`, siehe
   *  `toInvoicePayload`/`dueDaysFrom`-Kommentar unten). */
  issueDate: string;
  /** Phase 13b — nur INVOICE, reine Editor-Kopplung (kein eigenes Server-Feld): solange
   *  `true`, zieht `deliveryDate` im Reducer bei jeder `issueDate`-Aenderung automatisch
   *  nach (siehe `case "set"`). Default `false`; bei Neuanlage setzt `emptyDraft` `true`,
   *  weil `DocumentSettings.autoDeliveryDate` serverseitig ohnehin so wirkt
   *  (`invoice/create.ts:115`) — der Editor zeigt damit von Anfang an dasselbe Verhalten,
   *  das beim Speichern ohne Eingabe greifen wuerde. */
  deliveryDateFollowsIssue: boolean;
  deliveryDate: string;
  deliveryStart: string;
  deliveryEnd: string;
  dueDate: string;
  /** Fix-Welle 1, M2 (Abschluss-Review Phase 13b): `true`, sobald der Nutzer „Fällig am"
   *  (Datum ODER Tageszahl, beide dispatchen `{type:"set", field:"dueDate"}`) selbst
   *  geaendert hat — steuert, ob `toInvoicePayload` das Feld bei NEUANLAGE ueberhaupt
   *  sendet (sonst greift die Server-Prioritaetskette `customer.defaultPaymentTermsDays
   *  ?? method.paymentTermsDays ?? settings.invoiceDueDays ?? 14`, `invoice/create.ts:109`).
   *  Die automatische Vorbelegung in `MetaBlock` (Anzeige, dieselbe Kette client-seitig
   *  ueber `resolveDueDays`) dispatcht bewusst `"replace"` statt `"set"` und laesst dieses
   *  Flag dadurch unveraendert — sonst wuerde die reine Anzeige-Vorbelegung dauerhaft die
   *  serverseitige Kette durch die (ggf. abweichende) Client-Vorbelegung ersetzen. Beim
   *  Bearbeiten (`draftFromInvoice`) ohne Wirkung: `toInvoicePayload` sendet `dueDate` dort
   *  unabhaengig davon immer (Bestandsverhalten). */
  dueDateTouched: boolean;
  validUntil: string;
  shippingDate: string;
  paymentMethodId: string;
  /** Phase 18e: Kartenangaben (nur letzte 4 Ziffern); bleiben im Entwurf, die Domain setzt sie bei anderer Methode auf null. */
  cardPanTruncated: string;
  cardNetwork: string;
  cardHolderName: string;
  documentDiscountPercent: string;
  documentDiscountAmount: string;
  documentChargePercent: string;
  documentChargeAmount: string;
  documentChargeReason: string;
  skonto1Percent: string;
  skonto1Days: string;
  skonto2Percent: string;
  skonto2Days: string;
  showPrices: boolean;
  showTax: boolean;
  showArticleNumber: boolean;
  showDescription: boolean;
  showDeliveryAddress: boolean;
  lines: DraftLine[];
  grossDisplay: boolean;
  dirty: boolean;
  /** Phase 12c — die org-eigene Steuersatz-Liste (`DocumentSettings.taxRates`), zum
   *  Draft-Aufbau eingefroren: Grundlage der Vorbelegung neuer Zeilen (`defaultTaxRate`).
   *  Saetze aus Artikeln, Vorlagen und gespeicherten Zeilen werden NICHT angepasst — sie
   *  bleiben sichtbar/aenderbar, auch wenn die Liste ihn inzwischen nicht mehr enthaelt
   *  (GoBD, §51: ein Beleg verliert seinen Satz nicht, weil die Organisation die Liste
   *  aendert — spiegelt `assertAllowedTaxRates`s `existing`-Ausnahme). */
  allowedTaxRates: number[];
}

// M10 (Abschluss-Review): "set" war bisher `{ field: keyof DraftState; value: unknown }` —
// `dispatch({ type: "set", field: "showPrices", value: "ja" })` kompilierte trotz
// Typfehlers (String statt Boolean). Die Mapped-Type-Union unten koppelt `field`/`value`
// je Schluessel `K` — ein falsch typisierter `value` schlaegt jetzt am Aufrufort fehl.
// Der Reducer (`case "set"`) braucht weiterhin einen `as DraftState`-Cast fuer den
// eigentlichen Spread (bekannte TS-Grenze bei generischen Computed Properties), aber
// DIESER eine, bewusste Cast ist jetzt der einzige Ort, an dem die Korrelation nicht mehr
// geprueft wird — nicht mehr jede Aufrufstelle.
// `-?` ist notwendig, nicht nur Stil: `DraftState.id` ist optional (`id?: string`) — ohne
// `-?` bleibt die gemappte Eigenschaft fuer `K = "id"` selbst optional, und die
// anschliessende Indexzugriff-Vereinigung `[keyof DraftState]` schleust dadurch `undefined`
// in die GESAMTE `SetAction`-Union ein (nicht nur in `value` fuer "id", was korrekt waere,
// sondern strukturell in jedes Union-Mitglied) — Symptom war ein voellig unnarrowbares
// `DraftAction` im Reducer unten ("action is possibly undefined" auf einem Pflichtparameter).
// `-?` entfernt nur den Optional-Modifier der gemappten Huelle; `DraftState[K]` bleibt fuer
// "id" weiterhin korrekt `string | undefined`.
type SetAction = { [K in keyof DraftState]-?: { type: "set"; field: K; value: DraftState[K] } }[keyof DraftState];

export type DraftAction =
  | SetAction
  | { type: "setLine"; key: string; patch: Partial<DraftLine> }
  | { type: "addLine"; lineType: DraftLine["lineType"]; after?: string }
  | { type: "removeLine"; key: string }
  | { type: "moveLine"; key: string; to: number }
  | { type: "moveBlock"; key: string; slot: number }
  | { type: "duplicateLine"; key: string }
  | {
      type: "applyProduct";
      key: string;
      product: { id: string; name: string; description?: string | null; unit: string; netPriceCents: number; priceIncludesTax?: boolean; taxRate: number; taxCategory?: string; articleNumber?: string | null };
    }
  | { type: "replace"; state: DraftState }
  /** Kundenvorgabe uebernehmen (Neuanlage, Waehrung noch nicht selbst gewaehlt); leer = Server-Kette. */
  | { type: "suggestCurrency"; value: string }
  | { type: "suggestLanguage"; value: "" | DocLanguage }
  /** Zahlungsziel vorschlagen (Neuanlage, noch nicht selbst gesetzt); gilt nicht als Eingabe. */
  | { type: "suggestDueDate"; value: string }
  /** Vorlagentext in ein noch leeres Feld setzen; gilt nicht als Eingabe. */
  | { type: "prefillText"; field: "headerText" | "footerText" | "deliveryTerms" | "paymentTerms"; value: string }
  | { type: "markSaved" };

function emptyLine(lineType: LineType = "ITEM", allowed: readonly number[] = FALLBACK_TAX_RATES): DraftLine {
  return {
    key: newLineKey(),
    lineType,
    description: "",
    descriptionLong: "",
    articleNumber: "",
    quantity: "1",
    unit: "C62",
    price: "0",
    taxRate: defaultTaxRate(allowed),
    discountPercent: "0",
    discountAmount: "0",
    productId: null,
  };
}

// Ableitung zwischen Rechnungsdatum und Zahlungsziel (Phase 13b). Rein, ISO-Tagesstrings,
// Rechnung in UTC (Date.UTC) — eine lokale Zeitzone wuerde die Differenz an DST-Grenzen um
// einen Tag verschieben (dieselbe Begruendung wie utcDateOnly, src/lib/date-only.ts).
const DAY_MS = 24 * 60 * 60 * 1000;
function utcDay(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
/** Tage zwischen Rechnungs- und Faelligkeitsdatum; leer, wenn eines fehlt oder das Ziel davor liegt. */
export function dueDaysFrom(issueDate: string, dueDate: string): string {
  const a = utcDay(issueDate), b = utcDay(dueDate);
  if (a == null || b == null || b < a) return "";
  return String(Math.round((b - a) / DAY_MS));
}
/** Faelligkeitsdatum aus Rechnungsdatum + N Tagen (0..365); leer bei unvollstaendiger Eingabe. */
export function dueDateFromDays(issueDate: string, days: string): string {
  const a = utcDay(issueDate), n = Number(days.trim());
  if (a == null || !days.trim() || !Number.isInteger(n) || n < 0 || n > 365) return "";
  return new Date(a + n * DAY_MS).toISOString().slice(0, 10);
}

/** Faelligkeits-Vorbelegung bei Neuanlage (Fix-Welle 1, M2 — Abschluss-Review Phase 13b):
 *  DIESELBE Prioritaetskette wie der Server (`createDraftInvoice`, invoice/create.ts:109)
 *  — der Kunde ist die spezifischste Zusage, schlaegt die Zahlungsmethode, die wiederum
 *  die Org-weite Voreinstellung (`DocumentSettings.invoiceDueDays`) schlaegt; ohne alle
 *  drei 14 Tage (Systemdefault). Rein fuer die Client-ANZEIGE in `MetaBlock` — ob der Wert
 *  tatsaechlich gespeichert wird, entscheidet weiterhin ausschliesslich der Server:
 *  `toInvoicePayload` sendet `dueDate` bei Neuanlage nur, wenn der Nutzer es aktiv gesetzt
 *  hat (`DraftState.dueDateTouched`). */
export function resolveDueDays(customerDays: number | null | undefined, methodDays: number | null | undefined, settingsDays: number | null | undefined): number {
  return customerDays ?? methodDays ?? settingsDays ?? 14;
}

export function emptyDraft(mode: EditorMode, defaults?: Partial<DraftState>): DraftState {
  const allowedTaxRates = defaults?.allowedTaxRates ?? [...FALLBACK_TAX_RATES];
  const base: DraftState = {
    mode,
    id: undefined,
    kind: "ANGEBOT",
    type: "INVOICE",
    customerId: "",
    taxScheme: "REGULAR",
    currency: "",
    currencyTouched: false,
    language: "",
    languageTouched: false,
    fxOverride: "",
    fxOverrideSaved: "",
    subject: "",
    headerText: "",
    footerText: "",
    deliveryTerms: "",
    paymentTerms: "",
    notes: "",
    internalNotes: "",
    consumerRetentionHint: false,
    consumerDefaultNotice: null,
    orderNumber: "",
    customerReference: "",
    internalReference: "",
    costCenterId: "",
    projectId: "",
    buyerReference: "",
    contactPersonId: "",
    billingAddressId: "",
    shippingAddressId: "",
    issueDate: "",
    // Neuanlage: an — spiegelt `DocumentSettings.autoDeliveryDate` (`invoice/create.ts:115`),
    // das serverseitig ohnehin greift, wenn kein Leistungsdatum mitgesendet wird.
    // `draftFromInvoice`/`draftFromDocument` (Bearbeiten bestehender Belege) setzen dies
    // gezielt auf `false` zurueck.
    deliveryDateFollowsIssue: true,
    deliveryDate: "",
    deliveryStart: "",
    deliveryEnd: "",
    dueDate: "",
    dueDateTouched: false,
    validUntil: "",
    shippingDate: "",
    paymentMethodId: "",
    cardPanTruncated: "",
    cardNetwork: "",
    cardHolderName: "",
    documentDiscountPercent: "",
    documentDiscountAmount: "",
    documentChargePercent: "0",
    documentChargeAmount: "0",
    documentChargeReason: "",
    skonto1Percent: "",
    skonto1Days: "",
    skonto2Percent: "",
    skonto2Days: "",
    showPrices: false,
    showTax: false,
    showArticleNumber: true,
    showDescription: true,
    showDeliveryAddress: true,
    lines: [emptyLine("ITEM", allowedTaxRates)],
    grossDisplay: false,
    dirty: false,
    allowedTaxRates,
  };
  return defaults ? { ...base, ...defaults } : base;
}

const effectiveLanguage = (l: "" | DocLanguage): DocLanguage => (l === "en" ? "en" : "de");

/**
 * Sprachwechsel: ersetzt NUR den automatisch gesetzten Pflichthinweis (exakt der Hinweis der alten
 * Sprache, allein oder als Praefix `<Hinweis> — <Nutzertext>`), nie Nutzertext. Ein leerer Hinweistext
 * bekommt beim Wechsel auf Englisch den englischen Pflichthinweis; auf Deutsch ergaenzt ihn
 * `toInvoicePayload` beim Speichern.
 */
function withLanguage(state: DraftState, next: "" | DocLanguage): DraftState {
  const from = effectiveLanguage(state.language);
  const to = effectiveLanguage(next);
  let notes = state.notes;
  if (state.mode !== "DELIVERY_NOTE" && from !== to) {
    notes = swapSchemeNotice(notes, state.taxScheme, from, to);
    const newNotice = schemeNoticeFor(state.taxScheme, to);
    if (newNotice && notes.trim() === "" && to === "en") notes = newNotice;
  }
  return { ...state, language: next, notes };
}

/**
 * Schemawechsel: der automatische Pflichthinweis des alten Schemas faellt weg (den neuen ergaenzt das Speichern).
 * Produktpreise, die der Nutzer nicht geaendert hat, folgen dem Schema (Endpreis beim
 * Kleinunternehmer, sonst Netto). Selbst eingetippte Preise bleiben stehen.
 */
function withTaxScheme(state: DraftState, next: TaxScheme): DraftState {
  const lines = state.lines.map((l) => {
    if (!l.productPrice || l.price !== fromPrice(productPriceForScheme(l.productPrice, state.taxScheme))) return l;
    return { ...l, price: fromPrice(productPriceForScheme(l.productPrice, next)) };
  });
  return { ...state, taxScheme: next, notes: next === state.taxScheme ? state.notes : stripSchemeNotice(state.notes, state.taxScheme), lines };
}

export function draftReducer(state: DraftState, action: DraftAction): DraftState {
  switch (action.type) {
    case "replace":
      return action.state;
    case "markSaved":
      return { ...state, dirty: false };
    case "suggestCurrency":
      if (state.id || state.currencyTouched) return state;
      return { ...state, currency: action.value, dirty: true };
    case "suggestLanguage":
      if (state.id || state.languageTouched) return state;
      return { ...withLanguage(state, action.value), dirty: true };
    case "suggestDueDate":
      if (state.id || state.dueDateTouched || state.dueDate === action.value) return state;
      return { ...state, dueDate: action.value };
    case "prefillText":
      if (state[action.field].trim() !== "") return state;
      return { ...state, [action.field]: action.value };
    case "set":
      if (action.field === "language") {
        return { ...withLanguage(state, action.value as "" | DocLanguage), languageTouched: true, dirty: true };
      }
      // Phase 13b: das Leistungsdatum folgt dem Rechnungsdatum, solange der Nutzer die
      // Kopplung nicht geloest hat. Bewusst hier und nicht in MetaBlock: sonst muesste
      // jede weitere Stelle, die `issueDate` setzt (z. B. eine Vorlage in 13d), die
      // Kopplung nachbauen.
      if (action.field === "taxScheme") {
        return { ...withTaxScheme(state, action.value as TaxScheme), dirty: true };
      }
      if (action.field === "issueDate" && state.deliveryDateFollowsIssue) {
        return { ...state, issueDate: action.value as string, deliveryDate: action.value as string, dirty: true };
      }
      // Fix-Welle 1, M2: jede EXPLIZITE Nutzeraenderung an dueDate (Datumsfeld oder
      // Tageszahl in MetaBlock, beide dispatchen "set"/"dueDate") markiert die
      // Vorbelegung als vom Nutzer uebernommen/ueberschrieben — siehe DraftState.dueDateTouched.
      if (action.field === "dueDate") {
        return { ...state, dueDate: action.value as string, dueDateTouched: true, dirty: true };
      }
      if (action.field === "currency") {
        return { ...state, currency: action.value as string, currencyTouched: true, dirty: true };
      }
      return { ...state, [action.field]: action.value, dirty: true } as DraftState;
    case "setLine":
      return {
        ...state,
        lines: state.lines.map((l) =>
          l.key === action.key ? { ...l, ...action.patch, ...(action.patch.taxRate !== undefined ? { taxRateUnset: undefined } : {}) } : l,
        ),
        dirty: true,
      };
    case "addLine": {
      const idx = action.after ? state.lines.findIndex((l) => l.key === action.after) : state.lines.length - 1;
      const insertAt = idx === -1 ? state.lines.length : idx + 1;
      const lines = [...state.lines];
      lines.splice(insertAt, 0, emptyLine(action.lineType, state.allowedTaxRates));
      return { ...state, lines, dirty: true };
    }
    case "removeLine": {
      const lines = state.lines.filter((l) => l.key !== action.key);
      // Nie leer: die letzte verbleibende Zeile wird durch eine leere ITEM-Zeile ersetzt.
      return { ...state, lines: lines.length ? lines : [emptyLine("ITEM", state.allowedTaxRates)], dirty: true };
    }
    case "moveLine": {
      const from = state.lines.findIndex((l) => l.key === action.key);
      if (from === -1) return state;
      const lines = [...state.lines];
      const [moved] = lines.splice(from, 1);
      const to = Math.max(0, Math.min(lines.length, action.to));
      lines.splice(to, 0, moved!);
      return { ...state, lines, dirty: true };
    }
    case "moveBlock": {
      const from = state.lines.findIndex((l) => l.key === action.key);
      if (from === -1) return state;
      const [start, end] = blockRange(state.lines, from);
      const slot = Math.max(0, Math.min(state.lines.length, action.slot));
      if (isNoopMove(start, slot, end - start)) return state;
      const lines = [...state.lines];
      const moved = lines.splice(start, end - start);
      lines.splice(slotToMoveTarget(start, slot, end - start), 0, ...moved);
      return { ...state, lines, dirty: true };
    }
    case "duplicateLine": {
      const idx = state.lines.findIndex((l) => l.key === action.key);
      if (idx === -1) return state;
      // Die Kopie ist eine neue Abo-Zeile (ohne Id), sonst wuerde der Verbrauch doppelt zugeordnet.
      const copy: DraftLine = { ...state.lines[idx]!, key: newLineKey(), recurringLineId: undefined };
      const lines = [...state.lines];
      lines.splice(idx + 1, 0, copy);
      return { ...state, lines, dirty: true };
    }
    case "applyProduct": {
      // Ein Lieferschein speichert keinen Langtext, ein Text nur aus Leerzeichen ist keiner.
      const productText = state.mode === "DELIVERY_NOTE" || !action.product.description?.trim() ? "" : action.product.description;
      return {
        ...state,
        lines: state.lines.map((l) => {
          if (l.key !== action.key) return l;
          // Muster aus der ProductPicker-Verwendung: eine Beschreibung, die der Nutzer
          // selbst getippt hat, wird nicht ueberschrieben — nur wenn das Feld noch leer
          // ist oder die Zeile bereits von einem (anderen) Produkt uebernommen wurde.
          const takeOverDescription = l.description.trim() === "" || Boolean(l.productId);
          // Langtext nach derselben Regel; ein Artikel ohne Beschreibung leert den Text des vorherigen Artikels.
          const takeOverLongText = l.descriptionLong.trim() === "" || Boolean(l.productId);
          return {
            ...l,
            description: takeOverDescription ? action.product.name : l.description,
            descriptionLong: takeOverLongText ? productText : l.descriptionLong,
            // Kleinunternehmer: Endpreis, sonst Netto.
            price: fromPrice(productPriceForScheme(action.product, state.taxScheme)),
            productPrice: {
              netPriceCents: action.product.netPriceCents,
              priceIncludesTax: action.product.priceIncludesTax,
              taxRate: action.product.taxRate,
            },
            unit: action.product.unit,
            // Nie still auf einen anderen Satz wechseln: ein nicht freigegebener Satz bleibt sichtbar
            // ("nicht mehr zulässig") und assertAllowedTaxRates lehnt ihn beim Speichern mit Hinweis ab.
            taxRate: action.product.taxRate,
            articleNumber: action.product.articleNumber ?? "",
            productId: action.product.id,
            // Produktwahl: Kategorie wird beim Speichern frisch aus dem Produkt uebernommen.
            ossCategory: undefined,
            // Kategorie des Produkts (z. B. Z bei 0 %) gilt nur in der Regelbesteuerung; jedes andere Schema bestimmt sie selbst.
            storedTax: action.product.taxCategory
              ? { scheme: "REGULAR", rate: action.product.taxRate, lineType: "ITEM", category: action.product.taxCategory }
              : undefined,
            taxRateUnset: undefined,
          };
        }),
        dirty: true,
      };
    }
    default:
      return state;
  }
}

// ── Payload-Mapper ──────────────────────────────────────────────────────────
// centsOrZero/milliOrZero/permilleOrZero leben in parse.ts (Fix 1: dieselben
// geklemmten Helfer wie totals.ts, damit Live-Summen und Payload nie auseinanderlaufen).

function daysOrUndefined(s: string): number | undefined {
  const n = parseInt(s, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Zeilen des Entwurfs als Rechnungs-Payload (Rechnung und Abo-Vorlage teilen die Abbildung). */
export type LinePayload = ReturnType<typeof draftLinePayload> & {
  id?: string;
  billing?: "FIXED" | "USAGE";
  usageUnitLabel?: string;
};

function draftLinePayload(l: DraftLine, taxScheme: TaxScheme) {
  const taxRate = l.lineType === "ITEM" && taxScheme === "REGULAR" ? l.taxRate : 0;
  const stored = l.storedTax;
  const keepCategory = stored !== undefined && stored.scheme === taxScheme && stored.rate === taxRate && stored.lineType === l.lineType;
  return {
    lineType: l.lineType,
    description: l.description,
    descriptionLong: l.descriptionLong.trim() ? l.descriptionLong : undefined,
    articleNumber: l.articleNumber || undefined,
    quantityMilli: l.lineType === "ITEM" ? milliOrZero(l.quantity) : 0,
    unit: l.unit || "C62",
    ...(l.lineType === "ITEM" ? priceFieldsOrZero(l.price) : { unitNetPriceCents: 0, unitNetPriceMilliCents: null }),
    taxRate,
    taxCategory: keepCategory ? stored.category : (SCHEME_CATEGORY[taxScheme] ?? "S"),
    discountPermille: l.lineType === "ITEM" ? permilleOrZero(l.discountPercent) : 0,
    discountCents: l.lineType === "ITEM" ? centsOrZero(l.discountAmount) : 0,
    ossCategory: l.lineType === "ITEM" ? l.ossCategory : undefined,
    // Snapshot-Bezug zum Produkt (kein Live-Lookup); Server leitet daraus die OSS-Kategorie ab.
    productId: l.lineType === "ITEM" ? (l.productId ?? undefined) : undefined,
    ...(l.lineType === "ITEM" && (l.servicePeriodStart || l.servicePeriodEnd)
      ? { servicePeriodStart: l.servicePeriodStart || undefined, servicePeriodEnd: l.servicePeriodEnd || undefined }
      : {}),
    ...(l.recurringInvoiceId ? { recurringInvoiceId: l.recurringInvoiceId } : {}),
  };
}

/**
 * `recurring` (Abo-Editor, Phase 18f) ergaenzt Zeilen-Id, Abrechnungsart und Einheitentext;
 * Verbrauchszeilen tragen Menge 0 (die Menge ergibt sich beim Lauf aus dem Verbrauch).
 * Ohne `recurring` bleibt die Nutzlast unveraendert.
 */
export function draftLinesToPayload(lines: readonly DraftLine[], taxScheme: TaxScheme, opts?: { recurring?: boolean }): LinePayload[] {
  return lines.map((l) => {
    const base = draftLinePayload(l, taxScheme);
    if (!opts?.recurring) return base;
    const usage = l.lineType === "ITEM" && l.billing === "USAGE";
    const label = l.usageUnitLabel?.trim();
    return {
      ...base,
      ...(usage ? { quantityMilli: 0 } : {}),
      ...(l.recurringLineId ? { id: l.recurringLineId } : {}),
      billing: usage ? ("USAGE" as const) : ("FIXED" as const),
      ...(usage && label ? { usageUnitLabel: label } : {}),
    };
  });
}

/**
 * Editor-Vorabwarnung zu § 14 Abs. 4 Nr. 6: true, wenn der Entwurf weder Leistungsdatum noch vollstaendigen
 * Zeitraum noch einen Freitext mit Leistungszeitpunkt traegt — dieselbe Regel wie beim Festschreiben
 * (`notesStateDeliveryTime`). Folgt das Leistungsdatum dem Belegdatum, gilt es als gesetzt. Kennzeichnet nur.
 */
export function draftLacksDeliveryInfo(
  d: Pick<DraftState, "deliveryDate" | "deliveryStart" | "deliveryEnd" | "deliveryDateFollowsIssue" | "notes">,
): boolean {
  if (d.deliveryDate.trim() || d.deliveryDateFollowsIssue) return false;
  if (d.deliveryStart.trim() && d.deliveryEnd.trim()) return false;
  return !notesStateDeliveryTime(d.notes);
}

/** Hinweistext samt Pflichthinweis des Steuerschemas (Rechnungen und Angebote). */
function notesWithSchemeNotice(d: DraftState): string | undefined {
  return withSchemeNotice(d.notes, d.taxScheme, effectiveLanguage(d.language));
}

export function toInvoicePayload(d: DraftState, isEdit: boolean): Record<string, unknown> {
  const finalNotes = notesWithSchemeNotice(d);
  const lines = draftLinesToPayload(d.lines, d.taxScheme);
  // Bearbeiten: ein geleertes Feld geht als `null` an den Server (Weglassen hiesse "unveraendert").
  const clearable = (v: string) => optionalSelectValue(v, isEdit);
  const empty = isEdit ? null : undefined;

  const shared: Record<string, unknown> = {
    customerId: d.customerId,
    taxScheme: d.taxScheme,
    currency: d.currency || undefined,
    language: d.language || undefined,
    // Phase 16b: manueller Kurs nur bei Fremdwaehrung; beim Bearbeiten loescht null ihn.
    fxOverrideRate: d.fxOverride.trim() && d.currency !== "EUR" ? d.fxOverride.trim() : isEdit && d.fxOverrideSaved ? null : undefined,
    subject: clearable(d.subject),
    orderNumber: clearable(d.orderNumber),
    internalReference: clearable(d.internalReference),
    costCenterId: optionalSelectValue(d.costCenterId, isEdit),
    projectId: optionalSelectValue(d.projectId, isEdit),
    buyerReference: clearable(d.buyerReference),
    contactPersonId: optionalSelectValue(d.contactPersonId, isEdit),
    billingAddressId: optionalSelectValue(d.billingAddressId, isEdit),
    shippingAddressId: optionalSelectValue(d.shippingAddressId, isEdit),
    // Phase 13b — leer (Neuanlage, Feld nicht angefasst): `createDraftInvoice` setzt dann
    // `input.issueDate ?? now` (invoice/create.ts:102), genau wie ohne dieses Feld vorher.
    // `toDocumentPayload` bekommt bewusst KEIN issueDate: `createDocument` setzt es fest auf
    // `now` (document/create.ts:167) und kennt kein Eingabefeld dafuer.
    issueDate: d.issueDate || undefined,
    deliveryStart: clearable(d.deliveryStart),
    deliveryEnd: clearable(d.deliveryEnd),
    deliveryDate: clearable(d.deliveryDate),
    // Fix-Welle 1 (M2): bei Neuanlage nur senden, wenn der Nutzer Tage/Datum AKTIV
    // gesetzt hat (`dueDateTouched`, siehe Reducer `case "set"` und `DraftState`-Kommentar)
    // — sonst wuerde `MetaBlock`s reine Anzeige-Vorbelegung (dieselbe Kette wie der Server,
    // aber zum Ladezeitpunkt eingefroren) die serverseitige Prioritaetskette dauerhaft
    // ersetzen. Beim Bearbeiten unveraendert: ein bereits gespeichertes/angezeigtes
    // Zahlungsziel wird weiterhin immer mitgesendet (Bestandsverhalten).
    dueDate: isEdit || d.dueDateTouched ? clearable(d.dueDate) : undefined,
    notes: finalNotes ?? empty,
    internalNotes: clearable(d.internalNotes),
    consumerRetentionHint: d.consumerRetentionHint,
    // Beim Bearbeiten setzt null die Vorgabe auf "automatisch" zurueck; bei Neuanlage genuegt das Weglassen.
    consumerDefaultNotice: isEdit ? d.consumerDefaultNotice : (d.consumerDefaultNotice ?? undefined),
    paymentTerms: clearable(d.paymentTerms),
    // Fix 2 (Task-1-Review): createDraftInvoice waehlt bei Neuanlage die INVOICE-HEAD/
    // FOOT-Textvorlage nur, wenn headerText/footerText UNDEFINED ist (`input.headerText
    // ?? pickTextTemplate(...)`) — ein leerer, aber gesetzter String wuerde die
    // Vorlagenauswahl unterdruecken. Beim Bearbeiten liest updateDraftInvoice dagegen
    // jeden Wert !== undefined (auch ""), um das Feld gezielt leeren zu koennen.
    headerText: isEdit ? d.headerText : d.headerText || undefined,
    footerText: isEdit ? d.footerText : d.footerText || undefined,
    documentDiscountPermille: d.documentDiscountPercent.trim() ? permilleOrZero(d.documentDiscountPercent) : isEdit ? 0 : undefined,
    documentDiscountCents: d.documentDiscountAmount.trim() ? centsOrZero(d.documentDiscountAmount) : isEdit ? 0 : undefined,
    documentChargePermille: permilleOrZero(d.documentChargePercent),
    documentChargeCents: centsOrZero(d.documentChargeAmount),
    documentChargeReason: clearable(d.documentChargeReason),
    skonto1Permille: d.skonto1Percent ? permilleOrZero(d.skonto1Percent) : empty,
    skonto1Days: daysOrUndefined(d.skonto1Days) ?? empty,
    skonto2Permille: d.skonto2Percent ? permilleOrZero(d.skonto2Percent) : empty,
    skonto2Days: daysOrUndefined(d.skonto2Days) ?? empty,
    paymentMethodId: clearable(d.paymentMethodId),
    cardPanTruncated: d.cardPanTruncated.trim() || null,
    cardNetwork: d.cardNetwork.trim() || null,
    cardHolderName: d.cardHolderName.trim() || null,
    lines,
  };

  return isEdit ? shared : { ...shared, type: d.type };
}

export function toDocumentPayload(d: DraftState, isEdit: boolean): Record<string, unknown> {
  // Bearbeiten: ein geleertes Feld geht als `null` an den Server (Weglassen hiesse "unveraendert").
  const clearable = (v: string) => optionalSelectValue(v, isEdit);
  const lines = draftLinesToPayload(d.lines, d.taxScheme);

  const shared: Record<string, unknown> = {
    customerId: d.customerId,
    taxScheme: d.taxScheme,
    currency: d.currency || undefined,
    language: d.language || undefined,
    subject: clearable(d.subject),
    customerReference: clearable(d.customerReference),
    projectId: optionalSelectValue(d.projectId, isEdit),
    contactPersonId: optionalSelectValue(d.contactPersonId, isEdit),
    billingAddressId: optionalSelectValue(d.billingAddressId, isEdit),
    validUntil: clearable(d.validUntil),
    headerText: clearable(d.headerText),
    footerText: clearable(d.footerText),
    deliveryTerms: clearable(d.deliveryTerms),
    paymentTerms: clearable(d.paymentTerms),
    documentDiscountPermille: d.documentDiscountPercent.trim() ? permilleOrZero(d.documentDiscountPercent) : isEdit ? 0 : undefined,
    documentDiscountCents: d.documentDiscountAmount.trim() ? centsOrZero(d.documentDiscountAmount) : isEdit ? 0 : undefined,
    documentChargePermille: permilleOrZero(d.documentChargePercent),
    documentChargeCents: centsOrZero(d.documentChargeAmount),
    documentChargeReason: clearable(d.documentChargeReason),
    notes: notesWithSchemeNotice(d) ?? (isEdit ? null : undefined),
    internalNotes: clearable(d.internalNotes),
    lines,
  };

  return isEdit ? shared : { kind: d.kind, ...shared };
}

export function toDeliveryNotePayload(d: DraftState, isEdit = false): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    customerId: d.customerId,
    language: d.language || undefined,
    contactPersonId: optionalSelectValue(d.contactPersonId, isEdit),
    shippingAddressId: optionalSelectValue(d.shippingAddressId, isEdit),
    // Beim Bearbeiten sendet ein geleertes Datum `null` (PATCH leert das Feld).
    deliveryDate: d.deliveryDate || (isEdit ? null : undefined),
    // Fix 2 (Task-1-Review): shippingDate/internalNotes sind in createDeliveryNoteSchema
    // vorhanden, der Editor exponiert sie hier zusaetzlich.
    shippingDate: d.shippingDate || (isEdit ? null : undefined),
    internalNotes: isEdit ? d.internalNotes : d.internalNotes || undefined,
    // Fix-Welle I1/I2 (Abschluss-Review): headerText/footerText/showDeliveryAddress werden
    // im Editor angezeigt (HeadTextBlock/FootTextBlock/MoreOptions fuer ALLE drei Modi,
    // siehe dortige Kommentare) und von createDeliveryNoteSchema/createDeliveryNoteWithinTx
    // verarbeitet — vorher fielen sie hier still unter den Tisch, obwohl der Nutzer sie
    // sichtbar bedienen konnte (Lastenheft 59, "keine Buttons ohne Backend").
    headerText: isEdit ? d.headerText : d.headerText || undefined,
    footerText: isEdit ? d.footerText : d.footerText || undefined,
    showPrices: d.showPrices,
    showTax: d.showTax,
    showArticleNumber: d.showArticleNumber,
    showDescription: d.showDescription,
    showDeliveryAddress: d.showDeliveryAddress,
    notes: isEdit ? d.notes : d.notes || undefined,
    // Lieferscheine kennen keinen lineType — nur ITEM-Zeilen ergeben eine gueltige
    // Lieferschein-Position (deliveryNoteLineInputSchema verlangt quantityMilli > 0).
    lines: d.lines
      .filter((l) => l.lineType === "ITEM")
      .map((l) => ({
        description: l.description,
        articleNumber: l.articleNumber || undefined,
        productId: l.productId ?? undefined,
        quantityMilli: milliOrZero(l.quantity),
        unit: l.unit,
        // Lieferschein: nur Cent (dokumentierte Grenze); leer = Position ohne Preis (nicht 0,00).
        unitNetPriceCents: l.price.trim() === "" ? undefined : priceFieldsOrZero(l.price).unitNetPriceCents,
        taxRate: l.taxRateUnset ? undefined : d.taxScheme === "REGULAR" ? l.taxRate : 0,
        ...(l.source ? { sourceType: l.source.type, sourceId: l.source.id, sourceLineId: l.source.lineId } : {}),
      })),
  };
  // Phase 17b: Erstellen laeuft ueber den Statuswechsel (MARK_CREATED), der Editor
  // legt Lieferscheine immer als Entwurf an. PATCH kennt `draft` nicht (strict).
  if (!isEdit) payload.draft = true;
  return payload;
}

/** Meldung der Vorabpruefung samt Stelle im Editor (Abschnitt, der sich dann oeffnet). */
export interface DraftProblem {
  text: string;
  where: "customer" | "lines" | EditorSectionId;
}

/** Vorabpruefung vor dem Speichern; `validateDraft` liefert nur die Texte. */
export function draftProblems(d: DraftState): DraftProblem[] {
  const problems: DraftProblem[] = [];
  const line = (text: string) => problems.push({ text, where: "lines" });
  if (!d.customerId) problems.push({ text: "Kunde ist nicht ausgewählt.", where: "customer" });
  // Bei Neuanlage bedeutet leer "Datum der Anlage"; ein gespeicherter Beleg hat immer ein Datum.
  if (d.mode === "INVOICE" && d.id && !d.issueDate) problems.push({ text: "Rechnungsdatum fehlt.", where: "issueDate" });

  const itemLines = d.lines.filter((l) => l.lineType === "ITEM");
  if (itemLines.length === 0) {
    line("Mindestens eine Position ist erforderlich.");
  }
  itemLines.forEach((l, idx) => {
    const quantityMilli = toMilli(l.quantity);
    if (quantityMilli === null || quantityMilli === 0) {
      line(`Position ${idx + 1}: Menge muss angegeben werden (ungleich 0).`);
    }
    // Lieferschein-Positionen duerfen ohne Preis bleiben.
    if (toPrice(l.price) === null && !(d.mode === "DELIVERY_NOTE" && l.price.trim() === "")) {
      line(`Position ${idx + 1}: ${priceFieldError(l.price) ?? PRICE_FIELD_ERROR} (z. B. 1.234,56 oder 0,002).`);
    }
    if (d.mode !== "DELIVERY_NOTE" && l.descriptionLong.length > LONG_TEXT_MAX) {
      line(`Position ${idx + 1}: Langtext ist zu lang (höchstens ${LONG_TEXT_MAX} Zeichen).`);
    }
    if (l.discountPercent.trim() && toPermille(l.discountPercent) === null) {
      line(`Position ${idx + 1}: Rabatt in % ist ungültig (z. B. 2,5).`);
    }
    if (l.discountAmount.trim() && toCents(l.discountAmount) === null) {
      line(`Position ${idx + 1}: Rabatt in € ist ungültig (z. B. 1.234,56).`);
    }
  });

  // Hotfix Betragseingabe: die Payload-Mapper machen aus nicht lesbaren Werten still 0
  // (permilleOrZero/centsOrZero) — deshalb hier vorab sichtbar melden.
  const headerFields: Array<[string, string, (s: string) => number | null, EditorSectionId]> = [
    ["Belegrabatt in %", d.documentDiscountPercent, toPermille, "adjustments"],
    ["Belegrabatt in €", d.documentDiscountAmount, toCents, "adjustments"],
    ["Zuschlag in %", d.documentChargePercent, toPermille, "adjustments"],
    ["Zuschlag in €", d.documentChargeAmount, toCents, "adjustments"],
    ["Skonto 1 in %", d.skonto1Percent, toPermille, "skonto"],
    ["Skonto 2 in %", d.skonto2Percent, toPermille, "skonto"],
  ];
  for (const [label, value, parse, where] of headerFields) {
    if (value.trim() && parse(value) === null) problems.push({ text: `${label} ist ungültig (z. B. 2,5 bzw. 1.234,56).`, where });
  }

  // I4 (Abschluss-Review): ITEM/HEADING/TEXT verlangen serverseitig eine Beschreibung
  // (invoiceLineInputSchema/deliveryNoteLineInputSchema: description z.string().min(1)) —
  // ohne diese Pruefung landet z. B. eine durch "Enter" in der letzten Zeile versehentlich
  // angelegte leere ITEM-Zeile erst als feldloses "Validierung fehlgeschlagen"-Banner beim
  // Server (siehe DocumentEditor.save()). SUBTOTAL bewusst ausgenommen (Koordinator-Ruling):
  // eine leere Zwischensummen-Bezeichnung faengt der Server ab (jetzt mit lesbarer Meldung,
  // siehe save()), soll den Editor aber nicht zusaetzlich vorab blockieren.
  d.lines.forEach((l, idx) => {
    if (l.lineType === "SUBTOTAL") return;
    if (l.description.trim() === "") {
      line(`Zeile ${idx + 1}: Beschreibung fehlt.`);
    }
  });

  return problems;
}

export function validateDraft(d: DraftState): string[] {
  return draftProblems(d).map((p) => p.text);
}

// ── initial -> Draft (Bearbeiten bestehender Belege) ─────────────────────────

/** Zeilenform der Bearbeiten-Seiten (`InvoiceInitialLike`/`DocumentInitialLike` unten).
 *  M4 (Abschluss-Review): kein `export` mehr — kein Importer, die Seiten bauen ihre
 *  Zeilenobjekte inline innerhalb von `InvoiceInitialLike["lines"]`/`DocumentInitialLike["lines"]`. */
export interface InitialLineLike {
  lineType: LineType;
  description: string;
  descriptionLong: string;
  articleNumber: string;
  quantity: string;
  unit: string;
  price: string;
  taxRate: number;
  discountPercent: string;
  discountAmount: string;
  /** Phase 16e: gespeicherte OSS-Kategorie der Position (bleibt beim Bearbeiten erhalten). */
  ossCategory?: string | null;
  /** Gespeicherte Produktreferenz (Snapshot); bleibt beim Bearbeiten erhalten. */
  productId?: string | null;
  /** Gespeicherte Steuerkategorie (bleibt erhalten, solange Schema und Satz gleich bleiben). */
  taxCategory?: string;
  /** Leistungszeitraum der Position (`yyyy-mm-dd`) und Herkunft aus einem Abo (nur Rechnungen). */
  servicePeriodStart?: string;
  servicePeriodEnd?: string;
  recurringInvoiceId?: string | null;
  /** Phase 18f (Abo-Editor): gespeicherte Zeilen-Id, Abrechnungsart und Einheitentext. */
  recurringLineId?: string;
  billing?: "FIXED" | "USAGE";
  usageUnitLabel?: string | null;
}

/** Shape, das `src/app/rechnungen/[id]/bearbeiten/page.tsx` aus der geladenen Rechnung baut und an `draftFromInvoice` uebergibt. */
export interface InvoiceInitialLike {
  id: string;
  customerId: string;
  taxScheme: string;
  /** ISO-4217-Code des gespeicherten Belegs. */
  currency?: string;
  /** Belegsprache (Snapshot). */
  language?: string;
  /** Manueller Kurs (Anzeigeform, z. B. "1,25"), leer = keiner. */
  fxOverrideRate?: string;

  subject: string;
  orderNumber: string;
  internalReference: string;
  costCenterId?: string;
  projectId?: string;
  buyerReference: string;
  contactPersonId: string;
  billingAddressId: string;
  shippingAddressId: string;
  /** Phase 13b — `yyyy-mm-dd`, immer gesetzt (Invoice.issueDate hat `@default(now())`). */
  issueDate: string;
  deliveryStart: string;
  deliveryEnd: string;
  deliveryDate: string;
  dueDate: string;
  notes: string;
  internalNotes: string;
  /** § 14 Abs. 4 Nr. 9 / § 14b Abs. 1 S. 5 UStG (Phase 12b, Task 5). */
  consumerRetentionHint: boolean;
  /** § 286 Abs. 3 BGB: Vorgabe am Entwurf (`null`/fehlend = automatisch). */
  consumerDefaultNotice?: boolean | null;
  paymentTerms: string;
  paymentMethodId: string;
  cardPanTruncated?: string;
  cardNetwork?: string;
  cardHolderName?: string;
  // Fix 2 (Task-1-Review, Ruling nach Task 4): headerText/footerText existieren im
  // Schema/`createDraftInvoice`/`updateDraftInvoice` bereits und werden hier mit
  // uebernommen.
  headerText: string;
  footerText: string;
  documentDiscountPercent: string;
  documentDiscountAmount: string;
  documentChargePercent: string;
  documentChargeAmount: string;
  documentChargeReason: string;
  skonto1Percent: string;
  skonto1Days: string;
  skonto2Percent: string;
  skonto2Days: string;
  lines: InitialLineLike[];
}

/** Shape, das `src/app/dokumente/[id]/bearbeiten/page.tsx` aus dem geladenen Dokument baut und an `draftFromDocument` uebergibt. */
export interface DocumentInitialLike {
  id: string;
  kind: string;
  customerId: string;
  /** Steuerschema des gespeicherten Dokuments; ohne Angabe Regelbesteuerung. */
  taxScheme?: string;
  /** ISO-4217-Code des gespeicherten Dokuments. */
  currency?: string;
  /** Belegsprache (Snapshot). */
  language?: string;
  subject: string;
  customerReference: string;
  projectId?: string;
  contactPersonId: string;
  billingAddressId: string;
  validUntil: string;
  headerText: string;
  footerText: string;
  deliveryTerms: string;
  paymentTerms: string;
  notes: string;
  internalNotes: string;
  documentDiscountPercent: string;
  documentDiscountAmount: string;
  documentChargePercent: string;
  documentChargeAmount: string;
  documentChargeReason: string;
  lines: InitialLineLike[];
}

/** Parst einen Anzeige-String und formatiert ihn ueber die kanonische Cent-/Milli-/Permille-Form zurueck — normalisiert z. B. "2.5" (Server-`.toString()`) auf "2,5". Leere/ungueltige Eingabe bleibt unveraendert (bzw. leer). */
function roundTrip(s: string | undefined, parse: (s: string) => number | null, format: (n: number) => string): string {
  if (s === undefined || s.trim() === "") return "";
  const n = parse(s);
  return n === null ? s : format(n);
}

// Phase 12c — BEWUSST keine Anpassung an die Org-Liste hier: eine bereits gespeicherte Zeile behaelt
// ihren Satz beim Oeffnen im Editor, auch wenn er nicht (mehr) in der Org-Liste steht
// (GoBD, §51 — spiegelt `assertAllowedTaxRates`s `existing`-Ausnahme, siehe
// `DraftState.allowedTaxRates`-Kommentar). `LineRow` zeigt einen solchen Satz als
// zusaetzliche, als "nicht mehr zulaessig" markierte Option, statt ihn hier stillschweigend
// auf den hoechsten freigegebenen Satz zu aendern — Speichern ohne Aenderung an der Zeile
// darf den Satz nicht verschieben.
function initialLineToDraftLine(l: InitialLineLike, taxScheme: TaxScheme): DraftLine {
  return {
    key: newLineKey(),
    lineType: l.lineType,
    description: l.description ?? "",
    descriptionLong: l.descriptionLong ?? "",
    articleNumber: l.articleNumber ?? "",
    quantity: roundTrip(l.quantity, toMilli, fromMilli),
    unit: l.unit || "C62",
    price: normalizePriceInput(l.price),
    taxRate: l.taxRate,
    discountPercent: roundTrip(l.discountPercent, toPermille, fromPermille),
    discountAmount: roundTrip(l.discountAmount, toCents, fromCents),
    productId: l.productId ?? null,
    ossCategory: l.ossCategory ?? undefined,
    ...(l.taxCategory ? { storedTax: { scheme: taxScheme, rate: l.taxRate, lineType: l.lineType, category: l.taxCategory } } : {}),
    ...(l.servicePeriodStart ? { servicePeriodStart: l.servicePeriodStart } : {}),
    ...(l.servicePeriodEnd ? { servicePeriodEnd: l.servicePeriodEnd } : {}),
    ...(l.recurringInvoiceId ? { recurringInvoiceId: l.recurringInvoiceId } : {}),
    ...(l.recurringLineId ? { recurringLineId: l.recurringLineId } : {}),
    ...(l.billing === "USAGE" ? { billing: "USAGE" as const, usageUnitLabel: l.usageUnitLabel ?? "" } : {}),
  };
}

export function draftLinesFromInitial(lines: InitialLineLike[] | undefined, allowedTaxRates: readonly number[], taxScheme: TaxScheme = "REGULAR"): DraftLine[] {
  return lines && lines.length ? lines.map((l) => initialLineToDraftLine(l, taxScheme)) : [emptyLine("ITEM", allowedTaxRates)];
}

export function draftFromInvoice(initial: InvoiceInitialLike, taxRates: readonly number[] = FALLBACK_TAX_RATES): DraftState {
  const allowedTaxRates = [...taxRates];
  const base = emptyDraft("INVOICE", { allowedTaxRates });
  return {
    ...base,
    id: initial.id,
    customerId: initial.customerId ?? "",
    taxScheme: (initial.taxScheme as TaxScheme) ?? "REGULAR",
    currency: initial.currency ?? "",
    currencyTouched: true,
    language: initial.language === "en" ? "en" : "de",
    languageTouched: true,
    fxOverride: initial.fxOverrideRate ?? "",
    fxOverrideSaved: initial.fxOverrideRate ?? "",
    subject: initial.subject ?? "",
    orderNumber: initial.orderNumber ?? "",
    internalReference: initial.internalReference ?? "",
    costCenterId: initial.costCenterId ?? "",
    projectId: initial.projectId ?? "",
    buyerReference: initial.buyerReference ?? "",
    contactPersonId: initial.contactPersonId ?? "",
    billingAddressId: initial.billingAddressId ?? "",
    shippingAddressId: initial.shippingAddressId ?? "",
    issueDate: initial.issueDate ?? "",
    // Bearbeiten bestehender Belege: die Kopplung ist standardmaessig AUS (anders als bei
    // `emptyDraft`s Neuanlage-Default `true`) — eine geladene Rechnung traegt bereits ein
    // eigenstaendiges Leistungsdatum, das eine Rechnungsdatum-Aenderung nicht ungefragt
    // ueberschreiben soll.
    deliveryDateFollowsIssue: false,
    deliveryStart: initial.deliveryStart ?? "",
    deliveryEnd: initial.deliveryEnd ?? "",
    deliveryDate: initial.deliveryDate ?? "",
    dueDate: initial.dueDate ?? "",
    // Bearbeiten: ein geladener Beleg traegt bereits ein explizites (oder bewusst leeres)
    // Zahlungsziel — `toInvoicePayload` sendet es beim Bearbeiten ohnehin immer, dieses
    // Flag hat dort also keine Wirkung (siehe DraftState.dueDateTouched-Kommentar), wird
    // aus Konsistenzgruenden trotzdem korrekt gesetzt.
    dueDateTouched: true,
    notes: initial.notes ?? "",
    internalNotes: initial.internalNotes ?? "",
    consumerRetentionHint: initial.consumerRetentionHint ?? false,
    consumerDefaultNotice: initial.consumerDefaultNotice ?? null,
    paymentTerms: initial.paymentTerms ?? "",
    paymentMethodId: initial.paymentMethodId ?? "",
    cardPanTruncated: initial.cardPanTruncated ?? "",
    cardNetwork: initial.cardNetwork ?? "",
    cardHolderName: initial.cardHolderName ?? "",
    headerText: initial.headerText ?? "",
    footerText: initial.footerText ?? "",
    documentDiscountPercent: roundTrip(initial.documentDiscountPercent, toPermille, fromPermille),
    documentDiscountAmount: roundTrip(initial.documentDiscountAmount, toCents, fromCents),
    documentChargePercent: roundTrip(initial.documentChargePercent, toPermille, fromPermille),
    documentChargeAmount: roundTrip(initial.documentChargeAmount, toCents, fromCents),
    documentChargeReason: initial.documentChargeReason ?? "",
    skonto1Percent: roundTrip(initial.skonto1Percent, toPermille, fromPermille),
    skonto1Days: initial.skonto1Days ?? "",
    skonto2Percent: roundTrip(initial.skonto2Percent, toPermille, fromPermille),
    skonto2Days: initial.skonto2Days ?? "",
    lines: draftLinesFromInitial(initial.lines, allowedTaxRates, (initial.taxScheme as TaxScheme | undefined) ?? "REGULAR"),
    dirty: false,
  };
}

export function draftFromDocument(initial: DocumentInitialLike, taxRates: readonly number[] = FALLBACK_TAX_RATES): DraftState {
  const allowedTaxRates = [...taxRates];
  const base = emptyDraft("DOCUMENT", { allowedTaxRates });
  const kind: DraftState["kind"] =
    initial.kind === "AUFTRAGSBESTAETIGUNG" || initial.kind === "PROFORMA" || initial.kind === "ANGEBOT" ? initial.kind : "ANGEBOT";
  return {
    ...base,
    id: initial.id,
    kind,
    customerId: initial.customerId ?? "",
    taxScheme: (initial.taxScheme as TaxScheme | undefined) ?? "REGULAR",
    currency: initial.currency ?? "",
    currencyTouched: true,
    language: initial.language === "en" ? "en" : "de",
    languageTouched: true,
    subject: initial.subject ?? "",
    customerReference: initial.customerReference ?? "",
    projectId: initial.projectId ?? "",
    contactPersonId: initial.contactPersonId ?? "",
    billingAddressId: initial.billingAddressId ?? "",
    // Bearbeiten (Ruling wie draftFromInvoice): DOCUMENT kennt kein eigenes issueDate-Feld
    // im Editor, die Kopplung bleibt trotzdem konsistent auf "aus" statt des
    // `emptyDraft`-Neuanlage-Defaults `true`.
    deliveryDateFollowsIssue: false,
    validUntil: initial.validUntil ?? "",
    headerText: initial.headerText ?? "",
    footerText: initial.footerText ?? "",
    deliveryTerms: initial.deliveryTerms ?? "",
    paymentTerms: initial.paymentTerms ?? "",
    notes: initial.notes ?? "",
    internalNotes: initial.internalNotes ?? "",
    documentDiscountPercent: roundTrip(initial.documentDiscountPercent, toPermille, fromPermille),
    documentDiscountAmount: roundTrip(initial.documentDiscountAmount, toCents, fromCents),
    documentChargePercent: roundTrip(initial.documentChargePercent, toPermille, fromPermille),
    documentChargeAmount: roundTrip(initial.documentChargeAmount, toCents, fromCents),
    documentChargeReason: initial.documentChargeReason ?? "",
    lines: draftLinesFromInitial(initial.lines, allowedTaxRates, (initial.taxScheme as TaxScheme | undefined) ?? "REGULAR"),
    dirty: false,
  };
}

/** Shape, das `src/app/lieferscheine/[id]/bearbeiten/page.tsx` aus dem geladenen Lieferschein-Entwurf baut. */
export interface DeliveryNoteInitialLike {
  id: string;
  customerId: string;
  language?: string;
  contactPersonId: string;
  shippingAddressId: string;
  /** `yyyy-mm-dd` oder leer. */
  deliveryDate: string;
  shippingDate: string;
  headerText: string;
  footerText: string;
  notes: string;
  internalNotes: string;
  showPrices: boolean;
  showTax: boolean;
  showArticleNumber: boolean;
  showDescription: boolean;
  showDeliveryAddress: boolean;
  lines: {
    description: string;
    articleNumber: string;
    productId?: string | null;
    /** Anzeige-/Rohform in Einheiten (z. B. "2.5"). */
    quantity: string;
    unit: string;
    /** Anzeige-/Rohform in Euro (z. B. "9.90") oder leer. */
    price: string;
    taxRate: number | null;
    source?: { type: "QUOTE" | "INVOICE"; id: string; lineId: string } | null;
  }[];
}

export function draftFromDeliveryNote(
  initial: DeliveryNoteInitialLike,
  taxRates: readonly number[] = FALLBACK_TAX_RATES,
  taxScheme: TaxScheme = "REGULAR",
): DraftState {
  const allowedTaxRates = [...taxRates];
  const base = emptyDraft("DELIVERY_NOTE", { allowedTaxRates, taxScheme });
  const fallbackRate = emptyLine("ITEM", allowedTaxRates).taxRate;
  return {
    ...base,
    id: initial.id,
    customerId: initial.customerId,
    language: initial.language === "en" ? "en" : "de",
    languageTouched: true,
    contactPersonId: initial.contactPersonId,
    shippingAddressId: initial.shippingAddressId,
    deliveryDateFollowsIssue: false,
    deliveryDate: initial.deliveryDate,
    shippingDate: initial.shippingDate,
    headerText: initial.headerText,
    footerText: initial.footerText,
    notes: initial.notes,
    internalNotes: initial.internalNotes,
    showPrices: initial.showPrices,
    showTax: initial.showTax,
    showArticleNumber: initial.showArticleNumber,
    showDescription: initial.showDescription,
    showDeliveryAddress: initial.showDeliveryAddress,
    lines: initial.lines.length
      ? initial.lines.map((l) => ({
          ...initialLineToDraftLine({
            lineType: "ITEM",
            description: l.description,
            descriptionLong: "",
            articleNumber: l.articleNumber,
            productId: l.productId,
            quantity: l.quantity,
            unit: l.unit,
            price: l.price,
            taxRate: l.taxRate ?? fallbackRate,
            discountPercent: "",
            discountAmount: "",
          }, taxScheme),
          ...(l.taxRate === null ? { taxRateUnset: true } : {}),
          source: l.source ?? null,
        }))
      : [emptyLine("ITEM", allowedTaxRates)],
    dirty: false,
  };
}

/** Reine Bedienzustaende bzw. beim Anlegen feste Angaben: der Server kennt sie nicht, der Editor behaelt sie. */
const EDITOR_ONLY_FIELDS: ReadonlySet<keyof DraftState> = new Set([
  "mode", "id", "type", "kind", "currencyTouched", "languageTouched", "deliveryDateFollowsIssue", "dueDateTouched",
  "grossDisplay", "dirty", "allowedTaxRates", "lines",
]);

/**
 * Nach dem Speichern ohne Navigation (Strg+S): den Entwurf vom Server uebernehmen. Der Server setzt beim Anlegen
 * Kundenvorgaben (Rabatt, Ansprechpartner, Adressen, Texte), die der Editor sonst nicht kennt und die der naechste
 * PATCH wieder loeschen wuerde. Was der Nutzer waehrend des Speicherns geaendert hat (`current` weicht von `sent` ab),
 * bleibt stehen und gilt weiter als ungespeichert.
 */
export function mergeSavedDraft(sent: DraftState, current: DraftState, saved: DraftState): DraftState {
  const next: DraftState = { ...current, id: saved.id };
  let dirty = false;
  for (const key of Object.keys(saved) as (keyof DraftState)[]) {
    if (EDITOR_ONLY_FIELDS.has(key)) continue;
    if (current[key] === sent[key]) Object.assign(next, { [key]: saved[key] });
    else dirty = true;
  }
  // Zeilen: Schluessel (React-Fokus) und Produktpreis der Sitzung bleiben, der Rest kommt vom Server.
  const sameCount = sent.lines.length === saved.lines.length;
  next.lines = current.lines.map((l) => {
    const i = sent.lines.indexOf(l);
    if (i === -1 || !sameCount) return l;
    return { ...saved.lines[i]!, key: l.key, productPrice: l.productPrice };
  });
  if (current.lines.length !== sent.lines.length || current.lines.some((l, i) => l !== sent.lines[i])) dirty = true;
  return { ...next, dirty };
}

/** Strg+S ohne Aenderung an einem bereits gespeicherten Beleg schreibt nichts (kein ChangeLog-Eintrag mit leerem Diff). */
export function shouldSkipQuickSave(draft: { id?: string | null; dirty: boolean }): boolean {
  return Boolean(draft.id) && !draft.dirty;
}
