/**
 * Prüfung der Rechnungs-Pflichtangaben nach § 14 Abs. 4 / § 14a UStG sowie der
 * schema-spezifischen Pflichthinweise. Rein (keine DB) und damit voll testbar.
 *
 * Quelle: COMPLIANCE.md Abschnitt 1, 3, 8, 9. Diese Prüfung blockt das
 * Festschreiben (finalize), wenn Pflichtangaben fehlen.
 */

import { docStrings, type DocLanguage } from "@/lib/i18n/doc";
import { ZERO_TAX_SCHEMES, EU_COUNTRY_CODES, EU_VAT_PREFIXES } from "@/lib/tax";

export interface MandatoryOrg {
  legalName: string;
  addressLine1: string;
  postalCode: string;
  city: string;
  taxNumber?: string | null;
  vatId?: string | null;
}

export interface MandatoryCustomer {
  name: string;
  addressLine1: string;
  postalCode: string;
  city: string;
  vatId?: string | null;
  /** BT-47 (Handelsregisternummer/Kennung des Empfaengers). */
  legalRegistrationId?: string | null;
  countryCode?: string | null;
}

export interface MandatoryLine {
  description: string;
  quantityMilli: number;
  taxRate: number;
  taxCategory: string;
  // Phase 4b (§8) — Fix-Welle K1: HEADING/TEXT/SUBTOTAL sind reine Gliederungszeilen ohne
  // Betrag/Menge und duerfen die Pflichtangaben-Pruefung nicht mit einem
  // "Menge fehlt/0"-Befund blockieren. Fehlt lineType (Alt-Aufrufer), wird ITEM angenommen.
  lineType?: string;
}

export interface MandatoryInvoice {
  taxScheme: string;
  issueDate?: Date | string | null;
  deliveryDate?: Date | string | null;
  deliveryStart?: Date | string | null;
  deliveryEnd?: Date | string | null;
  notes?: string | null;
  isSmallAmount?: boolean; // Kleinbetragsrechnung § 33 UStDV (≤ 250 € brutto)
  /** Land der Lieferanschrift am Beleg (Bestimmungsort); massgeblich fuer die Ausfuhrpruefung. */
  deliveryCountryCode?: string | null;
  lines: readonly MandatoryLine[];
  org: MandatoryOrg;
  customer: MandatoryCustomer;
}

/**
 * Pflichthinweis-Texte je Steuerschema (§ 14 Abs. 4 Nr. 8, § 14a UStG) — deutsche Alias-
 * Sicht auf `docStrings("de").schemeNotice` (src/lib/i18n/doc/de.ts, EINZIGE Quelle des Wortlauts).
 * src/lib/editor/constants.ts und src/mcp/tools/invoices.ts importieren von hier.
 * Quellen: COMPLIANCE.md § 1 (§ 14a), § 3 (§ 34a UStDV), § 8 (§ 13b/§ 6a), § 9 (§ 25a).
 * Englische Fassungen (mit deutschem Wortlaut in Klammern) in `SCHEME_NOTICE_BY_LANG`.
 */
export const SCHEME_NOTICE: Record<string, string> = docStrings("de").schemeNotice;

/** Pflichthinweise je Belegsprache; die Pruefung (SCHEME_NOTICE_ACCEPTED) bleibt deutsch,
 *  die englischen Texte enthalten den deutschen Wortlaut deshalb in Klammern. */
export const SCHEME_NOTICE_BY_LANG: Record<DocLanguage, Record<string, string>> = {
  de: docStrings("de").schemeNotice,
  en: docStrings("en").schemeNotice,
};

/**
 * Sprachwechsel am Entwurf: ersetzt NUR den Pflichthinweis der alten Sprache (allein oder als
 * Praefix `<Hinweis> — <Nutzertext>`) durch den der neuen; anderer Text bleibt unangetastet.
 */
export function swapSchemeNotice(notes: string, scheme: string, from: DocLanguage, to: DocLanguage): string {
  const oldNotice = SCHEME_NOTICE_BY_LANG[from][scheme];
  const newNotice = SCHEME_NOTICE_BY_LANG[to][scheme];
  if (from === to || !oldNotice || !newNotice) return notes;
  const trimmed = notes.trim();
  if (trimmed === oldNotice) return newNotice;
  if (trimmed.startsWith(`${oldNotice} — `)) return `${newNotice}${trimmed.slice(oldNotice.length)}`;
  return notes;
}

/**
 * Schemawechsel am Entwurf: entfernt NUR den automatisch gesetzten Pflichthinweis des alten Schemas (je Sprache,
 * allein oder als Praefix `<Hinweis> — <Nutzertext>`); eigener Text bleibt unangetastet.
 */
export function stripSchemeNotice(notes: string, scheme: string): string {
  const trimmed = notes.trim();
  for (const byScheme of Object.values(SCHEME_NOTICE_BY_LANG)) {
    const notice = byScheme[scheme];
    if (!notice) continue;
    if (trimmed === notice) return "";
    if (trimmed.startsWith(`${notice} — `)) return trimmed.slice(notice.length + 3);
  }
  return notes;
}

/** § 14b Abs. 1 Satz 5 UStG (§ 14 Abs. 4 Nr. 9) — Text fuer PDF UND beide XML-Formate. */
export const CONSUMER_RETENTION_HINT = docStrings("de").notes.consumerRetentionHint;

/** Vergleichsform: klein, Umlaute/ß gefaltet, Whitespace normalisiert. */
export function normalizeNotice(text: string): string {
  return text
    .toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Zulaessige Formulierungen je Schema (auf normalizeNotice-Text). Ersetzt die frühere
 * Heuristik "erstes Wort des Pflichttextes kommt irgendwo vor" — die liess z. B.
 * "Steuerfreie Lieferung nach Absprache" als ig. Lieferung durchgehen. § 14a Abs. 6 UStG
 * laesst fuer § 25a genau drei Wortlaute zu.
 */
export const SCHEME_NOTICE_ACCEPTED: Record<string, RegExp[]> = {
  REVERSE_CHARGE: [/steuerschuldnerschaft des leistungsempfaengers/],
  IG_LEISTUNG: [/steuerschuldnerschaft des leistungsempfaengers/],
  IG_LIEFERUNG: [/steuerfreie innergemeinschaftliche lieferung/],
  AUSFUHR: [/steuerfreie ausfuhrlieferung/],
  NICHT_STEUERBAR: [/nicht im inland steuerbar/],
  KLEINUNTERNEHMER: [/kleinunternehmer(?=[\s\S]*\b19\b)/],
  DIFFERENZ: [
    /gebrauchtgegenstaende\s*\/\s*sonderregelung/,
    /kunstgegenstaende\s*\/\s*sonderregelung/,
    /sammlungsstuecke und antiquitaeten\s*\/\s*sonderregelung/,
  ],
};

/** Enthaelt der Text den Pflichthinweis des Schemas bereits (in zulaessiger Formulierung)? */
export function noticeContained(scheme: string, text: string): boolean {
  const accepted = SCHEME_NOTICE_ACCEPTED[scheme] ?? [];
  const normalized = normalizeNotice(text);
  return accepted.some((re) => re.test(normalized));
}

/** Stellt den Pflichthinweis des Schemas voran, sofern der Text noch keine zulaessige Formulierung enthaelt. */
export function withSchemeNotice(notes: string | undefined, scheme: string, lang: DocLanguage): string | undefined {
  const notice = SCHEME_NOTICE_BY_LANG[lang][scheme];
  return notice && !noticeContained(scheme, notes ?? "") ? `${notice}${notes ? " — " + notes : ""}` : notes || undefined;
}

/**
 * Pflichthinweis je UNTDID-5305-Steuerkategorie (A2): auch bei Regelbesteuerung (taxScheme
 * REGULAR) und Positionen mit 0 % ist der Grund der Steuerfreiheit bzw. Nichtsteuerbarkeit
 * anzugeben (§ 14 Abs. 4 Satz 1 Nr. 8 UStG). Kategorie S hat keinen Hinweis. EINZIGE Quelle
 * fuer den PDF-Ausdruck; BT-120/BT-121 der E-Rechnung stehen in src/lib/einvoice/exemption.ts.
 * Z: § 12 Abs. 3 UStG (Nullsatz, z. B. Photovoltaikanlagen). E: allgemeine Steuerbefreiung —
 * Kleinunternehmer (§ 19) und § 25a tragen ihren eigenen Schemahinweis (siehe unten).
 */
export const CATEGORY_NOTICE: Record<string, string> = docStrings("de").categoryNotice;

/** Formulierungen (normalizeNotice-Text), die den Kategorie-Hinweis im Hinweistext bereits abdecken. */
const CATEGORY_NOTICE_ACCEPTED: Record<string, RegExp[]> = {
  AE: SCHEME_NOTICE_ACCEPTED.REVERSE_CHARGE!,
  K: SCHEME_NOTICE_ACCEPTED.IG_LIEFERUNG!,
  G: SCHEME_NOTICE_ACCEPTED.AUSFUHR!,
  E: [
    ...SCHEME_NOTICE_ACCEPTED.KLEINUNTERNEHMER!,
    ...SCHEME_NOTICE_ACCEPTED.DIFFERENZ!,
    /steuerfrei|steuerbefreit|befreit/,
  ],
  Z: [/nullsatz|\b0 ?%|§ 12 abs\.? 3/],
  O: SCHEME_NOTICE_ACCEPTED.NICHT_STEUERBAR!,
};

/**
 * Welche Kategorie-Hinweise muss das PDF zusaetzlich drucken? Je in den Positionen/Steuer-
 * gruppen vorkommender Nicht-S-Kategorie genau eine Zeile — ausser der Hinweistext (`notes`,
 * z. B. der Schemahinweis) nennt den Grund bereits (keine Dublette). Reihenfolge stabil.
 */
export function categoryNoticesToPrint(categories: Iterable<string>, notes: string | null | undefined, lang: DocLanguage = "de"): string[] {
  const notices: Record<string, string> = docStrings(lang).categoryNotice;
  const normalized = normalizeNotice(notes ?? "");
  const out: string[] = [];
  for (const cat of new Set(categories)) {
    const text = notices[cat];
    if (!text) continue;
    if ((CATEGORY_NOTICE_ACCEPTED[cat] ?? []).some((re) => re.test(normalized))) continue;
    out.push(text);
  }
  return out;
}

/**
 * Freitext gilt nur als Leistungszeitpunkt, wenn er ein plausibles Datum, Monat/Jahr, Quartal/Halbjahr
 * oder den Bezug aufs Rechnungsdatum nennt (DE und EN). Bekannte Grenze: geprueft wird nur die FORM, nicht
 * die Bedeutung — jedes Datum zaehlt, auch "Zahlbar bis 30.11.2026" oder "Bestellung vom 05.03.2026".
 * Ob es der Leistungszeitpunkt ist, kann keine Regel entscheiden (siehe docs/LIMITATIONEN.md).
 */
const MONTH_NAMES =
  "Januar|Februar|März|Maerz|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember|Jan|Feb|Mär|Apr|Jun|Jul|Aug|Sep|Sept|Okt|Nov|Dez" +
  "|January|February|March|May|June|July|October|December|Mar|Oct|Dec";
export const DELIVERY_NOTE_PATTERNS: readonly RegExp[] = [
  /\b(0?[1-9]|[12]\d|3[01])\.\s?(0?[1-9]|1[0-2])\.\s?(\d{2}|\d{4})\b/,
  /\b\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/,
  new RegExp(`\\b(${MONTH_NAMES})\\.?\\s+\\d{4}\\b`, "i"),
  /\b(0?[1-9]|1[0-2])\/\d{4}\b/,
  /\bQ[1-4]\s?\/?\s?\d{4}\b/i,
  /\b(Quartal|Halbjahr|quarter|half[- ]?year)\s+\d{4}\b/i,
  /((leistungs|liefer)(datum|zeitpunkt)|datum der (leistung|lieferung))(\s+(entspricht|ist|gleich|identisch)|\s*[:=])(\s+(mit|dem|ist|identisch|gleich))*\s+(rechnungs|ausstellungs)datum/i,
  /(delivery|service|supply) date\s+(equals|is|=|is identical to|is the same as|corresponds to)\s+(the\s+)?invoice date/i,
];

/** Gemeinsame Pruefung fuer Festschreiben und Editor-Vorabwarnung: nennt der Freitext einen Leistungszeitpunkt? */
export function notesStateDeliveryTime(notes: string | null | undefined): boolean {
  const text = notes ?? "";
  return DELIVERY_NOTE_PATTERNS.some((re) => re.test(text));
}

function hasDeliveryInfo(inv: MandatoryInvoice, lenientNotes = false): boolean {
  if (inv.deliveryDate || (inv.deliveryStart && inv.deliveryEnd)) return true;
  const notes = inv.notes ?? "";
  if (!notes.trim()) return false;
  // Korrekturbelege (Storno/Gutschrift) spiegeln einen bereits festgeschriebenen Beleg: Freitext genuegt weiter.
  return lenientNotes || notesStateDeliveryTime(notes);
}

/** BR-IC-11: bei ig. Lieferung genuegt der Freitext NICHT — es braucht BT-72 oder BG-14. */
function hasDeliveryDateOrPeriod(inv: MandatoryInvoice): boolean {
  return Boolean(inv.deliveryDate || (inv.deliveryStart && inv.deliveryEnd));
}
/** Zweistelliges USt-IdNr.-Praefix, gross, ohne Leerzeichen. */
function vatPrefix(vatId: string | null | undefined): string {
  return (vatId ?? "").replace(/\s/g, "").slice(0, 2).toUpperCase();
}

export interface ValidateMandatoryOptions {
  /**
   * C1 (Fix-Welle Phase 12b): true fuer einen Korrekturbeleg (Storno via cancel.ts,
   * Teilgutschrift via credit.ts — beide setzen Invoice.correctsInvoiceId, wovon
   * finalize.ts diese Option ableitet; kuenftige CORRECTION-Belege ebenso, sobald sie
   * dieselbe Verknuepfung setzen). Ein Korrekturbeleg berichtigt ein bereits
   * festgeschriebenes Original — seine Pflichtangaben (Hinweistext, Leistungszeitraum,
   * Empfaenger-Kennung, Empfaenger-Land) sind durch das Original determiniert und vom
   * Aufrufer nicht mehr korrigierbar. Die materiellen Phase-12b-Zusatzpruefungen (BR-IC-11-
   * Datum, EU-Praefix, REVERSE_CHARGE-USt-IdNr., AUSFUHR-Land/-Aussteller-USt-IdNr.) sowie
   * die verschaerfte Hinweis-Regexpruefung wuerden sonst genau den Korrekturweg blockieren,
   * den Lastenheft §51/GoBD als EINZIGEN zulaessigen Weg fuer eine festgeschriebene
   * Rechnung vorschreiben — u. a. fuer Bestandsbelege, die vor dieser Pruefung mit
   * Alt-Hinweistext/ohne Leistungsdatum/ohne Empfaenger-USt-IdNr. wirksam festgeschrieben
   * wurden. Der Leistungszeitpunkt (Nr. 6) genuegt bei Korrekturbelegen als beliebiger Freitext
   * (Datum/Zeitraum wird weiter akzeptiert). Die uebrigen § 14-Pflichtangaben (Nr. 1-3/5,
   * USt-Satz-0-Pruefung fuer steuerbefreite Schemata) bleiben UNVERAENDERT auch fuer
   * Korrekturbelege scharf.
   */
  isCorrection?: boolean;
}

/**
 * Liefert eine Liste fehlender/fehlerhafter Pflichtangaben. Leer = ok.
 */
export function validateMandatoryFields(inv: MandatoryInvoice, opts: ValidateMandatoryOptions = {}): string[] {
  const problems: string[] = [];
  const { org, customer } = inv;
  const isCorrection = opts.isCorrection ?? false;

  // § 14 Abs. 4 Nr. 1 — Aussteller
  if (!org.legalName?.trim()) problems.push("Name des leistenden Unternehmers fehlt (§ 14 Abs. 4 Nr. 1).");
  if (!org.addressLine1?.trim() || !org.postalCode?.trim() || !org.city?.trim())
    problems.push("Vollständige Anschrift des leistenden Unternehmers fehlt (§ 14 Abs. 4 Nr. 1).");

  // § 14 Abs. 4 Nr. 2 — Steuernummer ODER USt-IdNr.
  if (!org.taxNumber?.trim() && !org.vatId?.trim())
    problems.push("Steuernummer oder USt-IdNr. des Ausstellers fehlt (§ 14 Abs. 4 Nr. 2).");

  // Kleinbetragsrechnung (§ 33 UStDV) lässt Empfängerangaben + Leistungszeitpunkt weg.
  const smallAmount = Boolean(inv.isSmallAmount);

  // § 14 Abs. 4 Nr. 1 — Empfänger (nicht bei Kleinbetrag)
  if (!smallAmount) {
    if (!customer.name?.trim()) problems.push("Name des Leistungsempfängers fehlt (§ 14 Abs. 4 Nr. 1).");
    if (!customer.addressLine1?.trim() || !customer.postalCode?.trim() || !customer.city?.trim())
      problems.push("Vollständige Anschrift des Leistungsempfängers fehlt (§ 14 Abs. 4 Nr. 1).");
  }

  // § 14 Abs. 4 Nr. 3 — Ausstellungsdatum
  if (!inv.issueDate) problems.push("Ausstellungsdatum fehlt (§ 14 Abs. 4 Nr. 3).");

  // § 14 Abs. 4 Nr. 5 — Menge/Art der Leistung. Nur ITEM-Zeilen zaehlen als Positionen im
  // Sinne dieser Vorschrift — HEADING/TEXT/SUBTOTAL sind reine Gliederungszeilen ohne
  // Betrag/Menge (§8, kein Menge-0-Workaround) und werden hier uebersprungen.
  const itemLines = inv.lines.filter((l) => (l.lineType ?? "ITEM") === "ITEM");
  if (itemLines.length === 0) problems.push("Mindestens eine Position erforderlich (§ 14 Abs. 4 Nr. 5).");
  itemLines.forEach((line, idx) => {
    if (!line.description?.trim())
      problems.push(`Position ${idx + 1}: Leistungsbeschreibung fehlt (§ 14 Abs. 4 Nr. 5).`);
    if (!Number.isFinite(line.quantityMilli) || line.quantityMilli === 0)
      problems.push(`Position ${idx + 1}: Menge fehlt/0 (§ 14 Abs. 4 Nr. 5).`);
  });

  // § 14 Abs. 4 Nr. 6 — Leistungszeitpunkt (nicht bei Kleinbetrag)
  if (!smallAmount && !hasDeliveryInfo(inv, isCorrection))
    problems.push("Leistungs-/Lieferzeitpunkt fehlt (§ 14 Abs. 4 Nr. 6) — Datum oder Zeitraum oder Hinweis erforderlich (Freitext nur mit Datum, Monat/Jahr oder „Leistungsdatum entspricht Rechnungsdatum“).");

  // § 14 Abs. 4 Nr. 8 / § 14a — Steuerausweis oder Befreiungshinweis. C1 (Fix-Welle):
  // NICHT bei Korrekturbelegen — siehe ValidateMandatoryOptions.isCorrection. Ein
  // Bestandsbeleg, dessen Hinweistext vor der exakten Regexpruefung (Task 2) mit der
  // frueheren Erst-Wort-Heuristik wirksam festgeschrieben wurde, muss weiterhin
  // stornierbar/gutschreibbar bleiben.
  const scheme = inv.taxScheme;
  const noticeRequired = SCHEME_NOTICE[scheme];
  if (noticeRequired && !isCorrection) {
    const accepted = SCHEME_NOTICE_ACCEPTED[scheme] ?? [];
    const normalized = normalizeNotice(inv.notes ?? "");
    if (!accepted.some((re) => re.test(normalized))) {
      problems.push(`Pflichthinweis für Schema ${scheme} fehlt im Hinweistext: "${noticeRequired}" (§ 14a UStG / § 14 Abs. 4 Nr. 8).`);
    }
  }
  // Bei steuerbefreiten Schemata darf KEIN USt-Satz > 0 ausgewiesen sein (§ 14c-Risiko).
  // Bleibt auch bei Korrekturbelegen scharf — kein Task-2-Blocker, sondern eine schon
  // vor Phase 12b implizit geltende, hier nur benannte Bedingung (COMPLIANCE.md § 8).
  if (ZERO_TAX_SCHEMES.has(scheme) && inv.lines.some((l) => l.taxRate > 0)) {
    problems.push(`Schema ${scheme}: Positionen dürfen keinen USt-Satz > 0 ausweisen (§ 14c-Risiko).`);
  }

  // EN 16931 BR-O-11..14: ein Beleg mit Kategorie O (nicht steuerbar) darf keine weiteren
  // Steuerkategorien enthalten; Schema NICHT_STEUERBAR setzt O fuer alle Positionen voraus.
  // Nur Neubelege (Korrekturbelege spiegeln das Original).
  if (!isCorrection) {
    const itemCategories = new Set(itemLines.map((l) => l.taxCategory));
    if ((itemCategories.has("O") && itemCategories.size > 1) || (scheme === "NICHT_STEUERBAR" && [...itemCategories].some((c) => c !== "O"))) {
      problems.push("Nicht steuerbare Leistung (Kategorie O): alle Positionen müssen die Kategorie O tragen, andere Steuerkategorien im selben Beleg sind nicht zulässig (EN 16931 BR-O-11 bis BR-O-14).");
    }
  }

  // ig. Lieferung/Leistung: USt-IdNr. beider Parteien (§ 14a Abs. 1/3) — vor Phase 12b
  // bereits geltende Pruefung, bleibt auch bei Korrekturbelegen scharf.
  if (scheme === "IG_LIEFERUNG" || scheme === "IG_LEISTUNG") {
    if (!org.vatId?.trim()) problems.push("USt-IdNr. des Ausstellers erforderlich (§ 14a Abs. 1/3).");
    if (!customer.vatId?.trim()) problems.push("USt-IdNr. des Empfängers erforderlich (§ 14a Abs. 1/3).");
  }

  // Phase 12b — materielle Zusatzvoraussetzungen (C1, Fix-Welle: die VIER neuen Blocker
  // dieses Abschnitts gelten NICHT fuer Korrekturbelege — siehe ValidateMandatoryOptions.
  // isCorrection). Ein Storno/eine Teilgutschrift spiegelt ein bereits festgeschriebenes
  // Original; seine materiellen Tatbestandsvoraussetzungen (Leistungszeitraum, Empfaenger-/
  // Ausstellerkennung, Empfaengerland) sind zum Ursprungszeitpunkt determiniert und vom
  // Korrekturpfad nicht mehr nachtraeglich herstellbar (z. B. wenn sich Kunden-Stammdaten
  // seither geaendert haben oder der Beleg vor dieser Pruefung finalisiert wurde).
  if (!isCorrection) {
    if (scheme === "IG_LIEFERUNG") {
      if (!hasDeliveryDateOrPeriod(inv)) {
        problems.push("Innergemeinschaftliche Lieferung: Leistungsdatum oder Leistungszeitraum erforderlich (§ 14 Abs. 4 Nr. 6; EN 16931 BR-IC-11) — ein Hinweistext genügt hier nicht.");
      }
      const prefix = vatPrefix(customer.vatId);
      if (customer.vatId?.trim() && (prefix === "DE" || !EU_VAT_PREFIXES.has(prefix))) {
        problems.push("USt-IdNr. des Empfängers muss aus einem anderen EU-Mitgliedstaat stammen (§ 6a Abs. 1 Nr. 4 UStG).");
      }
    }
    if (scheme === "REVERSE_CHARGE" && !customer.vatId?.trim() && !customer.legalRegistrationId?.trim()) {
      // I1: EN 16931 BR-AE-02 verlangt fuer die Rechnungszeile die Empfaenger-USt-IdNr. (BT-48)
      // ODER die Empfaenger-Kennung (BT-47, Kundenfeld legalRegistrationId). § 13b UStG selbst
      // fordert keine Empfaenger-Kennung (nur den Pflichthinweis nach § 14a Abs. 5 S. 1).
      problems.push("USt-IdNr. (BT-48) oder Handelsregisternummer (BT-47) des Empfängers erforderlich, damit die E-Rechnung EN 16931 (BR-AE-02) erfüllt ist.");
    }
    if (scheme === "NICHT_STEUERBAR") {
      // Empfaengerland DE (Inland) oder EU-Mitglied: die Leistung ist dort (B2C) in DE steuerbar bzw.
      // (B2B) nach § 3a Abs. 2 UStG im EU-Ausland zu behandeln — "nicht steuerbar" (O) waere falsch.
      const country = (customer.countryCode ?? "").toUpperCase();
      if (!country || EU_COUNTRY_CODES.has(country)) {
        problems.push("Schema NICHT_STEUERBAR gilt nur für Empfänger außerhalb der EU (Drittland); Empfängerland ist leer, Deutschland oder EU-Mitglied. Bei EU-Unternehmern IG_LEISTUNG (Reverse Charge, § 3a Abs. 2 UStG), bei Inlandsleistungen REGULAR verwenden.");
      }
    }
    if (scheme === "AUSFUHR") {
      // Bestimmungsort: Land der Lieferanschrift am Beleg, sonst Kundenland.
      const country = (inv.deliveryCountryCode ?? customer.countryCode ?? "").toUpperCase();
      if (!country || EU_COUNTRY_CODES.has(country)) {
        problems.push("Ausfuhrlieferung setzt einen Bestimmungsort außerhalb der EU voraus (§ 6 Abs. 1 UStG) — Lieferanschrift am Beleg bzw. Länderkennzeichen prüfen.");
      }
      // I3/M8 (Fix-Welle): ohne Aussteller-USt-IdNr. verletzt Kategorie G BR-G-02/BR-G-03
      // (Seller VAT Identifier BT-31 oder Vertreter-USt-IdNr. BT-63) — der BT-29-Zusatz
      // aus Task 6 (Steuernummer als generische Verkaeuferkennung) erfuellt diese Regel
      // NICHT, die verlangt ausdruecklich eine USt-IdNr.
      if (!org.vatId?.trim()) {
        problems.push("Ausfuhrlieferung: USt-IdNr. des Ausstellers erforderlich, damit die E-Rechnung EN 16931 (BR-G-02/BR-G-03) erfüllt ist.");
      }
    }
  }

  return problems;
}
