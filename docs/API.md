# REST-API (`/api/v1`)

OpenInvoice Germany bietet neben UI und MCP-Server eine **öffentliche, versionierte
REST-API** unter `/api/v1`. Sie ruft **exakt dieselben Domain-Funktionen** wie UI und
MCP auf (kein Bypass) — GoBD-Regeln (festgeschriebene Belege nur über Storno/
Gutschrift/Korrektur), § 14-Pflichtangaben und die EN-16931-Validierung gelten
unverändert.

## Authentifizierung

Jeder API-Aufruf braucht einen **API-Schlüssel** als Bearer-Token:

1. **Einstellungen → API & Verbindungen → Neuer Schlüssel** → Name, was er darf (Scopes
   `read`, `write`, `send`, `admin`), optional Bereiche, erlaubte IP-Adressen und ein
   letzter Tag. Für `admin` fragt OpenInvoice noch einmal nach deinem Passwort oder Passkey,
   auch beim Erneuern eines solchen Schlüssels.
2. Das Token (`oig_<32 Byte base64url>`) wird **einmalig** angezeigt — sicher
   aufbewahren, es lässt sich nicht erneut abrufen.
3. Jeder Request sendet `Authorization: Bearer oig_...`.

`/api/v1/*` akzeptiert **ausschließlich** Bearer-Token, kein Session-Cookie. Ein
Schlüssel ohne den passenden Scope liefert `403 FORBIDDEN`.

Konto-Sicherheit (Passwort, Zwei-Faktor-Anmeldung, Passwort-Reset) läuft nur über die Sitzung der Weboberfläche; API-Schlüssel und Scopes bleiben davon unberührt.

| Scope   | Bedeutung |
|---------|-----------|
| `read`  | Lesen (GET) |
| `write` | Anlegen/Ändern/zustandsändernde Aktionen (finalisieren, stornieren, Zahlung erfassen, …) |
| `send`  | E-Mail-Versand und Mahnungen (`/send`, `/dunning`, Portal-Link-Mail); zusätzlich zu `write` bei Abos mit automatischem Versand |
| `admin` | Einstellungen (`/Settings`), Zahlungsmethoden anlegen und ändern (`/PaymentMethod`, wegen der Bankverbindung), Basiszinssatz-Historie (`/BaseInterestRate`), API-Schlüsselverwaltung (`/ApiKey`), Webhook-Endpunkte (`/Webhook`), das Anfrageprotokoll (`/ApiRequestLog`), das Änderungsprotokoll (`/ChangeLog`) und fehlende Konten im Kontenrahmen (`/Accounting/AccountGap`) |

### Bereiche, Adressen und Erneuern

- **Bereiche (`rights`)**: Ein Schlüssel lässt sich auf Arbeitsbereiche begrenzen, mit denselben acht Bereichen wie bei Benutzern: `RECHNUNGEN`, `BELEGE`, `BANK`, `KUNDEN`, `PROJEKTE`, `STEUERN`, `AUSWERTUNGEN`, `EINSTELLUNGEN`, je `NONE`, `READ` oder `WRITE`. Der Scope bleibt zusätzlich nötig: `read` braucht `READ`, `write` und `send` brauchen `WRITE`. `null` heißt alle Bereiche (auch alle Schlüssel aus früheren Versionen). Fehlt der Bereich, antwortet die API mit `403 FORBIDDEN` und nennt ihn. Welche Adresse zu welchem Bereich gehört, steht in `src/lib/auth/api-areas.ts` und in der Dokumentation im Programm.
- **Bereichsübergreifendes** (`Task`, `Tag`, `ApiRequestLog`, `AuditChain`, `ChangeLog`, `AuditExport`, `ProcedureDocumentation`, `AuditControl`, `Webhook`, `ApiKey`) braucht alle Bereiche. `admin` geht nur ohne Auswahl.
- **Erlaubte Adressen (`allowedIps`)**: Liste aus Adressen oder Netzen (`203.0.113.7`, `203.0.113.0/24`, `2001:db8::/48`), `null` heißt von überall. Ein Aufruf von woanders liefert `403` und steht im Protokoll. Welche Adresse zählt, bestimmt `CLIENT_IP_SOURCE` (siehe ANLEITUNG). Ist sie nicht feststellbar, gilt der Aufruf als nicht erlaubt. Legt ein begrenzter Schlüssel einen weiteren an, gilt für diesen dieselbe Grenze.
- **Ändern**: `PATCH /api/v1/ApiKey/{id}` mit `name`, `scopes`, `rights`, `allowedIps`, `expiresAt`; nur genannte Felder ändern sich. `{ "revoked": true }` widerruft.
- **Erneuern**: `POST /api/v1/ApiKey/{id}/rotate` mit `{ "graceHours": 24 }` (0 bis 720) liefert einen neuen Schlüssel mit denselben Rechten. Der alte gilt bis `oldValidUntil` weiter, bei `0` sofort nicht mehr. Jeder Schlüssel lässt sich einmal erneuern (`409`).
- Das Klartext-Token steht nur in der Antwort auf Anlegen und Erneuern. Diese beiden Aufrufe und das Anlegen eines Webhooks (`POST /Webhook`, Antwort mit Geheimnis) speichern keine Antwort für `Idempotency-Key`; der Header wird dort ignoriert.

## Antwortformat

Einzelobjekt:

```json
{ "data": { "objectName": "Invoice", "id": "...", "...": "..." } }
```

Liste (Paginierung `limit`/`offset`, Default `limit=50`, max. `200`):

```json
{ "data": [ /* ... */ ], "total": 42, "limit": 50, "offset": 0 }
```

Fehler — einheitlich für jeden Endpunkt:

```json
{ "error": { "code": "VALIDATION", "message": "...", "details": { "issues": [ /* Zod */ ] } } }
```

`code` ist einer von `VALIDATION` (400), `UNAUTHORIZED` (401), `FORBIDDEN` (403),
`NOT_FOUND` (404), `CONFLICT` (409), `RATE_LIMITED` (429),
`IDEMPOTENCY_MISMATCH`/`IDEMPOTENCY_IN_PROGRESS` (409, siehe unten),
`EINVOICE_INVALID` (409, EN-16931-Kernvalidierung bei `/xrechnung`/`/zugferd`) oder
`INTERNAL` (500). In `issues` sind `code` und `path` für Programme gedacht, `message` ist
ein deutscher Text und kann sich ändern.

## Rate-Limit & Idempotenz

- **600 Anfragen/Minute** je Schlüssel. Jede Antwort trägt `X-RateLimit-Remaining`;
  bei Überschreitung `429` + `Retry-After` (Sekunden).
- Schreibende `POST`-Aktionen unterstützen den Header `Idempotency-Key` (1–128
  Zeichen): derselbe Schlüssel + derselbe Request-Body liefert immer dieselbe
  Antwort erneut, ohne den Effekt zu wiederholen (z. B. keine doppelte Zahlung bei
  einem Netzwerk-Retry). Ein abweichender Body unter demselben Schlüssel liefert
  `409 IDEMPOTENCY_MISMATCH`; ein zeitgleicher zweiter Request mit demselben
  Schlüssel liefert `409 IDEMPOTENCY_IN_PROGRESS` (kurz erneut senden).
  Ein Schlüssel gilt **24 Stunden**; danach führt derselbe Schlüssel den Aufruf erneut aus.
  Antworten mit einem Geheimnis werden nie gespeichert, dort wirkt der Header nicht: `POST /ApiKey`, `POST /Webhook`, `…/share-link`, `…/portal-link` und `…/payLink`.
  Eine wiederholte (gespeicherte) Antwort trägt zusätzlich den Header
  `Idempotent-Replayed: true`. Bei `POST /api/v1/Invoice` mit `finalize` und bei
  `POST /api/v1/Contact/bulk` ist der Header **Pflicht** (fehlt er: `400`).

## Teil-Updates (`PATCH`)

`PATCH` ist überall ein Teil-Update:

- Ein **weggelassenes** Feld bleibt unverändert, auch wenn es beim Anlegen einen Vorgabewert hat (Land `DE`, `isDefault`, `isActive`, Steuersatz …).
- **`null`** leert ein optionales Feld (`ContactAddress`, `ContactPerson`, `PaymentMethod`, `TextTemplate`, `EmailTemplate`, Entwürfe von `Invoice`, `Quote` und `OrderConfirmation`; bei `DeliveryNote` die beiden Datumsfelder). Bei `Contact` und den Texten eines Lieferscheins leert ein leerer Text. Pflichtfelder lassen sich nicht leeren (`400`).
- **Positionen** (`lines`) sind eine Liste und werden als Ganzes ersetzt: jede Zeile vollständig mitschicken. Zeilen eines Rechnungsentwurfs aus einem Abo tragen `recurringInvoiceId`; wer sie weglässt, löst die Verbindung zum Abo.
- Ausnahme: `PATCH …/print-options` ersetzt die Druckoptionen des Belegs vollständig.

## Interaktive Dokumentation

**Einstellungen → API & Verbindungen → Dokumentation** zeigt alle Adressen nach Bereich,
mit Suche, Feldern, Beispiel, curl-Befehl und „Ausprobieren“ mit deinem eigenen Schlüssel.
Die Seite lädt nichts von fremden Servern; der Schlüssel bleibt nur im geöffneten Fenster.

`GET /api/docs` — Swagger-UI (Session-Login oder API-Schlüssel), interaktiv gegen
die eigene Instanz nutzbar ("Authorize" → Bearer-Token einfügen). Das zugrunde
liegende OpenAPI-3.1-Dokument steht maschinenlesbar unter
`GET /api/v1/openapi.json` (ebenfalls Session oder Bearer). Per API-Schlüssel
reicht dafür der Scope `read` — ein Schlüssel ganz ohne `read`-Scope (z. B. nur
`write`/`send`) wird abgelehnt, auch wenn er sonst gültig ist.

## Kompletter Ablauf per curl: Kunde → Rechnung → festschreiben → PDF/XRechnung → Zahlung

Alle Beispiele setzen `TOKEN` (siehe oben) und `BASE` (z. B. `http://localhost:3000`)
voraus:

```bash
export BASE="http://localhost:3000"
export TOKEN="oig_...dein-schluessel..."
AUTH="Authorization: Bearer $TOKEN"
```

### 1. Kunde anlegen

```bash
curl -s -X POST "$BASE/api/v1/Contact" \
  -H "$AUTH" -H "Content-Type: application/json" \
  -d '{
        "type": "BUSINESS",
        "name": "Müller GmbH",
        "addressLine1": "Musterstraße 1",
        "postalCode": "12345",
        "city": "Berlin",
        "countryCode": "DE",
        "email": "buchhaltung@mueller-gmbh.de"
      }'
```

Antwort: `{ "data": { "objectName": "Contact", "id": "cl...", "name": "Müller GmbH", ... } }`
— die `id` wird im nächsten Schritt als `customerId` gebraucht.

### 2. Rechnungsentwurf anlegen

```bash
curl -s -X POST "$BASE/api/v1/Invoice" \
  -H "$AUTH" -H "Content-Type: application/json" \
  -d '{
        "customerId": "cl...",
        "lines": [
          { "description": "Beratung", "quantityMilli": 3000, "unit": "HUR",
            "unitNetPriceCents": 9500, "taxRate": 19 }
        ]
      }'
```

Antwort enthält `data.id` (Rechnung, Status `DRAFT`, noch keine Rechnungsnummer).

**Steuersatz (`taxRate`):** Prozentzahl von 0 bis 100 mit höchstens 2 Nachkommastellen, z. B. `19` oder `25.5` (`25.50` ist gleichwertig, `25.555` ergibt `400`). Der Satz muss freigegeben sein (`documents.taxRates`, sonst `409`). Die Steuer wird je Satz kaufmännisch auf den Cent gerundet: Netto 1999 zu 25.5 ergibt `taxTotalCents` 510 und `grossTotalCents` 2509. Alle `…Cents`-Felder bleiben ganze Zahlen.

**Kunden im Ausland (Webshop-Anbindung):** Das Steuerschema (`taxScheme`) muss gesetzt werden; fehlt `lines[].taxCategory`, wird sie aus dem Schema abgeleitet (z. B. `NICHT_STEUERBAR` → `O`, `AUSFUHR` → `G`, `IG_LIEFERUNG` → `K`). Eine ausdrücklich gesetzte Kategorie bleibt unverändert. Bei einem Teil-Update ohne `taxScheme` wird gegen das gespeicherte Schema des Belegs abgeleitet.

| Fall | `taxScheme` | `lines[].taxCategory` / `taxRate` | Hinweis |
|---|---|---|---|
| Dienstleistung an Unternehmer im **Drittland** (§ 3a Abs. 2) oder elektronische Leistung (z. B. Hosting, § 3a Abs. 5 S. 2 Nr. 3) bzw. Katalogleistung (§ 3a Abs. 4) an Privatkunden im Drittland; Empfängerland darf weder leer noch DE/EU sein | `NICHT_STEUERBAR` | `O` / `0` | `notes`: „Nicht im Inland steuerbare Leistung (Leistungsort außerhalb Deutschlands, § 3a UStG)" (Pflicht beim Festschreiben); alle Positionen `O` |
| **Warenlieferung** ins Drittland | `AUSFUHR` | `G` / `0` | `notes`: „Steuerfreie Ausfuhrlieferung (§ 4 Nr. 1 Buchst. a i. V. m. § 6 UStG)" |
| Warenlieferung an EU-Unternehmer | `IG_LIEFERUNG` | `K` / `0` | siehe COMPLIANCE.md § 8 |

`G` (Ausfuhrlieferung) gilt nur für Waren. Webshop-Hinweis: Dienstleistungen an Drittland-Kunden sind nur bei B2B (§ 3a Abs. 2 UStG) sowie bei elektronischen Leistungen/Katalogleistungen an Privatkunden nicht steuerbar (Kategorie `O`); sonstige B2C-Leistungen bleiben nach § 3a Abs. 1 UStG in Deutschland steuerbar (`REGULAR`). Das Land des Kunden (`countryCode`) steht immer als letzte Anschriftszeile im PDF (auch „DEUTSCHLAND“); bei 0-%-Positionen druckt das PDF den Grund je Steuerkategorie auch ohne `notes`-Hinweis.

### 3. Festschreiben (GoBD: unveränderbar ab hier)

```bash
curl -s -X POST "$BASE/api/v1/Invoice/<id>/finalize" -H "$AUTH"
```

Vergibt die Rechnungsnummer aus dem Nummernkreis und schreibt die Rechnung fest.
Erneutes Festschreiben derselben Rechnung liefert `409 CONFLICT`.

Die Antwort kann ein Feld `warnings` (Liste von Texten) enthalten: `{ "data": { ... }, "warnings": ["..."] }`. Die Hinweise blockieren das Festschreiben nie, z. B. wenn dem Käufer jede elektronische Adresse fehlt (XRechnung-Regel `PEPPOL-EN16931-R010`) oder eine ig. Lieferung/Leistung ohne gültige VIES-Prüfung festgeschrieben wird (VIES-Fehler, ungültige USt-IdNr., Abfragelimit).

### USt-IdNr.-Prüfung und neue Kontaktfelder

- `Contact` und `PATCH /api/v1/Contact/{id}` kennen zusätzlich `peppolScheme` (EAS-Schemacode der `peppolId`, z. B. `0088`; eine leere `peppolId` setzt das Schema auf `null`) und `legalRegistrationId` (BT-47, Handelsregister-/Unternehmensnummer). `leitwegId` wird mit Prüfziffer geprüft (400 `VALIDATION` bei Fehler).
- `POST /api/v1/Contact/{id}/vat-check` prüft die USt-IdNr. des Kontakts qualifiziert über VIES und liefert den Protokolleintrag (`status` `VALID`/`INVALID`/`ERROR`, `requestIdentifier`, `traderName`, `traderAddress`, `checkedAt`). Fehler: 409, wenn die Prüfung in den Einstellungen abgeschaltet ist; 429 mit `Retry-After` bei mehr als 20 Abfragen je Minute; 400 bei fehlender USt-IdNr.; 404 für fremde Organisation. Dienstausfälle ergeben `status: "ERROR"`, nie 5xx.
- `GET /api/v1/Contact/{id}/vat-checks` listet das Prüfprotokoll (neueste zuerst, höchstens 50 Einträge; `total` ist die Gesamtzahl der Einträge des Kontakts).
- `Settings.documents` kennt `viesCheckEnabled` (Prüfung freischalten, Standard `true`) und `viesCheckOnFinalize` (Prüfung beim Festschreiben, Standard `false`); `PATCH` ändert nur gesendete Felder.

### Lastschriftmandat und Kartenangaben

- **`Contact`** (`POST /api/v1/Contact`, `PATCH /api/v1/Contact/{id}`) kennt die Mandatsfelder `sepaMandateReference` (Mandatsreferenz, höchstens 35 Zeichen aus `A-Z a-z 0-9 + ? / - : ( ) . , '`), `sepaMandateSignedAt` (Datum der Unterschrift), `sepaDebitIban` (**nur Eingabe**) und `sepaDebitAccountName`. Referenz und IBAN gehören zusammen: ist eines der Mandatsfelder gesetzt, muss auch das andere vorhanden sein (sonst 400 `VALIDATION` mit Feldpfad). Referenz **und** IBAN beide leer entfernt das Mandat (Datum und Kontoinhaber werden mitgeleert; wer sie dabei mitsendet, erhält 400). Die Ausgabe enthält `sepaMandateReference`, `sepaMandateSignedAt` (`YYYY-MM-DD`), `sepaDebitAccountName` und `sepaDebitIbanMasked` (z. B. `DE02 **** 2051`) — **die volle IBAN wird nie ausgegeben**.
- **`Invoice`** (`POST`, `PATCH` am Entwurf) nimmt `cardPanTruncated`, `cardNetwork` und `cardHolderName` an. Nur bei einer Zahlungsmethode mit UNTDID-Code `48`, `54` oder `55` wirksam, sonst werden sie auf `null` gesetzt; nach dem Festschreiben nicht mehr änderbar. **PAN-Regel:** `cardPanTruncated` akzeptiert 4 bis 10 Ziffern (Leerzeichen, `*`, `x`, `X`, `-`, `.` erlaubt) und speichert **nur die letzten 4**; mehr als 10 Ziffern ergibt 400, die Fehlermeldung wiederholt die Eingabe nie. Die Ausgabe enthält `cardPanTruncated`, `cardNetwork`, `cardHolderName` und `directDebit` (`{ mandateReference, creditorId, debtorIbanMasked }`, ab Festschreibung bei Lastschrift mit vollständigen Angaben, sonst `null`).
- Das **Anfrageprotokoll** redigiert Schlüssel mit `iban`, `cardpan`, `cardholdername`, `sepadebitaccountname` und `mandate` (`[redaktiert]`).
- Die interne Kunden-Übersicht (`GET /api/customers/{id}/overview`) liefert zusätzlich `sepaMandateReference`, `sepaMandateSignedAt` und `sepaDebitIbanMasked` (maskiert) im Block `customer`.

### 4. PDF und XRechnung abrufen

```bash
curl -s "$BASE/api/v1/Invoice/<id>/pdf" -H "$AUTH" -o rechnung.pdf
curl -s "$BASE/api/v1/Invoice/<id>/xrechnung" -H "$AUTH" -o rechnung.xml
```

Beide liefern die Datei direkt als Bytes (kein `{data}`-Umschlag), Content-Type
`application/pdf` bzw. `application/xml`. Schlägt die EN-16931-Kernvalidierung fehl
(z. B. unvollständige Verkäuferadresse), antwortet `/xrechnung` bzw. `/zugferd` mit
`409 EINVOICE_INVALID` und `error.details.issues`.

### 5. Zahlung erfassen

```bash
curl -s -X POST "$BASE/api/v1/Invoice/<id>/payment" \
  -H "$AUTH" -H "Content-Type: application/json" \
  -H "Idempotency-Key: zahlung-2076-09-04-001" \
  -d '{ "amountCents": 33915, "method": "TRANSFER" }'
```

Der `Idempotency-Key` sorgt dafür, dass ein wiederholter Request (z. B. Timeout im
Client) nicht zweimal gebucht wird — derselbe Schlüssel liefert dieselbe Antwort
erneut. Nach vollständiger Zahlung wechselt die Rechnung auf Status `PAID`.

Zahlungen mit `method: "CREDIT_NOTE"` entstehen automatisch, wenn eine Teilgutschrift
(`POST /api/v1/Invoice/{id}/credit`) den offenen Rest der Rechnung mindert (Verrechnung,
kein Geldeingang; Anzeige „Verrechnung Gutschrift“). Die Rechnung wird dann `PARTIALLY_PAID`
bzw. `PAID`; ein darüber hinausgehender Gutschriftsbetrag ist zu erstatten. Die Summe aller
Gutschriften darf den Rechnungsbetrag nicht übersteigen, auf stornierte Rechnungen ist keine
Teilgutschrift möglich (jeweils 409). Steuersatz und -kategorie jeder Position müssen auf der
Rechnung vorkommen, und je Steuersatz ist höchstens der dort berechnete Betrag gutschreibbar
(sonst 409); ohne `taxCategory` gilt die Kategorie, die die Rechnung zu diesem Satz ausweist (bis
dahin stillschweigend `S`). Optional je Position: `sourceLineId` (Rechnungsposition, liefert
Artikelnummer, Langtext, Produkt und Leistungszeitraum), `unitNetPriceMilliCents`,
`discountPermille` und `discountCents`. Ein Abschlag, der in einer nicht stornierten
Schlussrechnung verrechnet ist, lässt sich nicht gutschreiben (409). In der E-Rechnung des Originals zählen Verrechnungen
nicht als bezahlt (BT-113). Hinweis: Eine Gutschrift über den vollen Betrag setzt das Original auf `PAID`, obwohl
kein Geldeingang erfolgt ist (reine Verrechnung); als Obergrenze für Gutschriften gilt der Rechnungsbetrag
(bei Schlussrechnungen der volle Bruttobetrag, nicht der um Abschläge reduzierte Zahlbetrag).

### Kurzweg: anlegen, festschreiben und bezahlt buchen in einem Aufruf

Statt der Schritte 2, 3 und 5 genügt ein Aufruf (siehe „Atomar anlegen“ unten):

```bash
curl -s -X POST "$BASE/api/v1/Invoice" \
  -H "$AUTH" -H "Content-Type: application/json" \
  -H "Idempotency-Key: shop-bestellung-10001" \
  -d '{
        "customerId": "cl...",
        "finalize": true,
        "payment": { "method": "TRANSFER", "paidAt": "2076-09-04" },
        "lines": [
          { "description": "Beratung", "quantityMilli": 3000, "unit": "HUR",
            "unitNetPriceCents": 9500, "taxRate": 19 }
        ]
      }'
```

## Atomar anlegen: `POST /api/v1/Invoice` mit `finalize` und `payment`

Zusätzliche Body-Felder zum bekannten Rechnungsbody:

| Feld | Bedeutung |
|---|---|
| `finalize` | `true`: Rechnung in **einer Transaktion** anlegen und festschreiben (vergibt die Rechnungsnummer, unveränderbar; Korrektur nur per Storno oder Gutschrift). Standard `false` (Entwurf wie bisher). |
| `payment` | Optional, nur zusammen mit `finalize: true` (sonst `400`). Felder `method`, `paidAt`, `reference`, `note`, `amountCents`. Ohne `amountCents` wird der **offene Betrag** nach dem Festschreiben gebucht (volle Zahlung, Status `PAID`). Kein Skonto-Abzug; Überzahlung wird abgelehnt. |

- **`Idempotency-Key` ist bei `finalize` Pflicht** (fehlt er oder ist er leer: `400 VALIDATION`).
  Derselbe Schlüssel mit demselben Body liefert dieselbe Antwort (gleiche Rechnung, Header
  `Idempotent-Replayed: true`); ein anderer Body unter demselben Schlüssel `409 IDEMPOTENCY_MISMATCH`.
  Die gespeicherte Antwort wird in derselben Transaktion abgelegt: es gibt keine Rechnung ohne
  wiederholbare Antwort.
- **Alles oder nichts:** scheitert ein Schritt (Pflichtangabe beim Festschreiben, Betrag über dem offenen
  Betrag, fremder Kunde), wird nichts gespeichert — weder Entwurf noch verbrauchte Rechnungsnummer
  (keine Nummernlücke). Antwort dann `409` (Domänenfehler), `400` (Validierung) bzw. `404` (fremder oder unbekannter Kunde); ein Wiederholen mit
  demselben Schlüssel führt den Aufruf erneut aus.
- **Antwort `201`:** `{ "data": <Rechnung inkl. lines und payments>, "warnings": [ ... ] }`. `warnings`
  sind nicht blockierende Hinweise (Adresse, VIES-Prüfung, Karten-/Lastschriftangaben), dieselben wie beim
  Festschreiben. Es wird **nichts versendet** (weder E-Mail noch Post).
- **GoBD:** je Schritt entstehen dieselben ChangeLog-Einträge wie bei den Einzelaufrufen (Anlegen,
  Festschreiben, Zahlung); die Hash-Kette bleibt unverändert nachvollziehbar.
- Steuerfragen (z. B. Drittland-Schema `NICHT_STEUERBAR` oder `AUSFUHR`, siehe Schritt 2) bleiben Sache der
  anbindenden Integration; der atomare Aufruf prüft sie nicht anders als das Festschreiben.

## Abgleich: `updatedSince` und `cursor`

Die Listen `GET /api/v1/{Invoice,Quote,OrderConfirmation,DeliveryNote,Contact,Product}` unterstützen einen
Abgleich geänderter Datensätze:

```bash
curl -s "$BASE/api/v1/Invoice?updatedSince=2076-09-01T00:00:00Z&limit=100" -H "$AUTH"
# nächste Seite: &cursor=<nextCursor der Vorseite>
```

- `updatedSince` (ISO 8601 **mit Zone**) liefert alle Datensätze mit `updatedAt >= updatedSince`
  (**inklusiv**, Millisekunden), aufsteigend nach `updatedAt`, bei Gleichstand nach `id`. `offset` und
  `sort` sind im Abgleich nicht erlaubt (`400`); `cursor` gibt es nur zusammen mit `updatedSince`.
- Die Antwort enthält zusätzlich `nextCursor`: der Cursor der Folgeseite, **nur bei voller Seite**, sonst
  `null` (Ende); trifft das Ende genau auf eine Seitengrenze, kann die letzte Seite leer sein. `total` zählt das Fenster ab `updatedSince` und bleibt über die Folgeseiten stabil.
- `limit` 1 bis 200 (Standard 50). Der Cursor ist undurchsichtig; ein ungültiger Cursor liefert `400`.
- **Überlappung empfohlen:** `updatedAt` ist der Zeitpunkt der Änderung innerhalb der Transaktion, nicht des
  Commits. Ein Client setzt sein nächstes `updatedSince` auf das größte gesehene `updatedAt` **minus
  5 Minuten** und dedupliziert per `id`.
- **Was `updatedAt` ändert:** jede Änderung am Datensatz selbst, bei Rechnungen auch Festschreiben, Zahlung
  und deren Gegenbuchung sowie Storno (Zahlungen erscheinen also über `Invoice.updatedAt`; `Payment` hat
  kein eigenes `updatedAt`).
- **Was `updatedAt` nicht ändert:** Tag-Zuordnungen, Anhänge sowie Adressen und Ansprechpartner eines
  Kontakts (eigene Tabellen).
- `Contact`, `Product`, `Quote`, `OrderConfirmation` und `DeliveryNote` blenden archivierte Datensätze aus;
  mit `includeArchived=true` kommen sie im Abgleich mit (Rechnungen kennen keine Archivierung).
- `eInvoice` akzeptiert `true`/`false` und `1`/`0`.

**Änderung vom 14.11.2026 (Kompatibilität):**

- `eInvoice=1` wurde zuvor wie `false` behandelt und gilt jetzt als `true`. Abfragen, die `eInvoice=1`
  gesendet haben, liefern künftig die E-Rechnungen statt der übrigen Rechnungen.
- Andere Werte (`TRUE`, `yes`, leer) wurden zuvor wie `false` behandelt und liefern jetzt `400`.
- `POST /api/v1/Invoice`: die Felder `finalize` und `payment` wurden zuvor verworfen. Sie lösen jetzt
  das Festschreiben (`finalize: true`, mit Pflicht-`Idempotency-Key`) bzw. bei `payment` ohne `finalize`
  einen `400` aus. Integrationen (z. B. Webshop-Anbindungen) vor dem Update auf diese Felder prüfen.
- `includeArchived=true` wird nicht mehr mit `400` abgelehnt, sondern wirkt im Abgleich.

## Sammelanlage Kontakte: `POST /api/v1/Contact/bulk`

Body `{ "contacts": [ { ... }, ... ] }` mit 1 bis 100 Einträgen (Felder wie `POST /api/v1/Contact`).

- **Alles oder nichts, nur Anlage** (kein Update). `Idempotency-Key` ist Pflicht (`400` ohne). Erfolg `201`
  mit `{ "data": { "created": <Anzahl>, "contacts": [ ... ] } }`.
- Fehler in den Daten (Pflichtfelder, Duplikate, Steuerzeichen, Nummernkreis-Kollision) lehnen die gesamte
  Anlage mit **`422 UNPROCESSABLE`** ab; `error.details` trägt `errorCount` und `errors` (je Eintrag
  `index` ab 0, `field`, `message`, höchstens 200 aufgelistet). Meldungen enthalten keine Namen oder
  E-Mail-Adressen. Mehr als 100 Einträge oder ein leeres Array: `400`.
- Rate-Limit: höchstens 10 Aufrufe pro Minute und Organisation (`429`).
- Protokoll: ein ActivityLog-Eintrag (`CONTACTS_BULK_CREATED`) in derselben Transaktion.

## Sammel-Storno: `POST /api/v1/Invoice/bulk-cancel`

```bash
curl -s -X POST "$BASE/api/v1/Invoice/bulk-cancel" \
  -H "$AUTH" -H "Content-Type: application/json" \
  -d '{ "ids": ["cl...", "cl..."], "reason": "Doppelerfassung" }'
```

- 1 bis 50 Rechnungs-IDs, `reason` Pflicht (1 bis 500 Zeichen), Scope `write`. Doppelte IDs werden
  zusammengefasst.
- Je Rechnung läuft der **Einzelstorno** nacheinander (eigene Storno-Gutschrift, eigener ChangeLog-Eintrag);
  ein Fehler stoppt die übrigen nicht. Antwort `200`:
  `{ "data": { "batchId", "ok": [ { id, number, creditNoteId, creditNoteNumber, refundDueCents } ],
  "failed": [ { id, number, code, message } ] } }`. Codes: `NOT_FOUND` (auch fremde IDs), `NOT_CANCELLABLE`,
  `FINALIZE_FAILED`, `BUSY` (Kettenkonflikt, erneut versuchen), `INTERNAL`.
- Kein Versand der Stornorechnungen. Höchstens 10 Aufrufe pro Minute und Organisation (`429`).
- Kein `Idempotency-Key` nötig: eine bereits stornierte Rechnung meldet beim Wiederholen `NOT_CANCELLABLE`.

## Preise: Sub-Cent und Brutto

Jede Rechnungs-, Angebots- und AB-Zeile (`POST`/`PATCH` auf `Invoice`, `Quote`, `OrderConfirmation`) nimmt **genau eine** Preisform an (`src/domain/document/price-input.ts:25`, `:105`):

| Feld | Bedeutung |
|---|---|
| `unitNetPriceCents` | Netto je Einheit in ganzen Cent |
| `unitNetPriceMilliCents` | Netto je Einheit in tausendstel Cent, führend (0,002 EUR = `200`); `unitNetPriceCents` ist dann dessen Rundung und darf weggelassen werden, ein abweichender Wert wird abgelehnt. Bereich 0 bis 2.147.483.647 (= 21.474,83 EUR) |
| `unitGrossPriceCents` | Brutto je Einheit in Cent, wird je Steuersatz in Netto umgerechnet |
| `lineGrossCents` | Brutto der Zeile in Cent; hat Vorrang vor Menge × Bruttoeinzelpreis |

Netto und Brutto lassen sich nicht in einer Zeile kombinieren; Bruttozeilen nicht mit Nettozeilen im selben Beleg, nicht mit Positions- oder Belegrabatt/-aufschlag, und nur mit Menge > 0 und gesetztem `taxRate`. Verstöße antworten `400` mit Pfad der Zeile. Positionszeitraum je Zeile: `servicePeriodStart`/`servicePeriodEnd` (nur Rechnung, beide oder keiner, Beginn <= Ende).

Beispiel Sub-Cent (10.000 Aufrufe zu 0,002 EUR, Menge in tausendstel Einheiten):

```json
{ "description": "API-Aufrufe", "quantityMilli": 10000000, "unit": "C62",
  "unitNetPriceMilliCents": 200, "taxRate": 19 }
```

Beispiel Brutto (1 × 9,99 EUR, 19 %):

```json
{ "description": "Artikel", "quantityMilli": 1000, "unit": "C62",
  "unitGrossPriceCents": 999, "taxRate": 19 }
```

Bei Bruttoeingabe enthält die Antwort zusätzlich `grossTargetCents` (Summe der Zielbeträge), `grossExact`, `grossByTaxRate` (Ziel, Ergebnis, Abweichung und `exact` je Steuersatz), `grossNotices` und `grossDeviationCents` (`Rechnungsbrutto − Ziel`, `src/domain/document/price-input.ts:350`); bei Nettoeingabe fehlen beide Felder. Die Rückrechnung gilt je Steuersatz, die Abweichung beträgt höchstens 1 Cent je Satz und wird bei Rechnungen als Rundungsbetrag `roundingCents` (EN 16931 BT-114) ausgeglichen: 1 × 9,99 EUR brutto ergibt 9,98 EUR Rechnungsbrutto (`grossDeviationCents: -1`), `roundingCents: 1` und den Zahlbetrag `payableTotalCents: 999`; 2 × 9,99 EUR ergibt exakt 19,98 EUR (`0`, kein Rundungsbetrag). Ist bei großen Mengen (z. B. 1.500 × 0,01 EUR) keine Umrechnung mit höchstens 1 Cent Abweichung je Steuersatz möglich, antwortet die API mit `400` und `error.code = GROSS_DEVIATION_TOO_LARGE`; dann Netto- oder Milli-Preis verwenden. Im Brutto-Modus ist der Belegrabatt fest 0: ein Standardrabatt des Kunden greift nicht (Hinweis in `grossNotices`/`warnings`), `PATCH` mit Bruttozeilen auf einen Entwurf mit gespeichertem Belegrabatt wird mit `400 GROSS_DISCOUNT_CONFLICT` abgelehnt (ausdrückliches `documentDiscountPermille`/`documentDiscountCents` = 0 hebt den Rabatt auf); dasselbe gilt für einen gespeicherten Belegaufschlag (`documentChargePermille`/`documentChargeCents` = 0 hebt ihn auf). Die Invoice-Ressource trägt `roundingCents` immer (0 = kein Rundungsbetrag); Zahlungen, offene Posten und Mahnungen rechnen mit `payableTotalCents` (BT-115 = `grossTotalCents` − Abschläge + `roundingCents`). `PATCH` mit Bruttozeilen setzt den Rundungsbetrag neu, mit geänderten Nettozeilen entfällt er. Den Rundungsbetrag gibt es nur bei `type: "INVOICE"`; eine freistehende Gutschrift (`CREDIT_NOTE`), Abschlags-, Teil- und Schlussrechnungen sowie Angebote weisen die Abweichung nur aus (dort muss eine Zahlung im atomaren Aufruf dem tatsächlichen Gesamtbetrag entsprechen). Eine Teilgutschrift, die den Gesamtbetrag ausschöpft, übernimmt den Rundungsbetrag mit Gegenvorzeichen.

**Atomarer Aufruf mit Zahlung:** Bei `finalize: true` und `payment.amountCents` wird die Anfrage **vor** der Transaktion mit `400` und `error.code = GROSS_DEVIATION` abgelehnt, wenn die Abweichung nicht 0 ist und der Zahlbetrag nicht dem Bruttozielbetrag (= Zahlbetrag inklusive Rundungsbetrag) entspricht (`assertGrossPayment`, `src/domain/document/price-input.ts:326`). Die Meldung nennt den Zahlbetrag; ohne `payment.amountCents` wird der volle Zahlbetrag gebucht.

In den Antworten tragen Rechnungs- und Angebotszeilen `unitNetPriceMilliCents` (`null` bei ganzem Cent), Rechnungszeilen zusätzlich `servicePeriodStart`/`-End`. Abo-Zeilen tragen `id`, `billing` (`FIXED` | `USAGE`), `usageUnitLabel` und `unitNetPriceMilliCents`; im Request nehmen sie dieselben Felder an (`USAGE` nur für `ITEM`, Menge `0`; bleibt die `id` einer Zeile im `PUT` erhalten, bleibt ihr Verbrauch zugeordnet). Teilgutschrift-Positionen nehmen `unitNetPriceMilliCents` ebenfalls an, der Lieferschein rechnet in ganzen Cent.

## Verbrauch (`Recurring/{id}/usage`)

Verbrauch wird je Abo-Position mit `billing: USAGE` erfasst; der nächste Lauf rechnet die offene Menge ab (siehe [ANLEITUNG.md](ANLEITUNG.md), „Abrechnung nach Verbrauch“).

| Aufruf | Zweck |
|---|---|
| `POST /api/v1/Recurring/{id}/usage` (Scope `write`) | Verbrauch erfassen: `recurringLineId`, `quantityMilli` (1 bis 2.147.483.647; 2,5 Einheiten = `2500`), optional `usageDate` (nicht in der Zukunft; Standard heute, Berliner Tag), `note` (max. 500), `externalId` (max. 100 sichtbare ASCII-Zeichen). Antwort `201` mit dem Satz |
| `GET /api/v1/Recurring/{id}/usage` (Scope `read`) | Sätze, neueste zuerst. Query `status` (`open`, `billed`, `voided`, `all`), `limit` (1 bis 200, Standard 50), `cursor`. Antwort `data`, `total`, `limit`, `offset` (immer 0), `nextCursor`, `meta.open` (offene Menge je Position) |
| `DELETE /api/v1/Recurring/{id}/usage/{usageId}` (Scope `write`) | Offenen Satz weich stornieren; Body `{ "reason": "…" }` (Pflicht, JSON, max. 4 KB, `Content-Type` Pflicht, sonst `415`; zu groß `413`) |

Jeder Satz trägt `id`, `recurringLineId`, `usageDate`, `periodStart`, `periodEnd`, `quantityMilli`, `note`, `source` (`UI`/`API`/`MCP`), `externalId`, `status` (`open`/`billed`/`voided`), `invoiceId`, `invoiceNumber`, `voidReason`, `createdAt` (`src/api/serializers/recurring-usage.ts:11`). Die Periode ergibt sich aus Rhythmus und Termin des Abos; der Stichtag gehört zur endenden Periode.

**Idempotenz per `externalId`** (je Abo eindeutig): dieselbe `externalId` mit gleicher Nutzlast liefert den bestehenden Satz mit `200` und `"replayed": true`, auch nach Pause oder Ende des Abos; mit anderer Nutzlast `409` (`CONFLICT`). Zusätzlich greift der allgemeine `Idempotency-Key` (siehe „Rate-Limit & Idempotenz“).

**Fachfehler** `422` tragen den Code in `error.code`: `NOT_ACTIVE` (Abo nicht aktiv), `NOT_USAGE_LINE` (Position nicht nach Verbrauch), `PERIOD_BILLED` (Zeitraum bereits abgerechnet), `AFTER_END` (nach Abo-Ende oder nach der letzten Periode bei `maxRuns`), `IN_FUTURE`, `ALREADY_BILLED`, `ALREADY_VOIDED`; `404` `NOT_FOUND` (auch für fremde Organisation und fremde Ids), `409` `CONFLICT`. Ein ungültiger `cursor` ergibt `400`.

**Lauf:** `POST /api/v1/Recurring/{id}/run` antwortet bei einem Verbrauchsabo ohne Verbrauch im Zeitraum mit `200` und `{ "skipped": true, "periodDate": "…" }` (statt einer Rechnung, `src/app/api/v1/Recurring/[id]/run/route.ts:35`); der Termin rückt weiter. Das Ergebnis des Laufs über mehrere Abos (`run-recurring`) führt solche Perioden unter `skipped` je Abo.

## Anfrageprotokoll

Jede Antwort von `/api/v1/*` — Erfolg **und** Fehler — trägt den Header
`X-Request-Id` (UUID), **mit Ausnahme von** `GET /api/v1/openapi.json` (läuft
bewusst ohne den `withApi`-Wrapper, siehe „Was NICHT protokolliert wird"
unten). Ist das Anfrageprotokoll für die Organisation eingeschaltet
(**standardmäßig AUS**, `Einstellungen → API & Verbindungen → Protokoll`), landet zu
jeder protokollierten Anfrage eine Zeile mit **derselben** Kennung in
`ApiRequestLog.requestId` — der Header eignet sich damit als Suchschlüssel beim
Support/Debugging.

`GET /api/v1/ApiRequestLog` (Filter: `apiKeyId`, `method`,
`status` als Zahl oder Klasse wie `4xx`, `errorsOnly`, `path`, `requestId` (auch nur der
Anfang), `minMs`, `source` (`REST` oder `MCP`), `connectionId`, `callerId` (Schlüssel oder
Assistent), `from`/`to`,
`limit`/`offset`) und `GET /api/v1/ApiRequestLog/{id}` — Scope `admin` (das Protokoll
zeigt Aufrufe aller Schlüssel und Assistenten samt Adressen; `read` reicht nicht),
**ausschließlich lesend**: kein `POST`/`PATCH`/`DELETE` über die API, Löschen
("Protokoll leeren") und die Einstellungen (`logRequests`/`logBodies`/
`retentionDays`/`maxRows`) sind ausschließlich über die Session-Route der UI
erreichbar (`Einstellungen → API & Verbindungen → Protokoll`, dort auch Auswertung und CSV), nicht über `/api/v1`. Die Listenantwort
enthält aus Datenminimierungsgründen **keine** Request-/Response-Bodies (immer
`null`) — volle Bodies (sofern gespeichert) liefert nur der Einzelabruf
`GET /api/v1/ApiRequestLog/{id}`.

**Was im „nur Kopfdaten"-Modus (`logRequests` an, `logBodies` aus) gespeichert
wird:** Methode, Pfad **inklusive Query-String** (Parameter mit verdächtigem
Namen — Geheimnis-Muster wie `token`/`secret`/`password`/`apiKey`/`iban`/`bic`
sowie `email` — werden vor dem Speichern geschwärzt; scheitert die Schwärzung
ausnahmsweise, wird der Pfad **ohne** Query gespeichert), Status, Dauer,
`apiKeyId`, Request-ID sowie **IP-Adresse und User-Agent** des Aufrufers. Nur
Request-/Response-Bodies hängen zusätzlich am separaten Schalter `logBodies`.

**KI-Assistenten:** Aufrufe über `/api/mcp` stehen immer im Protokoll, auch wenn es für die REST-API aus ist, mit Werkzeugname statt Pfad. Bodies nur mit `logBodies`. Siehe [MCP.md](MCP.md).

**Was NICHT protokolliert wird:**
- Anfragen, die die Authentifizierung nicht passieren — ein `401` mit
  unbekanntem/ungültigem Schlüssel oder ein Vor-Auth-`429` — es gibt in diesem
  Fall keine Organisation, der die Zeile zuzuordnen wäre.
- `GET /api/docs`, `GET /api/v1/openapi.json`, `GET /api/v1/ping` sowie
  `/api/v1/ApiRequestLog` selbst (Rekursionsschutz) — diese Pfade tragen nichts
  zur Fehlersuche bei.

## Auswertungen

`GET /api/v1/Report` (Scope `read`) liefert dieselben Auswertungen wie die Diagramme
auf Dashboard und Kundenseite — **keine eigene Aggregation** für die API, sondern
derselbe Kern (`runReport`, `src/domain/reporting/query.ts`), den auch das MCP-Tool
`get_report` aufruft. Kein Eintrag in der CRUD-Ressourcenliste unten: `Report` ist
rein lesend und keine Tabelle, die Antwortform ist bewusst `{ data: <typabhängig> }`
ohne festes Ressourcenschema (wie bei den Aktions-Endpunkten).

Parameter (Query):

| Parameter | Pflicht | Bedeutung |
|---|---|---|
| `type` | ja | `revenue` \| `top-customers` \| `status` \| `payment-behaviour` \| `cash-in` \| `quote-outcome` \| `top-products` \| `recurring-run-rate` |
| `months` | nein | Anzahl Kalendermonate rückwirkend (1–36, Default 12) — **nur bei `revenue`, `top-customers`, `cash-in`, `quote-outcome` und `top-products` zulässig** |
| `limit` | nein | Anzahl Zeilen (1–50, Default 5; bei `top-products` Default 10; jeweils je Währung) — **nur bei `top-customers` und `top-products` zulässig** |
| `customerId` | nein | auf einen Kunden einschränken — **nur bei `revenue` und `payment-behaviour` zulässig** |
| `currency` | nein | nur Belege dieser Währung (ISO-4217, Großbuchstaben, z. B. `EUR`) — **nur bei `revenue` zulässig**; ohne Angabe je Währung eigene Zeilen |

Ein unbekannter `type`, `months`/`limit` außerhalb ihrer Grenzen ODER ein beim
gewählten `type` **nicht zulässiger** Parameter (z. B. `limit` bei
`type=revenue`, `months` bei `type=status`) liefert `400 VALIDATION` — die
Meldung (`error.details.issues`) nennt den betroffenen Parameter. Ein nicht
zutreffender Parameter wird nie still ignoriert.

- **`revenue`** — Netto-Umsatz je Kalendermonat und Währung (Feld `currency`, nie über
  Währungen addiert), lückenlos je Währung (auch Monate ohne Beleg als 0), Entwürfe ausgeschlossen, Gutschriften/Stornos bereits mit ihrem
  (negativen) Vorzeichen enthalten.
- **`top-customers`** — je Währung (Feld `currency`) die `limit` umsatzstärksten Kunden
  (netto) im Zeitraum, absteigend sortiert.
- **`status`** — Anzahl Rechnungen je effektivem Status (inkl. fällig/überfällig-
  Ableitung) sowie der offene Betrag, je Status und Währung (Feld `currency`) eine Zeile.
- **`payment-behaviour`** — Ø Tage bis zur Zahlung und Pünktlichkeitsanteil (0–1)
  über als `PAID` abgeschlossene Rechnungen; beide Felder sind `null` ohne
  auswertbare Datengrundlage (keine bezahlte Rechnung bzw. keine mit
  Fälligkeitsdatum).
- **`cash-in`** — Zahlungseingang je Kalendermonat (Europe/Berlin) und Währung, lückenlos:
  `paidCents` (Summe der Zahlungen nach `paidAt`; Gegenbuchungen negativ im Monat der
  Gegenbuchung; Skonto und Verrechnungen mit Gutschriften zählen nicht) und
  `invoicedGrossCents` (festgeschriebene Rechnungen nach Belegdatum, Brutto bzw.
  zahlbarer Betrag, Gutschriften negativ, Entwürfe ausgeschlossen).
- **`quote-outcome`** — Angebotsquote je Währung: `accepted`/`rejected`/`expired`/`open`
  je `{ count, netCents }` (nur `ANGEBOT`, Belegdatum im Zeitraum, ohne Entwurf und
  Storno; ein versendetes Angebot mit abgelaufener Gültigkeit zählt als `expired`) und
  `acceptedPermille` (angenommen ÷ entschieden, ‰, `null` ohne Entscheidung).
- **`top-products`** — Nettoumsatz und Menge (Milli-Einheiten) je Produkt und Währung
  (nur Positionen mit Produktbezug, ohne Entwürfe, Gutschriften/Stornos negativ,
  Schlussrechnungen anteilig zum zahlbaren Betrag, nach Belegrabatt/-aufschlag), absteigend nach Netto, `limit` je
  Währung.
- **`recurring-run-rate`** — monatlich wiederkehrender Netto-Umsatz je Währung
  (`monthlyNetCents`, `activeCount`) über aktive Abos; Intervalle werden auf einen Monat
  umgerechnet, je Abo einmal kaufmännisch gerundet. Abos mit abgelaufenem Enddatum zählen nicht; ein Abo mit unbekanntem Intervall wird übersprungen und in `skipped` gezählt. Kein Zeitraumparameter.

Beträge werden nie über Währungen addiert: je Währung eigene Zeilen.

**CSV:** `GET /api/v1/Report?type=<typ>&format=csv` (für jeden `type`, Scope `read`) liefert statt JSON `text/csv; charset=utf-8` als Anhang `auswertung-<typ>-<Berliner Datum>.csv` (`src/domain/reporting/csv.ts`): UTF-8 mit BOM, Semikolon, `\r\n`, deutsche Spaltenköpfe je Typ, Geld als `1234,56`, Menge mit drei Nachkommastellen, Textzellen mit führendem `=`, `+`, `-`, `@` oder Tab werden mit `'` entschärft (Formelschutz). `format` ist bei jedem Typ zulässig (nicht in den typabhängigen Parametern), ungültige Werte liefern 400. Die OpenAPI-Spezifikation führt dafür neben `application/json` auch `text/csv`. Dieselbe Tabelle gibt die Oberfläche über die Session-Route `GET /api/reports/<typ>.csv` aus (kein Bearer-Zugriff).

Beispiel:

```bash
curl -s "$BASE/api/v1/Report?type=revenue&months=6" -H "$AUTH"
curl -s "$BASE/api/v1/Report?type=revenue&months=6&format=csv" -H "$AUTH" -o umsatz.csv
```

```json
{
  "data": {
    "objectName": "Report",
    "type": "revenue",
    "rows": [
      { "month": "2026-03", "currency": "EUR", "netCents": 0, "count": 0 },
      { "month": "2026-04", "currency": "EUR", "netCents": 150000, "count": 2 }
    ]
  }
}
```

`type=payment-behaviour` liefert `rows` stets als Ein-Elemente-Array
(`[{ avgDaysToPay, onTimeShare, paidCount }]`) — dieselbe Form wie die anderen drei
Typen, damit Konsumenten nicht zwischen Liste und Einzelobjekt unterscheiden müssen.

### Pflichtprüfungen an Rechnungen und Belegeinstellungen

Jede Rechnungsantwort trägt `smallAmount` (Kleinbetragsrechnung, § 33 UStDV, nur Kennzeichnung), `issueDeadline` (letzter Ausstellungstag bei ig. Lieferung/Leistung als `YYYY-MM-DD`, sonst `null`; § 14a UStG) und `consumerDefaultNotice` (Verzugshinweis für Verbraucher, § 286 Abs. 3 BGB; bei Entwürfen die Vorgabe `true`/`false`/`null` = automatisch, nach dem Festschreiben der eingefrorene Wert). `POST` und `PATCH /api/v1/Invoice` nehmen `consumerDefaultNotice` an. Bei der atomaren Anlage (`POST /api/v1/Invoice` mit `finalize`) kommen die Hinweise zu Ausstellfrist und Umsatzgrenze in `warnings` zurück. Die Belegeinstellungen (`/api/settings/documents`) tragen `kuWarnPercent` (1 bis 99, Standard 80), `kuBusinessStartYear` (Jahr oder `null`), `kuExternalRevenue` (Objekt Jahr → Cent, höchstens 10 Jahre) und `consumerDefaultNotice` (Standard `false`).

### OSS-Schwelle (`GET /api/v1/Report/oss`)

`GET /api/v1/Report/oss` (Scope `read`) wertet die Bagatellgrenze des § 3c Abs. 4 UStG aus (gleicher Kern wie das MCP-Tool `get_oss_threshold`). Query: `year` (optional, Standard aktuelles Jahr in Berliner Zeit). Antwort `{ data }` mit `thresholdCents` (1.000.000), `warnPercent`, `mode` (`ALL_EU_B2C` | `BY_PRODUCT`), `level` (`OK` | `WARN` | `EXCEEDED`), `previousYearExceeded`, `current` und `previous` (je `year`, `netEurCents`, `percent`, `documentCount`, `skippedWithoutEur`, `byCountry`) sowie `notice` (Orientierungshinweis, keine Steuerberatung) und `ossSince` (erster Tag im One-Stop-Shop als `YYYY-MM-DD`, sobald er erreicht ist, sonst `null`; dann ist `level` nur noch Information). Alle Beträge Integer-Cent.

### OSS-Meldung (`GET /api/v1/Report/ossReturn`)

`GET /api/v1/Report/ossReturn?year=2027&quarter=1` (Scope `read`) liefert die Werte der OSS-Meldung eines Quartals (EU-Regelung, § 18j UStG) aus Rechnungen und sonstigen Einnahmen, auch ohne eingeschaltete Buchhaltung (gleicher Kern wie das MCP-Tool `get_oss_return`). Antwort `{ data }` mit `dueOn`, `ended`, `nil` (Nullmeldung), `rows` (je `countryCode`, `kind` `SERVICE` | `GOODS`, `rateBasisPoints`, `rateType`: `netCents`, `taxCents`), `corrections` (je früherem `year`/`quarter` und Land: `beforeTaxCents`, `afterTaxCents`, `diffTaxCents`), `balances` je Land, `netCents`, `taxCents`, `correctionCents`, `payableCents` (Guthaben einzelner Länder mindern die Zahlung nicht), `undecided` (Rechnungen mit offener Rückfrage, nicht in den Summen), `notices` (`code`, `text`), `valuesSha256` und `submission` (`at`, `by`, `changed` oder `null`). Griechenland steht hier als `GR`, in der Importdatei des Portals als `EL`. `404`, wenn kein One-Stop-Shop eingestellt ist oder das Quartal vor dem Beginn liegt. Einstellen und Markieren gehen nur in der Oberfläche.

### Umsatzgrenzen der Kleinunternehmerregelung (`GET /api/v1/Report/smallBusiness`)

`GET /api/v1/Report/smallBusiness` (Scope `read`) wertet die Umsatzgrenzen des § 19 Abs. 1 UStG aus (gleicher Kern wie das MCP-Tool `get_small_business_threshold`). Query: `year` (optional, Standard aktuelles Jahr in Berliner Zeit). Antwort `{ data }` mit `applies` (Regelung wird angewendet), `year`, `warnPercent`, `startYear`, `currentLimitCents` (2.500.000 im Aufnahmejahr, sonst 10.000.000), `previousYearLimitCents` (2.500.000), `level` (`OK` | `WARN` | `NEXT_YEAR_LOST` | `EXCEEDED`), `reasons`, `current` und `previous` (je `year`, `receivedCents` und `invoicedCents` netto in EUR, `externalCents` aus den Belegeinstellungen, `totalReceivedCents`, `totalInvoicedCents`, `documentCount`, `skippedWithoutEur`) sowie `notice`. Maßgeblich ist der vereinnahmte Umsatz; der berechnete Umsatz dient als Vorwarnung. Alle Beträge Integer-Cent.

Weitere Felder: `ossCategory` (`NONE` | `GOODS_DISTANCE` | `ELECTRONIC_SERVICE`) an `Product` (Standard `NONE`) und an Positionen (Lese- und Schreibfeld; ohne Angabe übernimmt eine Position mit `productId` die Kategorie des Produkts als Snapshot, ohne Produkt bleibt sie leer). Die Belegeinstellungen (`/api/settings/documents`) tragen `ossCountMode` (Standard `ALL_EU_B2C`) und `ossWarnPercent` (ganze Zahl 1–99, Standard 80).

### Abo-Positionen (`Recurring`)

**Zahlungsziel:** `POST /api/v1/Recurring` ohne `paymentTermsDays` übernimmt das Zahlungsziel wie eine neue Rechnung: Kunde, dann Zahlungsmethode, dann Einstellungen, sonst 14 Tage. Danach gilt der im Abo gespeicherte Wert.

**Abrechnungsart und Zeiträume:** `POST` und `PATCH /api/v1/Recurring` nehmen `billingTiming` (`ADVANCE` im Voraus, `ARREARS` nachträglich) entgegen. Ohne Angabe gilt `ADVANCE`; hat das Abo Verbrauchspositionen, gilt `ARREARS` (`ADVANCE` zusammen mit Verbrauch ergibt 400). Frühere Versionen rechneten nachträglich ab; die Standardänderung betrifft nur neu angelegte Abos, bestehende bleiben nachträglich. Jede Antwort enthält `billingTiming` und `nextPeriods` (drei Einträge `{ runDate, start, end, clippedByEndDate }`, Datumsangaben `YYYY-MM-DD`, Beginn und Ende einschließlich). Ein Wechsel der Abrechnungsart nach der ersten Rechnung braucht `acknowledgeTimingChange: true` im `PATCH`; sonst antwortet die API mit 409 (`TIMING_CHANGE_UNACKNOWLEDGED`) und liefert die Lücke oder Überschneidung (`gapDays`). `anchorDay` wird bei neuen Abos aus dem Leistungsbeginn abgeleitet; ein abweichender Wert ergibt 400 (früher war jeder Tag 1 bis 28 frei wählbar), bei täglichem und wöchentlichem Rhythmus wird die Angabe ignoriert, und bei Bestandsabos ist eine Änderung des Ankertags nicht möglich (400). Bei nachträglicher Abrechnung muss der Leistungsbeginn (`startDate`) monatlich, vierteljährlich und jährlich auf den 1. bis 28. fallen.

**Intervallwechsel:** Ändert `PATCH /api/v1/Recurring/{id}` `interval` oder `intervalCount` nach der ersten Rechnung, schließt der nächste Zeitraum an den letzten an; bei `ARREARS` ändert sich dadurch `nextRunDate` (Antwort und `nextPeriods` zeigen den neuen Stand). Liegt der neue Stichtag nach `endDate`, antwortet die API mit einem Fehler. `autoSend: true` schaltet wie bei der Anlage `autoFinalize` ein; `autoFinalize: false` allein wird abgelehnt, solange `autoSend` aktiv ist. Der Schlüssel braucht neben `write` den Scope `send`, um ein Abo mit `autoSend` anzulegen (auch über die Voreinstellung), `autoSend` einzuschalten, ein solches Abo fortzusetzen, zu ändern oder mit `/run` sofort auszuführen (sonst `403`). Ohne `send` gehen bei diesen Abos nur: Titel ändern, pausieren, beenden und `autoSend` abschalten.

**Fortsetzen:** `POST /api/v1/Recurring/{id}/state` nimmt `{ "state", "missedPeriods" }`. Beim Fortsetzen eines pausierten oder Reaktivieren eines beendeten Abos mit versäumten Stichtagen ist `missedPeriods` (`SKIP` oder `BILL`) Pflicht; fehlt es, antwortet die API mit 409 (`MISSED_PERIODS_REQUIRED`, `details.missedCount`). Früher erzeugte das Fortsetzen die versäumten Rechnungen ohne Rückfrage.

**Automatischer Versand:** `GET /api/v1/Invoice` und `GET /api/v1/Invoice/{id}` tragen das Feld `autoSend` (`null` ohne automatischen Versand, sonst `{ status, attempts, nextAttemptAt, lastError }`; `status` ist einer von `PENDING`, `SENDING`, `RETRY`, `NO_ADDRESS`, `SENT`, `UNCLEAR`, `GAVE_UP`, `BOUNCED`, `MANUAL_PENDING`, `DONE_MANUAL`, `CANCELLED`; `lastError` ist ein fester Fehlercode ohne Freitext). `POST /api/v1/Invoice/{id}/autoSend/retry` (Scope `send`) startet den Versand in den Zuständen `UNCLEAR`, `GAVE_UP`, `NO_ADDRESS` und `BOUNCED` neu und liefert den neuen `autoSend`-Stand. Im Zustand `UNCLEAR` verlangt die Route `{ "confirmUnclear": true }` nach Prüfung des E-Mail-Protokolls (sonst 409 `CONFIRM_REQUIRED`, weil die Mail doppelt ankommen kann); in allen anderen Zuständen antwortet sie mit 409 (`NOT_RETRYABLE`), ohne Automatik mit 404.

**Sammelrechnung:** `POST` und `PATCH /api/v1/Recurring` nehmen `collectiveBilling` (boolean) und `invoiceHeading` (öffentliche Blocküberschrift, 1 bis 200 Zeichen ohne Steuer- oder Formatzeichen) entgegen; bei `collectiveBilling: true` ist `invoiceHeading` Pflicht. Beide Felder stehen in jeder Abo-Antwort. Rechnungspositionen tragen `recurringInvoiceId` (Id des Abos, aus dem der Block stammt, sonst `null`). `POST /api/v1/Recurring/{id}/run` fasst die fälligen Abos des Kunden zusammen (Gruppe höchstens 50 Abos, gleiche Stichtage und Konditionen); noch nicht fällige Verbrauchsabos bleiben dabei außen vor.

`GET /api/v1/Recurring/{id}` sowie `POST` und `PATCH` liefern zusätzlich `lines` (nach `position` sortiert; die Liste `GET /api/v1/Recurring` enthält sie nicht). Jede Zeile trägt `position`, `lineType` (`ITEM` | `HEADING` | `TEXT` | `SUBTOTAL`), `productId` (nur Snapshot), `description`, `descriptionLong`, `articleNumber`, `quantityMilli`, `unit`, `unitNetPriceCents`, `taxRate`, `taxCategory`, `discountPermille`, `discountCents` und `ossCategory`. Im Request (`POST`, `PATCH`) gelten für `lines` dieselben Zeilenfelder und Regeln wie bei Rechnungen: Überschrift, Textblock und Zwischensumme tragen keine Menge, keinen Preis und keinen Rabatt. Jeder Lauf übernimmt die Zeilen in den Rechnungsentwurf.

## Weitere Ressourcen

`Contact`, `ContactAddress`, `ContactPerson`, `Product`, `Quote`,
`OrderConfirmation`, `DeliveryNote`, `Invoice`, `Payment`, `Dunning`, `Attachment`,
`EmailLog`, `PaymentMethod`, `TextTemplate`, `EmailTemplate`, `Recurring`,
`Settings`, `BaseInterestRate`, `ApiKey`, `Webhook`, `Layout`, `ApiRequestLog`, `Tag`,
`DocumentTemplate` — vollständige Liste mit Feldern, Filtern (`embed=`,
Statusfilter, Datumsbereiche) und Beispielen: `GET /api/docs`.

Zusatzfelder (nur lesend): `Invoice.skontoBaseCents` (Skonto-Basis in Cent, beim Festschreiben eingefroren; bei Schlussrechnungen der Zahlbetrag nach Abzug der Abschläge, sonst leer) sowie `Dunning.interestFrom` (Beginn der Verzugszinsen, `YYYY-MM-DD`) und `Dunning.interestBasis` (`MAHNUNG`, `ENTGELT_30`, `ENTGELT_30_LEISTUNG` oder `NONE`). Beide Mahnfelder sind leer, wenn die Stufe keine Zinsen berechnet und bei Mahnungen aus der Zeit vor der Einführung. Ist `interestBasis` ein Verzugsgrund (nicht `NONE`) und `interestFrom` leer, ist der Verzug eingetreten, aber noch kein Zinstag angefallen (erster Zinstag ist der Mahntag); `NONE` bedeutet: Verzug noch nicht eingetreten.

`BaseInterestRate` — Basiszinssatz-Historie (§ 288 Abs. 1 Satz 2 BGB,
Bekanntgabe der Deutschen Bundesbank zum 01.01./01.07.), die
alleinige Quelle der Verzugszinsberechnung (ersetzt das einzelne Feld
`DunningSettings.baseInterestRateBp`). `GET /api/v1/BaseInterestRate` (Scope
`admin`, keine Paginierung — die Historie wächst höchstens zweimal jährlich)
liefert alle Einträge aufsteigend nach `validFrom`; zusätzlich enthält die Antwort `currentHalfYearMissing` (Label des laufenden Halbjahres, z. B. „1. Halbjahr 2026“, falls dafür kein Satz gepflegt ist, sonst `null`; bis zur Eingabe wird mit dem letzten Satz gerechnet). `POST
/api/v1/BaseInterestRate` (Scope `admin`, Body
`{"validFrom":"2026-07-01","rateBp":342,"source":"Bundesbank"}` → `201`) legt
einen Eintrag an oder überschreibt den bestehenden Eintrag zu genau diesem
`validFrom` (Upsert, `rateBp` in Basispunkten, 127 = 1,27 %). `DELETE
/api/v1/BaseInterestRate/{id}` (Scope `admin`) löscht einen Eintrag — der
letzte verbleibende Eintrag einer Organisation ist geschützt (`400
VALIDATION`, die Verzugszinsberechnung braucht mindestens einen Satz).

`Tag` — Ordnungsmerkmal über Belegen (`INVOICE`/`QUOTE`/
`DELIVERY_NOTE`), reine Metadaten ohne GoBD-Bezug: setz-/entfernbar auch an
festgeschriebenen Rechnungen. `GET /api/v1/Tag` (Scope `read`) und `POST
/api/v1/Tag` (Scope `write`, Body `{"name":"Wartung","color":"slate"}` →
`201`) sowie `GET` (Scope `read`)/`PATCH`/`DELETE /api/v1/Tag/{id}` (beide
Scope `write`) decken Anlegen/Ändern/Löschen ab (`DELETE` ist bodylos und
entfernt dabei alle Zuordnungen des Tags, `200` mit `{data:{deleted:true}}`).
Zuordnen/Entfernen an einem konkreten Beleg läuft bewusst über zwei eigene,
idempotente **POST**-Aktionsrouten (Scope `write`) statt `DELETE` mit Body (die
API akzeptiert bei `DELETE` grundsätzlich keinen Request-Body): `POST
/api/v1/Tag/{id}/assign` (Body `{"docType":"INVOICE","docId":"RE-2026-00342"}`
→ `{created}`) und `POST /api/v1/Tag/{id}/unassign` (derselbe Body → `{removed}`)
— **beide `assign` und `unassign` sind `POST`**, kein `DELETE`; ein erneuter
Aufruf mit derselben Zuordnung ist kein Fehler.

`CostCenter` — Kostenstellen, nur lesend: `GET /api/v1/CostCenter` (Scope `read`) liefert
`id`, `number`, `name` und `archived`. Gesetzt wird `costCenterId` am Beleg (`null` nimmt sie
weg): in `POST`/`PATCH /api/v1/Invoice`, `PATCH /api/v1/IncomingInvoice/{id}` (jeder Status) und
`POST`/`PUT /api/v1/Income`. Ein `PATCH /api/v1/Invoice/{id}` nur mit `costCenterId` geht auch
nach dem Festschreiben, weil die Angabe rein intern ist; jede Änderung steht im Protokoll.
Unbekannt ergibt `404`, archiviert `409`. Filter: `costCenterId` bei `Invoice` und `Income`
(`none` = ohne Kostenstelle).

`DocumentTemplate` — wiederverwendbare Belegvorlage (Positionen +
Kopf-Metadaten, ohne Belegnummer/Datum/Snapshots/interne Notizen, §48).
`GET /api/v1/DocumentTemplate` (Scope `read`, Filter `docType`) und `POST
/api/v1/DocumentTemplate` (Scope `write`, Body
`{"name":"Wartung monatlich","docType":"INVOICE","customerId":"...","payload":{"lines":[...]}}`)
sowie `GET` (Scope `read`)/`PATCH`/`DELETE /api/v1/DocumentTemplate/{id}`
(beide Scope `write`; `PATCH` deckt Name/Kunde/Payload ab, `docType`/`kind`
bleiben fix) verwalten die Vorlage selbst; `payload` kommt immer als geparstes
Objekt zurück, nie als roher JSON-String. `POST
/api/v1/DocumentTemplate/{id}/apply` (Scope `write`, Body `{"customerId":"..."}`
optional → `201`) erzeugt daraus einen neuen Belegentwurf über dieselbe
Domain-Funktion wie die UI (gleiche Steuersatz-/Kundenprüfung, `404 NOT_FOUND`
bei unbekanntem Kunden, `409 CONFLICT` ohne auflösbaren Kunden) und liefert nur
ein kleines Verweisobjekt (`{objectName:"DocumentTemplateApplication",
docType,id}`) — die neue Ressource selbst danach über `GET
/api/v1/{Invoice,Quote,DeliveryNote}/{id}` laden.

`GET /api/v1/Layout` (Scope `read`) liefert die sieben festen PDF-Layouts (`id`,
`name`, `description`, `thumbnailUrl`) — keine Paginierung, kein POST/PATCH (feste
Liste, keine DB-Tabelle). Auswahl je Organisation/Belegtyp über `PATCH
/api/v1/Settings` (`branding.layoutId`/`branding.layoutByType`). Eine Beleg-
individuelle Layout-Überschreibung ist auch über
`/api/v1` erreichbar: `GET`/`PATCH /api/v1/{Invoice,Quote,DeliveryNote}/{id}/print-
options` (Scope `read`/`write`) liefert die effektiven Druckoptionen (globale
Einstellungen verschmolzen mit einer etwaigen Beleg-Überschreibung) bzw. setzt die
Überschreibung als Ganzes (`printOptionsOverrideSchema`, inkl. optionalem
`layoutId`) — dieselbe Domain-Funktion (`setPrintOptions`) wie MCP
(`set_print_options`) und UI, nur solange der Beleg im Entwurf (`DRAFT`) ist (409
sonst). `Quote/{id}/print-options` gilt nur für `kind=ANGEBOT` — Auftragsbestätigung/
Proforma haben keinen eigenen `print-options`-Endpunkt.

**Layout-Designs.** `GET /api/v1/Layout` liefert zusätzlich zu den festen Layouts die Designs der Organisation (`id`, `ref` = `design:<id>`, `name`, `baseLayoutId`, `currentVersion`, `archived`; `?includeArchived=true`). `POST /api/v1/Layout` legt ein Design an (`name`, optional `baseLayoutId` oder `config`), `GET`/`PUT /api/v1/Layout/{id}` liest bzw. speichert (eine Speicherung mit geänderter Konfiguration erzeugt eine neue unveränderliche Version, `archived` archiviert/reaktiviert), `GET /api/v1/Layout/{id}/versions` listet die Versionen, `POST /api/v1/Layout/{id}/preview` rendert ein PDF-Vorschaubild mit Wasserzeichen (`config` oder `version`, optional Entwurf; 30 Aufrufe/min je Schlüssel). Scope `read` für alle Lesezugriffe und die Vorschau. Fehler: 400 `VALIDATION` (Konfiguration oder Anschriftfenster), 404 für fremde Organisation, 409 bei Namenskollision oder wenn ein zugeordnetes Design archiviert werden soll. Die Zuordnung läuft über `PATCH /api/v1/Settings` mit `branding.layoutId`/`branding.layoutByType` und dem Wert `design:<id>` (fremdes, archiviertes oder unbekanntes Design: 400); die eingefrorene Version eines Belegs steht nicht in der API.

`GET`/`PATCH /api/v1/Settings` (Scope `admin`) bündelt vier Fragmente unter je
einem Schlüssel: `documents` (u. a. `taxRates` — die org-eigene Liste
freigegebener Steuersätze, 1–30 Prozentwerte 0–100 mit höchstens 2 Nachkommastellen, Default `[19, 7, 0]`),
`branding` (u. a. `appName`/`appShortName`/`faviconPath`/
`appLogoPath` — Marke/White-Label; `appName`/`appShortName` sind per
`PATCH` schreibbar, `faviconPath`/`appLogoPath` nur lesbar — Datei-Upload läuft
ausschließlich über die Session-Route `/api/settings/branding/upload`, nicht
über `/api/v1`), `print` und `dunning` (Auto-Erstellung/-Versand, Karenztage).
Ein Versuch, eine Rechnung/ein Angebot/einen Lieferschein/ein Produkt mit einem
Steuersatz zu speichern, der **nicht** in `documents.taxRates` steht (und auch
nicht bereits auf dem betroffenen Beleg gespeichert war), liefert `409
CONFLICT` — dieselbe Regel wie in UI und MCP, durchgesetzt in den
Domain-Kernen, kein API-eigener Bypass.

**Altschreibweg `dunning.baseInterestRateBp`/`dunning.baseRateValidFrom`**:
Die Verzugszinsberechnung liest ausschließlich
die Basiszinssatz-Historie (`BaseInterestRate`, siehe oben) — die beiden
gleichnamigen `DunningSettings`-Felder bleiben aus Kompatibilitätsgründen
bestehen und lesbar, werden aber von keiner Berechnung mehr verwendet. Ein
`PATCH /api/v1/Settings` mit `dunning.baseInterestRateBp` (optional zusammen
mit `dunning.baseRateValidFrom`) wird deshalb zusätzlich als Upsert eines
`BaseInterestRate`-Eintrags interpretiert (`validFrom = baseRateValidFrom ??
heute`) — eine Quelle der Wahrheit, kein API-Bruch. Für neue Integrationen:
direkt `POST /api/v1/BaseInterestRate` verwenden.

## Webhooks

Event-getriebene Zustellung (Outbox, HMAC-Signatur, Retry) über
`/api/v1/Webhook` (Scope `admin`) — Ereignisse, Payload-Form, Signaturprüfung
(Node/PHP), Retry-Zeitplan und SSRF-Regeln: siehe [WEBHOOKS.md](WEBHOOKS.md).

## Währung (`currency`)

`currency` ist ein optionaler ISO-4217-Code aus drei Großbuchstaben (z. B. `USD`; Kleinbuchstaben werden zu Großbuchstaben normalisiert) an Rechnung, Dokument (Angebot/AB/Proforma) und Abo. Ohne Angabe gilt die Kette Kunde (`defaultCurrency`) > Einstellung > `EUR`. Alle Beträge des Belegs sind in dieser Währung (Integer-Cent); Fremdwährungsbelege haben keinen GiroCode.

`language` (`de` | `en`) ist optional an Rechnung, Dokument, Lieferschein und Abo und steht in allen Antworten (auch an E-Mail- und Textvorlagen); ohne Angabe gilt die Kundensprache, sonst `de`. Die Sprache wird am Beleg eingefroren und steuert PDF, E-Rechnungs-Hinweise und Mails. `fxOverrideRate` (Dezimalzahl, Einheiten Fremdwährung je 1 EUR, höchstens 6 Nachkommastellen, höchstens 2000) überschreibt die Kurstabelle beim Festschreiben, bei Storno und Teilgutschrift (Reihenfolge: Originalkurs > Override > Tabelle).

### Wechselkurse (`/api/v1/ExchangeRate`)

| Methode, Pfad | Scope | Zweck |
|---|---|---|
| `GET /api/v1/ExchangeRate?currency=USD&date=2026-11-12` | read | Kurs, der für Währung und Stichtag gemäß Kursquelle der Organisation gilt (`fxRateSource`: `BMF_MONTHLY` Monatsdurchschnitt, Standard; `ECB_DAILY` Tageskurs nur mit Gestattung des Finanzamts). Fehlt der Monatskurs, gilt der Vormonat (Antwort nennt das Kursdatum). 404 ohne Kurs. |
| `POST /api/v1/ExchangeRate` | admin | Kurs pflegen (Upsert): `source` `MONTHLY` (rateDate = Monatserster) oder `ECB` (Tageskurs), `currency`, `rateDate`, `rate`, `note`. Wirkt nur auf danach festgeschriebene Belege. |
| `POST /api/v1/ExchangeRate/refresh` | admin | EZB-Referenzkurse sofort abrufen und Monatsmittel (nur bei mindestens 15 Tageskursen) berechnen; 409 `reason=disabled` bei `FX_AUTO_FETCH=0`, 502 `reason=fetch_failed`. |

Die Kursquelle (`fxRateSource`) steht in den Belegeinstellungen (`/api/settings/documents`). Rechnungen liefern `fxRate`, `fxRateDate`, `fxRateSource`, `fxOverrideRate`, `netTotalEurCents`, `taxTotalEurCents` (befüllt ab Festschreiben bei Fremdwährung) und `language`.

## Storno (`POST /api/v1/Invoice/{id}/cancel`)

Optionaler JSON-Body `{ "reason": "…" }` (max. 500 Zeichen): der Stornogrund steht als
„Grund: …“ in den Notizen der Storno-Gutschrift und im ChangeLog. Gibt es bereits
festgeschriebene Teilgutschriften, erstattet das Storno nur den Rest (Summe aller
Gutschriften = Rechnungsbetrag); ist die Rechnung vollständig gutgeschrieben, antwortet
die API mit 409. Eine Abschlagsrechnung, die in einer nicht stornierten Schlussrechnung
verrechnet ist, lässt sich nicht stornieren (409): zuerst die Schlussrechnung stornieren,
danach den Abschlag. Ist ein Rest wegen der Steuerrundung nicht genau erreichbar, trägt die
Storno-Gutschrift (oder die letzte Teilgutschrift) einen `roundingCents`. Sie trägt keine
Zahlungsbedingungen des Originals.

## Gegenbuchung, Archiv, Prüfung, Health

| Route | Scope | Zweck |
|---|---|---|
| `POST /api/v1/Payment/{id}/reverse` | `write` | Zahlung per Gegenbuchung korrigieren. Body `{ "reason": "…" (3–500 Zeichen), "amountCents": 1000 (optional, positiv; Standard: noch nicht gegengebuchter Rest) }`, Antwort die Gegenbuchung (`kind: "REVERSAL"`, `reversesPaymentId`, negativer Betrag). Zahlungen werden nie gelöscht. 409 bei Überschreitung des Restbetrags. Löst den Webhook `payment.reversed` aus. |
| `GET /api/v1/Invoice/{id}/archive` | `read` | Archivstand der Rechnung (Dateien mit SHA-256, Quelle, Zeitpunkt); archiviert nicht selbst. |
| `GET /api/v1/AuditChain` | `read` | Letzte Kettenprüfungen (`limit`). |
| `POST /api/v1/AuditChain/verify` | `admin` | Hash-Kette sofort prüfen, mit dem letzten Prüfstand im Belegarchiv vergleichen, Ergebnis protokollieren, bei Bruch alarmieren. `reason`: `JOURNAL_MISMATCH`, `DATABASE_OLDER` (Datenbank älter als der letzte Prüfstand, vermutlich Rücksicherung), `ANCHOR_MISMATCH` (anderer Inhalt als im Prüfstand); `message` nennt den Befund in Worten. |
| `GET /api/v1/ChangeLog` | `admin` | Änderungsprotokoll, neueste zuerst: wer, wann, was, mit altem und neuem Wert. Filter: `q` (Belegnummer oder Name, ab 2 Zeichen; findet auch Anhänge, E-Mails, Mahnungen und Buchungen des Belegs), `area` (`belege`, `eingang`, `bank`, `buchhaltung`, `stamm`, `zeiten`, `shop`, `einstellungen`, `zugang`, `programm`), `kind` (`neu`, `geaendert`, `entfernt`, `fest`, `storno`, `zahlung`, `versand`, `sonst`), `entity`, `entityId`, `actor`, `from`, `to`, `limit`, `offset`. Je Eintrag `changes` (Feld, Bezeichnung, `from`, `to`; `hidden: true`, wenn der Inhalt bewusst nicht gespeichert wird, etwa bei Passwörtern), `facts`, der gespeicherte Inhalt `diff` und die Prüfwerte `prevHash`, `hash`. Nur lesen: Einträge lassen sich nicht anlegen, ändern oder löschen. |
| `GET /api/v1/AuditExport?from=YYYY-MM-DD&to=YYYY-MM-DD` | `admin` | Prüfpaket zur Datenüberlassung (Z3, § 147 Abs. 6 AO) als ZIP: alle steuerlich erheblichen Tabellen als CSV mit verknüpfter `index.xml`, Summen und Salden, Kontenblätter, Abstimmung, Prüfsummen und die Originaldateien. Jeder Abruf steht mit Zeitraum und SHA-256 im Änderungsprotokoll (`AUDIT_EXPORT`). Die Antwort beginnt erst, wenn das Paket fertig ist; für große Zeiträume ist der Hintergrundlauf unter Einstellungen → Prüfung → Daten für die Prüfung gedacht; höchstens 3 Jahre, 20.000 Belege und 20.000 Eingangsrechnungen mit zusammen 2 GB Originaldateien (sonst 413); 10 Aufrufe je Minute und Firma (sonst 429). 409, solange im Zeitraum mehr als 200 Belege noch nicht archiviert sind (Backfill abwarten oder Zeitraum verkleinern). CSV unverändert — nicht in einer Tabellenkalkulation mit Formelauswertung öffnen. |
| `GET /api/v1/ProcedureDocumentation` | `read` | Verfahrensdokumentation: Stand (`none`, `draft`, `approved`, `outdated`), offene Angaben, Änderungen seit der letzten Fassung, alle freigegebenen Fassungen mit „gültig von/bis“ und SHA-256. |
| `GET /api/v1/ProcedureDocumentation/{version}/pdf` | `admin` | Freigegebene Fassung als PDF aus dem Archiv. 409, wenn die Datei fehlt oder nicht mehr zur Prüfsumme passt. Fragebogen und Freigabe gibt es nur in der Oberfläche. |
| `GET /api/v1/AuditControl` | `read` | Stand der Kontrollen der Buchführung, frisch gerechnet: je Kontrolle `state` (`OK`, `HINT` ansehen, `ACTION` handeln, `UNKNOWN` nicht prüfbar), `count`, `text`, `basis` (Fundstelle) und bis zu acht `details`. Die Kontrollen zum Zugang (Konten, Schlüssel) stehen nur in der Oberfläche. |
| `GET /api/v1/AuditControl/reports` | `read` | Festgehaltene Kontrollberichte (`limit`, Standard 12), neueste zuerst, mit Prüfsumme und Zeitpunkt von „Gesehen“. PDF und Tabelle gibt es in der Oberfläche. |
| `GET /api/v1/System/health` | `admin` | Datenbank, Scheduler-Jobs, Belegarchiv und Anhänge (freier Platz), Kettenprüfung, letzte Sicherung (`BACKUP_STATUS_FILE`). |
| `GET /api/live` | öffentlich | `{"status":"ok"}` ohne Datenbankzugriff (Liveness), `Cache-Control: no-store`. |
| `GET /api/health` | öffentlich | `{"status":"ok"}` bzw. 503; kein Rate-Limit, das Datenbank-Ergebnis wird serverseitig 5 s zwischengespeichert (Antwort `Cache-Control: no-store`). |

Das PDF/XML einer archivierten Rechnung (`GET /api/v1/Invoice/{id}/pdf`) liefert bei jedem Abruf dieselben Bytes (Stand der ersten Ausgabe).

## Postversand

Rechnungen (`docType` `INVOICE`, alle Rechnungstypen) und Mahnungen (`DUNNING`) lassen sich über den Briefdienst versenden. Zugangsdaten, Schalter (`enabled`, `mode`, `autoDunningPost`) und Budget gibt es **nur in der Oberfläche**; die API liest sie und setzt nur Druckoptionen.

| Route | Scope | Zweck |
|---|---|---|
| `GET /api/v1/Settings/postal` | `admin` | Einstellungen lesen (`hasApiKey`, `apiKeyLast4`, wirksamer Modus; nie der Schlüssel) |
| `PUT /api/v1/Settings/postal` | `admin` | nur Druckoptionen (`color`, `duplex`, `shipping`, `registeredDefault`); andere Felder → 400 |
| `POST /api/v1/Settings/postal/test` | `admin` | Verbindung prüfen (nur Guthabenabfrage) |
| `GET /api/v1/PostalPrice` | `write` | Preis eines Briefs (`pages`, `color`, `duplex`, `shipping`, `registered`); nur bei eingeschaltetem Postversand |
| `POST /api/v1/PostalQuote` | `write` | Angebot je Beleg (`items[]`): Anschrift, Seiten, Preis, `pdfSha256`, Probleme; versendet nichts |
| `POST /api/v1/PostalJob` | `write` | Versand bzw. Trockenlauf (`items[]` mit `expectedPriceCents`, `pdfSha256` aus dem Angebot, `confirm: true`) |
| `GET /api/v1/PostalJob`, `GET /api/v1/PostalJob/{id}` | `read` | Aufträge (Filter `status`, `docType`, `docId`, `mode`) bzw. Auftrag mit Ereignissen |
| `DELETE /api/v1/PostalJob/{id}?confirm=true` | `write` | Storno (nur binnen 15 Minuten, nur Warteschlange) |
| `POST /api/v1/PostalJob/{id}/resolve` | `admin` | unklaren Auftrag (`UNKNOWN`) manuell abschließen: `{ "outcome": "SENT" \| "NOT_SENT", "note": "…" }` (Begründung 3–500 Zeichen) |

- **`POST /api/v1/PostalJob` verlangt den Header `Idempotency-Key`** (sonst 400) und `confirm: true`. Preis und Prüfsumme stammen aus dem Angebot; weichen sie ab (`PRICE_CHANGED`, `PDF_CHANGED`, `PRICE_UNAVAILABLE`) und sind **alle** Positionen davon betroffen, antwortet die API `409` mit `reason` und `details.results`. Sonst `200` mit einem Ergebnis je Position (`status` ein Auftragsstatus oder `REJECTED` mit `code` wie `ALREADY_SENT`, `BUDGET`, `NO_ADDRESS`, `NOT_ALLOWED`); ein abgelehnter Beleg bricht die übrigen nicht ab.
- **Fehler:** `409` mit `reason` `disabled`, `not_configured`, `key_unreadable`, `network_disabled` (Notschalter `POSTAL_NETWORK=0`) bzw. dem Konfliktcode; `502` mit `reason` `provider_auth`, `provider_rejected`, `provider_unavailable` (feste Texte, nie Anbietertext).
- **Kontingent:** zusätzlich zum allgemeinen Limit höchstens 30 Postaktionen (Angebot, Preis, Versand, Storno) je Minute und Organisation, gemeinsam für REST und MCP (`429`).
- Im Modus Testmodus landet der Auftrag in der Postbox des Briefdienstes und ist dort manuell versendbar (keine Sandbox); ein aktiver Testauftrag sperrt den Live-Versand desselben Belegs (`ALREADY_SENT`).
- Webhook-Ereignisse: `postal.submitted`, `postal.done`, `postal.failed`, `postal.cancelled` (siehe [WEBHOOKS.md](WEBHOOKS.md)).

## Kundenportal

Ein Portal-Link gibt einem Kunden ohne Anmeldung Einsicht in seine festgeschriebenen Rechnungen, Gutschriften, versendeten Mahnungen, verschickten Angebote und Auftragsbestätigungen (Seite `/portal/<token>`, Downloads unter `/api/public/portal/<token>/…`). Die Routen verwalten Link, Versand, Protokoll und Einstellungen.

| Route | Scope | Zweck |
|---|---|---|
| `GET /api/v1/Contact/{id}/portal-link` | `read` | Status des jüngsten Links (`active`, `expiresAt`, `revokedAt`, `lastViewedAt`, `viewCount`, `postalFails` falsche Postleitzahlen seit der letzten richtigen, `postalLockedUntil`); nie Token oder URL; `null` ohne Link |
| `POST /api/v1/Contact/{id}/portal-link` | `write` | Link anlegen (Body optional `expiresInDays` 1–730); ein aktiver Link wird widerrufen; Antwort `201` mit `link` und `url` |
| `POST /api/v1/Contact/{id}/portal-link/reveal` | `write` | URL des aktiven Links erneut abrufen (`404` ohne aktiven Link) |
| `DELETE /api/v1/Contact/{id}/portal-link` | `write` | aktiven Link widerrufen |
| `POST /api/v1/Contact/{id}/portal-link/send` | `send` | Link per E-Mail senden (Body optional `to`; sonst Rechnungs-E-Mail, dann E-Mail des Kunden); höchstens 3 Mails je Kunde und Stunde |
| `GET /api/v1/Contact/{id}/portal-events` | `read` | Abrufprotokoll (neueste zuerst, ohne IP; `limit` 1–200, `cursor`) |
| `GET`/`PUT /api/v1/Settings/portal` | `admin` | Einstellungen (`enabled`, `linkDays`, `showDunnings`, `showEInvoice`, `showQuotes`, `requirePostalCode`, `mailSubject`, `mailBody`); `PUT` ist ein Teil-Update |

- **Fehler `409`** mit `reason` `PORTAL_DISABLED` (Portal aus), `CUSTOMER_ARCHIVED`, `NO_BASE_URL` (`APP_BASE_URL` nicht gesetzt), beim Senden zusätzlich `NO_ACTIVE_LINK` und `NO_RECIPIENT`; ein fehlgeschlagener Mailversand liefert `409` mit der Protokoll-ID in der Meldung.
- **Kein Idempotenz-Replay** für Anlegen und `reveal`: ein `Idempotency-Key` wird ignoriert, weil die URL nie gespeichert und wiedergegeben wird.
- **Öffentliche Pfade** brauchen keinen Schlüssel: jeder ungültige, widerrufene oder abgelaufene Link liefert denselben `404`; Rate-Limits je IP und Link, bei Überschreiten `429` auf der Download-Route.

## CSV-Export und -Import

**Export:** Die Listen `Invoice`, `Quote`, `OrderConfirmation`, `DeliveryNote`, `Contact` und `Product` (`GET /api/v1/<Ressource>?format=csv`, Scope `read`) liefern dieselbe Auswahl wie die JSON-Liste mit denselben Filtern, aber ohne Paginierung (`limit`, `offset`, `embed` entfallen) als `text/csv` (Semikolon, UTF-8 mit BOM). Der Kontakt-Export enthält zusätzlich die Spalte „Rolle“ (Kunde, Lieferant, Kunde und Lieferant; aus den Belegen abgeleitet). Höchstens 20.000 Zeilen, darüber `413`; 30 Exporte je Minute und Organisation (`429`). `format` darf nur `json` oder `csv` sein (sonst `400`).

**Import:** `POST /api/v1/Contact/import` und `POST /api/v1/Product/import` (Scope `write`), JSON-Body `{ "csv": "<Text>", "fileName"?, "dryRun"?, "expectedHash"?, "allowRepeat"? }`:
- `dryRun` ist standardmäßig `true` und liefert nur die Vorschau (`preview` mit `fileHash`, `totalRows`, `validRows`, `errorCount`, `errors[]` je Zeile/Spalte, `ignoredColumns`; nie Beispielzeilen).
- `dryRun: false` legt alle Zeilen an oder keine (nur Anlage, kein Update). Pflicht: Header `Idempotency-Key` und `expectedHash` (der `fileHash` der Vorschau), sonst `400`.
- `csv` höchstens 2 MB, Body höchstens 3 MB, 2.000 Datenzeilen.
- Antworten: `200` Vorschau, `201` angelegt (`created`), `400` ungültige Eingabe, `409` Datei geändert seit der Vorschau oder bereits importiert (`allowRepeat: true` erlaubt den Wiederholungsimport innerhalb von 24 Stunden bewusst), `413` zu groß, `422` Datei enthält Fehler (`details.errors`), `429` Rate-Limit (Vorschau 20, Import 5 je Minute und Organisation).
- Das Anfrageprotokoll schwärzt das Feld `csv`.

```bash
CSV=$'Name;Straße;PLZ;Ort;E-Mail\r\nMuster GmbH;Beispielweg 1;12345;Musterstadt;info@example.org\r\n'
curl -s -X POST https://rechnung.example.org/api/v1/Contact/import \
  -H "Authorization: Bearer $OIG_KEY" -H "Content-Type: application/json" \
  -d "$(jq -n --arg csv "$CSV" '{csv: $csv}')"      # Vorschau
curl -s -X POST https://rechnung.example.org/api/v1/Contact/import \
  -H "Authorization: Bearer $OIG_KEY" -H "Idempotency-Key: import-001" -H "Content-Type: application/json" \
  -d "$(jq -n --arg csv "$CSV" --arg h "<fileHash der Vorschau>" '{csv: $csv, dryRun: false, expectedHash: $h}')"
```

## Bankabgleich

Kontoauszüge (CAMT.052/.053/.054 als XML oder CSV der Bank) importieren und Umsätze Rechnungen zuordnen. Zahlungen werden nur nach ausdrücklicher Bestätigung gebucht (Zahlungseingänge zu Kundenrechnungen werden nie automatisch gebucht; ein Überschuss wird nie als Zahlung gebucht). Bei eingeschalteter Buchhaltung kann eine Bankregel Umsätze ohne Belegpflicht selbstständig buchen (Autobuchung, ab Werk aus, nur bis zur Obergrenze je Regel, nie für Kategorien mit Belegpflicht). Zahlungen aus dem Abgleich tragen im `Payment`-Objekt `provider: "BANK"` (sonst `null`). IBANs erscheinen nur maskiert, Beträge in Cent.

| Endpunkt | Scope | Zweck |
|---|---|---|
| `POST /api/v1/BankStatement` | `write` | Import: `{ "contentBase64", "fileName"?, "dryRun"?, "mode"?, "accountIban"? }`, Datei dekodiert höchstens 10 MB, Body höchstens 14 MB (`413`). `201` importiert, `200` Vorschau, `409` `ALREADY_IMPORTED` (`details.importId`); `mode` `SUPPLEMENT` (Nachlese) trägt aus einer bereits importierten Datei die bisher fehlenden Belastungen und Gutschriften nach und ist nur bei eingeschalteter Buchhaltung möglich (sonst `409` `SUPPLEMENT_NOT_ENABLED`); Warnung `BATCH_MERGED`, wenn die Einzelposten einer Sammelbuchung nicht den gebuchten Betrag ergeben und sie deshalb als ein Umsatz übernommen wurde; Warnungen `DOUBTFUL_SKIPPED`/`DOUBTFUL_IMPORTED`, wenn ein Umsatz nur vermutlich schon vorhanden ist: `doubtful` nennt Tag, Betrag, Gegenpartei und ob er übersprungen (`imported: false`) oder als mögliche Dublette angelegt wurde, `doubtfulCount` zählt alle; Warnung `BALANCE_OUT_OF_RANGE`, wenn Salden außerhalb des Wertebereichs verworfen wurden (sie fehlen dann im Saldo-Abgleich; eine Plausibilitätsprüfung Anfangssaldo plus Umsätze gleich Endsaldo findet beim Import nicht statt), `422` Dateifehler mit `error.reason` (z. B. `FORBIDDEN_MARKUP`, `ZIP_NOT_SUPPORTED`, `NOT_CAMT`). CSV-Dateien werden an den Spaltennamen erkannt; `accountIban` nennt das eigene Konto, wenn es nicht in der Datei steht (sonst `422` mit `CSV_ACCOUNT_REQUIRED`), unbekannte Spalten ergeben `CSV_COLUMNS_UNKNOWN` (Zuordnung von Hand nur in der Oberfläche). `sample` zeigt die ersten gelesenen Umsätze. Das Anfrageprotokoll schwärzt `contentBase64`. |
| `GET /api/v1/BankStatement` | `read` | Importe (neueste zuerst, `limit`, `cursor`) |
| `GET /api/v1/BankTransaction` | `read` | Umsätze (`status`, `from`, `to`, `limit`, `cursor`) |
| `GET /api/v1/BankTransaction/{id}` | `read` | Umsatz mit Zuordnungen |
| `GET /api/v1/BankTransaction/{id}/suggestions` | `read` | Vorschläge bzw. bei Rückbuchungen die betroffenen Zahlungen; bucht nie |
| `POST /api/v1/BankTransaction/{id}/confirm` | `write` | Zuordnen und Zahlungen buchen (`allocations`, `expectedAllocatedCents`); `409` bei paralleler Änderung |
| `POST /api/v1/BankTransaction/confirm-unambiguous` | `write` | Eindeutige Vorschläge sammelhaft bestätigen (höchstens 200 je Aufruf), Ergebnisbericht |
| `POST /api/v1/BankTransaction/{id}/ignore` / `reopen` | `write` | Ignorieren (Grund; bei eingeschalteter Buchhaltung zusätzlich `reasonCode` `DUPLICATE`, `NOT_RELEVANT` oder `OTHER` Pflicht) / wieder öffnen |
| `POST /api/v1/BankTransaction/{id}/undo` | `write` | Zuordnung per Gegenbuchung zurücknehmen (`matchId`, Grund) |
| `POST /api/v1/BankTransaction/{id}/return` | `write` | Rückbuchung bestätigen (`paymentId`): Gegenbuchung der Zahlung |

Lesen braucht `read`; alles, was importiert oder bucht, `write` — wie `POST /api/v1/Invoice/{id}/payment` und der CSV-Import. Die Oberfläche lädt über `POST /api/bank-statements` (Session, `multipart/form-data`, nur same-origin).

### Kontoabruf (nur lesend)

| Endpunkt | Scope | Zweck |
|---|---|---|
| `GET /api/v1/Settings/bankFetch` | `read` | Status: `productIdConfigured`, `autoHour`, Bankzugänge (`id`, `kind` `FINTS`, `ONLINE` oder `PAYPAL`, `label`, `bankCode`, `state`, `pinMode`, `autoEnabled`, `userIdMasked`, `lastAttemptAt`, `lastSuccessAt`, `lastErrorCode`, `scaRenewBy`) mit Konten (`bankName`, `consentUntil` Ende der Freigabe, `balanceCents` und `balanceAt` zuletzt gemeldeter Stand, `ibanMasked`, `currency`, `selected`, `camtSupported`, `lastFetchedTo`) |
| `GET /api/v1/BankFetchRun` | `read` | Abrufprotokoll je Konto (neueste zuerst; Filter `connectionId`, `limit` höchstens 100; mit `updatedSince` und `cursor` Abgleich in aufsteigender Reihenfolge, bezogen auf den Anlagezeitpunkt) |

Produkt-ID, Adresse, PIN, Secret und Zugangsdatei werden nie ausgegeben, die FinTS-Kennung nur maskiert. Einrichtung, Freigabe und Abruf lassen sich nicht per REST anstoßen: Jeder Bankdialog kann eine Freigabe auf dem Telefon auslösen. Importierte Umsätze erscheinen in `BankStatement` und `BankTransaction` mit dem Feld `origin` (`UPLOAD`, `FINTS`, `ONLINE` oder `PAYPAL`).

## Eingangsrechnungen

Rechnungen von Lieferanten annehmen, lesen und prüfen. Die Originaldatei (UBL/CII-XML, PDF mit eingebetteter XML, sonstige PDF/Bilder) wird unverändert und unveränderlich abgelegt, nie gelöscht und nicht gebucht. IBANs erscheinen maskiert, Beträge in Cent.

| Endpunkt | Scope | Zweck |
|---|---|---|
| `POST /api/v1/IncomingInvoice` | `write` | Annahme: `{ "contentBase64", "fileName" }`, Datei dekodiert höchstens 15 MB, Body höchstens 21 MB (`413`). `201` mit `id`, `kind` (`EINVOICE`, `HYBRID`, `OTHER`), Syntax, Profil, `validationStatus` (zunächst `PENDING`) und Hinweisen. `409` `ALREADY_RECEIVED` (`details.incomingInvoiceId`), `422` Dateifehler mit `error.reason` (z. B. `FORBIDDEN_MARKUP`, `ZIP_NOT_SUPPORTED`, `NOT_UTF8`, `MALFORMED`), `503` ausgelastet (`Retry-After`). Höchstens 30 je Minute und Firma. Optional `docType` (`INVOICE` Standard, `CREDIT_NOTE`, `RECEIPT`, `OWN_RECEIPT`, `OTHER`; bei einer E-Rechnung gilt der Typ der Datei). Das Anfrageprotokoll schwärzt `contentBase64`. |
| `GET /api/v1/IncomingInvoice` | `read` | Liste (neueste zuerst): `status`, `validationStatus`, `kind`, `receivedFrom`, `receivedTo`, `supplier`, `docType`, `updatedSince`, `cursor`, `limit`, `offset` |
| `GET /api/v1/IncomingInvoice/{id}` | `read` | Kopf, Lesefassung (Parteien, Positionen, Steuern, Summen, Zahlung, Hinweise) und letztes Prüfergebnis mit Befunden |
| `POST /api/v1/IncomingInvoice/{id}/validate` | `write` | Prüfung gegen EN 16931 und XRechnung erneut ausführen (höchstens 10 je Minute und Firma, `429`; warten bereits mehr als zwei Prüfungen, sofort `503` mit `Retry-After`); legt eine neue, unveränderliche Ergebniszeile an |
| `GET /api/v1/IncomingInvoice/{id}/file?kind=original\|xml` | `read` | Originaldatei bzw. Rechnungs-XML, nur als Download (`Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`, `Cache-Control: no-store`) nach Hash-Prüfung; `500` bei veränderter Archivdatei, `404` ohne XML |
| `GET /api/v1/IncomingInvoice/{id}/attachment/{n}` | `read` | Eingebettete PDF-Anlage `n` (0-basiert) als Download |
| `PATCH /api/v1/IncomingInvoice/{id}` | `write` | Bearbeiten (mindestens ein Feld): `supplierContactId` (Kontakt zuordnen, `null` löst), `internalNote` (höchstens 4.000 Zeichen) und `docType` (Belegtyp; bei E-Rechnung nur der Typ der Datei, sonst `422` `DOC_TYPE_FROM_FILE`), `extractionId` (Ausleseergebnis, aus dem Werte übernommen werden; `422` `EXTRACTION_NOT_FOUND`) und `manual` (`supplierName`, `supplierVatId`, `number`, `issueDate`, `grossCents`, `netCents`, `taxCents`, `taxes` (höchstens 5 Zeilen mit Satz, Netto, Steuer), `currency`, `iban`, `ibanConfirmed`, optional `dueDate`; nur wenn die Datei weder Nummer noch Betrag liefert, sonst `422` `MANUAL_NOT_ALLOWED`; `number` ist bei `CREDIT_NOTE` Pflicht, bei `INVOICE` nur über 250 EUR brutto (§ 33 UStDV), in anderer Währung oder ohne Betrag, `422` `NUMBER_REQUIRED`; passen Netto, Steuer und Brutto nicht zusammen, `422` `MANUAL_SUM_MISMATCH`; eine nicht bestätigte IBAN sperrt den GiroCode). Zuordnung und Kopfdaten nur bei `NEW` und `CHECKED` (`409` `STATUS_LOCKED`); fremder Kontakt `422` `CONTACT_NOT_FOUND` |
| `POST /api/v1/IncomingInvoice/{id}/extract` | `write` | Kopfdaten auslesen: `{ "mode": "LOCAL" \| "AI" }`. Legt genau eine unveränderliche Ergebniszeile an; die Rechnung bleibt unverändert. `LOCAL` liest auf diesem Server die E-Rechnung, die PDF-Textebene oder per Texterkennung das Foto (Quelle `OCR`, immer mit Hinweis `OCR_CHECK`; fehlt das Programm, Hinweis `OCR_UNAVAILABLE`), `AI` fragt den eingerichteten Dienst (nur bei Belegen ohne E-Rechnung). Fehler: `409` `NOT_ENABLED`, `E_INVOICE_AUTHORITATIVE`, `STATUS_LOCKED`; `429` `LIMIT_REACHED` (Tageslimit) und `RATE_LIMITED` (mit `Retry-After`; höchstens 10 Auslesungen je Minute und Firma); `422` `NO_CONTENT`, `TOO_LARGE`; `502` `HOST_NOT_ALLOWED`, `NETWORK_BLOCKED`, `AUTH`, `SERVER`, `TIMEOUT`, `INVALID_RESPONSE` (fester Text, `reason` = Code). Mit `Idempotency-Key` führt eine Wiederholung zum selben Ergebnis ohne zweiten Aufruf des Dienstes |
| `GET /api/v1/IncomingInvoice/{id}/extraction` | `read` | Ausleseergebnisse (neueste zuerst, ohne Rohdaten) und zusammengeführter Vorschlag mit Herkunft je Feld (`EINVOICE`, `AI`, `PDF_TEXT`, `OCR`), Hinweise und `plausible`; die IBAN maskiert, `ibanUnconfirmed` = `true`, solange sie nur per KI oder aus dem Foto gelesen und nicht bestätigt ist |
| `POST /api/v1/IncomingInvoice/{id}/status` | `write` | Bearbeitungsstatus: `{ "action": "CHECK" \| "APPROVE" \| "MARK_PAID" \| "REJECT" \| "REVERT", "reason", "paidOn", "paidNote" }`. Ablehnen und Zurücksetzen verlangen `reason` (3 bis 500 Zeichen, sonst `400` `REASON_REQUIRED`). `MARK_PAID` ist nur ein Merker (`paidOn` ein Berliner Kalendertag, nicht in der Zukunft, Standard heute; keine Buchung, keine Zahlung). Unzulässiger Übergang oder gleichzeitige Änderung `409` (`INVALID_TRANSITION`, `STATUS_CONFLICT`). Antwort wie das Detail mit `allowedActions` |
| `POST /api/v1/IncomingInvoice/{id}/contact` | `write` | Aus den Angaben der Rechnung einen Kontakt anlegen und zuordnen (Body optional mit `name`, `addressLine1`, `postalCode`, `city`, `countryCode`, `email`, `vatId`; Angaben im Body überschreiben die Datei). Fehlen Pflichtangaben (z. B. das Land, es wird nie geraten): `422` `CONTACT_INCOMPLETE` mit den fehlenden Feldern; bereits zugeordnet: `409` `ALREADY_ASSIGNED` |
| `GET /api/v1/IncomingInvoice/export?from&to&includeRejected` | `read` | Übergabe an die Buchhaltung: ZIP mit `belege/` (Originale unverändert, bei Hybrid-Rechnungen auch die XML), `eingangsrechnungen.csv` und `liesmich.txt`. Zeitraum nach Eingangsdatum (Berliner Kalendertage, höchstens 366 Tage), höchstens 2.000 Dateien und 500 MB (`413`), 10 Aufrufe je Minute und Firma (`429`). Ohne interne Notizen und Zahlungsvermerke, ohne Buchungsdaten |

Der Detailabruf trägt zusätzlich den Bearbeitungsstatus (`status`: `NEW`, `CHECKED`, `APPROVED`, `PAID`, `REJECTED`) mit Zeitpunkten, `allowedActions`, `rejectReason`, die zugeordneten Kontakt-Id, Fälligkeit (`dueAt`), Skontostufen, die Zahlungsangaben (IBAN maskiert, Empfänger, Verwendungszweck) und `internalNote` und `paidNote` (nur im Detail, nie in Listen oder Exporten). Die Liste filtert zusätzlich nach `due` (`DUE_SOON`: offen und fällig bis heute plus 7 Tage einschließlich überfälliger, `OVERDUE`) und `supplierContactId`. Bearbeitungsstatus und Änderungen stehen im Änderungsprotokoll; Notizen dort nur als Prüfsumme und Länge.

`validationStatus`: `PENDING` (wird geprüft), `VALID`, `WARNINGS`, `INVALID`, `NOT_CHECKED` (Prüfung nicht möglich, Grund im Ergebnis, z. B. `TIMEOUT`, `PROFILE_NOT_COVERED`, `ENGINE_UNAVAILABLE`) und `NOT_APPLICABLE` (keine vollständige E-Rechnung, z. B. PDF ohne XML oder Profil MINIMUM). Das Ergebnis bewertet nur Format und Regeln der Norm, nicht die inhaltliche Richtigkeit. Die Oberfläche lädt über `POST /api/incoming-invoices` (Session, `multipart/form-data`, eine Datei je Anfrage, nur same-origin).

### Belege auslesen: Einstellungen

| Endpunkt | Scope | Zweck |
|---|---|---|
| `GET /api/v1/ExtractionSettings` | `read` | Status der KI-Auslesung: `enabled` (eingeschaltet und Server freigegeben), `hostNotAllowed`, Host (nicht die volle Adresse), Modell, Tageslimit, heute genutzt, Seiten je Beleg, Automatik, letzter Test (fester Code). Kein Schlüssel; Einrichtung, Test und Einschalten gibt es nur in der Oberfläche |

Die Oberfläche lädt Fotos über `POST /api/incoming-invoices/capture` (Session, `multipart/form-data`, Felder `page` (mehrfach, JPEG, Reihenfolge = Seiten, höchstens 20, je 4 MB) und `docType`, nur same-origin); aus den Seiten entsteht ein PDF-Beleg.

## Rechnungs-Postfach

Anlagen aus dem eigens eingerichteten Rechnungs-Postfach (IMAP) sichten. Zugangsdaten, Verbindungstest, Einschalten und Abruf gibt es nur in der Oberfläche; nie werden Passwort oder Rohtexte des Servers ausgegeben, Mails nie gelöscht oder verschoben. Eine Anlage durchläuft `INBOX` (zu sichten) → `ACCEPTED` (übernommen) oder `DISCARDED` (verworfen); `DUPLICATE` (Datei schon vorhanden) und `SKIPPED` (Typ, Größe oder Anzahl nicht unterstützt) werden nur gelistet.

| Endpunkt | Scope | Zweck |
|---|---|---|
| `GET /api/v1/Settings/inboundMailbox` | `read` | Status: ein/aus, Server, Port, Benutzer maskiert, Ordner, Abrufbeginn, Absender-Domains, letzter Test und Lauf (feste Codes), Kontingent der Sichtung |
| `GET /api/v1/InboundMail` | `read` | Anlagen (neueste zuerst): `status`, `updatedSince`, `cursor`, `limit`, `offset` |
| `GET /api/v1/InboundMail/{id}` | `read` | Eine Anlage mit Herkunft (Absender-Domain laut Mail, nicht geprüft; Betreff, Empfang, Abruf), Vorschau und Entscheidungsstand |
| `POST /api/v1/InboundMail/{id}/accept` | `write` | Als Eingangsrechnung übernehmen (dieselbe Annahme wie der Upload, Kanal `MAILBOX`, write-once-Ablage). `201` mit `incomingInvoiceId`; `404`, `409` (nicht mehr zu sichten, `ALREADY_RECEIVED`), `413`/`422` Dateifehler wie bei der Annahme, `503` ausgelastet. Optionaler Body `{ "docType" }` (Standard `INVOICE`; bei E-Rechnung gilt der Typ der Datei). Höchstens 60 je Minute und Firma |
| `POST /api/v1/InboundMail/{id}/discard` | `write` | Verwerfen, optional `{ "reason" }` (höchstens 500 Zeichen); protokolliert, 30 Tage umkehrbar |
| `POST /api/v1/InboundMail/{id}/restore` | `write` | Verworfene Anlage zurück in die Sichtung holen (`409` nach Ablauf der 30 Tage) |

Die Anlage selbst wird erst mit `accept` Teil der Eingangsrechnungen (Archiv, Hash, Änderungsprotokoll); danach gelten [Eingangsrechnungen](#eingangsrechnungen). Eine übernommene Eingangsrechnung trägt `channel` `MAILBOX` und die Herkunft der Mail.

## Regeln nach Zahlungseingang

Regeln, die nach einer Zahlung Aktionen auslösen (Zahlungsbestätigung per Mail, Tag, Benachrichtigung, Webhook, Abo fortsetzen). Lesen braucht `read`; Anlegen, Ändern, Archivieren, Trockenlauf und Wiederholen `admin`, weil eine Regel Mails, Webhooks und Abo-Fortsetzungen auslösen kann.

| Endpunkt | Scope | Zweck |
|---|---|---|
| `GET /api/v1/PaymentRule` / `GET /api/v1/PaymentRule/{id}` | `read` | Regeln (`includeArchived=true` zeigt auch archivierte) |
| `POST /api/v1/PaymentRule` | `admin` | Regel anlegen: `name`, `trigger` (`PAID_FULL`/`PAID_PARTIAL`), `sources` (optional, `MANUAL`/`API`/`MCP`/`BANK`/`MOLLIE`), `invoiceTagId` (optional), `delayMinutes` (0 bis 1440), `actions` (1 bis 5, je Art einmal) |
| `PATCH /api/v1/PaymentRule/{id}` | `admin` | nur übergebene Felder ändern |
| `DELETE /api/v1/PaymentRule/{id}` | `admin` | archivieren (nie hart gelöscht, Läufe bleiben) |
| `POST /api/v1/PaymentRule/{id}/test` | `admin` | Trockenlauf gegen eine Rechnung (`invoiceId`) inkl. Mailvorschau; schreibt und sendet nichts |
| `GET /api/v1/PaymentRuleRun` | `read` | Läufe (`status`, `ruleId`, `invoiceId`, `paymentId`, `limit`, `offset`) |
| `POST /api/v1/PaymentRuleRun/{id}/retry` | `admin` | fehlgeschlagenen Lauf wiederholen |

Aktionen: `SEND_PAYMENT_CONFIRMATION` (`templateId` oder `null` für den eingebauten Text), `ADD_TAG` (`tagId`), `NOTIFY` (`note` optional), `EMIT_WEBHOOK`, `RESUME_RECURRING` (`missedPeriods` `SKIP` oder `BILL`). Fehlertexte in Läufen und Schritten sind feste Hinweise, nie rohe Fehlermeldungen. Das Webhook-Ereignis `payment_rule.triggered` steht in [WEBHOOKS.md](WEBHOOKS.md).

## Online-Zahlung

Einstellungen und Bezahllinks. Der API-Schlüssel des Anbieters und der Einschalter sind **nur in der Oberfläche** änderbar; die API liefert nie einen Schlüssel (nur `hasApiKey`, Modus und das letzte Testergebnis).

| Endpunkt | Scope | Zweck |
|---|---|---|
| `GET /api/v1/Settings/onlinePayment` | `admin` | Standardanbieter, Anzeigeoptionen und je Anbieter Einschalter, Modus, Zahlarten, Währungen, Testergebnis |
| `PUT /api/v1/Settings/onlinePayment` | `admin` | Teil-Update von `defaultProvider` (`NONE`/`MOLLIE`/`STRIPE`), `showOnPdf`, `showInMail`, `showInPortal`; andere Felder werden mit `400` abgelehnt |
| `POST /api/v1/Settings/onlinePayment/{provider}/test` | `admin` | Verbindungstest (Mollie: liest nur die Zahlarten, Stripe: liest eine Checkout-Sitzung; bucht nichts; höchstens alle 10 Sekunden) |
| `GET /api/v1/Invoice/{id}/payLink` | `read` | Linkstatus, letzte Bezahlvorgänge und bei aktivem Link die Adresse (`url`) |
| `POST /api/v1/Invoice/{id}/payLink` | `write` | Link anlegen oder reaktivieren (`201` neu, `200` vorhanden) |
| `POST /api/v1/Invoice/{id}/payLink/refresh` | `write` | Status offener Vorgänge beim Anbieter abrufen und abgleichen |
| `POST /api/v1/Invoice/{id}/payLink/disable` | `write` | Link deaktivieren |

Ein `Idempotency-Key` wird bei diesen schreibenden Aufrufen ignoriert. Fehler `422` tragen einen `reason` (z. B. `INVOICE_STATE`, `LINK_CANCELLED`, `NONE`, `ACCOUNT_OFF`, `CURRENCY`, `DIRECT_DEBIT`, `PREPAID`, `NOT_PAYABLE`). Die Adresse steht nur im Feld `url`, nie im Anfrageprotokoll oder in Idempotenz-Antworten. Der Zahlungseingang selbst läuft über den Webhook des Anbieters (`/api/public/payments/...`, kein Teil der API; bei Stripe mit Signaturprüfung über den Rohbody); gebuchte Zahlungen erscheinen als `Payment` mit `provider` `MOLLIE` oder `STRIPE`. In den Einstellungen steht je Anbieter `hasApiKey`; bei Stripe zusätzlich `hasWebhookSecret` (der Signaturschlüssel ist nur in der Oberfläche änderbar). Der Anbieter `{provider}` im Testpfad ist `MOLLIE` oder `STRIPE`.

## DATEV-Export

Datei-Export für den Steuerberater (kein Netzaufruf). Alle Endpunkte brauchen den Scope `admin`. Die **Bestätigung der Kontenzuordnung gibt es nur in der Oberfläche**; Bestätigungsfelder (`confirmed`, `confirmedNote`, ...) werden mit `400` abgelehnt, und jede Änderung über die API macht eine bestehende Bestätigung hinfällig. Ohne Bestätigung ist der Export gesperrt (`NOT_CONFIRMED`). Mit eingeschalteter Buchhaltung antwortet `POST /api/v1/DatevExport` für Zeiträume ab dem Buchführungsbeginn mit `409` (`REPLACED_BY_JOURNAL`); dann gilt der Stapel aus dem Journal (siehe unten). Zeiträume davor bleiben offen, im Monat des Beginns nur mit den Vorgängen vor diesem Tag; der Beginn steht als `replacedFrom` in `DatevExport/status`.

| Endpunkt | Zweck |
|---|---|
| `GET` / `PUT /api/v1/Settings/datev` | Einstellungen (Berater-/Mandantennummer, Sachkontenlänge, Debitoren, Bank/Kasse, `exportPayments`, ...) lesen bzw. im Teil-Update setzen |
| `GET` / `PUT /api/v1/Settings/datev/mapping` | Kontenzuordnung lesen bzw. als gesamten Satz atomar ersetzen (`kind` `REVENUE`/`DOWNPAYMENT`/`MONEY`/`ROUNDING`, `key`, `account`, `buKey`) |
| `POST /api/v1/Settings/datev/template` | Vorlage `SKR03`/`SKR04` als Vorschlag übernehmen (keine Bestätigung) |
| `GET /api/v1/DatevExport/status` | Bestätigungsstand, exportierte Monate, Nachträge in bereits exportierten Monaten |
| `POST /api/v1/DatevExport` | Export erzeugen: `from`, `to` (`JJJJ-MM`, ohne den laufenden Monat), `mode` (`PERIOD`/`SUPPLEMENT`), `repeat` (Wiederholung bereits exportierter Monate), `dryRun` (nur Vorschau, schreibt nichts) |
| `GET /api/v1/DatevExport` / `GET /api/v1/DatevExport/{id}` | Protokoll der Läufe (neueste zuerst) bzw. ein Lauf mit Posten (`limit` bis 1000, `offset`) |
| `GET /api/v1/DatevExport/{id}/file` | ZIP herunterladen; die Prüfsumme wird gegen das Protokoll geprüft (`FILE_TAMPERED`, wenn die Archivdatei abweicht) |

Das Protokoll ist unveränderlich. Fälle ohne sichere Abbildung stehen als Handbuchungen im Lauf (`manual`).

### DATEV-Stapel aus dem Journal

Nur mit eingeschalteter Buchhaltung, Scope `admin`. Vorerfassung, verbindlich ist die Buchführung der Kanzlei.

| Endpunkt | Zweck |
|---|---|
| `GET /api/v1/Accounting/DatevBatch?year=` | Übergabestand der zwölf Monate (`state`: `RUNNING`, `NOT_CLOSED`, `READY`, `HANDED_OVER`, `SUPPLEMENT`, `PARTIAL`, `EMPTY`) mit Anzahl noch nicht übergebener Buchungen |
| `POST /api/v1/Accounting/DatevBatch` | Monat übergeben: `month` (`JJJJ-MM`), `receiptLinks` (Standard `true`), `includeHandedOver` (Monat wurde nur von Hand markiert), `dryRun` (Vorschau mit `checks`, schreibt nichts). Fehlt etwas: `422` `CHECKS_FAILED` mit Liste in `error.details.issues`; schon alles übergeben: `409` `NOTHING_TO_EXPORT` |
| `GET /api/v1/Accounting/DatevBatch/{id}/receipts` | Belegpaket (ZIP) zu einem Stapel |
| `GET` / `PUT /api/v1/Accounting/DatevBatch/settings` | Kreditoren: `creditorMode` (`COLLECTIVE`/`PERSONAL`), `collectiveCreditorAccount` |
| `PUT /api/v1/Accounting/DatevBatch/creditor` | Kreditorennummer eines Kontakts setzen (`contactId`, `account`; `null` löscht), nach der ersten Übergabe gesperrt |

Protokoll und Stapel-ZIP liefern `GET /api/v1/DatevExport` und `GET /api/v1/DatevExport/{id}/file` (Feld `source`: `JOURNAL`).

## Buchhaltung

Journal und Konten der Vorerfassung, je Firma. Lesen mit Scope `read`, Buchen mit Scope `write` (nur bei eingeschalteter Buchhaltung, sonst `409` `NOT_ENABLED`). Einrichten, Einschalten, Nachbuchen sowie Wiederöffnen und Übergabe von Monaten gibt es nur in der Oberfläche; nicht vorhandene Methoden liefern `405`. Jeder `POST` verlangt den Header `Idempotency-Key` (sonst `400`); bei Zahlungen steht zusätzlich eine `idempotencyKey` (UUID) im Body, bei Handbuchungen eine `idempotencyKey` (8 bis 100 Zeichen aus `A-Za-z0-9_.:-`); beide erlauben eine Wiederholung ohne Doppelbuchung. Fehler tragen feste Texte; `AccountingError` mit Code `VALIDATION` wird zu `400`, sonstige Fachfehler zu `409` (Code in `reason`).

| Endpunkt | Zweck |
|---|---|
| `GET /api/v1/Accounting/Status` | eingerichtet, eingeschaltet, Kontenrahmen, Beginn, USt-Zeitraum, Geschäftsjahre (Versteuerung, Vollständigkeit), Zahl fehlender Konten, Zähler der Buchungsaufgaben je Status |
| `GET /api/v1/Accounting/JournalEntry?year&month&origin&limit&cursor` | Buchungen mit Zeilen (Konto, Soll/Haben, Cent, Steuerschlüssel, Kennzahl, Kunden-Id (Snapshot)), `number` (`Nummer/Jahr`), Herkunft, Storno-Verweise und `contentSha256`; `month` nur mit `year`; Antwort mit `total`, `limit`, `nextCursor` |
| `GET /api/v1/Accounting/JournalEntry/{id}` | eine Buchung (`404` bei fremder oder unbekannter Id) |
| `GET /api/v1/Accounting/LedgerAccount?kind&includeArchived` | Konten |
| `GET /api/v1/Accounting/BookingCategory?direction&includeArchived` | Buchungskategorien |
| `GET /api/v1/Accounting/PostingTask?status&origin` | Buchungsaufgaben (`PENDING`, `POSTED`, `BLOCKED`, `SKIPPED`) mit Grundcode und gekürztem Grundtext |
| `GET /api/v1/Accounting/Period?year` | `read`: zwölf Monate mit Status (`OPEN`, `CLOSED`), Übergabe (`handedOverAt`), Nachtrag (`supplementOpen`) und Zählern |
| `POST /api/v1/Accounting/Period/close` | `write`: abgelaufenen Monat schließen; `409` `PERIOD_OPEN_TASKS` bei offenen oder blockierten Aufgaben |
| `POST /api/v1/Accounting/ManualEntry` | `write`: Handbuchung, `mode` `CATEGORY` oder `ACCOUNTS`, Begründung, `idempotencyKey` |
| `POST /api/v1/Accounting/JournalEntry/{id}/reverse` | `write`: Handbuchung (oder gelöste Klärbuchung) per Gegenbuchung stornieren, Begründung Pflicht; Rechnungs-, Zahlungs- und Belegbuchungen liefern `409` `ORIGIN_NOT_REVERSIBLE` |
| `GET /api/v1/Accounting/Clarification` | `read`: Aufgaben zur Klärung mit festem Grundtext, Hinweis und möglichen Aktionen |
| `POST /api/v1/Accounting/PostingTask/retry`, `…/{id}/retry` | `write`: blockierte Aufgaben erneut versuchen (Ids oder Grundcode) |
| `POST /api/v1/Accounting/PostingTask/{id}/resolve` | `write`: von Hand auflösen (Zeilen, Begründung) |
| `POST /api/v1/Accounting/PostingTask/{id}/dismiss` | `write`: erledigen (Begründung Pflicht) |
| `POST /api/v1/Accounting/PostingTask/{id}/next-month` | `write`: im nächsten offenen Monat buchen (Grund `PERIOD_CLOSED`) |
| `GET`/`POST /api/v1/Accounting/PostingTask/{id}/ist-credit` | Vorschau mit Digest (`read`) und Bestätigung (`write`, `409` `PREVIEW_CHANGED` bei geänderter Vorschau) |
| `POST /api/v1/Accounting/AccountGap` | `admin`: fehlendes Konto nachtragen |

Beträge sind Integer-Cent. Das Journal ist unveränderlich; Korrekturen erscheinen als Gegenbuchung mit Verweis (`reversesEntryId`).

### Eingangsbelege kontieren, buchen, bezahlen

| Endpunkt | Zweck |
|---|---|
| `GET`/`PUT /api/v1/IncomingInvoice/{id}/allocation` | Kontierung lesen (mit Vorschlag, dessen Grund `suggestionReason`, üblichem Zahlweg `suggestedPaymentMethod` und Sperrgründen) bzw. ersetzen (1 bis 50 Zeilen: Kategorie, Netto, Steuerschlüssel); ein gebuchter Beleg liefert `409` `INCOMING_BOOKED` |
| `PUT /api/v1/IncomingInvoice/{id}/exchange-rate` | Kurs eines Belegs in Fremdwährung: `rate` (Fremdwährung je Euro, z. B. `"1.0840"`; weglassen = Vorschlag, `null` = entfernen). Danach stehen `header`, Kontierungsvorschlag und offener Betrag in Euro, das Original in `fx` |
| `POST /api/v1/IncomingInvoice/{id}/booking` | buchen: `mode` `OPEN` oder `PAID` (mit Geldkonto), Buchungsdatum; Summenabweichung `ALLOCATION_SUM_MISMATCH`, Fremdwährung ohne Kurs `CURRENCY_UNSUPPORTED` |
| `POST /api/v1/IncomingInvoice/{id}/booking/reverse` | Belegbuchung stornieren (Begründung Pflicht, `PAYMENTS_EXIST` bei aktiven Zahlungen) |
| `GET`/`POST /api/v1/IncomingInvoice/{id}/payment` | Zahlungen mit offenem Betrag und Skonto-Vorschlag lesen bzw. erfassen (Betrag, Skonto, Zahltag, Geldkonto, `idempotencyKey`); `OVERPAYMENT` bei Überzahlung. Beleg in Fremdwährung: mit `fxSettled: true` ist er vollständig bezahlt, der Unterschied (höchstens 20 %) wird als Kursdifferenz gebucht (`fxDifferenceCents`) |
| `POST /api/v1/IncomingInvoice/{id}/payment/{paymentId}/reverse` | Zahlung stornieren (Begründung Pflicht; `404`, wenn die Zahlung nicht zu Beleg und Firma gehört) |

### Bank, Regeln, fehlende Belege und Kassenbuch

Schreibende Aufrufe nur bei eingeschalteter Buchhaltung (sonst `409` `NOT_ENABLED`); `MissingReceipt` liefert ohne sie `enabled: false` und eine leere Liste. Lesen mit Scope `read`, Schreiben mit Scope `write`. Jeder `POST` und `PATCH` verlangt den Header `Idempotency-Key` (8 bis 100 Zeichen aus `A-Za-z0-9_.:-`); dieselbe Anfrage mit demselben Schlüssel liefert das bisherige Ergebnis (bei `POST` Header `Idempotent-Replayed`, bei `PATCH` nur das Feld `replayed`), andere Daten unter demselben Schlüssel `409`. Steht der Schlüssel zusätzlich im Rumpf, muss er gleich sein (sonst `400`). IBANs erscheinen nur maskiert, Verwendungszwecke nie. Fremde oder unbekannte Kennungen liefern `404`.

| Endpunkt | Zweck |
|---|---|
| `GET /api/v1/BankTransaction/{id}/accounting` | Zuordnungsstand: Rest, Geldkonto, Zuordnungen (auch zurückgenommene; `target` `RECORDED` mit `recordedKey` = mit einer schon eingetragenen Shop- oder Online-Zahlung verbunden), zulässige Ziele und Kategorien, Gegenumsatz-Vorschläge für Umbuchungen; liest nur |
| `POST /api/v1/BankTransaction/{id}/assign` | zuordnen: `assignments` (1 bis 20) mit `target` `INCOMING_PAYMENT` (`incomingInvoiceId`, `amountCents`, optional `skontoCents`), `INCOMING_PAID` (beide optional `fxSettled` für Belege in Fremdwährung), `CATEGORY` (`categoryKey`, `amountCents`, optional `taxCode`, `counterpartTransactionId`) oder `CASH` (`cashBookId`, `amountCents`), dazu `expectedAllocatedCents` (Pflicht); `409` bei Überzuordnung, paralleler Änderung oder `ALREADY_RECORDED` (die Zahlung hat ein Onlineshop oder Zahlungsanbieter schon eingetragen) |
| `POST /api/v1/BankTransaction/{id}/assign/{assignmentId}/undo` | Zuordnung per Gegenbuchung zurücknehmen (`reason` 10 bis 500 Zeichen); liegt der Monat im geschlossenen Zeitraum, wird das Datum der Gegenbuchung verschoben (`shifted`) |
| `POST /api/v1/BankTransaction/{id}/receipt` | Eingangsbeleg mit einer Kategorie-Zuordnung verknüpfen (`assignmentId`, `incomingInvoiceId`); Bruttobetrag muss übereinstimmen (`RECEIPT_AMOUNT_MISMATCH`), und der Beleg darf nicht weniger Umsatzsteuer ausweisen als gebucht (`RECEIPT_TAX_MISMATCH`) |
| `GET /api/v1/Accounting/MissingReceipt?limit&cursor` | Kategorie-Buchungen von Bank und Kasse mit Belegpflicht ohne Beleg, älteste zuerst, mit höchstens 3 Belegvorschlägen je Zeile (ein Hinweis, keine Sperre) |
| `POST /api/v1/Accounting/OwnReceipt` | Eigenbeleg für eine Ausgabe ohne Originalbeleg (`date`, `amountCents` brutto, `payee`, `reason`, optional `categoryKey`; ohne Steuerschlüssel, ein Eigenbeleg erzeugt nie Vorsteuer) mit Ersatzbeleg-PDF; optional sofort verknüpfen (`assignmentId` oder `cashEntryId`); `201` |
| `GET /api/v1/Accounting/BalanceCheck` | Saldo-Abgleich je Bankkonto: Auszugssaldo, Journalsaldo, Differenz, Beginn der Abweichung, offene Umsätze und Umbuchungen |
| `GET /api/v1/Accounting/MoneyAccount` | Geldkonten (Bank, Kasse) mit maskierter IBAN; IBANs aus Importen ohne Geldkonto |
| `GET`/`POST /api/v1/Accounting/BankRule` | Bankregeln lesen (`includeArchived`) bzw. anlegen (`name`, mindestens eine Bedingung aus `direction`, `accountIban`, `counterpartyIban`, `textContains`, `amountMinCents`, `amountMaxCents`, dazu `categoryKey`, optional `taxCode`, `priority` 1 bis 1000, `enabled`); `201` |
| `PATCH /api/v1/Accounting/BankRule/{id}` | Regel ändern (fehlendes Feld bleibt, `null` entfernt eine Bedingung) |
| `POST /api/v1/Accounting/BankRule/{id}/archive` | Regel archivieren |
| `GET /api/v1/Accounting/BankRuleHit?ruleId&transactionId&limit` | Trefferprotokoll (neueste zuerst, `limit` höchstens 200): `outcome` `SUGGESTED`, `AUTO_BOOKED`, `AUTO_SKIPPED` mit festem `reasonCode` |
| `GET`/`POST /api/v1/Accounting/CashBook` | Kassenbücher mit Bestand lesen bzw. anlegen (`name`, optional `accountNumber` eines vorhandenen Geldkontos, sonst das Kassenkonto der Buchungsregeln; ist keines gesetzt oder weicht es ab: `409` `CASH_ACCOUNT_MISMATCH`; es wird nie ein Konto angelegt); `201` |
| `GET`/`POST /api/v1/Accounting/CashBook/{id}/entries` | Monatsliste (`year`, `month`, Berliner Monat; Anfangs-/Endbestand, Bestand je Zeile, Tage mit negativem Tagesendbestand) bzw. Eintrag buchen (`date`, `direction` `IN`/`OUT`, `amountCents` brutto, `categoryKey` mit optional `taxCode`, oder statt beidem `parts` mit 2 bis 10 Teilen aus `categoryKey`, optional `taxCode`, `amountCents`, die zusammen `amountCents` ergeben; optional `receiptId`, `text`). Jede Zeile der Liste nennt ihre `parts`. `409` `CASH_NEGATIVE`, wenn der Bestand unter null fiele |
| `POST /api/v1/Accounting/CashBook/{id}/entries/{entryId}/reverse` | Eintrag per Gegeneintrag stornieren (`reason`) |
| `POST /api/v1/Accounting/CashBook/{id}/entries/{entryId}/receipt` | Beleg nachträglich mit einem Eintrag verknüpfen (`incomingInvoiceId`) |
| `POST /api/v1/Accounting/CashBook/{id}/archive` | Kassenbuch archivieren, nur bei Bestand 0 (sonst `409` `CASH_NOT_EMPTY`); fremde Kennung `404` |
| `POST /api/v1/Accounting/CashBook/{id}/count` | Kassensturz (`date`, `countedCents`, optional `note`); bei Differenz ist `differenceCategoryKey` Pflicht, die Differenz wird ohne Steuer gebucht; `409` `CASH_ACCOUNT_MISMATCH`, wenn das Kassenkonto der Buchungsregeln vom Konto des Kassenbuchs abweicht |

Autobuchung von Regeln und Zuordnung einer IBAN zu einem Geldkonto sind nur in der Oberfläche möglich; ein Feld `autoBook*` im Rumpf der Regel-Endpunkte wird mit `400` abgelehnt. `GET /api/v1/Accounting/Period` und `…/Period/close` nennen zusätzlich `openBankTransactions` und `missingReceipts`; `GET /api/v1/Accounting/Status` führt in der Zeitnähe `openBankTransactions`, `bankDays`, `cashNotCurrent` und `negativeCashDays`.

### Anlagen, Auswertungen und Wertabgabe

Vorerfassung, verbindlich ist die Buchführung der Kanzlei: jede Berichtsantwort trägt das Feld `disclaimer`. Alle Pfade außer `GET …/Report/Snapshot` verlangen eingeschaltete Buchhaltung (sonst `409` `NOT_ENABLED`). Lesen mit Scope `read`, Schreiben mit Scope `write`; jeder `POST` und `PATCH` verlangt den Header `Idempotency-Key` (8 bis 100 Zeichen aus `A-Za-z0-9_.:-`, sonst `400`), eine Wiederholung liefert das bisherige Ergebnis, derselbe Schlüssel mit anderem Inhalt `409` `IDEMPOTENCY_MISMATCH` bzw. `IDEMPOTENCY_CONFLICT`. Beträge sind Integer-Cent, Tage `JJJJ-MM-TT` (Berliner Tag). Nur in der Oberfläche gibt es: Meldung als übermittelt markieren, USt-Einstellungen je Jahr, ZM-Zeitraum und „Neue Standardkonten übernehmen“ (nicht vorhandene Methoden liefern `405`).

| Endpunkt | Zweck |
|---|---|
| `GET /api/v1/Accounting/Report/Euer?year&formYear` | Einnahmenüberschussrechnung: Zeilen der Anlage EÜR mit Aufriss je Buchung, Summen, Klärposten, Hinweise, `complete`, `valuesSha256`; ohne `formYear` gilt das Berichtsjahr, für 2027 der Vordruck 2026 (Hinweis `FORM_YEAR_PENDING`, solange der Vordruck 2027 nicht veröffentlicht ist); ohne Tabelle des Formularjahrs Werte je Schlüssel (Code `FORM_YEAR_MISSING` als Hinweis) |
| `GET /api/v1/Accounting/Report/VatReturn?year&period&formYear` | Werte der Umsatzsteuer-Voranmeldung (`period` `01` bis `12` oder `Q1` bis `Q4`): Kennzahlen, Zeilen mit Formularwert in vollen Euro und Cent, Steuer, Fälligkeit, Hinweise (`FORM_UNVERIFIED` für 2027: Zeilen noch nicht am Vordruck geprüft, `ROUNDING_UNVERIFIED`, `IST_TIMING_UNRESOLVED`, `KU_NOT_REPORTED`, …) |
| `GET /api/v1/Accounting/Report/SpecialPrepayment?year&formYear` | Sondervorauszahlung: anzumelden?, festgesetzter Wert, Vorschlag (ein Elftel), Fälligkeit |
| `GET /api/v1/Accounting/Report/Zm?year&period` | ZM-Werte je USt-IdNr. und Art (`L`, `S`) in vollen Euro, Klärposten (`ZM_VAT_ID_MISSING`), Warnungen (`ZM_MONTHLY_REQUIRED`), Hinweise je Rechnung |
| `GET /api/v1/Accounting/Report/Zm/csv?year&period` | die Importdatei für das Portal (`text/csv`, UTF-8 ohne BOM, Dateiname `zm-<Jahr>-<Zeitraum>.csv`); mit Klärposten `400`; vor dem Ende des Meldezeitraums und für Kleinunternehmer `409` |
| `GET /api/v1/Accounting/Report/Summary?year&formYear` | Kurzauswertung: Einnahmen und Ausgaben je Kategorie und Monat, Summe, Vorjahr (keine BWA); `header.formNote` nennt einen noch nicht veröffentlichten Vordruck |
| `GET /api/v1/Accounting/Report/Bwa?year&period` | BWA für Monat (`01` bis `12`), Quartal (`Q1` bis `Q4`) oder Jahr (`YEAR`, Standard): Zeilen mit Betrag, Anteil in Zehntel Prozent (`shareTenths`), Vorjahr und Abweichung für den Zeitraum und seit Jahresbeginn, Konten je Zeile, `monthly`; nach Rechnungsdatum, anders als die EÜR |
| `GET /api/v1/Accounting/Report/Guv?year&period` | Gewinn- und Verlustrechnung nach § 275 Abs. 2 HGB mit Vorjahr und Konten; Erträge positiv, Aufwendungen negativ; Entwurf, kein Jahresabschluss |
| `GET /api/v1/Accounting/Report/AccountSheet?account&year&period&offset&limit` | Kontenblatt: Buchungen eines Kontos mit laufendem Saldo (Soll positiv), Anfangs- und Endstand, Gegenkonten, Beleg; `limit` bis 1000 (Standard 200), `total` zählt alle Zeilen; unbekanntes Konto `ACCOUNT_UNKNOWN` |
| `GET /api/v1/Accounting/Report/Snapshot?kind&year&periodKey` | als übermittelt markierte Meldungen (`kind` `USTVA`, `ZM`, `EUER`, `SVZ`) mit festgehaltenen Werten und Berichtigungskette; nur lesen |
| `GET /api/v1/Accounting/Report/Deviation?kind&year&periodKey&formYear` | Abweichung der Neuberechnung von der letzten Meldung je Kennzahl, Zeile oder USt-IdNr. („berichtigte Meldung nötig“) |
| `GET`/`POST /api/v1/Accounting/Report/TenDay` | Vorschläge der 10-Tage-Regel eines Jahres (`year`) bzw. Entscheidung je Geldbuchung (`journalEntryId`, `targetYear`, `dueDate`, `decision` `CONFIRMED` oder `REVOKED`) |
| `GET`/`POST /api/v1/Accounting/FixedAsset` | Anlagegüter lesen bzw. anlegen (`source` `LINE` mit `acquisitionLineId`, `MANUAL` oder `OPENING` mit Konto, Betrag, Datum, Restbuchwert; `method` `LINEAR`, `GWG`, `POOL`); `201`; Grenzen und Konflikte als `409` (`ASSET_LIMIT`, `POOL_ELECTION_CONFLICT`, `ASSET_LINE_TAKEN`, `ASSET_ACCOUNT_MISSING`) |
| `GET`/`PATCH /api/v1/Accounting/FixedAsset/{id}` | ein Anlagegut mit Plan je Jahr und Ereignissen; ändern nur `name`, `inventoryNo`, `note` (Betrag, Datum und Methode lehnt die Schnittstelle mit `400` ab) |
| `POST /api/v1/Accounting/FixedAsset/{id}/dispose` | Abgang (`date`, `kind` `SALE` oder `SCRAP`, `reason`) mit zeitanteiliger AfA und Restbuchwert |
| `POST /api/v1/Accounting/FixedAsset/{id}/cancel` | Anlagegut stornieren (`reason`), nur ohne aktive AfA (`409` `DEPRECIATION_EXISTS`) |
| `GET /api/v1/Accounting/Depreciation/preview?year` | AfA-Vorschau: je Gut Betrag, Konten, Auslassungsgrund (`reason`), `previewHash`, `blockers`; `credits` nennt Gutschriften des Lieferanten auf Anlagekonten (nur Hinweis) |
| `POST /api/v1/Accounting/Depreciation/run` | AfA des Jahres buchen (`year`, `previewHash`); `409` `PREVIEW_CHANGED`, wenn sich die Vorschau geändert hat; je Gut und Jahr genau eine Buchung, nach später gebuchtem Skonto je Lauf eine weitere über den Unterschied (auch negativ) |
| `POST /api/v1/Accounting/Depreciation/{eventId}/reverse` | AfA eines Guts und Jahres per Gegenbuchung stornieren (`year`, `reason`), nur bei offenem Dezember |
| `GET /api/v1/Accounting/AssetRegister?year&formYear` | Anlagenverzeichnis des Jahres mit den Werten der Anlage AVEÜR und dem Verzeichnis der geringwertigen Güter |
| `GET /api/v1/Accounting/AssetCandidate` | Buchungszeilen von Anlagekäufen ohne Anlagegut |
| `POST /api/v1/Accounting/Withdrawal` | unentgeltliche Wertabgabe buchen (`categoryKey`, `date`, `netCents`, `reason`); die Steuer wird sofort fällig, bei Kleinunternehmern (§ 19 UStG) entsteht keine Umsatzsteuer; `409` `WITHDRAWAL_CATEGORY` bei einer anderen Kategorie |

Fremde oder unbekannte Kennungen liefern `404`. `GET /api/v1/Accounting/Period` nennt zusätzlich `assetCandidates` (Anlagekäufe ohne Anlagegut je Monat, ein Hinweis, keine Sperre).

## Lagerbestand

`Product` trägt `trackStock` (Bestand führen), `gtin`, `minStockMilli`, `defaultLocationId` und nur lesend `stockMilli` (Bestand in 1/1000 Einheit, `null` ohne Bestandsführung). Das Festschreiben einer Rechnung bucht den Abgang für Positionen mit `productId`, ein Storno die Rückgabe.

`POST /api/v1/Product/{id}/stock` (Scope `write`) bucht von Hand:

```json
{ "type": "RECEIPT", "quantityMilli": 50000, "note": "Lieferung", "requestKey": "lieferung-2026-0815" }
```

`type`: `RECEIPT` (Zugang), `ISSUE` (Abgang), `COUNT` (gezählter Bestand) oder `TRANSFER` (Umlagerung, zusätzlich `toLocationId`). `locationId` fehlt = Lagerort des Artikels, `null` = ohne Ort. Derselbe `requestKey` bucht nur einmal; die Antwort nennt `totalMilli`, `locationMilli` und `booked`. Lagerorte und Etiketten gibt es nur in der Oberfläche.

## Eigene Aufgaben (`Task`)

| Aufruf | Zweck |
|---|---|
| `GET /api/v1/Task` (Scope `read`) | Liste. Query `status` (`open` Standard, `done`, `all`), `dueTo` (`JJJJ-MM-TT`), `linkType`, `linkId`, `limit` (1 bis 200, Standard 50), `offset` |
| `POST /api/v1/Task` (Scope `write`) | Anlegen: `title` (Pflicht), optional `note`, `dueOn` (`JJJJ-MM-TT`), `repeat` (`MONTHLY`, `QUARTERLY`, `YEARLY`; braucht `dueOn`), `linkType` (`CUSTOMER`, `INVOICE`, `QUOTE`, `RECEIPT`) mit `linkId` |
| `GET`, `PATCH`, `DELETE /api/v1/Task/{id}` | Lesen, ändern (weggelassen = unverändert, `null` leert), löschen |
| `POST /api/v1/Task/{id}/complete` (Scope `write`) | Erledigen; bei `repeat` entsteht die nächste Aufgabe. Schon erledigt: unverändert |
| `POST /api/v1/Task/{id}/reopen` (Scope `write`) | Wieder öffnen; die nächste Aufgabe verschwindet, wenn sie offen und unverändert ist |

## Projekte und Zeiten (`Project`, `TimeEntry`)

Dauern in Minuten, Beträge netto in Cent, Tage als `JJJJ-MM-TT`, Uhrzeiten als `HH:MM`.

| Aufruf | Zweck |
|---|---|
| `GET /api/v1/Project` (Scope `read`) | Liste mit Kennzahlen (`figures`: Stunden, Umsatz, Kosten, Ergebnis, Budgetverbrauch). Umsatz, Kosten, Ergebnis und Euro-Budget sind `null`, wenn der Schlüssel auf Bereiche begrenzt ist und `RECHNUNGEN` oder `BELEGE` fehlt. Query `q`, `status` (`ALL` Standard, `ACTIVE`, `PAUSED`, `DONE`), `customerId`, `limit`, `offset` |
| `POST /api/v1/Project` (Scope `write`) | Anlegen: `name` (Pflicht), optional `number`, `customerId`, `color`, `status`, `startOn`, `endOn`, `budgetMinutes`, `budgetCents`, `rateCents`, `note` |
| `GET`, `PATCH`, `DELETE /api/v1/Project/{id}` | Lesen, ändern (weggelassen = unverändert, `null` leert), löschen (nur unbenutzt, sonst `409`; dann `status: "DONE"` setzen) |
| `GET /api/v1/TimeEntry` (Scope `read`) | Zeiten, neueste zuerst. Query `projectId` (`none` = ohne Projekt), `customerId`, `person`, `state` (`open`, `draft`, `billed`, `free`), `from`, `to`, `limit`, `offset` |
| `POST /api/v1/TimeEntry` (Scope `write`) | Eintragen: `day`, `activity`, `projectId` oder `customerId`, dazu `minutes` oder `startTime` und `endTime`; optional `rateCents`, `billable`, `person` |
| `GET`, `PATCH`, `DELETE /api/v1/TimeEntry/{id}` | Lesen, ändern, löschen. Auf einer Rechnung nicht mehr änderbar |
| `GET /api/v1/TimeEntry/timer` (Scope `read`) | Laufende Uhr oder `null` |
| `POST /api/v1/TimeEntry/timer/start` (Scope `write`) | Uhr starten: `activity`, `projectId` oder `customerId`, optional `rateCents`. Sie erscheint auch oben im Programm |
| `POST /api/v1/TimeEntry/timer/stop` (Scope `write`) | Uhr anhalten; antwortet mit der eingetragenen Zeit |
| `POST /api/v1/TimeEntry/bill` (Scope `write`) | Offene Zeiten auf einen Rechnungsentwurf setzen: `customerId`, optional `projectId`, `to`, `grouping` (`ENTRY` Standard, `ACTIVITY`, `DAY`, `TOTAL`), `attachReport` (Stundennachweis als PDF anhängen) |

**Person:** Zeiten gehören einem Benutzer. Gibt es nur einen, der Zeiten erfassen kann, braucht es keine Angabe; sonst `person` mit Id oder E-Mail-Adresse. Ohne `rateCents` gilt der Satz des Projekts, sonst der zuletzt beim Kunden benutzte.

**Projekt am Beleg:** `projectId` an `Invoice`, `Quote`, `OrderConfirmation`, `IncomingInvoice` und `Task`. Ein `PATCH` nur mit `projectId` geht bei Rechnung, Angebot und Auftragsbestätigung auch nach dem Festschreiben oder Versand, weil die Angabe rein intern ist. Unbekannt ergibt `404`, abgeschlossen `409`.

## Einnahmen ohne eigene Rechnung

Rechnungen anderer Programme und sonstige Einnahmen. Der eigene Nummernkreis bleibt unberührt. Beträge in Integer-Cent, nur Euro.

| Endpunkt | Zweck |
|---|---|
| `GET /api/v1/Income` | Liste mit Filter und Suche, seitenweise |
| `POST /api/v1/Income` | Einnahme ohne Datei als Entwurf erfassen (`kind`, `taxScheme`, `lines` je Steuersatz, `number`, `issueDate`, `customerId`, …); `201` |
| `POST /api/v1/Income/upload` | Datei als Base64 (`contentBase64`, `fileName`, höchstens 15 MB) ablegen und auslesen; dieselbe Datei liefert `409` `ALREADY_RECEIVED` mit `details.incomeId` |
| `GET`/`PUT /api/v1/Income/{id}` | lesen (mit Zahlungen, offenem Betrag und möglichen Dubletten) bzw. Entwurf ersetzen (fehlende Felder werden geleert) |
| `POST /api/v1/Income/{id}/confirm` | prüfen und buchen; bei einer möglichen Dublette nur mit `acknowledgeDuplicate: true` |
| `POST /api/v1/Income/{id}/reopen` | Buchung aufheben (`reason`), nur ohne Zahlungen und Korrekturen |
| `POST /api/v1/Income/{id}/discard` | Entwurf verwerfen oder zurückholen (`discarded`) |
| `POST /api/v1/Income/{id}/payment` | Zahlungseingang (`amountCents`, `skontoCents`, `paidAt`, `method`); Header `Idempotency-Key` ist Pflicht |
| `POST /api/v1/Income/{id}/payment/{paymentId}/reverse` | Zahlung zurücknehmen (`reason`); Header `Idempotency-Key` ist Pflicht |
| `GET /api/v1/Income/{id}/file` | Originaldatei |

Der genaue Grund eines Fehlers steht in `error.reason`, das Feld in `error.details.field`. Lesen mit Scope `read`, alles andere mit `write`.

## Onlineshops

Nur lesend (Scope `read`). Verbinden, Einstellen, Abrufen und Entscheiden gibt es nur in der Oberfläche unter `/shops`. Zugangsdaten werden nie ausgegeben. Beträge in Integer-Cent.

| Endpunkt | Zweck |
|---|---|
| `GET /api/v1/Shop` | Verbundene Shops (`provider`: `WOOCOMMERCE`, `SHOPIFY`, `SHOPWARE`, `AMAZON`) mit Einstellungen und Stand des letzten Abrufs |
| `GET /api/v1/Shop/{id}` | zusätzlich `runs` (die letzten 10 Abrufe, Fehler im Klartext) und `fees` (Gebühren laut Shop je Monat und Zahlungsart; nicht gebucht) |
| `GET /api/v1/ShopOrder` | Bestellungen, neueste zuerst. Query `status` (`all` Standard, `review`, `open`, `done`, `ignored`), `shopId`, `q` (Bestellnummer, Käufer, Kennung der Zahlung, Betrag), `limit` (höchstens 100), `offset` |
| `GET /api/v1/ShopOrder/{id}` | Bestellung mit `state`, `problem` (`code`, `message`), `invoice` oder `income`, Zahlungsart, `transactionId` und `refunds` |

`state`: `WAITING` (wartet im Shop auf die Zahlung), `OPEN` (wird verarbeitet), `REVIEW` (bitte prüfen), `DONE` (Beleg angelegt), `IGNORED` (nicht übernommen), `FAILED` (Fehler). `needsUser` ist auch dann `true`, wenn nur eine Erstattung wartet.

## Fehlende Endpunkte / Grenzen (siehe auch [LIMITATIONEN.md](LIMITATIONEN.md))

- Die meisten Aktions-Endpunkte (`/finalize`, `/cancel`, `/credit`, `/convert`,
  `/status`, `/duplicate`, …) liefern die **vollständige, aktualisierte Ressource**
  (nicht nur ein Teilobjekt) — Ausnahmen mit einem kleinen, expliziten
  Antwortobjekt: `/send` (`{emailLogId, status}`; ohne `standardAttachments` geht
  das PDF mit, `[]` heißt bewusst ohne), `/payment`
  (`{payment, invoice}` — `payment` ist trotz des Feldnamens die aktualisierte
  Rechnung, siehe `/api/docs`), `/dunning` (`{dunning}`), `/share-link`
  (`{url, token?, expiresAt}`). Datei-Endpunkte (`/pdf`, `/xrechnung`,
  `/zugferd`) bleiben binär.
- `DeliveryNote`: `PATCH /api/v1/DeliveryNote/{id}` ändert nur Entwürfe (Status `DRAFT`, anzulegen mit `draft: true` beim `POST`); `deliveryDate`/`shippingDate` lassen sich mit `null` leeren, ein erstellter Lieferschein liefert 409, ein Body ohne Änderung (z. B. `{}`) 400. Statusänderungen laufen über `POST .../status`.
- `Layout` selbst ist nur lesbar (`GET`, feste Liste, keine DB-Tabelle) —
  eine Beleg-individuelle Layout-Überschreibung setzt sich stattdessen über `PATCH
  /api/v1/{Invoice,Quote,DeliveryNote}/{id}/print-options` (siehe oben).
- Multi-Tenant-Rollen gibt es nicht — ein API-Schlüssel gehört zu genau einer
  Organisation, „Berechtigungen" bedeuten hier Scopes und Bereiche des Schlüssels.
- `POST /api/pdf/preview` (Beleg-Editor) ist **keine** `/api/v1`-Ressource:
  eine Session-Route (Browser-Login, kein Bearer-Token) zum Rendern eines
  ungespeicherten Editor-Entwurfs (`{kind, payload, layoutId?, draftId?}`, höchstens
  1 MB und 500 Positionen; `draftId` = eigener Entwurf, der bearbeitet wird) — ohne
  Nummernkreis/`ChangeLog`/DB-Schreibzugriff, Belegnummer „ENTWURF", Wasserzeichen
  „VORSCHAU". Für einen bereits gespeicherten Beleg liefert stattdessen `GET
  /api/v1/Invoice/{id}/pdf` (Scope `read`) das PDF; `Quote`/`DeliveryNote` haben
  keinen `/pdf`-Endpunkt unter `/api/v1` (nur die Session-Routen
  `/api/documents/[id]/pdf` bzw. `/api/delivery-notes/[id]/pdf`).
