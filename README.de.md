<div align="center">

<img src="assets/banner.svg" alt="OpenInvoice Germany — kostenlose self-hostbare Rechnungssoftware mit XRechnung / EN 16931, GoBD und § 14 UStG" width="100%" />

# OpenInvoice Germany

**Kostenlose, self-hostbare Open-Source-Rechnungssoftware für Deutschland.**
E-Rechnung (XRechnung / ZUGFeRD) · GoBD · § 14 UStG · Kleinunternehmer § 19 · DSGVO

[![CI](https://github.com/c-sakel/open-invoice-germany/actions/workflows/ci.yml/badge.svg)](https://github.com/c-sakel/open-invoice-germany/actions/workflows/ci.yml)
&nbsp;·&nbsp; Lizenz: **AGPL-3.0** &nbsp;·&nbsp; [English](README.md) · **Deutsch**

</div>

> **Warum?** Ab 2025 gilt die E-Rechnungs-Empfangspflicht im B2B, ab 2027/2028 die Versandpflicht. Viele Selbstständige und KMU zahlen monatlich für Rechnungssoftware, nur um rechtskonform zu bleiben. Dieses Projekt macht das **kostenlos und frei** — du hostest es selbst, deine Daten bleiben bei dir.

> ⚠️ **Keine Steuer- oder Rechtsberatung.** GoBD-Konformität erfordert zusätzlich eine Verfahrensdokumentation des Anwenders; die Software erstellt sie mit ihm zusammen, für den Inhalt und die Einhaltung ist er selbst verantwortlich. Alle rechtlichen Grundlagen mit Quellen stehen in **[COMPLIANCE.md](COMPLIANCE.md)** (Single Source of Truth). Ohne Gewähr.

---

## 📸 Einblicke

| | |
|---|---|
| <img src="docs/screenshots/startseite.png" alt="Dashboard mit offenen Forderungen, Geldfluss nach Fälligkeit und Umsatz je Monat" width="420"> | <img src="docs/screenshots/rechnungen.png" alt="Rechnungsliste mit Status-Tabs, Geldfluss-Band und Schnellaktionen" width="420"> |
| **Übersicht** — offene Forderungen, Fälligkeiten, Umsatz | **Rechnungen** — Status-Tabs, Filter, Zahlung erfassen |
| <img src="docs/screenshots/editor.png" alt="Rechnungseditor mit Positionen, Steuersätzen und Summen" width="420"> | <img src="docs/screenshots/beleg.png" alt="Belegansicht einer teilbezahlten Rechnung mit PDF-Vorschau, Zahlungen und Dokumentenkette" width="420"> |
| **Editor** — Positionen, Rabatte, Live-Summen | **Belegansicht** — PDF, Zahlungen, Archiv, Dokumentenkette |
| <img src="docs/screenshots/layout-designer.png" alt="Layout-Designer mit Blockreihenfolge, Spalten und Live-Vorschau" width="420"> | <img src="docs/screenshots/pdf-rechnung.png" alt="Rechnungs-PDF nach DIN 5008 mit GiroCode und eingebetteter E-Rechnung" width="300"> |
| **Layout-Designer** — Blöcke, Spalten, Live-Vorschau | **PDF** — DIN 5008, GiroCode, ZUGFeRD/PDF/A-3 |
| <img src="docs/screenshots/mahnwesen.png" alt="Mahnwesen mit überfälligen Rechnungen, Altersstruktur und Mahnstufen" width="420"> | <img src="docs/screenshots/kunden.png" alt="Kundenliste mit Kundennummer, Ort, Typ und USt-IdNr." width="420"> |
| **Mahnwesen** — Altersstruktur, Mahnstufen | **Kunden** — Stammdaten, B2B/B2C |

Alle Daten in den Bildern sind fiktiv.

## 🗣️ Per Sprache mit einem KI-Assistenten (MCP)

Verbinde deine Instanz mit einem **MCP-fähigen KI-Assistenten** und erstelle rechtssichere Rechnungen, indem du sie einfach beschreibst:

> „Erstelle eine Rechnung an Müller GmbH über 3 Stunden Beratung à 95 €, Leistung heute, schreib sie fest und exportier die XRechnung."

Der Assistent ruft die passenden Tools auf (Kunde/Leistung anlegen → Rechnung → festschreiben → PDF + XRechnung). Das Festschreiben **erzwingt** die § 14-Pflichtangaben — nicht-konforme Rechnungen sind ausgeschlossen. Die Rechnung wird lokal erstellt und gespeichert. Setup + Beispiele: **[docs/MCP.md](docs/MCP.md)**.

```bash
npm run mcp   # lokaler MCP-Server (stdio); Claude/ChatGPT verbindest du in der App: Einstellungen → API & Verbindungen → KI-Assistent
```

> 🔒 **Datenschutz (DSGVO).** Der App-Kern läuft **zu 100 % lokal**, das MCP-Feature ist aber optional und **nicht automatisch DSGVO-konform**: Sobald ein **Cloud-LLM** die Rechnung erstellt, werden die beschriebenen Inhalte (Kundenname, Leistungen, Beträge = personenbezogene Daten) an den Anbieter übermittelt und in deinem Auftrag verarbeitet (Auftragsverarbeitung, Art. 28 DSGVO). Für den geschäftlichen Einsatz mit echten Personendaten entweder ein **lokales Modell** nutzen (der MCP-Server ist anbieterneutral) oder einen **API-Zugang mit AVV** — Consumer-Chat-Abos haben in der Regel **keinen AVV**. Den Anbieter als Sub-Auftragsverarbeiter im Verarbeitungsverzeichnis und in der Datenschutzerklärung führen. Details: **[docs/MCP.md](docs/MCP.md)**. Keine Rechtsberatung.

## REST-API (`/api/v1`)

Unter `/api/v1` steht eine versionierte, per OpenAPI dokumentierte REST-API bereit — sie ruft dieselben Domain-Funktionen wie UI und MCP-Server auf (gleiche GoBD-Regeln, gleiche § 14-Pflichtangaben-Prüfung). Authentifizierung per API-Schlüssel je Organisation (Bearer-Token, Scopes `read`/`write`/`send`/`admin`), anlegbar unter **Einstellungen → API & Verbindungen** (auf Wunsch nur für bestimmte Bereiche und IP-Adressen; Protokoll, Dokumentation und Webhooks stehen auf derselben Seite).

```bash
curl -H "Authorization: Bearer oig_..." https://deine-instanz/api/v1/Invoice
```

Interaktive Doku (Swagger UI, Session-Login oder API-Schlüssel): `GET /api/docs`. Maschinenlesbare Spezifikation: `GET /api/v1/openapi.json`. Kompletter Ablauf mit curl-Beispielen (Kunde → Rechnung → festschreiben → PDF/XRechnung → Zahlung): **[docs/API.md](docs/API.md)**.

Ereignisgetriebene **Webhooks** (`/api/v1/Webhook`, Scope `admin`) liefern Ereignisse wie `invoice.finalized` oder `payment.recorded` an einen eigenen Endpunkt — HMAC-signiert, mit Retry/Backoff und einer SSRF-geschützten, nur-https-Outbox. Ereignisse, Payload-Form und Signaturprüfung mit Beispielcode (Node.js und PHP): **[docs/WEBHOOKS.md](docs/WEBHOOKS.md)**.

## Funktionen

- **Sprachsteuerung via MCP** (jeder MCP-fähige KI-Assistent) — siehe oben.
- **GoBD-Kern**: Festschreibung (Entwurf → unveränderbar), lückenlose Nummernkreise, append-only Audit-**Hash-Chain**, Storno statt Löschung.
- **§ 14 UStG**: Pflichtangaben-Prüfung blockt das Festschreiben bei fehlenden Angaben.
- **Steuerschemata**: Regelbesteuerung (Vorgabe 19/7/0; bis zu 30 eigene Sätze mit höchstens zwei Nachkommastellen, z. B. 25,5 % für Finnland), Kleinunternehmer (§ 19), Reverse Charge (§ 13b), ig. Lieferung, Differenzbesteuerung (§ 25a), Kleinbetrag (§ 33). Neue Belege übernehmen das Schema aus den Stammdaten. Kleinunternehmer tragen Endpreise ein, die unverändert und ohne Steuer auf den Belegen stehen. Beim Wechsel zur Regelbesteuerung bleibt der Endpreis gleich, die USt wird herausgerechnet.
- **Pflichtprüfungen**: Umsatzgrenzen der Kleinunternehmerregelung (§ 19 UStG; vereinnahmter und berechneter Netto-Umsatz, Handeintrag für Umsatz außerhalb des Programms, Dashboard-Karte, Benachrichtigung und Hinweis beim Festschreiben; das Steuerschema wird nie automatisch umgestellt), Kennzeichen Kleinbetragsrechnung (§ 33 UStDV, bis 250 € brutto), Ausstellfrist bei ig. Lieferung/Leistung (§ 14a UStG, 15. Tag des Folgemonats) und optionaler Verzugshinweis für Verbraucher nach 30 Tagen (§ 286 Abs. 3 BGB, im PDF und in BT-20, beim Festschreiben eingefroren; Standard aus).
- **E-Rechnung**: **XRechnung** (UBL, EN 16931) **und ZUGFeRD/Factur-X-Hybrid-PDF** (eingebettetes EN-16931-CII in einem **PDF/A-3b**-Container), beide direkt in der App erzeugt und gegen die **offiziellen Schematron-Regeln** geprüft (SaxonJS, ohne Java) — in der CI zusätzlich mit KoSIT-Validator und veraPDF gegengeprüft. B2G: Die Leitweg-ID des Kunden geht als Käuferreferenz (BT-10) hinaus; eine abweichende Lieferanschrift landet in BG-13/BG-15.
- **GoBD-Betrieb**: write-once-Belegarchiv (PDF, CII und UBL im Stand der ersten Ausgabe), Sperren im Programm und in der Datenbank mit Prüfständen außerhalb davon, regelmäßige Prüfung von Hash-Kette und Belegarchiv, ein lesbares **Änderungsprotokoll** mit altem und neuem Wert für alle steuerlich erheblichen Daten (Suche, Filter, CSV), **Kontrollen auf einen Blick** (Nummernlücken, zeitgerechtes Buchen, Abstimmung von Bank, Kasse und Journal, Sicherung, Zugänge) mit unveränderlichem Monatsbericht, eine geführte **Verfahrensdokumentation** mit unveränderlichen Fassungen als PDF, Aufbewahrungsfristen, auf Wunsch automatischer Monatsabschluss, **Prüfpaket** für die Betriebsprüfung (Z3) mit allen steuerlich erheblichen Tabellen, Originalen, Abstimmung und Prüfsummen, nur lesender **Prüferzugang** (Z1), begrenzt auf die Jahre der Prüfung, Gegenbuchung statt Löschen von Zahlungen, Vorlagen für Sicherungsskripte, ein Wächter (hängende Hintergrundaufgaben, veraltete Sicherung, wenig Speicherplatz als Pflicht-Benachrichtigung und Alarm-Mail), ein datenbankfreier Liveness-Endpunkt `/api/live` und geordnetes Herunterfahren, das laufende Hintergrundaufgaben zu Ende führt.
- **Auslandskunden**: Rechnungen in Fremdwährung mit Umrechnungskurs nach § 16 Abs. 6 UStG (USt in EUR ausgewiesen), Belegsprache Deutsch oder Englisch, OSS-Schwellenwächter (§ 3c Abs. 4 UStG) mit Dashboard-Karte und Benachrichtigung und die **OSS-Meldung** je Quartal (EU-Regelung, § 18j UStG): Du trägst ein, seit wann du am One-Stop-Shop teilnimmst; danach stehen Verkäufe an EU-Privatkunden je Land und Steuersatz bereit, Waren und Dienstleistungen getrennt, mit Berichtigungen früherer Quartale, Frist, einer CSV-Datei nach dem Importformat des BZSt-Portals, REST-Lesezugriff und MCP-Werkzeug. Mit eingeschalteter Buchhaltung wird die ausländische Steuer auf eigene Konten gebucht und bleibt aus der deutschen Voranmeldung heraus. Es wird nichts übermittelt.
- **Belegarten**: Angebote, Auftragsbestätigungen, Proforma — in eine Rechnung umwandelbar.
- **Rabatte, Aufschläge & Skonto**: Positionsrabatt (Prozent + Festbetrag) und Belegrabatt/-aufschlag (anteilig je Steuersatz verteilt), korrekt als `AllowanceCharge` in XRechnung/ZUGFeRD (BG-20/21/27/28); Skonto (bis zu zwei Stufen) als BT-20-Text inkl. der Konvention `#SKONTO#TAGE=n#PROZENT=x.xx#`, mit Vorschlag beim Zahlungseingang. Bei Schlussrechnungen wird Skonto auf den nach den Abschlägen noch zu zahlenden Betrag gerechnet (PDF, E-Rechnung und Bankabgleich einheitlich).
- **Zahlungsmethoden**: Katalog je Organisation (Systemcodes + eigene), optionaler Kunden-Standard, beim Festschreiben eingefroren, als UNTDID-4461-`PaymentMeansCode` ausgegeben.
- **Teil-, Abschlags- und Schlussrechnungen** (§ 14 Abs. 5 UStG): Teilrechnung über Prozent/Betrag/einzelne Positionen aus Angebot oder Lieferschein, Abschlagsrechnung vor Leistungserbringung (E-Rechnung-Typcode 386), abschließende Schlussrechnung, die die Abschläge samt Steuer automatisch absetzt (unveränderlicher Abzugs-Snapshot, BT-113/BT-115/BG-3 in der E-Rechnung, passender PDF-Abzugsblock).
- **Ein Editor für alle Belege mit Live-Vorschau**: Rechnungen, Angebote/AB/Proforma und Lieferscheine im selben Editor, Kunden und Produkte direkt anlegen. Kurze Form: Kunde, Zahlungsziel, Positionen und Summe sind offen, alles Weitere steht in zugeklappten Abschnitten, deren Titel den gewählten Wert zeigt und die sich bei abweichenden Werten oder fehlenden Pflichtangaben von selbst öffnen. Ab 1280 px läuft rechts die Vorschau des echten PDF beim Tippen mit, darunter über den Knopf „Vorschau“ (mit Wasserzeichen, nichts wird gespeichert); Summe und Knöpfe stehen in einer festen Leiste unten. Positionen per Drag-and-Drop oder Tastatur (`Alt+↑`/`Alt+↓`, `Enter` für neue Zeile) umordnen, Überschriften/Textblöcke/berechnete Zwischensummen neben regulären Positionen (nur reguläre Positionen landen im E-Rechnung-XML), Rich-Text (eingeschränktes Markdown — fett/kursiv/unterstrichen, eine Listenebene, Links) in Positionsbeschreibungen, Artikelnummern sowie Kopffelder (Betreff, Bestellnummer, interne Referenz, Ansprechpartner, Liefer-/Rechnungsadresse). Die Artikelauswahl füllt Bezeichnung, Beschreibung (Langtext), Artikelnummer, Einheit, Preis und Steuersatz; beim Umwandeln, Duplizieren und Teilabrechnen bleiben Sprache, Betreff, Bestellnummer, Ansprechpartner und Adressen erhalten.
- **Beleganhänge**: Dateien an jeden Beleg (Rechnung, Angebot, Lieferschein, Mahnung, Abo) anhängen — 10 MB je Datei, 50 MB je Beleg, MIME-Whitelist + Magic-Bytes-Prüfung, hash-adressierte Ablage mit Dedup, auswählbar als Zusatzanhang beim Mailversand; an ausgestellten Belegen bleiben auch entfernte Dateien aufbewahrt.
- **Zahlungen & Mahnwesen**: (Teil-)Zahlungen erfassen; gestufte Erinnerungen (Zahlungserinnerung → 1./2. Mahnung) mit **Verzugszinsen** (§ 288 BGB, ab Verzugseintritt — Mahnung nach Fälligkeit oder 30 Tage nach Fälligkeit und Zugang —, taggenau auch über Basiszinswechsel; Basiszins-Halbjahrestabelle pflegbar in UI/REST/MCP, mit Warnung in Einstellungen, Benachrichtigungen, REST und MCP, wenn der Satz des laufenden Halbjahres fehlt) + 40-€-Pauschale (B2B), jeweils als PDF.
- **Abo-Rechnungen**: wöchentliche bis jährliche Vorlagen, wahlweise im Voraus (Standard) oder nachträglich abgerechnet, mit Leistungszeitraum (erster bis letzter Tag) im Rechnungskopf und an jeder Position, Vorschau der nächsten Zeiträume im Formular, Bestätigung vor „Jetzt erzeugen“ und Auswahl (überspringen oder abrechnen) beim Fortsetzen eines pausierten Abos mit versäumten Zeiträumen; optional automatisch festschreiben, Lauf über UI/MCP oder Cron (`npm run recurring:run`). Abo-Positionen können Überschrift-/Text-/Zwischensummen-Blöcke enthalten; Positionen nach Verbrauch werden aus erfassten Verbrauchsmengen abgerechnet (UI/REST/MCP, mit `externalId`), der Lauf erfolgt erst nach Ende des Abrechnungszeitraums. Mehrere Abos eines Kunden lassen sich mit Blocküberschrift zu einer **Sammelrechnung** zusammenfassen (gleicher Stichtag und gleiche Konditionen, höchstens 50 Abos). Automatisch festgeschriebene und versendete Abo-Rechnungen werden nach vorübergehenden Mailfehlern wiederholt (bis zu vier Versuche, nach unklarem Ausgang nie doppelt), warten bis zu sieben Tage auf eine fehlende Kundenadresse und zeigen ihren Versandstatus an der Rechnung mit dem Knopf „Erneut versuchen“ (UI/REST/MCP); ein gescheiterter oder unzustellbarer Versand löst einen Alarm in der App und optional sofort eine Alarm-Mail an die Firmenadresse aus (höchstens einmal je Stunde). Zustellberichte (RFC 3464) im eingerichteten Rechnungs-Postfach markieren die versendete Mail als unzustellbar.
- **Gutschriften**: Vollstorno **oder** Teilgutschrift, das Original bleibt festgeschrieben.
- **Briefpapier, Druckoptionen & Nummernkreise**: Briefpapier je Organisation (Logo, Farbe, Ränder, Absender-/Fußzeile) mit Live-Vorschau; zehn globale Druckschalter (Fußzeile, Seitenzahlen, Falz-/Lochmarken, welche Spalten erscheinen) mit Beleg-Override im Entwurf; neun konfigurierbare Nummernkreise (Angebote, Auftragsbestätigungen, Proforma, Lieferscheine, Rechnungen, Gutschriften, Mahnungen sowie Kunden-/Artikelnummern) mit Muster/Präfix/Reset und Rückdreh-Sperre.
- **PDF-Layouts & Layout-Designer**: sieben feste Layouts (Standard, Schlicht, Klassik, Modern, Blau, Schwarz, Kompakt) nach DIN 5008 Form B, dazu ein **Layout-Designer** für eigene, versionierte Designs (Blockreihenfolge, Spalten, Schriften IBM Plex / Source Serif 4 / Inter) mit Live-Vorschau. Wählbar je Belegart, im Entwurf je Beleg überschreibbar; beim Festschreiben wird das Layout eingefroren. Die Fußzeile entsteht aus den Firmendaten (vier Spalten) oder aus drei eigenen Textfeldern.
- **EPC-QR-Code („GiroCode")** auf Rechnungen — Scannen & Bezahlen in jeder Banking-App, aus denselben IBAN-/Betragsdaten der Rechnung erzeugt; entfällt ohne Fehler, wenn eine Voraussetzung fehlt (Fremdwährung, keine IBAN, kein offener Betrag).
- **Kundenkomfort**: mehrere Adressen (Rechnung/Lieferung/Sonstige) und Ansprechpartner je Kunde mit Standard-Kennzeichen und Beleg-Snapshot, zehn kundenspezifische Vorgaben (Standardwährung/-Rabatt, E-Mail/CC, Bestellreferenz, Liefer-/Zahlungsbedingungstext), organisationsweite benutzerdefinierte Kundenfelder (Text/Zahl/Datum/Ja-Nein/Auswahl) als `{{customField.<Schlüssel>}}`, „Letztes Dokument übernehmen" (Positionen/Texte/Bedingungen/Preise) beim Anlegen neuer Angebote/AB/Rechnungen.
- **Listen & Such-Auswahl**: Kunden und Lieferanten stehen in einer gemeinsamen, seitenweisen Kontaktliste mit Suche (Name, Nummer, E-Mail, Ort, USt-IdNr.) und Filter Alle/Kunden/Lieferanten; die Rolle ergibt sich aus den Belegen. Produkte, Belege, Mahnwesen, Vorlagen, Bankabgleich und Journal haben ebenfalls ein Suchfeld, der CSV-Export (Kontakte, Produkte, Ausgangsbelege) folgt Suche und Filter; überall, wo ein Kunde, Lieferant oder Produkt gewählt wird (Belegeditor, Abo, Listenfilter, Eingangsrechnung), lädt eine per Tastatur bedienbare Such-Auswahl die Treffer beim Tippen vom Server und bietet zuletzt verwendete Einträge an — auch große Kundenbestände bleiben schnell.
- **Vorlagen & Tags**: wiederverwendbare Belegvorlagen, Textbausteine und Tags zum Filtern von Belegen.
- **Arbeitsablauf**: abgeleiteter Rechnungsstatus (fällig/überfällig, nie gespeichert) für alle Listen, Filter und das Dashboard; Schnellaktionen je Zeile (senden, Zahlung erfassen, nächste Mahnstufe, umwandeln, stornieren …) nur dort, wo sie zum Status passen; filter- und durchsuchbare Listen mit Status-Tabs; Zeitleiste je Beleg (Erstellung, Versand, Zahlungen, Mahnungen, Statuswechsel); Dashboard mit offenen/fälligen/überfälligen Posten, Altersstruktur und Umsatz; Kunden-Detailseite mit Kennzahlen; Benachrichtigungen in der App mit optionalem täglichem Mail-Digest; Befehlspalette (⌘K/Ctrl+K); Editor speichert mit ⌘S/Strg+S und bietet bei Rechnungsentwürfen „Speichern und festschreiben“ (mit der üblichen Bestätigung); Länderauswahl mit Suche im Kundenformular.
- **Kleines Lager** (je Artikel einschaltbar, Menü „Lager“): Das Festschreiben einer Rechnung zieht die verkaufte Menge ab, ein Storno oder eine Teilgutschrift zum gleichen Preis bringt sie zurück; Zugang, Abgang, Zählen und Umlagern von Hand, eine Liste „Bald leer“ und ein unveränderlicher Verlauf. Dazu Lagerorte als einfache Liste mit Codes, ein Scanfeld für Handscanner und Etiketten für Orte und Artikel (QR-Code, Code 128, EAN-13/EAN-8) als PDF für gängige A4-Bogen, Etikettenrollen oder eigene Maße. Ein Bestand unter null hält keine Rechnung auf. Keine Bewertung, keine Seriennummern, kein Ersatz für die Inventur.
- **Projekte** (Menü „Projekte“): ein Auftrag mit Anfang und Ende, auf Wunsch mit Kunde, Zeitraum, Stundensatz und Budget in Stunden oder Euro. Die Projektseite zeigt Stunden, Umsatz, Kosten, Ergebnis und den Verbrauch des Budgets. Von dort startest du die Uhr, rechnest offene Zeiten ab, schreibst Angebote und Rechnungen und ordnest Belege zu. Das Projekt wählst du an Rechnungen, Angeboten, Belegen, Fahrten und Aufgaben; es ist rein intern und steht auf keinem Beleg.
- **Zeiten erfassen** (Menü „Zeiten“): eine Start/Stopp-Uhr, die auf jeder Seite oben zu sehen ist, eine Wochentabelle zum direkten Eintippen (`1:30` oder `1,5`) und eine Liste mit Filtern, CSV-Export und druckbarem Stundennachweis (PDF). „Abrechnen“ macht aus offenen Stunden einen Rechnungsentwurf, zusammengefasst je Tätigkeit, je Tag oder als eine Summe, auf Wunsch mit dem Stundennachweis als Anhang. Jede Zeit wird einmal berechnet; wird der Entwurf verworfen oder die Rechnung storniert, ist sie wieder frei. Keine Arbeitszeiterfassung nach dem Arbeitszeitgesetz.
- **Notizen und Dateien am Kunden**: Notizen mit Datum und auf Wunsch einer Erinnerung in der Glocke, dazu Dateien (PDF, Bilder) auf der Kundenseite.
- **Aufgaben** (Menü „Aufgaben“): deine eigene Merkliste mit Datum, Notiz, Wiederholung (jeden Monat, jedes Vierteljahr, jedes Jahr) und Meldung in der Glocke. Eine Aufgabe kann zu einem Kunden, einer Rechnung, einem Angebot oder einem Beleg gehören. Auch über die REST-API.
- **Checkliste zum Jahreswechsel** (Menü „Jahreswechsel“): prüft selbst, was für das alte Jahr noch offen ist (Entwürfe, hochgeladene Einnahmen, überfällige Rechnungen, Belege, Zahlungen, Kasse, Abschreibung, Umsatzsteuer, neues Geschäftsjahr, Sicherung), und führt mit einem Knopf zur passenden Seite. Das neue Geschäftsjahr entsteht ab Dezember von selbst mit den Einstellungen des Vorjahrs. Den Rest hakst du von Hand ab, gespeichert je Jahr.
- **Auswertungen**: Diagramme zu Umsatz, Zahlungseingang, Zahlungsverhalten, Top-Produkten, Angebotsquote und wiederkehrendem Umsatz.
- **Belegansicht mit PDF im Mittelpunkt**: eingebettetes PDF, Statuskarte rechts (Kunde, Daten, Beträge, Zahlungen/Mahnungen), Aktionen oben, Belegkette, Blättern durch die zuletzt gefilterte Liste mit `‹`/`›` bzw. `Alt+←`/`Alt+→`.
- **Self-hosted**: SQLite-Solo ohne Server **oder** PostgreSQL via Docker.
- **Benutzer und Rechte**: Vorlagen für Inhaber, Mitarbeit, Steuerbüro (nur ansehen und herunterladen) und „Nur Zeiten“, dazu je Person eine eigene Auswahl: acht Bereiche, jeweils kein Zugriff, ansehen oder bearbeiten. Auf Wunsch mit Enddatum, mit Verlauf „wer hat was getan“. Einladung per einmaligem Link, Sperre wirkt sofort, 2FA je Benutzer verlangbar. Der Server prüft die Rechte bei jeder Anfrage; was nicht ausdrücklich freigegeben ist, darf nur der Inhaber.
- **KI-Assistent verbinden**: Claude, ChatGPT oder andere über `/api/mcp` (ab Werk aus), mit Zustimmung im Browser, nur lesen oder auch schreiben, Festschreiben und Verschicken nur mit eigenem Haken, jeder Aufruf im Protokoll
- **Anmeldung**: eingebaute Konten (scrypt-Hash + signiertes Session-Cookie, gehärtete Anmeldung, Passwort ändern) — App und API geschützt. Optional Zwei-Faktor-Authentifizierung (TOTP mit Wiederherstellungscodes) und Passwort-Reset per Mail (benötigt SMTP und `APP_BASE_URL`). API-Anfragen werden protokolliert (geschwärzt) unter Einstellungen → API & Verbindungen. Ändernde Browser-Anfragen werden nur von der eigenen Herkunft angenommen, Seiten tragen Sicherheitsheader und eine Content-Security-Policy (Rahmen, Formularziele, Objekte; kein XSS-Filter; umschaltbar über `SECURITY_CSP`).
- **E-Rechnungs-Kennungen & USt-IdNr.-Prüfung**: Peppol-Endpunkt-IDs mit EAS-Schema (BT-34/BT-49) in UBL und CII, Prüfziffernprüfung der Leitweg-ID und optionale VIES-Prüfung der Kunden-USt-IdNr. (standardmäßig an, beim Festschreiben aus; jede Prüfung wird append-only gespeichert).
- **Karte und SEPA-Lastschrift in der E-Rechnung** (BG-18/BG-19): Karte nur mit den letzten vier Ziffern, Lastschrift mit Gläubiger-ID (Firma), Mandat (Kunde) und Vorabankündigung im PDF; bei unvollständigen Angaben gibt die E-Rechnung den Zahlungscode 1 (nicht festgelegt) aus, das Festschreiben zeigt einen Hinweis.
- **Einzelpreise bis 0,00001 €** (Rechnung, Angebot/AB, Abo): Zeilennetto wird kaufmännisch gerundet, BT-146 trägt fünf Nachkommastellen. Brutto-Eingabe per REST/MCP.
- **CSV-Export & -Import**: Belege und Kontakte als CSV exportieren; Kontakte und Produkte mit Vorschau importieren, mit Formelschutz und 24-h-Sperre gegen Doppel-Import.
- **Sammel-Storno**: mehrere Rechnungen aus der Liste auf einmal stornieren (max. 50, je Beleg ein eigener Storno, Ergebnisbericht); auch per REST/MCP.
- **Liste mit Vorschau**: Rechnungen, Angebote und Belege zeigen ab 1280 px Breite die gewählte Zeile neben der Liste (Eckdaten, wichtigste Aktionen, erste Seite des Dokuments). Auswahl per Klick oder Pfeiltasten, sie bleibt in der Adresse stehen; die Vorschau lässt sich dauerhaft schließen. Belege stehen als kompakte Tabelle mit Summen je Kategorie; Dateien lassen sich auf die ganze Seite ziehen.
- **Mehrere Rechnungen als bezahlt markieren**: aus der Rechnungsliste, nach Rückfrage, je Rechnung eine eigene Zahlung und ein eigenes Ergebnis.
- **Mehrere Rechnungen per E-Mail senden**: in der Rechnungsliste ankreuzen, vorher sehen, wer was bekommt und was nicht geht, dann bis zu 50 auf einmal mit Ergebnis je Rechnung. Nie doppelt, auch nicht bei einem Doppelklick. Oder die gewählten PDFs als ZIP herunterladen.
- **Optionale HTML-Mail**: wird zusätzlich zum Textteil gesendet, standardmäßig aus.
- **Bankabgleich**: Kontoauszüge als CAMT.052/.053/.054 (UTF-8-XML, kein ZIP) oder als CSV aus dem Onlinebanking (Sparkasse, Volksbank, DKB, ING, Commerzbank, Deutsche Bank, N26, PayPal, Qonto und andere werden an den Spaltennamen erkannt, sonst ordnest du die Spalten selbst zu; nur EUR) mit Vorschau importieren, je Zahlungseingang Zuordnungsvorschläge erhalten (Rechnungsnummer, Bestellnummer, Betrag, Gegenkonto, Name), mit einem Klick annehmen (und sofort rückgängig machen), ändern, auf mehrere Rechnungen aufteilen oder alle sicheren Vorschläge auf einmal annehmen (jede Zahlung einzeln gebucht, Ergebnis je Zahlung); nichts wird automatisch gebucht, eine Überzahlung nie als Zahlung. PayPal-Umsätze, deren Zahlung ein Onlineshop oder Zahlungsanbieter schon eingetragen hat, werden damit verbunden statt doppelt gebucht. Rücklastschriften werden nach Bestätigung per Gegenbuchung gebucht, eine Zuordnung lässt sich ebenso zurücknehmen. Gegenkonto-Name, IBAN und Verwendungszweck werden gespeichert (IBAN nur maskiert angezeigt); auch per REST und MCP.
- **Konto verbinden** (optional, nur lesend): Bank, Bankleitzahl oder IBAN eintippen, der Assistent zeigt den einfachsten Weg und führt hindurch. Umsätze kommen danach täglich oder auf Knopfdruck: über den Kontodienst open-banking.io (fremder Anbieter, kostenpflichtig), von PayPal (kostenlos, Gebühren getrennt) oder direkt bei der Bank per FinTS 3.0 (PIN/TAN). Jedes Konto hat eine Karte mit Stand, letztem Abruf und Ende der Freigabe; vor dem Ablauf kommt eine Erinnerung. Gebucht wird weiterhin erst nach deiner Bestätigung. FinTS braucht eine für deine Installation registrierte Produkt-ID (kostenlos, über fints.org); die PIN wird je Abruf abgefragt oder für den täglichen Abruf verschlüsselt gespeichert. Die Freigabe in der Banking-App verlangt die Bank (spätestens alle 180 Tage); ein Abruf im Hintergrund wartet nie darauf und versucht eine abgelehnte PIN nie erneut.
- **Aktionen nach Zahlungseingang**: Regeln greifen bei vollständiger oder Teilzahlung (jede Quelle: manuell, API, MCP, Bankabgleich, Online-Zahlung) und führen feste Aktionen aus: Zahlungsbestätigung per Mail (Vorlage, Versandgrenzen, höchstens einmal), Tag, Benachrichtigung, Webhook `payment_rule.triggered`, pausierte Abos fortsetzen. Wartezeit, Trockenlauf, Lauf-Protokoll mit Wiederholen (UI/REST/MCP).
- **Kundenportal** (standardmäßig aus): Ein persönlicher, widerrufbarer Link je Kunde (256-Bit-Token, standardmäßig 365 Tage gültig) öffnet ohne Anmeldung eine öffentliche Seite mit den festgeschriebenen Rechnungen, Gutschriften, versendeten Mahnungen, verschickten Angeboten und Auftragsbestätigungen des Kunden. Offene Angebote nimmt er dort an oder lehnt sie ab (gebunden an den gesehenen Stand); auf Wunsch fragt die Seite zuerst nach der Postleitzahl (Standard aus, mit gespeicherter Bremse gegen Durchprobieren). PDF und E-Rechnung (XML) der Rechnungen stammen aus dem write-once-Archiv. Abrufprotokoll ohne IP (24 Monate); Link anlegen, per Mail senden und Einstellungen auch per REST und MCP.
- **Online-Zahlung (Mollie, Stripe)** (standardmäßig aus): Rechnungen erhalten beim Festschreiben einen Bezahllink (Vorrang Zahlungsart, Kunde, Firmenvorgabe); der Kunde zahlt auf einer öffentlichen Seite, gebucht wird erst, nachdem die App den Status beim Anbieter selbst abgerufen hat (nie aus dem Webhook-Body) und nur über die reguläre Zahlungsfunktion. Testmodus bucht nie, kein Skonto online, Erstattungen und Rückbuchungen werden gegengebucht, Überzahlungen gemeldet. Der Link steht im PDF (mit QR), in den Zahlungsbedingungen der E-Rechnung, in Mails (Platzhalter) und im Kundenportal; der API-Schlüssel liegt verschlüsselt (bei Stripe prüft die App zusätzlich die Signatur der Benachrichtigung über den Rohbody, bevor sie den Zustand abruft; das Ereignisziel legt der Betreiber von Hand im Stripe-Dashboard an); auch per REST und MCP.
- **DATEV-Export (nur Datei)**: Buchungsstapel je Monat (DATEV-Format, Windows-1252, CRLF), optional Debitorenstammdaten und ein unveränderliches Exportprotokoll, als ZIP für den Steuerberater; keine Anmeldung, kein Netzaufruf; der Export selbst bucht nichts (die Vorerfassung steht unter Buchhaltung, verbindlich ist die Buchführung der Kanzlei). Die Kontenzuordnung (die Vorlagen SKR03/SKR04 sind nur ein Vorschlag) wird nach Abstimmung mit dem Steuerberater in der Oberfläche bestätigt (nie per REST/MCP); jede Änderung macht die Bestätigung hinfällig. Der Zahlungsexport ist standardmäßig aus. Fälle, die die Anwendung nicht sicher buchen kann (z. B. Fremdwährungszahlung, Storno einer Schlussrechnung, Differenzbesteuerung ohne Konto), erscheinen zur Handbuchung; rückdatierte Buchungen in bereits exportierten Monaten werden als Nachtrag exportiert. Das Festschreibekennzeichen ist einstellbar, Standard 0 (nicht festschreiben), und steht immer ausdrücklich in der Datei. Auch per REST und MCP (das MCP-Werkzeug schreibt die ZIP in ein Verzeichnis). Mit eingeschalteter Buchhaltung ersetzt ihn der DATEV-Stapel aus dem Journal.
- **DATEV-Stapel aus dem Journal** (bei eingeschalteter Buchhaltung; Menü „Steuern“ → „DATEV-Stapel“): alle Buchungen eines geschlossenen Monats (Rechnungen, Belege, Zahlungen, Bank, Kasse, Abschreibung, Wertabgaben, Handbuchungen) als DATEV-Datei, dazu Debitoren, Kreditoren, Kontenbeschriftungen, Kontensummen und Protokoll; auf Wunsch ein ZIP mit den Belegen und passenden Beleglinks. Eine Vorschau nennt alles, was noch fehlt. Jede Buchung wird genau einmal übergeben, der Monat gilt danach mit Zeitpunkt als übergeben, spätere Buchungen folgen als Nachtrag. Steuerschlüssel und Automatikkonten nutzt der Stapel nur, wo DATEV auf den Cent dasselbe rechnet; sonst stehen Netto und Steuer getrennt. Auch per REST und MCP. Noch nicht mit einem echten DATEV-Import geprüft; lass die erste Datei von der Kanzlei testen.
- **Finanzübersicht** (Menü „Auswertungen“, auch ohne eingeschaltete Buchhaltung): Einnahmen, Ausgaben und Ergebnis je Monat, voraussichtliche Umsatzsteuer je Zeitraum mit Abgabetag und eine Checkliste für den Jahresabschluss, einschließlich Lieferanten, deren Monatsrechnung vermutlich fehlt. Eine Schätzung, kein Steuerformular.
- **Onlineshops** (Menü „Rechnungen → Onlineshops“, Lesen auch per REST und MCP): holt Bestellungen aus WooCommerce, Shopify und Shopware 6 und liest den Umsatzsteuer-Transaktionsbericht von Amazon ein. Du wählst einmal je Shop: Rechnung hier schreiben (Entwurf oder gleich fertig) oder nur den Umsatz übernehmen (einzeln oder je Tag). Jede Bestellung zählt genau einmal, Erstattungen werden nachgeführt, unklare Steuerfälle kommen zur Prüfung statt in die Buchhaltung. Bisher nur mit nachgebauten Shops getestet; eBay fehlt.
- **Plugins** (Einstellungen → Plugins, ab Werk aus): Tesla-Supercharger-Rechnungen über die Fleet-API und Cloudflare-Belege über die dokumentierte Cloudflare-API (Token nur mit Leserecht für die Abrechnung; bisher nur mit Attrappen getestet) abrufen, Rechnungen ausgewählter Bestellungen aus einem normalen Amazon-Konto mit der mitgelieferten Chrome-Erweiterung übertragen und Belege an DATEV Upload Mail weiterleiten, jeden genau einmal. Zugangsdaten liegen verschlüsselt; Plugins sind fest eingebaut, fremder Code wird nie geladen.
- **Buchhaltungskern (Vorerfassung, standardmäßig aus)** (Einstellungen → Buchhaltung): ein doppeltes Journal für Ausgangsrechnungen, Gutschriften, Stornos, Zahlungen und Gegenbuchungen. Kontenrahmen SKR03 oder SKR04 (aus der DATEV-Zuordnung übernommen, Kontonummern mit dem Steuerberater abzustimmen), Soll- oder Ist-Versteuerung je Geschäftsjahr, USt-Voranmeldungs-Kennzahl und EÜR-Schlüssel an jeder Buchungszeile, Eröffnungswerte und ein Einrichtungsassistent. Eingeschaltet wird direkt nach der Einrichtung; die DATEV-Kontenzuordnung musst du nur für den DATEV-Export bestätigen. Gebucht wird aus einer Warteschlange durch einen seriellen Lauf (Scheduler-Job `accounting` oder „Jetzt buchen“); vorhandene Belege werden ab dem Buchführungsbeginn nachgebucht („Bestand aufbauen“). Das Journal ist append-only (Korrektur nur per Gegenbuchung), je Geschäftsjahr lückenlos nummeriert und von der Hash-Kette der Kettenprüfung erfasst, die jede Buchung nachrechnet. Lesen per REST und MCP; Buchen, Klären und Monate schließen gehen dort ebenfalls (Scope write). Es ist eine Vorerfassung: verbindlich bleibt die Buchführung deines Steuerberaters. Eingangsbelege werden ebenfalls kontiert und gebucht (siehe unten), Monate lassen sich schließen und an die Kanzlei übergeben, ein Handbuchungsformular deckt Privatentnahmen und -einlagen ab. Der Journal-Export je Geschäftsjahr (ZIP mit Buchungssätzen, Journalzeilen, Summen und Salden und Kontenplan, kein DATEV-Buchungsstapel; den gibt es oben) zeigt der Kanzlei das ganze Jahr; der Betreiber kann das Einschalten mit `ACCOUNTING_ENABLE=0` sperren.
- **Eingangsbelege buchen, Perioden und Buchungen klären** (bei eingeschalteter Buchhaltung): Die Belegseite zeigt auf der einen Seite den Beleg, auf der anderen die Buchung. Kategorie, Umsatzsteuer und Zahlweg sind als markierter Vorschlag ausgefüllt; Beträge, Text, Datum und das Aufteilen auf mehrere Kategorien (auch Bewirtung 70/30) stehen unter Details. Ein Knopf speichert und bucht nach einer Bestätigung, die Betrag, Kategorie, Steuer und Zahlweg in einem Satz nennt, offen oder sofort bezahlt (auch „privat bezahlt“ gegen das Einlagekonto); von selbst gebucht wird nie. Vorschläge lernen aus deinen letzten fünf Buchungen beim selben Lieferanten, nennen ihren Grund und lassen sich je Lieferant festhalten oder vergessen, mit festen Regeln und ohne externen Dienst. Zahlungen erfasst du von Hand mit Zahltag und Skonto (ein Doppelklick legt nie eine zweite Zahlung an); Buchung und Zahlung werden per Gegenbuchung mit Begründung storniert. Ein Handbuchungsformular bucht Privatentnahmen, Privateinlagen und freie Buchungen. Was nicht automatisch gebucht werden kann, steht unter „Buchungen klären“ mit festem Grund und Aktionen (erneut versuchen, Konto nachtragen, im nächsten offenen Monat buchen, von Hand auflösen, erledigen). Monate werden der Reihe nach geschlossen, lassen sich mit Begründung wieder öffnen und an den Steuerberater übergeben; in einen geschlossenen Monat bucht nichts. Der Prüferexport enthält das Journal. Auch per REST und MCP (Perioden nur lesen und schließen).
- **Bank-Ausgänge, Regeln, fehlende Belege und Kassenbuch** (bei eingeschalteter Buchhaltung): Der Bankabgleich übernimmt auch Belastungen, Rückgaben eigener Überweisungen und die Kontosalden; jede importierte Auszugsdatei wird unverändert und write-once aufbewahrt. Jede Zahlung zeigt einen Vorschlag im Klartext mit Begründung; sonst fragt ein Dialog zuerst, wofür die Zahlung war, und zeigt danach nur die nötigen Felder. Ein fehlender Beleg lässt sich dort hochladen oder fotografieren oder durch einen Eigenbeleg ersetzen. Auf der Belegseite wird eine passende Bankzahlung angeboten, Buchen und Verknüpfen sind dann ein Schritt. Ein Umsatz wird einer Eingangsrechnung (Zahlung inkl. Skonto oder bereits bezahlt), einer Buchungskategorie (mit Steuerschlüssel), einer privaten Entnahme oder Einlage, einer Umbuchung zwischen eigenen Konten (beide Seiten werden gepaart) oder dem Kassenbuch (Abhebung oder Einzahlung) zugeordnet; mehrere Zeilen je Umsatz, immer mit Prüfung des erwarteten Betrags, Rücknahme per Gegenbuchung mit Begründung. Bankregeln (Bedingungen: Richtung, eigene und Gegenkonto-IBAN, Text, Betragsspanne) machen Vorschläge; ohne Regel richtet sich die Kategorie nach deinen letzten Zuordnungen mit derselben Gegenkonto-IBAN und wird auf Wunsch zur Regel; die Autobuchung ist ab Werk aus, nur je Regel mit Obergrenze, nie für Kategorien mit Belegpflicht, jeder Treffer wird protokolliert. „Belege fehlen“ listet Kategorie-Buchungen ohne Beleg (mit Vorschlägen) und erzeugt für Ausgaben ohne Original einen Eigenbeleg (PDF, ohne Vorsteuer). Der Saldo-Abgleich vergleicht je Konto den Auszugssaldo mit dem Journal. Eine Nachlese trägt Belastungen aus früher importierten Dateien nach. Das Kassenbuch startet in einem Schritt: großer Bestand, zwei Knöpfe für Einnahme und Ausgabe, Beleg scannen, aufteilen auf mehrere Kategorien und Steuersätze, Geld zur Bank oder von der Bank, Kasse zählen, Monat abschließen, Druck als PDF und Tabelle als CSV; lückenlose Nummer, nie ein negativer Bestand, kein Kassensystem. REST und MCP decken alles ab, auch das Archivieren eines leeren Kassenbuchs (Zuordnung einer IBAN zum Geldkonto und Autobuchung nur in der Oberfläche). Der Prüfer-Export enthält die Bank- und Kassentabellen und die Auszugsdateien; interne Notizen sind nie enthalten, die Bemerkung zu einem Kassensturz ist Teil des Zählprotokolls und wird exportiert.
- **Anlagen, EÜR, Umsatzsteuer-Werte und ZM** (bei eingeschalteter Buchhaltung; Vorerfassung, verbindlich ist die Buchführung der Kanzlei): ein Anlagenverzeichnis (lineare AfA monatsgenau, geringwertige Wirtschaftsgüter bis 800 Euro netto, Sammelposten über 250 bis 1.000 Euro, Altbestand mit Restbuchwert, Abgang mit zeitanteiliger AfA), angelegt aus einer Bank-, Kassen- oder Belegbuchung oder von Hand, und ein AfA-Jahreslauf mit Vorschau, der je Anlagegut und Jahr genau einmal bucht (je Gut stornierbar, solange der Dezember offen ist). Unentgeltliche Wertabgaben (etwa die private Nutzung eines Betriebs-Kfz) werden mit Umsatzsteuer auf den von dir angegebenen Betrag gebucht. Die Einnahmenüberschussrechnung (EÜR) rechnet je Zeile der „Anlage EÜR 2026“ zahlungsbezogen (2027 nach den Zeilen 2026 mit Hinweis, bis der neue Vordruck veröffentlicht ist): Teilzahlungen werden centgenau über Jahre verteilt, die 10-Tage-Regel gilt erst nach deiner Bestätigung, und was sich nicht sicher zuordnen lässt, steht als Klärposten statt geraten zu werden; das Anlagenverzeichnis füllt die Anlage AVEÜR. Die Werte der Umsatzsteuer-Voranmeldung kommen je Monat oder Quartal mit den Zeilen und Kennzahlen des Vordrucks USt 1 A 2026 (die Zeilen 2027 sind übernommen und als ungeprüft gekennzeichnet), Sondervorauszahlung (ein Elftel) und Fälligkeiten; die Werte der ZM liefert die Anwendung mit einer CSV-Datei für den Import im Portal (eine fehlende USt-IdNr. ist ein Klärposten). Eine Kurzauswertung zeigt Einnahmen und Ausgaben nach Kategorie und Monat mit Vorjahr. „Als übermittelt markieren“ hält die Werte unveränderlich fest und zeigt nach späteren Buchungen eine Abweichung („berichtigte Meldung nötig“). Zeilen und Kennzahlen sind an den Vordrucken 2026 geprüft, ungeprüfte Punkte (Rundung auf volle Euro, Zeitpunkt zweier Kennzahlen bei Ist-Versteuerung) sind gekennzeichnet. Es wird nichts an die Finanzverwaltung übermittelt, ein PDF der Vordrucke gibt es nicht. Berichte, Anlagen, AfA-Lauf, Wertabgabe und die 10-Tage-Entscheidung gibt es auch per REST und MCP; Markieren als übermittelt und die USt-Einstellungen je Jahr, der ZM-Zeitraum und „Neue Standardkonten übernehmen“ nur in der Oberfläche.
- **BWA, GuV, Kontenblatt und Versand an die Steuerberatung** (bei eingeschalteter Buchhaltung): eine Übersicht mit allen Auswertungen, je einer Zahl als Vorschau und Suche nach den üblichen Namen. Die BWA im verbreiteten Aufbau zeigt Monat, Quartal oder Jahr mit aufgelaufenen Werten, Vorjahr und Abweichung, erklärt das Ergebnis in Sätzen und lässt sich bis zum Beleg aufklappen; der Unterschied zur EÜR wird vorgerechnet. GuV nach dem Gesamtkostenverfahren als Entwurf für die Kanzlei. PDF und CSV für BWA, GuV, EÜR, Umsatzsteuer, ZM, Summen und Salden und Offene Posten, per Knopf oder auf Wunsch monatlich an die Steuerberatung (Standard aus). BWA, GuV und Kontenblatt auch per REST und MCP.
- **Fahrten und Reisekosten für dich selbst** (bei eingeschalteter Buchhaltung; Menü „Fahrten & Reisen“): Kilometergeld für ein privates Fahrzeug und Verpflegungspauschale (Inland; Auslandssätze trägst du ein), gerechnet mit den Sätzen des Jahres. Ein Knopf bucht den Monat als Eigenbeleg (PDF) gegen eine Privateinlage, ohne Vorsteuer. Kein Fahrtenbuch und nicht für Arbeitnehmer.
- **Belege in Fremdwährung**: Die Belegseite fragt einmal nach dem Wechselkurs (vorgeschlagen: Durchschnittskurs des Monats, § 16 Abs. 6 UStG), bucht alles in Euro, auch § 13b, und bucht den Unterschied zum tatsächlich abgebuchten Betrag als Kursgewinn oder Kursverlust.
- **Belege und Eingangsrechnungen** (Menü „Belege“, auch per REST und MCP): Rechnungen von Lieferanten annehmen (UBL/CII-XML, PDF mit eingebetteter XML, sonstige PDF/Bilder), die Originaldatei unverändert und unveränderlich aufbewahren (SHA-256, nie gelöscht), PDF oder Foto direkt neben den Angaben anzeigen, eine Lesefassung mit Summenprobe anzeigen und mit dem offiziellen KoSIT-Validator (eigener Java-Prozess, kein externer Dienst) gegen EN 16931 und XRechnung prüfen. Das Ergebnis betrifft nur Format und Regeln der Norm, nicht die inhaltliche Richtigkeit. Dazu ein Bearbeitungsablauf (neu, geprüft, freigegeben, als bezahlt vermerkt oder abgelehnt mit Grund, alles im Änderungsprotokoll), Lieferant als Kontakt zuordnen oder anlegen, interne Notiz, Fälligkeit mit Skonto und Benachrichtigung, Zahlungsangaben mit GiroCode und Warnung bei geänderter IBAN, Übergabe als ZIP an die Buchhaltung und Aufnahme in den Prüferexport. Optional ruft die Anwendung ein eigens eingerichtetes Rechnungs-Postfach per IMAP ab (standardmäßig aus, Anmeldung mit Passwort, Mails werden nie gelöscht oder verschoben): XML- und PDF-Anlagen landen zur Sichtung in einer Zwischenablage und werden erst mit „Übernehmen“ zu Eingangsrechnungen. Jeder Beleg hat einen Typ (Rechnung, Quittung/Kassenbon, Gutschrift, Eigenbeleg, Sonstiger Beleg); am Handy macht der eingebaute **Beleg-Scanner** aus Fotos saubere Seiten (Rand erkennen und prüfen, entzerren, Schatten ausgleichen; alles auf dem Gerät, ohne fremden Dienst) und legt sie als ein PDF-Original ab (EXIF und Standort werden entfernt, Bildanlagen aus dem Postfach werden ebenfalls angenommen). Angaben und Buchung stehen in einem Formular mit einem Knopf; nachgefragt wird nur bei Auffälligkeiten (mögliche Dublette, neuer Lieferant, geänderte IBAN, unsicherer Vorschlag, ungewöhnlicher Betrag), und „Rückgängig“ storniert die eben erfasste Buchung. In der Liste lassen sich mehrere Belege auf einmal buchen, wenn der Server nichts Auffälliges findet, mit einer Kategorie versehen oder als bezahlt markieren. Am Handy erscheinen PDF-Seiten als Bilder zum Vergrößern. Offene Belege lassen sich der Reihe nach buchen („Beleg 2 von 7“), und die Anwendung lässt sich auf den Startbildschirm legen. Die Kopfdaten liest die Anwendung auf dem eigenen Server aus der E-Rechnung, der PDF-Textebene oder per **Texterkennung aus Foto und Scan** (tesseract, kein fremder Dienst; `RECEIPT_OCR=off` schaltet sie ab) und bietet sie nur als markierten Vorschlag an, den du prüfst und speicherst; ältere Belege ohne Betrag liest ein Knopf in der Liste gesammelt neu aus. Optional kann ein Endpunkt deiner Wahl im Chat-Completions-Format (z. B. ein Server im eigenen Netz) Fotos und Scans lesen; das ist standardmäßig aus, auf vom Betreiber freigegebene Server beschränkt, braucht eine Datenschutzbestätigung, und Vorschläge werden nie automatisch übernommen; eine so gelesene IBAN gilt bis zu deiner Bestätigung als unbestätigt. Positionen werden nicht gelesen. Es wird keine Überweisung ausgeführt.
- **Einnahmen ohne eigene Rechnung** (Menü „Rechnungen → Andere Einnahmen“, auch per REST; auch ohne eingeschaltete Buchhaltung): Rechnungen aus einem anderen Programm hochladen, einzeln oder viele auf einmal (PDF, E-Rechnung, Bild), oder sonstige Einnahmen erfassen: Verkauf über einen Marktplatz, Erstattung, Zinsen, Zuschuss. Die Originaldatei bleibt unverändert im Archiv, Angaben und Kunde werden vorgeschlagen. Deine eigenen Rechnungsnummern bleiben unberührt, die fremde Nummer wird gespeichert. Dieselbe Datei oder Nummer wird erkannt, auch gegen eigene Rechnungen; vor doppeltem Umsatz warnt das Programm deutlich. Die Steuerfälle (19 und 7 %, § 19, Reverse Charge, EU, Drittland) kommen in Voranmeldung, ZM, EÜR und Umsatzauswertungen an. Zahlungen trägst du ein oder übernimmst sie aus dem Bankabgleich, Überfälliges ist sichtbar. Mahnen gibt es dafür nicht.
- **Lieferanten bezahlen, regelmäßige Ausgaben und Geldvorschau** (Menü „Bank“ und „Belege“, auch ohne eingeschaltete Buchhaltung): „Lieferanten bezahlen“ macht aus ausgewählten offenen Belegen eine SEPA-Überweisungsdatei (pain.001.001.09) fürs Onlinebanking, mit IBAN-Prüfung, Skonto-Vorschlag, Bestätigung bei geänderter Lieferanten-IBAN und Schutz gegen doppeltes Ausgeben; das Programm überweist nie selbst. „Regelmäßige Ausgaben“ erwartet Beleg und Zahlung von Miete, Versicherung oder Abos und meldet, was fehlt, mit Erinnerung an Kündigungsfristen. Die „Geldvorschau“ schätzt den Kontostand der nächsten drei Monate Woche für Woche, jede Zahl lässt sich aufklappen.
- **Offene Posten, Umsätze und Ausgaben, Planung** (Menü „Auswertungen“, auch ohne eingeschaltete Buchhaltung): „Offene Posten“ zeigt, was dir Kunden schulden und was du Lieferanten schuldest, je Kontakt mit Altersstufen (nicht fällig, 1 bis 30, 31 bis 60, 61 bis 90, über 90 Tage), zum heutigen oder einem früheren Stichtag, mit Druckansicht und CSV. „Umsätze und Ausgaben“ zeigt Umsatz je Kunde und Artikel sowie Ausgaben je Lieferant und Kategorie für Monat, Quartal, Jahr oder einen freien Zeitraum im Vergleich zum Vorjahr. „Planung“ hält einen Plan je Jahr fest, auf Wunsch aus dem Vorjahr vorbefüllt, und stellt ihn den echten Zahlen gegenüber. Währungen werden nie zusammengezählt.
- **Kostenstellen** (Einstellungen → Kostenstellen, auch ohne eingeschaltete Buchhaltung): Bereiche wie „Werkstatt“ oder „Laden“ anlegen und an Rechnungen, Belegen, sonstigen Einnahmen und regelmäßigen Ausgaben wählen, auch nach dem Festschreiben (rein intern, nie auf dem PDF, jede Änderung im Protokoll). Die Auswertung zeigt je Kostenstelle Einnahmen, Ausgaben und Ergebnis, mit CSV. DATEV bekommt die Kostenstelle im Feld KOST1. Ohne angelegte Kostenstelle erscheint nirgends ein Feld.
- **Postversand über LetterXpress** (standardmäßig aus, Trockenlauf, Bestätigung je Moduswechsel und je Beleg; Mahnautomatik nur mit ausdrücklicher Einstellung).
- **API-Erweiterungen**: `updatedSince` und Cursor-Paginierung in Listen, Anlegen + Festschreiben + Zahlung in einem Aufruf mit Pflicht-`Idempotency-Key` (24 h Wiedergabe), Sammel-Kontakte (max. 100), Sammel-Storno, Brutto-Eingabe (Abweichung bis 1 Cent je Steuersatz als Rundungsbetrag BT-114, Zahlbetrag = Bruttoziel).
- **Berliner Zeit**: Rechnungs-, Fälligkeits- und Lieferdatum in der E-Rechnung (BT-2/BT-9/BT-72), Skonto-Fristdatum und -Fristende, Monats-/Jahresgrenzen der Auswertungen und das OSS-Jahr folgen dem Berliner Kalendertag; die Überfälligkeit zählt weiter UTC-Tage, das Mahnwesen (Zinsbeginn, Fälligkeitsprüfung der Mahnstufen) rechnet mit dem Berliner Kalendertag.

### Status

Seit September 2026 im produktiven Einsatz für echte Rechnungen. Alles oben Genannte funktioniert und ist durch Tests abgedeckt; die E-Rechnungen bestehen bei jedem CI-Lauf die offiziellen Validatoren. Bewusst nicht Teil des Projekts: Bilanz, Lohn, eine Warenwirtschaft über den einfachen Bestand hinaus, eine vollständige Finanzbuchhaltung und Mehrbenutzer/Rollen (der Buchhaltungskern ist eine Vorerfassung für den Steuerberater; der DATEV-Export übergibt Daten als Datei). Die Software rechnet Werte für ZM (§ 18a UStG), Umsatzsteuer-Voranmeldung und OSS-Meldung (§ 18j UStG), übermittelt aber nichts. Siehe [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md) und die ehrliche Liste der **[bekannten Einschränkungen](docs/LIMITATIONEN.md)**.

## Dokumentworkflow

Angebot → Auftragsbestätigung → Lieferschein → Rechnung, alles verknüpft:

1. **Angebot** anlegen (Entwurf, editierbar), versenden — Status `DRAFT → SENT`.
2. Auf `ACCEPTED` setzen (oder direkt in eine **Auftragsbestätigung** umwandeln).
3. In einen **Lieferschein** umwandeln (Mengen aus Angebot/AB, Überlieferung blockiert) und/oder in einen **Rechnungsentwurf**.
4. Jede Umwandlung wird als Dokumentverknüpfung gespeichert; die **Dokumentkette** (auf jeder Angebots-/Rechnungs-/Lieferschein-Seite sichtbar) zeigt die volle Historie — Angebot → AB → Lieferschein → Rechnung → Zahlungen/Mahnungen.
5. Der Abrechnungsstand (keine/teilweise/voll) wird aus diesen Verknüpfungen abgeleitet, nicht gespeichert.
6. Statt (oder zusätzlich zu) einer vollen Rechnung: **Teilrechnung** (Prozent/Betrag/einzelne Positionen) oder **Abschlagsrechnung** aus Angebot/AB, danach **Schlussrechnung** — Abschläge samt Steuer werden automatisch abgesetzt (§ 14 Abs. 5 UStG).

Dieselben Aktionen auch per MCP: `convert_document`, `create_delivery_note`, `set_document_status`, `duplicate_document`, `create_partial_invoice`, `create_downpayment_invoice`, `create_final_invoice`, `get_billing_state`. Details: [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md), Einschränkungen: [docs/LIMITATIONEN.md](docs/LIMITATIONEN.md).

### Angebot online annehmen lassen

Auf der Angebots-Detailseite (`Dokumente → Angebot`) unter „Annahme-Link" einen Link erzeugen — die URL wird **einmalig** angezeigt (Kopieren-Button), danach nicht mehr abrufbar. Der Kunde öffnet den Link ohne Login, sieht Angebot + PDF-Download und kann annehmen oder ablehnen (Name Pflicht, E-Mail/Kommentar optional). Nach der Entscheidung: Status `ACCEPTED`/`REJECTED`, eine interne Benachrichtigungsmail, und je nach Einstellung (**Einstellungen → Dokumente**) automatisch eine Auftragsbestätigung oder ein Rechnungsentwurf. Der Link kann jederzeit widerrufen werden. Für den Platzhalter `{{offer.link}}` in der Angebots-Mailvorlage `APP_BASE_URL` setzen (`.env`) — sonst bleibt er leer.

### Navigation und Suche
Die Startseite zeigt zuerst, was in den letzten Monaten von den Einnahmen übrig blieb, dann **„Das steht an“**: Anzahl und je ein Knopf für Belege zum Buchen, offene Zahlungen, fehlende Belege, überfällige Rechnungen, Entwürfe, die nächste Umsatzsteuer-Voranmeldung mit Frist und die Kasse. Es steht nur da, was wirklich zu tun ist. Mit eingeschalteter Buchhaltung folgt, bis zu welchem Monat das Buch fertig ist. Die Seitenleiste hat elf Bereiche (Start, Rechnungen, Angebote & Aufträge, Belege, Bank, Kunden, Projekte, Produkte, Steuern, Auswertungen, Einstellungen); Unterseiten stehen nur im gerade benutzten Bereich. Dazu ein Plus zum Anlegen von überall, „Beträge verbergen“ und die Wahl zwischen hell und dunkel. Am Handy führt eine Leiste unten zu Start, Belegen, Bank, Rechnungen und Menü. Das Suchfeld oben (auch ⌘K / Strg+K) findet Seiten (auch unter ihren früheren Namen), Belege nach Nummer oder Kunde, Kunden und Produkte und bietet Schnellaktionen. **Alle Funktionen** (`/funktionen`) ist ein Verzeichnis von A bis Z mit dem direkten Weg zu jeder Funktion; auch Namen aus Lexware und sevDesk führen hin, und es sagt offen, was nicht enthalten ist.

**Umsatzsteuer vorbereiten** (Steuern → Umsatzsteuer, bei eingeschalteter Buchhaltung) führt Schritt für Schritt durch die Voranmeldung: Belege buchen, Zahlungen zuordnen, fehlende Belege ergänzen, Zahlen ansehen, selbst in ELSTER eintragen, Zeitraum abschließen. Was du schon im alten Programm oder über die Kanzlei abgegeben hast, vermerkst du mit „Schon woanders abgegeben“. Das Programm sendet nichts an das Finanzamt.

Ein Hinweis neben der Versionsnummer zeigt, wenn es auf GitHub eine neuere Version gibt (eine Anfrage am Tag, ohne Daten der Installation; `UPDATE_CHECK=off` schaltet das ab).

### Oberfläche
Alle Farben, Radien, Schatten und Schriften sind Design-Tokens im `@theme`-Block von `src/app/globals.css` (`paper`, `sheet`, `ink`, `pen`, `stamp`, `seal`, `ledger` …); Komponenten nutzen die Token-Klassen (`bg-sheet`, `text-ink-soft` …) statt fester Farben. Der Dunkelmodus folgt der Systemeinstellung (`prefers-color-scheme`) und lässt sich im Menü fest auf Hell oder Dunkel stellen. Die Schriften (Figtree und IBM Plex Mono) liegen lokal über `@fontsource` (SIL OFL) bei — es geht keine Anfrage an einen externen Schriftdienst. Listen werden auf schmalen Bildschirmen als Karten dargestellt, Diagramme passen sich ihrem Container an, und der Tastaturfokus ist als 2-px-Rahmen sichtbar.

## Tech-Stack

Next.js 16 (App Router) · TypeScript (strict) · Prisma 6 · SQLite/PostgreSQL · TailwindCSS · Zod · Vitest.
Geldbeträge als Integer-Cent, Mengen als Integer-Milliunits, Steuer pro EN-16931-Gruppe — siehe [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md).

## Schnellstart (Solo / SQLite — kein Server nötig)

Voraussetzungen: **Node.js ≥ 22.22.2** und npm; `unzip` nur für `npm run validate:erechnung`.

```bash
git clone https://github.com/c-sakel/open-invoice-germany.git
cd open-invoice-germany
npm install
cp .env.example .env            # DATABASE_URL="file:./dev.db" ist Default
npm run db:migrate              # Schema anlegen
npm run db:seed                 # optionale Demo-Daten
npm run dev                     # http://localhost:3000
```

Die SQLite-Datei liegt unter `prisma/dev.db` und gehört nur dir. Beim ersten Start legst du unter **`/setup`** dein Admin-Konto an (nach `npm run db:seed` gibt es einen Demo-Login `admin@example.com` / `demo1234` — bitte ändern). Für **Produktion**: `AUTH_SECRET` in `.env` setzen (`openssl rand -base64 32`) und hinter HTTPS betreiben.

**Nativer Produktivbetrieb ohne Docker** (`npm run build && npm start`): `AUTH_SECRET` ist Pflicht — ohne startet die Sitzungssignierung nicht. Hinter einem TLS-Reverse-Proxy `X-Forwarded-Proto` weiterreichen (das Session-Cookie bekommt `Secure` nur bei HTTPS; reines HTTP im LAN funktioniert ebenfalls). Sendet der Proxy den Header nicht, `SESSION_COOKIE_SECURE=true` setzen.

**In der App:** `Einstellungen` (Unternehmen anlegen) → `Kunden` → `Neue Rechnung` → Position erfassen → **Festschreiben** (vergibt die Nummer, macht GoBD-konform unveränderbar) → **PDF**- und **XRechnung**-Export. Komplette Schritt-für-Schritt-Anleitung: **[docs/ANLEITUNG.md](docs/ANLEITUNG.md)**.

## Mit Docker (PostgreSQL)

Ab Version 1.0.1 erscheint zu jedem Release ein fertiges Image für `linux/amd64` und `linux/arm64`: **`ghcr.io/c-sakel/open-invoice-germany`** (z. B. Tags `1.1.0`, `1.1`, `1`, `latest`).

```bash
# .env neben docker-compose.yml anlegen (nie committen):
#   POSTGRES_PASSWORD=<openssl rand -hex 24>
#   AUTH_SECRET=<openssl rand -hex 32>
docker compose up -d            # lädt das Image; mit --build stattdessen aus diesem Checkout bauen
```

Danach `http://localhost:3000` öffnen und unter `/setup` das Konto anlegen. Die App lauscht nur auf `127.0.0.1` — für den Zugriff von außen einen TLS-Reverse-Proxy davorsetzen. `OIG_VERSION` in der `.env` legt eine Version fest (Standard `1`, also die neueste 1.x).

Das Image entsteht aus dem Standalone-Output von Next.js und enthält nur, was der Server zur Laufzeit braucht — keine Screenshots, Doku, Tests oder Entwicklungsabhängigkeiten (der Build-Kontext ist eine Whitelist in `.dockerignore`). Es läuft als unprivilegierter Benutzer `node` (UID 1000) mit `tini` als Init-Prozess — die Programmdateien gehören root, beschreibbar sind nur die Datenverzeichnisse; die Compose-Datei entzieht zusätzlich alle Linux-Capabilities. Migrationen laufen bei jedem Start (`prisma migrate deploy`).

Zwei benannte Volumes halten neben `oig-db` die Daten: `oig-attachments` (Beleganhänge, `ATTACHMENTS_DIR`) und `oig-archive` (write-once-Belegarchiv, `ARCHIVE_DIR`). Alle drei sichern.

**Update von einem Image vor 1.0.1** (lief als root): Die Volumes gehören noch root, der Container startet dann nicht und nennt den Befehl. Einmalig den Eigentümer umstellen:

```bash
docker compose run --rm --user root --cap-add CHOWN --cap-add DAC_READ_SEARCH \
  --entrypoint chown app -R node:node /app/data
```

**Bestehende Instanz aktualisieren.** Wurde die Datenbank mit einer älteren Version
per `prisma db push` angelegt, fehlt ihr die Migrationshistorie. Der Container
startet dann nicht, sondern nennt den einmalig nötigen Befehl. Vorher ein Backup
ziehen.

**`migrate resolve` nicht blind ausfuehren.** Die Baseline `0_init` bildet den
aktuellen Stand ab, inklusive `RecurringInvoice`, `RecurringInvoiceLine` und
`Invoice.recurringInvoiceId`. Eine ältere Bestandsinstanz kennt diese Tabellen und
Spalten unter Umständen nicht. Wird die Baseline ungeprüft als angewendet
markiert, glaubt Prisma, das Schema sei vollständig, und spätere Abfragen
scheitern mit `column ... does not exist`. Vorher prüfen:

```bash
docker compose run --rm app \
  npx prisma migrate diff --from-url "$DATABASE_URL" \
    --to-schema-datamodel prisma/schema.postgres.prisma --script
```

**Wichtig:** `--to-schema-datamodel` vergleicht gegen den aktuellen Modellstand
(Head), nicht gegen die Baseline `0_init`. Referenz für den Baseline-Stand ist
ausschließlich `prisma/migrations-postgres/0_init/migration.sql`. Der Diff kann
daher auch Tabellen oder Spalten zeigen, die erst in einer **späteren**
Migration unter `prisma/migrations-postgres/` eingeführt wurden (z. B. die
Snapshot-Spalten) — diese gehören **nicht** von Hand eingespielt,
sondern werden nach dem `resolve` automatisch von `migrate deploy` nachgezogen.
Ob eine Spalte/Tabelle zur Baseline gehört, zeigt
`grep -l "<spaltenname>" prisma/migrations-postgres/*/migration.sql`: taucht sie
nur in `0_init` auf, gehört sie zur Baseline; taucht sie (auch) in einer
späteren Migration auf, stammt sie von dort und wird nicht per Hand angelegt.

- **Ausgabe leer** (nur der Kommentar "This is an empty migration"): die
  Datenbank entspricht bereits der Baseline. `migrate resolve --applied 0_init`
  unten ist sicher.
- **Ausgabe enthält nur `CREATE TABLE` / `ALTER TABLE ... ADD COLUMN` /
  `CREATE INDEX` / `ALTER TABLE … ADD CONSTRAINT` (Fremdschlüssel)**: nur die
  Anweisungen einspielen, die zu `0_init` gehören (siehe `grep`-Regel oben);
  Anweisungen zu Spalten/Tabellen aus späteren Migrationen weglassen. Geprüftes
  SQL mit `docker compose run --rm app npx prisma db execute --url
  "$DATABASE_URL" --stdin` einspielen, danach mit `migrate resolve` fortfahren.
- **Ausgabe enthält irgendein `DROP`**: abbrechen. Nicht anwenden, kein
  `migrate resolve` ausführen. Die Datenbank enthält Daten, die die Baseline
  nicht kennt — vorher Rücksprache halten.

Ist der Diff sauber (oder wurde eingespielt):

```bash
docker compose run --rm app \
  npx prisma migrate resolve --config prisma.postgres.config.ts --applied 0_init
```

Danach startet der Container normal; künftige Schemaänderungen laufen über
`prisma migrate deploy`.

**Ist ein Migrationseintrag in `_prisma_migrations` als fehlgeschlagen markiert**,
verweigert `migrate deploy` die Ausführung und der Container startet nicht. Das
ist gewollt (fail-closed) statt bei unsicherem Schemazustand einfach
weiterzulaufen. Prüfen, was die Migration teilweise angerichtet hat, dann mit
`prisma migrate resolve --rolled-back <name>` auflösen.

`docker-compose.yml` startet App + PostgreSQL. XRechnung und ZUGFeRD erzeugt die App selbst, ein Zusatzdienst ist nicht nötig. Das Postgres-Schema liegt in `prisma/schema.postgres.prisma` (modellidentisch, nur andere Datasource).

## E-Mail-Versand einrichten

Nur SMTP — keine eingebaute Anbindung an Versanddienste per API (siehe [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md)). Schritte:

1. Unter **Einstellungen → E-Mail-Versand** SMTP-Host, Port, Verschlüsselung, Zugangsdaten und Absenderadresse eintragen.
2. `AUTH_SECRET` (siehe `.env.example`) dient auch als Schlüssel für das gespeicherte SMTP-Passwort — vor der Mail-Einrichtung setzen und das Passwort nach einem Wechsel von `AUTH_SECRET` neu eintragen.
3. Mit **Testmail senden** die Einstellungen prüfen, bevor echte Belege verschickt werden.
4. Unter **Einstellungen → Vorlagen** die mitgelieferten Mailvorlagen (Betreff/Text/Signatur) je Belegart anpassen oder eigene anlegen; Platzhalter wie `{{document.number}}` listet der Editor auf.
5. Versendet wird derzeit nur als Text, ohne Zustell-/Bounce-Tracking (Status bleibt `SENT`) — alle Einschränkungen in [docs/LIMITATIONEN.md](docs/LIMITATIONEN.md).

## Tests

```bash
npm test          # Vitest: Money, Steuer, Nummernkreis, GoBD-Unveränderbarkeit, Hash-Chain, EN-16931
```

Die Integrationstests beweisen u. a. **lückenlose, unveränderbare Nummernkreise** und dass festgeschriebene Rechnungen nicht editierbar sind.

## E-Rechnung-Validierung

```bash
npm run validate:erechnung      # offizielle Schematron-Regeln, ohne Java
```
Prüft die erzeugte XRechnung gegen die **offiziellen Schematron-Regeln** in purem Node via SaxonJS:
- **EN-16931-UBL-Schematron** (ConnectingEurope) und
- **XRechnung-CIUS / BR-DE** (offizielle KoSIT-Konfiguration 3.0.2; benötigt `unzip`).

Das ist im Kern dieselbe Schematron-Prüfung wie der **[KoSIT-Validator](https://github.com/itplr-kosit/validator)** für die lokale Prüfung ohne Java. In der CI ist der KoSIT-Validator der **harte Gate** für dieselben Beispiele (samt XSD-Prüfung). Schnelle Kernregeln sind Teil von `npm test`.

### Eingangsrechnungen prüfen

Das Docker-Image enthält den KoSIT-Validator 1.6.3 (Apache-2.0, enthält Saxon-HE unter MPL 2.0) mit der XRechnung-Konfiguration 3.0.2 (Apache-2.0) und den EN-16931-Regeln (EUPL-1.2, mit AGPL-3.0 kompatibel), ausgeführt als eigener Prozess mit zugeschnittener OpenJDK-21-Laufzeit (GPL-2.0 mit Classpath Exception). Die Artefakte werden beim Bau mit festen SHA-256-Summen geladen (`scripts/fetch-einvoice-validator.sh`, Pins in `assets/einvoice-validation/pins.env`); Lizenztexte und Quellen stehen in [assets/einvoice-validation/LICENSES/README.md](assets/einvoice-validation/LICENSES/README.md) und im Image unter `/opt/validator/LICENSES`. Lokal ohne Docker: Skript einmal ausführen und `EINVOICE_JAVA` setzen (Java 17 oder neuer). `INCOMING_VALIDATION=off` schaltet die Prüfung ab.

Der Kontoabruf nutzt die FinTS-Bibliothek `lib-fints` (LGPL-2.1-or-later) als unverändertes npm-Paket, das sich in `node_modules` austauschen lässt; das ist mit der AGPL-3.0 dieser Software vereinbar. Das Bankverzeichnis (`src/domain/bank-directory/banks.json`) stammt aus hbci4java (LGPL-2.1-or-later), Herkunft und Lizenztext liegen daneben.

## Mitmachen

Beiträge willkommen — siehe [CONTRIBUTING.md](CONTRIBUTING.md). Rechtliche Korrekturen bitte mit Quelle (Norm/BMF-Schreiben) gegen [COMPLIANCE.md](COMPLIANCE.md).

## Wartung

Weiterentwickelt und gepflegt von [sakel-it.de](https://sakel-it.de).
Entstanden aus dem Projekt OpenInvoice Germany der [AutomationsManufaktur](https://automationsmanufaktur.de) ([Original-Repository](https://github.com/automationsmanufaktur-labs/open-invoice-germany)); Lizenz und Urheberhinweise gelten unverändert weiter.

## Lizenz

**[AGPL-3.0](LICENSE).** Du darfst die Software nutzen, ändern und selbst hosten. Wer sie als Netzwerk-Dienst betreibt, muss den (modifizierten) Quellcode den Nutzern verfügbar machen — so bleibt das Projekt für alle frei. Begründung der Lizenzwahl: [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md#4-lizenz-empfehlung).
