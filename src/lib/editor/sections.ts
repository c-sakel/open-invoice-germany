/**
 * Zugeklappte Abschnitte des Beleg-Editors: Titel, gewaehlter Wert als Kurztext und ob der Wert vom Ueblichen abweicht
 * (dann oeffnet sich der Abschnitt von selbst). Reine Funktionen ohne React, damit die Regeln testbar sind.
 */
import { berlinDateKey } from "@/lib/berlin-time";
import { stripSchemeNotice } from "@/domain/invoice/mandatory";
import { deDateKey, draftIssueDeadline } from "./checks";
import { draftLacksDeliveryInfo, type DraftState } from "./draft";
import { centsOrZero, fromCents, fromPermille, permilleOrZero } from "./parse";

export type EditorSectionId =
  | "issueDate"
  | "delivery"
  | "adjustments"
  | "skonto"
  | "payment"
  | "texts"
  | "contact"
  | "tax"
  | "reference"
  | "legal"
  | "display"
  | "project"
  | "costCenter"
  | "internal"
  | "print"
  | "attachments";

export interface SectionInfo {
  title: string;
  /** Gewaehlter Wert als Kurztext, z. B. "31.12.2026 (wie Rechnungsdatum)". */
  value: string;
  /** Der Wert weicht vom Ueblichen ab oder braucht Aufmerksamkeit: Abschnitt oeffnet sich von selbst. */
  changed: boolean;
}

export interface SectionContext {
  /** Heutiger Tag (`yyyy-mm-dd`, Berlin); ohne Angabe wird er ermittelt. */
  today?: string;
  /** Anzeigewaehrung des Belegs und Waehrung aus den Einstellungen. */
  currency: string;
  defaultCurrency: string;
  symbol: string;
  defaultTaxScheme: string;
  paymentMethod?: { id: string; name: string; untdidCode?: string | null } | null;
  /** Standard-Zahlungsart des gewaehlten Kunden. */
  customerPaymentMethodId?: string | null;
  contactName?: string | null;
  billingLabel?: string | null;
  shippingLabel?: string | null;
  /** Texte, die der Editor aus den Vorlagen eingesetzt hat: unveraendert gelten sie nicht als abweichend. */
  templateTexts?: Partial<Record<TemplateTextField, string>>;
  attachmentCount?: number;
  /** Name der gewaehlten Kostenstelle. */
  costCenterLabel?: string | null;
  /** Name des gewaehlten Projekts. */
  projectLabel?: string | null;
}

export type TemplateTextField = "headerText" | "footerText" | "deliveryTerms" | "paymentTerms";

export const TAX_SCHEME_LABEL: Record<DraftState["taxScheme"], string> = {
  REGULAR: "Regelbesteuerung",
  KLEINUNTERNEHMER: "Kleinunternehmer (§ 19)",
  DIFFERENZ: "Differenzbesteuerung (§ 25a)",
  REVERSE_CHARGE: "Reverse Charge (§ 13b)",
  IG_LIEFERUNG: "Innergem. Lieferung (§ 6a)",
  IG_LEISTUNG: "Innergem. Leistung (§ 3a Abs. 2)",
  AUSFUHR: "Ausfuhrlieferung (§ 6)",
  NICHT_STEUERBAR: "Nicht steuerbar, Drittland-Leistung (§ 3a Abs. 2/4/5)",
};

/** UNTDID 4461: Kartenzahlung, die eigene Angaben (Kartennetz, letzte Ziffern) braucht. */
export const CARD_CODES: ReadonlySet<string> = new Set(["48", "54", "55"]);

const has = (s: string) => s.trim() !== "";
const list = (parts: (string | false | null | undefined)[], none: string) => parts.filter(Boolean).join(", ") || none;

function deliveryInfo(d: DraftState, today: string): SectionInfo {
  const title = d.deliveryStart || d.deliveryEnd ? "Leistungszeitraum" : "Leistungsdatum";
  if (d.deliveryStart || d.deliveryEnd) {
    const from = d.deliveryStart ? deDateKey(d.deliveryStart) : "offen";
    const to = d.deliveryEnd ? deDateKey(d.deliveryEnd) : "offen";
    return { title, value: `${from} bis ${to}`, changed: true };
  }
  const issue = d.issueDate || today;
  if (d.deliveryDateFollowsIssue) return { title, value: `${deDateKey(issue)} (wie Rechnungsdatum)`, changed: draftIssueDeadline(d, today)?.missed === true };
  if (d.deliveryDate) return { title, value: deDateKey(d.deliveryDate), changed: d.deliveryDate !== issue };
  const lacks = draftLacksDeliveryInfo(d);
  return { title, value: lacks ? "fehlt noch" : "steht im Hinweistext", changed: lacks };
}

function adjustmentsInfo(d: DraftState, sym: string): SectionInfo {
  const amount = (percent: string, cents: string) =>
    [permilleOrZero(percent) > 0 && `${fromPermille(permilleOrZero(percent))} %`, centsOrZero(cents) > 0 && `${fromCents(centsOrZero(cents))} ${sym}`].filter(Boolean).join(" und ");
  const discount = amount(d.documentDiscountPercent, d.documentDiscountAmount);
  const charge = amount(d.documentChargePercent, d.documentChargeAmount);
  return {
    title: "Rabatt oder Aufschlag",
    value: list([discount && `Rabatt ${discount}`, charge && `Aufschlag ${charge}`], "keiner"),
    changed: Boolean(discount || charge) || has(d.documentChargeReason),
  };
}

function skontoInfo(d: DraftState): SectionInfo {
  const target = (percent: string, days: string) => (has(percent) || has(days)) && `${percent.trim() || "?"} % in ${days.trim() || "?"} Tagen`;
  const value = list([target(d.skonto1Percent, d.skonto1Days), target(d.skonto2Percent, d.skonto2Days)], "kein Skonto");
  return { title: "Skonto", value, changed: value !== "kein Skonto" };
}

function paymentInfo(d: DraftState, c: SectionContext): SectionInfo {
  const method = c.paymentMethod;
  const none = d.id ? "keine Angabe" : "Standard aus den Einstellungen";
  const terms = has(d.paymentTerms);
  return {
    title: "Zahlungsart",
    value: list([method?.name ?? none, terms && "eigene Zahlungsbedingungen"], none),
    changed: terms || (method != null && ((!d.id && method.id !== (c.customerPaymentMethodId ?? "")) || CARD_CODES.has(method.untdidCode ?? ""))),
  };
}

function textsInfo(d: DraftState, c: SectionContext): SectionInfo {
  const terms = d.mode === "DOCUMENT";
  // Beim Bearbeiten ist nicht bekannt, welcher Text aus einer Vorlage stammt: er steht im Titel, oeffnet aber nicht.
  const own = (field: TemplateTextField) => !d.id && has(d[field]) && d[field] !== c.templateTexts?.[field];
  const note = has(stripSchemeNotice(d.notes, d.taxScheme));
  return {
    title: d.mode === "DELIVERY_NOTE" ? "Texte" : "Betreff und Texte",
    value: list(
      [
        d.mode !== "DELIVERY_NOTE" && has(d.subject) && `„${d.subject.trim()}“`,
        has(d.headerText) && "Kopftext",
        has(d.footerText) && "Fußtext",
        terms && has(d.deliveryTerms) && "Lieferbedingungen",
        terms && has(d.paymentTerms) && "Zahlungsbedingungen",
        note && "Hinweis",
      ],
      "keine",
    ),
    changed: has(d.subject) || note || own("headerText") || own("footerText") || (terms && (own("deliveryTerms") || own("paymentTerms"))),
  };
}

function taxInfo(d: DraftState, c: SectionContext): SectionInfo {
  const language = d.language === "en" ? "Englisch" : d.language === "de" ? "Deutsch" : "Sprache wie Kunde";
  if (d.mode === "DELIVERY_NOTE") return { title: "Sprache", value: language, changed: d.language === "en" };
  const creditNote = d.mode === "INVOICE" && d.type === "CREDIT_NOTE";
  return {
    title: "Steuer, Währung und Sprache",
    value: list([creditNote && "Gutschrift", TAX_SCHEME_LABEL[d.taxScheme], c.currency, language], ""),
    // Fremdwaehrung auf der Rechnung: der Umrechnungskurs muss sichtbar sein.
    changed: creditNote || d.taxScheme !== c.defaultTaxScheme || c.currency !== c.defaultCurrency || (d.mode === "INVOICE" && c.currency !== "EUR") || d.language === "en",
  };
}

function referenceInfo(d: DraftState): SectionInfo {
  if (d.mode === "DOCUMENT") return { title: "Bestellnummer des Kunden", value: d.customerReference.trim() || "keine", changed: has(d.customerReference) };
  const value = list(
    [has(d.orderNumber) && `Bestellung ${d.orderNumber.trim()}`, has(d.internalReference) && `intern ${d.internalReference.trim()}`, has(d.buyerReference) && `Leitweg-ID ${d.buyerReference.trim()}`],
    "keine",
  );
  return { title: "Bestellnummer und E-Rechnung", value, changed: value !== "keine" };
}

function displayInfo(d: DraftState): SectionInfo {
  return {
    title: "Anzeige auf dem Lieferschein",
    value: list([d.showArticleNumber && "Artikelnummer", d.showDescription && "Beschreibung", d.showPrices && "Preise", d.showPrices && d.showTax && "USt", d.showDeliveryAddress && "Lieferadresse"], "nur das Nötigste"),
    changed: false,
  };
}

/** Titel, Kurztext und Abweichung je Abschnitt des Entwurfs. */
export function sectionInfo(id: EditorSectionId, d: DraftState, c: SectionContext): SectionInfo {
  const today = c.today ?? berlinDateKey(new Date());
  switch (id) {
    case "issueDate":
      return {
        title: "Rechnungsdatum",
        value: d.issueDate ? deDateKey(d.issueDate) : d.id ? "fehlt noch" : `${deDateKey(today)} (heute)`,
        changed: d.id ? !d.issueDate : has(d.issueDate) && d.issueDate !== today,
      };
    case "delivery":
      return deliveryInfo(d, today);
    case "adjustments":
      return adjustmentsInfo(d, c.symbol);
    case "skonto":
      return skontoInfo(d);
    case "payment":
      return paymentInfo(d, c);
    case "texts":
      return textsInfo(d, c);
    case "contact": {
      const value = list([c.contactName, c.billingLabel && `Rechnung an ${c.billingLabel}`, c.shippingLabel && `Lieferung an ${c.shippingLabel}`], "wie beim Kunden hinterlegt");
      return { title: "Ansprechpartner und Adressen", value, changed: Boolean(d.contactPersonId || d.billingAddressId || d.shippingAddressId) };
    }
    case "tax":
      return taxInfo(d, c);
    case "reference":
      return referenceInfo(d);
    case "legal": {
      const value = list(
        [d.consumerRetentionHint && "Aufbewahrungspflicht", d.consumerDefaultNotice === true && "Verzugshinweis immer", d.consumerDefaultNotice === false && "Verzugshinweis nie"],
        "automatisch",
      );
      return { title: "Hinweise für Privatkunden", value, changed: value !== "automatisch" };
    }
    case "display":
      return displayInfo(d);
    case "project":
      return { title: "Projekt", value: c.projectLabel || "keins", changed: has(d.projectId) };
    case "costCenter":
      return { title: "Kostenstelle", value: c.costCenterLabel || "keine", changed: has(d.costCenterId) };
    case "internal":
      return { title: "Interne Notiz", value: has(d.internalNotes) ? "vorhanden, nur für dich sichtbar" : "keine", changed: has(d.internalNotes) };
    case "print":
      return { title: "Druckoptionen", value: d.id ? "nur für diesen Beleg" : "nach dem Speichern", changed: false };
    case "attachments": {
      const n = c.attachmentCount ?? 0;
      return { title: "Anhänge", value: n === 0 ? "keine" : n === 1 ? "1 Datei" : `${n} Dateien`, changed: n > 0 };
    }
  }
}

const FIELD_SECTION: Record<string, EditorSectionId | "customer" | "lines"> = {
  customerId: "customer",
  lines: "lines",
  issueDate: "issueDate",
  deliveryDate: "delivery",
  deliveryStart: "delivery",
  deliveryEnd: "delivery",
  documentDiscountPermille: "adjustments",
  documentDiscountCents: "adjustments",
  documentChargePermille: "adjustments",
  documentChargeCents: "adjustments",
  documentChargeReason: "adjustments",
  skonto1Permille: "skonto",
  skonto1Days: "skonto",
  skonto2Permille: "skonto",
  skonto2Days: "skonto",
  paymentMethodId: "payment",
  cardPanTruncated: "payment",
  cardNetwork: "payment",
  cardHolderName: "payment",
  subject: "texts",
  headerText: "texts",
  footerText: "texts",
  deliveryTerms: "texts",
  notes: "texts",
  contactPersonId: "contact",
  billingAddressId: "contact",
  shippingAddressId: "contact",
  taxScheme: "tax",
  type: "tax",
  currency: "tax",
  language: "tax",
  fxOverrideRate: "tax",
  orderNumber: "reference",
  internalReference: "reference",
  costCenterId: "costCenter",
  projectId: "project",
  buyerReference: "reference",
  customerReference: "reference",
  consumerRetentionHint: "legal",
  consumerDefaultNotice: "legal",
  internalNotes: "internal",
};

/** Abschnitt zu einem Befund des Servers (`path` der Zod-Meldung); unbekannte Felder ergeben `null`. */
export function sectionOfIssue(path: readonly PropertyKey[], mode: DraftState["mode"]): EditorSectionId | "customer" | "lines" | null {
  const field = String(path[0] ?? "");
  if (field === "paymentTerms") return mode === "DOCUMENT" ? "texts" : "payment";
  // Lieferschein: Liefer- und Versanddatum stehen sichtbar neben dem Kunden.
  if (mode === "DELIVERY_NOTE" && field === "deliveryDate") return "customer";
  return FIELD_SECTION[field] ?? null;
}
