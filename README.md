<div align="center">

<img src="assets/banner.jpg" alt="OpenInvoice Germany: invoicing and bookkeeping, self-hosted" width="100%" />

# OpenInvoice Germany

**Write invoices, book receipts, prepare German VAT. Free, open source and on your own server.**

[![CI](https://github.com/c-sakel/open-invoice-germany/actions/workflows/ci.yml/badge.svg)](https://github.com/c-sakel/open-invoice-germany/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/c-sakel/open-invoice-germany?label=version&color=1a56ff)](https://github.com/c-sakel/open-invoice-germany/releases)
[![Licence](https://img.shields.io/badge/licence-AGPL--3.0-1a56ff)](LICENSE)

**English** · [Deutsch](README.de.md)

[Quick start](#quick-start) · [Features](docs/FEATURES.md) · [User guide (German)](docs/ANLEITUNG.md) · [Installation](docs/INSTALLATION.en.md) · [Limitations (German)](docs/LIMITATIONEN.md)

</div>

OpenInvoice Germany is made for freelancers and small businesses in Germany who do their own paperwork: from the quote to the e-invoice to the VAT return, without a monthly fee. Your data stays with you. The interface is in German; invoices can be issued in German or English.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/startseite-dunkel.png">
  <img src="docs/screenshots/startseite.png" alt="Start page: what was left over in twelve months, what needs doing today, open invoices and VAT" width="100%">
</picture>

<sub>All companies, people and amounts in the pictures are made up. <code>npm run db:demo</code> creates the same sample company for you.</sub>

## What you can do with it

### Write invoices

Pick a customer, enter the items and watch the finished PDF on the right. Finalising gives the invoice its number and makes it unchangeable. XRechnung and ZUGFeRD files are created for you.

| | |
|---|---|
| <img src="docs/screenshots/editor.png" alt="Invoice editor with customer, items and live PDF preview"> | <img src="docs/screenshots/rechnungen.png" alt="Invoice list with status, totals and a preview of the selected invoice"> |

- Quotes, order confirmations, delivery notes, down-payment and final invoices, credit notes, subscriptions
- Customers accept quotes online; send invoices by email or post
- Small businesses (§ 19 UStG), reverse charge, EU sales with OSS, foreign currencies, early-payment discount
- Your own letterhead with a layout designer, GiroCode for paying with a banking app
- Reminders in stages with fees and default interest ([picture](docs/screenshots/mahnwesen.png))

<p align="center"><img src="docs/screenshots/pdf-rechnung.png" alt="Finished invoice PDF following DIN 5008 with GiroCode" width="380"></p>

### Capture and book receipts

Photograph a receipt, upload it, fetch it from a mailbox or straight from the supplier. The software reads the data, suggests the category and remembers your choice.

| | |
|---|---|
| <img src="docs/screenshots/beleg.png" alt="Receipt PDF on the left, extracted data and booking suggestion on the right"> | <img src="docs/screenshots/bank.png" alt="Bank transactions, each with the matching receipt or invoice as a suggestion"> |

- Connect a bank account (FinTS, read-only) or import statements as CAMT or CSV
- Payments are matched to invoices and receipts, you only confirm
- Cash book with cash count ([picture](docs/screenshots/kassenbuch.png)), trips and travel expenses, missing receipts at a glance
- Pay suppliers with a SEPA file, cash forecast for the coming weeks ([picture](docs/screenshots/geldvorschau.png))

### Taxes and reports

Step by step to the VAT return, plus management report (BWA), profit statement (EÜR) and open items in sentences people understand. You enter the figures in ELSTER yourself or pass them to your tax advisor.

| | |
|---|---|
| <img src="docs/screenshots/umsatzsteuer.png" alt="Preparing the VAT return in six steps, here the figures for November"> | <img src="docs/screenshots/bwa.png" alt="Management report with a short summary in words and the table below"> |

- VAT return, EÜR, income statement (GuV), EC sales list (ZM), OSS return
- Fixed assets with depreciation, cost centres, yearly plan
- Handover to the tax advisor: DATEV booking batch, reports as PDF and CSV, read-only access

### Projects, time and stock

Start the clock, work, bill it. Recorded hours become an invoice with one click, and you keep an eye on the budget.

<img src="docs/screenshots/projekt.png" alt="Project page with running clock, budget, open hours and the button to write an invoice" width="100%">

There are also tasks with reminders and a small stock list with barcodes and labels.

### On your phone

Open it in the browser, add it to the home screen, done. Scan receipts with the camera; the clock keeps running while the phone is in your pocket.

<img src="docs/screenshots/handy.png" alt="Three phone views: start page, scanning receipts, time tracking" width="100%">

### Customers, team and other software

- **Customer centre:** one personal link where your customer finds all invoices and quotes ([picture](docs/screenshots/kundencenter.png))
- **Online payment** with Mollie or Stripe, orders from WooCommerce, Shopify and Shopware
- **Team:** permissions per area, read-only access for the tax advisor, two-factor sign-in and passkeys
- **[REST API](docs/API.md)** with request log, **[webhooks](docs/WEBHOOKS.md)** and plugins
- **[AI assistant](docs/MCP.md)** (MCP): "Write Müller GmbH an invoice for three hours of consulting"

The complete list with all details is in **[docs/FEATURES.md](docs/FEATURES.md)**.

## GoBD: what the software does and what stays with you

GoBD are the German rules for keeping books electronically.

<img src="docs/screenshots/pruefung.png" alt="Audit page: checks with a clear result and hints" width="100%">

| The software takes care of | Your part |
|---|---|
| Finalised invoices and postings are locked, in the program and in the database | Record receipts promptly and assign them correctly |
| Gapless numbers, cancellation instead of deletion, change log with a hash chain | Set up backups and rehearse restoring them |
| Document archive with file checks, retention periods, optional second copy in S3 storage that nobody can delete before the period ends | Keep records for as long as the law requires |
| Regular checks with a monthly report | Look at the hints and deal with them |
| [Process documentation](docs/screenshots/verfahrensdokumentation.png) in ten steps, versioned PDFs | Fill it in truthfully, approve it and work accordingly |
| Audit package to hand over and read-only access for tax auditors | Agree the details with your tax advisor |

> [!IMPORTANT]
> No software has an official GoBD approval. Whether your books are in order also depends on how you work. This is not tax or legal advice. All legal bases with sources are in **[COMPLIANCE.md](COMPLIANCE.md)** (German), without warranty.

## Quick start

### With Docker (recommended)

Put `docker-compose.yml` from this repository into a folder, with a `.env` file next to it that holds two random values of your own:

```bash
echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)" >> .env
echo "AUTH_SECRET=$(openssl rand -hex 32)" >> .env
docker compose up -d
```

Open **http://localhost:3000** and create your account under `/setup`. For access from outside, put an HTTPS proxy in front. Keep the `.env` safe: without `AUTH_SECRET`, stored credentials can no longer be read.

### Try it without a server (SQLite)

You need Node.js 22.22.2 or later.

```bash
git clone https://github.com/c-sakel/open-invoice-germany.git
cd open-invoice-germany
npm install
cp .env.example .env
npm run db:migrate
npm run db:demo      # sample company with a year of made-up data, takes about a minute
npm run dev          # http://localhost:3000
```

Sign in with `admin@example.com` and `demo1234`. For real use, skip `db:demo` and create your account under `/setup`.

Updates, backups, sending email and running without Docker are covered in **[docs/INSTALLATION.en.md](docs/INSTALLATION.en.md)**.

## What is not included

Payroll, balance sheets and full financial accounting are not part of it. The software sends nothing to the tax office, not even the VAT return. The bookkeeping is a pre-recording; your tax advisor's books remain authoritative. One installation manages one company. The honest list of all limitations: **[docs/LIMITATIONEN.md](docs/LIMITATIONEN.md)** (German).

## Privacy

The software runs entirely on your server and sends no usage data. Once a day it asks GitHub for a newer version, without any details about your installation (`UPDATE_CHECK=off` turns this off). Bank, online payment, postal dispatch, shops and the AI assistant are only active if you set them up. If you connect a cloud AI assistant, what you describe goes to its provider: notes on data processing agreements and local models are in [docs/MCP.md](docs/MCP.md).

## Documentation

| For you | For operators and developers |
|---|---|
| [User guide](docs/ANLEITUNG.md) (German): step by step through every area | [Installation and operation](docs/INSTALLATION.en.md) |
| [All features](docs/FEATURES.md) | [Backup and restore test](docs/BETRIEB-VORLAGE.md) (German) |
| [Limitations](docs/LIMITATIONEN.md) (German) | [REST API](docs/API.md), [webhooks](docs/WEBHOOKS.md), [MCP](docs/MCP.md) |
| [Legal bases](COMPLIANCE.md) (German) | [Architecture](docs/ARCHITEKTUR.md) (German) |
| [Releases and news](https://github.com/c-sakel/open-invoice-germany/releases) | [Contributing](CONTRIBUTING.md), [security](SECURITY.md) (German) |

## Technology

Next.js 16 · TypeScript (strict) · Prisma 6 · SQLite or PostgreSQL · Tailwind CSS · Zod · Vitest. Amounts are whole cents, quantities whole thousandths, tax is calculated per EN 16931 group. Every change runs through automated tests, and the e-invoices additionally through the official KoSIT validator and veraPDF.

## Contributing

Bug reports, ideas and pull requests are welcome: [CONTRIBUTING.md](CONTRIBUTING.md). Please report security issues privately: [SECURITY.md](SECURITY.md).

## Origin and licence

Developed and maintained by [sakel-it.de](https://sakel-it.de), in daily use for real invoices since September 2026. It grew out of the OpenInvoice Germany project by [AutomationsManufaktur](https://automationsmanufaktur.de) ([original repository](https://github.com/automationsmanufaktur-labs/open-invoice-germany)); the licence and copyright notices continue to apply unchanged.

**[AGPL-3.0](LICENSE).** You may use, change and self-host the software. If you offer it to others over a network, you must also give them the modified source code. That keeps the project free for everyone. Why this licence: [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md#4-lizenz-empfehlung) (German).
