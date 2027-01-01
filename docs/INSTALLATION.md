# Installation und Betrieb

[README](../README.de.md) · [English](INSTALLATION.en.md) · [Anleitung](ANLEITUNG.md) · [Sicherung und Restore-Test](BETRIEB-VORLAGE.md)

## Schnellstart (Solo / SQLite — kein Server nötig)

Voraussetzungen: **Node.js ≥ 22.22.2** und npm; `unzip` nur für `npm run validate:erechnung`.

```bash
git clone https://github.com/c-sakel/open-invoice-germany.git
cd open-invoice-germany
npm install
cp .env.example .env            # DATABASE_URL="file:./dev.db" ist Default
npm run db:migrate              # Schema anlegen
npm run db:seed                 # optional: eine kleine Musterfirma
# oder: npm run db:demo         # optional: ein ganzes Jahr Musterdaten (etwa eine Minute)
npm run dev                     # http://localhost:3000
```

Die SQLite-Datei liegt unter `prisma/dev.db` und gehört nur dir. Beim ersten Start legst du unter **`/setup`** dein Admin-Konto an (nach `npm run db:seed` oder `npm run db:demo` gibt es einen Demo-Login `admin@example.com` / `demo1234` — bitte ändern). Für **Produktion**: `AUTH_SECRET` in `.env` setzen (`openssl rand -base64 32`) und hinter HTTPS betreiben.

**Nativer Produktivbetrieb ohne Docker** (`npm run build && npm start`): `AUTH_SECRET` ist Pflicht — ohne startet die Sitzungssignierung nicht. Hinter einem TLS-Reverse-Proxy `X-Forwarded-Proto` weiterreichen (das Session-Cookie bekommt `Secure` nur bei HTTPS; reines HTTP im LAN funktioniert ebenfalls). Sendet der Proxy den Header nicht, `SESSION_COOKIE_SECURE=true` setzen.

**In der App:** `Einstellungen` (Unternehmen anlegen) → `Kunden` → `Neue Rechnung` → Position erfassen → **Festschreiben** (vergibt die Nummer, macht GoBD-konform unveränderbar) → **PDF**- und **XRechnung**-Export. Komplette Schritt-für-Schritt-Anleitung: **[docs/ANLEITUNG.md](ANLEITUNG.md)**.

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

Zwei benannte Volumes halten neben `oig-db` die Daten: `oig-attachments` (Beleganhänge, `ATTACHMENTS_DIR`) und `oig-archive` (write-once-Belegarchiv, `ARCHIVE_DIR`). Alle drei sichern. Zusätzlich lässt sich unter `Einstellungen → Prüfung → Zweites Archiv` ein S3-Speicher mit Löschschutz verbinden; er ersetzt die Sicherung nicht. Für einen Speicher im eigenen Netz: `S3_ARCHIVE_ALLOW_PRIVATE=1`.

**Update von einem Image vor 1.0.1** (lief als root): Die Volumes gehören noch root, der Container startet dann nicht und nennt den Befehl. Einmalig den Eigentümer umstellen:

```bash
docker compose run --rm --user root --cap-add CHOWN --cap-add DAC_READ_SEARCH \
  --entrypoint chown app -R node:node /app/data
```

`docker-compose.yml` startet App + PostgreSQL. XRechnung und ZUGFeRD erzeugt die App selbst, ein Zusatzdienst ist nicht nötig. Das Postgres-Schema liegt in `prisma/schema.postgres.prisma` (modellidentisch, nur andere Datasource).

## E-Mail-Versand einrichten

Nur SMTP — keine eingebaute Anbindung an Versanddienste per API (siehe [docs/ARCHITEKTUR.md](ARCHITEKTUR.md)). Schritte:

1. Unter **Einstellungen → E-Mail-Versand** SMTP-Host, Port, Verschlüsselung, Zugangsdaten und Absenderadresse eintragen.
2. `AUTH_SECRET` (siehe `.env.example`) dient auch als Schlüssel für das gespeicherte SMTP-Passwort — vor der Mail-Einrichtung setzen und das Passwort nach einem Wechsel von `AUTH_SECRET` neu eintragen.
3. Mit **Testmail senden** die Einstellungen prüfen, bevor echte Belege verschickt werden.
4. Unter **Einstellungen → Vorlagen** die mitgelieferten Mailvorlagen (Betreff/Text/Signatur) je Belegart anpassen oder eigene anlegen; Platzhalter wie `{{document.number}}` listet der Editor auf.
5. Optional unter **Einstellungen → E-Mail** die HTML-Fassung einschalten; sie geht zusätzlich zum Text hinaus. Unzustellbare Mails erkennt das Programm an den Zustellberichten im eingerichteten Rechnungs-Postfach. Einschränkungen: [LIMITATIONEN.md](LIMITATIONEN.md).

## E-Rechnung-Validierung

```bash
npm run validate:erechnung      # offizielle Schematron-Regeln, ohne Java
```
Prüft die erzeugte XRechnung gegen die **offiziellen Schematron-Regeln** in purem Node via SaxonJS:
- **EN-16931-UBL-Schematron** (ConnectingEurope) und
- **XRechnung-CIUS / BR-DE** (offizielle KoSIT-Konfiguration 3.0.2; benötigt `unzip`).

Das ist im Kern dieselbe Schematron-Prüfung wie der **[KoSIT-Validator](https://github.com/itplr-kosit/validator)** für die lokale Prüfung ohne Java. In der CI ist der KoSIT-Validator der **harte Gate** für dieselben Beispiele (samt XSD-Prüfung). Schnelle Kernregeln sind Teil von `npm test`.

### Eingangsrechnungen prüfen

Das Docker-Image enthält den KoSIT-Validator 1.6.3 (Apache-2.0, enthält Saxon-HE unter MPL 2.0) mit der XRechnung-Konfiguration 3.0.2 (Apache-2.0) und den EN-16931-Regeln (EUPL-1.2, mit AGPL-3.0 kompatibel), ausgeführt als eigener Prozess mit zugeschnittener OpenJDK-21-Laufzeit (GPL-2.0 mit Classpath Exception). Die Artefakte werden beim Bau mit festen SHA-256-Summen geladen (`scripts/fetch-einvoice-validator.sh`, Pins in `assets/einvoice-validation/pins.env`); Lizenztexte und Quellen stehen in [assets/einvoice-validation/LICENSES/README.txt](../assets/einvoice-validation/LICENSES/README.txt) und im Image unter `/opt/validator/LICENSES`. Lokal ohne Docker: Skript einmal ausführen und `EINVOICE_JAVA` setzen (Java 17 oder neuer). `INCOMING_VALIDATION=off` schaltet die Prüfung ab.

Der Kontoabruf nutzt die FinTS-Bibliothek `lib-fints` (LGPL-2.1-or-later) als unverändertes npm-Paket, das sich in `node_modules` austauschen lässt; das ist mit der AGPL-3.0 dieser Software vereinbar. Das Bankverzeichnis (`src/domain/bank-directory/banks.json`) stammt aus hbci4java (LGPL-2.1-or-later), Herkunft und Lizenztext liegen daneben.

## Sehr alte Datenbanken übernehmen

Nur nötig, wenn die Datenbank noch mit `prisma db push` angelegt wurde. Wer das fertige Image oder `npm run db:migrate` benutzt hat, braucht diesen Abschnitt nicht.

**Bestehende Instanz aktualisieren.** Wurde die Datenbank mit einer älteren Version
per `prisma db push` angelegt, fehlt ihr die Migrationshistorie. Der Container
startet dann nicht, sondern nennt den einmalig nötigen Befehl. Vorher ein Backup
ziehen.

**`migrate resolve` nicht blind ausführen.** Die Baseline `0_init` bildet den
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
