// src/lib/features.ts
/**
 * Was die Software kann, in Alltagswoertern und mit dem Weg dorthin. Grundlage der Seite "Alle Funktionen" und der Suche (Strg+K).
 * Seiten selbst stehen in nav.ts; hier stehen auch Funktionen, die IN einer Seite stecken ("Abschlagsrechnung", "Storno") oder
 * woanders anders heissen. `words`: weitere Suchwoerter. test/unit/features.test.ts prueft, dass jedes Ziel existiert.
 */
import { searchText, searchWords } from "@/lib/nav";

export interface Feature {
  label: string;
  href: string;
  /** Ein Satz: was es tut und wo man es findet. */
  text: string;
  words?: string;
}

const ACC = "/buchhaltung/auswertungen";
const SET = "/einstellungen";

const LIST: readonly Feature[] = [
  { label: "Abschlagsrechnung und Schlussrechnung", href: "/dokumente?kind=AUFTRAGSBESTAETIGUNG", text: "Angebot oder Auftragsbestätigung öffnen und „Abschlagsrechnung“ wählen. Die Schlussrechnung zieht alle Abschläge ab.", words: "anzahlung teilrechnung teilzahlung baufortschritt abschlag" },
  { label: "Abschreibungen", href: "/buchhaltung/anlagen", text: "Geräte und Fahrzeuge erfassen, die Abschreibung rechnet sich selbst.", words: "afa gwg sammelposten anlagenverwaltung anlagegüter nutzungsdauer" },
  { label: "Änderungsprotokoll", href: `${SET}/pruefung/protokoll`, text: "Wer hat wann was geändert? Mit altem und neuem Wert, Suche und Filtern.", words: "gobd verlauf historie audit log revisionssicher aktivitäten wer hat geändert nachvollziehbar" },
  { label: "Aufbewahrung", href: `${SET}/pruefung/aufbewahrung`, text: "Wie lange du welche Unterlagen behalten musst.", words: "frist 10 jahre 8 jahre 6 jahre löschen aufheben einspruch" },
  { label: "Bücher in Ordnung?", href: `${SET}/pruefung`, text: "Eine Übersicht zeigt, ob etwas fehlt, und führt dich mit einem Klick hin.", words: "gobd kontrolle ampel iks betriebsprüfung finanzamt nummern lücke kontrollbericht" },
  { label: "Angebote", href: "/dokumente?kind=ANGEBOT", text: "Schreiben, verschicken und online annehmen lassen, danach mit einem Klick zur Rechnung.", words: "kostenvoranschlag offerte online annehmen unterschrift" },
  { label: "API-Schnittstelle", href: `${SET}/api`, text: "Schlüssel mit eigenen Rechten anlegen, Anfragen im Protokoll ansehen, Beispiele ausprobieren.", words: "public api rest entwickler schlüssel token openapi" },
  { label: "API-Protokoll", href: `${SET}/api/protokoll`, text: "Welches Programm hat wann was abgerufen oder geändert, und was ging schief?", words: "logs log anfragen fehler requests" },
  { label: "App am Handy", href: "/", text: "Die Software im Browser des Handys öffnen und „Zum Startbildschirm“ wählen.", words: "mobile app iphone android smartphone tablet installieren" },
  { label: "Auftragsbestätigungen", href: "/dokumente?kind=AUFTRAGSBESTAETIGUNG", text: "Aus einem Angebot erzeugen oder neu schreiben.", words: "auftrag bestellung ab" },
  { label: "Aufgaben und Erinnerungen", href: "/aufgaben", text: "Merken, was zu tun ist, auch direkt am Kunden oder Beleg.", words: "todo wiedervorlage crm notiz" },
  { label: "Ausfuhr in Drittländer", href: "/rechnungen/neu", text: "In der Rechnung den passenden Steuerfall wählen, der Hinweis kommt von selbst auf den Beleg.", words: "export schweiz ausland drittland steuerfrei zoll" },
  { label: "Reisekosten und Fahrten", href: "/buchhaltung/fahrten", text: "Fahrten mit Kilometern und Reisen mit Verpflegungspauschale abrechnen.", words: "spesen kilometergeld verpflegungsmehraufwand fahrtenbuch dienstreise hotel" },
  { label: "Automatische Buchungsvorschläge", href: "/bankabgleich", text: "Zahlungen werden Rechnungen und Belegen zugeordnet, du bestätigst nur noch. Das Programm merkt sich deine Wahl.", words: "automatisierte buchhaltung automatisch buchen lernen zuordnung" },
  { label: "Automatisierungen", href: `${SET}/automatisierung`, text: "Festlegen, was von selbst passieren soll, zum Beispiel Mahnungen und Versand.", words: "automatik regeln workflow zeitplan" },
  { label: "Bankkonto verbinden", href: "/bankabgleich/verbinden", text: "Bank wählen und dem passenden Weg folgen: automatischer Abruf, PayPal oder Datei hochladen.", words: "multibanking onlinebanking fints psd2 geschäftskonto konto anbinden" },
  { label: "Bankregeln", href: `${SET}/buchhaltung/bankregeln`, text: "Wiederkehrende Umsätze immer gleich buchen lassen.", words: "buchungsregel regel automatisch gebühren" },
  { label: "Barzahlung und Kassenbuch", href: "/buchhaltung/kasse", text: "Einnahmen und Ausgaben in bar eintragen, zählen und den Kassenbericht drucken.", words: "kasse bargeld bar kassensturz" },
  { label: "Belege auslesen", href: `${SET}/auslesen`, text: "Betrag, Datum und Lieferant werden aus PDF oder Foto übernommen.", words: "ocr texterkennung ki scan erkennung" },
  { label: "Belege erfassen", href: "/eingang", text: "Hochladen, hineinziehen oder mit der Kamera scannen, dann mit einem Klick buchen.", words: "eingangsrechnung quittung scannen foto ausgabe import upload" },
  { label: "Belege per E-Mail", href: `${SET}/postfach`, text: "Rechnungen an ein eigenes Postfach schicken. Dort legst du auch fest, welche Absender erlaubt sind.", words: "digitaler rechnungseingang postfach absenderadressen weiterleiten imap" },
  { label: "Belege von Amazon, Tesla und anderen abholen", href: `${SET}/plugins`, text: "Plugins holen Rechnungen ab oder leiten Belege weiter.", words: "plugin erweiterung supercharger cloudflare portal rechnungen abrufen" },
  { label: "Benutzer und Rechte", href: `${SET}/benutzer`, text: "Kollegen einladen und je Bereich festlegen, was sie sehen und bearbeiten dürfen.", words: "berechtigungen team mitarbeiter rollen zugriff nutzer einladen" },
  { label: "Briefpapier und Layout", href: `${SET}/briefpapier`, text: "Logo, Farben und Aufbau deiner Belege mit Vorschau einstellen.", words: "layout designer vorlage gestaltung design logo druck" },
  { label: "Buchungsjournal", href: "/buchhaltung/journal", text: "Alle Buchungen mit Konten, zum Nachlesen und Stornieren.", words: "buchungsübersicht buchungssätze konten" },
  { label: "BWA", href: `${ACC}/bwa`, text: "Was blieb im Monat übrig, und wofür ging das Geld weg?", words: "betriebswirtschaftliche auswertung monat ergebnis" },
  { label: "Daten ausgeben", href: `${SET}/pruefung/export`, text: "Ein Paket mit allen Daten und Belegen für die Steuerprüfung erstellen. In jeder Liste gibt es zusätzlich den Export als CSV.", words: "export exportieren csv excel datensicherung gdpdu z3 finanzamt betriebsprüfung steuerprüfung datenüberlassung prüfpaket" },
  { label: "Zugang für die Betriebsprüfung", href: `${SET}/pruefung/export`, text: "Ein Zugang nur zum Ansehen, begrenzt auf die Jahre der Prüfung und mit Ablaufdatum.", words: "prüferzugang prüfer z1 finanzamt betriebsprüfung lesezugriff nur lesen" },
  { label: "Verfahrensdokumentation", href: `${SET}/pruefung/verfahrensdokumentation`, text: "Zehn kurze Schritte, dann steht als PDF fest, wie deine Buchhaltung läuft. Danach fragt das Finanzamt bei einer Prüfung.", words: "gobd verfahrensbeschreibung ablauf prozess beschreiben betriebsprüfung ersetzendes scannen papier wegwerfen vernichten internes kontrollsystem iks" },
  { label: "DATEV", href: "/buchhaltung/datev", text: "Buchungsstapel für die Kanzlei erzeugen.", words: "steuerberater kanzlei export schnittstelle buchungsdatenservice" },
  { label: "E-Mails verschicken", href: `${SET}/email`, text: "Eigenen Mailserver eintragen, Belege direkt aus der Software senden.", words: "smtp mail versand absender" },
  { label: "E-Rechnung (XRechnung und ZUGFeRD)", href: "/rechnungen", text: "Jede Rechnung ist eine E-Rechnung. Das XML gibt es im Beleg beim Herunterladen.", words: "xrechnung zugferd factur-x xml leitweg-id peppol behörde" },
  { label: "Englische Belege", href: "/kunden", text: "Beim Kunden oder im Beleg die Sprache auf Englisch stellen.", words: "sprache fremdsprache english invoice ausland" },
  { label: "EÜR", href: `${ACC}/euer`, text: "Einnahmen und Ausgaben des Jahres mit den Zeilen der Anlage EÜR.", words: "einnahmenüberschussrechnung gewinn gewinnermittlung" },
  { label: "Etiketten drucken", href: "/lager/etiketten", text: "Etiketten für Artikel und Lagerorte mit Strichcode drucken.", words: "avery barcode label strichcode" },
  { label: "Fremdwährung", href: `${SET}/kurse`, text: "Rechnungen in anderer Währung schreiben, Kurse hier pflegen.", words: "dollar chf gbp wechselkurs umrechnung" },
  { label: "Geldvorschau", href: "/buchhaltung/geldvorschau", text: "Wie viel Geld ist in den nächsten Wochen auf dem Konto?", words: "liquidität cashflow liquiditätsplanung" },
  { label: "Gewinn- und Verlustrechnung", href: `${ACC}/guv`, text: "Erträge und Aufwendungen des Jahres für bilanzierende Firmen.", words: "guv jahresabschluss bilanz" },
  { label: "Gutschriften", href: "/rechnungen?type=CREDIT_NOTE", text: "Rechnung öffnen und „Gutschrift“ wählen, ganz oder für einzelne Positionen.", words: "rechnungskorrektur erstattung teilgutschrift" },
  { label: "Innergemeinschaftliche Lieferungen", href: `${ACC}/zm`, text: "Steuerfrei an Firmen in der EU verkaufen. Die Werte für die Zusammenfassende Meldung entstehen dabei.", words: "zm zusammenfassende meldung eu ust-idnr vies" },
  { label: "Jahresabschluss vorbereiten", href: "/jahreswechsel", text: "Schritt für Schritt durch den Jahreswechsel, Erledigtes ist schon abgehakt.", words: "jahreswechsel checkliste jahresende" },
  { label: "KI-Assistent verbinden", href: `${SET}/api/assistent`, text: "Claude oder ChatGPT Fragen zu deinen Zahlen beantworten lassen.", words: "mcp claude chatgpt connector ki" },
  { label: "Kostenstellen", href: "/buchhaltung/kostenstellen", text: "Ergebnis je Bereich ansehen.", words: "kost abteilung" },
  { label: "Kunden und Lieferanten", href: "/kunden", text: "Anschriften, Ansprechpartner, Umsatz und alle Belege an einem Ort.", words: "kontakte kundenmanager crm adressbuch ansprechpartner" },
  { label: "Kunden importieren", href: "/kunden/import", text: "Aus einer CSV-Datei übernehmen, zum Beispiel aus Lexware oder sevDesk.", words: "csv umzug datenimport kontakte importieren lexoffice" },
  { label: "Kundencenter", href: `${SET}/kundenportal`, text: "Ein Link je Kunde zeigt Angebote, Rechnungen und Mahnungen. Auf Wunsch mit Abfrage der Postleitzahl.", words: "kundenportal kundenlink angebot annehmen plz postleitzahl" },
  { label: "Lager", href: "/lager", text: "Bestand, Lagerorte und Entnahmen im Blick.", words: "bestand inventur lagerort lagerverwaltung" },
  { label: "Lieferanten bezahlen", href: "/buchhaltung/ueberweisungen", text: "Mehrere Rechnungen in einer Datei für dein Onlinebanking sammeln.", words: "überweisung sepa sammelüberweisung" },
  { label: "Lieferscheine", href: "/lieferscheine", text: "Auch Teillieferungen, und danach zur Rechnung.", words: "lieferung teillieferung versand" },
  { label: "Mahnungen", href: "/mahnwesen", text: "Überfällige Rechnungen anmahnen, von Hand oder automatisch.", words: "zahlungserinnerung mahnstufe verzugszinsen inkasso" },
  { label: "Nummernkreise", href: `${SET}/nummernkreise`, text: "Aufbau und nächste Nummer für Rechnungen und andere Belege.", words: "rechnungsnummer nummerierung" },
  { label: "Offene-Posten-Liste", href: "/buchhaltung/offene-posten", text: "Wer schuldet dir noch Geld, und wem schuldest du etwas?", words: "op-liste außenstände forderungen debitoren" },
  { label: "Onlineshop verbinden", href: "/shops", text: "Bestellungen aus Shopify, Shopware, WooCommerce und Amazon übernehmen.", words: "shopify shopware woocommerce amazon verkäufe amazon-verkäufe online-shop" },
  { label: "OSS-Meldung", href: "/buchhaltung/oss", text: "Verkäufe an Privatkunden in der EU je Land und Quartal.", words: "one-stop-shop eu steuer ausland" },
  { label: "PayPal", href: "/bankabgleich/verbinden", text: "Zahlungen und Gebühren automatisch übernehmen.", words: "paypal-integration gebühren" },
  { label: "Passkey, Zwei-Faktor und angemeldete Geräte", href: `${SET}/konto`, text: "Mit Fingerabdruck anmelden, den zweiten Faktor einrichten und fremde Geräte abmelden.", words: "passwort ändern sicherheit 2fa authenticator fingerabdruck face id sitzungen login" },
  { label: "Postversand", href: `${SET}/post`, text: "Rechnungen und Mahnungen über einen Briefdienst verschicken.", words: "brief drucken porto" },
  { label: "Preise und Produkte", href: "/produkte", text: "Artikel und Leistungen mit Preis, Einheit und Steuersatz.", words: "produktverwaltung artikel preisliste leistung" },
  { label: "Produkte importieren", href: "/produkte/import", text: "Artikel aus einer CSV-Datei übernehmen.", words: "csv umzug artikel importieren" },
  { label: "Projekte", href: "/projekte", text: "Zeiten, Belege und Rechnungen eines Auftrags zusammen, mit Budget und Ergebnis.", words: "projektverwaltung budget nachkalkulation baustelle" },
  { label: "Rechnungen", href: "/rechnungen", text: "Schreiben, verschicken, Zahlung erkennen.", words: "ausgangsrechnung rechnung schreiben faktura rechnungsprogramm" },
  { label: "Regelmäßige Ausgaben", href: "/buchhaltung/regelmaessig", text: "Miete, Verträge und Abos mit Kündigungsfristen.", words: "fixkosten verträge dauerauftrag" },
  { label: "Serienrechnungen", href: "/abos", text: "Rechnungen, die sich jeden Monat oder jedes Jahr selbst schreiben.", words: "wiederkehrende rechnung abo-rechnung dauerrechnung wartungsvertrag" },
  { label: "Skonto", href: "/rechnungen/neu", text: "Im Beleg bei den Zahlungsbedingungen eintragen. Beim Zahlungseingang wird der Abzug erkannt.", words: "zahlungsziel rabatt zahlungsbedingungen" },
  { label: "Startseite mit Übersicht", href: "/", text: "Was zu erledigen ist, wie viel offen ist und wie das Geschäft läuft.", words: "dashboard übersicht kennzahlen" },
  { label: "Steuerberatung einladen", href: `${SET}/benutzer`, text: "Kostenloser Zugang mit der Rolle Steuerbüro: ansehen und herunterladen, nichts ändern.", words: "freier zugang steuerberater steuerbüro kanzlei zugriff" },
  { label: "Stornorechnung", href: "/rechnungen", text: "Rechnung öffnen und „Stornieren“ wählen. Die Stornorechnung entsteht von selbst.", words: "storno stornieren rechnung löschen rechnungskorrektur" },
  { label: "Textbausteine", href: `${SET}/vorlagen`, text: "Einleitung, Schlusstext und E-Mails vorbereiten.", words: "textvorlagen vorlagen anschreiben mailtext" },
  { label: "Umsatzsteuer-Voranmeldung", href: "/buchhaltung/umsatzsteuer", text: "Alle Kennzahlen ausrechnen lassen und in ELSTER eintragen.", words: "ustva elster finanzamt voranmeldung mehrwertsteuer" },
  { label: "Vorlagen für Rechnungen und Angebote", href: "/vorlagen", text: "Häufige Belege als Vorlage speichern und wieder verwenden.", words: "belegvorlage muster" },
  { label: "Webhooks", href: `${SET}/api/webhooks`, text: "Andere Programme sofort benachrichtigen, wenn etwas passiert.", words: "zapier make n8n ereignis" },
  { label: "Zahlungslink", href: `${SET}/online-zahlung`, text: "Kunden direkt aus der Rechnung online bezahlen lassen.", words: "online bezahlen mollie stripe kreditkarte qr-code girocode" },
  { label: "Zeiterfassung", href: "/zeiten", text: "Uhr starten oder Stunden eintragen und später als Rechnung abrechnen.", words: "stoppuhr stunden arbeitszeit stundenzettel timer" },
  { label: "Zusammenfassende Meldung", href: `${ACC}/zm`, text: "Werte für das Bundeszentralamt, mit Datei zum Hochladen.", words: "zm bzst eu ust-idnr" },
];

/** A bis Z, Umlaute wie im Woerterbuch. */
export const FEATURES: readonly Feature[] = [...LIST].sort((a, b) => a.label.localeCompare(b.label, "de"));

/** Was es bewusst nicht gibt, damit niemand lange sucht. */
export const NOT_INCLUDED: readonly { label: string; text: string; words?: string }[] = [
  { label: "Lohnabrechnung", text: "Dafür braucht es ein geprüftes Lohnprogramm oder die Steuerberatung. Die fertigen Lohnkosten lassen sich als Beleg buchen.", words: "gehalt lohn minijob minijobber personalakte personal mitarbeiter krankenkasse" },
  { label: "Direktes Senden an ELSTER", text: "Die Software rechnet die Werte aus, das Absenden geht im ELSTER-Portal.", words: "übermitteln finanzamt ustva senden" },
  { label: "Eigenes Bankkonto und Kredit", text: "Das sind Bankprodukte. Dein vorhandenes Konto lässt sich verbinden.", words: "geschäftskonto kredit darlehen finanzierung" },
  { label: "eBay", text: "Verkäufe lassen sich bisher nur als Einnahme erfassen, eine direkte Verbindung fehlt noch.", words: "marktplatz" },
];

const INDEX = new Map(FEATURES.map((f) => [f, searchText(`${f.label} ${f.words ?? ""}`)]));

/** Alle Woerter muessen vorkommen; Treffer am Wortanfang zuerst, sonst A bis Z. Ohne Eingabe alle. */
export function findFeatures(query: string, limit = Infinity): Feature[] {
  const words = searchWords(query);
  if (words.length === 0) return FEATURES.slice(0, limit);
  const rank = (f: Feature): number => (` ${INDEX.get(f)}`.includes(` ${words[0]}`) ? 0 : 1);
  return FEATURES.filter((f) => words.every((w) => INDEX.get(f)?.includes(w)))
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, limit);
}

export function findNotIncluded(query: string): typeof NOT_INCLUDED {
  const words = searchWords(query);
  return NOT_INCLUDED.filter((n) => words.every((w) => searchText(`${n.label} ${n.words ?? ""}`).includes(w)));
}
