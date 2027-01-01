# Mitmachen bei OpenInvoice Germany

Danke, dass du beitragen willst! Ziel des Projekts: rechtssichere Rechnungsstellung für Deutschland **kostenlos und frei** halten.

## Entwicklungs-Setup

```bash
npm install
cp .env.example .env
npm run db:migrate
npm run db:demo      # Musterfirma mit einem Jahr Daten; kleiner: npm run db:seed
npm run dev
```

`db:demo` braucht eine leere Datenbank und legt alles über die echten Domain-Services an. So siehst du deine Änderung sofort mit gefüllten Seiten. Mit `DEMO_TODAY=JJJJ-MM-TT` bestimmst du, an welchem Tag das Musterjahr endet.

Schemaänderungen betreffen **beide** Schemadateien. `prisma/schema.postgres.prisma`
unterscheidet sich von `prisma/schema.prisma` nur in der Provider-Zeile und wird
abgeleitet:

```bash
sed 's/provider = "sqlite"/provider = "postgresql"/' prisma/schema.prisma \
  > prisma/schema.postgres.prisma
```

Danach je eine Migration pro Provider erzeugen. Für SQLite genügt:

```bash
npm run db:migrate -- --name <beschreibung>
```

Für PostgreSQL braucht es eine vom Host erreichbare Datenbank. Der `db`-Service in
`docker-compose.yml` veröffentlicht bewusst keinen Port (er läuft mit
`POSTGRES_HOST_AUTH_METHOD: trust`), deshalb dafür einen Wegwerf-Container nutzen:

```bash
docker run -d --name oig-migrate \
  -e POSTGRES_USER=oig -e POSTGRES_PASSWORD=test -e POSTGRES_DB=openinvoice \
  -p 55432:5432 postgres:16-alpine
export DATABASE_URL="postgresql://oig:test@localhost:55432/openinvoice?schema=public"
npx prisma migrate deploy --config prisma.postgres.config.ts   # Baseline anwenden
npm run db:migrate:pg -- --name <beschreibung>
docker rm -f oig-migrate
```

`migrate dev` erzeugt am Ende den Prisma-Client neu. Weil beide Schemadateien in
denselben Pfad (`src/generated/prisma`) generieren, ruft `db:migrate:pg` über
`scripts/migrate-postgres.sh` anschließend `prisma generate` auf und stellt den
SQLite-Client wieder her — sonst schlagen danach `npm test` und `npm run dev` mit
einem irreführenden Protokollfehler fehl.

Der CI-Job `schema-drift` schlägt fehl, wenn die beiden Dateien auseinanderlaufen.

### Manipulationsschutz der Datenbank

Festgeschriebene Daten sind auch in der Datenbank selbst gesperrt. Die Regeln stehen für
beide Provider in `src/lib/db-guards/spec.ts`; eingerichtet werden sie beim Programmstart.

- **Neue Tabelle mit Nachweisen** (nur anfügen, nie ändern): in `spec.ts` eintragen.
- **Migration, die eine geschützte Tabelle umbaut oder deren Bestand ändert** (`UPDATE`, `DELETE`,
  bei SQLite auch jeder Neuaufbau einer Tabelle): mit dem Kopf aus
  `npm run db:guards -- kopf <Tabellen>` beginnen. Er schaltet die Sperren dieser Tabellen aus,
  der nächste Programmstart richtet sie wieder ein. `test/unit/db-guard-migrations.test.ts`
  schlägt fehl, wenn der Kopf fehlt. Neue Spalten brauchen ihn nicht.
- **Neue Spalte an einer geschützten Tabelle**: Sie ist nach dem Festschreiben gesperrt. Soll sie
  änderbar bleiben, in `spec.ts` unter `free` nennen.
- `npm run db:guards -- status` zeigt, ob alle Sperren aktiv sind.
- Tests laufen mit denselben Sperren. Schreibt eine Testdatei selbst in die Datenbank, sind sie
  kurz aus; Programmcode unter `src/` muss sie einhalten. `TEST_DB_GUARDS=0` schaltet sie ab.

## Vor jedem Pull Request

```bash
npm run typecheck   # tsc --noEmit
npm run lint
npm test            # alle Tests müssen grün sein
npm run build       # Production-Build muss durchlaufen
```

## Konventionen

- **TypeScript strict**, kein `any` (nutze `unknown` + Narrowing).
- **Zod an jedem Boundary** (API-Routes, Formulare). DB-„Enums" sind Strings + Zod.
- **Geld als Integer-Cent**, **Mengen als Integer-Milliunits** — keine Floats für Beträge.
- **Prisma** immer mit `select`/`include` (kein N+1). Festgeschriebene Rechnungen niemals direkt mutieren — nur über die Domain-Services (`finalize`, `cancel`, `recordPayment`).
- Domain-Logik in `src/domain/` bleibt **rein und testbar**; alles mit DB-/Framework-Bezug klar getrennt.
- **Rechte einstufen**: neue Server Actions in `src/lib/auth/access-actions.ts`, neue Seiten und Routen in `src/lib/auth/access-routes.ts` eintragen (`read`, `work`, `owner` …). Ohne Eintrag darf nur der Inhaber, und `test/unit/access-coverage.test.ts` schlägt fehl.
- Dateien kebab-case, Komponenten PascalCase, Konstanten UPPER_SNAKE_CASE.

## Oberfläche

- Farben, Radien, Schatten und Schriften sind Design-Tokens im `@theme`-Block von `src/app/globals.css` (`paper`, `sheet`, `ink`, `pen`, `stamp`, `seal`, `ledger` …). Komponenten nutzen die Token-Klassen (`bg-sheet`, `text-ink-soft` …), keine festen Farben.
- Jede Seite muss hell, dunkel und bei 390 px Breite funktionieren. Listen werden am Handy zu Karten, der Tastaturfokus bleibt sichtbar.
- Schriften (Figtree, IBM Plex Mono) liegen über `@fontsource` bei. Es geht keine Anfrage an fremde Dienste.
- Texte in einfachem Deutsch und in der Du-Form, Fachwörter nur, wenn es sie auf dem Formular auch gibt.

## Dokumentation und Bilder

- Neue Funktionen kommen in [docs/FUNKTIONEN.md](docs/FUNKTIONEN.md) **und** [docs/FEATURES.md](docs/FEATURES.md), Einschränkungen in [docs/LIMITATIONEN.md](docs/LIMITATIONEN.md). Die READMEs bleiben kurz.
- Die Bilder in `docs/screenshots/` zeigen die Musterfirma aus `npm run db:demo` bei 1440 × 900. Nimm nie echte Daten auf.

## Rechtliche Änderungen

Korrekturen an Pflichtangaben, Fristen, Steuerlogik etc. **immer mit Quelle** (Norm, BMF-Schreiben, KoSIT-Spezifikation) und als Update an **[COMPLIANCE.md](COMPLIANCE.md)**. Bitte markiere Unsicheres als `[ungesichert]`. Dies ist keine Steuerberatung — wir bilden geltendes Recht nach bestem Wissen ab.

## Developer Certificate of Origin (DCO)

Bitte signiere deine Commits (`git commit -s`). Damit bestätigst du das [DCO](https://developercertificate.org/): Du hast das Recht, den Beitrag einzureichen, und reichst ihn unter der Projektlizenz ein. Das DCO überträgt kein Copyright — dein Beitrag bleibt deiner und steht wie das übrige Projekt unter AGPL-3.0.

## Größere Beiträge

Ein ganzes Feature oder ein umgebauter Fork ist willkommen, aber bitte nicht als ein einziger Monster-PR. Schneide ihn in thematische PRs, die einzeln lauffähig und einzeln sinnvoll sind (z. B. „E-Mail-Versand", „Belegfluss", „REST-API"). Jeder PR gegen den aktuellen `main`, mit Tests für neue Logik und den vier Gates von oben.

Am besten vorher kurz ein Issue aufmachen und den geplanten Schnitt beschreiben — dann klären wir Reihenfolge und Überschneidungen, bevor du Arbeit in etwas steckst, das so nicht passt.

Bei rechtsnahen Änderungen (Pflichtangaben, Steuerlogik, Nummernkreis, Festschreibung, Hash-Chain) rechne mit einer gründlicheren Runde. Das ist die Stelle, an der ein Fehler beim Nutzer teuer wird.

Reviews können ein paar Tage dauern. Wenn du nach einer Woche nichts gehört hast, ping einfach im PR.

## Tests

- Reine Logik (Money, Steuer, Nummernformat, Hash-Chain, Pflichtangaben): Unit-Tests in `test/unit/`.
- DB-/GoBD-Verhalten (Nummernkreis, Unveränderbarkeit, Storno): Integrationstests in `test/integration/` (eigene SQLite-`test.db`).
- Neue rechtliche Regeln bitte mit einem Test absichern.
