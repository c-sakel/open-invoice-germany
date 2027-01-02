# Anleitung — OpenInvoice Germany

Diese Anleitung führt dich von der Installation bis zur ersten fertigen, rechtssicheren Rechnung.

> ⚠️ Keine Steuer-/Rechtsberatung. Rechtliche Grundlagen mit Quellen: [COMPLIANCE.md](../COMPLIANCE.md).

## Inhalt

- [1. Installation (Solo, ohne Server)](#1-installation-solo-ohne-server)
- [2. Erste Schritte in der App](#2-erste-schritte-in-der-app)
- [2a. Postversand](#2a-postversand)
- [2b. Export und Import (CSV)](#2b-export-und-import-csv)
- [2c. Belege und Eingangsrechnungen (Belege)](#2c-belege-und-eingangsrechnungen-belege)
- [2d. Konto verbinden (Bank → Konto verbinden)](#2d-konto-verbinden-bank--konto-verbinden)
- [3. Wichtige Begriffe](#3-wichtige-begriffe)
- [4. E-Rechnung — was du wissen musst](#4-e-rechnung--was-du-wissen-musst)
- [5. Datensicherung & Betrieb](#5-datensicherung--betrieb)
- [6. Briefpapier, Layouts, Nummernkreise, Druckoptionen & GiroCode](#6-briefpapier-layouts-nummernkreise-druckoptionen--girocode)
- [6a. Kundenkomfort — Adressen, Ansprechpartner, Kundenfelder, Letztes Dokument übernehmen](#6a-kundenkomfort--adressen-ansprechpartner-kundenfelder-letztes-dokument-übernehmen)
- [6b. Dashboard, Filter, Schnellaktionen, Benachrichtigungen & Abo-Bearbeiten](#6b-dashboard-filter-schnellaktionen-benachrichtigungen--abo-bearbeiten)
- [6c. Marke & Steuersätze](#6c-marke--steuersätze)
- [6d. API & Verbindungen (Einstellungen → API & Verbindungen)](#6d-api--verbindungen-einstellungen--api--verbindungen)
- [6e. Belegvorlagen & Tags](#6e-belegvorlagen--tags)
- [6f. Kundenportal](#6f-kundenportal)
- [6g. Bankabgleich](#6g-bankabgleich)
- [6h. Online-Zahlung (Mollie und Stripe)](#6h-online-zahlung-mollie-und-stripe)
- [6i. DATEV-Export (Einstellungen → DATEV)](#6i-datev-export-einstellungen--datev)
- [6j. Buchhaltung (Einstellungen → Buchhaltung)](#6j-buchhaltung-einstellungen--buchhaltung)
- [6k. Bank mit Ausgängen, Regeln, fehlende Belege und Kassenbuch](#6k-bank-mit-ausgängen-regeln-fehlende-belege-und-kassenbuch)
- [6m. Finanzübersicht (Auswertungen → Finanzübersicht)](#6m-finanzübersicht-auswertungen--finanzübersicht)
- [6l. Anlagen, EÜR, Umsatzsteuer-Werte und ZM (Menü „Steuern“)](#6l-anlagen-eür-umsatzsteuer-werte-und-zm-menü-steuern)
- [6n. Lager (Menü „Lager“)](#6n-lager-menü-lager)
- [6o. Lieferanten bezahlen, regelmäßige Ausgaben und Geldvorschau (Menü „Bank“ und „Belege“)](#6o-lieferanten-bezahlen-regelmäßige-ausgaben-und-geldvorschau-menü-bank-und-belege)
- [6p. Fahrten & Reisen (Belege → Fahrten & Reisen)](#6p-fahrten--reisen-belege--fahrten--reisen)
- [6q. Projekte und Zeiten (Projekte)](#6q-projekte-und-zeiten-projekte)
- [6r. Aufgaben (Start → Aufgaben oder Projekte → Aufgaben)](#6r-aufgaben-start--aufgaben-oder-projekte--aufgaben)
- [6s. Jahreswechsel (Steuern → Jahreswechsel)](#6s-jahreswechsel-steuern--jahreswechsel)
- [6t. Einnahmen ohne eigene Rechnung (Rechnungen → Andere Einnahmen)](#6t-einnahmen-ohne-eigene-rechnung-rechnungen--andere-einnahmen)
- [6u. Onlineshops (Rechnungen → Onlineshops)](#6u-onlineshops-rechnungen--onlineshops)
- [7. Per Sprache mit einem KI-Assistenten (MCP)](#7-per-sprache-mit-einem-ki-assistenten-mcp)
- [8. Problembehebung](#8-problembehebung)

Suchst du eine bestimmte Funktion? In der Software hilft **Start → Alle Funktionen**, hier die [Funktionsliste](FUNKTIONEN.md). Alle Firmen und Beträge in den Bildern sind erfunden.

---

## 1. Installation (Solo, ohne Server)

Voraussetzung: [Node.js](https://nodejs.org) ≥ 22.22 (Node 20 ist am Ende der Laufzeit; die Testsuite benötigt jsdom 31).

```bash
git clone https://github.com/c-sakel/open-invoice-germany.git
cd open-invoice-germany
npm install
cp .env.example .env        # Default: SQLite-Datei prisma/dev.db
npm run db:migrate          # legt die Datenbank an
npm run dev                 # startet http://localhost:3000
```

**Zum Ausprobieren:** `npm run db:demo` legt in einer leeren Datenbank eine Musterfirma mit einem ganzen Jahr erfundener Rechnungen, Belege, Kontoumsätze, Projekte und Zeiten an (etwa eine Minute); so siehst du jede Seite gefüllt. Kleiner geht es mit `npm run db:seed` (1 Beispiel-Unternehmen, 1 Kunde, Produkte, eine festgeschriebene Rechnung). In beiden Fällen meldest du dich mit `admin@example.com` / `demo1234` an.

Deine Daten liegen in `prisma/dev.db` — eine einzige Datei, die nur dir gehört. **Sichere sie regelmäßig** (kopieren genügt).

### Anmeldung & Konto

Beim allerersten Start führt dich `/setup` zur Einrichtung von E-Mail und Passwort für das erste Konto (Inhaber) — danach läuft jede weitere Anmeldung über `/login`. Nach **5 falschen Passworteingaben in Folge** wird das Konto **15 Minuten** gesperrt (die Anmeldeseite zeigt dieselbe allgemeine Fehlermeldung wie bei falschen Zugangsdaten, ohne Wartezeit); auch das richtige Passwort wird währenddessen abgelehnt. Unter **„Einstellungen → Konto"** änderst du dein Passwort (aktuelles Passwort + neues Passwort, mindestens 10 Zeichen) — das beendet **sofort alle anderen angemeldeten Sitzungen** (andere Browser/Geräte müssen sich neu anmelden), nur der Browser, in dem du gerade änderst, bleibt angemeldet. Zur Zwei-Faktor-Anmeldung und zum Passwort-Reset per E-Mail siehe den nächsten Abschnitt. Ohne eingerichteten E-Mail-Versand (SMTP und `APP_BASE_URL`) hilft bei einem verlorenen Passwort weiterhin nur ein direkter Zugriff auf die Datenbank; bei verlorenem zweiten Faktor das Notfallskript (siehe [SECURITY.md](../SECURITY.md) und BETRIEB-VORLAGE).

**Mit Passkey anmelden:** Unter „Einstellungen → Konto → Passkeys“ richtest du Fingerabdruck, Gesichtserkennung oder einen Sicherheitsschlüssel ein (zur Sicherheit mit deinem Passwort). Danach genügt auf der Anmeldeseite „Mit Passkey anmelden“, ohne Passwort und Code. Passwort und zweiter Faktor bleiben als zweiter Weg bestehen. Lege am besten zwei Passkeys an, zum Beispiel auf Rechner und Handy.

**Angemeldete Geräte:** Dieselbe Seite zeigt, wo dein Konto angemeldet ist und wann es dort zuletzt benutzt wurde. „Abmelden“ beendet die Sitzung auf diesem Gerät sofort, „Alle anderen abmelden“ lässt nur dein aktuelles Gerät übrig.

### Benutzer einladen

Unter „Einstellungen → Benutzer“ lädst du als Inhaber weitere Personen ein.

- **Vorlagen:** *Inhaber* darf alles. *Mitarbeit* erledigt die tägliche Arbeit (Rechnungen, Belege, Kunden, Zahlungen), sieht aber keine Zugangsdaten, API-Schlüssel und Benutzer. *Steuerbüro* sieht alles Nötige und lädt es herunter, ändert aber nichts. *Nur Zeiten* erfasst Stunden auf Projekte und sieht keine Rechnungen, Belege und Kontoumsätze.
- **Eigene Auswahl:** Unter den Vorlagen stehen acht Bereiche, von Rechnungen bis Einstellungen. Wähle je Bereich „Kein Zugriff“, „Ansehen“ oder „Bearbeiten“. Benutzer, Zugangsdaten und API-Schlüssel bleiben immer beim Inhaber.
- **Einladung:** E-Mail-Adresse eintragen, Vorlage antippen, dann „Per E-Mail einladen“ oder „Link zum Kopieren erstellen“. Der Link gilt 7 Tage und nur einmal. Die Person wählt ihr Passwort selbst.
- **Kurz bestätigen:** Lädst du einen weiteren Inhaber ein oder machst du jemanden dazu, fragt OpenInvoice noch einmal nach deinem Passwort (mit Zwei-Faktor-Anmeldung auch nach dem Code) oder nach deinem Passkey. Dasselbe gilt für API-Schlüssel mit „Alles verwalten“ und für KI-Assistenten, die Unwiderrufliches dürfen. Im Alltag kommt die Frage nicht.
- **Enddatum:** Alle außer Inhaber kannst du befristen. Nach dem letzten Tag endet der Zugang von selbst.
- **2FA verlangen:** Die Person muss den zweiten Faktor einrichten, bevor sie etwas anderes sieht.
- **Eine Person antippen** zeigt Rechte, letzte Anmeldung und darunter „Was die Person getan hat“.
- **Sperren, Vorlage wechseln, entfernen** wirkt sofort und beendet die Anmeldung auf allen Geräten. Der letzte aktive Inhaber bleibt immer erhalten.
- Bestehende Konten sind nach dem Update Inhaber.

### Zwei-Faktor-Anmeldung (2FA) und Passwort vergessen

- **Einrichten** unter „Einstellungen → Konto“: Passwort eingeben, den QR-Code mit der Authenticator-App scannen (oder das angezeigte Geheimnis eintippen) und den 6-stelligen Code eingeben. Danach werden **zehn Wiederherstellungscodes** genau einmal angezeigt — sicher aufbewahren (Passwortmanager oder Ausdruck); sie sind nicht erneut abrufbar.
- **Anmeldung** mit 2FA: erst Passwort, dann auf der Folgeseite den Code aus der App **oder** einen Wiederherstellungscode (jeder gilt nur einmal). Die Folgeseite ist 5 Minuten gültig. Falsche Codes zählen wie falsche Passwörter zur Kontosperre (5 Fehlversuche, 15 Minuten).
- **Neue Wiederherstellungscodes** und **Abschalten** verlangen Passwort und einen aktuellen Code; beim Einrichten, Abschalten und Erneuern enden alle anderen Sitzungen.
- **Passwort vergessen?** Auf der Anmeldeseite „Passwort vergessen“ wählen. Die Anzeige ist immer dieselbe, ob die Adresse bekannt ist oder nicht. Bei bekannter Adresse kommt ein Link (30 Minuten gültig, einmal einlösbar); mit aktiver 2FA wird zusätzlich ein Code verlangt. Nach dem Zurücksetzen enden alle Sitzungen. Das setzt voraus, dass E-Mail-Versand (SMTP) eingerichtet und `APP_BASE_URL` gesetzt ist; sonst zeigt die Seite „nicht eingerichtet“.
- **Gerät und Codes verloren?** Nur der Server-Betreiber kann helfen: `scripts/disable-2fa.sh` (siehe BETRIEB-VORLAGE.md, „Notfallzugang“).

---

## 2. Erste Schritte in der App

![Startseite: was übrig blieb, was ansteht, offene Rechnungen](screenshots/startseite.png)

Die Seitenleiste hat elf Bereiche: **Start**, **Rechnungen**, **Angebote & Aufträge**, **Belege**, **Bank**, **Kunden**, **Projekte**, **Produkte**, **Steuern**, **Auswertungen** und **Einstellungen**. Ein Klick öffnet die Hauptseite des Bereichs; seine übrigen Seiten stehen darunter, solange du dort bist (unter „Bank“ zum Beispiel Lieferanten bezahlen, Kasse und Geldvorschau). Zahlen am Bereich zeigen, dass dort etwas auf dich wartet. Das **Plus** neben der Suche legt von überall Neues an. Unten links stehen Abmelden, **Beträge verbergen** (macht alle Zahlen unscharf, wenn jemand mitschaut), **Hell/Dunkel** (wie das Gerät, hell oder dunkel) und der Pfeil, der die Leiste auf Symbole verkleinert. Diese Wahl gilt je Browser. „Beträge verbergen“ ist nur eine Anzeige, kein Zugriffsschutz: PDF-Vorschauen (außer der im Beleg-Editor) und Eingabefelder bleiben lesbar.

**Am Handy** führt eine Leiste am unteren Rand zu Start, Belegen, Bank und Rechnungen; „Menü“ öffnet alles andere.

**Suche (⌘K / Strg+K oder die Lupe):** findet neben Belegen, Kunden und Produkten auch jede Seite und jede Einstellung, auch unter früheren oder fachlichen Namen („Bankabgleich“ führt zu „Bank“, „Voranmeldung“ zu „Umsatzsteuer“). Auch Funktionen, die in einer Seite stecken, stehen dort mit dem Weg dorthin („Abschlagsrechnung“, „Storno“).

**Alle Funktionen (unter „Start“):** ein Verzeichnis von A bis Z mit eigener Suche. Jede Karte sagt in einem Satz, was die Funktion tut, und führt direkt hin. Namen aus Lexware und sevDesk funktionieren auch. Ganz unten steht, was es nicht gibt. Jedes Konto sieht nur, was es öffnen darf.

**Neue Version:** Neben der Versionsnummer unten in der Seitenleiste erscheint „Neu: 1.4.0“, sobald es auf GitHub ein neueres Release gibt, bei Images vom Entwicklungsstand „Neuerer Stand verfügbar“. Der Klick öffnet die Hinweise dazu; installiert wird nichts von selbst. Der eingebaute Scheduler (oder der Sammel-Cron `run-all`) fragt höchstens einmal am Tag nach. `UPDATE_CHECK=off` in der `.env` schaltet die Abfrage ab.

### Schritt 1 — Unternehmen einrichten (`Einstellungen`)
Beim ersten Start wirst du hierher geführt. Trage deine Firmendaten ein. Pflicht für rechtskonforme Rechnungen (§ 14 UStG):
- **Firmenname + vollständige Anschrift**
- **Steuernummer ODER USt-IdNr.** (mindestens eines)
- Bankverbindung (für den Zahlungshinweis)
- optional: **E-Rechnung-Adresse** (BT-34) mit Schema, z. B. `9930` für deine USt-IdNr.; ohne Eintrag wird deine Firmen-E-Mail als `EM` verwendet
- optional: **Gläubiger-ID (SEPA)** — nur nötig, wenn du Rechnungen per Lastschrift einziehst. Die App prüft Format und Prüfziffer (Beispiel `DE98ZZZ09999999999`; Leerzeichen und Kleinbuchstaben werden beim Speichern normalisiert, eine ungültige ID wird mit Fehlermeldung abgelehnt)

Wähle dein **Standard-Steuerschema** (Regelbesteuerung oder Kleinunternehmer § 19). Speichern → fertig. Das Schema gilt als Vorgabe für neue Rechnungen, Angebote und Abos und lässt sich je Beleg ändern.

### Schritt 2 — Kunden anlegen (`Kunden → Neuer Kunde`)
Name, Anschrift, Typ (B2B/B2C). Das **Land** wählst du aus einer Liste (Suche nach deutschem Namen oder Ländercode, z. B. „Österr“ oder „AT“); gespeichert wird der Zwei-Buchstaben-Code. Ein früher frei eingetragener Wert außerhalb der Liste bleibt sichtbar und erhalten, bis du bewusst ein anderes Land wählst. Die USt-IdNr. ist nur bei innergemeinschaftlichen Lieferungen/Leistungen Pflicht. Für Behörden trägst du die **Leitweg-ID** ein (sie wird mit Prüfziffer kontrolliert und als BT-10 sowie als elektronische Adresse mit Schema `0204` in die XRechnung geschrieben). Für Empfänger im Peppol-Netz hinterlegst du die **Peppol-ID** samt **Schema** (z. B. `0088` für eine GLN); die **Handelsregisternummer** (BT-47) genügt bei Reverse Charge anstelle der USt-IdNr. Ohne Peppol-ID und Leitweg-ID wird die E-Mail-Adresse des Kunden als elektronische Adresse verwendet — fehlt auch sie, warnt dich die App beim Festschreiben, weil die XRechnung dann die Prüfung nicht besteht.

**USt-IdNr. prüfen (VIES):** Auf der Kundenseite prüft der Knopf „USt-IdNr. prüfen (VIES)" die Nummer bei der EU-Kommission und speichert das Ergebnis samt Konsultationsnummer im Prüfprotokoll des Kunden (Nachweis für ig. Lieferungen). **Datenschutz:** Dabei werden die USt-IdNr. des Kunden und deine eigene USt-IdNr. an die EU-Kommission übermittelt, sonst nichts. Die Prüfung ist standardmäßig eingeschaltet; unter `Einstellungen → Belege` kannst du sie komplett abschalten („USt-IdNr.-Prüfung über VIES freischalten") oder die automatische Prüfung beim Festschreiben ein- und ausschalten. Wenn du es eingeschaltet hast (Standard: aus), fragt die App bei einer ig. Lieferung/Leistung beim Festschreiben einmal ab und zeigt dir das Ergebnis als Hinweis — das Festschreiben wird dadurch nie blockiert. Eine qualifizierte Bestätigung des BZSt ist nicht angebunden; daraus ergibt sich keine Pflicht zu einer zusätzlichen Bestätigung.

**SEPA-Lastschriftmandat:** Im Kundenformular gibt es den Block „SEPA-Lastschriftmandat“ mit Mandatsreferenz, Datum der Unterschrift, IBAN des belasteten Kontos und Kontoinhaber. **Mandatsreferenz und IBAN gehören zusammen** (Pflichtpaar: gibst du eines der Felder an, fehlt das andere → Fehlermeldung); Referenz höchstens 35 Zeichen ohne Leerzeichen. Die Kundendetailseite zeigt das Mandat mit **maskierter IBAN** (z. B. `DE02 **** 2051`), die Kundenliste zeigt keine IBAN; die volle IBAN steht nur im Bearbeitungsformular. Pro Kunde gibt es ein Mandat. **Mandat entfernen:** Button „Mandat entfernen“ im Block leert alle vier Felder; danach den Kunden speichern. Bereits festgeschriebene Rechnungen behalten ihren Snapshot.

Viele Kunden auf einmal: `Kunden → Importieren` (siehe „Export und Import (CSV)“ unten).

**Kunden und Lieferanten in einer Liste:** Unter `Kunden` stehen alle Kontakte. Ein Kontakt kann Kunde und Lieferant zugleich sein. Die Spalte „Rolle“ ergibt sich aus den Belegen: **Lieferant** ist, wem mindestens ein Eingangsbeleg zugeordnet ist; **Kunde** ist, wer eine Rechnung, ein Angebot, einen Lieferschein oder ein Abo hat, und jeder Kontakt ohne Eingangsbeleg. Über „Alle / Kunden / Lieferanten“ grenzt du die Liste ein; die Kontaktseite eines Lieferanten verlinkt seine Eingangsbelege. Lieferanten bekommen eine Kundennummer aus demselben Nummernkreis, stehen auch in der Kundenauswahl der Rechnung und im CSV-Export (Spalte „Rolle“).

**Kundenliste und Suche:** Die Liste zeigt 50 Kontakte je Seite; unten blätterst du weiter. Das Suchfeld durchsucht Name, Kundennummer, E-Mail, Ort und USt-IdNr. ohne Beachtung der Groß-/Kleinschreibung. „Archivierte anzeigen“ nimmt archivierte Kunden in die Liste auf; sie tragen das Kennzeichen „archiviert“ am Namen. **Kundenauswahl in Formularen:** Im Belegeditor, beim neuen Abo, in den Listenfiltern (Kunde) und beim Zuordnen eines Lieferanten zu einer Eingangsrechnung tippst du einen Teil von Name, Nummer, E-Mail oder Ort; die Treffer kommen beim Tippen vom Server (höchstens 20). Mit Pfeil runter/hoch wählst du, `Enter` übernimmt, `Esc` schließt, `Pos1`/`Ende` springen an Anfang und Ende. Bei leerem Feld erscheinen zuletzt verwendete Einträge (nur in diesem Browser gespeichert). Eine getroffene Kundenwahl lässt sich über das Kreuz im Feld wieder leeren; neue Kunden aus dem Editor übernehmen die Vorgaben der Einstellungen. Auf dem Handy öffnet sich die Auswahl am unteren Bildrand. Unter SQLite (Solo-Betrieb) unterscheidet die Suche bei Umlauten die Schreibweise, unter PostgreSQL nicht (siehe LIMITATIONEN).

### Schritt 3 — (optional) Produkte anlegen (`Produkte`)
Ein Katalog spart Tipparbeit — du kannst Positionen aber auch direkt in der Rechnung eintippen. Die **Beschreibung** eines Artikels erscheint beim Auswählen als Langtext der Position (nicht im Lieferschein), zusammen mit Artikelnummer, Einheit, Preis und Steuersatz. Eine Produktliste lässt sich per `Produkte → Importieren` als CSV einlesen (siehe „Export und Import (CSV)“ unten). Die Produktliste zeigt 50 Einträge je Seite; das Suchfeld durchsucht Name, Artikelnummer und Beschreibung, „Archivierte anzeigen“ nimmt archivierte Produkte auf.

### Schritt 4 — Rechnung erstellen (`Neue Rechnung`)

![Rechnung schreiben mit Live-Vorschau](screenshots/editor.png)

Der Editor ist derselbe für Rechnung, Angebot/AB/Proforma und Lieferschein. Offen siehst du nur Kunde, Zahlungsziel, Positionen und Summe. Alles Weitere steht in zugeklappten Abschnitten; der Titel zeigt den gewählten Wert („Leistungsdatum: 31.12.2026“), und bei abweichenden Werten oder fehlenden Pflichtangaben öffnet sich der Abschnitt von selbst. Auf breiten Bildschirmen (ab 1280 px) läuft rechts die Vorschau mit, sonst öffnet sie der Knopf „**Vorschau**“. Summe und Knöpfe bleiben unten in einer festen Leiste. Du kannst: Kunde per Suche wählen (oder direkt im Editor über „+ Neuen Kunden anlegen“ anlegen, ohne die Seite zu verlassen), Steuerschema, **Rechnungsdatum** (leer = heute) und **Leistungsdatum** — ein Haken „entspricht dem Rechnungsdatum" koppelt das Leistungsdatum ans Rechnungsdatum, bis du ihn entfernst, dann bleibt dein zuletzt eingetragenes Leistungsdatum stehen. **„Fällig am"** ist ein gekoppeltes Paar aus Datum **und** Tageszahl: gibst du ein Datum ein, springt die Tageszahl (Abstand zum Rechnungsdatum) automatisch mit, gibst du stattdessen eine Tageszahl ein (z. B. „14"), berechnet sich das Datum daraus. Ein Feld **„Betreff"** erscheint als eigene fette Zeile über dem Kopftext im PDF **und** — sofern gefüllt — als Notiz in der E-Rechnung (XRechnung/ZUGFeRD).

Positionen per Produktsuche (Link „Produkt auswählen" direkt in der Zeile) oder frei erfassen. Über das Zeilenmenü (⋯) lässt sich der Zeilentyp jederzeit zwischen Position, Überschrift, Textblock und Zwischensumme wechseln, Zeilen umsortieren (siehe „Positionen sortieren“ unten); `Enter` in der letzten Zeile legt eine neue an. **Tastenkürzel:** `Strg`/`Cmd`+`S` speichert den Entwurf, ohne den Editor zu verlassen (kurze Rückmeldung; bei offenem Dialog passiert nichts). Bei Rechnungsentwürfen gibt es zusätzlich „**Festschreiben**“: Der Entwurf wird gespeichert, danach folgt die Bestätigung „Rechnung festschreiben?“; erst „Festschreiben“ schreibt fest, Hinweise zu fehlenden Pflichtangaben zeigt die Rechnung danach an. Schlägt das Speichern fehl, wird nicht festgeschrieben; „Abbrechen“ lässt den gespeicherten Entwurf unverändert. Ein Segmentumschalter „Preise: netto/brutto" oberhalb der Positionstabelle zeigt zusätzlich den Bruttopreis je Position an — gespeichert wird immer netto. Unter jeder Position stehen in „**Mehr Angaben**“ Langtext, Artikelnummer und Positionsrabatt. Unter den Positionen enthält der Abschnitt „**Rabatt oder Aufschlag**“ vier Felder für einen Beleg-Rabatt/-Aufschlag (Prozent **und** Festbetrag, je addiert, plus Freitextgrund) — anders als der Positionsrabatt gilt er für den gesamten Beleg. Die Summe wird live berechnet; die Vorschau zeigt jederzeit das PDF des aktuellen, noch ungespeicherten Entwurfs (Platzhalter wie `{{contact.firstName}}` sind aufgelöst; mit dem Hinweis „ENTWURF"/Wasserzeichen „VORSCHAU", schreibt nichts in die Datenbank). „**Entwurf speichern**“ speichert die Rechnung als **Entwurf** — frei änder- und löschbar, noch **ohne Rechnungsnummer**.

Das Anhänge-Panel steht bereits im Neuanlage-Editor bereit: lädst du dort — noch bevor du explizit auf „Speichern" geklickt hast — eine Datei hoch, speichert die App den Beleg automatisch als **Entwurf** (derselbe Weg wie der Speichern-Knopf, nur ohne Wechsel auf die Detailseite) und hängt die Datei daran an. Fehlen dabei Pflichtfelder, bricht der Upload mit einer Fehlermeldung ab, ohne Beleg oder Anhang anzulegen. Verlässt du den Editor mit ungespeicherten Änderungen über die Befehlspalette (`Strg`/`Cmd`+`K`), fragt eine Bestätigung nach, bevor die App wirklich wechselt — genau wie beim Zurück-Link und beim Schließen des Browser-Tabs.

Entfernst du eine Datei an einem Entwurf, ist sie weg. An einem ausgestellten Beleg bleibt sie aufbewahrt: Sie steht nicht mehr in der Liste und geht nicht mehr mit der Mail raus, der Inhaber findet sie aber unter „Entfernte Anhänge“. Lädst du dieselbe Datei noch einmal hoch, gilt sie wieder.

**Einzelpreise mit bis zu 5 Nachkommastellen:** In Rechnung, Angebot/AB/Proforma und Abo darf der Einzelpreis bis zu fünf Nachkommastellen haben, z. B. `0,002` EUR je API-Aufruf. Die Positionssumme wird kaufmännisch auf ganze Cent gerundet; die E-Rechnung führt den exakten Preis (BT-146). Mehrdeutige Eingaben wie `1.234` im Preisfeld werden abgelehnt (Tausenderpunkt oder Dezimalpunkt?): Schreibe `1234` oder `1.234,00` bzw. `1,234`. Mehr als fünf Stellen und Preise über 21.474,83 EUR mit mehr als zwei Stellen sind nicht möglich. Produkte, Lieferscheine und das Teilgutschrift-Formular rechnen weiter in ganzen Cent.

**Währung:** Im Feld „Währung“ (Rechnung und Angebot/AB/Proforma, nicht Lieferschein) wählst du EUR, USD, GBP, CHF, DKK, SEK, NOK, PLN, CZK oder HUF. Vorbelegt wird nach der Reihenfolge Kunde (Vorgabe im Reiter „Vorgaben“) > Einstellung > EUR; eine manuelle Wahl wird durch späteren Kundenwechsel nicht überschrieben. Summen und Zeilenbeträge zeigen dann das Währungskürzel statt „€“. Bei Fremdwährung zeigt der Editor den geltenden Kurs mit Quelle und Kursdatum und die USt in EUR; einen abweichenden Kurs trägst du im Feld „Kurs manuell“ ein. Kein GiroCode bei Fremdwährung (siehe [LIMITATIONEN.md](LIMITATIONEN.md)). Dasselbe Feld gibt es im Abo-Formular (Vorbelegung Kunde > Einstellung); API und MCP nehmen `currency` (ISO-Code, drei Großbuchstaben) an.

**Sprache:** Das Feld „Sprache“ (Deutsch/Englisch) wird aus der Kundensprache vorbelegt und am Beleg eingefroren; PDF, E-Rechnungs-Hinweise und Mail-Vorlagen folgen ihr. Beim Wechsel der Sprache weist ein Pflichthinweis auf nicht übersetzte Freitexte hin, die du selbst anpasst. Englische Pflichthinweise tragen den deutschen Rechtswortlaut.

**Wechselkurse (`Einstellungen → Kurse`):** Bei Fremdwährung wird beim Festschreiben der Kurs eingefroren; die PDF zeigt „Exchange rate“/„Umrechnungskurs“ und „VAT in EUR“/„USt in EUR“, die XRechnung `TaxCurrencyCode` EUR. Standard ist der **amtliche Monatsdurchschnitt** (§ 16 Abs. 6 UStG): die App berechnet ihn aus den EZB-Referenzkursen, sobald mindestens 15 Tageskurse des Monats vorliegen, und bleibt dann fest. Weicht der Wert des BMF ab, trägst du ihn unter „Monatskurs pflegen“ ein; er hat Vorrang. Liegt der Monatskurs noch nicht vor, gilt der Vormonat (der Monat steht auf dem Beleg); bei Vorausrechnung (Leistungsdatum im Folgemonat) gilt der jüngste vorhandene Monatskurs. Storno und Teilgutschrift eines Altbelegs ohne Kurs fragen den Kurs im Dialog ab. Den **EZB-Tageskurs** wählst du unter Einstellungen → Belege nur, wenn dir das Finanzamt das gestattet hat. Der tägliche Abruf läuft im Scheduler (abschaltbar mit `FX_AUTO_FETCH=0`), „Jetzt abrufen“ startet ihn manuell; ein fehlgeschlagener Abruf erzeugt eine Benachrichtigung. Kurse über 2000 je EUR (IDR, VND) werden nicht unterstützt.

**Positionen sortieren:** Jede Zeile hat links einen Griff (⠿). Mit der **Maus** ziehst du ihn an eine neue Stelle; eine blaue Linie zeigt, wo die Zeile landet, am Rand scrollt die Seite mit. Eine **Überschrift** zieht ihren ganzen Block (bis zur nächsten Überschrift) mit. Auf dem **Touch-Gerät** hältst du den Griff kurz gedrückt (rund 0,2 s) und ziehst dann. Mit der **Tastatur** fokussierst du den Griff, drückst Leertaste (aufnehmen), Pfeil hoch/runter (Ziel wählen), Leertaste (ablegen) oder Escape (abbrechen); ein Screenreader-Hinweis nennt die neue Position. Alternativ verschiebt das Zeilenmenü (⋯) mit „Nach oben“, „Nach unten“, „Ganz nach oben“, „Ganz nach unten“; `Alt+↑`/`Alt+↓` funktioniert weiterhin.

**Zahlungsmethode Karte oder Lastschrift:** Wählst du im Editor eine Zahlungsmethode mit UNTDID-Code `48`, `54` oder `55` (Karte), erscheinen erst danach die Felder **Kartennetz**, **Letzte 4 Ziffern** und **Karteninhaber**. Gib nie die volle Kartennummer ein: die App speichert nur die letzten 4 Ziffern; mehr als 10 Ziffern werden mit einer Fehlermeldung (ohne Wiedergabe der Eingabe) abgelehnt. Bei der Methode SEPA-Lastschrift (Code `59`) gibt es keine Felder am Beleg; Gläubiger-ID, Mandatsreferenz und IBAN werden **beim Festschreiben** aus Firma und Kunde übernommen und am Beleg eingefroren. Die E-Rechnung enthält dann die Zahlungsgruppe der Karte bzw. des Mandats statt „nicht festgelegt“. Fehlen Angaben, wird trotzdem festgeschrieben; auf der Rechnungsseite erscheint ein Hinweis (z. B. „SEPA-Lastschrift: Gläubiger-ID der Firma oder Mandat (Referenz, IBAN) des Kunden fehlen“), und die E-Rechnung nennt die Zahlungsart als „nicht festgelegt“ (Code 1). Das PDF druckt bei Lastschrift eine **Vorabankündigung** (Betrag, Fälligkeitsdatum, maskierte IBAN, Mandatsreferenz, Gläubiger-ID) und bei Karte „Zahlung per Karte (Netz) **** 1234“; in beiden Fällen entfällt der **GiroCode**. Die Frist der Vorabankündigung prüft die App nicht.

### Schritt 5 — Festschreiben
Auf der Rechnungs-Detailseite: „**Festschreiben**". Dabei passiert (GoBD-konform):
- Die Pflichtangaben werden geprüft (fehlt etwas, bekommst du eine klare Meldung).
- Hinweise (z. B. fehlende elektronische Adresse des Kunden, VIES-Ergebnis) erscheinen als Banner auf der Rechnungsseite; sie blockieren nicht.
- Eine **fortlaufende Rechnungsnummer** wird vergeben (z. B. `RE-2026-0001`).
- Die Rechnung wird **unveränderbar**. Änderungen sind ab jetzt gesperrt.

### Schritt 6 — Exportieren
Die Rechnungs-Detailseite zeigt das **PDF direkt eingebettet** in der Seitenmitte (PDF-Ansicht deines Browsers im A4-Format; ohne eingebauten Viewer ein Link „PDF öffnen" als Download-Fallback). Rechts daneben fasst die **Statuskarte** Status, Kunde, Rechnungs-/Leistungsdatum, Fälligkeit und Brutto kompakt zusammen. Mit den Pfeilen `‹`/`›` neben dem Zurück-Link (oder `Alt+←`/`Alt+→` auf der Tastatur — unter Windows/Linux überlagert das den Browser-Zurück/Vor-Shortcut, siehe [LIMITATIONEN.md](LIMITATIONEN.md)) blätterst du zum vorherigen/nächsten Beleg der zuletzt geöffneten Liste, ohne zurückzuspringen. Eine interne Notiz (falls vorhanden) steht direkt darunter, immer sichtbar; die **Positionen** darunter sind ein einklappbarer Abschnitt (Kopfzeile zeigt Anzahl + Nettosumme, auch ohne Aufklappen).

Der Knopf **PDF** in der Kopfzeile (auch bei Entwürfen aktiv) öffnet die klassische „sonstige Rechnung" für E-Mail/Druck in einem neuen Tab — dasselbe PDF steht zusätzlich direkt eingebettet auf der Seite, s. o. Die E-Rechnungs-Exporte liegen im „**Mehr**"-Menü oben rechts:
- **XRechnung (XML)** — die strukturierte E-Rechnung nach EN 16931 für B2B/Behörden.
- **ZUGFeRD (PDF)** — Hybrid: lesbares PDF mit eingebettetem E-Rechnungs-XML.

Dasselbe „Mehr"-Menü bündelt außerdem Duplizieren, Teilgutschrift, Stornieren und die Lieferschein-Konvertierung — nur die im aktuellen Status tatsächlich erlaubten Einträge erscheinen.

**Menüs:** Das „Mehr"-Menü schließt per Klick außerhalb oder mit **Escape** (der Fokus springt auf „Mehr" zurück); einklappbare Abschnitte schließen nur per Escape.

### Stornieren, Teilgutschrift und Verrechnung (festgeschriebene Rechnung)
- **Stornieren** (Menü „Mehr“ oder Zeilenmenü der Liste): Ein Dialog zeigt Nummer, Stornobetrag (nach Teilgutschriften nur der **Rest**), bereits Bezahltes, fällige Erstattung und die Mahnstufe. Optional trägst du einen **Grund** ein — er steht in den Notizen der Storno-Gutschrift und ist damit im PDF und in der E-Rechnung für den Kunden sichtbar. Mit dem Haken „Stornorechnung danach per E-Mail senden“ öffnet sich nach dem Storno der Versanddialog. Die Stornorechnung (PDF-Titel „Stornorechnung“) trägt keine Zahlungsbedingungen. Eine Abschlagsrechnung, die in einer nicht stornierten Schlussrechnung verrechnet ist, lässt sich erst nach deren Storno stornieren. War bereits bezahlt, nennt die Belegseite die **fällige Erstattung**; die Rückzahlung selbst buchst du außerhalb der Software.
- **Teilgutschrift** (Menü „Mehr“): zeigt den noch gutschreibbaren Rest und den offenen Rest. Die Gutschrift **verrechnet** sich mit dem offenen Betrag (Zahlungsart „Verrechnung Gutschrift“, kein Geldeingang): Die Rechnung wird „Teilweise bezahlt“ bzw. „Bezahlt“; ein darüber hinausgehender Betrag ist zu erstatten (Hinweis nach dem Anlegen). Die Summe aller Gutschriften darf den Rechnungsbetrag nicht übersteigen, auch nicht je Steuersatz; auf stornierte Rechnungen ist keine Teilgutschrift möglich. Das Formular ist mit den Positionen der Rechnung samt Rabatten vorbelegt und zeigt die Bruttosumme der Gutschrift. Eine Abschlagsrechnung, die in einer nicht stornierten Schlussrechnung verrechnet ist, lässt sich nicht gutschreiben (Weg zurück: erst die Schlussrechnung stornieren, dann den Abschlag); schreibst du einen Abschlag **vor** der Schlussrechnung teilweise gut, zieht die Schlussrechnung nur den Rest ab.
- **Mehrere Rechnungen auf einmal stornieren (nur mit JavaScript):** In der Rechnungsliste (`/rechnungen`) erscheint vor jeder Rechnung, für die ein Storno angeboten wird, ein Kästchen (Entwürfe und Stornorechnungen haben keines). „**Alle auf dieser Seite**“ wählt die ganze Listenseite, höchstens 50 Rechnungen je Lauf. Der Dialog nennt Nummer und Betrag jeder gewählten Rechnung und verlangt einen **Grund** (Pflicht, er steht in der Stornorechnung). Danach zeigt der Bericht je Rechnung, ob sie storniert wurde (mit Link auf die Stornorechnung) oder warum nicht, z. B. weil sie in einer Schlussrechnung verrechnet ist. Jede Rechnung bekommt ihre **eigene Stornorechnung**; versendet wird dabei nichts. Ohne JavaScript bleibt die Liste samt Filtern nutzbar, es gibt aber keine Auswahl.
- **Listen:** Gutschriften (Storno- und Teilgutschriften, ohne Entwürfe) haben in der Rechnungsliste einen eigenen Tab „Gutschriften“ und erscheinen zusätzlich unter „Alle“; sie zählen nicht zu „Offen“.
- **Angebote/AB/Lieferscheine:** Auch **abgelaufene** Angebote lassen sich ablehnen oder stornieren; Stornieren fragt vorher nach und nennt verknüpfte Rechnungen, die bestehen bleiben.

### Lieferschein-Entwurf
Ein Lieferschein entsteht zunächst als **Entwurf**: ohne Nummer, ohne eingefrorene Kunden- und Lieferdaten, und er reserviert keine Restmenge des Quellbelegs. Solange er Entwurf ist, lässt er sich im Editor („Bearbeiten“ auf der Lieferschein-Seite) vollständig ändern — Positionen, Lieferanschrift, Ansprechpartner, Texte, Notizen und Daten; geleerte Felder werden tatsächlich geleert. Hat der Entwurf ein Quelldokument (Angebot/AB oder Rechnung), bleibt der Kunde der Quelle bindend; ein Kundenwechsel ist dann nicht möglich. Die PDF-Vorschau des Entwurfs zeigt bereits die gewählte Lieferanschrift und den gewählten Ansprechpartner. Mit **„Lieferschein erstellen“** wird der Entwurf wirksam: Die Nummer wird vergeben, Kunde, Anschrift und Ansprechpartner werden eingefroren, die Restmengen der Quelle werden hart geprüft, das PDF-Layout wird festgelegt und das Webhook-Ereignis `delivery_note.created` ausgelöst. Ab dann ist der Lieferschein nicht mehr bearbeitbar (nur Statuswechsel). Die Konvertierung aus Angebot/AB/Rechnung erzeugt direkt einen nummerierten Lieferschein.

### Schritt 7 — Zahlung & Mahnwesen (Rechnungs-Detailseite, `/mahnwesen`)

![Mahnwesen mit überfälligen Rechnungen](screenshots/mahnwesen.png)

Zahlung und Mahnwesen sind Teil der Statuskarte auf der Rechnungs-Detailseite (kein eigener Reiter):
- **Zahlung buchen** — der Button „Zahlung erfassen" oben springt zum gleichnamigen, einklappbaren Abschnitt innerhalb der Statuskarte (bei offenem Betrag automatisch aufgeklappt); Teil- oder Vollzahlung, der Status springt auf *teilbezahlt* bzw. *bezahlt*.
- **Nächste Mahnstufe** — erzeugt die nächste fällige Mahnung nach den unter „Einstellungen → Mahnwesen" konfigurierten **Mahnstufen** (frei editierbar: Name, Tage nach Fälligkeit, neue Zahlungsfrist, Mahnkosten, Zinsberechnung an/aus, 40-€-Pauschale an/aus — vier Standardstufen sind vorbelegt, entsprechen aber keiner gesetzlichen Vorgabe). Mahnkosten sind erst ab der 2. Stufe zulässig (§ 288 Abs. 5 BGB, siehe [COMPLIANCE.md](../COMPLIANCE.md) Abschnitt 12); **Verzugszins** (taggenau, 5 Pp B2C/9 Pp B2B über dem jeweils gültigen Basiszins — bei einem Halbjahreswechsel innerhalb der Verzugsperiode stückelt die Mahnung den Zins abschnittsweise und weist jeden Abschnitt einzeln aus) und **40-€-Pauschale** (nur B2B, einmalig je Rechnung) greifen, wenn die jeweilige Stufe das vorsieht. Die Zinsen laufen erst **ab Verzugseintritt**: nach einer versendeten Mahnung, die nach der Fälligkeit erstellt wurde (E-Mail: Zugang am Folgetag, Post: nach drei Tagen; die Zinsen beginnen am Tag danach), oder 30 Tage nach Fälligkeit und Zugang der Rechnung (Zinsen ab dem Tag nach Fristende; bei Verbrauchern nur mit Verzugshinweis in der Rechnung); Der Beginn steht in der Mahnansicht und im PDF, der Grund in der Mahnansicht, in der REST-API und im MCP. Fällt das Fristende der 30 Tage auf Samstag, Sonntag oder einen bundeseinheitlichen Feiertag, beginnen die Zinsen einen Werktag später (§ 193 BGB). 40-€-Pauschale und Mahnkosten werden nur gebucht, wenn der Verzug zum Zeitpunkt der Mahnung eingetreten ist. Ist noch kein Verzug eingetreten, beträgt der Zins 0 Cent. Jede Mahnung gibt es als PDF. Über **Mahnprozess pausieren/beenden** lässt sich eine Rechnung vorübergehend (mit Datum) oder dauerhaft von weiteren automatischen Mahnungen ausnehmen.
- **Zahlung korrigieren** — falsch erfasst? In der Zahlungsliste der Statuskarte „Zahlung korrigieren“ wählen, Grund (mindestens 3 Zeichen) und optional einen Teilbetrag angeben. Die Originalzahlung bleibt sichtbar (durchgestrichen), eine Gegenbuchung mit Grund kommt hinzu, der Status geht entsprechend zurück. Zahlungen lassen sich nicht löschen (GoBD).
- Die Seite **`/mahnwesen`** zeigt eine Übersicht aller überfälligen, offenen Rechnungen (Fälligkeits-„Aging" in Tagesgruppen, Summe offener Beträge, nächste fällige Stufe je Rechnung) über alle Kunden hinweg.
- **Automatisierung:** Unter „Einstellungen → Mahnwesen" steuerst du **Auto-Erstellung** (Default an) und **Auto-Versand** (Default **aus** — bewusst konservativ, erst nach Prüfung der Vorlagen/Mahnstufen aktivieren) global sowie je Stufe (`Auto-Versand` als Schalter an der einzelnen Mahnstufe). Ist beides aktiv, verschickt der eingebaute Scheduler (siehe Schritt 8) fällige Mahnungen ohne manuelles Zutun per E-Mail.
- **Mahn-Mail gescheitert:** Kommt die automatische Mahn-Mail nicht raus, erscheint die Benachrichtigung „Mahnung nicht versendet". Hat der Mailserver sie sicher nicht angenommen, folgen bis zu drei weitere Versuche (nach 15 Minuten, 1 und 4 Stunden, höchstens 24 Stunden nach Erstellung). Ist der Ausgang unklar, sendet die Automatik nicht noch einmal; bitte selbst prüfen.
- **Anschrift der Mahnung:** Hat die Rechnung eine eigene Rechnungsadresse, geht die Mahnung an deren aktuellen Stand, sonst an die aktuelle Stammadresse des Kunden (nach einem Umzug also an die neue). Der Ansprechpartner kommt von der Rechnung.
- **Fremdwährung:** 40-€-Pauschale und Mahnkosten der Stufe sind Euro-Beträge und werden zum gespeicherten Kurs der Rechnung umgerechnet. Die Übersicht nennt Beträge je Währung und addiert sie nie.
- **Basiszinssatz pflegen:** ebenfalls unter „Einstellungen → Mahnwesen" — eine Tabelle statt eines einzelnen Feldes, weil sich der gesetzliche Basiszinssatz zweimal jährlich ändert (§ 288 Abs. 1 Satz 2 BGB, Bekanntgabe der Deutschen Bundesbank zum 01.01./01.07.). Anlegen/Ändern/Löschen je Stichtag (Satz in Prozent, intern Basispunkte); der letzte verbleibende Eintrag lässt sich nicht löschen. Fehlt der Satz des laufenden Halbjahres, nennt der Hinweis den bekannt gegebenen Satz, soweit er hinterlegt ist (zum 01.01.2027: 2,02 %); eintragen musst du ihn selbst. Eine neue Mahnung übernimmt automatisch den zum Verzugszeitraum passenden Satz — bereits erstellte, festgeschriebene Mahnungen ändern sich dabei nicht (GoBD-Snapshot). Auch per REST (`/api/v1/BaseInterestRate`) und MCP (`list_base_interest_rates`/`set_base_interest_rate`/`delete_base_interest_rate`, siehe [MCP.md](MCP.md)) pflegbar.

### Schritt 8 — Eingebauter Scheduler, wiederkehrende Rechnungen / Abos (`Abos`, „Einstellungen → Automatisierung")
Die App bringt einen **eingebauten Scheduler** mit: im laufenden Prozess (`npm run dev`/`next start`, auch im Docker-Image) prüft ein Intervall-Loop automatisch alle paar Minuten, ob Mahnungen fällig sind oder Abo-Rechnungen erzeugt werden müssen (Steuerung über `SCHEDULER_ENABLED`/`SCHEDULER_INTERVAL_MINUTES`, siehe `.env.example`). Unter „Einstellungen → Automatisierung" siehst du die letzten Läufe (Zeitpunkt, Status, Zusammenfassung) und kannst per Knopf **„Jetzt prüfen"** sofort einen Lauf anstoßen.

Für regelmäßige Leistungen (Wartung, Retainer, Miete): Lege ein **Abo** an — Kunde, Positionen, Rhythmus (wöchentlich bis jährlich), Leistungsbeginn, optional Vertragsende. Wahlweise werden die erzeugten Rechnungen **automatisch festgeschrieben**. **Jetzt Rechnung erzeugen** auf der Abo-Seite erstellt nach einer Bestätigung (Zeitraum, Festschreiben und Versand werden genannt) sofort die nächste Rechnung.

**Automatischer Versand:** Ist am Abo neben dem automatischen Festschreiben der Versand per E-Mail eingeschaltet, versendet das Programm die Rechnung selbst. Den Stand zeigt die Belegansicht in der Zeile „Automatischer Versand“: „wartet auf den Versand“, „nächster Versuch …“ (nach einem vorübergehenden Fehler folgen bis zu drei weitere Versuche nach 15 Minuten, 1 und 4 Stunden), „wartet auf Mailadresse bis …“ (fehlt die Kunden-Adresse, prüft das Programm bis zu sieben Tage alle sechs Stunden), „versendet“, „Versand unklar – E-Mail-Protokoll prüfen“, „nicht versendet“ und „unzustellbar“. Das Abo-Formular warnt, wenn dem Kunden die Adresse fehlt. Bei „nicht versendet“, „wartet auf Mailadresse“, „unzustellbar“ und „Versand unklar“ bietet die Belegansicht **Erneut versuchen**; trage vorher die Adresse am Kunden nach. Bei „Versand unklar“ fragt ein Dialog nach: Prüfe zuerst im E-Mail-Protokoll, ob die Mail wirklich nicht gesendet wurde, sonst kann sie doppelt ankommen. Ein manueller Versand der Rechnung beendet die Automatik; läuft gerade ein automatischer Versuch, wird der manuelle Versand abgelehnt.

**Abrechnung im Voraus oder nachträglich:** Im Abo-Formular wählst du die Abrechnungsart. „Im Voraus“ (Standard) berechnet den Zeitraum, der am Stichtag beginnt, „nachträglich“ den Zeitraum, der am Stichtag endet (Abos mit Verbrauch sind immer nachträglich). Die Rechnung zeigt im Kopf „Leistungszeitraum“ (Beginn bis Ende einschließlich) und an jeder Position denselben Zeitraum; ein Leistungsdatum steht dort nicht. Das Formular zeigt die nächsten Zeiträume als Vorschau. Endet ein nachträglich abgerechnetes Abo mit einem Vertragsende nach dem letzten Stichtag, weist die Vorschau (Formular und Abo-Seite) auf den Zeitraum hin, der nicht mehr abgerechnet wird. Bei nachträglicher Abrechnung muss der Leistungsbeginn monatlich, vierteljährlich oder jährlich zwischen dem 1. und 28. liegen. Das „Enddatum“ heißt „Vertragsende“ und ist der letzte Leistungstag.

**Abrechnungsart umstellen:** Hat das Abo schon Rechnungen erzeugt, fragt ein Dialog nach und zeigt die Lücke oder Überschneidung zum zuletzt abgerechneten Zeitraum; erst nach Bestätigung wird gespeichert.

**Intervall ändern:** Hat das Abo schon Rechnungen erzeugt, beginnt der nächste Zeitraum am Tag nach dem letzten; bei nachträglicher Abrechnung rückt der Stichtag entsprechend. Beispiel: monatlich abgerechnet bis 31.03., Wechsel auf vierteljährlich, nächste Rechnung am 30.06. für April bis Juni. Die Vorschau im Formular zeigt die neuen Zeiträume vor dem Speichern.

**Pausiertes Abo fortsetzen:** Liegen versäumte Stichtage hinter dir, fragt der Dialog, ob du sie überspringen oder nachträglich abrechnen willst (keine Vorbelegung, du musst wählen; bei automatischem Festschreiben oder Versand nennt der Dialog die Folgen).

**Sammelrechnung:** Mehrere Abos desselben Kunden können in **einer** Rechnung abgerechnet werden. Dafür im Abo-Formular „Sammelrechnung" einschalten und eine **Blocküberschrift** eintragen (Pflicht, höchstens 200 Zeichen). Die Überschrift ist öffentlich und steht auf der Rechnung. Jedes Abo bildet einen Block aus Überschrift, Positionen und Zwischensumme; die Rechnung trägt den Gesamtzeitraum aller Blöcke.
- **Wann zusammengefasst wird:** Alle fälligen, aktiven Abos mit eingeschaltetem Schalter, die zum selben Kunden und zum selben Stichtag (Berliner Kalendertag) gehören und in Währung, Steuerschema, Sprache, Zahlungsziel sowie Auto-Festschreiben und Auto-Versand übereinstimmen. Die Mailvorlage trennt Gruppen nur, wenn Auto-Versand an ist. Abos, die abweichen, werden getrennt abgerechnet; die Abo-Seite nennt den Grund.
- **Grenzen:** höchstens 50 Abos je Sammelrechnung, weitere bilden die nächste Gruppe. Ein einzelner Block ergibt eine normale Rechnung wie ohne Schalter.
- **Verbrauchsabos:** Ist ein Verbrauchsabo Mitglied, wird die ganze Gruppe erst am Berliner Folgetag nach dem Stichtag abgerechnet. „Jetzt erzeugen" rechnet die Gruppe sofort ab, lässt aber noch nicht fällige Verbrauchspartner aus; ist das Verbrauchsabo selbst noch nicht fällig, wird abgelehnt.
- **Fehler:** Ein defektes Abo wird aus der Gruppe isoliert und gemeldet, die übrigen werden abgerechnet. Scheitert der Gruppenpfad selbst, rechnet der Scheduler-Lauf jedes Abo als Einzelrechnung ab und legt eine Benachrichtigung an; beim manuellen „Jetzt erzeugen" gibt es diesen Rückfall nicht.
- **Belegansicht:** Die Rechnung zeigt „Herkunft je Block", die Abo-Seiten listen die Rechnung. Die Herkunft je Position wird nicht festgeschrieben: Bearbeitest du die Positionen eines Entwurfs, geht sie verloren (die Verknüpfung zum Abo bleibt). Storno und Teilgutschrift gelten für die ganze Rechnung.

**Zahlungsziel neuer Abos:** Beim Anlegen ist das Zahlungsziel wie bei einer neuen Rechnung vorbelegt (Kunde, dann Zahlungsmethode, dann Einstellungen, sonst 14 Tage) und lässt sich ändern. Spätere Änderungen am Kunden wirken nicht auf bestehende Abos.

**Vorrangregel bei Abo-Läufen (§28–§30):** Jede erzeugte Rechnung läuft über denselben Erstellungspfad wie eine manuell angelegte Rechnung. Was das Abo selbst festlegt — Steuerschema, Währung, Notiz, Positionen und die im Abo hinterlegte **Zahlungsfrist** —, überstimmt in jedem Fall eine abweichende Kundenvorgabe. Alles, was das Abo nicht kennt, kommt dagegen aus den **Kundenvorgaben**: Zahlungsart, Ansprechpartner, Rechnungs-/Lieferadresse, **Kundenrabatt**, Bestellreferenz, Zahlungsbedingungstext sowie Kopf-/Fußtextvorlage. Die Abo-Detailseite zeigt einen eigenen Block „Aus den Kundenvorgaben übernommen" mit den aktuell wirksamen Werten. **Prüfabfrage beim Update von einer älteren Version:** Hat ein Kunde mit laufendem Abo einen hinterlegten `Kundenrabatt` (§28) größer 0 %? Falls ja, sinkt der Rechnungsbetrag ab dem nächsten Lauf dieses Abos entsprechend — das ist die beabsichtigte Fehlerbehebung, kein Defekt, sollte aber vor dem ersten Lauf nach dem Update bekannt sein. **Zweite Prüfabfrage:** Ist bei einem Bestandsabo der Leistungszeitraum-Text (`showPeriodText`) ausgeschaltet UND existiert eine als Standard markierte Kopftextvorlage (Einstellungen → Textvorlagen, Position „Kopf") für Rechnungen? Falls ja, bekommt die ab dem nächsten Lauf dieses Abos erzeugte Rechnung erstmals genau diesen Kopftext, statt wie bisher ganz ohne Kopftext zu bleiben — ebenfalls die beabsichtigte Angleichung an den manuellen Rechnungspfad , aber eine sichtbare PDF-Änderung für Bestandsabos. **Dritte Prüfabfrage:** Hat ein Kunde mit laufendem Abo eine als Standard markierte Lieferadresse (Einstellungen → Kunden, Adresstyp „Lieferung")? Falls ja, bekommt die ab dem nächsten Lauf dieses Abos erzeugte Rechnung erstmals einen Lieferanschrift-Block im PDF sowie die entsprechenden Felder (BG-13/BG-15) in XRechnung/ZUGFeRD — ebenso greifen ab diesem Lauf erstmals eine hinterlegte Zahlungsart, ein Ansprechpartner, die Bestellreferenz (BT-13) und ein Zahlungsbedingungstext, sofern beim Kunden gepflegt; auch das ist die beabsichtigte Angleichung an den manuellen Rechnungspfad, aber eine sichtbare PDF-/XML-Änderung für Bestandsabos.

**Cron-Alternative** — wer den eingebauten Loop nicht nutzen will (z. B. `SCHEDULER_ENABLED=false`, oder mehrere App-Instanzen ohne Loop), kann denselben Vorgang per Cron/CLI anstoßen — der DB-Mutex (`SchedulerLock`) sorgt dafür, dass sich Loop, Cron und manuelle Läufe nie überschneiden:

```bash
npm run recurring:run        # erzeugt alle fälligen Abo-Rechnungen
npm run dunning:run          # erzeugt (und ggf. versendet) alle fälligen Mahnungen
npm run scheduler:run        # beide Jobs in einem Lauf (Reihenfolge: recurring, dann dunning)
```

Beispiel-Crontab (täglich 06:00, alle drei Jobs):
```
0 6 * * *  cd /pfad/zur/app && /usr/bin/npm run scheduler:run >> scheduler.log 2>&1
```
Alternativ per HTTP (mit Header `Authorization: Bearer $CRON_SECRET`, sofern `CRON_SECRET` gesetzt ist): `GET/POST /api/cron/run-recurring` (nur Abos), `GET/POST /api/cron/run-dunning` (nur Mahnwesen), `GET/POST /api/cron/run-all` (beide Jobs seriell, wie `scheduler:run`). Ohne gesetztes `CRON_SECRET` sind alle drei Routen gesperrt (503) — siehe `.env.example`.

**Erst-Deploy auf einen Bestand mit bereits festgeschriebenen Rechnungen:** Neu angelegte Organisationen bekommen `autoCreate: true` (Scheduler mahnt automatisch), Bestandsorganisationen (mindestens eine festgeschriebene Rechnung zum Zeitpunkt, an dem die Mahnwesen-Einstellungen zum ersten Mal angelegt werden) automatisch `autoCreate: false` — der eingebaute Loop erzeugt dann keine Mahnungen über den Altbestand, ohne dass das jemand konfigurieren müsste. `/mahnwesen` zeigt einen Hinweis, solange `autoCreate` aus ist. Für ein erstes Docker-Deployment auf einen bestehenden Datenbestand zusätzlich empfohlen: `SCHEDULER_ENABLED=false` beim allerersten Start setzen, nach dem Rollout `/mahnwesen` sichten (überfällige Rechnungen, aktuelle Mahnstufen) und danach bewusst `SCHEDULER_ENABLED=true` (oder unset, das ist der Default) setzen und neu starten.

---

### E-Mail: Entwurf senden, gesperrte Mahnungen
Ist unter Einstellungen → Belege „Rechnungsentwurf beim Versand automatisch festschreiben" eingeschaltet, schreibt das Senden eines Rechnungsentwurfs ihn zuerst fest und verschickt das PDF der festgeschriebenen Rechnung. Betreff und Text werden mit Nummer und Datum neu aus der Vorlage gefüllt; Zeilen, die du selbst geändert hast, bleiben unverändert. Fehlt ein ausgewählter Standardanhang, bricht der Versand mit einer Meldung ab. Eine Mahnung lässt sich nicht mehr senden, wenn ihre Rechnung inzwischen bezahlt oder storniert ist.

### Mehrere Rechnungen auf einmal senden
Kreuze in der Rechnungsliste die Rechnungen an, oben erscheint die Leiste. **Senden** zeigt dir zuerst je Rechnung die Adresse und was nicht geht: Entwurf, storniert oder keine Adresse. Schon versendete Rechnungen sind nicht angehakt, du kannst sie aber anhaken. „N Rechnungen senden“ schickt jedem Kunden eine eigene E-Mail mit deiner Standardvorlage. Lass das Fenster offen, bis alles durch ist. Danach siehst du das Ergebnis je Rechnung. Höchstens 50 auf einmal. **PDF herunterladen** lädt die angekreuzten Rechnungen als ZIP.

### E-Mail: HTML-Version (`Einstellungen → E-Mail`)
Unter „HTML-Version“ schaltest du mit **„HTML-Version mitsenden“** (Standard **aus**) einen zusätzlichen HTML-Teil für ausgehende Mails ein: Beleg-Mails, Angebots-Benachrichtigungen, Tages-Digest und die Testmail. Der Text bleibt unverändert enthalten, das Mailprogramm zeigt die HTML-Fassung nur zusätzlich an. Die **Vorschau** daneben zeigt Text- und HTML-Fassung mit einem Beispieltext. Die HTML-Fassung enthält **kein Logo, keine Bilder, keine externen Inhalte und kein Tracking**; Formatierungen aus den Vorlagen erscheinen als Text, Web- und Mailadressen als sichtbare Links in deiner Markenfarbe (sofern sie genug Kontrast hat). Die **Passwort-Reset-Mail** bleibt immer reiner Text. Nach dem Einschalten prüfst du die Darstellung am besten mit „Testmail senden“.

## 2a. Postversand

Rechnungen (auch Gutschriften und Stornorechnungen) und Mahnungen lassen sich über einen Briefdienst drucken und per Post zustellen lassen. Gesendet wird immer das **archivierte PDF** des Belegs, nie ein neu gerendertes. Der Beleg selbst ändert sich dabei nicht: Der Rechnungsstatus wechselt nicht auf „versendet“; im Verlauf erscheint nach einer Live-Übertragung der Eintrag „Per Post versendet“, das vollständige Ergebnis steht im **Versandprotokoll**. Eine stornierte Rechnung und eine Mahnung zu einer bezahlten oder stornierten Rechnung lassen sich nicht per Post senden. Angebote und Lieferscheine lassen sich (noch) nicht per Post senden.

### Einrichten (`Einstellungen → Postversand`)
1. Benutzername und API-Schlüssel des Briefdienstes eintragen und speichern. Der Schlüssel (mindestens 16 Zeichen) wird verschlüsselt abgelegt; danach zeigt die Seite nur „hinterlegt ••••xxxx“ (die letzten vier Zeichen, und nur bei Schlüsseln ab 12 Zeichen), nie den Klartext. „Entfernen“ löscht ihn. Das Feld bleibt beim Öffnen leer.
2. Druckoptionen wählen: schwarz/weiß oder Farbe, einseitig oder doppelseitig, Versandart (automatisch nach Land der Anschrift, national, international) und optional ein Standard-Einschreiben („Einschreiben Einwurf“ oder „Einschreiben“, nur bei Anschrift in Deutschland).
3. Optional ein **Monatsbudget** (Euro, nur Modus Live) setzen; leer = kein Limit.
4. „**Verbindung prüfen**“ fragt ausschließlich das Guthaben ab und versendet nichts. Der Knopf macht nur auf Klick einen Netzaufruf, nie der Scheduler.

### Schalter und Modi
Der Postversand ist **ab Werk ausgeschaltet**. Es gibt zwei getrennte Schalter und drei Modi:

| Postversand | Modus | Was passiert beim Senden |
|---|---|---|
| aus | egal | **Trockenlauf**: Das Protokoll entsteht, es wird nichts übertragen, auch kein Preis abgefragt („Preis wird erst bei eingeschalteter Verbindung abgefragt“). |
| an | Trockenlauf | Der Preis wird abgefragt (lesend), übertragen wird nichts. |
| an | Testmodus des Briefdienstes | Der Auftrag wird in die **Postbox** des Briefdienstes gelegt. Der Testmodus ist **keine Sandbox**: Dort lässt sich der Brief **manuell versenden**, dann wird er gedruckt, zugestellt und berechnet. Ist ein Testauftrag beim Briefdienst nicht mehr auffindbar (Postbox nach 7 Tagen geleert), setzt das Programm ihn auf „storniert“. |
| an | Live | Der Brief wird kostenpflichtig gedruckt und versendet. |

- **Bestätigungen:** Jeder Wechsel auf Testmodus oder Live verlangt in den Einstellungen eine ausdrückliche Bestätigung (Warnbox, Pflicht-Checkbox); die Domain lehnt den Wechsel ohne Bestätigung ab, auch über die Oberfläche hinaus. Ohne Bestätigung bleibt der bisherige Modus.
- **Zweiter Schalter „Mahnautomatik darf ohne Rückfrage per Post versenden“:** Nur wenn er an ist (zusätzlich zum Postversand), überträgt der Scheduler automatisch erzeugte Mahnungen selbst. Sonst erscheinen sie unter **Mahnwesen → „Post ausstehend“** und gehen erst nach deiner Bestätigung hinaus.
- Die Schalter, Zugangsdaten und das Budget lassen sich nur in der Oberfläche ändern, nicht per REST oder MCP.

### Einzelversand
Im Menü „Mehr“ der Rechnung bzw. bei einer Mahnung im Abschnitt Zahlung/Mahnwesen („Per Post senden“): Der Dialog zeigt Anschrift, Seitenzahl, Versandart, Modus und die **Kosten laut Preisabfrage** (sobald der Postversand eingeschaltet ist; der Briefdienst nennt nicht, ob der Preis netto oder brutto ist). Erst „Bestätigen“ löst den Versand aus. Zwischen Anzeige und Versand wird der Preis erneut geprüft; weicht er ab (oder hat sich das PDF geändert), wird nichts gesendet und der Dialog lädt das Angebot neu. Unvollständige Anschriften (Name, Straße, PLZ, Ort fehlen) und Belege über 50 MB werden vorab abgelehnt. Ein Beleg lässt sich nur einmal senden; ein erneuter Versand braucht eine ausdrückliche Wiederholung mit Kostenhinweis und ist nur nach abgeschlossenem Brief möglich, **nie** solange ein Auftrag des Belegs läuft oder unklar ist (dann erst „Manuell abschließen“).

### Testaufträge sperren den Echtversand
Weil ein Testauftrag in der Postbox manuell versendet werden kann, **sperrt ein aktiver Testauftrag den Live-Versand desselben Belegs** (auch bei „Wiederholen“). Erst den Testauftrag **stornieren**. Ist er nicht mehr stornierbar (siehe unten), bleibt die Sperre bestehen: Beim Wechsel von Test auf Live gleicht der Scheduler Testaufträge weiter ab (die Postbox wird nach 7 Tagen geleert, dann gilt der Auftrag als storniert); alternativ schließt du einen aktiven Testauftrag nach Ablauf der Stornofrist im Protokoll über „Als nicht versendet abschließen“ ab (mit Begründung). Ein **abgeschlossener** Testauftrag (Status „versendet“) sperrt den Live-Versand dauerhaft, weil der Brief tatsächlich gedruckt wurde.

### Storno, Abgleich, unklare Aufträge
- **Storno** ist nur binnen **15 Minuten** nach der Übertragung möglich und nur für Aufträge in der Warteschlange (Entwurf/wartet/angehalten), nicht für Trockenläufe und nicht, wenn der Brief schon fertig ist. Die Oberfläche fragt vor dem Storno nach.
- Der Scheduler-Job **postal** gleicht den Status jedes aktiven Auftrags (aller Modi, auch Testaufträge nach einem Moduswechsel) frühestens alle 15 Minuten mit dem Briefdienst ab (es gibt keinen Rückruf), verfolgt bei Einschreiben die Sendung bis zu 14 Tage und meldet Fehlschläge als Benachrichtigung „Postversand fehlgeschlagen“.
- **Unklarer Ausgang (UNKNOWN)** entsteht, wenn die Antwort des Briefdienstes ausblieb. Das Programm sendet dann **nie automatisch neu** (es gäbe sonst Doppelbriefe), sondern sucht den Auftrag über den eindeutigen Dateinamen in den Listen des Briefdienstes. Findet es ihn nach 60 Minuten nicht und konnte die Listen vollständig lesen, endet der Auftrag als „fehlgeschlagen“. Bleibt er unklar, schließt du ihn nach Prüfung im Konto des Briefdienstes **manuell ab**: „Manuell abschließen“ im Protokoll oder im Rechnungsverlauf, „versendet“ oder „nicht versendet“ mit Pflichtbegründung (mindestens 3 Zeichen). Bei „nicht versendet“ ist ein erneuter Versand wieder möglich.
- Hängende Aufträge, die nie übertragen wurden (Abbruch während der Vorbereitung), setzt der Scheduler nach 10 Minuten auf „fehlgeschlagen“.

### Protokoll, Kosten, Monatssummen
Das Versandprotokoll steht auf der Einstellungsseite (letzte 100 Aufträge) und je Beleg unter dem E-Mail-Verlauf. Es zeigt Datum, Beleg, Modus, Status, Seitenzahl, Preis (der berechnete, sonst der aus dem Angebot), Einschreiben bzw. Sendungsverfolgung, die Prüfsumme und die Ereignisse; der Auslöser (Nutzer, Automatik, API, MCP) steht im Auftrag. Der Trockenlauf-Eintrag trägt dieselbe SHA-256-Prüfsumme wie das Archiv-PDF. Die **Monatssummen** der letzten 12 Monate zeigen je Monat die Anzahl und Kosten der Live-Aufträge sowie die Anzahl der Test- und Trockenlauf-Aufträge getrennt.

### Versandart je Kunde und Kanal je Mahnstufe
- **Kunde → „Versandart für Mahnungen“:** E-Mail (Standard), Post oder E-Mail und Post.
- **Einstellungen → Mahnwesen → Mahnstufen → „Kanal“:** „Kundenvorgabe“ (Standard), E-Mail, Post oder E-Mail und Post. „**Ohne E-Mail-Adresse per Post**“ (Standard an) schickt Mahnungen für Kunden ohne E-Mail-Adresse per Post, **aber nur bei eingeschaltetem Postversand**; sonst bleibt das bisherige Verhalten (keine Mail, Meldung „Mahnung nicht versendet“).
- Die Mahnautomatik sendet zuerst die E-Mail, danach die Post. Fehlt jeder Weg (keine Adresse, kein Postfallback), meldet sie „Mahnung nicht versendet“, statt die Mahnung still zu überspringen. Probleme beim Postversand (z. B. unvollständige Anschrift) erscheinen als Fehler mit Meldung.

### „Post ausstehend“ und Sammelversand
`/mahnwesen#post` (nur bei eingeschaltetem Postversand sichtbar) listet automatisch erzeugte Mahnungen mit Postkanal, die auf Bestätigung warten (letzte 90 Tage, nur offene Rechnungen). „Vorschau“ zeigt je Mahnung Anschrift und Preis sowie die **Gesamtkosten**; erst die Bestätigung sendet, nacheinander mit Pause zwischen den Anfragen des Briefdienstes. Ein Sammelversand in der Rechnungsliste existiert nicht.

### Datenschutz
Beim Postversand werden Belegdaten (Anschrift, PDF) an den Briefdienst übertragen; dafür ist ein Auftragsverarbeitungsvertrag mit dem Anbieter nötig (COMPLIANCE.md § 21).

---

## 2b. Export und Import (CSV)

### Export
Auf den Listen Rechnungen, Dokumente (Angebote/Auftragsbestätigungen), Lieferscheine, Kunden und Produkte lädt der Link **CSV** die Liste mit dem **aktiven Filter** als Datei (`<liste>-<Datum>.csv`: Semikolon, deutsche Zahlen, UTF-8 mit BOM, öffnet in Excel und LibreOffice direkt). Höchstens 20.000 Zeilen; bei mehr Treffern Filter einschränken. **Formelschutz:** Textzellen, die mit `=`, `+`, `-` oder `@` beginnen, erhalten ein vorangestelltes `'`, damit die Tabellenkalkulation sie nicht als Formel ausführt.

### Import (`Kunden → Importieren`, `Produkte → Importieren`)
Es werden nur **neue** Datensätze angelegt; bestehende bleiben unberührt. Ablauf:
1. **Vorlage** herunterladen (Kopfzeile plus Beispielzeile) oder eine eigene Datei vorbereiten (UTF-8 oder Windows-1252, Trennzeichen `;` oder `,`, höchstens 2 MB und 2.000 Zeilen).
2. Datei wählen und **Vorschau prüfen**: Die Vorschau zeigt Zeilenzahl, Fehler je Zeile und Spalte (höchstens 200 angezeigt), ignorierte Spalten und die ersten Beispielzeilen.
3. Ist die Datei fehlerfrei, legt **Importieren** alle Zeilen an. Ein einziger Fehler verhindert den Import der ganzen Datei. Dieselbe Datei innerhalb von 24 Stunden erneut zu importieren fragt nach einer Bestätigung.

Spalten Kunden (Kopf, Pflicht, Format; Aliase wie `Strasse`, `Email` werden erkannt):

| Kopf | Pflicht | Format |
|---|---|---|
| Name | ja | Text |
| Straße | ja | Text |
| PLZ | ja | Text |
| Ort | ja | Text |
| Kundennummer | nein | leer = nächste Nummer aus dem Nummernkreis |
| Typ | nein | `Firma` (Standard) oder `Privat` |
| Ansprechpartner, Adresszusatz, Telefon, Registernummer | nein | Text |
| Land | nein | Ländercode, z. B. `DE` |
| E-Mail | nein | gültige Adresse |
| USt-IdNr., Leitweg-ID, Peppol-ID, Peppol-Schema | nein | wie im Kundenformular geprüft |
| Zahlungsziel (Tage) | nein | Ganzzahl 0–365 |

Spalten Produkte:

| Kopf | Pflicht | Format |
|---|---|---|
| Bezeichnung | ja | Text |
| Nettopreis | ja | Betrag, z. B. `95,00` oder `1.234,56`; als Kleinunternehmer der Endpreis |
| Preis ist Endpreis | nein | `ja` / `nein`; leer: `ja` bei Kleinunternehmern, sonst `nein` |
| Artikelnummer | nein | Text, je Organisation eindeutig |
| Beschreibung | nein | Text |
| Einheit | nein | Einheit wie in der App, z. B. `Std` |
| Steuersatz (%) | nein | 0–100, höchstens 2 Nachkommastellen, z. B. `19` oder `25,5`; muss freigegeben sein |
| Steuerkategorie | nein | `S` (Standard), bei den übrigen Kategorien 0 % |
| Differenzbesteuerung | nein | `ja` / `nein` |
| OSS-Kategorie | nein | wie im Produktformular |

Eine Kundennummer, die schon vergeben ist, oder ein Kunde mit gleicher E-Mail und gleichem Namen wird als Fehler gemeldet. Mehr Grenzen: [LIMITATIONEN.md](LIMITATIONEN.md).

## 2c. Belege und Eingangsrechnungen (`Belege`)

![Beleg prüfen und buchen: links das Dokument, rechts die Angaben](screenshots/beleg.png)

Hier legst du Rechnungen deiner Lieferanten und sonstige Belege (Quittung, Gutschrift, Eigenbeleg, Sonstiger Beleg) ab, liest sie und prüfst sie gegen EN 16931 und XRechnung. Gebucht und kontiert wird hier nur bei eingeschalteter Buchhaltung (Abschnitt 6j, „Belege kontieren, buchen und bezahlen“); die Anwendung ersetzt weder den Posteingang noch die Prüfung durch deinen Steuerberater.

### Rechnung ablegen

- **Per Oberfläche:** Dateien auf die Fläche im Menü „Belege“ ziehen oder per Auswahl hinzufügen (bis 20 Dateien je Vorgang, je Datei höchstens 15 MB). Ergebnis je Datei: angenommen, „bereits vorhanden“ (dieselbe Datei wurde schon abgelegt) oder abgelehnt mit Grund (z. B. ZIP-Datei, XML mit DTD, keine UTF-8-Kodierung, keine Rechnung).
- **Per REST oder MCP:** siehe [API.md](API.md#eingangsrechnungen) und [MCP.md](MCP.md#eingangsrechnungen). Dateien bis 15 MB (MCP: 2 MB).
- **Erkannt werden:** XML nach UBL oder CII (XRechnung, EN 16931), PDF mit eingebetteter XML (ZUGFeRD, Factur-X) und sonstige PDF oder Bilder (keine E-Rechnung). Ein PDF ohne eingebettete Rechnungsdaten ist eine „sonstige Rechnung“, keine E-Rechnung.
- Die Datei wird unverändert und unveränderlich abgelegt (SHA-256) und **nie gelöscht**. Auch eine fehlerhafte oder irrtümlich abgelegte Datei bleibt aufbewahrt.

### Beleg scannen (Handy)

Auf der Seite „Belege“ tippst du auf **„Beleg scannen“**. Es öffnet sich die Kamera des Handys (eine Kamera-Freigabe für den Browser ist nicht nötig), am Rechner die Dateiauswahl.

1. **Fotografieren:** Beleg flach auf einen dunklen Untergrund legen, alle vier Ecken sollen zu sehen sein.
2. **Zuschnitt prüfen:** Die Anwendung sucht den Rand des Papiers und zeigt vier Ecken. Passt eine nicht, ziehst du sie mit dem Finger; eine Lupe zeigt die Stelle. Am Rechner gehen auch die Pfeiltasten (mit Umschalttaste in größeren Schritten). Ist der Rand nicht sicher zu erkennen, steht das da und es gilt das ganze Foto. „Zuschnitt passt“ rückt die Seite gerade.
3. **Beleg prüfen:** „Farbe verbessert“ gleicht Schatten aus, „Schwarz-Weiß“ hilft bei blassen Kassenbons, „Original“ lässt Farben und Licht, wie sie sind. Dazu „Drehen“, „Zuschnitt“ und „Entfernen“. „Weitere Seite“ hängt eine Seite an (bis 20); Seiten lassen sich umsortieren.
4. **„Fertig, senden“** legt alle Seiten als **ein PDF** ab. Danach geht es mit **„Jetzt buchen“** (bei ausgeschalteter Buchhaltung „Beleg öffnen“) oder „Nächsten Beleg scannen“ weiter.

Den **Belegtyp** musst du nicht wählen: Ein Blatt im A4-Format oder mehrere Seiten gelten als Rechnung, sonst als Quittung/Kassenbon. „Belegtyp: … ändern“ klappt die Auswahl auf.

Gerechnet wird auf deinem Gerät, gesendet werden nur die fertigen Seiten; das ungeschnittene Foto wird nicht gespeichert. EXIF, Standort und Kameradaten werden nicht übernommen. Je Seite sind 4 MB, je Beleg 15 MB möglich, sonst meldet der Server „Aufnahme zu groß“. Das abgelegte PDF bleibt unverändert (SHA-256, nie gelöscht). **Der Scan ist eine Kopie:** Ob du das Papier wegwerfen darfst, regelt die Verfahrensdokumentation deines Betriebs (`Einstellungen → Prüfung → Verfahrensdokumentation`, Schritt „Papier und Scannen“); frag im Zweifel deine Steuerberatung.

**Auf den Startbildschirm legen:** Im Browser des Handys „Zum Startbildschirm“ bzw. „App installieren“ wählen. Unter Android führt langes Drücken auf das Symbol direkt zu „Beleg scannen“; iPhones kennen diesen Kurzbefehl nicht, dort kannst du die Adresse `/eingang?scan=1` als Lesezeichen ablegen.

### Belege der Reihe nach buchen

Bei eingeschalteter Buchhaltung steht nach dem Hochladen und über der Liste **„N Belege jetzt buchen“**. Es öffnet sich der älteste offene Beleg mit der Zeile „Beleg 2 von 7“. „**Buchen und nächster**“ bucht und öffnet gleich den nächsten Beleg, „Überspringen“ lässt einen Beleg offen, „Beenden“ geht zurück zur Liste. Nicht dabei sind gebuchte, abgelehnte und „Sonstige“ Belege, mögliche Dubletten und Belege, die vor dem Beginn der Buchführung eingegangen sind. In der Liste steht je Beleg der nächste Schritt (z. B. „Betrag eintragen“, „Prüfen und buchen“). Was die Anwendung erkannt hat, trägt dort die Marke „**Vorschlag**“, bis du es übernimmst.

### Mehrere Belege auf einmal

Hake Belege in der Liste an (höchstens 50 auf einmal); unten erscheint die Leiste. Danach steht je Beleg da, was geschehen ist oder warum er übersprungen wurde.
- **Sichere buchen:** bucht nur Belege, bei denen der Server nichts Auffälliges findet: alle Angaben eindeutig erkannt oder schon gespeichert, bekannter Lieferant, Kategorie wie bisher oder von dir gesetzt, keine mögliche Dublette, kein ungewöhnlicher Betrag, keine passende Bankzahlung. Alle anderen bleiben unverändert liegen.
- **Kategorie setzen:** speichert die Kategorie, bucht aber nicht. Gebuchte und aufgeteilte Belege bleiben, wie sie sind.
- **Als bezahlt markieren:** erfasst bei gebuchten Belegen eine Zahlung über den offenen Betrag, mit Datum und Konto (vorbelegt ist das Konto deiner letzten Zahlung). Vom Bankkonto bezahlte Belege ordnest du unter „Bank“ zu. Ohne Buchhaltung ist es nur ein Vermerk. An der Zeile macht „Als bezahlt“ dasselbe für einen Beleg.

Den Belegtyp änderst du später im Detail, solange der Beleg „Neu“ oder „Geprüft“ ist und kein E-Rechnungs-XML vorliegt; bei einer E-Rechnung ergibt er sich aus dem Typ der Datei.

### Vorschläge prüfen und speichern

Nach der Ablage liest die Anwendung die Kopfdaten **auf dem eigenen Server** aus der E-Rechnung, der Textebene eines PDF oder aus dem Foto (Texterkennung, dauert wenige Sekunden). Im Detail steht die Maske für Lieferant, USt-IdNr., Belegnummer, Datum, Fälligkeit, Netto, Steuer (je Satz bis zu fünf Zeilen), Brutto und IBAN. Ausgelesene Werte erscheinen **vorbelegt und markiert** („Vorschlag aus PDF-Text“, „Aus dem Foto gelesen, bitte prüfen“, „KI-Vorschlag“, „Vorschlag aus E-Rechnung“); die Marke verschwindet, sobald du das Feld änderst. Hinweise (z. B. „Summen passen nicht“) stehen darüber. Es wird nichts übernommen, bevor du speicherst oder buchst. Die Belegnummer ist nur bei Gutschriften und bei Rechnungen über 250 € (oder in fremder Währung) Pflicht; bei Quittungen und Kleinbetragsrechnungen (§ 33 UStDV) darf sie fehlen. „Text neu auslesen“ wiederholt den lokalen Lauf. Gibt es noch nicht gebuchte Belege ohne Betrag, steht über der Liste **„N Belege ohne Betrag neu auslesen“**: Der Lauf geht im Hintergrund, höchstens 50 Belege je Klick. Was du selbst eingetragen oder gebucht hast, bleibt unverändert.

Eine IBAN trägst du ein oder bestätigst sie mit „IBAN mit dem Beleg abgeglichen“. Eine als Vorschlag gelesene IBAN ist nie vorausgewählt; ohne Bestätigung gibt es keinen GiroCode. Fotos liest die Anwendung am besten, wenn der Beleg glatt liegt, das Bild ausfüllt und gleichmäßig beleuchtet ist. Bei Kassenbons sucht sie Händler, Datum, Summe und die Steuertabelle (A/B). Steht dort „Fotos kann dieser Server nicht lesen“, fehlt das Programm tesseract oder die Texterkennung ist abgeschaltet (`RECEIPT_OCR=off`).

### KI zum Auslesen einrichten (optional)

Standardmäßig ist die KI **aus**. Unter „Einstellungen → **Belege auslesen**“ trägst du Endpunkt (Basisadresse eines Dienstes im Chat-Completions-Format; die Anwendung ruft `<Basisadresse>/chat/completions` auf, z. B. `http://localhost:11434/v1`), Modell und ggf. Schlüssel ein; der Schlüssel wird verschlüsselt gespeichert und nie angezeigt. Dazu Tageslimit (Standard 50) und Seitenzahl je Beleg (Standard 3, höchstens 5).

1. **Server freigeben (Betreiber):** Der Server des Endpunkts muss in der Umgebung der Installation stehen: `EXTRACTION_HOSTS` für öffentliche Dienste (nur https), `EXTRACTION_LOCAL_HOSTS` für Server im eigenen Netz oder auf dem Rechner (`host` oder `host:port`, z. B. `localhost:11434`). Ohne Eintrag zeigt die Seite einen roten Hinweis und die Auslesung bleibt aus. `EXTRACTION_NETWORK=0` sperrt jeden Verbindungsaufbau.
2. **Testen:** „Verbindung testen“ sendet einen erfundenen Beispieltext (keine Daten aus deinen Belegen).
3. **Einschalten:** Erst nach erfolgreichem Test und mit der **Datenschutzbestätigung** (Belege werden an den Endpunkt übertragen; die Auftragsverarbeitung mit dessen Betreiber ist geklärt). Ändern von Endpunkt, Modell oder Schlüssel schaltet die Auslesung wieder aus.
4. **Nutzen:** Im Detail eines Belegs ohne E-Rechnung erscheint „Mit KI auslesen“ (mit Host und „Heute x von y“). Optional liest ein Schalter unvollständige Belege nach der Annahme automatisch. Das Ergebnis ist wie jeder Vorschlag markiert und wird nie automatisch übernommen; eine per KI gelesene IBAN steht als „unbestätigt“ da. Bei einer E-Rechnung gelten die Daten der Datei.

### Liste und Prüfstatus

Die Liste zeigt neueste zuerst Lieferant, Rechnungsnummer, Datum, Betrag, Art (z. B. „PDF mit CII · EN 16931“) und den Prüfstatus; das Suchfeld findet Lieferant, Rechnungsnummer, USt-IdNr. und Dateiname; die Reiter filtern nach Status:

| Status | Bedeutung |
|---|---|
| wird geprüft | Die Prüfung läuft oder wartet; der Status wechselt nach wenigen Sekunden (Seite neu laden). |
| gültig | Schema, EN 16931 und XRechnung ohne Befund. |
| gültig mit Hinweisen | Nur Warnungen. |
| fehlerhaft | Mindestens ein Fehler gegen Schema oder Regeln; die Befunde stehen in der Detailansicht. Die Datei bleibt abgelegt. |
| nicht geprüft | Die Prüfung war nicht möglich (Zeit, Speicher, Profil ohne Prüfregeln, Prüfer nicht verfügbar, mehr als 5.000 Positionen). Der Grund steht im Ergebnis; mit „Erneut prüfen“ lässt sich die Prüfung wiederholen. |
| keine vollständige E-Rechnung | Sonstige Rechnung (PDF/Bild ohne XML) oder ein Profil unterhalb von EN 16931 (MINIMUM, BASIC WL, ZUGFeRD 1.0); wird nur gekennzeichnet. |

„Gültig“ heißt: formal in Ordnung. Ob Leistung, Preise, Steuersatz, Lieferant und Bankverbindung stimmen, prüft die Anwendung nicht.

### Detailansicht und Druckansicht

- **Beleg auf der Seite:** Das PDF oder Foto steht links neben den Angaben, am Handy darüber; dort blendest du es mit „Beleg ausblenden“ aus. Bei einer reinen XML-Rechnung steht an dieser Stelle die Lesefassung. Zeigt dein Browser keine PDFs auf der Seite an (viele Handys), öffnet „In neuem Tab öffnen“ die Datei.
- **Aufbau:** Neben dem Beleg stehen oben Lieferant, Nummer, Datum, Betrag und Status, darunter die nächste Aufgabe (Angaben ergänzen, buchen), dann Bearbeitung und Zahlung. Lieferant, Belegtyp, Lesefassung, Prüfergebnis, Dateien, Notiz und Verlauf klappst du bei Bedarf auf. Warnungen (Dublette, geänderte IBAN, nicht bestandene Prüfung, Hinweise zur Datei) bleiben immer sichtbar. Mit ‹ und › oder Alt+Pfeil blätterst du durch die Belege.
- **Lesefassung:** Lieferant und Empfänger, Rechnungsdaten, Positionen, Steuern, Summen (mit rechnerischer Gegenprobe), Zahlungsangaben und Hinweise zur Datei. Eine Rechnung vom Typ 389 trägt den Hinweis, dass sie vom Kunden über deine Leistung ausgestellt wurde; MINIMUM-Profile sind gekennzeichnet. Texte aus der Datei erscheinen nur als Text. Maßgeblich bleibt die Originaldatei.
- **Prüfergebnis:** Befunde mit Regel, Stelle und Text, Prüfer und Version, Zeitpunkt. Jede Prüfung wird als eigene Zeile festgehalten; „Erneut prüfen“ (höchstens 10 je Minute) ergänzt eine weitere.
- **Dateien:** Originaldatei, Rechnungs-XML und eingebettete Anlagen als Download. Vor der Anzeige und vor jeder Ausgabe wird die Datei gegen ihre Prüfsumme geprüft.
- **Druckansicht:** eine druckbare Fassung der Lesefassung samt Prüfergebnis (Browser-Druck).

### Bearbeiten und freigeben

Jede Eingangsrechnung hat einen Bearbeitungsstatus: **Neu**, **Geprüft**, **Freigegeben**, **Bezahlt** oder **Abgelehnt**. Die Reiter der Liste filtern danach; „Fällig (7 Tage)“ zeigt offene Rechnungen, die bis heute plus 7 Tage fällig sind, überfällige mit dem Vermerk „überfällig“. Über der Liste wählst du zusätzlich den Prüfstatus.

- **Weiterschalten:** Neu → Geprüft → Freigegeben → Bezahlt. „Bezahlt“ ist nur ein **Merker** mit Zahltag (nicht in der Zukunft) und optionalem Vermerk. Die Anwendung bucht dabei nichts, führt keine Überweisung aus (eine Datei fürs Onlinebanking gibt es unter 6o) und verbindet die Rechnung nicht mit Zahlungen oder dem Bankabgleich.
- **Ablehnen und zurücksetzen** verlangen einen Grund (3 bis 500 Zeichen). Abgelehnt ist der Weg für irrtümlich oder doppelt abgelegte Rechnungen: Gelöscht wird nie, die Datei bleibt aufbewahrt. „Zurücksetzen“ führt einen Schritt zurück (aus „Abgelehnt“ nach „Neu“).
- Jede Änderung steht mit Zeitpunkt im **Änderungsprotokoll**; die Begründungen sind Teil davon.
- **Interne Notiz:** im Detail erfassbar, erscheint nie in Liste, Druckansicht, Exporten oder Mails. Im Änderungsprotokoll steht nur eine Prüfsumme mit der Länge.

### Lieferant zuordnen

Im Detail ordnest du die Rechnung einem vorhandenen **Kontakt** zu (Auswahl mit Suche; Vorschläge nach USt-IdNr., IBAN oder Name, auch aus früheren Zuordnungen) oder legst aus den Angaben der Rechnung einen neuen an. Fehlt etwas Pflichtiges (z. B. das Land), fragt das Formular nach; geraten wird nichts. Kunden und Lieferanten sind dieselben Kontakte: Ist der Lieferant schon als Kunde angelegt, ordne ihn zu, statt ihn doppelt anzulegen. Ein neu angelegter Kontakt bekommt die nächste Kundennummer. Die Zuordnung ist in „Neu“ und „Geprüft“ änderbar. Die Seite des Kontakts (`Kunden → <Kontakt>`) zeigt über „Eingangsbelege anzeigen“ nur seine Belege.

### Kopfdaten von Hand („Angaben zum Beleg“)

Liefert die Datei weder Rechnungsnummer noch Betrag (sonstige PDF oder Bilder, nicht auslesbare E-Rechnung), erfasst du Lieferant, USt-IdNr., Nummer, Datum, Brutto-, Netto- und Steuerbetrag, Währung, Fälligkeit und IBAN selbst (auch aus einem Vorschlag, siehe oben). Die Angaben sind als „von Hand erfasst“ gekennzeichnet. Liefert die Datei die Daten, bleibt sie maßgeblich und die Erfassung ist gesperrt.

### Zahlung prüfen

Das Detail zeigt Empfänger, IBAN, BIC und Verwendungszweck aus der Rechnung, die Fälligkeit und die Skontostufen (bis, Satz, Abzug, Zahlbetrag). Dazu:

- **GiroCode** (EPC-QR) für die Überweisung in Euro, bei Skonto je Stufe bis zum Fristtag zusätzlich. Kein GiroCode bei Fremdwährung, Lastschrift, Karte, Verrechnung mit Gutschrift oder ungültiger IBAN; der Grund steht dabei.
- **Warnung bei geänderter IBAN:** Weicht die IBAN von der letzten Rechnung desselben Lieferanten ab, erscheint eine deutliche Warnung mit der früheren IBAN; die neue Bankverbindung ist beim Lieferanten bestätigen zu lassen (bekanntes Betrugsmuster). Liegt keine frühere IBAN vor, steht ein Hinweis, dass kein Vergleich möglich ist.
- Die Anwendung veranlasst keine Zahlung. Du überweist selbst in deinem Online-Banking.

### Benachrichtigung zur Fälligkeit

Die Glocke meldet „Eingangsrechnung fällig“ ab 3 Tage vor der Fälligkeit und einmal bei Überfälligkeit (nur offene Rechnungen: Neu, Geprüft, Freigegeben). Die Meldung lässt sich unter Einstellungen → Benachrichtigungen abwählen; sie enthält keine Notiz.

### Übergabe an die Buchhaltung

Im Menü „Belege“ wählst du einen Zeitraum nach Eingangsdatum (höchstens 366 Tage) und lädst ein **ZIP** mit den Originalen (`belege/`, bei Hybrid-Rechnungen auch die XML), der Tabelle `eingangsrechnungen.csv` und einer Lies-mich-Datei. Abgelehnte Rechnungen sind nur auf Wunsch dabei. Das ZIP enthält keine internen Notizen und keine Zahlungsvermerke; Grenzen: 2.000 Dateien, 500 MB. Auch der **Prüferexport** (Einstellungen → Prüfung) enthält die Eingangsrechnungen mit Originalen im Ordner `eingang/`.

REST und MCP bieten dieselben Schritte: [API.md](API.md#eingangsrechnungen), [MCP.md](MCP.md#eingangsrechnungen).

### Rechnungen aus einem Postfach abrufen (optional)

Die Anwendung kann ein **eigens für Rechnungen eingerichtetes** Postfach per IMAP abrufen. Das ist standardmäßig ausgeschaltet. Verwende kein Postfach mit privater oder allgemeiner Post: Es werden zwar nur Anlagen gelesen, aber ungelesene Mails werden als gelesen markiert. Mails werden **nie gelöscht oder verschoben**.

1. **Einrichten:** Einstellungen → **Rechnungs-Postfach**. Trage Server, Port (993 mit TLS oder 143 mit STARTTLS), Benutzer, Passwort bzw. App-Passwort, Ordner (Standard INBOX), Abrufbeginn und Absender-Domains ein (eine je Zeile, dringend empfohlen). Postfächer, die nur eine OAuth-Anmeldung erlauben, funktionieren nicht. Das Passwort wird nie angezeigt und nie vorbefüllt; ändern sich Server, Port, Sicherheit oder Benutzer, wird das gespeicherte Passwort entfernt und muss neu eingegeben werden.
2. **Testen und einschalten:** „Verbindung testen“ geht nur zum gespeicherten Server. Erst nach einem erfolgreichen Test lässt sich „Einschalten“ wählen. Abgerufen wird im Takt des Schedulers (Standard alle 15 Minuten) oder sofort mit „Jetzt abrufen“. Die Verbindung nach außen läuft nur über Port 993 oder 143; Betreiberhinweise in [BETRIEB-VORLAGE.md](BETRIEB-VORLAGE.md).
3. **Sichten:** Anlagen (XML, PDF und Bilder) ungelesener Mails erscheinen unter Belege → **Postfach** in den Reitern „Zu sichten“, „Übernommen“, „Verworfen“ und „Übersprungen“ (mit Grund, z. B. Dateityp oder Größe, und doppelte Dateien; auch Mails, die zu groß oder nicht lesbar sind, stehen dort und lösen eine Benachrichtigung aus). Jede Zeile zeigt Absender-Domain, Betreff, Dateiname und eine Vorschau. Die Absender-Domain ist eine Angabe der Mail und nicht geprüft.
4. **Entscheiden:** „Übernehmen“ legt die Datei wie ein Upload als Beleg ab (unveränderlich, Prüfung, Herkunft sichtbar); bei Dateien ohne E-Rechnung wählst du den Belegtyp. Mehrere markierte Anlagen lassen sich gemeinsam übernehmen; die Sammel-Übernahme übernimmt Bildanlagen als Rechnung. Eingebettete Bilder (z. B. Logos in der Signatur) und sehr kleine Bilder werden übersprungen. „Verwerfen“ (mit Bestätigung und optionalem Grund) entfernt die Anlage aus der Sichtung; bis 30 Tage danach holt „Wiederherstellen“ sie zurück, später wird die Kopie entfernt (die Mail bleibt im Postfach). Alle Entscheidungen stehen im Änderungsprotokoll.
5. **Herkunft:** Eine übernommene Eingangsrechnung zeigt im Detail „per E-Mail empfangen am …, abgerufen am …, Absender-Domain …“ und den Kanal „Postfach“.

Ist die Sichtung voll (500 Anlagen oder 2 GB), pausiert der Abruf, bis Anlagen entschieden sind. Je Absender-Domain werden in 24 Stunden höchstens 50 neue Mails aufgenommen; weitere bleiben ungelesen und werden später abgerufen. Grenzen: [LIMITATIONEN.md](LIMITATIONEN.md#belege). Dieselben Schritte bieten REST und MCP ([API.md](API.md#rechnungs-postfach), [MCP.md](MCP.md#rechnungs-postfach)); Einrichtung und Abruf nur in der Oberfläche.

### Weitere Hinweise

- **Mögliche Dublette:** Dieselbe Rechnungsnummer desselben Lieferanten in einer anderen Datei wird angenommen und gekennzeichnet.
- **Prüfer abschalten oder fehlt:** Mit `INCOMING_VALIDATION=off` entfällt die Prüfung (Status „nicht geprüft“); Betriebshinweise in [BETRIEB-VORLAGE.md](BETRIEB-VORLAGE.md).
- Grenzen: [LIMITATIONEN.md](LIMITATIONEN.md#belege), rechtlicher Hintergrund: [COMPLIANCE.md](../COMPLIANCE.md) Abschnitt 4.

### Belege direkt beim Anbieter abrufen (`Einstellungen → Plugins`)

Plugins holen Rechnungen bei einem Anbieter ab und legen sie unter Belege ab (Kanal „Plugin“). Verkäufe aus deinem eigenen Shop gehören nicht hierher, sondern zu [Onlineshops](#6u-onlineshops-rechnungen--onlineshops). Jedes Plugin ist ab Werk **aus**. Gebucht oder bezahlt wird dabei nichts.

**Tesla Supercharger** (nur Ladevorgänge; Abos wie Premium-Konnektivität sind nicht enthalten):

1. **Voraussetzung:** Die Instanz ist unter einer https-Adresse aus dem Internet erreichbar und `APP_BASE_URL` ist gesetzt. Tesla ruft bei der Registrierung einmal einen öffentlichen Schlüssel unter `/.well-known/appspecific/com.tesla.3p.public-key.pem` ab.
2. **Anwendung anlegen:** Lege unter developer.tesla.com eine eigene Anwendung an. Die Werte für „Allowed Origin“ und „Allowed Redirect URI“ zeigt die Seite des Plugins an.
3. **Eintragen und registrieren:** Trage Client-ID und Client-Secret ein, speichere und klicke „Bei Tesla registrieren“ (einmalig).
4. **Verbinden:** „Mit Konto verbinden“ führt zur Anmeldung bei Tesla und zurück. Dein Tesla-Passwort sieht die Anwendung nie.
5. **Einschalten:** „Belege ab“ legt fest, ab welchem Tag abgerufen wird. Ohne Angabe beginnt der Abruf am Tag des Einschaltens. Der Abruf läuft danach alle sechs Stunden oder mit „Jetzt abrufen“, höchstens 20 Belege je Lauf.

**Cloudflare** (Belege aus dem Abrechnungsverlauf; bisher nur mit Attrappen getestet, siehe [LIMITATIONEN.md](LIMITATIONEN.md#belege)):

1. **Token anlegen:** Im Cloudflare-Dashboard unter „My Profile → API Tokens → Create Token → Custom token“. Setze als einzige Berechtigung „Account → Billing → Read“ und wähle nur das gewünschte Konto aus. Den Global API Key brauchst du nicht.
2. **Eintragen:** Trage das Token ein und speichere. Es wird verschlüsselt abgelegt und nie wieder angezeigt. Die Konto-ID kann leer bleiben, wenn das Token genau ein Konto sieht.
3. **Testen und einschalten:** „Verbindung testen“ liest den Abrechnungsverlauf, übernimmt aber nichts. Ob Cloudflare auch die PDF herausgibt, zeigt erst der Abruf. Danach „Einschalten“. Der Abruf läuft täglich oder mit „Jetzt abrufen“, höchstens 20 Belege je Lauf. Eine öffentliche Adresse der Instanz ist nicht nötig.
4. **Liste prüfen:** Rechnungsnummer, Text und Betrag aus dem Abrechnungsverlauf stehen nur in der Liste des Plugins, die Kopfdaten des Belegs liest die Anwendung wie sonst aus der PDF. Steht ein Eintrag auf „Fehlgeschlagen“, lade die PDF bei Cloudflare unter „Billing → Invoices and documents“ herunter und lade sie unter Belege hoch.
5. **Umsatzsteuer:** Weist ein Beleg keine Steuer aus, schlägt die Kontierung hier bewusst nichts vor, auch keine Vorsteuer. Ob § 13b UStG gilt, entscheidest du anhand des Belegs. Belege in USD lassen sich in der Buchhaltung nicht buchen.

„Trennen“ löscht auch das gespeicherte Token. Widerrufe es zusätzlich bei Cloudflare, wenn du es nicht mehr brauchst.

**Amazon (Browser-Erweiterung)** (normales Konto bei amazon.de, ohne Amazon Business):

1. **Vorher lesen:** Die Amazon-Nutzungsbedingungen erlauben keine Programme, die Daten automatisch auslesen. Die Erweiterung arbeitet deshalb nur auf deinen Klick und nur mit den angehakten Bestellungen. Ob du sie nutzt, entscheidest du.
2. **Installieren:** Lade die Erweiterung auf der Seite des Plugins herunter und entpacke sie. Öffne in Chrome `chrome://extensions`, schalte den Entwicklermodus ein und wähle „Entpackte Erweiterung laden“.
3. **Verbinden:** Erzeuge auf der Seite des Plugins einen Schlüssel und trage ihn mit der Adresse dieser Instanz in der Erweiterung ein. Der Schlüssel erlaubt nur das Einliefern von Belegen; gespeichert wird hier nur seine Prüfsumme.
4. **Übertragen:** Öffne bei Amazon „Meine Bestellungen“, klicke auf das Symbol der Erweiterung, hake die geschäftlichen Bestellungen an und klicke „Übertragen“. Für ältere Bestellungen blätterst du bei Amazon weiter und liest die Liste neu.
5. **Ohne Rechnung:** Hat ein Händler keine Rechnung hinterlegt, steht das an der Bestellung. Fordere sie dann bei ihm an; eine Bestellübersicht ist keine Rechnung.

Dein Amazon-Passwort und deine Anmeldung bleiben im Browser. Angenommene Belege lassen sich nicht löschen, nur ablehnen; hake private Bestellungen deshalb nicht an.

**DATEV Upload Mail** (Belege an die Kanzlei weiterleiten):

1. Richte in DATEV Unternehmen online die Upload-Mail-Adresse ein und trage dort die Absenderadresse aus Einstellungen → E-Mail als erlaubten Absender ein.
2. Trage die Adresse unter Einstellungen → Plugins → DATEV Upload Mail ein. Sie wird verschlüsselt gespeichert und nie wieder angezeigt.
3. Wähle, wann weitergeleitet wird (nach der Freigabe, nach der Prüfung oder sofort) und ob alle oder nur von Plugins abgerufene Belege gehen. Leitet schon ein anderes Programm Belege weiter, vermeidest du so doppelte.
4. Einschalten. Jeder Beleg geht einzeln und genau einmal hinaus; der Verlauf des Belegs und die Liste auf der Plugin-Seite zeigen den Versand.

Steht ein Beleg auf „Unklar“, hat der Mailserver den Empfang nicht bestätigt. Sieh dann in DATEV nach und lade ihn bei Bedarf selbst hoch; er wird nie automatisch ein zweites Mal gesendet.

Schlägt ein Beleg fünfmal fehl, versucht der automatische Abruf ihn nicht mehr; „Jetzt abrufen“ versucht ihn erneut. Grenzen: siehe `docs/LIMITATIONEN.md`.

## 2d. Konto verbinden (`Bank → Konto verbinden`)

Tippe den Namen deiner Bank, die Bankleitzahl oder deine IBAN ein. Die Seite zeigt dann den einfachsten Weg für genau diese Bank und führt dich Schritt für Schritt hindurch. Ist noch kein Konto da, steht der Assistent direkt auf der Seite **Bank**.

| Weg | Was du brauchst | Kosten | Danach |
|---|---|---|---|
| **Automatisch über open-banking.io** | Konto beim Dienst, Anmeldung bei deiner Bank | ab 3 € im Monat an den Dienst (Stand Januar 2027) | Umsätze kommen täglich von selbst |
| **PayPal** | PayPal-Geschäftskonto, Client ID und Secret | kostenlos | Zahlungen, Gebühren, Erstattungen und Abhebungen kommen täglich von selbst |
| **Direkt bei der Bank (FinTS)** | Produkt-ID, einmal beantragen (10 bis 15 Werktage), PIN und TAN | kostenlos | täglich von selbst, mit gespeicherter PIN |
| **Datei hochladen** | Online-Banking | kostenlos | jedes Mal von Hand |

- **open-banking.io:** Du legst dort ein Konto an, verbindest deine Bank und lädst die Datei `credentials.json` herunter. Diese Datei legst du im Assistenten ab. Das Programm prüft sie, zeigt die gefundenen Konten und holt die Umsätze. Der Dienst ist ein fremder Anbieter: Er sieht deine Umsätze, weil er sie bei der Bank abholt, und du schließt mit ihm einen eigenen Vertrag.
- **PayPal:** Im PayPal-Entwicklerbereich legst du eine App an, schaltest „Transaction search“ ein und kopierst Client ID und Secret. PayPal braucht danach bis zu neun Stunden, bis die Freigabe wirkt. Jede Zahlung kommt mit vollem Betrag, die Gebühr steht als eigener Umsatz daneben und wird als Bankgebühr vorgeschlagen, eine Abhebung aufs Bankkonto als Umbuchung. Zahlungen zu offenen Rechnungen werden wie bei jedem Konto vorgeschlagen. Hat dein Onlineshop oder dein Zahlungsanbieter eine PayPal-Zahlung schon eingetragen, erkennt das Programm den Umsatz und verbindet ihn damit. In der Liste steht dann „Schon eingetragen“, und eine zweite Zahlung entsteht nicht.
- **Zustand je Konto:** Oben auf der Seite **Bank** steht für jedes Konto eine Karte mit Name, Stand, letztem Abruf und dem Tag, bis zu dem die Freigabe gilt. Ein Klick auf die Karte zeigt nur dieses Konto. **Jetzt abrufen** holt neue Umsätze sofort.
- **Freigabe erneuern:** Banken lassen den Zugriff höchstens 180 Tage zu. Kurz vorher erinnert dich eine Benachrichtigung. Auf der Karte führt ein Knopf direkt zur Erneuerung.
- **Trennen** entfernt die Zugangsdaten. Alle Umsätze und das Protokoll bleiben.

Das Programm liest nur. Es sendet nie Überweisungen oder Lastschriften, und gebucht wird erst, wenn du zustimmst. Verbinden und trennen darf nur der Inhaber.

### Direkt bei der Bank mit FinTS (`Einstellungen → Kontoabruf`)

Ab Werk **aus**. Die Umsätze deiner **eigenen** Konten kommen per FinTS 3.0 (PIN/TAN) und liegen danach unter **Bank** (Herkunft „Kontoabruf“).

1. **Produkt-ID beantragen:** FinTS-Zugänge sind registrierten Produkten vorbehalten. Beantrage die Nummer kostenlos bei der Deutschen Kreditwirtschaft (fints.org → Hersteller → Produktregistrierung, Kategorie Web-Server, Bearbeitung etwa 10 bis 15 Werktage) und trage sie unter Einstellungen → Kontoabruf ein. Sie gehört zu deiner Installation und wird nicht weitergegeben. Ohne sie ist die Einrichtung gesperrt.
2. **Bankzugang einrichten:** Über den Assistenten sind Bankleitzahl und FinTS-Adresse schon ausgefüllt. Das Bankverzeichnis ist nicht amtlich: Klappt die Anmeldung nicht, vergleiche die Adresse mit den Hilfeseiten deiner Bank (nur `https`). Dann Anmeldename und gegebenenfalls Kunden-ID eintragen, PIN eingeben, TAN-Verfahren wählen und die Konten auswählen, die abgerufen werden sollen. Die PIN wird nie angezeigt. Ändern sich Bankleitzahl, Adresse oder Anmeldename, wird die gespeicherte PIN entfernt und der automatische Abruf ausgeschaltet. „Entfernen“ archiviert den Zugang (das Protokoll bleibt).
3. **PIN-Modus:** Standard ist „PIN je Abruf“: Die PIN wird bei jedem manuellen Abruf eingegeben, während einer offenen Freigabe höchstens 5 Minuten im Arbeitsspeicher gehalten und nie gespeichert; einen automatischen Abruf gibt es dann nicht. „PIN speichern“ legt sie verschlüsselt ab (Schlüssel aus `AUTH_SECRET`) und ist Voraussetzung für den täglichen Abruf; du bestätigst dabei, dass die PIN mit einer TAN auch Zahlungen in deinem Online-Banking erlaubt, dieses Programm aber nur Abfragen sendet. Wird `AUTH_SECRET` geändert, muss die PIN neu eingegeben werden.
4. **Freigabe:** Die Bank verlangt beim ersten Zugriff und spätestens alle 180 Tage eine starke Kundenauthentifizierung, darf aber auch früher fragen. Beim manuellen Abruf führt dich der Freigabe-Dialog: entweder Freigabe in der Banking-App (die Seite wartet) oder Eingabe einer TAN (Text oder Bild). chipTAN mit Flickercode wird nicht angeboten. Eine falsche TAN wird nicht automatisch wiederholt.
5. **Täglicher Abruf:** Mit gespeicherter PIN und Status „Bereit“ schaltest du „Täglich automatisch abrufen“ ein. Der Lauf holt die letzten Tage (höchstens 89) und wartet nie auf eine Freigabe. Verlangt die Bank eine, endet der Lauf mit einer Benachrichtigung „Kontoabruf braucht Ihre Freigabe“; ein manueller Abruf nimmt den täglichen Lauf wieder auf. Etwa 10 Tage vor Ablauf der 180 Tage erinnert eine Benachrichtigung („spätestens bis …“). Ein Hinweis erscheint, wenn Umsätze älter als 89 Tage fehlen: dann manuell mit Freigabe abrufen oder die Datei hochladen.
6. **Abgelehnte PIN:** Lehnt die Bank die Anmeldung ab, wird die PIN gelöscht und der automatische Abruf ausgeschaltet; dieselbe PIN wird nie erneut gesendet, damit die Bank den Zugang nicht sperrt. Prüfe die PIN; bei einer Sperre lässt du den Zugang zuerst bei der Bank entsperren und bestätigst das in der Anwendung. Auch bei einem unklaren Fehler beim Anmelden schaltet sich der automatische Abruf aus; erlaubt ist dann genau ein weiterer manueller Versuch nach ausdrücklicher Bestätigung.
7. **Protokoll:** Die letzten 50 Abrufe stehen mit Zeitraum, Ergebnis, neuen Umsätzen und Dubletten unter Einstellungen → Kontoabruf; der Link führt zum Import im Bankabgleich. Bank-Meldetexte, PIN und TAN werden nie gespeichert.

Der Abruf ersetzt nicht den Kontoauszug der Bank (siehe LIMITATIONEN). Status und Protokoll sind auch per REST und MCP lesbar; Einrichtung und Abruf gibt es nur in der Oberfläche.

## 3. Wichtige Begriffe

| Begriff | Bedeutung |
|---|---|
| **Entwurf** | Editier-/löschbar, keine Nummer. Hier passiert das Erfassen. |
| **Festgeschrieben** | Unveränderbar, Nummer vergeben. GoBD-konform. |
| **Storno** | Eine festgeschriebene Rechnung wird nicht gelöscht, sondern durch eine **Storno-Gutschrift** neutralisiert. Das Original bleibt erhalten. |
| **Nummernkreis** | Fortlaufende, einmalige Nummern. Verworfene Entwürfe verbrauchen **keine** Nummer. |
| **Abo** | Vorlage, aus der nach Plan Rechnungs-Entwürfe (oder direkt festgeschriebene Rechnungen) entstehen. Das Abo selbst ist kein Beleg. |
| **Verzugszins** | Zins ab Stufe 1 der Mahnung nach § 288 BGB (Basiszins + 5 Pp B2C / 9 Pp B2B), taggenau auf den offenen Betrag. |

---

## 4. E-Rechnung — was du wissen musst

- Seit **2025** musst du im B2B E-Rechnungen **empfangen** können (Ablage und Prüfung: „Belege“, Abschnitt 2c); **versenden** wird ab 2027/2028 Pflicht (Details + Quellen: [COMPLIANCE.md](../COMPLIANCE.md)).
- Der **XRechnung-XML-Teil ist führend** — das PDF ist nur die menschenlesbare Beilage.
- Die App validiert jede XRechnung gegen die EN-16931-Kernregeln, bevor sie ausgeliefert wird. Die vollständige amtliche Prüfung (KoSIT-Validator) läuft im CI.
- **ZUGFeRD/Factur-X** (PDF/A-3b mit eingebettetem XML) erzeugt die App selbst; jedes Rechnungs-PDF außer Entwürfen enthält die XML.

### Steuerschemata und Pflichthinweise

Im Beleg-Editor wählst du unter „Steuerschema" eine von **acht** Optionen — Details, Normen und Fixtures dazu stehen in [COMPLIANCE.md](../COMPLIANCE.md) § 1, 8 und 9:

| Auswahl im Editor | Bedeutung |
|---|---|
| Regelbesteuerung | Normalfall, 19 %/7 %. Kein Pflichthinweis. |
| Kleinunternehmer (§ 19) | Kein USt-Ausweis; Pflichthinweis wird eingefügt. Du trägst Endpreise ein, zum Beispiel 142,80 €. Genau dieser Betrag steht im Beleg, ohne Steuersatz und ohne „netto“ und „brutto“. Wechselst du später zur Regelbesteuerung, bleibt der Endpreis gleich (120,00 € netto plus 22,80 € USt). |
| Differenzbesteuerung (§ 25a) | Gebrauchtwaren/Kunst/Sammlerstücke; kein USt-Ausweis, Marge nicht sichtbar. |
| Reverse Charge (§ 13b) | Steuerschuld geht auf den Empfänger über; braucht dessen USt-IdNr. |
| Innergem. Lieferung (§ 6a) | Steuerfreie EU-Warenlieferung; braucht USt-IdNr. beider Seiten + Leistungsdatum/-zeitraum. |
| Innergem. Leistung (§ 3a Abs. 2) | Steuerschuld beim EU-Empfänger; braucht USt-IdNr. beider Seiten. |
| Ausfuhrlieferung (§ 6) | Steuerfreie **Warenlieferung** außerhalb der EU; Empfänger muss außerhalb der EU liegen. |
| Nicht steuerbar, Drittland-Leistung (§ 3a Abs. 2/4/5) | **Dienstleistungen** an Unternehmer im Drittland (§ 3a Abs. 2 UStG) oder an Privatkunden im Drittland, soweit elektronische Leistungen (§ 3a Abs. 5 S. 2 Nr. 3, z. B. Hosting) bzw. Katalogleistungen (§ 3a Abs. 4); sonstige B2C-Leistungen bleiben in Deutschland steuerbar (dann „Regelbesteuerung"). Nur für Empfänger außerhalb der EU: Leistungsort außerhalb Deutschlands, Kategorie O, 0 %, Pflichthinweis wird eingefügt. Alle Positionen müssen Kategorie O tragen; in der E-Rechnung entfallen USt-IdNr.-Angaben (EN 16931 BR-O-02). |

**Referenzen und Bedingungen im PDF:** Rechnungen nennen im Kopf die Bestellnummer des Kunden und die Leitweg-ID bzw. Käuferreferenz, Angebote, Auftragsbestätigungen und Proforma-Rechnungen „Gültig bis" und die Kundenreferenz. Darunter stehen Zahlungsbedingungen (abschaltbar unter „Einstellungen → Belege") und Lieferbedingungen; ein Positionsrabatt erscheint als eigene Zeile. Lieferscheine drucken das Feld „Hinweis / Notiz", nie die interne Notiz. Leere Felder ergeben keine Zeile.

**Land und Steuerhinweis im PDF:** Der Landesname des Kunden (deutsch, Großbuchstaben, z. B. „AUSTRALIEN" oder „DEUTSCHLAND") steht immer als letzte Anschriftszeile in Rechnung, Angebot, Lieferschein und Mahnung; das Land der eigenen Firma steht in der Absenderzeile und in der Fußzeile. Bei 0-%-Positionen druckt das PDF zusätzlich den Grund der Steuerfreiheit/Nichtsteuerbarkeit je Steuerkategorie, auch bei Regelbesteuerung.

**Pflichthinweis:** Sobald du ein Schema mit Pflichthinweis wählst, erscheint unter dem Feld „Hinweis / Notiz" der Text, der beim Festschreiben verlangt wird, sowie — falls der aktuelle Hinweistext nicht (mehr) passt — der Button **„Pflichthinweis einfügen"**, der ihn automatisch ergänzt. Die Prüfung ist wortgenau (kleine Abweichungen wie Groß-/Kleinschreibung oder mehrfache Leerzeichen sind egal, ein anderer Text nicht).

**Was zusätzlich das Festschreiben blockiert** (reine Hinweistexte genügen nicht mehr):

- **Innergem. Lieferung:** Leistungsdatum **oder** Leistungszeitraum muss gesetzt sein, **und** die USt-IdNr. des Kunden muss aus einem anderen EU-Land stammen (keine deutsche, keine Nicht-EU-USt-IdNr.).
- **Reverse Charge:** der Kunde braucht eine USt-IdNr.
- **Ausfuhrlieferung:** das Land des Kunden muss außerhalb der EU liegen.
- Bei allen Schemata mit Pflichthinweis (außer Regelbesteuerung) dürfen die Positionen keinen USt-Satz > 0 % haben.

**Den § 25a-Hinweistext austauschen:** Der voreingetragene Text „Gebrauchtgegenstände/Sonderregelung" passt für die meisten Fälle. Geht es stattdessen um Kunstgegenstände oder um Sammlungsstücke/Antiquitäten, überschreibst du das Feld „Hinweis / Notiz" von Hand mit „Kunstgegenstände/Sonderregelung" bzw. „Sammlungsstücke und Antiquitäten/Sonderregelung" — beide sind ebenso gültig (§ 14a Abs. 6 UStG).

**§ 14b-Hinweis (Aufbewahrungspflicht des Kunden):** Bei einer Rechnung über eine grundstücksbezogene Bauleistung an eine **Privatperson** setzt du zusätzlich den Schalter „Hinweis auf Aufbewahrungspflicht (§ 14b)" in den weiteren Optionen — die Software erkennt das nicht automatisch (keine Leistungsart-/Kundentyp-Erkennung). Der Hinweis erscheint dann im PDF sowie in XRechnung und ZUGFeRD.

---

## 5. Datensicherung & Betrieb

- **Backup**: Die SQLite-Datei `prisma/dev.db` (bzw. die PostgreSQL-Datenbank) regelmäßig sichern. Aufbewahrungsfrist beachten (siehe COMPLIANCE.md).
- **Mehrbenutzer/Internet**: Die App hat eine eingebaute Anmeldung mit Rechten je Person (siehe „Benutzer einladen" oben). Betreibe sie in Produktion **immer** hinter HTTPS mit gesetztem `AUTH_SECRET`. Siehe [SECURITY.md](../SECURITY.md).
- **PostgreSQL/Docker**: `docker compose up -d` mit dem fertigen Image `ghcr.io/c-sakel/open-invoice-germany` (siehe [INSTALLATION.md](INSTALLATION.md)).
- **API-Dokumentation im Container**: `/api/docs` (Swagger UI) und `GET /api/v1/openapi.json` lesen die committete Datei `openapi/openapi.json` zur Laufzeit relativ zu `process.cwd()`. Im Docker-Image legt das Next.js-Tracing sie im Standalone-Output ab; der Build bricht ab, wenn sie (oder eine andere zur Laufzeit gelesene Datei) dort fehlt.

### Prüfung & Export (`Einstellungen → Prüfung`)

![Seite „Prüfung“ mit den Kontrollen](screenshots/pruefung.png)

- **Auf einen Blick:** Die **Übersicht** sagt dir in einem Satz, ob etwas zu tun ist. Darunter steht alles Offene, ein Klick bringt dich hin. Grün ist in Ordnung, „Bitte ansehen“ hat Zeit, „Handeln“ solltest du bald erledigen. **Warum?** erklärt, was dahintersteckt.
- **Nummer fehlt:** Unter **Nummern** klickst du auf **Erklären** und schreibst einen Satz dazu, zum Beispiel „im alten Programm als Test geschrieben“. Die Erklärung bleibt dauerhaft stehen.
- **Kontrollberichte:** Zu Beginn jedes Monats hält das Programm den Stand fest. Klick auf **Gesehen**, gern mit einer Bemerkung. So kannst du später zeigen, dass du hingeschaut hast. Jeden Bericht gibt es als PDF und als Tabelle.
- **Aufbewahrung:** Hier siehst du, wie lange du was behalten musst. Läuft eine Prüfung oder ein Einspruch, klick beim Jahr auf **Frist läuft weiter**.
- **Probe der Rücksicherung:** Eine Sicherung hilft nur, wenn sie sich zurückspielen lässt. Lass das etwa alle sechs Monate ausprobieren und trag es mit **Probe eintragen** ein.
- **Monate von selbst abschließen:** Einschalten unter `Einstellungen → Buchhaltung → Monate abschließen`. Eine Woche vorher kommt ein Hinweis. Ist noch etwas offen, bleibt der Monat offen.
- **Verfahrensdokumentation:** Das Finanzamt fragt bei einer Prüfung, wie deine Buchhaltung läuft. Öffne den Reiter **Verfahrensdokumentation** und klick auf **Jetzt beginnen**. Zehn kurze Schritte, etwa zehn Minuten; jeder Schritt wird gespeichert, du kannst jederzeit aufhören und mit **Fortsetzen** weitermachen. Was als **Vorschlag** markiert ist, prüfst du kurz. Was du nicht weißt, lässt du mit **Weiß ich nicht** offen. Danach **Entwurf ansehen**, Namen eintragen und **freigeben**. Die Fassung liegt dann als PDF unveränderbar im Archiv. Ändert sich später etwas Wichtiges, zeigt die Seite, was, und du gibst eine neue Fassung frei. Schreib auf, wie es wirklich läuft, nicht, wie es sein sollte.
- **Änderungsprotokoll:** Der Reiter **Änderungsprotokoll** zeigt, wer wann was geändert hat, zum Beispiel „Preis, vorher 49,90 €, nachher 59,90 €“. Oben suchst du nach einer Belegnummer oder einem Namen und wählst Zeitraum, Person, Bereich oder Art. Mit einem Klick auf den Beleg kommst du direkt dorthin. **CSV** speichert die gefilterte Liste als Datei. Unter **Technische Ansicht** steht die gespeicherte Fassung mit den Prüfwerten; die braucht höchstens der Prüfer. Passwörter und Schlüssel stehen nie darin, nur „geändert“.
- **Änderungsprotokoll prüfen:** Das Programm prüft das Protokoll jede Woche von selbst; „Jetzt prüfen“ startet sofort. Es vergleicht dabei auch mit dem letzten Prüfstand, der außerhalb der Datenbank im Belegarchiv liegt. Bei einer Abweichung kommt eine Meldung, die sich nicht abschalten lässt.
- **Nach einer zurückgespielten Sicherung** meldet die Prüfung, dass die Datenbank älter ist als der letzte Prüfstand. Öffne `Einstellungen → Prüfung`, klicke auf „Jetzt prüfen“, gib eine Begründung ein und klicke auf „Rücksicherung bestätigen“. Das kann nur der Inhaber. Die Begründung steht danach dauerhaft im Änderungsprotokoll. Hast du nichts zurückgespielt, bestätige nichts und lass prüfen, wer Zugriff auf die Datenbank hatte.
- **Belegarchiv prüfen:** Jede Woche vergleicht das Programm alle archivierten Dateien mit ihrer Prüfsumme. Fehlt eine Datei oder wurde sie verändert, bekommst du eine Meldung. Hole sie dann aus der Sicherung zurück.
- **Zweites Archiv:** Unter `Einstellungen → Prüfung → Zweites Archiv` verbindest du einen S3-Speicher, in den jeder Beleg von selbst kopiert wird. Pflicht ist das nicht.
  1. Lege beim Anbieter einen neuen, privaten Bucket an und schalte dabei **Object Lock** ein. Nachträglich geht das meist nicht. Nimm einen Anbieter in der EU, möglichst nicht dort, wo dein Server steht, und schließe den Vertrag zur Auftragsverarbeitung.
  2. Erzeuge einen Zugangsschlüssel, am besten nur für diesen Bucket und ohne Recht zum Löschen.
  3. Trage alles ein und wähl den Schutz. **Streng** heißt: Bis zum Ende der Frist kann niemand löschen, auch du nicht. Zum Ausprobieren nimm **Mit Ausnahme**.
  4. Klick auf **Prüfen und verbinden**. Der Bestand wandert danach im Hintergrund mit, der Balken zeigt den Stand.

  Meldet das Programm eine fehlende oder veränderte Kopie, klick auf **Noch einmal kopieren**. Ist eine Datei auf dem Server verloren, hilft **Fehlende Dateien zurückholen**. Das zweite Archiv ersetzt die Datensicherung nicht, denn die Datenbank selbst liegt dort nicht.
- **Schutz der Datenbank:** Festgeschriebene Daten sind auch in der Datenbank gesperrt. Die Meldung „Schutz der Datenbank vor Änderungen unvollständig“ heißt, dass das Einrichten nicht geklappt hat. Starte das Programm neu; bleibt die Meldung, hilft das Serverprotokoll.
- **Paket für das Finanzamt:** Öffne `Einstellungen → Prüfung → Daten für die Prüfung`, wähl die Jahre und klick auf **Paket erstellen**. Der Balken zeigt, wie weit es ist; du kannst die Seite schließen. Danach **Herunterladen** und verschlüsselt übergeben. Fang mit `LIESMICH.txt` im Paket an. Schau vorher in `abstimmung.csv`: Zeilen mit **PRUEFEN** solltest du vor der Übergabe klären. Öffne die Tabellen nicht in Excel, um sie zu ändern. Für mehr als drei Jahre erstellst du mehrere Pakete.
- **Prüferzugang:** Auf derselben Seite **Prüferzugang einrichten**, E-Mail-Adresse, Jahre aus der Prüfungsanordnung und Ende eintragen, Link weitergeben. Wer prüft, sieht nur diese Jahre und kann nichts ändern. Der Zugang ist für einen Computer in deinem Betrieb gedacht. Unter **Was geöffnet wurde** siehst du, was angesehen wurde. Nach der Prüfung klickst du auf **Zugang beenden**.
- **Belegansicht:** festgeschriebene Rechnungen zeigen „Archiviert am …“; ab dann liefern PDF und XML immer exakt den archivierten Stand.
- **Datensicherung:** Vorlage und Restore-Test siehe [BETRIEB-VORLAGE.md](BETRIEB-VORLAGE.md); gesichert werden Datenbank, Anhänge, Belegarchiv und `.env`. Das Offsite-Ziel legt der Betreiber fest.
- **Speicherplatz:** Unter „Sicherung und Speicherplatz“ steht, wie viel auf dem Datenträger frei ist und wie viel davon Anhänge und Belegarchiv belegen (ohne Datenbank). Wird der Platz knapp, kommt eine Benachrichtigung mit denselben Zahlen und einem Rat. Belegt das Programm selbst nur wenig, sind es meist alte Docker-Images: `docker image prune` auf dem Server ausführen. Schwellen und weitere Hinweise: [BETRIEB-VORLAGE.md](BETRIEB-VORLAGE.md), Abschnitt „Speicherplatz“.

---

## 6. Briefpapier, Layouts, Nummernkreise, Druckoptionen & GiroCode

Unter **„Einstellungen"** findest du zusätzliche Seiten für das Erscheinungsbild und die Nummerierung deiner Belege; das Erscheinungsbild ist in die Reiter „Briefpapier" / „Layouts" / „Druckoptionen" unter `Einstellungen → Briefpapier` aufgeteilt.

### Briefpapier einrichten (Reiter „Briefpapier")
- **Logo hochladen**: PNG oder JPEG, max. **2 MB**. Wird je nach Layout oben rechts oder oben links auf jedem Beleg-PDF angezeigt.
- **Logogröße**: Schieberegler + Zahlenfeld „Breite im PDF (mm)", 10–140 mm. Die Höhe wird automatisch auf 35 mm begrenzt (und so, dass das Logo bei 45 mm von oben endet; bei großem oberen Rand wird es entsprechend kleiner) — ein breites/flaches Logo wird bis zu dieser Breite groß, ein hohes/schmales Logo wird schon vorher durch die Höhengrenze gebremst, damit es nicht in den Adressblock hineinläuft. **Ausnahme Layout „modern"**: dort ist das Logo zusätzlich auf die Höhe des Kopfbalkens begrenzt (≈ 15 mm) — ein breites Logo wirkt dort kleiner als in den übrigen Layouts, auch bei hoher eingestellter Breite.
- **Hintergrundbild** (optional): PNG oder JPEG, max. **5 MB**, ganzseitig hinter dem Beleginhalt — nur sichtbar, wenn „Hintergrund anzeigen" aktiv ist.
- **Primärfarbe**, **Ränder** (oben/rechts/unten/links, mm) und **Schriftgröße** (pt) bestimmen Optik.
- **Absenderzeile** (Rücksendeangabe, steht in allen Layouts als unterste Zeile über der Anschrift im Fensterfeld nach DIN 5008 Form B) und Fußzeile (automatisch aus den Stammdaten in vier Spalten, oder drei freie Textfelder links/mittig/rechts). Leere Felder werden automatisch gefüllt. Steht beides schon auf deinem Hintergrundbild, wähle **„Keine Absenderzeile erzeugen“** und **„Keine Fußzeile erzeugen“** (dieselben Schalter wie im Reiter „Druckoptionen“). Steuernummer und USt-IdNr. stehen ohne Fußzeile oben bei den Belegdaten. Bereits festgeschriebene Belege ändern sich nicht.
- **Vorschau**: Link auf der Seite öffnet eine Musterrechnung/-lieferschein mit dem aktuell gespeicherten Layout.
- Änderungen wirken sofort auf **alle** künftigen PDF-Abrufe, auch bei bereits festgeschriebenen Belegen (Nachdruck) — der rechtlich maßgebliche Beleginhalt (Zahlen, Positionen, Nummer) bleibt davon unberührt (siehe [COMPLIANCE.md](../COMPLIANCE.md) Abschnitt 6).

### Layouts (Reiter „Layouts")
Sieben fest vorgegebene PDF-Layouts (**standard**, **schlicht**, **klassik**, **modern**, **blau**, **schwarz**, **kompakt**) — je eine Vorschaukachel. Die Auswahl gilt **je Belegtyp** (Rechnung, Angebot, Auftragsbestätigung, Proforma, Gutschrift, Lieferschein, Mahnung) und zusätzlich als **Organisationsstandard** (Fallback für Belegtypen ohne eigene Zuordnung) — es ist also **kein** einziges Layout mehr org-weit fest, sondern eine Auflösungsreihenfolge: Beleg-Override (im Editor gesetzt) **>** Typ-Zuordnung **>** Organisationsstandard **>** „standard". Ein Kachel-Klick ändert zunächst nur eine lokale Vorschau; „Für <Typ> übernehmen" bzw. „Als Standard für alle" speichert die Auswahl erst explizit. Zusätzlich lässt sich auf einem einzelnen **Entwurf** im Editor unter „Weitere Optionen" ein abweichendes Layout nur für diesen einen Beleg wählen — beim Festschreiben wird diese Wahl eingefroren und ändert sich danach nicht mehr, auch wenn du später den Organisationsstandard/die Typ-Zuordnung änderst (Nachdrucke bleiben stabil).

### Layout-Designer (`Einstellungen → Briefpapier → Designer`)
Für eigene Layouts: Name vergeben, optional **„Aus Vorlage“** wählen (übernimmt eines der sieben festen Layouts; bei ungespeicherten Änderungen fragt der Designer vorher nach). Danach lassen sich die **Blöcke** hinter den fest stehenden Kopfblöcken (Absender, Empfänger, Belegdaten nach DIN 5008) — Betreff, Einleitungstext, Positionen, Summen, GiroCode (optional), Fußtext, Zahlungshinweise — per Maus oder Tastatur umsortieren; Betreff, Einleitungstext und Fußtext bestimmen nur die Stelle, vorhandener Text wird immer gedruckt (PDF = XML-Inhalt), **Spalten** der Positionstabelle ein-/ausblenden und in der Breite anpassen, **Schrift** (Liberation Sans, IBM Plex Sans, IBM Plex Serif, Source Serif 4, Inter), Größen, **Farben** und die Kopf-/Fußzone einstellen. Pflichtangaben (Absender, Empfänger, Belegdaten, Positionen, Summen, Zahlungshinweise; Spalten Beschreibung, Menge, Gesamt) lassen sich nicht abschalten. Ist die Fußzeile ausgeblendet oder auf „Eigener Text“ gestellt, erscheinen Steuernummer und USt-IdNr des Leistenden automatisch in den Belegdaten (§ 14 Abs. 4 Nr. 2 UStG). Ungespeicherte Änderungen schützt der Designer beim Verlassen der Seite mit einer Rückfrage. Rechts zeigt eine **Live-Vorschau** das PDF (Beleg­typ und Entwurf wählbar). **Speichern** erzeugt bei geänderter Konfiguration eine neue, unveränderliche **Version**; frühere Versionen stehen in der Versionsliste und lassen sich in der Vorschau ansehen. Die **Zuordnung je Belegtyp** erfolgt im Reiter „Layouts“ (Design als Auswahl neben den festen Layouts). Beim Festschreiben (bzw. bei Angebot/AB/Proforma beim ersten Verlassen des Entwurfs, beim Lieferschein bei Vergabe der Nummer, bei Mahnung bei der Erstellung) wird die aktuelle Version am Beleg eingefroren — spätere Änderungen am Design wirken nicht mehr auf diesen Beleg. Ein zugeordnetes Design lässt sich nicht archivieren. Die Empfängerschrift im Anschriftfenster beträgt mindestens 8 pt; Designs, in denen eine sechszeilige Anschrift nicht ins Fenster passt, werden abgelehnt. Grenzen: siehe [LIMITATIONEN.md](LIMITATIONEN.md).

### Nummernkreise (`Einstellungen → Nummernkreise`)
Tabelle mit **neun** Nummernkreisen: Angebote, Auftragsbestätigungen, Proforma-Rechnungen, Lieferscheine, Rechnungen, Gutschriften, Mahnungen sowie **Kundennummern** und **Artikelnummern**. Je Zeile editierbar:
- **Muster** — z. B. `RE-{YYYY}-{SEQ:5}` (Jahr + 5-stellig auf 0 aufgefüllt) oder `KD-{SEQ:5}` (ohne Jahr). Der Platzhalter `{SEQ}`/`{SEQ:n}` ist Pflicht.
- **Präfix**, **Nachkommastellen der laufenden Nummer** (Padding), **jahresabhängig zurücksetzen** (an/aus). Zum Jahreswechsel (00:00 Uhr Berliner Zeit) beginnt nur der Zähler neu; Muster, Präfix und Stellenzahl gelten weiter.
- **Nächste Nummer** — die App zeigt zur Kontrolle eine Vorschau der als Nächstes vergebenen Nummer.
- **Zurückdrehen ist gesperrt**: eine bereits vergebene Nummer kann nicht erneut ausgegeben werden (GoBD/§ 14 Abs. 4 Nr. 4 UStG für Rechnungen; bei den übrigen Nummernkreisen aus Nachvollziehbarkeitsgründen ebenso gesperrt). Jede Änderung wird protokolliert.
- Rechnungs-/Gutschriftnummern bleiben weiterhin **erst beim Festschreiben** vergeben; Angebots-/AB-/Lieferschein- sowie Kunden-/Artikelnummern **bei Erstellung** — siehe [COMPLIANCE.md](../COMPLIANCE.md) Abschnitt 6.

### Druckoptionen (Reiter „Druckoptionen")
Zehn globale Schalter für Beleg-PDFs: Fußzeile, Seitenzahlen, Falz-/Lochmarken (DIN 5008), Artikelnummer-/Beschreibungs-/Steuersatz-/Zeilensummen-Spalte, Absenderzeile, **GiroCode**. Auf einem einzelnen **Entwurf** (Rechnung/Angebot/Lieferschein) lässt sich im Editor unter „Weitere Optionen" gezielt von den globalen Werten abweichen — nur die tatsächlich angehakten Felder werden je Beleg überschrieben. Nach dem Festschreiben ist diese Beleg-Auswahl nicht mehr änderbar.

### GiroCode-Größe
Neben dem Schalter „GiroCode anzeigen" legt **„GiroCode-Größe (mm)"** unter **Einstellungen → Briefpapier → Druckoptionen** die Kantenlänge des QR-Codes fest — **15–40 mm**, Standard **22 mm**; unter 15 mm ist der Code in Banking-Apps nicht mehr zuverlässig scanbar. Wie die übrigen Druckoptionen lässt sich der Wert auf einem einzelnen **Entwurf** im Editor unter „Weitere Optionen" gezielt überschreiben; nach dem Festschreiben ist diese Beleg-Auswahl eingefroren und ändert sich nicht mehr rückwirkend.

### GiroCode-Voraussetzungen
Der GiroCode (QR-Code für „Scannen & Bezahlen" in Banking-Apps, Standard EPC069-12) erscheint auf einer Rechnung nur, wenn **alle** Punkte erfüllt sind:
- „GiroCode anzeigen" ist unter **Druckoptionen** aktiv,
- eine **IBAN** ist hinterlegt (Organisation oder Zahlungsmethode). Hat die gewählte Zahlungsmethode eine eigene IBAN, nennen PDF, GiroCode, E-Rechnung, Mahnung und der Platzhalter `{{payment.iban}}` dieses Konto; trage dort auch BIC und Bank ein, sonst fehlen sie auf dem Beleg,
- die Rechnungswährung ist **EUR**,
- es besteht noch ein **offener Betrag** (> 0 €),
- der Belegtyp ist zahlungsrelevant (reguläre Rechnung, Teil-/Abschlags-/Schlussrechnung, Korrektur — nicht Gutschrift).
Fehlt eine Voraussetzung, erscheint der Beleg einfach **ohne** GiroCode — kein Fehler, kein blockierter Druck.

---

## 6a. Kundenkomfort — Adressen, Ansprechpartner, Kundenfelder, Letztes Dokument übernehmen

Auf der Kunden-Detailseite (`Kunden → <Kunde>`) gibt es vier zusätzliche Reiter.

### Adressen (Reiter „Adressen")
Ein Kunde kann beliebig viele Adressen führen — jede vom Typ **Rechnung**, **Lieferung** oder **Sonstige**, mit optionalem Label (z. B. „Zweigstelle Nord"). Über „Als Standard setzen" legst du je Typ genau eine Standardadresse fest — diese wird bei einer neuen Rechnung/einem neuen Angebot automatisch vorbelegt (aber jederzeit im Formular überschreibbar). Löschen entfernt nur die Adresse selbst; bereits erstellte Belege behalten ihren eingefrorenen Adress-Snapshot unverändert.

### Ansprechpartner (Reiter „Ansprechpartner")
Analog zu Adressen, aber kundenweit ein Standard (nicht je Typ). Vorname/Nachname sind Pflicht, Rolle/Telefon/Mobil/E-Mail optional. Der Standard-Ansprechpartner erscheint als Vorbelegung in Beleg-Formularen und wird beim Anlegen als Snapshot eingefroren — spätere Änderungen am Ansprechpartner wirken nicht auf bereits erstellte Belege zurück. In PDF-Kopf-/Fußtexten, Zahlungsbedingungen und E-Mail-Vorlagen stehen die Platzhalter `{{contact.firstName}}`, `{{contact.lastName}}`, `{{contact.role}}`, `{{contact.email}}`, `{{contact.phone}}` zur Verfügung.

### Vorgaben (Reiter „Vorgaben")
Zehn kundenspezifische Vorgaben, die bei einer neuen Rechnung/einem neuen Angebot automatisch greifen, sofern das Formular das Feld nicht selbst befüllt (Priorität: **deine Eingabe > Kundenvorgabe > Zahlungsmethode/Einstellungen > Systemdefault**): Standardwährung, Standard-Rabatt (Promille), Rechnungs-/Angebots-E-Mail + CC (für den Versand), „E-Rechnung bevorzugt" (schaltet die Org-weite Vorbelegung nur ein, nie aus), Standard-Bestellreferenz (wird zu BT-13 in der E-Rechnung), Standard-Liefer-/Zahlungsbedingungstext, Sprache (aktuell nur gespeichert, siehe [LIMITATIONEN.md](LIMITATIONEN.md)). Das Formular ist ein **Vollersatz** — ein leer gelassenes Feld setzt eine vorher gespeicherte Vorgabe zurück.

### Kundenfelder (`Einstellungen → Kundenfelder` + Reiter „Kundenfelder" beim Kunden)
Unter „Einstellungen → Kundenfelder" definierst du organisationsweite, benutzerdefinierte Felder für Kunden: Schlüssel (nur Kleinbuchstaben/Ziffern/Unterstrich, muss mit einem Buchstaben beginnen), Anzeigename, Typ (**Text**, **Zahl**, **Datum**, **Ja/Nein**, **Auswahl** mit bis zu 50 Optionen), Pflichtfeld an/aus, Reihenfolge (per Hoch/Runter). Auf der Kunden-Detailseite trägst du im Reiter „Kundenfelder" die Werte je Kunde ein. Die Werte stehen in Texten/Mail-Vorlagen als `{{customField.<Schlüssel>}}` zur Verfügung. Löschst du eine Definition, bleiben bereits gespeicherte Werte im Hintergrund erhalten (siehe [LIMITATIONEN.md](LIMITATIONEN.md)) — legst du den gleichen Schlüssel erneut an, sind sie wieder sichtbar.

### Letztes Dokument übernehmen (§32)
Ist unter „Einstellungen → Belege" die Option **„Letztes Dokument als Vorlage anbieten"** aktiv, erscheint beim Anlegen einer neuen Rechnung/eines neuen Angebots/einer neuen AB für einen Kunden mit passendem Vorgängerbeleg ein Hinweis „**<Belegart> <Nummer> vom <Datum> übernehmen?**". Du wählst per Checkbox, was übernommen wird: **Positionen**, **Texte**, **Bedingungen** (Zahlungs-/Lieferbedingungen), **Preise** (nur zusammen mit Positionen wählbar — ohne Positionen gibt es nichts, dessen Preise übernommen werden könnten). „Übernehmen" befüllt das Formular sofort; „Dokument duplizieren" öffnet stattdessen den gefundenen Vorgängerbeleg zum regulären Duplizieren. Interne Notizen werden **nie** übernommen.

---

## 6b. Dashboard, Filter, Schnellaktionen, Benachrichtigungen & Abo-Bearbeiten

### Das bleibt dir (ganz oben auf der Startseite)
Die blaue Fläche zeigt, was von deinen Einnahmen nach den Ausgaben übrig ist, netto und für die letzten 3, 6 oder 12 Monate, dazu den Verlauf. Es sind dieselben geschätzten Zahlen wie in der Finanzübersicht. Der laufende Monat zählt mit, sobald es dort einen Betrag gibt.

### Das steht an
Darunter folgt eine kurze Liste: Anzahl, worum es geht und ein Knopf, der direkt dorthin führt. Es steht nur da, was wirklich zu tun ist, sonst „Alles erledigt“. Mit eingeschalteter Buchhaltung sind das: Belege buchen, Zahlungen zuordnen, zurückgegebene Zahlungen, fehlende Belege, Buchungen klären, überfällige Rechnungen, Rechnungsentwürfe, Anlagen aus dem Postfach, Kasse, Umsatzsteuer und regelmäßige Ausgaben, bei denen etwas fehlt. Ohne Buchhaltung: neue Belege prüfen, Zahlungseingänge zuordnen, Rechnungen und Postfach.

Mit eingeschalteter Buchhaltung zeigt danach eine Leiste mit zwölf Monaten, wie weit dein Buch ist: Haken = nichts mehr offen, Zahl = so viele Punkte fehlen noch. „Fertig“ heißt dort: Aus Sicht der Anwendung ist nichts mehr offen; ob alle Belege da sind, weißt nur du. Im Januar steht noch das alte Jahr da.

- **Umsatzsteuer:** jede abgelaufene Voranmeldung, die du noch nicht als übermittelt markiert hast, mit der ältesten Frist (Dauerfristverlängerung eingerechnet), dazu die Sondervorauszahlung. Ab 14 Tagen vor der Frist steht sie ganz oben, vorher am Ende.
- **OSS-Meldung:** nur wenn du den One-Stop-Shop eingestellt hast, auch ohne Buchhaltung: jedes abgelaufene Quartal, das du noch nicht als abgegeben markiert hast.
- **Kasse:** nur wenn du ein Kassenbuch benutzt und seit mehr als einem Tag weder etwas eingetragen noch gezählt hast, oder wenn der Bestand im Minus ist. Nach 30 Tagen ohne Eintrag gilt die Kasse als unbenutzt.

### Dashboard (Startseite nach Anmeldung)
Bist du angemeldet, zeigt die Startseite (`/`) statt der Marketingseite dein **Dashboard**: offene, fällige und überfällige Beträge, „fällig diese Woche", teilbezahlte Rechnungen, wie viele Rechnungen ein Mahnschreiben benötigen würden, ein Aging-Diagramm (0–7 / 8–30 / 31–60 / 61–90 / über 90 Tage überfällig), den **Nettoumsatz** im laufenden Monat, die letzten fünf Belege und die Anzahl offener Angebote. Das Aging auf dem Dashboard zählt den heutigen Fälligkeitstag bereits mit (Frühwarnung) — die Mahnübersicht unter `/mahnwesen` zählt erst ab dem Folgetag (Eskalationslogik); beide zeigen deshalb bei derselben Rechnung leicht unterschiedliche Buckets, siehe [LIMITATIONEN.md](LIMITATIONEN.md).

**Vier Diagramme, vier verschiedene Bemessungsgrundlagen — bewusst so benannt:**

- „Umsatz je Monat" (Balken, Dashboard) und „Umsatz je Monat" (Linie, Kundenseite) — **Nettoumsatz**, 12 Monate. Dieselbe Grundlage wie die Kachel „Nettoumsatz (laufender Monat)" auf dem Dashboard und „Nettoumsatz" auf der Kundenseite: nur Entwürfe (Status DRAFT) fehlen, ein storniertes Original bleibt mit vollem Betrag in seinem Ausstellungsmonat stehen, die Storno-Gutschrift mindert separat den Monat der Stornierung — über die Zeit gleicht sich das exakt aus (periodengerechte/accrual-Sicht). Gutschriften (auch frei angelegte, nicht nur Stornos) sind bereits mit ihrem negativen Betrag eingerechnet.
- „Top 5 Kunden" (waagerechte Balken, Dashboard) — dieselbe Nettoumsatz-Grundlage, nach Kunde gruppiert.
- **CSV-Export:** Die Karten „Umsatz je Monat", „Zahlungseingang und Rechnungsausgang", „Angebotsquote" und „Top 5 Kunden" auf dem Dashboard sowie „Umsatz je Monat" auf der Kundenseite (nur dieser Kunde) haben einen Link **CSV** (der Umsatz-Link liefert die Standardwährung; über REST/MCP liefert `revenue` ohne Filter je Währung eigene Zeilen). Die Datei öffnet in Excel direkt (UTF-8 mit BOM, Semikolon, Dezimalkomma). Monatsgrenzen der Auswertungen laufen in Berliner Zeit. Die öffentliche Angebotsseite erscheint in der Belegsprache des Angebots (Deutsch oder Englisch).
- „Rechnungsstatus (Anzahl)" (Ring, Dashboard) — zählt **Belege**, keinen Betrag (Offen/Überfällig/Bezahlt).
- „Überfällig nach Alter (offen, brutto)" (waagerechte Balken, Dashboard/Aging) — der **offene Bruttobetrag** je Alters-Bucket, nicht netto und nicht mit der Umsatzreihe zu verwechseln.

Jeder Wert erscheint beim Überfahren mit der Maus als Tooltip (Monat/Kunde + Betrag); unter jedem Diagramm steht dieselben Werte zusätzlich als für Screenreader zugängliche Tabelle (visuell ausgeblendet, aber im Code vorhanden) — die Diagramme sind damit ohne Maus und ohne Sehen bedienbar.

### Status-Tabs, Sofortfilter & Kopfkennzahlen (Rechnungen, Angebote/AB/Proforma, Lieferscheine, Abos)
Jede Listenseite (`/rechnungen`, `/dokumente`, `/lieferscheine`, `/abos`) zeigt oben **Status-Tabs** statt eines Status-Auswahlfelds: ein Klick auf einen Tab (z. B. „Überfällig") filtert sofort, die Zahl neben dem Tab-Namen zeigt, wie viele Belege dort stehen — bezogen auf die übrigen aktiven Filter, unabhängig vom gerade gewählten Tab. Bei Angeboten/Auftragsbestätigungen kommen zwei abgeleitete Tabs hinzu, „Berechnet" und „Teilweise berechnet" — sie zeigen den **Abrechnungsstand** (ob/wieviel bereits in Rechnung gestellt wurde), nicht den Beleg-Status selbst; sie bleiben auch bei sehr vielen Belegverknüpfungen vollständig (große Mengen kosten nur mehr Abfragen, siehe [LIMITATIONEN.md](LIMITATIONEN.md)). Die Status-Tabs überlappen sich bewusst dort, wo es die Statuslogik selbst tut — eine teilbezahlte, überfällige Rechnung erscheint unter „Teilbezahlt" **und** unter „Überfällig".

Die Filterleiste darunter filtert **ohne eigenen „Filtern"-Knopf**: ein Auswahlfeld oder Datum filtert sofort bei Auswahl, Text- und Betragsfelder nach kurzer Tipppause (rund 300 ms) — ganz ohne JavaScript funktioniert sie weiterhin über die Eingabetaste/das Absenden des Formulars, mit demselben Ergebnis (Betrag/Kunde eingeschlossen — die Umrechnung Euro→Cent bzw. Name→Kunde läuft serverseitig, nicht mehr nur im Browser). Verfügbare Filter (je nach Liste): Volltextsuche, Kunde (Namenseingabe — ohne exakten Treffer zählt die Eingabe als Volltextsuche), Belegtyp/-art, Zeitraum (von/bis), bei Rechnungen zusätzlich Betrag in Euro (von/bis), Zahlungsart und E-Rechnung ja/nein. Jeder Filter landet in der URL und lässt sich damit als Lesezeichen speichern oder teilen. Gutschriften findest du über `/rechnungen?type=CREDIT_NOTE` (kein eigener Menüpunkt).

Ein einfaches **Suchfeld** mit Knopf „Suchen“ haben Kunden, Produkte, Mahnwesen (Rechnungsnummer, Kunde), Belege, Postfach-Sichtung, Vorlagen (Name, Kunde), Bankabgleich (Name, IBAN, Verwendungszweck, Betrag wie `119,00`) und das Journal (Buchungstext, Kontonummer). Reiter und Seitenlinks behalten den Suchtext.

Darunter zeigen **Kopfkennzahlen** die Summe über die **gefilterte Menge** — nicht nur über die gerade angezeigte Seite der Liste: bei Rechnungen Anzahl, Brutto gesamt, Offen und Überfällig; bei Dokumenten Anzahl und Brutto gesamt; bei Lieferscheinen NUR die Anzahl (Lieferscheine sind kein Steuerbeleg und speichern keine Bruttosumme); Abos zeigen keine Kopfkennzahl. Umfasst die gefilterte Menge mehrere Währungen, wird die Summe mit dem Hinweis „gemischte Währungen" gezeigt statt sie stillschweigend zu addieren.

### Fälligkeit & Herkunft
Die Spalte „Fällig" der Rechnungsliste zeigt statt eines nackten Datums eine relative Angabe („in 5 Tagen", „seit 2 Tagen überfällig") — das genaue Datum steht als Tooltip beim Überfahren mit der Maus; bei Überfälligkeit ist der Text dieser Spalte rot. Wurde ein Beleg aus einem anderen erzeugt (z. B. Rechnung aus Angebot/AB, Lieferschein aus Angebot/AB/Rechnung, Rechnung aus einem Abo), zeigt ein kleiner Link unter der Belegnummer die **Herkunft** (z. B. „aus Angebot AN-2026-0007") — ein Klick führt direkt zum Ursprungsbeleg.

### Zeilen-Schnellaktionen
In jeder Zeile einer Liste öffnet das „⋯"-Menü die für **diesen** Beleg im aktuellen Status verfügbaren Aktionen (öffnen, bearbeiten, duplizieren, PDF, XRechnung, per E-Mail senden/erneut senden, Zahlung buchen, Zahlungserinnerung, nächste Mahnstufe, umwandeln, stornieren) — nicht verfügbare Aktionen erscheinen gar nicht erst, kein Rätselraten über deaktivierte Buttons. Zahlung und Versand lassen sich direkt aus der Liste heraus erledigen, ohne die Detailseite zu öffnen. Bei Angeboten/Auftragsbestätigungen bündelt „Umwandeln" alle möglichen Ziele — Auftragsbestätigung, Rechnung, Lieferschein — in einem Menüpunkt statt mehrerer einzelner Einträge; welche Ziele angeboten werden, hängt vom Status und (nur bei der Rechnungs-Erzeugung) vom Abrechnungsstand ab: eine bereits umgewandelte Vorlage bietet keine weitere Auftragsbestätigungs-/Rechnungs-Erzeugung mehr an, eine bereits voll abgerechnete Vorlage zusätzlich keine weitere Rechnungs-Erzeugung (§13-15 UStG) — ein Lieferschein lässt sich aus einem Angebot/einer AB weiterhin erzeugen, auch nach vollständiger Abrechnung (Liefern nach Rechnungsstellung ist der Normalfall).

### Notizen und Dateien am Kunden
Auf der Kundenseite: **„Notiz schreiben“** mit Datum und auf Wunsch „Erinnern am“; an diesem Tag meldet sich die Glocke. **„Datei hochladen“** legt PDF oder Bilder zum Kunden ab. Beides ist intern, steht auf keinem Beleg und lässt sich löschen. Gibt es offene Zeiten, steht darüber „Noch nicht berechnet“.
### Kundendetailseite
`Kunden → <Kunde>` zeigt jetzt zuerst eine Übersicht: offener Betrag, überfälliger Betrag, Nettoumsatz, letzte Aktivität, sowie Reiter für alle Rechnungen/Angebote/Lieferscheine/Abos dieses Kunden. Die bisherigen Stammdatenformulare (Adressen, Ansprechpartner, Vorgaben, Kundenfelder) findest du unverändert unter „Bearbeiten" auf dieser Seite.

**Zeitreihe, Ø Zahlungsdauer und Pünktlichkeitsanteil:** darunter zeigt
eine Liniengrafik den Netto-Umsatz dieses Kunden über die letzten 12 Monate. Zwei
zusätzliche Kacheln fassen sein Zahlungsverhalten zusammen: „Ø Tage bis zur
Zahlung" (Mittelwert zwischen Rechnungsdatum und der zuletzt erfassten Zahlung über
alle bezahlten Rechnungen dieses Kunden) und „Pünktlichkeit" (Anteil der bis zum
Fälligkeitstag beglichenen Rechnungen — der Fälligkeitstag selbst zählt noch als
pünktlich). Beide zeigen „—" statt eines Werts, wenn es (noch) keine bezahlte
Rechnung bzw. keine mit Fälligkeitsdatum gibt — siehe „Grafiken & Auswertungen" in
[LIMITATIONEN.md](LIMITATIONEN.md).

### Belegseite
Die Detailseite von Rechnung, Angebot/AB/Proforma und Lieferschein teilt sich einen gemeinsamen Rahmen: PDF mittig, Beleg-/Statuskarten rechts.

- **Primäraktion** (Kopfzeile, Rechnungen): statt bis zu fünf gleichwertigen Knöpfen zeigt die Kopfzeile genau **einen** hervorgehobenen Knopf je Status — Entwurf → „Festschreiben", offen → „Als bezahlt markieren" (öffnet den vorbelegten Zahlungsdialog), bezahlt/storniert → „Neue Rechnung". „Neue Rechnung" steht daneben immer als zweiter, unauffälliger Link zur Verfügung, außer er ist bereits die Primäraktion. Bei Angebot/AB/Proforma und Lieferschein zeigt die Kopfzeile stattdessen wie bisher den jeweils ersten verfügbaren Statusübergang (z. B. „Annehmen"); die restlichen Übergänge sowie „Umwandeln" (Auftragsbestätigung/Rechnung/Lieferschein) stehen im „Mehr"-Menü. Der unauffällige Link „Neue Rechnung" (mit vorbelegtem Kunden) steht auf **jeder** Belegseite in der Kopfzeile — auch auf Angebot/AB/Proforma und Lieferschein, nicht nur auf der Rechnungsseite selbst.
- **Zahlungsdialog** (`#zahlung`, nur Rechnungen): „Zahlung erfassen"/„Als bezahlt markieren" öffnen denselben Dialog — vorbelegt mit dem offenen Betrag, dem heutigen Datum und der Standardzahlungsmethode. Gebucht wird **nie** automatisch, erst mit Klick auf „Buchen" im Formular. Ein Link auf `#zahlung` (z. B. aus dem Mahnwesen oder einer Liste) öffnet den Dialog direkt beim Laden der Seite; das ✕ oder Escape schließen ihn wieder, ein erneuter Klick auf denselben Link öffnet ihn erneut.

### Zeitstrahl (Rechnungs-/Angebots-/Lieferschein-Detailseite)
Jede Belegdetailseite zeigt unter „Zeitstrahl" eine chronologische Historie: Anlage, Änderungen, Festschreibung, Versand, Zahlungen, Mahnungen, Statuswechsel, Duplizierung, Umwandlung — alles an einem Ort statt über mehrere Karten verstreut. Für Belege, die vor Einführung des Zeitstrahls angelegt wurden, fehlen entsprechend frühere Ereignisse, siehe [LIMITATIONEN.md](LIMITATIONEN.md).

### OSS-Schwelle für EU-Privatkunden
Verkaufst du an Privatkunden in anderen EU-Ländern (Rechnung ohne USt-IdNr.), summiert die Software deren Nettoumsätze je Kalenderjahr und vergleicht sie mit der EU-weiten Bagatellgrenze von **10.000 €** (§ 3c Abs. 4 UStG). Auf dem **Dashboard** erscheint dazu die Karte „EU-Fernverkäufe / OSS-Schwelle“ mit Fortschrittsbalken, Stand des Jahres und des Vorjahrs sowie den Ländern — sie ist nur sichtbar, wenn es solche Umsätze gibt. Ab der Warnschwelle (Standard 80 %) und beim Überschreiten kommt eine **Benachrichtigung** (Glocke, Typ „OSS-Schwelle“, unter „Einstellungen → Benachrichtigungen“ abschaltbar).
- **Zählweise** (`Einstellungen → Belege`, Abschnitt „EU-Fernverkäufe (OSS-Schwelle)“): „Alle EU-Privatkunden-Umsätze“ (Standard, vorsichtig) oder „Nur Positionen mit OSS-Kategorie“. Dazu die **Warnung ab (%)** (1–99). Hinweis zu „Nur Positionen mit OSS-Kategorie“: Anteils-Teilrechnungen zählen dort nie, Abschläge erst mit der Schlussrechnung und Belege, die vor Einführung der OSS-Kategorie (November 2026) angelegt wurden, gar nicht — für das Einführungsjahr und das Vorjahr gilt die vorsichtige Standard-Zählweise.
- **OSS-Kategorie** am Produkt (`Produkte`): Keine, Fernverkauf von Waren oder Elektronische Dienstleistung. Neue Produkte haben „Keine“; Positionen übernehmen die Kategorie beim Anlegen aus dem Produkt.
- Gutschriften und Stornos mindern die Summe; Fremdwährungsbelege zählen mit ihrem eingefrorenen EUR-Betrag. Fehlt ein EUR-Betrag (Altbeleg), nennt die Karte die Anzahl der nicht gezählten Belege.
- Die Karte ist eine Orientierung, keine steuerliche Beratung; bist du beim One-Stop-Shop angemeldet, warnt sie nicht mehr und führt zur [OSS-Meldung](#oss-meldung-steuern--oss-meldung). Grenzen: [LIMITATIONEN.md](LIMITATIONEN.md), Rechtsgrundlage: COMPLIANCE.md § 10.

### Umsatzgrenzen der Kleinunternehmerregelung (§ 19 UStG)
Wendest du die Kleinunternehmerregelung an (Standard-Steuerschema „Kleinunternehmer“ oder Belege mit diesem Schema im Jahr), zeigt das **Dashboard** die Karte „Kleinunternehmerregelung (§ 19 UStG)“: vereinnahmter und berechneter Netto-Umsatz des Jahres und des Vorjahres gegen 25.000 € und 100.000 €. Maßgeblich ist der **vereinnahmte** Umsatz; der berechnete dient nur als Vorwarnung.
- **Einstellungen** (`Einstellungen → Belege`, Abschnitt „Kleinunternehmerregelung (§ 19 UStG)“): Warnung ab (% der Grenze, Standard 80), Jahr der Aufnahme der Tätigkeit (dann gilt im laufenden Jahr die Grenze von 25.000 €) und der **Umsatz außerhalb des Programms** je Jahr (z. B. Vorjahr vor der Einführung oder Barverkäufe).
- **Benachrichtigung** einmal je Jahr und Stufe; beim **Festschreiben** einer Kleinunternehmer-Rechnung erscheint ein Hinweis, wenn die Grenze überschritten ist. Das Steuerschema wird nie automatisch umgestellt.
- Hilfsumsätze und Anlagevermögen erkennt das Programm nicht; die Auswertung ist eine Orientierung, keine steuerliche Beratung (Grenzen: [LIMITATIONEN.md](LIMITATIONEN.md), Rechtsgrundlage: COMPLIANCE.md § 3).

### Kleinbetrag, Ausstellfrist und Verzugshinweis
- **Kleinbetragsrechnung (§ 33 UStDV):** Rechnungen bis 250,00 € brutto tragen im Editor und in der Belegansicht das Kennzeichen „Kleinbetragsrechnung“. Es ist nur eine Kennzeichnung; die Pflichtangaben bleiben unverändert.
- **Ausstellfrist (§ 14a UStG):** Bei ig. Lieferung und ig. Leistung zeigt der Entwurf „Ausstellfrist: bis TT.MM.JJJJ“ (15. Tag des Monats nach der Leistung); nach Fristablauf wird die Angabe rot, und beim Festschreiben erscheint ein Hinweis. Festgeschrieben wird trotzdem.
- **Verzugshinweis für Verbraucher (§ 286 Abs. 3 BGB):** `Einstellungen → Belege`, Abschnitt „Rechnungen an Verbraucher“, Schalter „Verzugshinweis auf Rechnungen an Verbraucher drucken“ (Standard aus). Eingeschaltet gilt er für neue Rechnungen an Kunden vom Typ Verbraucher; im Editor lässt er sich je Rechnung an- oder ausschalten. Er steht im PDF bei den Zahlungsbedingungen und im XML in BT-20. Beim Festschreiben wird die Wahl eingefroren; bereits festgeschriebene Rechnungen, Gutschriften und Stornos bleiben unverändert.

### Benachrichtigungen (Glocke oben rechts, `/benachrichtigungen`)
Die Glocke im Kopfbereich zeigt die Anzahl ungelesener Benachrichtigungen und eine Kurzliste; „**Alle anzeigen**" führt zur vollständigen Liste. Benachrichtigt wirst du u. a. bei: Rechnung heute fällig, Rechnung überfällig, nächste Mahnstufe erreicht, Angebot läuft bald ab, E-Mail nicht zustellbar, wiederkehrende Rechnung fehlgeschlagen, Abo-Rechnung nicht versendet, Hintergrundaufgabe fehlgeschlagen, Webhook endgültig nicht zugestellt, ungültige E-Rechnung, OSS-Schwelle erreicht, Aktion nach Zahlungseingang ausgelöst oder fehlgeschlagen, Online-Zahlung zu prüfen (Überzahlung, Testzahlung, nicht gebucht), regelmäßige Ausgabe fehlt, Erinnerung an eine Kündigungsfrist, Bestellung aus dem Onlineshop zu prüfen, Abruf eines Onlineshops gestört. Unter „**Einstellungen → Benachrichtigungen**" schaltest du jeden dieser Typen einzeln an/aus (nicht abwählbar sind die Pflicht-Alarme, darunter „Abo-Rechnung nicht versendet“ und „Hintergrundaufgabe fehlgeschlagen“) und aktivierst optional einen **täglichen E-Mail-Digest** (eine Sammel-E-Mail statt einzelner Benachrichtigungen). Erzeugt werden Benachrichtigungen von einem dritten Scheduler-Job (`notifications`, nach `recurring`/`dunning`) — läuft automatisch mit dem eingebauten Scheduler/Cron aus Schritt 8, kein separater Aufruf nötig. Die **Alarm-Mail** (Standard an, abschaltbar unter „Einstellungen → Benachrichtigungen“) meldet Pflicht-Alarme und Zustellstörungen sofort an die Firmenadresse, höchstens einmal je Stunde; sie nennt nur die Art der Meldung, die Anzahl und einen Link, nie Kunden- oder Belegdaten. Fällt der Job `notifications` selbst aus (oder SMTP bzw. die Datenbank insgesamt), gibt es keine Mail, dann bleibt nur die Meldung in der App.

### Aktionen nach Zahlungseingang (`Einstellungen → Nach Zahlungseingang`)

Eine Regel führt nach einer erfassten Zahlung feste Aktionen aus. Es gibt keine Skripte; die Aktionsarten sind abschließend. Die Zahlungsbestätigung läuft immer als letzter Schritt: Tag, Benachrichtigung, Webhook und Abo-Fortsetzung hängen nie vom Mailversand ab.

- **Auslöser:** „Vollständig bezahlt" (Rechnung wird PAID) oder „Teilzahlung" (Rechnung bleibt offen, wird PARTIALLY_PAID). Eine Skonto-Folgezahlung löst nichts zusätzlich aus.
- **Quellen:** optional eine Auswahl aus manuell, REST-Schnittstelle, MCP, Bankabgleich, Online (Mollie), Online (Stripe); ohne Auswahl gelten alle. Maßgeblich ist, wie die Zahlung gebucht wurde.
- **Rechnungs-Tag (optional):** die Regel greift nur, wenn die Rechnung dieses Tag trägt.
- **Wartezeit:** 0 bis 1440 Minuten (Voreinstellung 5). Die Aktionen laufen frühestens nach Ablauf, tatsächlich beim nächsten Lauf des eingebauten Schedulers (Job „payment-rules"). Eine Gegenbuchung oder ein Storno innerhalb der Wartezeit überspringt den Lauf („Zahlung gegengebucht", „Rechnung storniert"); ebenso werden noch nicht ausgeführte Läufe einer deaktivierten oder archivierten Regel übersprungen („Regel deaktiviert").
- **Aktionen** (höchstens 5 je Regel, jede Art einmal): Zahlungsbestätigung per E-Mail an den Kunden, Tag an die Rechnung setzen, interne Benachrichtigung (Glocke), Webhook `payment_rule.triggered` senden, pausierte Abos der Rechnung fortsetzen.
- **Zahlungsbestätigung:** nutzt eine E-Mail-Vorlage vom Typ „Zahlungsbestätigung" (`Einstellungen → Vorlagen`), ohne Vorlage einen eingebauten Text (de/en). Zusätzliche Platzhalter: `{{paymentReceived.amount}}`, `{{paymentReceived.date}}`, `{{paymentReceived.openAmount}}`, `{{paymentReceived.method}}`. Kein PDF-Anhang. Die Mail zählt nicht als Rechnungsversand: Versandstatus und Versandprotokoll der Rechnung bleiben unverändert; das Protokoll hängt an der Zahlung (E-Mail-Protokoll, Typ Zahlungsbestätigung). Höchstens 5 Bestätigungen je Kunde und 100 je Firma und Stunde; darüber wird der Lauf verschoben, nicht verworfen.
- **Abos fortsetzen:** pausierte Abos der Rechnung (bei einer Sammelrechnung alle beteiligten Abos) werden wieder aktiv. „Verpasste Zeiträume überspringen" rückt den nächsten Termin hinter die versäumten Zeiträume (nie in die Vergangenheit); „Rückstand nachberechnen" lässt den vorhandenen Termin stehen, sodass der Rückstand abgerechnet wird. Endet das Abo im übersprungenen Zeitraum, bleibt es pausiert und der Schritt gilt als übersprungen. Es werden alle pausierten Abos fortgesetzt, auch ein von Hand pausiertes. Hat das Abo noch eine weitere offene Rechnung, bleibt es pausiert und der Schritt gilt als übersprungen („Weitere offene Rechnung des Abos"). Wird diese weitere Rechnung später storniert statt bezahlt, setzt das kein Abo fort; dann von Hand fortsetzen.
- **Trockenlauf:** „Trockenlauf" wählt eine Rechnung und zeigt, welche Regeln und Schritte greifen würden, inklusive Mailvorschau. Es wird nichts geschrieben und nichts versendet.
- **Protokoll und Wiederholen:** Jeder Lauf mit Status, Schritten und Fehler steht unter „Protokoll (letzte 50 Läufe)" und in der Belegansicht der Rechnung. Fehlgeschlagene Läufe werden automatisch bis zu 5-mal mit wachsendem Abstand wiederholt und lassen sich von Hand wiederholen. Die Fehlertexte sind feste Hinweise; Details stehen im Server-Protokoll.
- **Schutz:** Aktionen buchen nie Zahlungen und lösen keine Regeln aus; je Regel und Zahlung gibt es höchstens einen Lauf, je Regel und Rechnung höchstens 20 Läufe. Bereits ausgeführte Schritte werden durch eine spätere Gegenbuchung oder ein Storno nicht zurückgenommen. Eine Verrechnung mit einer Gutschrift löst keine Regel aus.
- **Ohne Mail-Einstellungen:** Der Mail-Schritt gilt als übersprungen („Keine Mail-Einstellungen hinterlegt“); die übrigen Schritte laufen trotzdem.
- **Mail-Sicherheit:** Eine Bestätigung wird höchstens einmal gesendet. Bleibt das Ergebnis des Versands unklar, steht „Versand unklar – E-Mail-Protokoll prüfen"; es folgt kein automatischer zweiter Versuch.

### Abrechnung nach Verbrauch
Im Abo-Editor wählst du je Position die **Abrechnung**: „fest“ (jeder Lauf nimmt die gespeicherte Menge) oder „nach Verbrauch“. Bei „nach Verbrauch“ entfällt die Menge; stattdessen gibst du einen **Einheitentext** an (z. B. „Aufrufe“; er dient nur der Anzeige im Abo, auf der Rechnung erscheint die gewählte Einheit, in der E-Rechnung als UN/ECE-Code) und den Einzelpreis, auch mit Sub-Cent-Anteil (z. B. `0,002`). Ein Abo braucht weiterhin mindestens eine Position.

- **Verbrauch erfassen:** Auf der Abo-Seite im Abschnitt „Verbrauch“ wählst du die Position, das Datum (Standard: heute, nicht in der Zukunft), die Menge (bis zu 3 Nachkommastellen; `10.000` mit einem Punkt wird als mehrdeutig abgelehnt, schreibe `10000`) und optional eine Notiz. Die Tabelle zeigt Sätze als offen, abgerechnet (mit Link zur Rechnung) oder storniert und je Position die offene Summe. Per REST und MCP geht dasselbe; mit einer `externalId` ist die Erfassung wiederholbar (derselbe Satz wird nicht doppelt angelegt).
- **Verbrauch stornieren:** Offene Sätze lassen sich mit Pflichtgrund stornieren; der Satz bleibt sichtbar. Abgerechnete Sätze sind nicht änderbar. Storniert man die daraus erzeugte Rechnung, bleibt der Verbrauch abgerechnet (Korrektur: neuer Verbrauch oder Gutschrift).
- **Was der Lauf macht:** Der Stichtag gehört vollständig zur endenden Periode: Abos mit Verbrauchsposition werden erst am Berliner Kalendertag **nach** dem Stichtag abgerechnet, damit Verbrauch bis zum Stichtag (auch spät gemeldet) mitzählt; „Jetzt erzeugen“ vor diesem Zeitpunkt wird mit einer Meldung abgelehnt (Abos ohne Verbrauchsposition laufen wie bisher am Stichtag). Das Enddatum lässt sich nicht vor offene Verbräuche legen und ein Abo mit offenen Verbräuchen nicht beenden (erst abrechnen oder stornieren). Der Lauf summiert die offenen Verbräuche je Position bis zum Stichtag, erzeugt die Rechnung (Entwurf oder, bei Auto-Festschreiben, festgeschrieben) und trägt je Verbrauchsposition den Leistungszeitraum ein. Gibt es keinen Verbrauch, entsteht keine Rechnung; „Jetzt erzeugen“ meldet „Keine Verbräuche im Zeitraum“, der nächste Termin rückt weiter, und die Periode zählt nicht für die maximale Zahl der Läufe. Für bereits abgerechnete Zeiträume lässt sich kein Verbrauch mehr erfassen.
- **Zeitplan:** Solange offene Verbräuche existieren, kannst du Rhythmus, Ankertag und nächsten Termin nicht ändern; rechne sie vorher ab oder storniere sie. Verbrauch lässt sich nur für aktive Abos erfassen.

### Abo bearbeiten (`/abos/[id]/bearbeiten`)
Abo-Positionen nutzen dieselbe Positionstabelle wie die Rechnung — neben normalen Positionen mit **Langtext, Artikelnummer und Rabatt** (Prozent oder fester Betrag) gibt es „+ Überschrift“, „+ Textblock“ und „+ Zwischensumme“, die sich per Griff umsortieren lassen. Jeder Lauf übernimmt diese Zeilen unverändert in die neue Rechnung; die Abo-Detailseite zeigt die Blöcke und das Netto.

Über „Bearbeiten" auf der Abo-Detailseite (oder das „⋮"-Menü in der Abo-Liste) änderst du ein bestehendes Abo: Titel, Rhythmus (inkl. **täglich**), Start-/Enddatum, maximale Anzahl Läufe, Zahlungsfrist, Positionen, Auto-Festschreiben/-Versand, E-Mail-Vorlage, Leistungszeitraum-Text. Der Kunde selbst ist nicht änderbar — für einen anderen Kunden legst du ein neues Abo an. Änderst du das Startdatum eines Abos, das noch **keine** Rechnung erzeugt hat, zieht das nächste Erzeugungsdatum automatisch mit; hat das Abo bereits mindestens einen Lauf hinter sich, bleibt der bestehende Erzeugungsplan unangetastet (eine nachträgliche Korrektur soll den laufenden Plan nicht zurückspulen).

---

## 6c. Marke & Steuersätze

### Marke (`Einstellungen → Marke`)
White-Label für deine Instanz — unabhängig vom Briefpapier (Abschnitt 6, das gilt nur für Beleg-PDFs):
- **Name der Instanz** (max. **40** Zeichen) und **Kurzname/Kürzel** (max. **12** Zeichen) ersetzen „OpenInvoice Germany"/„OI" in Seitenleiste, Kopfzeile, Browser-Tab-Titel und Login-Seite. Leer gelassen gilt weiterhin die Produktvorgabe.
- **Favicon**: **quadratisches PNG**, **32–512 px** Kantenlänge, max. **512 KB**. Kein SVG (bewusst — siehe [LIMITATIONEN.md](LIMITATIONEN.md)).
- **App-Logo**: **PNG oder JPEG**, max. **1 MB** — ersetzt das Kürzel-Badge in der Kopfzeile, wird auf 28 px Höhe angezeigt. Mit hinterlegtem Logo steht **nur noch das Bild** dort (kein Name mehr daneben); der Name bleibt als Barrierefreiheits-Text (`alt`) am Bild sowie im Browser-Tab-Titel erhalten.
- Die Herkunftszeile **„powered by OpenInvoice Germany · AGPL-3.0"** mit Link zum Quellcode bleibt in der Fußzeile **immer** sichtbar, egal welcher Name eingetragen ist — sie ist Bedingung der AGPL-3.0-Lizenz und nicht abschaltbar (siehe [COMPLIANCE.md](../COMPLIANCE.md) Abschnitt 19).

### Steuersätze (`Einstellungen → Belege`)
Die Liste der für neue Beleg-Positionen wählbaren Umsatzsteuersätze ist **je Organisation** konfigurierbar:
- **1 bis 30 Einträge**, jeweils **0 bis 100 Prozent mit höchstens 2 Nachkommastellen**, z. B. `25,5` für Finnland oder `8,1` für die Schweiz (Komma oder Punkt). Vorgabe bei einer neuen Organisation: **19, 7, 0**.
- Die Steuer wird je Satz kaufmännisch auf den Cent gerundet: 19,99 € netto zu 25,5 % ergeben 5,10 € Steuer und 25,09 € brutto. Auf dem Beleg steht „25,5 %" (englisch „25.5%").
- Ein Satz lässt sich **nicht** entfernen, solange nur noch ein einziger übrig bliebe (mindestens ein Satz ist immer nötig).
- **Bereits ausgestellte Belege behalten ihren Satz**, auch wenn er später aus der Liste entfernt wird (GoBD, § 51) — Editor, Produktformular und Abo-Formular zeigen einen solchen Satz auf einem bestehenden Entwurf/Datensatz zusätzlich als „**19 % (nicht mehr zulässig)**" in der Auswahl an, damit er beim Speichern nicht verloren geht, aber niemand ihn neu auswählen kann.
- **Teilgutschrift** (`/rechnungen/[id]/teilgutschrift`): die Auswahl bietet genau die Steuersätze (mit Steuerkategorie) der Original-Rechnung an, auch wenn ein Satz nicht mehr in der Org-Liste steht. Andere Sätze lehnt die Anwendung ab: eine Gutschrift kann nur Steuer berichtigen, die die Rechnung ausweist.
- Der Versuch, eine **neue** Position (oder einen neu gewählten Satz auf einem bestehenden Entwurf) mit einem nicht freigegebenen Satz zu speichern, scheitert mit der Fehlermeldung „**Steuersatz X % ist für diese Organisation nicht freigegeben (Einstellungen → Belege).**" — sowohl im Editor als auch bei Produkten, Abo-Vorlagen, Teilgutschriften und über API/MCP.

---

## 6d. API & Verbindungen (`Einstellungen → API & Verbindungen`)

Hier verbindest du andere Programme. Alles steht auf einer Seite mit Reitern.

### Schlüssel

- **Neuer Schlüssel:** Name eintragen, antippen, was er darf („Nur lesen“, „Lesen und schreiben“, „Auch versenden“, „Alles verwalten“), anlegen, kopieren. Du siehst ihn nur einmal.
- **Nur ausgewählte Bereiche:** zum Beispiel nur Kunden und Produkte, je Bereich „Ansehen“ oder „Bearbeiten“. Dieselben Bereiche wie bei den Benutzern.
- **Gilt bis** und **Nur von diesen IP-Adressen** machen den Schlüssel sicherer. Die IP-Sperre ist nur so verlässlich wie die Angabe `CLIENT_IP_SOURCE`: Läuft die Anwendung hinter Cloudflare oder einem anderen Proxy, stell sie passend ein. Mit der Voreinstellung `legacy` kann jemand eine Adresse vortäuschen, der den Server am Proxy vorbei erreicht.
- **Erneuern** gibt dir einen neuen Schlüssel mit denselben Rechten. Der alte gilt noch 1, 7 oder 30 Tage, damit du das andere Programm in Ruhe umstellen kannst.
- **Widerrufen** sperrt sofort.

### Protokoll

- **Einschalten:** „Anfragen protokollieren“ ist ab Werk aus. Gespeichert werden Zeit, Adresse mit Filtern, Ergebnis, Dauer, Schlüssel, IP-Adresse und Programm. Parameter mit Namen wie `token`, `password`, `iban` oder `email` werden vorher geschwärzt.
- **Auch Inhalte mitschreiben** hält die gesendeten Daten fest, bei Fehlern auch die Antwort, jeweils bis 2 KB. Darin können Namen, Adressen und Beträge stehen. Schalte es nur zur Fehlersuche ein und danach wieder aus.
- **Finden:** Suche nach Adresse oder Kennung (das andere Programm bekommt sie im Antwort-Header `X-Request-Id`), dazu Schlüssel, Ergebnis, Methode, Zeitraum, „Nur Fehler“ und „Langsam“. Ein Klick auf die Zeile zeigt alle Einzelheiten.
- **Auswertung:** Aufrufe und Fehler je Tag, je Schlüssel und die langsamsten Adressen.
- **CSV** lädt die gefilterte Liste ohne Inhalte herunter (höchstens 20.000 Zeilen).
- **Aufbewahren:** 7 bis 90 Tage und eine Höchstzahl an Einträgen. Gelöscht wird beim nächtlichen Lauf (Abschnitt „Schritt 8“).

### Dokumentation

Alle Adressen mit Suche, Feldern, Beispiel und fertigem curl-Befehl. „Ausprobieren“ schickt eine echte Anfrage mit deinem Schlüssel. Bei allem, was Daten ändert, musst du das vorher bestätigen.

### Webhooks

Ein Webhook meldet einem anderen Programm sofort, wenn etwas passiert. Zieladresse eintragen, Ereignisse wählen, anlegen, Geheimnis kopieren. Ein Klick auf den Webhook zeigt jede Zustellung mit dem gesendeten Inhalt und der Antwort. „Noch einmal senden“ schickt dieselbe Nachricht erneut. Technische Einzelheiten stehen in [WEBHOOKS.md](WEBHOOKS.md).

### KI-Assistent

Claude, ChatGPT oder ein anderes Programm mit deinen Daten verbinden, siehe [Abschnitt 7](#7-per-sprache-mit-einem-ki-assistenten-mcp). Seine Aufrufe stehen immer im Protokoll.

---

## 6e. Belegvorlagen & Tags

### Belegvorlagen (`/vorlagen`)

Eine Vorlage speichert Positionen und Kopf-Metadaten eines bereits **gespeicherten** Belegs (Rechnung, Angebot/AB/Proforma oder Lieferschein) für den späteren Neuaufbau — **ohne** Belegnummer, Datum, Snapshots, Zahlungen oder interne Notizen (§48): eine Vorlage ist ein Schnappschuss und ändert sich nicht mehr, wenn der Ursprungsbeleg später geändert wird.

- **Anlegen**: auf einer Beleg-Detailseite oder in einer Liste über „Mehr → Als Vorlage speichern" — Name vergeben, fertig.
- **Beleg daraus erzeugen**: auf `/vorlagen` bei der gewünschten Vorlage auf „Beleg erzeugen" — legt einen neuen Entwurf mit denselben Positionen an und öffnet ihn. Bei Rechnungen/Angeboten landest du im Editor; ein Lieferschein kennt keinen eigenen Editor und landet direkt auf seiner Detailseite (siehe [LIMITATIONEN.md](LIMITATIONEN.md)). Legt die Vorlage selbst keinen Kunden fest, lässt sich daraus kein Beleg erzeugen (siehe [LIMITATIONEN.md](LIMITATIONEN.md)) — ein Kunde muss dann vorher per `PATCH /api/v1/DocumentTemplate/{id}` (Feld `customerId`) an der Vorlage hinterlegt werden (ein MCP-Werkzeug dafür gibt es bislang nicht).
- **Umbenennen/Löschen**: direkt auf `/vorlagen` — das Löschen einer Vorlage rührt keinen mit ihr bereits erzeugten Beleg an.

### Tags (`Einstellungen → Tags`)

Tags sind ein freies Ordnungsmerkmal über Rechnungen, Angeboten/AB/Proforma und Lieferscheinen — **rein intern**: ein Tag ist reine Metadatenverwaltung, kein Bestandteil des Belegs selbst, und erscheint **nie** beim Kunden (nicht im PDF, nicht in der XRechnung/im ZUGFeRD-XML, nicht im Mailtext, nicht im öffentlichen Angebots-Annahmelink). Ein Tag lässt sich deshalb auch an einer bereits **festgeschriebenen** Rechnung setzen oder entfernen, ohne die GoBD-Unveränderbarkeit zu berühren.

- **Anlegen**: `Einstellungen → Tags` — Name (je Organisation eindeutig) und eine von acht Farben.
- **An einem Beleg setzen**: in der Detailkarte des Belegs oder direkt in der Listenzeile über die Tag-Chips.
- **Filtern**: in den Listen (`/rechnungen`, `/dokumente`, `/lieferscheine`) über den Tag-Filter der Filterleiste.
- **Löschen**: `Einstellungen → Tags` — entfernt automatisch alle Zuordnungen dieses Tags, rührt aber keinen Beleg an.

---

## 6f. Kundenportal

![So sieht dein Kunde seine Belege](screenshots/kundencenter.png)

Mit dem Kundenportal sehen Kunden ihre Rechnungen und Angebote an einer Stelle, ohne Konto und ohne Anhänge in jeder Mail. Offene Angebote können sie dort gleich annehmen oder ablehnen. Das Portal ist **standardmäßig aus**.

### Einschalten (`Einstellungen → Kundenportal`)

- **Kundenportal einschalten:** Solange es ausgeschaltet ist, lassen sich keine Links anlegen, und bestehende Links zeigen nichts an.
- **Gültigkeit neuer Links:** 1 bis 730 Tage, Standard 365.
- **Angebote und Auftragsbestätigungen zeigen**, **Verschickte Mahnungen zeigen** und **E-Rechnung (XML) zum Herunterladen anbieten:** je ein Schalter (Standard an).
- **Nach der Postleitzahl fragen** (Standard aus): Der Kunde gibt zuerst die Postleitzahl ein, die du bei ihm gespeichert hast. Das gilt sofort für alle Links, auch für schon verschickte. Nach fünf falschen Eingaben macht der Link 15 Minuten Pause, später länger; nach 20 falschen Eingaben ist er gesperrt und du erzeugst einen neuen. Nach einer richtigen Eingabe fragt dasselbe Gerät 30 Tage lang nicht mehr. Hat der Kunde keine Postleitzahl gespeichert, kommt er nicht hinein; trag sie zuerst nach.
- **Mail mit dem Portal-Link:** eigener Betreff und Text (leer = eingebauter Text in der Sprache des Kunden). Platzhalter u. a. `{{portal.url}}`, `{{portal.validUntil}}`, `{{customer.name}}`, `{{company.name}}`.
- Links entstehen aus der Umgebungsvariable `APP_BASE_URL`; ohne sie meldet die Oberfläche, dass keine Basisadresse gesetzt ist.

### Link erzeugen, senden, widerrufen (`Kunden → <Kunde>`, Karte „Kundenportal")

- **Link erzeugen:** legt einen neuen Link an. Ein bereits aktiver Link wird dabei widerrufen (Rotation). Der Link wird nur auf Knopfdruck angezeigt und kopiert; er steht nie in Listen oder Protokollen der Anwendung. Zugriffsprotokolle von Reverse-Proxy und CDN enthalten den Pfad samt Token; Hinweis in `docs/BETRIEB-VORLAGE.md`.
- **Per Mail senden:** schickt den aktiven Link an die Rechnungs-E-Mail des Kunden oder an eine angegebene Adresse (höchstens 3 Mails je Kunde und Stunde). Im Versandprotokoll steht statt des Links nur „[Portal-Link]".
- **Widerrufen:** der Link liefert sofort die Fehlerseite „nicht gefunden", ebenso nach Ablauf. Wird ein Kunde archiviert, wird sein Link automatisch widerrufen.
- **Wer den Link kennt, sieht alle Belege dieses Kunden.** Gib ihn nur an den Kunden weiter; bei Verdacht auf Weitergabe neuen Link erzeugen.

### Was der Kunde sieht

Eine Seite in der Sprache des Kunden mit Firmenname, offenen Posten je Währung (davon überfällig) und einer Tabelle seiner **festgeschriebenen** Rechnungen, Gutschriften/Stornos und **versendeten** Mahnungen, jeweils mit Status und Download als PDF und (wenn eingeschaltet) E-Rechnung (XML). Diese Dateien kommen unverändert aus dem Belegarchiv, es ist derselbe Stand wie bei der ersten Ausgabe. Entwürfe, interne Notizen, Tags, Abos und andere Kunden erscheinen nie.

Darüber stehen seine **verschickten Angebote** und **Auftragsbestätigungen**. Ein Klick öffnet das Angebot, es lässt sich als PDF laden. Ist es noch offen und gültig, steht darunter **„Angebot annehmen“** und **„Ablehnen“**. Es gilt dasselbe wie beim Annahme-Link aus der Angebotsmail: Angenommen wird genau der Stand, den der Kunde gesehen hat. Hast du das Angebot inzwischen geändert, sieht er zuerst die neue Fassung. Du bekommst eine Nachricht, und im Verlauf des Angebots steht die Antwort.

 Ist die Online-Zahlung eingeschaltet (6h), erscheint bei offenen Rechnungen zusätzlich ein Knopf „Jetzt bezahlen".

### Abrufprotokoll

Auf der Kundenkarte steht, wann der Kunde zuletzt geschaut hat, darunter die letzten Abrufe. Protokolliert werden das Öffnen der Seite (höchstens einmal je Link und Berliner Kalendertag) und jeder Download, **ohne IP-Adresse und ohne Browserkennung**. Die Einträge sind unveränderlich und werden nach 24 Monaten gelöscht. Auch REST (`GET /api/v1/Contact/{id}/portal-events`) und MCP liefern sie.

---

## 6g. Bankabgleich

![Bankumsätze mit Zuordnungsvorschlag](screenshots/bank.png)

Unter **Bank** liest die App Kontoauszüge deiner Bank und schlägt vor, welche Rechnung ein Zahlungseingang bezahlt. **Gebucht wird nie automatisch**: jede Zuordnung bestätigst du selbst, einzeln oder gesammelt für ausgewählte sichere Vorschläge.

### Kontoauszug exportieren und hochladen

- Exportiere im Onlinebanking den Kontoauszug als **CAMT.053** (Tagesauszug) oder **CAMT.054** (Einzelbuchungsmitteilung), Format **XML**, Zeichensatz **UTF-8**. Unterstützt sind die Versionen 02 bis 13.
- **Kein ZIP:** Liefert die Bank ein Archiv, entpacke es vorher und lade die XML-Datei hoch. Die Datei darf höchstens 10 MB groß sein. MT940 wird nicht gelesen.
- **CSV geht auch:** Bietet deine Bank kein CAMT an, nimm den CSV-Export. Die App erkennt Trennzeichen, Zeichensatz und Spalten selbst, auch wenn über der Kopfzeile noch Text steht. Erkennt sie die Spalten nicht, fragt sie **„Was steht in welcher Spalte?“** und zeigt dazu Beispiele aus der Datei. Steht das eigene Konto nicht in der Datei, wählst du es aus. Übernommen werden nur gebuchte Umsätze in Euro, Salden stehen nicht darin.
- **PayPal:** Lade dort den Bericht der Aktivitäten als CSV herunter. Übernommen wird nur, was dein Guthaben ändert; die Gebühr wird ein eigener Umsatz. PayPal hat keine IBAN: Trage beim Geldkonto für PayPal die Kennung `XP40PAYPALEUR0000001` als IBAN ein.
- **Noch nie importiert?** Dann zeigt die Seite Bank den Assistenten **Konto verbinden** (siehe 2d) statt der Liste. Dort steht auch je Bank, wo der Kontoauszug zum Herunterladen liegt.
- Auf der Seite wählst du die Datei aus oder ziehst sie hinein. Es erscheint zuerst eine **Vorschau** (Format, Konto, die ersten Zeilen, neue Umsätze, Duplikate, verworfene Einträge nach Grund, Warnungen). Erst **„Importieren"** speichert die Umsätze. Dieselbe Datei wird nur einmal importiert; bereits bekannte Umsätze aus einer anderen, überlappenden Datei werden als Duplikate erkannt und nicht doppelt angelegt. Lässt die Gegenpartei keine sichere Aussage zu (z. B. „Mueller“ und „Müller“ ohne IBAN), steht der Umsatz unter **„Bitte prüfen“** mit Tag, Betrag, Empfänger und dem Hinweis, ob er übersprungen oder als mögliche Dublette übernommen wurde.
- Importiert werden **gebuchte Gutschriften** (Zahlungseingänge) und **Rückbuchungen**. Bei eingeschalteter Buchhaltung (siehe 6k) kommen Belastungen, Rückgaben eigener Überweisungen und die Salden des Auszugs hinzu und die Datei wird aufbewahrt; sonst werden Belastungen, Rückgaben eigener Überweisungen, nicht gebuchte Einträge und Beträge von 0 verworfen und nur gezählt.
- Warnungen weisen z. B. auf ein unbekanntes Konto (IBAN weder bei der Firma noch bei einer Zahlungsart oder einem Geldkonto hinterlegt), mehrere Konten in einer Datei, Fremdwährungen oder enthaltene Rückbuchungen hin.

### Vorschläge prüfen und bestätigen

Vier Reiter ordnen die Zahlungen: **„Vorschlag prüfen“** (offene Zahlungen mit Vorschlag), **„Offen“** (alles, was noch nicht erledigt ist, auch Rückbuchungen), **„Erledigt“** und **„Alle“**. Jede offene Zahlung zeigt höchstens einen Vorschlag in einem Satz mit dem Grund darunter:

- **„Annehmen“** bucht genau diesen Vorschlag, **„Ändern“** öffnet die Auswahl. Selteneres wie **„Ignorieren“** (mit Grund beiseitelegen) steht im Menü **„⋯“** der Zeile.
- **Vertippt?** Nach dem Annehmen erscheint unten „Gebucht“ mit **„Rückgängig“**. Das bucht die Zahlung per Gegenbuchung zurück, sie ist danach wieder offen.
- **Mehrere auf einmal:** **„Alle … sicheren annehmen“** zeigt die sicheren Vorschläge der Seite in einem Fenster, dort kannst du einzelne abwählen. Unsichere („Bitte prüfen“) sind nie dabei. Vorausgewählt ist nur, wobei danach auch kein Beleg mehr fehlt. Jede Zahlung wird einzeln gebucht, das Ergebnis steht je Zahlung darunter; klappt eine nicht, werden die anderen trotzdem gebucht.
- Hat sich seit der Anzeige etwas geändert, bucht die App nicht, sondern bittet dich, den Vorschlag erneut anzusehen.

Für Kundenrechnungen gilt: **Sicher** ist ein Vorschlag nur bei genau einer vollständig genannten Rechnungsnummer mit passendem Betrag (offener Rest oder Skontobetrag); alles andere ist **möglich**. Genauso zählt die **Bestellnummer** an der Rechnung (die des Kunden oder die aus deinem Shop): Steht sie allein im Verwendungszweck, gehört sie zu genau einer offenen Rechnung und passt der Betrag, ist der Vorschlag sicher. Bestellnummern mit weniger als vier Zeichen, ohne Ziffer oder aus lauter gleichen Ziffern werden nicht beachtet. Die App wertet Rechnungsnummer und Bestellnummer im Verwendungszweck, passenden Betrag, ein gemerktes Gegenkonto des Kunden (nur als Hash), die Mandats-IBAN und die Ähnlichkeit des Namens aus. Du kannst:

- **Rechnung suchen:** Im Zuordnungsdialog startet `Enter` im Suchfeld die Suche.
- **Zuordnung bestätigen:** bucht die Zahlung auf die Rechnung (Herkunft „Bank", Zahlungsreferenz = Verwendungszweck, gekürzt auf 140 Zeichen).
- **Aufteilen:** ein Umsatz auf mehrere Rechnungen verteilen, auch mit Teilbeträgen. Die Summe darf den Umsatz nicht überschreiten.
- **Skonto:** ein Vorschlag mit Skonto-Abzug wird **nur einzeln** bestätigt, nie in der Sammelbestätigung.
- **Überzahlung:** Ein Überschuss wird **nie als Zahlung gebucht**. Der Umsatz bleibt teilweise zugeordnet („Teilweise"); den Rest klärst du selbst (z. B. Rückzahlung oder Zuordnung zu einer anderen Rechnung) oder markierst den Umsatz mit Begründung als **ignoriert**.
- **Ignorieren / wieder öffnen:** ein Umsatz ohne Rechnungsbezug (z. B. private Überweisung) wird mit Grund ignoriert (bei eingeschalteter Buchhaltung zusätzlich mit Grundart: doppelt erfasst, nicht buchungsrelevant oder sonstiges) und lässt sich wieder öffnen.

### Rückbuchungen und Rücklastschriften

- Ein **Zahlungseingang bleibt der Rechnung zugeordnet**, auch wenn die Bank später zurückbucht. Kommt eine **Rücklastschrift** (Rückgabe einer Lastschrift, Umsatz als Belastung), erscheint sie im Reiter „Offen“ als „Rückbuchung prüfen“. Du wählst die betroffene Zahlung; die App **bucht sie per Gegenbuchung gegen** und hebt damit den Zahlungseingang auf. Die Rechnung ist danach wieder offen bzw. teilweise offen.
- Die Gegenbuchung trägt als Datum den **Buchungstag der Bank** der Rückbuchung, nicht den Tag der Bestätigung; Auswertungen zählen sie damit im Monat der Bankbuchung.
- **Falsch bestätigt?** Eine bestätigte Rücklastschrift lässt sich nicht zurücknehmen: Die Gegenbuchung wird nicht erneut gegengebucht, der Rückbuchungs-Umsatz bleibt erledigt. Korrigiere, indem du die Zahlung an der Rechnung erneut erfasst (Zahlungsdialog). Eine bereits voll gegengebuchte Zahlung lässt sich in der Bankabgleich-Ansicht nicht mehr „zurücknehmen“; der Knopf wird dort nicht mehr angeboten.
- **Rückgabegebühren** der Bank (Umsatz größer als die gegengebuchte Zahlung) werden **nicht gebucht**; die App meldet sie nur.
- **Rückbuchungen zu eigenen Zahlungen** (Gutschrift mit Rückbuchungskennzeichen, also Rückgabe einer eigenen Überweisung) lassen sich **nur als erledigt markieren**, nicht gegen Kundenzahlungen buchen.

### Zurücknehmen und Stornieren

- **Zuordnung zurücknehmen:** nimmt die Zuordnung per **Gegenbuchung** der Zahlung zurück (mit Grund). Die Gegenbuchung trägt das Datum der ursprünglichen Zahlung, damit eine Fehlzuordnung im selben Zeitraum neutralisiert wird. Nichts wird gelöscht; Zuordnung und Gegenbuchung bleiben nachvollziehbar.
- **Zahlung manuell stornieren:** Stornierst du eine aus dem Bankabgleich stammende Zahlung an der Rechnung, führt die App den **Zuordnungsbetrag des Bankumsatzes mit** (der Umsatz wird wieder teilweise bzw. ganz offen).

### Was gespeichert wird

Je Umsatz speichert die App Buchungs- und Wertstellungsdatum, Betrag, Währung, **Name und IBAN des Gegenkontos**, den **Verwendungszweck** (bis 500 Zeichen), Referenzen der Bank und den Status. Die Zahlung an der Rechnung trägt den Verwendungszweck als Zahlungsreferenz. IBANs erscheinen in Oberfläche, REST und MCP nur maskiert. Die gelernte Zuordnung „Gegenkonto → Kunde" speichert nur einen Hash der IBAN und benötigt `AUTH_SECRET`. Die Datei selbst wird **nicht** aufbewahrt, auch keine Belastungen und kein Kontostand. Kontoauszüge bleiben Buchungsbelege deiner Buchhaltung; bewahre sie dort wie bisher auf (siehe [COMPLIANCE.md](../COMPLIANCE.md) § 22).

**Ignorierte und erledigte Umsätze:** Auch Umsätze ohne Rechnungsbezug (ignoriert oder als erledigt markiert) behalten Name und IBAN des Gegenkontos sowie den Verwendungszweck. Sie gehören als Teil der Kontoauszugsdaten zu den aufbewahrungspflichtigen Buchungsunterlagen (§ 147 AO). Die App bietet für festgeschriebene Bankdaten vor Fristablauf bewusst keine Löschfunktion; nach Fristablauf entfernst du sie nur mit direktem Datenbankzugriff.

Auch per REST (`/api/v1/BankStatement`, `/api/v1/BankTransaction`, siehe [API.md](API.md)) und MCP (siehe [MCP.md](MCP.md)) nutzbar.

---

## 6h. Online-Zahlung (Mollie und Stripe)

Rechnungen können einen **Bezahllink** erhalten: Der Kunde öffnet ihn, sieht Rechnungsnummer und offenen Betrag und zahlt beim Zahlungsanbieter **Mollie** oder **Stripe**. Die Anbindung ist **standardmäßig aus**. Weitere Anbieter gibt es nicht.

### Einrichten (`Einstellungen → Online-Zahlung`)

1. **Voraussetzung:** Die Umgebungsvariable `APP_BASE_URL` ist gesetzt und von außen erreichbar (Bezahllink und Webhook-Adresse entstehen daraus; ohne sie meldet die Oberfläche, dass keine Basisadresse gesetzt ist). Außerdem muss `AUTH_SECRET` gesetzt sein, weil der Schlüssel verschlüsselt gespeichert wird.
2. **API-Schlüssel eintragen:** Den Schlüssel gibt es bei Mollie (`test_…` für den Testmodus, `live_…` für den Livemodus). Er wird verschlüsselt gespeichert und nie wieder angezeigt, nur „hinterlegt" und die letzten 4 Zeichen. Der Modus (Test oder Live) ergibt sich aus dem Schlüssel. **Jeder Schlüsselwechsel schaltet die Anbindung aus.** Schlüssel und Einschalter gibt es nur in der Oberfläche, nicht über REST oder MCP.
3. **Verbindung prüfen:** baut eine echte Verbindung zu Mollie auf und liest nur die verfügbaren Zahlarten; es wird nichts gebucht. Zwischen zwei Tests liegen mindestens 10 Sekunden.
4. **Einschalten:** erst nach einem erfolgreichen Verbindungstest möglich.
5. **Zahlarten und Währungen:** optional Kennungen der erlaubten Zahlarten (leer = alle aktiven Zahlarten bei Mollie) und die Währungen, für die Links entstehen (Standard nur EUR).
6. **Standardanbieter und Anzeige:** Standardanbieter „Mollie" oder „Kein"; Schalter, ob der Link im Rechnungs-PDF, in E-Mails (über den Platzhalter) und im Kundenportal erscheint (je Standard an).

Die Einrichtung gilt je Anbieter; die Oberfläche zeigt für Mollie und Stripe je einen eigenen Abschnitt. Die Beschreibung in diesem Abschnitt nennt Mollie; Abweichungen von Stripe stehen unter „Stripe einrichten“.

Mollie ruft die Anwendung über eine Webhook-Adresse unter `/api/public/payments/mollie/<geheime Kennung>` auf. Sie wird bei jeder Zahlung automatisch mitgegeben und muss nicht bei Mollie eingetragen werden; sie muss aus dem Internet erreichbar sein.

### Stripe einrichten

Stripe wird im Abschnitt „Stripe“ derselben Seite eingerichtet. Die Anwendung nutzt Stripe Checkout (gehostete Bezahlseite von Stripe) mit Betrag und Währung genau wie auf der Rechnung (Preise in Kundenwährung sind aus); die Sitzung läuft nach 60 Minuten ab.

1. **Voraussetzung:** wie oben `APP_BASE_URL` und `AUTH_SECRET`. **`APP_BASE_URL` muss vor dem Festschreiben gesetzt sein**, sonst entsteht beim Festschreiben kein Link auf dem Beleg.
2. **API-Schlüssel eintragen:** Empfohlen ist ein eingeschränkter Schlüssel (`rk_live_…`, bzw. `rk_test_…`) mit den Rechten „Checkout Sessions schreiben“ sowie „PaymentIntents, Charges und Disputes lesen“. Ein vollständiger Schlüssel (`sk_live_…`/`sk_test_…`) wird ebenfalls akzeptiert. Der Schlüssel wird verschlüsselt gespeichert und nie wieder angezeigt; der Modus ergibt sich aus dem Schlüssel.
3. **Ereignisziel im Stripe-Dashboard von Hand anlegen:** Die Anwendung legt es nicht per Schnittstelle an. Unter „Entwickler → Ereignisziele“ ein Ziel mit Format **Snapshot** (nicht „Thin“) anlegen, die in der Oberfläche angezeigte Adresse (`/api/public/payments/stripe/<geheime Kennung>`) eintragen und die dort aufgeführten **acht Ereignisse** auswählen: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated`.
4. **Signaturschlüssel eintragen:** Den Signaturschlüssel des Ereignisziels (`whsec_…`) trägst du in der Oberfläche ein; er wird verschlüsselt gespeichert und nie wieder angezeigt. Jeder Schlüsselwechsel (API-Schlüssel oder Signaturschlüssel) und das Entfernen des Signaturschlüssels schalten die Anbindung aus.
5. **Verbindung prüfen:** liest höchstens eine Checkout-Sitzung; es wird nichts gebucht (mindestens 10 Sekunden zwischen zwei Tests).
6. **Einschalten:** erst nach erfolgreichem Verbindungstest **und** hinterlegtem Signaturschlüssel möglich.

Danach gilt wie bei Mollie: Voreinstellung „Stripe“ in den Einstellungen, an der Zahlungsart oder am Kunden wählen. Die Benachrichtigung wird zuerst über die Signatur (Rohdaten, Toleranz 5 Minuten, daher muss die Serveruhr per NTP stimmen) geprüft, trotzdem bucht die Anwendung nie aus ihrem Inhalt, sondern lädt Sitzung, Zahlung, Charge und Disputes selbst bei Stripe nach.

Unterschiede zu Mollie:

- **Zahlungsdatum:** Stripe liefert kein Zahlungsdatum an der Sitzung. Als Zahlungsdatum gilt der **Zeitpunkt der Feststellung** (Benachrichtigung oder Abgleich, meist Sekunden nach der Zahlung; bei SEPA-Lastschrift der Erfolgstag).
- **Dispute (Zahlungsstreit):** Sobald Stripe den Betrag eines Disputes abzieht (meist bei Eröffnung), wird automatisch gegengebucht. Wird der Dispute gewonnen und der Betrag zurückgebucht, meldet die Anwendung das nur; die erneute Buchung erfolgt von Hand. Reine Anfragen ohne Abzug buchen nichts. Gebühren von Stripe werden nicht gebucht.
- **Testkonto:** Mit `rk_test_`/`sk_test_` bucht die Anwendung nie (wie bei Mollie). Bezahllinks, die vor dem Update auf diese Version angelegt wurden (Bestand, gilt für alle Anbieter), gelten als im Livebetrieb ausgegeben und sind im Testkonto nicht verfügbar; die Bezahlseite zeigt „derzeit nicht verfügbar“.
- **Manuelle Gegenbuchung:** Hast du eine Online-Zahlung von Hand gegengebucht und erstattet Stripe später, wird die Erstattung auf diese Gegenbuchung angerechnet; es entsteht keine zweite Gegenbuchung.
- **Netz sperren:** `PAYMENT_NETWORK=0` sperrt auch Aufrufe zu Stripe.
- **Datenschutz:** siehe „Datenschutz und Betrieb“; die Datenschutzrolle von Stripe klärst du vor dem Livebetrieb.

### Wann bekommt eine Rechnung einen Link?

Beim **Festschreiben** wird der Anbieter bestimmt. Vorrang: **Zahlungsart** (Feld „Online-Zahlung (Bezahllink)"), dann **Kunde** (gleiches Feld), dann die **Voreinstellung** der Firma. „Kein" an einer Stelle beendet die Kette ausdrücklich; leer heißt „keine Vorgabe". Kein Link entsteht bei Gutschriften, ohne offenen Betrag, bei SEPA-Lastschrift mit Mandat, bei der Zahlungsart „Bereits bezahlt", bei ausgeschaltetem Zugang oder bei einer Währung, die nicht freigegeben ist. Für **Bestandsrechnungen** gibt es keinen Massen-Nachtrag: Auf der Belegseite (Abschnitt „Online-Zahlung") legst du den Link einzeln an, deaktivierst oder reaktivierst ihn und rufst den Status ab. Eine stornierte Rechnung bekommt nie einen Link; ein vorhandener wird beim Storno deaktiviert. Ein beim Festschreiben bereits ausgegebener Link auf dem PDF bleibt im Archiv unverändert; wird er später deaktiviert, zeigt die Bezahlseite „nicht verfügbar".

### Der Weg des Kunden

Der Link `/zahlen/<Token>` zeigt Firmenname, Rechnungsnummer, Rechnungsdatum und den offenen Betrag mit dem Knopf „Jetzt bezahlen". **Erst der Klick** legt den Bezahlvorgang bei Mollie an (Betrag = offener Rest, Bezeichnung „Rechnung <Nummer>") und leitet weiter; ein Seitenaufruf ruft Mollie nie auf. Ein noch ausreichend lange gültiger Vorgang mit gleichem Betrag wird wiederverwendet. Nach der Zahlung kehrt der Kunde zur Seite zurück, die den Status sofort abfragt. Ist die Rechnung bezahlt oder storniert, nennt die Seite das; sonst steht dort „derzeit nicht verfügbar" mit dem Hinweis auf die Zahlungsangaben der Rechnung. Der Link enthält ein 256-Bit-Token; wer ihn kennt, kann diese eine Rechnung bezahlen, sonst nichts.

### Wann wird gebucht?

**Nie aufgrund der Benachrichtigung von Mollie.** Deren Aufruf liefert nur eine Kennung; die Anwendung lädt den Zustand selbst bei Mollie nach und bucht erst, wenn Mollie die Zahlung als bezahlt meldet. Gebucht wird über die reguläre Zahlungserfassung (Zahlungsart „Online", Referenz = Mollie-Zahlungsnummer), also mit Regeln nach Zahlungseingang, Webhook `payment.recorded` (`provider` `MOLLIE`) und Eintrag in der Hash-Kette. Zusätzlich gleicht der Scheduler offene Vorgänge ab, falls eine Benachrichtigung ausfällt: alle 15 Minuten, ab 3 Tagen täglich, bis 14 Tage nach Anlage; bezahlte Vorgänge werden bis 180 Tage nach Anlage mit abnehmender Häufigkeit nachgeprüft (Erstattung und Rückbuchung).

- **Testmodus bucht nie.** Zahlungen mit einem `test_`-Schlüssel erzeugen nur eine Benachrichtigung „Testzahlung eingegangen" und einen Protokolleintrag. Links im Testmodus erscheinen nie auf PDF, E-Rechnung, in Mails oder im Portal; auf der Belegseite gibt es einen internen „Testlink".
- **Kein Skonto online.** Die Online-Zahlung bucht immer den vollen offenen Rest ohne Skonto.
- **Überzahlung:** Gebucht wird höchstens der offene Rest; den Mehrbetrag meldet eine Benachrichtigung „Online-Zahlung höher als offener Betrag". Die Erstattung beim Anbieter machst du von Hand.
- **Rechnung inzwischen storniert oder nichts mehr offen:** Es wird nichts gebucht; eine Benachrichtigung meldet die Zahlung zur Erstattung.
- **Erstattung und Rückbuchung:** Meldet Mollie eine Erstattung oder Rückbuchung, bucht die Anwendung eine Gegenbuchung der Zahlung (kumuliert, bei mehreren Teilbeträgen nur die Differenz) und öffnet die Rechnung wieder; ein nach vollständiger Zahlung automatisch deaktivierter Link wird dabei wieder aktiv. Existiert zur Rechnung bereits eine **Gutschrift oder Teilgutschrift**, wird eine Erstattung bei Mollie **nicht** gegengebucht (der Betrag ist durch die Gutschrift erledigt); die Anwendung meldet sie einmal mit „Erstattung beim Zahlungsanbieter – bitte manuell zuordnen“, Rückbuchungen werden weiterhin automatisch gegengebucht. Wird eine Erstattung bei Mollie später **verringert oder aufgehoben**, bucht die Anwendung nichts neu, sondern meldet es zur Prüfung; die Buchung korrigierst du von Hand.
- **Gebühren** von Mollie werden nicht gebucht.
- Stimmen Betrag, Währung oder Modus der Zahlung nicht zum Vorgang, wird nichts gebucht und eine Prüfmeldung angelegt.

### Wo erscheint der Link?

- **PDF:** Zeile „Online bezahlen: <Adresse>" im Zahlungsblock, dazu ein QR-Code (20 mm), **nur wenn kein GiroCode** gedruckt wird. Nur bei Livekonto, offener Rechnung und gesetzter `APP_BASE_URL`; er wird beim Festschreiben festgelegt.
- **E-Rechnung:** derselbe Satz steht am Ende der Zahlungsbedingungen (BT-20) in XRechnung und ZUGFeRD; Zahlungscode und Bankdaten bleiben unverändert. Die neue Systemzahlungsart „Online-Zahlung" (Code 68) kannst du an einer Rechnung wählen; dann steht kein Bankkonto in der E-Rechnung.
- **E-Mail:** Platzhalter `{{invoice.paymentLink}}` in deinen Vorlagen (z. B. unter `Einstellungen → Textvorlagen`). Die Standardvorlagen bleiben unverändert; ergänze den Platzhalter in deiner Vorlage selbst. Er ist leer, wenn kein aktiver Livelink, die Mail-Anzeige aus, nichts offen oder die Rechnung storniert ist. Im Versandprotokoll und in der Hash-Kette steht statt des Links „[Zahlungslink]".
- **Kundenportal:** Knopf „Jetzt bezahlen" bei offenen Rechnungen mit aktivem Link.
- **Belegseite:** Abschnitt „Online-Zahlung" mit Linkstatus, Adresse (zum Kopieren und Öffnen), den letzten Bezahlvorgängen und „Status abrufen". Ein Vorgang mit „Anlage unklar" bedeutet: Beim Anbieter prüfen, ob eine Zahlung entstanden ist, und ggf. von Hand buchen.
- **Regeln nach Zahlungseingang:** Quellen „Online (Mollie)“ und „Online (Stripe)“ lassen sich als Filter wählen (6b).

### Datenschutz und Betrieb

An Mollie gehen nur Betrag, Währung, die Bezeichnung „Rechnung <Nummer>", die Rückkehr- und die Webhook-Adresse, nie Positionen, Kundenname oder interne Notizen. Welche Rolle Mollie datenschutzrechtlich hat (Auftragsverarbeitung oder eigene Verantwortlichkeit), richtet sich nach den Bedingungen von Mollie; kläre das **vor dem Einschalten im Livemodus** (siehe COMPLIANCE.md). An Stripe gehen Betrag, Währung, Rechnungsnummer und die Rückkehradresse (Erfolg/Abbruch); Name, Anschrift und Zahlungsdaten erhebt Stripe beim Kunden selbst, nie Positionen oder interne Notizen. Für den Reverse-Proxy: Pfade `/zahlen/` und `/api/public/payments/` ohne Zugriffsprotokoll führen, da das Token im Pfad steht (siehe `docs/BETRIEB-VORLAGE.md`). Mit `PAYMENT_NETWORK=0` sperrst du jeden Netzaufruf zu Mollie und Stripe (Notbremse, auch für Tests).

---

## 6i. DATEV-Export (`Einstellungen → DATEV`)

Der Export erzeugt eine **Datei für deinen Steuerberater** (Buchungsstapel im DATEV-Format). Der Export selbst bucht nichts (die Vorerfassung steht unter Buchhaltung, verbindlich ist die Buchführung der Kanzlei), meldet nichts an DATEV und ruft nichts im Netz ab. Die Einrichtung stimmst du mit dem Steuerberater ab.

**Mit eingeschalteter Buchhaltung** ist dieser Export ab dem Buchführungsbeginn gesperrt: Der Stapel kommt dann aus dem Journal (`Steuern → DATEV-Stapel`, Abschnitt 6j). Beide Wege nebeneinander würden dieselben Vorgänge doppelt übergeben. Belege und Zahlungen **vor** dem Beginn übergibst du weiter hier, auch Nachträge; im Monat des Beginns enthält der Export nur die Tage davor (Hinweis im Protokoll). Die Einstellungen und die Bestätigung hier gelten für beide Wege.

### Einrichten
1. **Einstellungen:** Beraternummer, Mandantennummer, Sachkontenlänge, Wirtschaftsjahr, Debitoren (je Kunde ein Personenkonto oder ein Sammeldebitor), Bank- und Kassenkonto, optional Diktatkürzel. „Zahlungen exportieren“ ist **standardmäßig aus**: Bucht die Kanzlei die Zahlungen selbst aus dem Kontoauszug, würden Geldbuchungen doppelt entstehen. Beim Einschalten merkt sich die Anwendung den Zeitpunkt: Der erstmalige Export eines Monats enthält alle Zahlungen; Nachträge und Wiederholungen von Monaten, die vor dem Einschalten exportiert wurden, enthalten keine Zahlungen (Hinweis im Protokoll). Das Kassenkonto aus den Einstellungen nimmt Barzahlungen auf; Zahlungsarten ohne Kontenzuordnung (z. B. Karte) werden als Handbuchung gemeldet, nie auf die Bank gebucht.
2. **Vorlage:** SKR03 oder SKR04 übernehmen. Die Vorlage ist **nur ein Vorschlag** und keine Bestätigung. Für Differenzbesteuerung gibt es bewusst kein Konto; das nennt der Steuerberater. Das Skontokonto muss im DATEV-Stamm der Kanzlei angelegt sein. Die Zeile „Rundung“ ist für den Cent, der bei Bruttopreisen aus einem Shop übrig bleiben kann (9,99 € bezahlt, 9,98 € Netto plus Steuer); Vorschlag ist 2700 (SKR03) oder 4830 (SKR04).
3. **Bestätigen:** Die Kontenzuordnung ausdrucken, vom Steuerberater prüfen lassen, dann „Ich habe das mit dem Steuerberater geklärt.“ ankreuzen, „Abgestimmt mit / am“ ausfüllen und bestätigen. Das geht **nur in der Oberfläche** (nicht per REST oder MCP). Jede Änderung an Einstellungen oder Zuordnung macht die Bestätigung hinfällig; bis dahin ist der Export gesperrt.

### Exportieren
Unter „Export“ Von/Bis (Monat) wählen — nur abgeschlossene Monate, höchstens zwölf je Export. „Vorschau“ zeigt Zähler, Hinweise und Handbuchungen und schreibt nichts. „ZIP herunterladen“ erzeugt den Export und legt die Datei unveränderlich im Archiv ab. Die ZIP enthält je Monat einen Buchungsstapel, optional die Debitorenstammdaten und das Protokoll. Das Festschreibekennzeichen ist einstellbar, Standard 0 (nicht festschreiben); das erledigt in der Regel die Kanzlei nach Prüfung.

### Handbuchungen
Was die Anwendung nicht sicher buchen kann, steht mit Grund als Handbuchung im Protokoll: Differenzbesteuerung ohne Konto, Zahlung in Fremdwährung, Skonto ohne Basiszahlung, Storno einer Schlussrechnung, Korrekturrechnung, ungültige USt-IdNr. des Käufers, negative Zahlung (Erstattung) und eine Gegenbuchung ohne Originalzahlung. Diese Fälle bucht die Kanzlei von Hand.

### Nachtrag und Wiederholung
Wird nach einem Export ein Beleg oder eine Zahlung in einem bereits exportierten Monat nachgetragen, erscheint sie unter „Nachträge“ und wird mit Modus „Nachtrag“ in einer eigenen ZIP exportiert. Ob die Kanzlei den Nachtrag noch einarbeiten kann, klärst du mit ihr. Einen bereits exportierten Monat erneut zu exportieren geht nur mit ausdrücklicher Freigabe („Wiederholung“).

### Gut zu wissen
- Felder für Leistungsdatum und Fremdwährung bleiben leer, der Umsatz steht in EUR; bei Automatikkonten ist 1 Cent Abweichung je Beleg möglich.
- Zeichen außerhalb von Windows-1252 werden ersetzt (Akzentbuchstaben transliteriert, sonst `?`); das Protokoll nennt die betroffenen Zeichen. Texte mit `=`, `+`, `-` oder `@` am Anfang erhalten einen Apostroph (Schutz vor Formeln in Tabellenkalkulationen).
- Interne Notizen und Kontaktdaten (Mail, Telefon, IBAN) gehören nicht in den Export.
- **Abnahme:** Prüfe die erste ZIP einmal mit dem DATEV-Prüfprogramm (Windows) beim Steuerberater, bevor du den Export regelmäßig nutzt.

Auch per REST (`/api/v1/DatevExport`, Scope `admin`, siehe [API.md](API.md)) und MCP ([MCP.md](MCP.md)).

## 6j. Buchhaltung (`Einstellungen → Buchhaltung`)

Der Buchhaltungskern bucht festgeschriebene **Ausgangsrechnungen, Gutschriften, Stornos, Zahlungen und Gegenbuchungen** in ein doppeltes Journal (Soll = Haben). Das ist eine **Vorerfassung, verbindlich ist die Buchführung der Kanzlei.** Die Anwendung bleibt ohne Einschalten unverändert; das Journal ersetzt weder den DATEV-Export noch die Arbeit des Steuerberaters. Auch **Eingangsbelege** werden gebucht (siehe unten); Monate schließt du und übergibst sie an die Kanzlei.

### Einrichten (Assistent)
Voraussetzung: DATEV-Einstellungen (siehe 6i); die Bestätigung der Kontenzuordnung braucht erst das Einschalten. Der Assistent hat sechs Schritte:
1. **Kontenrahmen:** SKR03 oder SKR04. Ist im DATEV-Bereich schon eine Vorlage übernommen, gilt dieser Rahmen und ist gesperrt. Die Kontenlänge kommt aus den DATEV-Einstellungen.
2. **Beginn und Geschäftsjahre:** Buchführungsbeginn (Tag) und die Jahre bis heute. Je Jahr wählst du die **Versteuerung** (Soll oder Ist; ohne Vorgabe, nach Absprache mit dem Steuerberater) und die Vollständigkeit. Beginnt die Buchführung nicht am 1. Januar, gilt das erste Jahr als **unvollständig**, bis du die fehlende Zeit nacherfasst und die Vollständigkeit unter „Einstellungen → Buchhaltung“ mit Begründung bestätigt hast.
3. **USt-Zeitraum:** monatlich oder vierteljährlich, Dauerfristverlängerung, Behandlung der Lieferanten (Kreditoren).
4. **Pflichtkonten:** Die Anwendung zeigt, welche Konten fehlen. Kontonummern, die sie nicht sicher kennt, trägst du selbst ein; die Nummern lässt du vom Steuerberater abnehmen.
5. **Anfangsbestände:** Eröffnungswerte der Geldkonten (Bank, Kasse) zum Beginn, Soll oder Haben, bis zu 20 Zeilen. Eine Eröffnung wird einmal gebucht und später nur per Gegenbuchung korrigiert.
6. **Zusammenfassung** und „Einrichten“.

Nach der ersten Buchung sind Kontenrahmen und die Versteuerung des Jahres gesperrt. Den Beginn änderst du unter „Einstellungen → Buchhaltung“ mit „Ändern“; liegt er nicht am 1. Januar, gilt das Jahr als unvollständig. Ist schon gebucht, lässt er sich nur noch nach hinten verschieben, höchstens bis zum Tag der ersten Buchung und nur ohne geschlossene Monate. Das **neue Geschäftsjahr** entsteht ab dem 1. Dezember von selbst, spätestens mit der ersten Buchung im neuen Jahr. Es übernimmt Versteuerung, Voranmeldung und Dauerfristverlängerung vom Vorjahr, nicht die festgesetzte Sondervorauszahlung. Du bekommst eine Nachricht. Ändert sich die Versteuerung, stellst du sie unter „Einstellungen → Buchhaltung“ beim Jahr mit „Ändern“ um, solange für das Jahr noch nichts gebucht ist.

### Einschalten und Bestand aufbauen
- **Buchhaltung aktiv:** Der Schalter ist gesperrt, solange die Einrichtung fehlt oder der Betreiber das Einschalten gesperrt hat (Umgebung `ACCOUNTING_ENABLE=0`). Gebucht wird mit den Konten aus der Vorlage bzw. deiner Zuordnung; bestätigen musst du sie nur für den DATEV-Export und den DATEV-Stapel. Beim Einschalten legt jede Festschreibung und Zahlung eine Buchungsaufgabe an.
- **Rechnungen ohne Umsatzsteuer:** Gibt es ab dem Beginn Rechnungen mit Regelbesteuerung und 0 % an Kunden außerhalb der EU oder an Firmen, die die Steuer selbst schulden, fragt die Anwendung einmal, was du verkauft hast (Dienstleistungen oder Waren, EU-Ausland oder § 13b). Aus der Antwort ergeben sich Konto und Kennzahl; die Rechnungen und ihre Zahlungen werden danach von selbst gebucht. Die Frage steht hier und unter „Buchungen klären“, beantworten kann sie nur der Inhaber.
- **Bestand aufbauen:** Bucht die vorhandenen festgeschriebenen Belege und Zahlungen ab dem Buchführungsbeginn nach Beleg- bzw. Zahlungsdatum nach. Das geht nur bei eingeschalteter Buchhaltung, in Schritten und beliebig oft (er legt nur Fehlendes an und bucht nur Offenes). Belege vor dem Beginn werden nie gebucht. Was die Kanzlei schon per DATEV-Export erhalten hat, wird im Journal als bereits übergeben gekennzeichnet.
- **Jetzt buchen:** Auf der Journalseite verarbeitet der Knopf die offenen Aufgaben sofort; sonst erledigt es der Scheduler-Job `accounting`.

### Journal (`Auswertungen → Journal`)
Das Journal listet die Buchungen mit Datum, Nummer (laufend je Geschäftsjahr, ohne Lücke, Format `Nummer/Jahr`), Text und Betrag; aufgeklappt stehen die Zeilen mit Konto, Soll/Haben, Steuerschlüssel und USt-Kennzahl. Filter: Jahr, Monat, Herkunft (z. B. Rechnung, Zahlung, Steuerumbuchung). Eine Buchung führt zum Beleg zurück. Ein Warnkopf erscheint bei unvollständigen Jahren. Die Statuskarte zeigt offene und **blockierte** Aufgaben mit einem festen Grund (z. B. fehlende Kontenzuordnung); sie werden nach einer Änderung der Einstellungen erneut versucht.

Was gebucht wird: Rechnung (Forderung an das Sammelkonto, Erlös und Umsatzsteuer; bei Ist-Versteuerung zunächst „USt nicht fällig“), Gutschrift und Storno als Gegenbuchung, Zahlung (Geldkonto gegen Forderung, bei Ist-Versteuerung mit Umbuchung der Steuer), Skonto, Rückbuchung. Der Kunde steht als Snapshot an der Buchungszeile.

### Unveränderbar
Eine Buchung wird nie geändert oder gelöscht. Korrekturen sind **Gegenbuchungen** (Storno) mit eigener Nummer, die auf die ursprüngliche Buchung verweisen. Jede Buchung steht mit einem Hash ihres Inhalts im Änderungsprotokoll; die **Kettenprüfung** (Einstellungen → Prüfung) rechnet das Journal nach (Soll = Haben, Nummern ohne Lücke, Inhalt gleich Protokoll) und meldet jeden Bruch.

### Gut zu wissen
- Die Kennzahlen der USt-Voranmeldung sind am Vordruckmuster USt 1 A 2026 geprüft (BMF 29.12.2025); für 2027 gelten laut BMF-Schreiben vom 18.12.2026 dieselben, am Vordruck 2027 selbst ist das noch nicht geprüft. Die Werte der Voranmeldung rechnet die Anwendung aus diesen Kennzahlen (siehe 6l), übermittelt aber nichts. Bei Kleinunternehmern fehlt die Kennzahl 48. Bei Ist-Versteuerung trägt die Rechnungsbuchung die steuerfreien und nicht steuerbaren Umsätze (Kennzahlen 41, 43, 21, 45, 60) mit dem Rechnungsdatum; nach der Anleitung zum Vordruck gehören 43 und 21 in den Zeitraum der Leistung, 41 in den der Rechnung. Für 45 und 60 klärst du den Zeitpunkt mit dem Steuerberater.
- Abschlagsrechnungen meldet das Journal bei Soll-Versteuerung erst zum Zahlungseingang (§ 13 Abs. 1 Nr. 1 Buchst. a Satz 4 UStG).
- Das Anfangsjahr bleibt ohne Nacherfassung unvollständig; das Journal zeigt das.
- Nicht abziehbare Vorsteuer (19 % und 7 %) gibt es nur in Fällen nach § 15 Abs. 1a Satz 1 UStG, etwa bei Geschenken über der Grenze, und bei Kleinunternehmern (§ 19 UStG). Bei Bewirtung gilt 70/30 nur für die Betriebsausgabe (§ 4 Abs. 5 Satz 1 Nr. 2 EStG); die Vorsteuer auf angemessene, nachgewiesene Bewirtung bleibt voll abziehbar (§ 15 Abs. 1a Satz 2 UStG). Siehe [LIMITATIONEN.md](LIMITATIONEN.md).
- Die Konten und Nummern sind ein Vorschlag; der Steuerberater nimmt sie ab. Siehe [LIMITATIONEN.md](LIMITATIONEN.md) „Buchhaltung“.

### Belege kontieren, buchen und bezahlen (`Belege → Beleg öffnen`)
Bei eingeschalteter Buchhaltung stehen Angaben und Buchung jedes Eingangsbelegs in **einem Formular „Prüfen und buchen“** (Vorerfassung, verbindlich ist die Buchführung der Kanzlei).

**Schon vom Bankkonto bezahlt?** Findet die Anwendung im Bankabgleich eine offene Zahlung mit genau diesem Betrag, steht oben „**Passende Bankzahlung gefunden**“ mit Tag, Betrag und Name. „**Buchen und mit dieser Zahlung verknüpfen**“ erledigt beides in einem Schritt: nach einer Bestätigung wird der Beleg gebucht und die Zahlung zugeordnet, gebucht zum Tag der Zahlung. Geht eins von beiden nicht, wird nichts gebucht. Passen mehrere Zahlungen, wählst du selbst aus; „Keine davon“ bucht ohne Verknüpfung.

1. **Prüfen:** Kategorie, Umsatzsteuer und Zahlweg sind vorausgefüllt und als **Vorschlag** markiert, soweit sich etwas ableiten lässt; sonst wählst du selbst. Bei Quittungen und Eigenbelegen fragt die Anwendung den Zahlweg immer ab, wenn sie ihn nicht kennt. Wechselst du die Umsatzsteuer, rechnet sie Netto und Steuer aus dem Belegbrutto neu. Unter „**Details**“ stehen Netto, Steuerbetrag, Buchungstext, Buchungsdatum und „Auf mehrere Kategorien aufteilen“ (bis 50 Teile). Bei Teilen muss die **Summe dem Belegbrutto entsprechen**, sonst bleibt das Buchen gesperrt; „Rest … in Teil …“ füllt den letzten Teil auf. „Bewirtung 70/30 aufteilen“ trennt den abziehbaren vom nicht abziehbaren Anteil.
2. **Buchen und nächster:** Ein Knopf speichert die Angaben, bucht und öffnet den nächsten offenen Beleg (beim letzten heißt er „Buchen“). Oben steht dann, was gebucht wurde; „**Rückgängig**“ storniert es wieder. Nachgefragt wird nur, wenn etwas auffällt: mögliche Dublette, neuer Lieferant, geänderte IBAN, unsicherer oder fehlender Vorschlag, Betrag anders als erkannt oder ungewöhnlich hoch, passende Bankzahlung. Dann bucht erst „**Jetzt buchen**“. Ein Doppelklick bucht nicht zweimal. Scheitert das Buchen (zum Beispiel wegen eines geschlossenen Monats), bleiben deine Angaben gespeichert und die Meldung sagt es. „Nur speichern“ legt alles ohne Buchung ab.
   - **Zahlweg:** *Noch nicht bezahlt* bucht eine Verbindlichkeit, die Zahlung folgt. *Bezahlt über …* bucht direkt gegen das Geldkonto, „**Privat bezahlt (Einlage)**“ gegen das Einlagekonto. Konten mit IBAN laufen über den Bankabgleich, Kassen über das Kassenbuch; sie sind hier sichtbar, aber nicht wählbar.
   - **Buchungsdatum:** Ohne Eingabe gilt das Belegdatum (höchstens morgen, Berliner Tag); es muss in einem offenen Monat liegen.
   - **Rechnung in Fremdwährung:** Oben steht zum Beispiel „Rechnung über 20,00 USD, das sind 18,45 €“ mit dem vorgeschlagenen Kurs. „**Kurs übernehmen**“ bestätigt ihn, danach buchst du wie sonst in Euro. Vorgeschlagen wird der Kurs der Quelle aus `Einstellungen → Kurse` (üblich: Durchschnittskurs des Monats) zum Leistungsdatum der E-Rechnung, sonst zum Belegdatum. Einen Tageskurs oder den Kurs der Kreditkarte darfst du für die Umsatzsteuer nur nehmen, wenn das Finanzamt es dir erlaubt hat. Kommt die Rechnung aus dem Ausland ohne deutsche Umsatzsteuer, wähle bei „Umsatzsteuer“ den Eintrag mit § 13b.
   - **Die Bank bucht einen anderen Betrag ab:** Das ist bei Fremdwährung normal. Verknüpfst du Beleg und Zahlung, bucht die Anwendung den Unterschied als Kursdifferenz (Ertrag oder Aufwand aus der Währungsumrechnung). Passende Zahlungen zeigt sie mit dem Unterschied an; im Bankabgleich und im Beleg unter „Zahlungen“ gibt es dafür das Häkchen „**Damit ist der Beleg vollständig bezahlt**“. Bei mehr als 20 % Abweichung lehnt sie ab.
   - **Nicht buchbar** ist der Belegtyp „Sonstiger Beleg“.
   - **Nach der Buchung** sind Kontierung und Lieferantenzuordnung gesperrt; ändern geht nur über Storno.
3. **Bezahlen:** Unter „Zahlungen“ erfasst du Betrag, Skonto, Zahltag und Geldkonto. Der Hinweis „Skonto übernehmen“ schlägt die passende Stufe der Zahlungsbedingung vor; er prüft nichts. Das Skonto mindert Aufwand und Vorsteuer der Belegbuchung anteilig und ist nur ab dem Buchungsdatum der Belegbuchung möglich. Mehr als der offene Betrag ist nicht zahlbar. Ein **Doppelklick legt keine zweite Zahlung an**: Jeder Aufruf des Formulars trägt eine eigene Kennung, ein wiederholtes Absenden wird erkannt.
4. **Stornieren:** „Zahlung stornieren“ und „Buchung stornieren“ erzeugen Gegenbuchungen mit Pflichtbegründung. Die Belegbuchung lässt sich erst stornieren, wenn keine aktive Zahlung mehr besteht. Liegt das Datum in einem geschlossenen Monat, wird die Gegenbuchung im nächsten offenen Monat gebucht und das mitgeteilt.

### Vorschläge, die mitlernen
Der Vorschlag richtet sich nach deinen eigenen Buchungen. Gebucht wird nie von selbst, und kein externer Dienst ist beteiligt.
- **Welcher Lieferant?** Erkannt wird er am zugeordneten Kontakt, sonst an der USt-IdNr., sonst an der bestätigten IBAN, zuletzt am gleichen Namen. Bei bloßem Namen kommt nur die Kategorie, der Steuerschlüssel immer aus dem Beleg.
- **Welche Buchung?** Es zählen die letzten fünf nicht stornierten Buchungen dieses Lieferanten, je Steuersatz die häufigste Kontierung, bei Gleichstand die neueste. Eine einzelne Ausnahme verstellt den Vorschlag also nicht dauerhaft. Ein Buchungstext kommt mit, wenn du ihn mindestens zweimal gleich verwendet hast.
- **Was geht vor?** Die Angaben des Belegs: ausgewiesene Steuer, § 13b und innergemeinschaftlicher Erwerb. Kleinunternehmer bekommen nie Vorsteuer vorgeschlagen, archivierte Kategorien erscheinen nie.
- **Unbekannter Lieferant:** Kommt ein Wort aus den Positionen der E-Rechnung in mindestens zwei deiner Buchungen vor und immer mit derselben Kategorie, wird diese vorgeschlagen, mit der Bitte zu prüfen. Sonst bleibt es bei „Sonstige betriebliche Aufwendungen“.
- **Immer so vorschlagen:** legt die gespeicherte Kontierung eines Belegs für den Lieferanten fest. Das geht mit genau einer Kategorie.
- **Gelerntes vergessen:** Vorgabe und bisherige Buchungen zählen für Vorschläge nicht mehr; die Buchungen selbst bleiben unverändert.

Eine Übersicht aller gelernten Lieferanten mit „Vergessen“ steht unter **Einstellungen → Buchhaltung → Bankregeln**.

### Handbuchung und Privat (`Auswertungen → Journal → Handbuchung`)
Für alles ohne Beleg im System: **Kategorie** (Betrag brutto, Richtung, Steuerschlüssel, Geldkonto) oder **Kontenpaar** (frei, mehrere Zeilen mit Summenprüfung). Schnellwahl **Privatentnahme** und **Privateinlage**. Pflicht sind Datum und Begründung. Die Seite vergibt je Aufruf eine Kennung; zweimal Absenden ergibt eine Buchung. Bei Leistungen nach **§ 13b** und innergemeinschaftlichem Erwerb gibst du den gezahlten Betrag ein (die Rechnung enthält keine Steuer); Steuer und Vorsteuer bucht das System gleich hoch dazu. Kleinunternehmer schulden die Steuer ebenfalls, ziehen sie aber nicht ab. Auch sonst ziehen sie keine Vorsteuer ab: Der Standard der Kategorie bucht den ganzen Bruttobetrag als Ausgabe, ein Vorsteuerschlüssel wird abgelehnt (beim Eingangsbeleg „Vorsteuer nicht abziehbar“ nehmen, so schlägt es das System vor). Das gilt genauso für Bankzuordnung und Kasse. Einfuhrumsatzsteuer geht nur über den Eingangsbeleg (Betrag aus dem Zollbescheid); Sammel- und Steuersystemkonten sind gesperrt. Eine Handbuchung (und eine gelöste Klärbuchung) stornierst du im Journal mit „Gegenbuchen“ und Begründung.

### Buchungen klären (`Auswertungen → Buchungen klären`)
Was der Lauf nicht sicher buchen kann, steht hier mit festem Grund, Hinweis, Quelle, Alter und Aktionen; die Zahl der blockierten Aufgaben erscheint am Menüpunkt. Aktionen je nach Grund:
- **Erneut versuchen** (einzeln, nach Grund oder „Alle erneut versuchen“).
- **Konto nachtragen** (nur Inhaber): fehlende Kontonummer mit Name und Art; wartende Aufgaben werden freigegeben.
- **Im nächsten offenen Monat buchen** (Grund „Monat geschlossen“): bucht mit dem ersten Tag des nächsten offenen Monats; das Belegdatum bleibt.
- **Von Hand auflösen:** eigene Buchungszeilen mit Summenprüfung und Begründung (z. B. Rechnung vor dem Buchführungsbeginn, Vorkasse vor dem Beginn bei Ist-Versteuerung, Differenzbesteuerung).
- **Gutschrift nach Steuerumbuchung** (Ist-Versteuerung): Vorschau mit Zeilen, dann Bestätigung; ändert sich die Vorschau, musst du neu bestätigen. Siehe LIMITATIONEN.
- **One-Stop-Shop einstellen** (Steuer eines anderen EU-Landes): trage ein, seit wann du angemeldet bist, dann bucht das Programm die Rechnungen von selbst.
- **Deutsche Steuer / Ermäßigter Satz des Landes** (19 oder 7 % für einen EU-Privatkunden, obwohl du den One-Stop-Shop nutzt): eine Antwort je Rechnung, auf der Seite OSS-Meldung auch für alle auf einmal. War der Satz falsch, storniere die Rechnung und schreibe sie neu.
- **Erledigen** mit Begründung, wenn der Vorgang von Hand gebucht wurde.
Ein blockierter Vorgang hindert Festschreiben und Zahlungen nie; er wartet nur im Journal. Blockierte Aufgaben werden mit wachsender Wartezeit erneut versucht und haben ein eigenes Budget je Lauf.

### Perioden: schließen, öffnen, übergeben (`Auswertungen → Journal → Perioden`)
- **Schließen:** Monate werden **der Reihe nach** geschlossen (alle Vormonate ab Buchführungsbeginn zuerst, der Monat muss abgelaufen sein). Offene oder blockierte Aufgaben im Monat verhindern das Schließen; die Seite nennt sie mit Link nach „Buchungen klären“. Danach bucht nichts mit Datum in diesem Monat.
- **Wieder öffnen:** jeder Monat mit Pflichtgrund. Wird ein bereits übergebener Monat geöffnet, markiert ihn die Anwendung als **Nachtrag** und verlangt dafür eine Bestätigung; die nächste Übergabe hebt die Markierung auf.
- **An Kanzlei übergeben:** nur aus „Geschlossen“; mit Bestätigungsdialog. Der Knopf setzt nur den Vermerk und erzeugt keine Datei. Den Vermerk samt Datei setzt der DATEV-Stapel (siehe unten); von Hand brauchst du ihn nur, wenn die Kanzlei die Buchungen auf anderem Weg erhält. Übergeben heißt „der Kanzlei gemeldet“, nicht „unveränderbar“; ein Wiederöffnen bleibt mit Grund möglich.
- REST und MCP lesen und schließen Perioden; Wiederöffnen und den Vermerk von Hand gibt es nur hier.

### DATEV-Stapel (`Steuern → DATEV-Stapel`)
Übergibt einen geschlossenen Monat aus dem Journal an die Kanzlei, mit allen Buchungen: Rechnungen, Belege, Zahlungen, Bank, Kasse, Abschreibung, Wertabgaben und Handbuchungen. Es entsteht eine Datei; eine Verbindung zu DATEV gibt es nicht. **Vorerfassung, verbindlich ist die Buchführung der Kanzlei.**

1. **Einrichten:** Beraternummer, Mandantennummer, Debitoren und Bestätigung unter `Einstellungen → DATEV` (6i). Unter „Kreditoren“ auf dieser Seite wählst du Sammelkreditor oder eine Nummer je Lieferant. Den Sammelkreditor braucht auch „je Lieferant“, für Belege ohne zugeordneten Lieferanten. Alle Nummern stimmst du mit der Kanzlei ab.
2. **Vorschau:** Sie nennt alles, was fehlt: Monat nicht geschlossen, offene oder blockierte Buchungsaufgaben, fehlende Angaben. Sie schreibt nichts.
3. **An Kanzlei übergeben:** Der Stapel wird unveränderlich abgelegt, der Monat gilt mit Zeitpunkt als übergeben. Herunterladen kannst du ihn unter „Protokoll“ beliebig oft; neu erstellen lässt er sich nicht.

Das ZIP enthält Buchungsstapel, Debitoren und Kreditoren (bei Nummern je Kunde bzw. Lieferant), Kontenbeschriftungen, `kontensummen.csv` zum Abgleich (Soll und Haben je Konto wie im Journal) und `protokoll.csv` (jede Buchung mit Hinweisen). Begründungen und interne Notizen stehen nicht darin.

- **Nachträge:** Buchst du nach der Übergabe in den Monat (Wiederöffnen als Nachtrag), kommt nur das Neue mit dem nächsten Stapel als eigene Datei „…_Nachtrag“ mit. Eine Meldung erinnert daran.
- **Belege:** „Belege“ lädt ein ZIP mit den Belegdateien zu diesem Stapel. Mit „Beleglinks setzen“ (Voreinstellung) verweist jede Buchung auf ihren Beleg; die Kanzlei liest das Belegpaket vor dem Stapel ein. Die Belegnummer steht zusätzlich im Dateinamen. Hat ein Eingangsbeleg keine Nummer, steht im Stapel stattdessen die Journalnummer seiner Buchung, z. B. `J2026-12`. Was im Archiv fehlt, nennt `fehlende-belege.csv`.
- **Umsteigen vom bisherigen Export:** Was die Kanzlei schon mit dem bisherigen Export bekommen hat, steht nie im Stapel; die Vorschau nennt die Anzahl. Kommt zu einer solchen Rechnung später eine Zahlung oder Gutschrift aus dem Journal, bucht der Stapel die Umsatzsteuer nicht noch einmal um; das Protokoll nennt die betroffenen Buchungen. Hat sie Zahlungen dieser Monate selbst gebucht, kläre vor der Übergabe, ob der Stapel sie noch enthalten soll.
- **Von Hand als übergeben markierter Monat:** Der Stapel verlangt eine Bestätigung, dass die Kanzlei die Buchungen noch nicht hat.
- **Unvollständiges Geschäftsjahr:** Es wird nicht übergeben, bis die Vollständigkeit bestätigt ist.
- **Erster Stapel:** Lass ihn von der Kanzlei probeweise einlesen und mit `kontensummen.csv` vergleichen, bevor du dich darauf verlässt.

Auch per REST (`/api/v1/Accounting/DatevBatch`, Scope `admin`, siehe [API.md](API.md)) und MCP ([MCP.md](MCP.md)).

### Zeitnähe
Auf Journal und „Buchungen klären“ zeigt eine Karte Belege, die länger als 10 Tage ungebucht sind, und Aufgaben, die länger als 10 Tage warten, mit den ältesten Einträgen. Das ist ein Hinweis auf zeitnahe Erfassung, keine Sperre.

### Prüferexport mit Journal
Der Prüferexport (Einstellungen → Prüfung) enthält zusätzlich Journal, Journalzeilen, Konten, Kategorien, Kontierung, Eingangszahlungen und Perioden (je Buchung Soll = Haben), sobald die Firma Buchungen hat. Notizen und Begründungen von Aufgaben fehlen bewusst.

Lesend auch per REST (`/api/v1/Accounting/…`, Scope `read`, siehe [API.md](API.md)) und MCP ([MCP.md](MCP.md)). Einrichten, Einschalten, Nachbuchen, Wiederöffnen und Übergabe von Monaten gibt es nur in der Oberfläche; Buchen, Zahlungen, Handbuchung, Klären und Schließen auch per REST und MCP (Scope `write`).

## 6k. Bank mit Ausgängen, Regeln, fehlende Belege und Kassenbuch

Dieser Teil gilt nur bei **eingeschalteter Buchhaltung** (6j). Ohne sie bleibt der Bankabgleich wie in 6g. Es ist eine **Vorerfassung**: verbindlich ist die Buchführung der Kanzlei.

### Geldkonten je IBAN
Unter **Einstellungen → Buchhaltung → Geldkonten** ordnest du jeder Bank-IBAN ein Geldkonto zu (Bestätigung nötig). Solange eine IBAN aus den Auszügen kein Geldkonto hat, bleiben ihre Umsätze und Zahlungen unter „Buchungen klären“ stehen. Nach der ersten Buchung auf dem Konto ist die Zuordnung gesperrt.

### Auszüge mit Belastungen, Nachlese
- Beim Upload (und beim Kontoabruf) übernimmt die Anwendung nun auch **Belastungen**, **Rückgaben eigener Überweisungen** und die **Salden** des Auszugs. Die Datei selbst wird **unverändert und unveränderlich** im Belegarchiv aufbewahrt (Buchungsbeleg, siehe COMPLIANCE.md).
- Frühere Importe aus der Zeit ohne Buchhaltung enthalten keine Belastungen. Mit der Option **„Nachlese“** im Upload-Formular lädst du dieselbe Datei erneut: Es werden nur die bisher fehlenden Umsätze nachgetragen, Bekanntes bleibt unverändert, eine zweite Nachlese bringt nichts Neues. Beim Kontoabruf gilt dasselbe für einen manuellen Abruf mit frühem Von-Datum.
- Liegt ein Saldo des Auszugs außerhalb des Wertebereichs, wird er verworfen und die Vorschau nennt das als Warnung; er fehlt dann im Saldo-Abgleich. Ob Anfangssaldo plus Umsätze den Endsaldo ergeben, prüft der Import nicht; Abweichungen zeigt der Saldo-Abgleich gegen das Journal.

### Umsatz zuordnen
Auf der Seite **Bankabgleich** filterst du nach Eingängen und Ausgängen. **„Zuordnen“** (bei einem Vorschlag „Ändern“) fragt zuerst: **Wofür war die Zahlung?** Danach erscheinen nur die Felder, die dafür nötig sind:
- **Kunde hat bezahlt** (nur Eingänge): Zahlung auf eine oder mehrere Rechnungen.
- **Beleg vorhanden:** Beleg aus der Liste wählen oder suchen, mit **Skonto**, wenn ein passender Satz gefunden wird. Ist er noch nicht dabei: „**Beleg hochladen**“, am Handy auch „**Beleg scannen**“. Der neue Beleg öffnet sich, und dort wird diese Zahlung zum Verknüpfen angeboten.
- **Kategorie ohne Beleg:** Kategorie suchen (z. B. „parken“), die Umsatzsteuer ist vorausgefüllt. Verlangt die Kategorie einen Beleg, wählst du: „Ja, reiche ich nach“ (die Buchung steht bis dahin unter „Belege fehlen“) oder „Nein, es gibt keinen“. Dann legt die App mit Empfänger und Begründung gleich einen **Eigenbeleg** an, ohne Vorsteuerabzug.
- **Privat:** Entnahme oder Einlage.
- **Steuer:** Zahlung an das Finanzamt oder Erstattung.
- **Zwischen eigenen Konten:** Wähle die Gegenbuchung auf dem anderen Konto; beide Seiten werden gebucht und gepaart.
- **Barkasse:** Abhebung (Belastung → Kasseneingang) oder Einzahlung (Gutschrift → Kassenausgang) für ein Kassenbuch.

Unter „**Aufteilen, Betrag oder Text ändern**“ verteilst du eine Zahlung auf mehrere Zeilen mit Summe und Rest; die Summe darf die Zahlung nicht übersteigen.

Der Dialog sendet den erwarteten Stand mit; hat sich der Umsatz inzwischen geändert, wird nichts gebucht. Ein Doppelklick bucht nur einmal. Eine Zuordnung nimmst du mit **Begründung** (mindestens 10 Zeichen) zurück: die Anwendung bucht gegen. Liegt der Monat der Buchung im geschlossenen Zeitraum, rückt die Gegenbuchung in den nächsten offenen Monat. Rückgaben eigener Überweisungen lassen sich nur umbuchen, nicht einer Kundenrechnung zuordnen.

### Bankregeln
Unter **Einstellungen → Buchhaltung → Bankregeln** legst du Regeln an: Name, Priorität (1 bis 1000), mindestens eine Bedingung (Richtung, eigene IBAN, Gegenkonto-IBAN, Text im Verwendungszweck, Betragsspanne), Kategorie und Steuerschlüssel. Eine Regel **schlägt vor**; der Vorschlag steht in der Umsatzzeile und wird erst mit deiner Bestätigung gebucht. Die IBAN-Bedingungen sind nicht wieder lesbar (nur ein Hash wird gespeichert): beim Ändern bleiben sie ohne Angabe bestehen.
- **Autobuchung** (ab Werk aus): je Regel einschaltbar, mit Obergrenze je Umsatz (höchstens 500 EUR) und ausdrücklicher Bestätigung. Sie bucht nur Ausgaben ohne Belegpflicht, nur passende neue Umsätze ab dem Einschalten und nur, wenn alle Voraussetzungen erfüllt sind (Geldkonto, offener Monat). Jede Regeländerung setzt den Zeitpunkt neu.
- **Die Entscheidung je Umsatz ist endgültig:** Hat eine Autobuchung einen Umsatz einmal erfasst, bucht keine Regel ihn danach erneut, auch nicht nach einer Rücknahme.
- **Gelernt statt Regel:** Passt keine Regel, schlägt die Umsatzzeile die Kategorie vor, die bei den letzten fünf zugeordneten Umsätzen mit derselben Gegenkonto-IBAN und Richtung überwog. „**Regel daraus anlegen**“ macht daraus eine Regel ohne Autobuchung. Bei Gleichstand, Umbuchungen, Zahlungsdiensten (z. B. PayPal) und Umsätzen, die du meist einem Beleg zuordnest, gibt es keinen Vorschlag.
- Das **Trefferprotokoll** der Regel zeigt jeden Vorschlag, jede Autobuchung und jedes Überspringen mit festem Grund.

### Belege fehlen und Eigenbeleg
Unter **Belege → Fehlende Belege** stehen Kategorie-Buchungen von Bank und Kasse, für die die Kategorie einen Beleg verlangt und noch keiner hängt (älteste zuerst). Das ist ein **Hinweis, keine Sperre**; ab sieben Tagen erinnert eine Benachrichtigung, der Zähler steht im Menü.
- **Beleg verknüpfen:** Die Zeile zeigt bis zu drei passende ungebuchte Belege (Bruttobetrag gleich, Belegdatum höchstens 30 Tage vor oder nach der Buchung) und eine freie Suche. Der Bruttobetrag des Belegs muss dem der Buchung entsprechen, und der Beleg muss mindestens so viel Umsatzsteuer ausweisen, wie die Buchung als Vorsteuer abzieht. Sonst nimmst du die Zuordnung zurück und buchst über den Beleg. Es werden keine Skonto-Beträge vorgeschlagen.
- **Beleg hochladen** (am Handy auch „Beleg scannen“)**:** direkt an der Zeile. Passt der neue Beleg nicht zur Buchung, bleibt er unter „Belege“ gespeichert, und die Meldung nennt den Grund.
- **Eigenbeleg:** Für eine **Ausgabe ohne Originalbeleg** erzeugst du einen Eigenbeleg (Datum, Brutto, Empfänger, Begründung, Kategorie): ein PDF als Ersatzbeleg, das im Belegarchiv liegt und auf Wunsch sofort mit der Buchung verknüpft wird. Er berechtigt **nicht zum Vorsteuerabzug**; der Betrag wird brutto als Aufwand gebucht. Für Einnahmen gibt es keinen Eigenbeleg.

### Saldo-Abgleich
Auf der Bankabgleich-Seite vergleicht die Karte **Saldo-Abgleich** je Bankkonto den jüngsten Auszugssaldo mit dem Saldo des Journals zum selben Tag. Bei einer Differenz siehst du, ab wann sie besteht, und welche Umsätze noch offen oder nur zur Hälfte umgebucht sind. Konten ohne Geldkonto sind markiert.

### Kassenbuch (`Bank → Kassenbuch`)

![Kassenbuch eines Monats](screenshots/kassenbuch.png)

- **Starten:** Zähl das Geld, trag den Betrag ein, sag, ob es vom Geschäftskonto oder von dir privat kommt, fertig. Weitere Kassenbücher legst du unter „Kassenbücher verwalten“ an (je Kassenbuch ein eigenes Buchungskonto; ein Konto wird nie neu angelegt).
- **Eintragen:** Oben steht groß, was in der Kasse ist, daneben **Einnahme** und **Ausgabe**. Du trägst Betrag, Wofür und Kategorie ein, bei Bedarf den Steuersatz. Die Nummer läuft je Kassenbuch lückenlos.
- **Beleg:** am Handy scannen, am Computer hochladen. Kann das Programm den Beleg nicht lesen, fragt es nur nach dem Namen des Geschäfts (über 250 € auch nach der Nummer) und übernimmt Tag und Betrag aus dem Eintrag.
- **Aufteilen:** Ein Bon mit 19 % und 7 % oder mit verschiedenen Kategorien wird mit „Auf mehrere Kategorien aufteilen“ ein Eintrag mit bis zu zehn Teilen. Die Seite zeigt, wie viel noch zu verteilen ist.
- **Geld zur Bank bringen** und **Geld von der Bank holen** sind Umbuchungen, keine Einnahmen oder Ausgaben. Die passende Zeile auf dem Kontoauszug bekommt die Kategorie „Umbuchung“. **Der Bestand darf an keinem Tag negativ werden**; ein Eintrag oder Storno, der das verursachen würde, wird abgelehnt. Barzahlungen auf Rechnungen erscheinen in der Monatsliste mit.
- **Storno:** per Gegeneintrag mit Begründung; nichts wird gelöscht oder geändert.
- **Kasse zählen (Kassensturz):** Trag den gezählten Betrag ein oder zähl Scheine und Münzen einzeln. Stimmt er nicht, fragt die Seite, woher der Unterschied kommt; er wird **ohne Steuer** gebucht (Mehrbetrag als Einnahme, Fehlbetrag als Ausgabe). Die Bemerkung gehört zum Zählprotokoll und steht im Prüfer-Export.
- **Monat abschließen** sperrt den ganzen Buchhaltungsmonat, also auch Bank und Belege. Das geht erst, wenn der Monat vorbei ist.
- **Drucken (PDF)** und **Tabelle (CSV)** gibt es je Monat und für das ganze Jahr, mit Nummer, Kategorie, Steuersatz, Bestand, Beleg und Storno.
- **Archivieren** geht nur bei Bestand 0.
- Der Hinweis „Kein Kassensystem“ steht auf der Seite: eine offene Ladenkasse oder Registrierkasse mit Sicherheitseinrichtung ist nicht abgedeckt.

### Zeitnähe, Perioden, Export
Die Karte **Zeitnähe** zählt zusätzlich Bankumsätze, die älter als zehn Tage offen sind, Kassenbücher ohne aktuellen Eintrag und Kassentage mit negativem Bestand. Beim Schließen eines Monats nennt die Anwendung offene Bankumsätze und fehlende Belege des Monats. Der Prüfer-Export enthält die Bank- und Kassentabellen und die Auszugsdateien (Ordner `kontoauszuege/`). Auch per REST ([API.md](API.md)) und MCP ([MCP.md](MCP.md)), einschließlich Kassenbuch archivieren; Geldkonto-Zuordnung und Autobuchung gibt es dort nicht.

---

## 6m. Finanzübersicht (`Auswertungen → Finanzübersicht`)

Diese Seite braucht **keine eingeschaltete Buchhaltung**. Sie rechnet aus Rechnungen, Zahlungen und Belegen:
- **Einnahmen, Ausgaben, Ergebnis je Monat:** Einnahmen nach Zahlungseingang, Ausgaben nach Belegdatum, beides netto (Kleinunternehmer: Ausgaben brutto).
- **Umsatzsteuer vorausplanen:** je Voranmeldungszeitraum Umsatzsteuer, Vorsteuer, voraussichtliche Zahlung oder Erstattung und der Abgabetag. Zwischen Ist und Soll schaltest du um; Zeitraum und Dauerfristverlängerung kommen aus Einstellungen → Buchhaltung (sonst vierteljährlich).
- **EÜR vorbereiten:** was vor dem Abschluss noch offen ist (Belege ohne Betrag, ungeprüft, ohne Steuerangabe oder in Fremdwährung ohne Kurs, Entwürfe, unbezahlte Rechnungen), und **vermutlich fehlende Belege**: Lieferanten, die fast jeden Monat eine Rechnung schicken, mit den Monaten, in denen keine da ist.
- **Größte Lieferanten** des Jahres.

Das ist eine **Schätzung**, keine Anlage EÜR und keine Voranmeldung. Abschreibungen, private Anteile, Bankgebühren, § 13b und Zahlungen ohne Beleg fehlen. „CSV herunterladen“ gibt die Monatstabelle aus.

### Kostenstellen (`Auswertungen → Alle Auswertungen → Kostenstellen`)
Damit siehst du, was ein Bereich bringt und was er kostet, zum Beispiel Werkstatt und Laden.

1. **Anlegen:** unter **Einstellungen → Kostenstellen** mit Name und, wenn du magst, Nummer. Vorher siehst du nirgends ein Feld dafür.
2. **Zuordnen:** an der Rechnung (im Editor oder auf der Rechnung selbst), am Beleg, an sonstigen Einnahmen und an regelmäßigen Ausgaben. Das geht auch später noch, selbst bei festgeschriebenen Rechnungen. Kunden sehen die Kostenstelle nie. Hatte der letzte Beleg eines Lieferanten eine Kostenstelle, schlägt die Belegseite sie vor. Du übernimmst sie mit einem Klick.
3. **Auswerten:** je Kostenstelle Einnahmen, Ausgaben und Ergebnis für Monat, Quartal, Jahr oder einen freien Zeitraum, alles netto. Was keine hat, steht unter „Ohne Kostenstelle“. Ein Klick auf die Anzahl zeigt die Belege. Die Liste gibt es auch als CSV.

Brauchst du eine Kostenstelle nicht mehr, archiviere sie. Löschen geht nur, solange sie niemand benutzt. Übergibst du Buchungen an DATEV, steht dort die Nummer (ohne Nummer der Name) im Feld KOST1. Sag deiner Kanzlei, welche Nummern du benutzt.

## 6l. Anlagen, EÜR, Umsatzsteuer-Werte und ZM (Menü „Steuern“)

Diese Seiten gibt es nur bei eingeschalteter Buchhaltung. **Alles hier ist eine Vorerfassung, verbindlich ist die Buchführung der Kanzlei.** Die Anwendung übermittelt nichts an das Finanzamt; sie liefert Werte, die du mit deinem Steuerberater abgleichst. Jede Ansicht trägt den Hinweis; Jahre, in denen die Buchführung nicht am 1. Januar begann, tragen zusätzlich „unvollständig, nicht zur Abgabe“. Keine Steuerberatung.

### Anlagen (`Steuern → Anlagen`)
- **Anlagegut anlegen:** aus einem Kandidaten (eine Belastung für eine Anschaffung, die du in der Bankzuordnung, im Kassenbuch oder beim Beleg einer Anlagekategorie wie „Büroeinrichtung“ zugeordnet hast; die Anschaffungskosten sind der Nettobetrag der Zeile abzüglich Skonto, egal ob du das Skonto vor oder nach dem Anlegen buchst), von Hand (Konto, Datum, Betrag) oder als **Altbestand** (echtes Kaufdatum und echte Anschaffungskosten, dazu der Restbuchwert zum Übernahmetag, der Übernahmemonat und die Restmonate; die Eröffnung bucht gegen die Saldenvorträge). Je Zeile gibt es höchstens ein Anlagegut.
- **Methode:** linear (Nutzungsdauer in Monaten; der Anschaffungsmonat zählt voll), geringwertig (bis 800 Euro netto, im Anschaffungsjahr voll abgeschrieben) oder Sammelposten (über 250 bis 1.000 Euro netto, über fünf Jahre je ein Fünftel). Ein Vorschlag richtet sich nach dem Betrag; die Wahl triffst du mit der Kanzlei. Im selben Jahr sind Sammelposten und geringwertige Güter über 250 Euro nicht mischbar. Betrag, Datum und Methode lassen sich später nicht ändern: Korrektur = Anlagegut stornieren (nur ohne gebuchte AfA) und neu anlegen.
- **Abgang:** Verkauf oder Verschrottung mit Datum und Grund. Die Anwendung bucht die AfA bis einschließlich Abgangsmonat und den Restbuchwert als Betriebsausgabe; den Verkaufserlös buchst du als Einnahme mit der Kategorie „Anlagenverkauf“. Der Abgang lässt sich nicht zurücknehmen.
- **AfA-Lauf (`Steuern → Anlagen`, Knopf „AfA-Lauf“):** Die Vorschau zeigt je Anlagegut den Betrag und die Konten und die Güter, die ausgelassen werden (mit Grund, etwa „Vorjahr fehlt“ oder „Konto fehlt“; Handlungsbedarf ist rot markiert). Gebucht wird zum 31.12., **frühestens am 30.12.**, wenn der Dezember offen ist; die Anwendung fragt vorher nach. Jedes Anlagegut wird je Jahr nur einmal abgeschrieben, auch bei Doppelklick oder zwei Fenstern. Buchst du nach dem Lauf noch Skonto zu einem Anlagenkauf, bucht ein weiterer Lauf des Jahres den Unterschied (als negative AfA, wenn zu viel abgeschrieben war); ist der Dezember schon geschlossen oder fällt die Zahlung ins neue Jahr, gleicht das neue Jahr aus. Zurücknehmen kannst du die AfA je Anlagegut, solange der Dezember offen ist.
- **Anlagenverzeichnis:** Die Liste zeigt je Anlagegut den Plan je Jahr (geplant und gebucht) und die Ereignisse. Die Jahresübersicht (Beginn, Zugang, AfA, Abgang, Ende) mit den Zeilen der Anlage AVEÜR und dem Verzeichnis der geringwertigen Güter über 250 Euro liefern REST und MCP (`AssetRegister`, `get_asset_register`).
- **Hinweise:** In der Perioden-Ansicht und in der Vorschau steht, wenn eine Anschaffung noch ohne Anlagegut ist (kein Blocker). Die Vorschau nennt auch Gutschriften des Lieferanten auf Anlagekonten: Sie mindern die Anschaffungskosten nicht von selbst. Storniere das Anlagegut und lege es von Hand mit dem geminderten Betrag neu an.

### Wertabgabe (`Steuern → Wertabgabe`)
Für die private Nutzung oder Entnahme betrieblicher Gegenstände: Kategorie, Tag, Nettobetrag (den du ansetzt; es gibt keine 1-%-Automatik und kein Fahrtenbuch) und eine Begründung. Die Vorschau zeigt Umsatzsteuer und Brutto; die Steuer wird sofort fällig (auch bei Ist-Versteuerung) und erscheint in den Kennzahlen 81 bzw. 86. Bei Kleinunternehmern (§ 19 UStG) wird ohne Umsatzsteuer und ohne Kennzahl gebucht. Frage deinen Steuerberater, ob und mit welchem Betrag.

### Einstellungen (`Einstellungen → Buchhaltung`)
Je Geschäftsjahr: Voranmeldungszeitraum (monatlich oder vierteljährlich), Dauerfristverlängerung und die festgesetzte Sondervorauszahlung (nur in vollen Euro), jeweils mit einem Vorschlag (ein Elftel der Vorauszahlungen des Vorjahres) und dem Rundungshinweis. Nach dem ersten als übermittelt markierten Wert des Jahres sind Zeitraum und Dauerfrist gesperrt; die Sondervorauszahlung lässt sich nur mit Begründung ändern. Dazu der Meldezeitraum der ZM und „Neue Standardkonten übernehmen“ (legt fehlende Konten und Kategorien für Anlagen und Wertabgabe an).

### Umsatzsteuer vorbereiten (`Steuern → Umsatzsteuer`)

![Umsatzsteuer vorbereiten, Schritt „Zahlen“](screenshots/umsatzsteuer.png)

Die Seite führt in sechs Schritten durch die Voranmeldung und öffnet den Zeitraum mit der ältesten offenen Frist (ein anderer lässt sich oben wählen):

1. **Belege buchen:** noch nicht gebuchte Rechnungen und Belege des Zeitraums und Buchungen, die eine Angabe von dir brauchen.
2. **Zahlungen zuordnen:** offene Bankumsätze. Ignorierte Umsätze nennt die Seite getrennt, sie sind nicht gebucht.
3. **Fehlende Belege:** Zahlungen, zu denen noch ein Beleg fehlt.
4. **Zahlen ansehen:** was du zahlst oder zurückbekommst, mit Umsatzsteuer, Vorsteuer und Hinweisen.
5. **Abgeben:** die Werte je Kennzahl zum Eintragen in „Mein ELSTER“ oder für die Kanzlei, auch als CSV. **Das Programm sendet nichts an das Finanzamt.** Danach hältst du mit „Als übermittelt markieren“ fest, dass du abgegeben hast; erst dann verschwindet der Zeitraum von der Startseite.
6. **Abschließen:** schließt nach einer Bestätigung die Monate des Zeitraums. Das geht nur der Reihe nach, nach Ende des Zeitraums und ohne offene Buchungen; fehlende Belege oder offene Zahlungen nennt die Bestätigung nur als Hinweis.

**Mitten im Jahr umgestiegen?** Hast du eine Voranmeldung schon im alten Programm oder über die Kanzlei abgegeben, klickst du unten auf der Seite beim Zeitraum auf **„Schon woanders abgegeben“**. Startseite, Checkliste und Fristhinweise erinnern dann nicht mehr daran. „Rückgängig“ holt den Zeitraum zurück.

Offene Punkte halten dich nicht auf („Trotzdem weiter“). Die Zahlen sind dieselben wie unter Auswertungen → Alle Auswertungen → Umsatzsteuer-Voranmeldung.

### OSS-Meldung (`Steuern → OSS-Meldung`)
Für Verkäufe an Privatkunden in anderen EU-Ländern, wenn du beim One-Stop-Shop (OSS) angemeldet bist. Das geht auch ohne eingeschaltete Buchhaltung.

1. **Einstellen** (`Einstellungen → Buchhaltung`, nur Inhaber): „Ich nutze den One-Stop-Shop seit“ und ob du überwiegend Dienstleistungen oder Waren verkaufst. Die Art gilt für alle Positionen ohne eigene OSS-Kategorie. Gib die Steuersätze der Länder unter `Einstellungen → Belege` frei.
2. **Rechnungen schreiben** wie immer: Land des Kunden, keine USt-IdNr., Steuersatz des Landes. Es zählt der Tag der Leistung. Mit Buchhaltung landet die Steuer auf eigenen Konten und nicht in der deutschen Voranmeldung.
3. **Nachfragen beantworten:** Steht auf einer Rechnung deutsche Steuer, obwohl im Land ein anderer Satz gilt, fragt das Programm nach. Solange eine Antwort fehlt, kannst du nicht abgeben.
4. **Abgeben:** Nach dem Quartal siehst du die Zahlen je Land und Steuersatz, Berichtigungen früherer Quartale und die Frist (letzter Tag des Folgemonats, auch am Wochenende). Lade die Datei im Portal des Bundeszentralamts für Steuern hoch oder tippe die Zahlen ab. **Das Programm sendet nichts.** Auch ohne Umsatz ist eine Nullmeldung nötig.
5. **Als abgegeben markieren.** Ändert sich danach noch etwas, zeigt die Seite das an. Gutschriften zu schon gemeldeten Quartalen stehen von selbst als Berichtigung in der nächsten Meldung.
6. **Zahlung zuordnen:** Die Überweisung an das BZSt ordnest du im Bankabgleich der Kategorie „OSS-Zahlung an das Bundeszentralamt für Steuern“ zu.

Grenzen: [LIMITATIONEN.md](LIMITATIONEN.md), Abschnitt „One-Stop-Shop“.

### Auswertungen (`Auswertungen → Alle Auswertungen`)

![BWA mit Zusammenfassung in Worten](screenshots/bwa.png)

Alle Auswertungen stehen auf einer Seite, in drei Gruppen: **Wie läuft das Geschäft?**, **Für das Finanzamt** und **Für die Steuerberatung**. Jede Karte zeigt gleich die wichtigste Zahl. Oben suchst du nach dem Namen, den du kennst, zum Beispiel „BWA“, „GuV“, „OP-Liste“ oder „Kontenblatt“. Im Menü links stehen nur die häufigen Seiten, alte Lesezeichen gelten weiter.

- **BWA:** Was blieb übrig, und wofür ging das Geld weg? Oben steht die Antwort in Sätzen, darunter ein Diagramm mit Umsatz und Ergebnis je Monat und die Tabelle: Zeitraum, aufgelaufen seit Jahresanfang, Vorjahr, Abweichung und Anteil an der Gesamtleistung. Du wählst Monat, Quartal oder Jahr. Tippe auf eine Zeile, dann auf ein Konto, dann auf eine Buchung, und du bist beim Beleg. Es zählt das Datum der Rechnung, nicht der Tag der Zahlung (bei Ist-Versteuerung auch). Unter der Tabelle steht, was noch fehlen kann, zum Beispiel nicht gebuchte Belege oder die Abschreibung. Konten ohne feste Zeile stehen unter „Noch nicht zugeordnet“ und zählen mit.
- **Warum BWA und EÜR verschieden sind:** Die Jahresansicht rechnet den Unterschied vor, zum Beispiel noch nicht bezahlte Rechnungen oder die Umsatzsteuer, die nur in der EÜR zählt.
- **Gewinn- und Verlustrechnung:** dieselben Zahlen, geordnet wie im Jahresabschluss. Ein Entwurf für die Kanzlei. Wer eine EÜR abgibt, braucht keine GuV.
- **Kontenblatt:** ein Konto wählen und alle Buchungen mit laufendem Saldo sehen. Du kommst auch aus „Summen und Salden“ mit einem Klick dorthin.
- **PDF und CSV:** BWA, GuV, EÜR, Umsatzsteuer, ZM, Summen und Salden, Kontenblatt und Offene Posten lädst du oben auf der Seite herunter. Die PDFs tragen dein Logo und deine Farbe. Sie sind nicht das amtliche Formular.
- **An Steuerberatung senden:** Zeitraum und Auswertungen wählen, E-Mail ansehen, senden. Die Adresse hinterlegst du einmal dort oder unter Einstellungen → Buchhaltung. Auf Wunsch geht der Vormonat jeden Monat von selbst hinaus, den Tag wählst du. Das ist **ausgeschaltet**, bis du es einschaltest. Klappt ein Versand nicht, bekommst du eine Benachrichtigung und sendest von Hand.

Ohne eingeschaltete Buchhaltung erklären die Seiten, was fehlt, und führen mit einem Knopf zur Einrichtung. Finanzübersicht, Offene Posten, Umsätze und Ausgaben und die Planung gehen auch ohne.

Die einzelnen Steuerberichte:
- **EÜR:** Jahr und Formularjahr wählen. Je Zeile der Anlage EÜR (Zeile, Kennzahl, Spalte) der Betrag in Euro und Cent, darunter die Buchungen als Aufriss mit Link ins Journal. Zahlungsbezogen: eine Rechnung zählt, wenn sie bezahlt ist, Teilzahlungen anteilig. Was sich nicht sicher zuordnen lässt, steht als **Klärposten**; solange einer offen ist, ist der Bericht „unvollständig“. Zeilen mit „ungeprüft“ sind eine eigene Einordnung. Der Vordruck 2027 ist noch nicht veröffentlicht (Stand 30.12.2026): Das Jahr 2027 rechnet die Anwendung nach dem Vordruck 2026 und sagt das im Bericht. Ohne Tabelle für das Formularjahr zeigt die Seite die Werte je EÜR-Schlüssel. Druckansicht und CSV stehen bereit.
- **Zehn-Tage-Regel:** Zahlungen zwischen dem 22.12. und dem 10.01. für regelmäßig wiederkehrende Posten oder die Umsatzsteuer werden mit einem Zieljahr vorgeschlagen. Du bestätigst jede Buchung mit dem Fälligkeitstag (nie automatisch) oder widerrufst die Entscheidung.
- **Umsatzsteuer:** Zeitraum wählen. Die Seite zeigt die Zeilen und Kennzahlen des Vordrucks USt 1 A des Jahres (2026 und 2027; die Zeilen 2027 tragen „ungeprüft“, bis sie am Vordruck selbst verglichen sind): Bemessungsgrundlagen in vollen Euro (abgeschnitten, der Cent-Wert steht darunter, die Rundung ist als „ungeprüft“ markiert), Steuer in Cent, Kennzahl 83 (Rest), Fälligkeit (mit Hinweis, dass Landesfeiertage nicht berücksichtigt sind), Hinweise je Rechnung und die Sondervorauszahlung. Die Umsätze von Kleinunternehmern (Kennzahl 48) stehen dort nicht.
- **ZM:** Zeilen je USt-IdNr. und Art (L = Lieferung, S = sonstige Leistung) in vollen Euro; Rechnungen ohne gültige USt-IdNr. stehen als Klärposten. Die Schaltfläche „CSV für das Portal“ erzeugt die Importdatei (UTF-8, Komma), sobald nichts zu klären ist und der Meldezeitraum zu Ende ist; die „Prüfansicht“ als CSV gibt es jederzeit. Du lädst die Datei selbst im Portal hoch.
- **Kurzauswertung:** Einnahmen und Ausgaben je Kategorie und Monat mit Vorjahr und Summe (gleich dem Überschuss der EÜR), nach dem Tag der Zahlung. Für das Ergebnis nach Rechnungsdatum gibt es die BWA.
- **Summen und Salden:** je Konto Vortrag (nur Bestandskonten), Soll, Haben und Saldo. Der Knopf **Journal-Export** lädt das Jahr für die Kanzlei als ZIP: Buchungssätze (Soll an Haben), Journalzeilen, Saldenliste, Kontenplan und eine LIESMICH. Netto und Steuer stehen getrennt; beim Einlesen in DATEV muss die Automatik der Konten aufgehoben werden. Zum Einlesen in DATEV ist der DATEV-Stapel gedacht. Was schon übergeben wurde, ist gekennzeichnet.
- **Als übermittelt markieren:** Nachdem du eine Voranmeldung, ZM oder EÜR selbst abgegeben hast, hältst du die Werte hier fest (erst nach Ende des Zeitraums, mit Bestätigung). Es ist ein Merker, keine Übermittlung. Ändert eine spätere Buchung einen Wert, zeigt die Seite „berichtigte Meldung nötig“ mit der Differenz je Zeile; die Berichtigung markierst du erneut.
- **Gut zu wissen:** Wird eine bezahlte Buchung ohne Ersatz storniert, erscheint ein Klärposten im Jahr der Zahlung. Die Kennzahlen 45 und 60 sind bei Ist-Versteuerung vorläufig nach dem Rechnungsdatum gemeldet; kläre den Zeitpunkt mit dem Steuerberater. Auch per REST ([API.md](API.md)) und MCP ([MCP.md](MCP.md)).

---

## 6n. Lager (Menü „Lager“)

Für alle, die wissen wollen, was noch da ist. Ein kleiner Zähler je Artikel, keine Warenwirtschaft.

### Einschalten
`Produkte → Artikel öffnen → „Lagerbestand führen“` ankreuzen und speichern. Freiwillig dazu: **Mindestbestand** (ab dieser Menge gilt der Artikel als „bald leer“), **EAN/GTIN** und, sobald es Lagerorte gibt, der **Lagerort**, an dem der Artikel normalerweise liegt. Sobald der erste Artikel eingeschaltet ist, erscheint links der Menüpunkt **Lager**. Nach dem Speichern gibst du gleich an, wie viel gerade da ist: Das ist der Anfangsbestand. Leistungen wie „Montagestunde“ lässt du aus.

### Was von selbst passiert
- **Rechnung festschreiben** zieht die Menge ab. Entwürfe, Angebote, Auftragsbestätigungen, Proforma, Lieferscheine und Abschlagsrechnungen ändern nichts; bei Abschlägen zieht erst die Schlussrechnung ab.
- **Storno** bringt die Menge zurück, eine **Teilgutschrift** nur bei gleichem Preis und gleicher Einheit. Ein anderer Preis gilt als Nachlass.
- **Zu wenig da?** Die Rechnung geht trotzdem durch. Du bekommst einen Hinweis, der Bestand steht unter null, und einmal Zählen bringt ihn in Ordnung.
- Abgezogen wird nur, wenn der Artikel in der Position **ausgewählt** wurde (nicht von Hand eingetippt) und die Einheit dieselbe ist wie am Artikel.

### Zugang, Abgang, Zählen, Umlagern
Unter `Lager → Bestand` den Artikel antippen oder seinen Code scannen. Vier Knöpfe: **Zugang** (Ware ist gekommen), **Abgang** (verbraucht, kaputt), **Zählen** (du gibst an, was wirklich da ist) und **Umlagern** (von einem Ort an einen anderen). Darunter steht der Verlauf. Eine Buchung lässt sich nicht ändern oder löschen; bei einem Fehler zählst du neu.

### Lagerorte (`Lager → Lagerorte`)
Einen Ort anlegen oder gleich eine Reihe, zum Beispiel „Regal A, Fach“ von 1 bis 12. Jeder Ort bekommt einen kurzen Code, den du ändern kannst. Orte sind freiwillig: Ohne Orte wird der Artikel einfach gesamt gezählt. Verkäufe gehen vom Lagerort des Artikels ab; ist keiner eingetragen, stehen sie unter „Ohne Ort“. Archivieren geht nur, wenn der Ort leer ist.

### Etiketten drucken (`Lager → Etiketten`)
1. Artikel oder Lagerorte auswählen und die Anzahl eintragen.
2. Bogen oder Rolle wählen (die Bezeichnungen stehen auf der Packung) oder **Eigene Maße** eingeben. Ist der Bogen schon angefangen, tippst du in der Vorschau auf das erste freie Etikett.
3. **PDF öffnen** und drucken. Im Druckdialog **„100 %“ oder „Tatsächliche Größe“** wählen, nie „An Seite anpassen“, sonst stimmen die Maße nicht.

Vor dem ersten echten Bogen das **Testblatt** auf normales Papier drucken und gegen den Bogen halten. Sitzt es schief, verschiebst du den Druck in Millimetern; die Einstellung merkt sich der Browser. Der aufgedruckte Preis ist immer der Endpreis, den deine Kunden zahlen.

### Scannen
Ein Handscanner (USB oder Bluetooth), der wie eine Tastatur tippt, reicht: Ins Feld „Code scannen oder suchen“ scannen, der Artikel oder Ort öffnet sich. Mit der Handykamera scannst du den **QR-Code** des Etiketts; dafür muss `APP_BASE_URL` gesetzt sein, weil der QR-Code dann den Link enthält.

---

## 6o. Lieferanten bezahlen, regelmäßige Ausgaben und Geldvorschau (Menü „Bank“ und „Belege“)

Alle drei Seiten gehen auch ohne eingeschaltete Buchhaltung. Ausgaben aus Kontoauszügen kommen aber nur mit eingeschalteter Buchhaltung ins Programm (6k); ohne sie meldet es nur fehlende Belege, keine fehlenden Zahlungen, und die Umsatzsteuer fehlt in der Vorschau.

### Lieferanten bezahlen
1. Offene Belege ankreuzen, das eigene Konto und den Tag wählen (heute bis in 90 Tagen). Läuft noch eine Skontofrist, ist der niedrigere Betrag vorgeschlagen.
2. **Datei erstellen** und herunterladen (SEPA-Format pain.001.001.09).
3. Datei im Onlinebanking hochladen, prüfen und freigeben. **Das Programm überweist nichts selbst.**

Der Beleg steht danach auf „Überweisung vorbereitet“ und lässt sich nicht in eine zweite Datei nehmen. Bezahlt ist er erst, wenn die Bankzahlung zugeordnet ist (ohne Buchhaltung: „Als bezahlt vermerken“ am Beleg).
- **Andere IBAN als beim letzten Beleg:** Du musst bestätigen, dass sie stimmt. Frag im Zweifel beim Lieferanten nach, aber nicht über die Kontaktdaten auf der neuen Rechnung.
- **Zurücknehmen:** eine einzelne Überweisung oder die ganze Datei. Die Datei lässt sich dann nicht mehr herunterladen. Hast du sie schon hochgeladen, lösche sie zuerst im Onlinebanking, sonst wird doppelt bezahlt.
- Nicht auswählbare Belege nennen den Grund, zum Beispiel fehlende IBAN, Fremdwährung oder Lastschrift.

### Regelmäßige Ausgaben
Am Beleg oder an einer Bankzahlung **„Kommt regelmäßig“** wählen, Rhythmus prüfen, speichern. Kommt derselbe Lieferant mehrfach mit ähnlichem Betrag vor, schlägt die Seite ihn von selbst vor.
- Eintreffende Belege und Zahlungen ordnet das Programm dem Termin zu: gleicher Lieferant, Betrag höchstens 15 % anders, Datum nah am Termin (monatlich 15, vierteljährlich 30, jährlich 45 Tage). **Gebucht wird dabei nichts.**
- Fehlt zehn Tage nach dem Termin etwas, steht es unter „Das steht an“ und in den Benachrichtigungen. Eine Zahlung gilt erst als fehlend, wenn deine Kontoauszüge weit genug reichen.
- Kommt einmal nichts, wähle am Termin **„Fällt aus“**. **Pausieren** und **Beenden** stehen oben.
- **Kündigungsfrist merken:** eine freie Notiz mit Erinnerungsdatum. Das Programm rechnet keine Fristen aus.

### Geldvorschau

![Geschätzter Kontostand je Woche](screenshots/geldvorschau.png)

Eine **Schätzung** des Kontostands für die nächsten drei Monate, je Woche als Balken und in der Liste. Ein Klick auf eine Woche zeigt jede einzelne Zahl. Enthalten sind Bank und Kassenbuch, offene Rechnungen und Belege nach Fälligkeit (ohne Fälligkeit nach 14 Tagen), Abos, regelmäßige Ausgaben und, mit Buchhaltung, die Umsatzsteuer.
- **Kontostand:** aus dem jüngsten Kontoauszug oder von dir eingetragen; der neuere gilt. Fehlt er, fragt die Seite danach.
- **Überfällige Rechnungen** zählen nicht mit und stehen getrennt darunter, ebenso erwartete Umsatzsteuer-Erstattungen.
- Löhne, Einkommensteuer, Kredite und Privatentnahmen kennt das Programm nur, wenn du sie als regelmäßige Ausgabe anlegst.

## 6p. Fahrten & Reisen (`Belege → Fahrten & Reisen`)

Für dich als Unternehmer, bei eingeschalteter Buchhaltung.
1. **Fahrt eintragen:** Tag, von, nach, Zweck, Kilometer einfach und „hin und zurück“. Der nächste gleiche Weg geht mit **„Letzte Fahrt wiederholen“**.
2. **Reise eintragen:** Beginn und Ende mit Uhrzeit, Ort und Zweck. Die Verpflegungspauschale wird ausgerechnet. War Essen im Hotel- oder Tagungspreis enthalten, kreuzt du es an; es wird abgezogen.
3. **Buchen:** Am Monatsende ein Knopf je Monat. Er erzeugt einen Eigenbeleg (PDF) und bucht ihn als Ausgabe über eine Privateinlage, ohne Vorsteuer. Danach ist der Eintrag fest. Ist der Monat schon abgeschlossen, fragt die Seite nach dem Buchungstag.

| Sätze 2026 und 2027 | Betrag | Quelle |
|---|---|---|
| Privates Auto, je km | 0,30 € | [§ 5 BRKG](https://www.gesetze-im-internet.de/brkg_2005/__5.html), [§ 9 EStG](https://www.gesetze-im-internet.de/estg/__9.html) Abs. 1 Nr. 4a |
| Anderes Motorfahrzeug (z. B. Motorrad), je km | 0,20 € | wie oben |
| Verpflegung, ganzer Tag (24 Stunden) | 28 € | [§ 9 EStG](https://www.gesetze-im-internet.de/estg/__9.html) Abs. 4a |
| An- und Abreisetag, oder über 8 Stunden ohne Übernachtung | 14 € | wie oben |
| Abzug je enthaltenem Essen | Frühstück 20 %, Mittag und Abend je 40 % von 28 € | wie oben |

- **Firmenwagen:** kein Kilometergeld, seine Kosten sind schon gebucht.
- **Hotel, Bahn, Parken:** nicht hier, sondern als normaler Beleg.
- **Ausland:** Den Satz des Landes trägst du aus der jährlichen Liste des Bundesfinanzministeriums ein.
- **Länger als drei Monate am selben Ort:** Die Seite weist darauf hin, dass die Pauschale dann entfallen kann. Sie kürzt nicht selbst.
- **Falsch gebucht?** Am Beleg stornieren, dann hier „Stornierte Einträge wieder freigeben“, ändern und neu buchen.

## 6q. Projekte und Zeiten (`Projekte`)

![Projekt mit laufender Uhr, Budget und offenen Zeiten](screenshots/projekt.png)

Ein Projekt ist ein Auftrag mit Anfang und Ende, zum Beispiel „Badsanierung“ oder „Neue Webseite“. Es sammelt alles, was dazugehört, und zeigt, ob es sich lohnt. Es steht auf keiner Rechnung, nur auf dem Stundennachweis.

### Projekt anlegen

**Projekte → „Projekt anlegen“** oder das Plus oben. Pflicht ist nur der Name. Wenn du magst, kommen Kunde, Nummer, Farbe, Zeitraum, Stundensatz, Budget in Stunden oder Euro und eine Notiz dazu. Der **Stundensatz** am Projekt gilt für neue Zeiten; 0 € heißt, die Stunden werden nicht berechnet. Ohne Angabe nimmt das Programm den Satz, den du zuletzt bei diesem Kunden benutzt hast.

### Die Projektseite

- **Oben** stehen erfasste Stunden, was noch abzurechnen ist, Umsatz und Ergebnis, darunter die Balken für dein Budget. Ab 80 % wird der Balken gelb, über 100 % rot. Das Budget in Euro wird vom Wert deiner abrechenbaren Stunden und von den Kosten verbraucht.
- **Ergebnis** ist Umsatz minus Kosten, beides netto. Umsatz sind fertige Rechnungen, Kosten sind Belege und Fahrten. Deine eigene Arbeitszeit zählt nicht als Kosten.
- **Von hier aus** startest du die Uhr, trägst Zeiten ein, rechnest ab, schreibst Angebote und Rechnungen (Kunde und Projekt sind schon gewählt) und ordnest Belege zu.
- **Fertig?** Mit „Projekt abschließen“ verschwindet das Projekt aus allen Auswahlfeldern, die Zahlen bleiben. Löschen geht nur, solange nichts daran hängt.

Sobald es ein aktives Projekt gibt, kannst du es auch an Rechnung, Angebot, Auftragsbestätigung, Beleg, Fahrt und Aufgabe wählen, selbst nachträglich an einer festgeschriebenen Rechnung. Wird aus dem Angebot eine Rechnung, wandert das Projekt mit.

### Zeiten erfassen (`Projekte → Zeiten`)

1. **Uhr:** „Uhr starten“, Projekt oder Kunde und Tätigkeit wählen. Die Uhr läuft auch bei geschlossener Seite weiter und steht oben in der Kopfleiste, dort hältst du sie an. Eine angefangene Minute zählt voll.
2. **Woche:** Je Zeile Projekt und Tätigkeit, je Spalte ein Tag. Du tippst direkt in die Zelle: `1:30`, `1,5` oder `90 min`. Leeren löscht den Eintrag.
3. **Zeit eintragen:** für einen einzelnen Eintrag mit Tag und Dauer; Start und Ende sind freiwillig. Ohne Haken bei „Dem Kunden berechnen“ bleibt die Zeit nur zur Übersicht.
4. **Liste:** filtern nach Projekt, Kunde, Person, Stand und Zeitraum. Dort gibt es auch die **CSV-Datei** und den **Stundennachweis** als PDF für den Kunden, ohne Beträge.

Gibt es mehrere Benutzer, gehört jede Zeit dem, der sie einträgt; du kannst auch für jemand anderen eintragen.

### Abrechnen

Im Reiter **„Abrechnen“** oder auf der Projektseite: Kunde wählen, dazu bei Bedarf nur ein Projekt. Die Positionen fasst du **je Tätigkeit**, **je Tag** oder als **eine Summe** zusammen. Mit Haken hängt der Stundennachweis als PDF an der Rechnung. Es entsteht ein Entwurf, den du prüfst und festschreibst wie jede Rechnung.

Jede Zeit wird nur einmal berechnet. Nach „Entwurf verwerfen“ ist sie wieder offen, nach einem Storno der Rechnung gibst du sie auf der Seite wieder frei. **Rundung:** Minuten werden zu Stunden mit drei Nachkommastellen (20 Minuten = 0,333), dann mal Satz, kaufmännisch auf den Cent. 20 Minuten zu 90 € sind deshalb 29,97 €; so steht es auch auf der Rechnung. Zusammengefasste Positionen runden nur einmal und können deshalb um einen Cent abweichen.

## 6r. Aufgaben (`Start → Aufgaben` oder `Projekte → Aufgaben`)

Oben schreibst du, was zu tun ist, auf Wunsch mit Datum, und tippst auf **Anlegen**. Mit **„Notiz, Wiederholung“** kommt mehr dazu. Darunter stehen Überfällig, Heute, Später und Ohne Datum.
- **Abhaken:** ein Klick auf das Kästchen. **„Rückgängig“** holt die Aufgabe zurück. Erledigte stehen eingeklappt ganz unten.
- **Wiederholung:** Beim Abhaken entsteht gleich die nächste Aufgabe für den nächsten Monat, das nächste Vierteljahr oder das nächste Jahr.
- **Meldung:** Am Tag der Aufgabe meldet sich die Glocke. Abwählen kannst du das unter Einstellungen → Benachrichtigungen.
- **Beim Kunden, an der Rechnung, am Angebot oder am Beleg** gibt es die Karte „Aufgaben“ mit **„Aufgabe anlegen“**. Die Aufgabe steht dann dort und in der Liste.

## 6s. Jahreswechsel (`Steuern → Jahreswechsel`)

Eine Liste, die dich durch das Jahresende führt. Ein grüner Haken heißt: Die Software hat nachgesehen, der Punkt ist erledigt. Bei offenen Punkten steht, was fehlt, und ein Knopf führt zur richtigen Seite. „…“ heißt: Das geht erst später, zum Beispiel die Kasse am 31.12. zählen.
- Was die Software nicht sehen kann, hakst du mit **„Abhaken“** selbst ab. Passt ein offener Punkt nicht zu dir, geht **„Trotzdem abhaken“**. Beides lässt sich zurücknehmen und gilt nur für das gewählte Jahr.
- **Neues Geschäftsjahr:** Es entsteht im Dezember von selbst. Fehlt es noch, legst du es hier mit einem Knopf an („2027 anlegen, alles wie 2026“).
- Oben wechselst du das Jahr. Ohne Buchhaltung ist die Liste kürzer.
- **Hochgeladene Einnahmen**, die noch Entwurf sind, stehen auch in der Liste. Fehlt das Rechnungsdatum, zählt der Tag des Hochladens.

## 6t. Einnahmen ohne eigene Rechnung (`Rechnungen → Andere Einnahmen`)

Für alles Geld, dessen Rechnung nicht in diesem Programm entstanden ist. Geht auch ohne eingeschaltete Buchhaltung; schaltest du sie später ein, wird nachgebucht.

1. **Rechnungen hochladen:** Unter `Rechnungen` auf **„Rechnung hochladen“** oder unter `Einnahmen` Dateien ablegen, auch viele auf einmal (PDF, E-Rechnung oder Bild).
2. **Prüfen:** Links die Datei, rechts die ausgelesenen Angaben. Kunde wählen oder mit einem Klick anlegen, Datum, Betrag und Steuer vergleichen.
3. **„Buchen und nächste“** führt zur nächsten ungeprüften Rechnung (ohne Buchhaltung heißt der Knopf „Übernehmen und nächste“). Ist das Geld schon da, kreuzt du es gleich an.

**Ohne Datei:** „Einnahme erfassen“ und die Art wählen.

| Art | Umsatzsteuer |
|---|---|
| Rechnung aus einem anderen Programm, Korrektur dazu | wie auf der Rechnung |
| Verkauf über einen Onlineshop oder Marktplatz (von selbst: [Onlineshops](#6u-onlineshops-rechnungen--onlineshops)) | voller Verkaufspreis mit Steuer, nicht die gekürzte Auszahlung; die Gebühr erfasst du getrennt unter `Belege` (siehe [Grenzen](LIMITATIONEN.md#einnahmen-ohne-eigene-rechnung)) |
| Zinsen | keine |
| Erstattung, Zuschuss, sonstige Einnahme | meist keine; im Zweifel die Kanzlei fragen |

- **Zahlung:** auf der Seite der Einnahme eintragen oder unter `Zahlungen` den Vorschlag aus dem Kontoauszug übernehmen. Überfällige stehen in der Liste unter „Überfällig“. Mahnungen gibt es hier nicht.
- **Schon erfasst?** Dieselbe Datei nimmt das Programm nicht zweimal an. Gibt es dieselbe Rechnung schon als eigene, lässt sie sich nicht buchen. Sieht etwas nur ähnlich aus, warnt es und du bestätigst.
- **Falsch gebucht?** „Buchung aufheben“ macht daraus wieder einen Entwurf, solange keine Zahlung eingetragen ist.
- **An Privatleute in einem anderen EU-Land verkauft**, mit der Steuer dieses Landes (OSS): „Mit der Steuer eines anderen EU-Lands“ ankreuzen und das Land wählen. Der Umsatz steht dann in der [OSS-Meldung](#oss-meldung-steuern--oss-meldung).
- **Anlagegut verkauft** (Auto, Maschine): nicht hier, sondern unter `Anlagen`.

---

## 6u. Onlineshops (`Rechnungen → Onlineshops`)

Holt die Bestellungen aus deinem Shop und macht daraus Rechnungen oder Einnahmen. Es geht mit **WooCommerce**, **Shopify** und **Shopware 6**, bei **Amazon** über eine Datei. Das Programm liest nur, in deinem Shop ändert es nichts.

**Verbinden in drei Schritten**

1. `Rechnungen → Onlineshops → Shop verbinden`, deinen Shop wählen. Die Seite zeigt Klick für Klick, wo du im Shop die Schlüssel bekommst.
2. Schlüssel eintragen und **„Verbinden und testen“**. Passt etwas nicht, steht dort, was zu tun ist.
3. Auswählen, was aus einer Bestellung wird. Darunter siehst du deine letzten fünf Bestellungen und was daraus würde. Erst mit **„Einschalten“** geht es los.

| Wer schreibt die Rechnung an den Käufer? | Was hier passiert |
|---|---|
| **Ich schreibe sie hier** | Aus jeder bezahlten Bestellung wird eine Rechnung, als Entwurf (Standard) oder gleich fertig. Per E-Mail geht sie nur hinaus, wenn du das eigens ankreuzt. |
| **Der Shop schreibt sie** | Nur der Umsatz kommt als Einnahme dazu, je Bestellung einzeln oder als ein Betrag je Tag, getrennt nach Steuersatz und Land. Ohne Häkchen bei „Gleich buchen“ bleibt es ein Entwurf. |

- **Ab welchem Tag?** Nimm einen Tag, ab dem du noch nichts erfasst hast. Sonst zählt der Umsatz doppelt.
- **Neue Bestellungen** kommen alle 30 Minuten von selbst oder mit „Jetzt abrufen“. Jede Bestellung gibt es hier nur einmal, auch wenn ein Abruf mittendrin abbricht.
- **Vorkasse und Rechnungskauf:** Eine Bestellung, auf deren Zahlung der Shop noch wartet, steht unter „Wartet“.
- **Steuer:** Das Programm nimmt Satz und Betrag aus der Bestellung und prüft, ob sie zu Land und Käufer passen: Kleinunternehmer, Firmen mit USt-IdNr., Privatkunden in der EU ([OSS](#oss-meldung-steuern--oss-meldung)), Verkauf außerhalb der EU.
- **Bitte prüfen:** Was nicht eindeutig ist, wird nicht gebucht. Der Grund steht dabei. Du kannst einen Entwurf anlegen, es noch einmal versuchen oder „Ich kümmere mich selbst“ wählen. Die Glocke meldet neue Fälle.
- **Bezahlt mit PayPal, Karte und ähnlichem:** Die Rechnung gilt gleich als bezahlt, das Geld liegt bis zur Auszahlung auf dem Konto Geldtransit. Ist PayPal hier als Konto verbunden, wird der PayPal-Umsatz von selbst mit dieser Zahlung verbunden und nicht noch einmal gebucht. Passt eine Verbindung nicht, löst du sie am Umsatz mit „Verbindung lösen“. Überweisungen findet der Bankabgleich.
- **Erstattung im Shop:** Schreibst du Rechnungen gleich fertig, entsteht die Gutschrift von selbst. Sonst erscheint der Fall unter „Bitte prüfen“ mit dem Knopf „Gutschrift schreiben“. Einnahmen werden von selbst berichtigt.
- **Gebühren:** Nennt der Shop sie (WooCommerce, Shopify Payments), zeigt die Seite die Summe je Monat. Lade dazu die Abrechnung des Zahlungsdienstes unter `Belege` hoch, dann zählt die Gebühr als Ausgabe.
- **Artikel und Lager** (unter „Artikel, Lager und mehr“, ab Werk aus): Artikel aus dem Shop übernehmen und verkaufte Ware hier abbuchen. Zugeordnet wird über die Artikelnummer.

**Amazon:** Lade im Seller Central jeden Monat den „Umsatzsteuer-Transaktionsbericht“ herunter und ziehe ihn auf die Seite des Shops. Dieselbe Datei noch einmal schadet nicht. Rechnungen an die Käufer schreibt Amazon, hier landet der Umsatz.

**eBay** lässt sich noch nicht verbinden. Trage die Verkäufe unter `Rechnungen → Andere Einnahmen` ein, gern als eine Summe je Monat.

**Wichtig:** Die Anbindungen sind nach den Beschreibungen der Anbieter gebaut und bisher nur mit nachgebauten Shops geprüft. Sieh dir nach dem Einschalten die ersten Belege genau an und lass sie zuerst als Entwurf entstehen. Alles, was nicht geht: [Grenzen](LIMITATIONEN.md#onlineshops).

---

## 7. Per Sprache mit einem KI-Assistenten (MCP)

Statt Formulare auszufüllen, kannst du OpenInvoice auch **per Sprache** bedienen, zum Beispiel mit Claude oder ChatGPT. In drei Schritten:

1. **Einstellungen → API & Verbindungen → KI-Assistent → Einschalten.** Nur der Inhaber kann das.
2. Die Adresse kopieren und im Assistenten eintragen. Die Seite zeigt für Claude, ChatGPT und andere Programme, wo.
3. Du landest wieder hier und wählst „Nur lesen“ oder „Lesen und schreiben“. Festschreiben, stornieren und verschicken darf der Assistent nur, wenn du das zusätzlich ankreuzt.

Unter „Verbunden“ siehst du jeden Assistenten und was er gemacht hat. „Trennen“ wirkt sofort. Alternativ gibt es einen lokalen **MCP-Server** ohne Anmeldung für Programme auf demselben Rechner. Einrichtung, Datenschutz-Hinweise (DSGVO/Art. 28) und die vollständige Tool-Liste stehen in **[docs/MCP.md](MCP.md)**; lies das dort zuerst, bevor du echte Kundendaten per Cloud-LLM verarbeiten lässt.

Alle wichtigen Funktionen aus dieser Anleitung sind auch als MCP-Tool erreichbar — der Assistent ruft dieselben, gleich validierten Funktionen auf wie UI und API (keine Bypass-Pfade). Beispielsätze:

> **„Erstelle für Müller GmbH ein Angebot über 10 Stunden Beratung zu 95 Euro."** → `create_document`

> **„Erzeuge aus Angebot ANG-2026-00123 eine Auftragsbestätigung."** → `convert_document`

> **„Erstelle aus dem Auftrag einen Lieferschein."** → `create_delivery_note`

> **„Erstelle eine Abschlagsrechnung über 30 Prozent."** → `create_downpayment_invoice`

> **„Welche Rechnungen sind überfällig?"** → `list_overdue_invoices`

> **„Sende für RE-2026-00342 eine Zahlungserinnerung."** → `send_dunning`

> **„Buche auf RE-2026-00342 eine Zahlung von 500 Euro."** → `record_payment`

> **„Erstelle die nächste Mahnstufe."** → `create_dunning`

Vollständige Tool-Referenz (alle Tools, nach Bereichen gruppiert, je ein Beispielkommando): [docs/MCP.md](MCP.md#3-verfügbare-tools).

---

## 8. Problembehebung

| Problem | Lösung |
|---|---|
| „Kein Unternehmen eingerichtet" | Zuerst unter **Einstellungen** die Firmendaten speichern. |
| Festschreiben schlägt fehl | Die Meldung nennt die fehlende Pflichtangabe (z. B. Leistungszeitpunkt, Steuernummer). Ergänzen und erneut versuchen. |
| „Unable to open the database file" | `npm run db:migrate` ausführen; DATABASE_URL in `.env` prüfen. |
| Reverse Charge / Kleinunternehmer | Schema in der Rechnung wählen — der Pflichthinweis wird automatisch ergänzt und kein USt-Satz ausgewiesen. |

---

Fragen oder Fehler? → [GitHub-Repository](https://github.com/c-sakel/open-invoice-germany) · Beitragen: [CONTRIBUTING.md](../CONTRIBUTING.md)
