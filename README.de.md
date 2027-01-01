<div align="center">

<img src="assets/banner.de.jpg" alt="OpenInvoice Germany: Rechnungen und Buchhaltung, selbst gehostet" width="100%" />

# OpenInvoice Germany

**Rechnungen schreiben, Belege buchen, Umsatzsteuer vorbereiten. Kostenlos, Open Source und auf deinem eigenen Server.**

[![CI](https://github.com/c-sakel/open-invoice-germany/actions/workflows/ci.yml/badge.svg)](https://github.com/c-sakel/open-invoice-germany/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/c-sakel/open-invoice-germany?label=Version&color=1a56ff)](https://github.com/c-sakel/open-invoice-germany/releases)
[![Lizenz](https://img.shields.io/badge/Lizenz-AGPL--3.0-1a56ff)](LICENSE)

[English](README.md) · **Deutsch**

[Schnellstart](#schnellstart) · [Funktionen](docs/FUNKTIONEN.md) · [Anleitung](docs/ANLEITUNG.md) · [Installation](docs/INSTALLATION.md) · [Grenzen](docs/LIMITATIONEN.md)

</div>

OpenInvoice Germany ist für Selbstständige und kleine Betriebe in Deutschland gedacht, die ihr Büro selbst machen wollen: vom Angebot über die E-Rechnung bis zur Umsatzsteuer, ohne Monatsgebühr. Deine Daten liegen bei dir.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/startseite-dunkel.png">
  <img src="docs/screenshots/startseite.png" alt="Startseite: was in zwölf Monaten übrig blieb, was heute ansteht, offene Rechnungen und Umsatzsteuer" width="100%">
</picture>

<sub>Alle Firmen, Personen und Beträge in den Bildern sind erfunden. Mit <code>npm run db:demo</code> legst du dir dieselbe Musterfirma an.</sub>

## Was du damit machst

### Rechnungen schreiben

Kunde wählen, Positionen eintragen, rechts läuft das fertige PDF mit. Beim Festschreiben bekommt die Rechnung ihre Nummer und ist danach unveränderbar. XRechnung und ZUGFeRD entstehen von selbst.

| | |
|---|---|
| <img src="docs/screenshots/editor.png" alt="Rechnungseditor mit Kunde, Positionen und Live-Vorschau des PDF"> | <img src="docs/screenshots/rechnungen.png" alt="Rechnungsliste mit Status, Summen und Vorschau der gewählten Rechnung"> |

- Angebote, Auftragsbestätigungen, Lieferscheine, Abschlags- und Schlussrechnungen, Gutschriften, Abos
- Angebote online annehmen lassen, Rechnungen per E-Mail oder Post verschicken
- Kleinunternehmer (§ 19), Reverse Charge, EU-Ausland mit OSS, Fremdwährungen, Skonto
- Eigenes Briefpapier mit Layout-Designer, GiroCode zum Bezahlen per Banking-App
- Mahnwesen mit Stufen, Gebühren und Verzugszinsen ([Bild](docs/screenshots/mahnwesen.png))

<p align="center"><img src="docs/screenshots/pdf-rechnung.png" alt="Fertige Rechnung als PDF nach DIN 5008 mit GiroCode" width="380"></p>

### Belege erfassen und buchen

Beleg fotografieren, hochladen, aus dem Postfach holen oder direkt beim Anbieter abrufen. Die Software liest die Daten aus, schlägt die Kategorie vor und merkt sich deine Wahl.

| | |
|---|---|
| <img src="docs/screenshots/beleg.png" alt="Beleg links als PDF, rechts die ausgelesenen Angaben und der Buchungsvorschlag"> | <img src="docs/screenshots/bank.png" alt="Bankumsätze mit passendem Beleg oder passender Rechnung als Vorschlag"> |

- Bankkonto verbinden (FinTS, nur lesend) oder Kontoauszug als CAMT oder CSV einlesen
- Zahlungen werden Rechnungen und Belegen zugeordnet, du bestätigst nur noch
- Kassenbuch mit Kassensturz ([Bild](docs/screenshots/kassenbuch.png)), Fahrten und Reisekosten, fehlende Belege im Blick
- Lieferanten per SEPA-Datei bezahlen, Geldvorschau für die nächsten Wochen ([Bild](docs/screenshots/geldvorschau.png))

### Steuern und Auswertungen

Schritt für Schritt zur Umsatzsteuer-Voranmeldung, dazu BWA, EÜR und Offene Posten in Sätzen, die man versteht. Die Zahlen trägst du selbst in ELSTER ein oder gibst sie an deine Kanzlei.

| | |
|---|---|
| <img src="docs/screenshots/umsatzsteuer.png" alt="Umsatzsteuer vorbereiten in sechs Schritten, hier die Zahlen für November"> | <img src="docs/screenshots/bwa.png" alt="BWA mit einer kurzen Zusammenfassung in Worten und der Tabelle darunter"> |

- Umsatzsteuer-Voranmeldung, EÜR, GuV, Zusammenfassende Meldung, OSS-Meldung
- Anlagenverzeichnis mit Abschreibung, Kostenstellen, Jahresplanung
- Übergabe an die Steuerberatung: DATEV-Buchungsstapel, Auswertungen als PDF und CSV, eigener Lesezugang

### Projekte, Zeiten und Lager

Uhr starten, arbeiten, abrechnen. Aus erfassten Stunden wird mit einem Klick eine Rechnung, das Budget behältst du im Blick.

<img src="docs/screenshots/projekt.png" alt="Projektseite mit laufender Uhr, Budget, offenen Stunden und dem Knopf Rechnung schreiben" width="100%">

Dazu Aufgaben mit Erinnerung und ein kleines Lager mit Barcode und Etiketten.

### Unterwegs am Handy

Im Browser öffnen, zum Startbildschirm hinzufügen, fertig. Belege scannst du mit der Kamera, die Uhr läuft weiter, auch wenn das Handy in der Tasche steckt.

<img src="docs/screenshots/handy.png" alt="Drei Ansichten am Handy: Startseite, Belege scannen, Zeiterfassung" width="100%">

### Kunden, Team und andere Programme

- **Kundencenter:** ein persönlicher Link, unter dem dein Kunde alle Rechnungen und Angebote findet ([Bild](docs/screenshots/kundencenter.png))
- **Online bezahlen** mit Mollie oder Stripe, Bestellungen aus WooCommerce, Shopify und Shopware
- **Team:** Rechte je Bereich, Steuerbüro nur lesend, Zwei-Faktor-Anmeldung und Passkeys
- **[REST-API](docs/API.md)** mit Protokoll, **[Webhooks](docs/WEBHOOKS.md)** und Plugins
- **[KI-Assistent](docs/MCP.md)** (MCP): „Schreib der Müller GmbH eine Rechnung über drei Stunden Beratung“

Die vollständige Liste mit allen Einzelheiten steht in **[docs/FUNKTIONEN.md](docs/FUNKTIONEN.md)**.

## GoBD: was die Software macht und was bei dir bleibt

<img src="docs/screenshots/pruefung.png" alt="Seite Prüfung: Kontrollen mit klarem Ergebnis und Hinweisen" width="100%">

| Das übernimmt die Software | Das bleibt deine Aufgabe |
|---|---|
| Festgeschriebene Rechnungen und Buchungen sind gesperrt, im Programm und in der Datenbank | Belege zeitnah erfassen und richtig zuordnen |
| Lückenlose Nummern, Storno statt Löschen, Änderungsprotokoll mit Prüfsummen-Kette | Datensicherung einrichten und die Rücksicherung proben |
| Belegarchiv mit Prüfung der Dateien, Aufbewahrungsfristen, auf Wunsch zweite Kopie in einem S3-Speicher, die vor Ablauf niemand löschen kann | Unterlagen so lange behalten, wie das Gesetz es verlangt |
| Regelmäßige Kontrollen mit Monatsbericht | Hinweise ansehen und erledigen |
| [Verfahrensdokumentation](docs/screenshots/verfahrensdokumentation.png) in zehn Schritten, als PDF mit Fassungen | Sie wahrheitsgemäß ausfüllen, freigeben und danach arbeiten |
| Prüfpaket zum Mitgeben und Lesezugang für die Betriebsprüfung | Mit der Steuerberatung abstimmen |

> [!IMPORTANT]
> Eine amtliche GoBD-Zulassung gibt es für keine Software. Ob deine Buchführung ordnungsgemäß ist, hängt auch davon ab, wie du arbeitest. Das hier ist keine Steuer- oder Rechtsberatung. Alle rechtlichen Grundlagen mit Quellen stehen in **[COMPLIANCE.md](COMPLIANCE.md)**, ohne Gewähr.

## Schnellstart

### Mit Docker (empfohlen)

`docker-compose.yml` aus diesem Repository in einen Ordner legen und daneben eine Datei `.env` mit zwei eigenen Zufallswerten:

```bash
echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)" >> .env
echo "AUTH_SECRET=$(openssl rand -hex 32)" >> .env
docker compose up -d
```

Dann **http://localhost:3000** öffnen und unter `/setup` dein Konto anlegen. Für den Zugriff von außen gehört ein HTTPS-Proxy davor. Die `.env` gut aufheben: ohne `AUTH_SECRET` lassen sich gespeicherte Zugangsdaten nicht mehr lesen.

### Ausprobieren ohne Server (SQLite)

Du brauchst Node.js ab 22.22.2.

```bash
git clone https://github.com/c-sakel/open-invoice-germany.git
cd open-invoice-germany
npm install
cp .env.example .env
npm run db:migrate
npm run db:demo      # Musterfirma mit einem Jahr erfundener Daten, dauert etwa eine Minute
npm run dev          # http://localhost:3000
```

Anmelden mit `admin@example.com` und `demo1234`. Für den echten Betrieb lässt du `db:demo` weg und legst dein Konto unter `/setup` an.

Updates, Datensicherung, E-Mail-Versand und der Betrieb ohne Docker stehen in **[docs/INSTALLATION.md](docs/INSTALLATION.md)**.

## Was nicht dabei ist

Lohnabrechnung, Bilanz und eine vollständige Finanzbuchhaltung gehören nicht dazu. Die Software sendet nichts an das Finanzamt, auch keine Voranmeldung. Die Buchhaltung ist eine Vorerfassung, verbindlich bleibt die Buchführung deiner Kanzlei. Eine Installation verwaltet eine Firma. Die ehrliche Liste aller Einschränkungen: **[docs/LIMITATIONEN.md](docs/LIMITATIONEN.md)**.

## Datenschutz

Die Software läuft vollständig auf deinem Server und sendet keine Nutzungsdaten. Einmal am Tag fragt sie bei GitHub nach einer neuen Version, ohne Angaben zu deiner Installation (`UPDATE_CHECK=off` schaltet das ab). Bank, Online-Zahlung, Postversand, Shops und KI-Assistent sind nur aktiv, wenn du sie einrichtest. Verbindest du einen KI-Assistenten in der Cloud, gehen die beschriebenen Inhalte an dessen Anbieter: Hinweise zu Auftragsverarbeitung und lokalen Modellen stehen in [docs/MCP.md](docs/MCP.md).

## Dokumentation

| Für dich | Für Technik und Entwicklung |
|---|---|
| [Anleitung](docs/ANLEITUNG.md): Schritt für Schritt durch alle Bereiche | [Installation und Betrieb](docs/INSTALLATION.md) |
| [Alle Funktionen](docs/FUNKTIONEN.md) | [Sicherung und Restore-Test](docs/BETRIEB-VORLAGE.md) |
| [Einschränkungen](docs/LIMITATIONEN.md) | [REST-API](docs/API.md), [Webhooks](docs/WEBHOOKS.md), [MCP](docs/MCP.md) |
| [Rechtliche Grundlagen](COMPLIANCE.md) | [Architektur](docs/ARCHITEKTUR.md) |
| [Versionen und Neuerungen](https://github.com/c-sakel/open-invoice-germany/releases) | [Mitmachen](CONTRIBUTING.md), [Sicherheit](SECURITY.md) |

## Technik

Next.js 16 · TypeScript (strict) · Prisma 6 · SQLite oder PostgreSQL · Tailwind CSS · Zod · Vitest. Beträge sind ganze Cent, Mengen ganze Tausendstel, die Steuer wird je EN-16931-Gruppe gerechnet. Jede Änderung läuft durch automatische Tests, die E-Rechnungen zusätzlich durch den offiziellen KoSIT-Validator und veraPDF.

## Mitmachen

Fehler, Ideen und Pull Requests sind willkommen: [CONTRIBUTING.md](CONTRIBUTING.md). Sicherheitslücken bitte vertraulich melden: [SECURITY.md](SECURITY.md).

## Herkunft und Lizenz

Weiterentwickelt und gepflegt von [sakel-it.de](https://sakel-it.de), seit September 2026 im täglichen Einsatz für echte Rechnungen. Entstanden aus dem Projekt OpenInvoice Germany der [AutomationsManufaktur](https://automationsmanufaktur.de) ([Original-Repository](https://github.com/automationsmanufaktur-labs/open-invoice-germany)); Lizenz und Urheberhinweise gelten unverändert weiter.

**[AGPL-3.0](LICENSE).** Du darfst die Software nutzen, ändern und selbst hosten. Wer sie anderen über das Netz anbietet, muss ihnen auch den geänderten Quellcode geben. So bleibt das Projekt für alle frei. Warum diese Lizenz: [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md#4-lizenz-empfehlung).
