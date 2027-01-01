# Installation and operation

[README](../README.md) · [Deutsch](INSTALLATION.md) · [User guide (German)](ANLEITUNG.md) · [Backup and restore test (German)](BETRIEB-VORLAGE.md)

## Quick start (solo / SQLite — no server needed)

Requirements: **Node.js ≥ 22.22.2** and npm; `unzip` only for `npm run validate:erechnung`.

```bash
git clone https://github.com/c-sakel/open-invoice-germany.git
cd open-invoice-germany
npm install
cp .env.example .env            # DATABASE_URL="file:./dev.db" is the default
npm run db:migrate              # create the schema
npm run db:seed                 # optional: a small sample company
# or: npm run db:demo           # optional: a full year of sample data (about a minute)
npm run dev                     # http://localhost:3000
```

The SQLite file lives at `prisma/dev.db` and belongs to you alone. On first start you create your admin account under **`/setup`** (after `npm run db:seed` or `npm run db:demo` there is a demo login `admin@example.com` / `demo1234` — please change it). For **production**: set `AUTH_SECRET` in `.env` (`openssl rand -base64 32`) and run behind HTTPS.

**Native production run without Docker** (`npm run build && npm start`): `AUTH_SECRET` is mandatory — the app refuses to sign sessions without it. Behind a TLS reverse proxy, forward `X-Forwarded-Proto` (the session cookie is only marked `Secure` for HTTPS; plain HTTP in a LAN works too). If your proxy cannot send that header, set `SESSION_COOKIE_SECURE=true`.

**In the app:** `Settings` (create company) → `Customers` → `New invoice` → add line items → **Finalise** (assigns the number, makes it GoBD-immutable) → **PDF** and **XRechnung** export. Full step-by-step guide: **[docs/ANLEITUNG.md](ANLEITUNG.md)** (German).

## With Docker (PostgreSQL)

From version 1.0.1 on, every release publishes a ready-made image for `linux/amd64` and `linux/arm64`: **`ghcr.io/c-sakel/open-invoice-germany`** (e.g. tags `1.1.0`, `1.1`, `1`, `latest`).

```bash
# .env next to docker-compose.yml (never commit it):
#   POSTGRES_PASSWORD=<openssl rand -hex 24>
#   AUTH_SECRET=<openssl rand -hex 32>
docker compose up -d            # pulls the image; add --build to build from this checkout
```

Then open `http://localhost:3000` and create your account under `/setup`. The app only listens on `127.0.0.1` — put a TLS reverse proxy in front for outside access. `OIG_VERSION` in `.env` pins a version (default `1`, i.e. the latest 1.x).

The image is built from the Next.js standalone output and contains only what the server needs at runtime — no screenshots, docs, tests or dev dependencies (the build context is an allowlist in `.dockerignore`). It runs as the unprivileged user `node` (UID 1000) with `tini` as init — program files belong to root, only the data directories are writable; the compose file additionally drops all Linux capabilities. Migrations run on every start (`prisma migrate deploy`).

Two named volumes hold the data next to `oig-db`: `oig-attachments` (document attachments, `ATTACHMENTS_DIR`) and `oig-archive` (write-once document archive, `ARCHIVE_DIR`). Back up all three. In addition, S3 storage with a deletion lock can be connected under `Einstellungen → Prüfung → Zweites Archiv`; it does not replace the backup. For storage in your own network: `S3_ARCHIVE_ALLOW_PRIVATE=1`.

**Upgrading from an image before 1.0.1** (it ran as root): the volumes still belong to root, and the container refuses to start with a hint. Change the owner once:

```bash
docker compose run --rm --user root --cap-add CHOWN --cap-add DAC_READ_SEARCH \
  --entrypoint chown app -R node:node /app/data
```

`docker-compose.yml` starts the app + PostgreSQL. XRechnung and ZUGFeRD are generated inside the app, no extra service needed. The Postgres schema lives in `prisma/schema.postgres.prisma` (model-identical, only a different datasource).

## Sending emails

SMTP only — no built-in Resend/SES integration (see [docs/ARCHITEKTUR.md](ARCHITEKTUR.md)). Steps:

1. Go to **Einstellungen → E-Mail-Versand** and enter your SMTP host, port, security mode, credentials, and sender address.
2. `AUTH_SECRET` (see `.env.example`) also serves as the encryption key for the stored SMTP password — set it before configuring mail, and re-enter the password if you ever rotate `AUTH_SECRET`.
3. Click **Testmail senden** to verify the configuration before using it on real documents.
4. Under **Einstellungen → Vorlagen**, adjust the built-in email templates (subject/body/signature) per document type, or add your own; placeholders like `{{document.number}}` are listed in the editor.
5. Optionally switch on the HTML version under **Einstellungen → E-Mail**; it is sent alongside the plain text. Undeliverable mail is recognised from delivery reports in the connected invoice mailbox. Limitations: [LIMITATIONEN.md](LIMITATIONEN.md).

## E-invoice validation

```bash
npm run validate:erechnung      # official Schematron rules, no Java
```

Validates the generated XRechnung against the **official Schematron rules** in pure Node via SaxonJS:
- **EN-16931 UBL Schematron** (ConnectingEurope) and
- **XRechnung CIUS / BR-DE** (official KoSIT config 3.0.2; requires `unzip`).

This is essentially the same Schematron check as the **[KoSIT validator](https://github.com/itplr-kosit/validator)** for local checks without Java. In CI the KoSIT validator is the **hard gate** for the same samples (including the XSD check). Fast core rules are part of `npm test`.

### Checking incoming invoices

The Docker image contains the KoSIT validator 1.6.3 (Apache-2.0, includes Saxon-HE under MPL 2.0) with the XRechnung configuration 3.0.2 (Apache-2.0) and the EN 16931 rules (EUPL-1.2, compatible with AGPL-3.0), run as a separate process with a trimmed OpenJDK 21 runtime (GPL-2.0 with Classpath Exception). The artefacts are downloaded at build time with fixed SHA-256 sums (`scripts/fetch-einvoice-validator.sh`, pins in `assets/einvoice-validation/pins.env`); licence texts and sources are listed in [assets/einvoice-validation/LICENSES/README.txt](../assets/einvoice-validation/LICENSES/README.txt) and shipped in the image under `/opt/validator/LICENSES`. For a local run without Docker call the script once and set `EINVOICE_JAVA` (Java 17 or newer). `INCOMING_VALIDATION=off` disables the check.

The account retrieval uses the FinTS library `lib-fints` (LGPL-2.1-or-later), shipped as an unmodified npm package that can be replaced in `node_modules`; this is compatible with the AGPL-3.0 of this software. The bank directory (`src/domain/bank-directory/banks.json`) comes from hbci4java (LGPL-2.1-or-later); origin and licence text are next to it.

## Migrating very old databases

Only needed if the database was created with `prisma db push`. If you used the ready-made image or `npm run db:migrate`, skip this section.

**Upgrading an existing instance.** If the database was created with an older
version using `prisma db push`, it has no migration history. The container will
refuse to start and print the one command needed. Take a backup first.

**Do not run `migrate resolve` blindly.** The `0_init` baseline reflects the
current schema, including `RecurringInvoice`, `RecurringInvoiceLine` and
`Invoice.recurringInvoiceId`. An older instance may predate these tables. If you
mark the baseline as applied without checking, Prisma believes the schema is
complete and later queries fail with `column ... does not exist`. Verify first:

```bash
docker compose run --rm app \
  npx prisma migrate diff --from-url "$DATABASE_URL" \
    --to-schema-datamodel prisma/schema.postgres.prisma --script
```

**Important:** `--to-schema-datamodel` compares against the current model
(head), not against the `0_init` baseline. The baseline reference is
`prisma/migrations-postgres/0_init/migration.sql` only. The diff can therefore
also show tables or columns that were only introduced by a **later** migration
under `prisma/migrations-postgres/` (e.g. the snapshot columns) — those
must **not** be applied by hand; `migrate deploy` applies them automatically
after the `resolve` step. To tell which migration introduces a given column,
run `grep -l "<column name>" prisma/migrations-postgres/*/migration.sql`: if it
only appears in `0_init`, it belongs to the baseline; if it (also) appears in a
later migration, it came from there and must not be created by hand.

- **Empty output** (only the comment "This is an empty migration"): the database
  already matches the baseline. `migrate resolve --applied 0_init` below is safe.
- **Output contains only `CREATE TABLE` / `ALTER TABLE ... ADD COLUMN` /
  `CREATE INDEX` / `ALTER TABLE … ADD CONSTRAINT` (foreign keys)**: apply only
  the statements that belong to `0_init` (see the `grep` rule above); leave out
  statements for columns/tables that come from later migrations. Review the
  remaining SQL, apply it with `docker compose run --rm app npx prisma db
  execute --url "$DATABASE_URL" --stdin`, then continue with `migrate resolve`.
- **Output contains any `DROP`**: stop. Do not apply it and do not run
  `migrate resolve`. The database holds data the baseline does not account for —
  get a second opinion before proceeding.

Once the diff is clean (or has been applied):

```bash
docker compose run --rm app \
  npx prisma migrate resolve --config prisma.postgres.config.ts --applied 0_init
```

After that the container starts normally and future schema changes go through
`prisma migrate deploy`.

**If a migration entry in `_prisma_migrations` is marked failed**, `migrate
deploy` refuses to proceed and the container will not start. This is intentional
(fail-closed) rather than silently continuing on an uncertain schema. Check what
the migration partially applied, then resolve it with `prisma migrate resolve
--rolled-back <name>`.
