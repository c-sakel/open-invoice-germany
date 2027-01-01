// src/lib/nav.ts
/**
 * Navigationsmodell der App-Shell (Phase 11a). Reine Daten + Pfadlogik, keine React-
 * Abhaengigkeit — damit die aktive Erkennung unit-testbar ist. Gruppen und Reihenfolge
 * laut Spec Phase 11 (Abschnitt 2, "Navigation").
 */
import type { Role } from "@/lib/auth/roles";

export type NavIconName =
  | "home" | "quote" | "order" | "delivery" | "invoice" | "credit" | "recurring" | "dunning"
  | "customer" | "product" | "mail" | "bell" | "settings" | "search" | "menu" | "close"
  | "logout" | "chevron-left" | "chevron-right" | "chevron-up" | "cash" | "chart" | "check" | "more" | "documents"
  | "project" | "clock" | "stop" | "plus" | "eye" | "eye-off" | "sun" | "moon" | "contrast";

export interface NavItem {
  href: string;
  label: string;
  icon?: NavIconName;
  /** true: nur exakter Pfad (ohne Unterpfade) gilt als aktiv. */
  exact?: boolean;
  /** Zeigt den Ungelesen-Zaehler der Benachrichtigungen. */
  badge?: "notifications" | "clarify" | "receipts";
  /** Weitere Suchwoerter (fruehere Namen, Alltagswoerter) fuer die Seitensuche. */
  keywords?: string;
  /** Erscheint nur, wenn das Lager genutzt wird (`stockInUse`). */
  onlyWithStock?: true;
  /** Steht nur im Menü dieser Rolle. */
  onlyRole?: Role;
  /** Steht nicht in der Seitenleiste (dort nur, solange die Seite offen ist), Suche und Bereich kennen sie. */
  hidden?: true;
}

export interface NavGroup {
  key: string;
  label: string;
  icon: NavIconName;
  /** Hauptseite des Bereichs, zugleich der erste Eintrag in `items`. */
  href: string;
  items: NavItem[];
}

/** Stabiler Schluessel je Einstellungen-Unterseite — Grundlage fuer `SettingsTabs`/`SettingsTabKey`
 *  (Phase 11b, Task 7): `SettingsTabs` leitet seine Reiter aus `SETTINGS_ITEMS` ab statt eine
 *  eigene, parallel gepflegte Liste zu fuehren. */
export const SETTINGS_KEYS = [
  "stammdaten",
  "belege",
  "nummernkreise",
  "kurse",
  "briefpapier",
  "marke",
  "email",
  "post",
  "postfach",
  "kundenportal",
  "vorlagen",
  "textvorlagen",
  "zahlungsmethoden",
  "online-zahlung",
  "mahnwesen",
  "kundenfelder",
  "tags",
  "kostenstellen",
  "benachrichtigungen",
  "automatisierung",
  "zahlungsregeln",
  "api",
  "pruefung",
  "datev",
  "buchhaltung",
  "geldkonten",
  "bankregeln",
  "kontoabruf",
  "auslesen",
  "plugins",
  "benutzer",
  "konto",
] as const;
export type SettingsKey = (typeof SETTINGS_KEYS)[number];

export interface SettingsNavItem extends NavItem {
  key: SettingsKey;
}

/**
 * Elf Bereiche in Alltagswoertern. Ein Bereich ist selbst ein Link auf seine Hauptseite (`href`, zugleich erster Eintrag);
 * die uebrigen Seiten stehen nur im gerade benutzten Bereich darunter. `keywords`: fruehere Namen und Alltagswoerter fuer `findPages`.
 */
export const NAV_GROUPS: readonly NavGroup[] = [
  {
    key: "home",
    label: "Start",
    icon: "home",
    href: "/",
    items: [
      { href: "/", label: "Start", icon: "home", exact: true, keywords: "startseite dashboard übersicht aufgaben zu erledigen" },
      { href: "/benachrichtigungen", label: "Benachrichtigungen", icon: "bell", badge: "notifications", keywords: "meldungen hinweise" },
      { href: "/funktionen", label: "Alle Funktionen", icon: "more", keywords: "hilfe anleitung was kann wo finde ich suchen a-z verzeichnis" },
      { href: "/pruefung", label: "Start", icon: "home", exact: true, onlyRole: "PRUEFUNG" },
    ],
  },
  {
    key: "rechnungen",
    label: "Rechnungen",
    icon: "invoice",
    href: "/rechnungen",
    items: [
      { href: "/rechnungen", label: "Rechnungen", icon: "invoice", keywords: "ausgangsrechnungen faktura" },
      { href: "/abos", label: "Wiederkehrend", icon: "recurring", keywords: "wiederkehrende rechnungen abos abo-rechnungen dauerrechnung" },
      { href: "/mahnwesen", label: "Mahnungen", icon: "dunning", keywords: "mahnwesen zahlungserinnerung überfällig" },
      { href: "/rechnungen?type=CREDIT_NOTE", label: "Gutschriften", icon: "credit", keywords: "storno korrektur" },
      { href: "/einnahmen", label: "Andere Einnahmen", icon: "cash", keywords: "rechnung hochladen fremde rechnung marktplatz zinsen zuschuss erstattung" },
      { href: "/shops", label: "Onlineshops", icon: "delivery", keywords: "onlineshop online-shop shop verbinden webshop bestellungen woocommerce wordpress shopify shopware amazon marktplatz e-commerce ecommerce verkäufe importieren tagessumme" },
    ],
  },
  {
    key: "auftraege",
    label: "Angebote & Aufträge",
    icon: "quote",
    href: "/dokumente?kind=ANGEBOT",
    items: [
      { href: "/dokumente?kind=ANGEBOT", label: "Angebote", icon: "quote", keywords: "kostenvoranschlag" },
      { href: "/dokumente?kind=AUFTRAGSBESTAETIGUNG", label: "Auftragsbestätigungen", icon: "order", keywords: "aufträge" },
      { href: "/lieferscheine", label: "Lieferscheine", icon: "delivery", keywords: "lieferung" },
      { href: "/dokumente?kind=PROFORMA", label: "Proforma", icon: "quote", keywords: "proforma-rechnungen vorabrechnung" },
      { href: "/vorlagen", label: "Vorlagen", icon: "invoice", keywords: "belegvorlagen" },
    ],
  },
  {
    key: "belege",
    label: "Belege",
    icon: "mail",
    href: "/eingang",
    items: [
      { href: "/eingang", label: "Belege", icon: "mail", keywords: "eingang eingangsrechnungen quittungen ausgaben lieferantenrechnungen" },
      { href: "/buchhaltung/belege-fehlen", label: "Fehlende Belege", icon: "bell", badge: "receipts", keywords: "belege fehlen eigenbeleg" },
      { href: "/buchhaltung/regelmaessig", label: "Regelmäßige Ausgaben", icon: "recurring", keywords: "daueraufträge abos verträge miete kündigung fixkosten" },
      { href: "/buchhaltung/fahrten", label: "Fahrten & Reisen", icon: "delivery", keywords: "reisekosten kilometergeld kilometerpauschale verpflegungspauschale spesen dienstreise" },
    ],
  },
  {
    key: "bank",
    label: "Bank",
    icon: "credit",
    href: "/bankabgleich",
    items: [
      { href: "/bankabgleich", label: "Bank", icon: "credit", keywords: "bankabgleich bank kontoauszug umsätze kontoumsätze buchungen konto konten zahlungen zahlung zuordnen zahlungsabgleich banking finanzen multibanking paypal camt csv" },
      { href: "/buchhaltung/kasse", label: "Kassenbuch", icon: "cash", keywords: "kasse kassenbuch bargeld bar barzahlung bareinnahme barausgabe barkasse kassenbericht kassensturz kasse zählen wechselgeld handkasse" },
      { href: "/bankabgleich/verbinden", label: "Konto verbinden", icon: "plus", keywords: "bank verbinden bank anbinden konto hinzufügen bankkonto hinzufügen onlinebanking online-banking kontoabruf umsätze abrufen fints hbci psd2 paypal verbinden paypal anbinden kontoauszug hochladen csv camt import sparkasse volksbank multibanking" },
      { href: "/buchhaltung/ueberweisungen", label: "Lieferanten bezahlen", icon: "credit", keywords: "überweisung überweisen sepa sammelüberweisung pain.001 onlinebanking rechnung bezahlen" },
      { href: "/buchhaltung/geldvorschau", label: "Geldvorschau", icon: "chart", keywords: "liquidität kontostand vorschau planung cashflow" },
    ],
  },
  {
    key: "kunden",
    label: "Kunden",
    icon: "customer",
    href: "/kunden",
    items: [
      { href: "/kunden", label: "Kunden", icon: "customer", keywords: "kontakte lieferanten adressen" },
    ],
  },
  {
    key: "projekte",
    label: "Projekte",
    icon: "project",
    href: "/projekte",
    items: [
      { href: "/projekte", label: "Projekte", icon: "project", keywords: "auftrag aufträge baustelle vorhaben projektverwaltung projektzeit budget nachkalkulation" },
      { href: "/zeiten", label: "Zeiten", icon: "clock", keywords: "zeiterfassung projektzeiterfassung stunden stoppuhr uhr timer arbeitszeit stundenzettel stundennachweis wochenansicht leistungen abrechnen" },
      { href: "/aufgaben", label: "Aufgaben", icon: "check", keywords: "to-do todo erinnerung wiedervorlage merken" },
    ],
  },
  {
    key: "produkte",
    label: "Produkte",
    icon: "product",
    href: "/produkte",
    items: [
      { href: "/produkte", label: "Produkte", icon: "product", keywords: "artikel leistungen preise" },
      { href: "/lager", label: "Lager", icon: "product", onlyWithStock: true, keywords: "bestand etiketten lagerort inventur barcode" },
    ],
  },
  {
    key: "steuern",
    label: "Steuern",
    icon: "check",
    href: "/buchhaltung/umsatzsteuer",
    items: [
      { href: "/buchhaltung/umsatzsteuer", label: "Umsatzsteuer", icon: "check", keywords: "voranmeldung ustva mehrwertsteuer elster finanzamt vorbereiten" },
      { href: "/buchhaltung/oss", label: "OSS-Meldung", icon: "check", keywords: "one-stop-shop eu privatkunden ausland bzst mehrwertsteuer quartal" },
      { href: "/buchhaltung/auswertungen/euer", label: "Gewinn (EÜR)", icon: "chart", keywords: "eür euer einnahmenüberschussrechnung gewinnermittlung anlage" },
      { href: "/buchhaltung/anlagen", label: "Anlagen", icon: "order", keywords: "abschreibung afa anlagevermögen" },
      { href: "/buchhaltung/wertabgabe", label: "Wertabgabe", icon: "order", keywords: "privatnutzung eigenverbrauch privatanteil entnahme" },
      { href: "/buchhaltung/datev", label: "DATEV-Stapel", icon: "order", keywords: "kanzlei steuerberater export" },
      { href: "/jahreswechsel", label: "Jahreswechsel", icon: "order", keywords: "jahresabschluss checkliste jahresende silvester" },
    ],
  },
  {
    key: "auswertungen",
    label: "Auswertungen",
    icon: "chart",
    href: "/buchhaltung/auswertungen",
    items: [
      { href: "/buchhaltung/auswertungen", label: "Alle Auswertungen", icon: "chart", keywords: "berichte reports übersicht buchungsübersicht zahlen statistik" },
      { href: "/buchhaltung/uebersicht", label: "Finanzübersicht", icon: "chart", keywords: "einnahmen ausgaben gewinn übersicht" },
      { href: "/buchhaltung/auswertungen/bwa", label: "BWA", icon: "chart", keywords: "betriebswirtschaftliche auswertung kurzfristige erfolgsrechnung ergebnis monat gewinn verlust" },
      { href: "/buchhaltung/offene-posten", label: "Offene Posten", icon: "bell", keywords: "op-liste schulden außenstände überfällig forderungen verbindlichkeiten" },
      { href: "/buchhaltung/umsaetze", label: "Umsätze und Ausgaben", icon: "chart", keywords: "umsatz je kunde artikel produkt lieferant kategorie vorjahr vergleich statistik" },
      { href: "/buchhaltung/klaeren", label: "Buchungen klären", icon: "bell", badge: "clarify", keywords: "buchungsaufgaben blockiert" },
      { href: "/buchhaltung/journal", label: "Journal", icon: "order", keywords: "buchungen buchungsjournal buchungsübersicht konten" },
      { href: "/buchhaltung/kostenstellen", label: "Kostenstellen", icon: "chart", hidden: true, keywords: "ergebnis je bereich projekt abteilung kost" },
      { href: "/buchhaltung/planung", label: "Planung", icon: "chart", hidden: true, keywords: "plan ist budget jahresplan abweichung vergleich" },
      { href: "/buchhaltung/handbuchung", label: "Handbuchung", icon: "order", hidden: true, keywords: "manuell buchen buchungssatz privat" },
      { href: "/buchhaltung/perioden", label: "Perioden", icon: "order", hidden: true, keywords: "monate abschließen monatsabschluss festschreiben" },
      { href: "/buchhaltung/auswertungen/guv", label: "Gewinn- und Verlustrechnung", icon: "chart", hidden: true, keywords: "guv g+v jahresabschluss gesamtkostenverfahren bilanz gmbh" },
      { href: "/buchhaltung/auswertungen/salden", label: "Summen und Salden", icon: "order", hidden: true, keywords: "susa saldenliste kontensalden" },
      { href: "/buchhaltung/auswertungen/kontenblatt", label: "Kontenblatt", icon: "order", hidden: true, keywords: "kontoauszug sachkonto einzelkonto kontennachweis" },
      { href: "/buchhaltung/auswertungen/kurzauswertung", label: "Kurzauswertung", icon: "chart", hidden: true, keywords: "kategorien je monat einnahmen ausgaben" },
      { href: "/buchhaltung/auswertungen/umsatzsteuer", label: "Umsatzsteuer, Werte und Kennzahlen", icon: "order", hidden: true, keywords: "voranmeldung ustva kennzahl" },
      { href: "/buchhaltung/auswertungen/zm", label: "Zusammenfassende Meldung", icon: "order", hidden: true, keywords: "zm eu innergemeinschaftlich ust-idnr" },
      { href: "/buchhaltung/auswertungen/zehn-tage", label: "10-Tage-Regel", icon: "order", hidden: true, keywords: "zehn-tage-regel jahreswechsel abfluss zufluss" },
      { href: "/buchhaltung/auswertungen/senden", label: "An Steuerberatung senden", icon: "mail", hidden: true, keywords: "steuerberater kanzlei e-mail auswertungen schicken" },
    ],
  },
  {
    key: "einstellungen",
    label: "Einstellungen",
    icon: "settings",
    href: "/einstellungen",
    items: [
      { href: "/einstellungen", label: "Einstellungen", icon: "settings", keywords: "stammdaten firma" },
    ],
  },
];

/** Die vier wichtigsten Ziele der unteren Leiste am Handy; daneben steht dort der Knopf "Menü". */
export const MOBILE_NAV: readonly NavItem[] = [
  { href: "/", label: "Start", icon: "home", exact: true },
  { href: "/eingang", label: "Belege", icon: "mail" },
  { href: "/bankabgleich", label: "Bank", icon: "credit" },
  { href: "/rechnungen", label: "Rechnungen", icon: "invoice" },
];

/**
 * Unterpunkte der Einstellungen (werden unter "Einstellungen" eingeblendet, wenn aktiv,
 * und liefern die Reiter der Briefpapier-/Einstellungen-Seiten via `SettingsTabs`).
 *
 * `/einstellungen/druckoptionen` ist seit Phase 11b Task 7 kein eigener Reiter mehr —
 * die Seite leitet auf `/einstellungen/briefpapier?tab=druckoptionen` um (Reiter dort).
 * `/einstellungen/dokumente` war schon seit Phase 7 (§33) kein eigener Reiter: die Seite
 * ist dort bereits zu einem reinen Redirect auf `/einstellungen/belege` geworden (die
 * Funktion ging im Tab "Belege" auf) und hat seither keinen eigenen Titel/Inhalt mehr —
 * sie bleibt bewusst aussen vor, um keinen zweiten, sofort weiterleitenden Reiter zu zeigen.
 */
export const SETTINGS_ITEMS: readonly SettingsNavItem[] = [
  { href: "/einstellungen", label: "Stammdaten", key: "stammdaten", exact: true, keywords: "firma adresse iban logo steuernummer kleinunternehmer geschäftsführer" },
  { href: "/einstellungen/belege", label: "Belege", key: "belege", keywords: "standardwerte zahlungsziel rabatt steuersatz ländersätze rundung" },
  { href: "/einstellungen/nummernkreise", label: "Nummernkreise", key: "nummernkreise", keywords: "rechnungsnummer nummerierung" },
  { href: "/einstellungen/kurse", label: "Wechselkurse", key: "kurse", keywords: "währung fremdwährung dollar umrechnung" },
  { href: "/einstellungen/briefpapier", label: "Briefpapier", key: "briefpapier", keywords: "layout designer logo gestaltung druckoptionen din 5008" },
  { href: "/einstellungen/marke", label: "Marke", key: "marke", keywords: "logo farbe name erscheinungsbild" },
  { href: "/einstellungen/email", label: "E-Mail-Versand", key: "email", keywords: "smtp mailserver absender signatur html" },
  { href: "/einstellungen/post", label: "Postversand", key: "post", keywords: "brief briefdienst porto" },
  { href: "/einstellungen/postfach", label: "Rechnungs-Postfach", key: "postfach", keywords: "digitaler rechnungseingang imap belege per mail absender erlauben weiterleiten" },
  { href: "/einstellungen/kundenportal", label: "Kundenportal", key: "kundenportal", keywords: "kundencenter kundenlink angebot annehmen postleitzahl" },
  { href: "/einstellungen/vorlagen", label: "Textvorlagen", key: "vorlagen", keywords: "textbausteine mailtext anschreiben" },
  { href: "/einstellungen/textvorlagen", label: "Dokumenttexte", key: "textvorlagen", keywords: "einleitung schlusstext fußtext" },
  { href: "/einstellungen/zahlungsmethoden", label: "Zahlungsmethoden", key: "zahlungsmethoden", keywords: "überweisung lastschrift sepa bar karte" },
  { href: "/einstellungen/online-zahlung", label: "Online-Zahlung", key: "online-zahlung", keywords: "zahlungslink mollie stripe paypal kreditkarte online bezahlen" },
  { href: "/einstellungen/mahnwesen", label: "Mahnwesen", key: "mahnwesen", keywords: "mahnstufen mahngebühren verzugszinsen zahlungserinnerung" },
  { href: "/einstellungen/kundenfelder", label: "Kundenfelder", key: "kundenfelder", keywords: "eigene felder zusatzfelder" },
  { href: "/einstellungen/tags", label: "Tags", key: "tags", keywords: "schlagworte etiketten markierungen" },
  { href: "/einstellungen/kostenstellen", label: "Kostenstellen", key: "kostenstellen", keywords: "kost1 bereich projekt abteilung" },
  { href: "/einstellungen/benachrichtigungen", label: "Benachrichtigungen", key: "benachrichtigungen", keywords: "meldungen alarm e-mail" },
  { href: "/einstellungen/automatisierung", label: "Automatisierung", key: "automatisierung", keywords: "zeitplan automatik scheduler" },
  { href: "/einstellungen/zahlungsregeln", label: "Nach Zahlungseingang", key: "zahlungsregeln", keywords: "bezahlt dankesmail webhook" },
  { href: "/einstellungen/api", label: "API & Verbindungen", key: "api", keywords: "schnittstelle api schlüssel key token webhooks webhook protokoll dokumentation swagger openapi ki assistent claude chatgpt mcp connector zapier make n8n shop anbinden verknüpfen lexware public api sevdesk api token" },
  { href: "/einstellungen/pruefung", label: "Prüfung", key: "pruefung", keywords: "änderungsprotokoll änderungshistorie verlauf historie logbuch wer hat geändert gobd export betriebsprüfung sicherung backup protokoll finanzamt archiv z3 z1 gdpdu gdpdu-export idea datenüberlassung datenträgerüberlassung prüferzugang prüfer zugang steuerprüfung prüfungsexport datenexport gobd-export verfahrensdokumentation verfahrensbeschreibung ablauf beschreiben belege scannen papier wegwerfen vernichten steuerprüfung s3 speicher objektspeicher object lock hetzner aws zweites archiv löschschutz revisionssicher unveränderbar worm kontrolle kontrollbericht ampel lücke rechnungsnummer aufbewahrung frist rücksicherung" },
  { href: "/einstellungen/datev", label: "DATEV", key: "datev", keywords: "kanzlei konten kontenzuordnung steuerberater" },
  { href: "/einstellungen/buchhaltung", label: "Buchhaltung", key: "buchhaltung", keywords: "skr03 skr04 kontenrahmen geschäftsjahr buchführungsbeginn eür oss" },
  { href: "/einstellungen/buchhaltung/geldkonten", label: "Geldkonten", key: "geldkonten", keywords: "bankkonto kasse paypal konto" },
  { href: "/einstellungen/buchhaltung/bankregeln", label: "Bankregeln", key: "bankregeln", keywords: "buchungsregel automatisch buchen" },
  { href: "/einstellungen/kontoabruf", label: "Kontoabruf", key: "kontoabruf", keywords: "bank verbinden fints psd2 onlinebanking" },
  { href: "/einstellungen/auslesen", label: "Belege auslesen", key: "auslesen", keywords: "ocr ki texterkennung scan" },
  { href: "/einstellungen/plugins", label: "Plugins", key: "plugins", keywords: "erweiterung amazon tesla cloudflare" },
  { href: "/einstellungen/benutzer", label: "Benutzer", key: "benutzer", keywords: "rechte berechtigungen benutzerverwaltung nutzer team kollegen zugriff 2fa sperren rollen mitarbeiter steuerberater steuerbüro einladen zugang" },
  // Task 9 (R12): einzige Einstellungsseite OHNE Organisationsbezug — das eigene
  // Anmeldekonto (Passwort). `SettingsTabs` rueckt sie deshalb optisch nach rechts ab.
  { href: "/einstellungen/konto", label: "Konto", key: "konto", keywords: "passwort passkey 2fa zwei-faktor sicherheit geräte abmelden anmeldung" },
];

/**
 * Gruppierung der Einstellungen (Phase 16f, Task 7) fuer die Seitenleiste — die Reiter
 * (`SettingsTabs`) bleiben nur mobil als flache Leiste. Jeder `SettingsKey` steht in genau
 * einer Gruppe (siehe test/unit/nav.test.ts).
 */
export const SETTINGS_GROUPS: readonly { label: string; keys: readonly SettingsKey[] }[] = [
  { label: "Firma", keys: ["stammdaten", "marke", "briefpapier", "zahlungsmethoden", "online-zahlung"] },
  { label: "Belege", keys: ["belege", "nummernkreise", "kurse", "vorlagen", "textvorlagen", "mahnwesen", "kundenfelder", "tags", "kostenstellen"] },
  { label: "Kommunikation", keys: ["email", "post", "postfach", "kundenportal", "benachrichtigungen"] },
  { label: "System", keys: ["automatisierung", "zahlungsregeln", "api", "pruefung", "datev", "buchhaltung", "geldkonten", "bankregeln", "kontoabruf", "auslesen", "plugins", "benutzer", "konto"] },
];

function splitHref(href: string): { path: string; params: URLSearchParams } {
  const [path, query = ""] = href.split("?");
  return { path, params: new URLSearchParams(query) };
}

/**
 * Ein Item ist aktiv, wenn der Pfad gleich ist oder (ohne `exact`) darunter liegt UND
 * alle Query-Parameter des Items in der aktuellen Query stehen. Items OHNE Query gelten
 * nur, wenn die aktuelle Query KEINEN der Parameter setzt, die ein Geschwister-Item mit
 * gleichem Pfad nutzt (sonst waeren "Rechnungen" und "Gutschriften" gleichzeitig aktiv), und nur, wenn kein anderes Item
 * die Seite genauer trifft ("Berichte" und die EÜR darunter).
 * Ausnahme: `/dokumente` ohne `kind` zaehlt als "Angebote" (Default der Liste).
 */
export function itemMatches(item: NavItem, pathname: string, search: string): boolean {
  const { path, params } = splitHref(item.href);
  const current = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const pathOk = item.exact ? pathname === path : pathname === path || pathname.startsWith(path + "/");
  if (!pathOk) return false;

  if ([...params.keys()].length > 0) {
    for (const [k, v] of params) {
      const cur = current.get(k);
      if (cur === v) continue;
      if (k === "kind" && v === "ANGEBOT" && cur === null) continue; // Default der Dokumentliste
      return false;
    }
    return true;
  }
  // Item ohne Query: nicht aktiv, wenn ein Geschwister mit gleichem Pfad ueber Query matcht.
  const others = NAV_GROUPS.flatMap((g) => g.items).filter((s) => s.href !== item.href);
  if (others.some((s) => s.href.startsWith(path + "/") && path !== "/" && (pathname === s.href || pathname.startsWith(s.href + "/")))) return false;
  const siblings = others.filter((s) => splitHref(s.href).path === path);
  return !siblings.some((s) => [...splitHref(s.href).params].some(([k, v]) => current.get(k) === v));
}

export function activeGroupKey(pathname: string, search: string): string | null {
  for (const g of NAV_GROUPS) {
    if (g.items.some((i) => itemMatches(i, pathname, search))) return g.key;
  }
  return null;
}

export interface PageHit {
  href: string;
  label: string;
  /** Wo die Seite im Menue steht. */
  group: string;
}

/** Klein, ohne Akzente; Umlaute auch in der Schreibweise ae/oe/ue/ss. */
export function searchText(s: string): string {
  const low = s.toLowerCase();
  const plain = low.replace(/ß/g, "ss").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const spelled = low.replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss");
  return `${plain} ${spelled}`;
}

const PAGES: readonly (PageHit & { text: string })[] = [
  ...NAV_GROUPS.flatMap((g) => g.items.filter((i) => !i.onlyRole).map((i) => ({ i, group: i.href === g.href ? "Seite" : g.label }))),
  ...SETTINGS_ITEMS.map((i) => ({ i, group: "Einstellungen" })),
].map(({ i, group }) => ({ href: i.href, label: i.label, group, text: searchText(`${i.label} ${group} ${i.keywords ?? ""}`) }));

/** Eingabe in Suchwoerter zerlegt, passend zu `searchText`. */
export function searchWords(query: string): string[] {
  return query.trim().toLowerCase().replace(/ß/g, "ss").normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/\s+/).filter(Boolean);
}

/** Seiten zur Eingabe der Befehlspalette (alle Woerter muessen vorkommen); Treffer am Wortanfang zuerst, sonst Menuereihenfolge. */
export function findPages(query: string, limit = 6): PageHit[] {
  const words = searchWords(query);
  if (words.length === 0) return [];
  // Wortanfang vor Wortmitte ("euer" meint die EÜR, nicht die Umsatzst-euer).
  const rank = (p: { text: string }): number => (` ${p.text}`.includes(` ${words[0]}`) ? 0 : 1);
  return PAGES.filter((p) => words.every((w) => p.text.includes(w)))
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, limit)
    .map(({ href, label, group }) => ({ href, label, group }));
}
