<div align="center">

<img src="assets/banner.svg" alt="OpenInvoice Germany — free self-hostable invoicing with XRechnung / EN 16931, GoBD and § 14 UStG" width="100%" />

# OpenInvoice Germany

**Free, self-hostable open-source invoicing software for Germany.**
E-invoice (XRechnung / ZUGFeRD) · GoBD · § 14 UStG · small business § 19 · GDPR

[![CI](https://github.com/c-sakel/open-invoice-germany/actions/workflows/ci.yml/badge.svg)](https://github.com/c-sakel/open-invoice-germany/actions/workflows/ci.yml)
&nbsp;·&nbsp; Licence: **AGPL-3.0** &nbsp;·&nbsp; **English** · [Deutsch](README.de.md)

</div>

> **Why?** From 2025 German B2B must be able to *receive* structured e-invoices; from 2027/2028 *sending* becomes mandatory. Many freelancers and SMEs pay a monthly fee just to stay compliant. This project makes it **free and open** — you host it yourself, your data stays with you.

> ⚠️ **Not tax or legal advice.** GoBD compliance additionally requires the user's own process documentation (Verfahrensdokumentation); a guided questionnaire helps to write and version it, but the user remains responsible for its content and for following it. All legal references with sources live in **[COMPLIANCE.md](COMPLIANCE.md)** (single source of truth). No warranty.

---

## 📸 Screenshots

| | |
|---|---|
| <img src="docs/screenshots/startseite.png" alt="Dashboard with receivables, cash flow by due date and monthly revenue" width="420"> | <img src="docs/screenshots/rechnungen.png" alt="Invoice list with status tabs, cash-flow band and quick actions" width="420"> |
| **Dashboard** — receivables, due dates, revenue | **Invoices** — status tabs, filters, record payments |
| <img src="docs/screenshots/editor.png" alt="Invoice editor with line items, tax rates and totals" width="420"> | <img src="docs/screenshots/beleg.png" alt="Detail view of a partly paid invoice with PDF preview, payments and document chain" width="420"> |
| **Editor** — line items, discounts, live totals | **Document view** — PDF, payments, archive, document chain |
| <img src="docs/screenshots/layout-designer.png" alt="Layout designer with block order, columns and live preview" width="420"> | <img src="docs/screenshots/pdf-rechnung.png" alt="Invoice PDF following DIN 5008 with GiroCode and embedded e-invoice" width="300"> |
| **Layout designer** — blocks, columns, live preview | **PDF** — DIN 5008, GiroCode, ZUGFeRD/PDF/A-3 |
| <img src="docs/screenshots/mahnwesen.png" alt="Dunning overview with overdue invoices, ageing and dunning levels" width="420"> | <img src="docs/screenshots/kunden.png" alt="Customer list with number, city, type and VAT ID" width="420"> |
| **Dunning** — ageing, dunning levels | **Customers** — master data, B2B/B2C |

All data shown is fictitious. The UI is in German.

## 🗣️ Talk to it with an AI assistant (MCP)

Connect your instance to any **MCP-capable AI assistant** and create legally sound invoices just by describing them:

> "Create an invoice to Müller GmbH for 3 hours of consulting at €95, delivered today, finalise it and export the XRechnung."

The assistant calls the right tools in order (create customer/service → invoice → finalise → PDF + XRechnung). Finalising **enforces** the § 14 UStG mandatory fields — non-compliant invoices are rejected. The invoice is created and stored locally. Setup + examples: **[docs/MCP.md](docs/MCP.md)**.

```bash
npm run mcp   # local MCP server (stdio); or connect Claude/ChatGPT in the app: Einstellungen → API & Verbindungen → KI-Assistent
```

> 🔒 **Data protection (GDPR).** The app core runs **100% locally**, but the MCP feature is optional and **not automatically GDPR-compliant**: when you let a **cloud LLM** create the invoice, the data you describe (customer name, items, amounts = personal data) is sent to that provider and processed on your behalf (Art. 28 GDPR). For business use with real personal data, either use a **local model** (the MCP server is model-agnostic) or a **commercial API with a DPA** — consumer chat subscriptions usually come without a DPA. List the provider as a sub-processor in your records and privacy policy. Details: **[docs/MCP.md](docs/MCP.md)**. Not legal advice.

## REST API (`/api/v1`)

A versioned, OpenAPI-documented REST API is available under `/api/v1`, calling the exact same domain functions as the UI and the MCP server — same GoBD rules, same § 14 UStG mandatory-field checks. Authentication is via a per-organisation **API key** (Bearer token, scopes `read`/`write`/`send`/`admin`), created under **Einstellungen → API & Verbindungen** (optionally limited to certain areas and IP addresses; request log, documentation and webhooks live on the same page).

```bash
curl -H "Authorization: Bearer oig_..." https://your-instance/api/v1/Invoice
```

Interactive docs (Swagger UI, session login or API key): `GET /api/docs`. Machine-readable spec: `GET /api/v1/openapi.json`. Full walkthrough with curl examples (customer → invoice → finalise → PDF/XRechnung → payment): **[docs/API.md](docs/API.md)**.

Event-driven **webhooks** (`/api/v1/Webhook`, scope `admin`) deliver events like `invoice.finalized` or `payment.recorded` to your own endpoint — HMAC-signed, with retry/backoff and an SSRF-guarded, https-only outbox. Events, payload shape, and signature-verification examples in Node.js and PHP: **[docs/WEBHOOKS.md](docs/WEBHOOKS.md)**.

## Features

- **Voice control via MCP** (any MCP-capable AI assistant) — see above.
- **GoBD core**: finalisation (draft → immutable), gapless number ranges, append-only audit **hash-chain**, cancellation instead of deletion.
- **§ 14 UStG**: mandatory-field check blocks finalisation when data is missing.
- **Tax schemes**: standard rating (19/7/0 by default; up to 30 own rates with at most two decimals, e.g. 25.5% for Finland), small business (§ 19), reverse charge (§ 13b), intra-EU supply, margin scheme (§ 25a), small amount (§ 33). New documents take the scheme from the company data. Small businesses enter end prices, which appear unchanged and without VAT on documents. After switching to standard rating the end price stays the same and VAT is calculated out of it.
- **Mandatory checks**: small-business turnover limits (§ 19 UStG; collected and invoiced net turnover, manual entry for turnover outside the program, dashboard card, notification and a hint on finalisation; the tax scheme is never switched automatically), small-amount invoice flag (§ 33 UStDV, up to 250 € gross), issue deadline for intra-EU supplies and services (§ 14a UStG, 15th of the following month) and an optional notice for consumers on default after 30 days (§ 286 Abs. 3 BGB, in the PDF and in BT-20, frozen on finalisation; off by default).
- **E-invoice**: **XRechnung** (UBL, EN 16931) **and ZUGFeRD/Factur-X hybrid PDF** (embedded EN-16931 CII in a **PDF/A-3b** container), both generated natively and validated against the **official Schematron** rules (SaxonJS, no Java) — cross-checked by the KoSIT validator and veraPDF in CI. B2G: the customer's Leitweg-ID goes out as buyer reference (BT-10); a separate delivery address maps to BG-13/BG-15.
- **GoBD operations**: write-once document archive (PDF, CII and UBL exactly as first issued), locks in the application and in the database with checkpoints kept outside of it, scheduled verification of the hash chain and the document archive, a readable **change log** with old and new values for all tax-relevant data (search, filters, CSV), an **internal control system at a glance** (number gaps, timely recording, bank/cash/journal reconciliation, backups, access) with a tamper-evident monthly report, a guided **process documentation** (Verfahrensdokumentation) with immutable PDF versions, retention periods with a per-year hold, optional automatic month closing, an **audit package** for tax audits ("Z3") with all tax-relevant tables, original files, reconciliation and checksums, a read-only **auditor login** ("Z1") limited to the audited years, reversing entries instead of deleting payments, backup script templates, a watchdog (stalled background jobs, outdated backup, low disk space as mandatory notifications and alarm mail), a database-free liveness endpoint `/api/live` and orderly shutdown that lets running background jobs finish.
- **Foreign customers**: invoices in foreign currency with the exchange rate per § 16 Abs. 6 UStG (VAT shown in EUR), document language German or English, an OSS threshold monitor (§ 3c Abs. 4 UStG) with dashboard card and notification, and the quarterly **OSS return** (Union scheme, § 18j UStG): set the day you joined the One-Stop-Shop and sales to EU consumers are listed per country and rate, goods and services apart, with corrections of earlier quarters, the due date, a CSV built to the import format of the BZSt portal, a read-only REST endpoint and an MCP tool. With bookkeeping switched on, the foreign VAT is posted to its own accounts and stays out of the German VAT return. Nothing is transmitted.
- **Documents**: quotes, order confirmations, pro-forma — convertible into an invoice.
- **Discounts, surcharges & Skonto**: per-line discount (percent + fixed amount) and document-level discount/surcharge (allocated proportionally per tax rate), correctly mapped to `AllowanceCharge` in XRechnung/ZUGFeRD (BG-20/21/27/28); early-payment discount (Skonto, up to two terms) as BT-20 text incl. the `#SKONTO#TAGE=n#PROZENT=x.xx#` convention, with a payment-recording suggestion. On final invoices Skonto is calculated on the amount still payable after the down payments (PDF, e-invoice and bank matching alike).
- **Payment methods**: per-organisation catalogue (system codes + custom), optional customer default, snapshotted on finalisation, mapped to UNTDID 4461 `PaymentMeansCode`.
- **Partial, down-payment & final invoices** (§ 14 Abs. 5 UStG): bill a percentage/amount/selected lines of a quote or delivery note (**partial invoice**), invoice a deposit before delivery (**down-payment invoice**, e-invoice type code 386), then close out with a **final invoice** that automatically deducts the down payments and their tax (immutable deduction snapshot, BT-113/BT-115/BG-3 in the e-invoice, matching PDF breakdown).
- **Unified document editor with live preview**: one editor for invoices, quotes/order confirmations/pro-formas and delivery notes, with inline customer/product creation and a short form: customer, payment term, items and total are visible, everything else sits in collapsed sections whose titles show the chosen value and which open on their own when a value deviates or a required entry is missing. From 1280 px a preview of the real PDF follows while you type (below that a "Vorschau" button; watermarked, nothing written to the database); totals and actions stay in a bar at the bottom. Drag-and-drop or keyboard (`Alt+↑`/`Alt+↓`, `Enter`-to-add-row) line reordering, headings/text blocks/computed subtotals alongside regular item lines (only item lines go into the e-invoice XML), rich text (restricted markdown — bold/italic/underline, one list level, links) in line descriptions, article numbers, and header fields (subject, order number, internal reference, contact, delivery/billing address). Picking a product fills in name, description (long text), article number, unit, price and tax rate; converting, duplicating or partially billing a document keeps language, subject, order number, contact person and addresses.
- **Attachments**: upload files to any document (invoice, quote, delivery note, dunning, subscription) — 10 MB per file, 50 MB per document, MIME whitelist + magic-byte check, content-addressed storage with dedup, selectable as extra attachments when sending email.
- **Payments & dunning**: record (partial) payments; staged reminders (payment reminder → 1st/2nd dunning) with **default interest** (§ 288 BGB, from the start of default — a reminder sent after the due date or 30 days after due date and receipt — day-accurate across base-rate changes; half-yearly base-rate table maintained in UI/REST/MCP, with a warning in settings, notifications, REST and MCP when the rate for the current half-year is missing) + €40 flat fee (B2B), each as a PDF.
- **Recurring invoices / subscriptions**: weekly–yearly templates billed in advance (default) or in arrears, with the service period (first to last day) on the invoice header and on every item, a preview of the next periods in the form, a confirmation before "generate now" and a choice (skip or bill) when resuming a paused subscription with missed periods; optional auto-finalisation, run via UI/MCP or cron (`npm run recurring:run`). Subscription lines can use heading/text/subtotal blocks, and usage-based lines are billed from recorded consumption (UI/REST/MCP, with `externalId`); a usage run only happens after the billing period has ended. Several subscriptions of one customer can be combined into one **collective invoice** with a block heading each (same due date and terms, up to 50 subscriptions). Subscription invoices that are finalised and sent automatically are retried after temporary mail errors (up to four attempts, never a duplicate after an unclear outcome), wait up to seven days for a missing customer address and show their sending status on the invoice with a "Retry" button (UI/REST/MCP); a failed or undeliverable send raises an in-app alarm and, optionally, an immediate alarm e-mail to the company address (at most once per hour). Bounce reports (RFC 3464) arriving in the configured invoice mailbox mark the sent e-mail as undeliverable.
- **Credit notes**: full cancellation **or** partial credit, original stays finalised.
- **Letterhead, print options & number ranges**: per-organisation branding (logo, colour, margins, sender line, footer) with a live preview; ten global print switches (footer, page numbers, fold/punch marks, which columns show) with per-document overrides while still a draft; nine configurable number ranges (quotes, order confirmations, pro-forma, delivery notes, invoices, credit notes, dunnings, plus customer and article numbers) with pattern/prefix/reset and a rewind guard.
- **PDF layouts & layout designer** — seven built-in layouts (Standard, Schlicht, Klassik, Modern, Blau, Schwarz, Kompakt) following DIN 5008 Form B, plus a **layout designer** for your own versioned designs (block order, columns, fonts IBM Plex / Source Serif 4 / Inter) with live preview. Selectable per document type, overridable per draft document; the layout is frozen when an invoice is finalized. Footer is generated from company master data (four columns) or from three custom text fields.
- **Templates & tags**: reusable document templates, text snippets and tags to filter documents.
- **Small stock keeping** (switched on per product, menu "Lager"): finalising an invoice takes the sold quantity off, a cancellation or a partial credit note at the same price brings it back; receipt, issue, count and transfer by hand, a "running low" list and an append-only movement history. A flat list of storage locations with codes, a scan field for hand scanners, and labels for locations and products (QR code, Code 128, EAN-13/EAN-8) as PDF for common A4 sheets, label rolls or your own measurements. Going below zero never blocks an invoice. No valuation, no serial numbers, no substitute for a stocktake.
- **Projects** (menu "Projekte"): a job with a beginning and an end, optionally with customer, period, hourly rate and a budget in hours or euros. The project page shows hours, revenue, costs, result and how much of the budget is used, and from there you start the clock, bill open hours, write quotes and invoices and assign receipts. Pick the project on invoices, quotes, receipts, trips and tasks; it is internal and never printed on a document.
- **Time tracking** (menu "Zeiten"): a start/stop clock that stays visible in the header on every page, a weekly table you type into (`1:30` or `1,5`), and a list with filters, CSV export and a printable timesheet (PDF). "Abrechnen" turns open hours into an invoice draft, grouped by activity, by day or as one total, with the timesheet attached if you like. Each entry is billed once; discarding the draft or cancelling the invoice releases it. Not a working-time record under the German Working Hours Act.
- **Customer notes and files**: dated notes with an optional reminder in the notification bell, and files (PDF, images) on the customer page.
- **Tasks** (menu "Aufgaben"): your own to-do list with due date, note, repetition (monthly, quarterly, yearly) and a reminder in the notification bell; a task can belong to a customer, invoice, quote or receipt. Also available over the REST API.
- **Year-end checklist** (menu "Jahreswechsel"): checks from the data what is still open for the old year (drafts, uploaded income, overdue invoices, receipts, payments, cash count, depreciation, VAT returns, new fiscal year, backup) and links to the right page; the new fiscal year is created by itself from December on with last year's settings; the rest is ticked off by hand, saved per year.
- **Reports**: charts for revenue, cash-in, payment behaviour, top products, quote outcome and recurring revenue.
- **EPC QR code ("GiroCode")** on invoices — scan-to-pay in any German banking app, built from the same IBAN/amount already on the invoice; fails soft (no code, no error) if a prerequisite is missing (foreign currency, no IBAN, nothing outstanding).
- **Customer comfort**: multiple addresses (billing/shipping/other) and contact persons per customer with a default flag and document snapshot, ten customer-level defaults (default currency/discount, invoice/quote email + CC, order reference, delivery/payment terms text), organisation-wide custom customer fields (text/number/date/boolean/select) available as `{{customField.<key>}}`, and "take over last document" (lines/texts/terms/prices) when creating a new quote/order confirmation/invoice.
- **Lists & search selection**: customers and suppliers share one paged contact list with search (name, number, email, city, VAT ID) and an all/customers/suppliers filter; the role is derived from the documents. Products, incoming documents, dunning, templates, bank reconciliation and the journal have a search field too, and the CSV export (contacts, products, outgoing documents) follows search and filter; wherever a customer, supplier or product is picked (document editor, subscription, list filters, incoming invoice) a keyboard-operable search selection loads matches from the server as you type and offers recently used entries, so large customer bases stay fast.
- **Workflow & UX**: a derived invoice status (due/overdue, never stored) drives every list/filter/dashboard; per-row quick actions (send, record payment, next dunning stage, convert, cancel, …) show only what's actually available for that document's status; filterable/searchable list pages for invoices, quotes, delivery notes and subscriptions; a per-document timeline (creation, sends, payments, dunnings, status changes) backed by a lightweight `ActivityLog` (UX history, **not** a GoBD audit substitute — that is the hash-chained `ChangeLog`); a dashboard (open/due/overdue, aging, this month's revenue, recent documents) on the signed-in home page; a customer detail page with KPIs and per-customer document tabs; in-app notifications (invoice due/overdue, dunning stage reached, quote expiring, email bounced, recurring-invoice failure, invalid e-invoice) with per-type toggles and an optional daily email digest; an editable subscription (recurring invoice) with a run cap, per-subscription email template and period-text override; a collapsible, grouped navigation sidebar with a command palette (⌘K/Ctrl+K) search; the document editor saves with ⌘S/Ctrl+S, offers "Save and finalize" for invoice drafts (with the usual confirmation), and customer forms pick the country from a searchable list.
- **PDF-centered document view**: invoice/document/delivery-note detail pages share one layout — the PDF embedded centre-stage (browser viewer, A4 aspect ratio, download fallback), a status card on the right (customer, dates, totals, payment/dunning), actions up top and a no-JS "more" menu for less-used ones (export, duplicate, cancel, convert), collapsible line items, and `‹`/`›`/`Alt+←`/`Alt+→` to step through the previously opened, filtered list.
- **PDF export** ("other invoice") with all mandatory fields.
- **Self-hosted**: SQLite solo without a server **or** PostgreSQL via Docker.
- **Users and permissions**: presets for owner, staff, tax advisor (view and download only) and "time tracking only", plus a custom selection per person: eight areas, each with no access, view or edit. Optional end date and a per-user activity history. Invite by one-time link, block instantly, require two-factor per user. The server checks rights on every request; anything not explicitly released is owner only.
- **Connect an AI assistant**: Claude, ChatGPT or others via `/api/mcp` (off by default), with browser consent, read-only or read/write, finalising and sending only with a separate opt-in, every call logged
- **Sign-in**: built-in accounts (scrypt hash + signed session cookie, hardened sign-in, password change) — app and API protected. Optional two-factor authentication (TOTP with recovery codes) and password reset by email (needs SMTP and `APP_BASE_URL`). API requests are logged (redacted) under Einstellungen → API & Verbindungen. State-changing browser requests are accepted only from the same origin, pages carry security headers and a Content-Security-Policy (frames, form targets, objects; not an XSS filter; switchable via `SECURITY_CSP`).
- **E-invoice identifiers & VAT ID check**: Peppol endpoint IDs with EAS scheme (BT-34/BT-49) in UBL and CII, Leitweg-ID check-digit validation, and an optional VIES check of customer VAT IDs (on by default, skipped on finalisation; each check is stored append-only).
- **Card and SEPA direct debit in the e-invoice** (BG-18/BG-19): card payments with only the last four digits, direct debit with creditor ID (company), mandate (customer) and pre-notification on the PDF; incomplete data gives payment means code 1 (not defined) in the e-invoice, with a notice on finalisation.
- **Unit prices to 0.00001 EUR** (invoices, quotes/order confirmations, subscriptions): line totals are rounded half-up; BT-146 carries five decimals. Gross-price input is available via REST/MCP.
- **CSV export & import**: export documents and contacts as CSV; import contacts and products with a preview, formula-injection protection and a 24 h double-import lock.
- **Bulk cancellation**: cancel several invoices from the list at once (max. 50, each with its own cancellation document, result report); also via REST/MCP.
- **List with preview**: invoices, quotes and receipts show the selected row next to the list from 1280 px (key facts, main actions, first page of the document). Rows can be chosen by click or arrow keys, the choice is kept in the address, and the preview can be closed for good. Receipts are a compact table with sums per category; files can be dropped anywhere on the page.
- **Mark several invoices as paid**: from the invoice list, after a confirmation, each with its own payment and its own result.
- **Send several invoices by email**: tick them in the invoice list, see every recipient and everything that cannot be sent, then send up to 50 in one go with a result per invoice. Never twice, even on a double click. Or download the selected PDFs as a ZIP.
- **Optional HTML email**: sent alongside the plain-text part, off by default.
- **Bank reconciliation**: import account statements as CAMT.052/.053/.054 (UTF-8 XML, no ZIP) or as CSV from your online banking (Sparkasse, Volksbank, DKB, ING, Commerzbank, Deutsche Bank, N26, PayPal, Qonto and others are recognised by their column names; otherwise you assign the columns yourself; EUR only) with a preview, get match suggestions per incoming payment (invoice number, order number, amount, counter-account, name), accept it with one click (and undo it right away), change it, split it across invoices, or accept several selected safe suggestions at once (each booked on its own, with a result per payment); nothing is booked automatically and an overpayment is never booked. PayPal transactions whose payment a shop or payment provider has already recorded are linked to that payment instead of being booked twice. Returned direct debits are reversed by a counter-entry after confirmation, an allocation can be undone the same way. Counter-party name, IBAN and remittance text are stored (IBAN shown masked); also via REST and MCP.
- **Connect an account** (optional, read-only): type a bank name, bank code or IBAN and an assistant shows the easiest way and walks you through it. Transactions then arrive daily or on demand: through the account service open-banking.io (third party, paid), from PayPal (free, fees separated) or straight from the bank via FinTS 3.0 (PIN/TAN). Each account has a card with balance, last retrieval and consent expiry, with a reminder before it runs out. Booking still happens only after your confirmation. FinTS needs a product ID registered for your own installation (free, via fints.org); the PIN is asked per retrieval or stored encrypted for the daily run. The approval in your banking app is requested by the bank (at the latest every 180 days); a background run never waits for it and never retries a rejected PIN.
- **Actions after payment**: rules fire when an invoice is fully or partially paid (any source: manual, API, MCP, bank reconciliation, online payment) and run fixed actions: payment confirmation e-mail (template, send limits, at most once), tag, notification, webhook `payment_rule.triggered`, resume paused subscriptions. Grace period, dry run, run log with retry (UI/REST/MCP).
- **Customer portal** (off by default): a personal, revocable link per customer (256-bit token, valid 365 days by default) opens a public page without login with the customer's finalised invoices, credit notes, sent dunning notices, sent quotes and order confirmations; open quotes can be accepted or declined right there (bound to the version the customer saw), and the page can ask for the customer's postcode first (off by default, with a stored limit on wrong entries). PDF and e-invoice XML of invoices come from the write-once archive. Access log without IP (24 months); link creation, mail dispatch and settings also via REST and MCP.
- **Online payment (Mollie, Stripe)** (off by default): invoices get a pay link at finalisation (precedence payment method, customer, company default); the customer pays on a public page, the payment is booked only after the app has fetched its status from the provider (never from the webhook body) and only through the regular payment function. Test mode never books, no cash discount online, refunds and chargebacks are counter-booked, overpayments are reported. The link appears in the PDF (with QR), the e-invoice payment terms, e-mail (placeholder) and the customer portal; the API key is stored encrypted (Stripe additionally verifies the webhook signature over the raw body before fetching the state; the webhook endpoint is created by hand in the Stripe dashboard); also via REST and MCP.
- **DATEV export (file only)**: booking batch per month (DATEV format, Windows-1252, CRLF), optional debtor master data and an immutable export log, packed as a ZIP for your tax advisor; no login, no network call; the export itself books nothing (the pre-recording is under Accounting; the tax advisor's bookkeeping is binding). The account mapping (SKR03/SKR04 templates are only a proposal) must be confirmed in the UI (never via REST/MCP) after agreement with the tax advisor; every change voids the confirmation. Exporting payments is off by default. Cases the app cannot book safely (e.g. foreign-currency payments, reversal of a final invoice, margin scheme without account) are listed for manual booking; late postings in already exported months are exported as supplements. The lock flag is configurable, default 0 (batch not locked), and always written explicitly. Also via REST and MCP (the MCP tool writes the ZIP to a directory). With bookkeeping switched on, this export is replaced by the DATEV batch from the journal.
- **DATEV batch from the journal** (when bookkeeping is switched on; menu "Buchhaltung" → "DATEV-Stapel"): every posting of a closed month (invoices, receipts, payments, bank, cash, depreciation, private withdrawals, manual postings) as a DATEV file, with debtors, creditors, account labels, account totals and a log; optionally a ZIP with the receipts and matching document links. A preview lists everything still missing. Each posting is handed over exactly once, the month is marked as handed over with a timestamp, and later postings follow as a supplement. Tax keys and automatic accounts are only used where DATEV computes the same cents; otherwise net and tax are separate lines. Also via REST and MCP. Not yet verified with a real DATEV import; have your tax advisor test the first file.
- **Financial overview** (menu "Buchhaltung", works without bookkeeping): income, expenses and result per month, expected VAT per return period with due date, a year-end checklist including suppliers whose monthly invoice seems to be missing. An estimate, not a tax form.
- **Online shops** (menu "Rechnungen → Onlineshops", read access also via REST and MCP): fetches orders from WooCommerce, Shopify and Shopware 6 and imports Amazon's VAT transactions report. Choose once per shop: write the invoice here (draft or finalized) or only record the revenue (per order or per day). Every order counts exactly once, refunds are followed up, and unclear VAT cases go to review instead of into the books. Tested with mocks only so far; eBay is not supported.
- **Plugins** (Settings → Plugins, off by default): fetch Tesla Supercharger invoices through the Fleet API and Cloudflare receipts through the documented Cloudflare API (read-only billing token; tested with mocks only) into the receipts, transfer invoices of selected orders from a regular amazon.de account with the bundled Chrome extension, and forward receipts to DATEV Upload Mail, each exactly once. Credentials are stored encrypted; plugins are built in, no third-party code is loaded.
- **Bookkeeping core (pre-recording, off by default)** (Settings → Accounting, menu "Buchhaltung"): a double-entry journal for outgoing invoices, credit notes, cancellations, payments and reversals. Chart of accounts SKR03 or SKR04 (taken from the DATEV mapping, account numbers to be confirmed with your tax advisor), accrual or cash-basis VAT per fiscal year, a VAT return figure and a profit-and-loss key on every posting line, opening balances and a set-up wizard. It is switched on right after set-up; confirming the DATEV account mapping is only needed for the DATEV export. Postings come from an outbox and are made by a serial run (scheduler job `accounting` or "Post now"); existing documents are booked from the bookkeeping start ("Build stock"). The journal is append-only (corrections only as a reversal), numbered without gaps per fiscal year and covered by the audit hash chain, which re-computes every posting. Read via REST and MCP; posting, clarifying and closing months work there too (scope write). This is a pre-recording: the bookkeeping of your tax advisor remains binding. Incoming documents are coded and booked as well (see below), months can be closed and handed over to your tax advisor, and a manual posting form covers private withdrawals and deposits. A journal export per fiscal year (ZIP with postings, journal lines, trial balance and chart of accounts, not a DATEV booking batch; for that see above) gives your tax advisor the whole year; the operator can lock switching on with `ACCOUNTING_ENABLE=0`.
- **Booking incoming documents, periods and clarifications** (when bookkeeping is switched on): the detail page shows the receipt on one side and the booking on the other. Category, tax and payment method are filled in as a marked suggestion; amounts, text, date and splitting across categories (also entertainment 70/30) sit under details. One button saves and books after a confirmation that states amount, category, tax and payment method in one sentence, as open or as paid at once (also "paid privately" against the private deposit account); nothing is ever booked automatically. Suggestions learn from your last five postings for the same supplier, say why they were made and can be fixed or forgotten per supplier, all with plain rules and no external service. Payments are recorded by hand with a payment date and cash discount (a double click never creates a second payment); a booking or a payment is reversed by a counter-posting with a reason. A manual-posting form books private withdrawals and deposits and free postings. Postings that cannot be made automatically appear under "Clarify postings" with a fixed reason and actions (retry, add missing account, book in the next open month, resolve by hand, dismiss). Months are closed in order, can be reopened with a reason and handed over to the tax advisor; no posting dated in a closed month is possible. The audit export contains the journal. Also available via REST and MCP (periods: read and close only). Foreign-currency documents are booked by hand.
- **Bank outflows, rules, missing receipts and cash book** (when bookkeeping is switched on): the bank reconciliation also takes debits, returned own transfers and the statement balances; every imported statement file is kept unchanged and write-once. Each payment shows one plain-language suggestion with its reason; otherwise a dialog first asks what the payment was for and then shows only the fields needed. A missing receipt can be uploaded or photographed right there, or replaced by a substitute receipt. On the receipt page, a matching bank payment is offered so that booking and linking happen in one step. A transaction is assigned to a supplier invoice (payment incl. cash discount, or already paid), a booking category (with tax code), a private withdrawal or deposit, a transfer between your own accounts (both sides are matched), or the cash book (withdrawal or deposit); several lines per transaction, always with an expected-amount check, undone by a counter-posting with a reason. Bank rules (conditions: direction, own and counterparty IBAN, text, amount range) make suggestions; without a rule, the category follows your last assignments for the same counterparty IBAN and can be turned into a rule; automatic booking is off by default, only per rule with a limit, never for categories that need a receipt, and every hit is logged. "Receipts missing" lists category postings without a document (with suggestions) and can create a substitute receipt (PDF, no input tax) for expenses without an original. The balance check compares the statement balance with the journal per account. A supplement run adds debits from files imported earlier. The cash book starts in one step: large balance, two buttons for income and expense, receipt scan, splitting across categories and tax rates, money to or from the bank, cash count, month close, printable PDF and CSV; gapless numbering, never a negative balance, no cash register system. REST and MCP cover all of it, including archiving an empty cash book (account assignment of an IBAN and automatic booking only in the UI). The auditor export contains the bank and cash tables and the statement files; internal notes are never exported, the remark of a cash count is part of the count record and is exported.
- **Fixed assets, profit-and-loss statement, VAT return values and ZM** (when bookkeeping is switched on; a pre-recording, the bookkeeping of your tax advisor remains binding): a fixed-asset register (straight-line depreciation by the month, low-value assets up to 800 EUR net, a collective item over 250 up to 1,000 EUR, existing assets with remaining book value, disposal with time-proportional depreciation), created from a bank, cash or receipt posting or by hand, and an annual depreciation run with preview that books exactly once per asset and year (reversible per asset while December is open). Free-of-charge withdrawals (for example private use of a company car) are posted with VAT on the amount you state. The profit-and-loss statement (EÜR) is computed per line of the form "Anlage EÜR 2026" on a cash basis (2027 uses the 2026 lines with a notice until the new form is published): partial payments are distributed to the cent across years, the 10-day rule applies only after your confirmation, and what cannot be assigned safely shows up as a clarification item instead of being guessed; the register feeds the depreciation form (AVEÜR). VAT return values come per month or quarter with the lines and figures of the form USt 1 A 2026 (2027 lines are carried over and marked unverified), special prepayment (one eleventh) and due dates; the ZM values come with a CSV file for the import in the tax portal (a missing VAT ID is a clarification item). A short evaluation shows income and expenses by category and month with the previous year. "Mark as transmitted" freezes the values write-once and shows a deviation after later postings ("corrected return needed"). Lines and figures are checked against the 2026 forms, unverified points (rounding to full euros, Ist-basis timing of two figures) are flagged. Nothing is transmitted to the tax authority and there is no PDF of the forms. Reports, assets, depreciation run, withdrawal and the 10-day decision are available via REST and MCP; marking as transmitted and the VAT settings per year, the ZM period and adopting new standard accounts only in the UI.
- **Management report (BWA), income statement (GuV), account sheet and sending to the tax advisor** (when bookkeeping is switched on): one overview of all reports with a preview figure each and search by the usual names. The BWA in the common German layout covers a month, quarter or year with year-to-date values, previous year and deviation, explains the result in plain sentences and drills down to the receipt; the difference to the cash-basis statement (EÜR) is shown step by step. The income statement (total cost method) is a draft for the tax advisor. PDF and CSV for BWA, GuV, EÜR, VAT, ZM, trial balance and open items, sent to the tax advisor by button or monthly if you switch it on (off by default). BWA, GuV and account sheet are also available via REST and MCP.
- **Trips and travel expenses for the owner** (when bookkeeping is switched on; menu "Fahrten & Reisen"): mileage for a private vehicle and the per-diem for meals (Germany; rates abroad are entered by hand), calculated with the rates of the year. One button books a month as a self-issued receipt (PDF) against a private contribution, without input VAT. Not a driver's logbook and not for employees.
- **Receipts in foreign currency**: the receipt page asks once for the exchange rate (suggested: monthly average rate, § 16 Abs. 6 UStG), books everything in euros including § 13b, and posts the difference to the amount the bank actually charged as an exchange gain or loss.
- **Receipts and incoming invoices** (menu "Belege", also REST and MCP): receive supplier invoices (UBL/CII XML, PDF with embedded XML, other PDF/images), keep the original file unchanged and write-once (SHA-256, never deleted), show the PDF or photo next to the data, show a readable version with a sums check and check it against EN 16931 and XRechnung with the official KoSIT validator (separate Java process, no external service). The result only covers format and rules of the standard, not whether the invoice is correct. On top: a processing workflow (new, checked, approved, marked as paid, or rejected with a reason, all in the change log), assigning or creating the supplier as a contact, an internal note, due dates with early-payment discount and notification, payment details with a GiroCode and a warning when the IBAN changes, a ZIP handover for bookkeeping and inclusion in the auditor export. Optionally a dedicated invoice mailbox can be polled over IMAP (off by default, password login, never deletes or moves mails): XML and PDF attachments land in a review area and only become incoming invoices once you accept them. Each document has a type (invoice, receipt, credit note, own receipt, other); on the phone the built-in **receipt scanner** turns photos into clean pages (detects the paper edge for you to check, straightens the page, evens out shadows; all on the device, no external service) and stores them as one PDF original (EXIF and location data are removed, mailbox image attachments are accepted too). Details and booking are one form with one button; the app only asks back when something looks unusual (possible duplicate, new supplier, changed IBAN, uncertain suggestion, unusual amount), and "Rückgängig" (undo) cancels the booking just made. In the list, several documents can be booked at once when the server finds nothing unusual, given a category or marked as paid. On phones the pages of a PDF appear as images you can enlarge. Open documents can be booked one after another ("Beleg 2 von 7"), and the app can be added to the home screen. Header data is read on your own server from the e-invoice, the PDF text layer or by **text recognition from photos and scans** (tesseract, no external service; `RECEIPT_OCR=off` turns it off) and offered only as a marked suggestion that you review and save; a button in the list re-reads older documents without an amount in one go. Optionally an endpoint of your own choice in chat-completions format (for example a server in your own network) can read photos and scans; it is off by default, limited to hosts the operator allows, needs a privacy confirmation, and suggestions are never applied automatically; an IBAN read this way counts as unconfirmed until you confirm it. Line items are not read. No transfer is executed.
- **Income without an invoice from this program** (menu "Einnahmen", also REST; also without bookkeeping switched on): upload invoices another program wrote, one or many at a time (PDF, e-invoice, image), or enter other income such as marketplace sales, refunds, interest and grants. The original file is archived unchanged, header data and the customer are suggested, and your own invoice numbers are not touched; the foreign number is stored. The same file or number is recognised, also against your own invoices, and you get a clear warning before revenue is counted twice. VAT cases (19 and 7 %, § 19, reverse charge, EU, non-EU) reach the VAT return values, the EC sales list, the cash-basis report and the revenue reports. Record payments by hand or accept the match from bank reconciliation; overdue items are visible. Dunning is not included.
- **Paying suppliers, regular expenses and money forecast** (menu "Buchhaltung", also without bookkeeping switched on): "Lieferanten bezahlen" turns selected open receipts into one SEPA credit transfer file (pain.001.001.09) for your online banking, with IBAN check, discount suggestion, a confirmation when a supplier's IBAN has changed and protection against exporting a receipt twice; the software never sends a payment itself. "Regelmäßige Ausgaben" expects the receipt and the payment of rent, insurance or subscriptions and tells you what is missing, with a reminder for notice periods. "Geldvorschau" estimates your balance for the next three months, week by week, and every figure can be opened.
- **Open items, revenue and expense breakdown, yearly plan** (menu "Buchhaltung", also without bookkeeping switched on): "Offene Posten" lists what customers owe you and what you owe suppliers, per contact with ageing (not due, 1–30, 31–60, 61–90, over 90 days), as of today or a past day, with print view and CSV. "Umsätze und Ausgaben" shows revenue per customer and product and expenses per supplier and category for a month, quarter, year or any range, compared with the previous year. "Planung" holds a plan per year, prefilled from the previous year, and compares it with the actual figures. Currencies are never added together.
- **Cost centres** (Settings → "Kostenstellen", also without bookkeeping switched on): create areas such as "workshop" or "shop" and pick them on invoices, receipts, other income and recurring expenses, even after finalisation (internal only, never on the PDF, every change is logged). The report shows income, expenses and result per cost centre, with CSV. DATEV files carry the cost centre in field KOST1. Without any cost centre no field appears anywhere.
- **Postal dispatch via LetterXpress** (off by default, dry-run mode, confirmation per mode change and per document; dunning automation only with an explicit setting).
- **API extras**: `updatedSince` and cursor pagination on lists, create + finalise + record payment in one call with a mandatory `Idempotency-Key` (24 h replay), bulk contacts (max. 100), bulk cancellation, gross-price input (a deviation of up to 1 cent per tax rate is balanced by a rounding amount, BT-114, so the amount due equals the gross target).
- **Berlin time**: invoice, due and delivery dates in the e-invoice (BT-2/BT-9/BT-72), the Skonto deadline date and end, the month and year boundaries of reports and the OSS year follow the Berlin calendar day; overdue status still counts UTC days, while dunning (interest start, due check) uses the Berlin calendar day.

### Status

In productive use since September 2026 for issuing real invoices. Everything listed above works and is covered by tests; e-invoices pass the official validators in every CI run. Not part of the project by design: balance sheet, payroll, inventory management beyond simple stock counts, and a full financial accounting (the bookkeeping core is a pre-recording for your tax advisor; the DATEV export hands data over as a file). The software computes the values for the ZM (§ 18a UStG), the VAT return and the OSS return (§ 18j UStG) but transmits nothing. See [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md) and the honest list of **[known limitations](docs/LIMITATIONEN.md)**.

## Documents workflow

Quote → order confirmation → delivery note → invoice, all linked:

1. Create a **quote** (draft, editable), send it — status moves `DRAFT → SENT`.
2. Mark it `ACCEPTED` (or convert it straight into an **order confirmation**).
3. **Convert** it into a **delivery note** (quantities from the quote/order, over-delivery blocked) and/or into an **invoice draft**.
4. Every conversion is recorded as a document relation; the **document chain** (visible on every quote/invoice/delivery-note page) shows the full lineage — quote → order confirmation → delivery note → invoice → payments/dunnings.
5. Billing status (none/partial/full) is derived from those relations, not stored.
6. Instead of (or alongside) a full invoice, bill a **partial invoice** (percentage/amount/selected lines) or a **down-payment invoice** from a quote/order confirmation, then close out with a **final invoice** — deposits and their tax are deducted automatically (§ 14 Abs. 5 UStG).

Same tools via MCP: `convert_document`, `create_delivery_note`, `set_document_status`, `duplicate_document`, `create_partial_invoice`, `create_downpayment_invoice`, `create_final_invoice`, `get_billing_state`. Details: [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md), limitations: [docs/LIMITATIONEN.md](docs/LIMITATIONEN.md).

### Let customers accept quotes online

On a quote's detail page (**Documents → quote**), under "Acceptance link", generate a link — the URL is shown **once** (copy button), and can't be retrieved again afterwards. The customer opens it without logging in, sees the quote and a PDF download, and can accept or reject it (name required, email/comment optional). On decision: status `ACCEPTED`/`REJECTED`, an internal notification email, and — depending on the setting under **Settings → Documents** — an automatic order confirmation or invoice draft. The link can be revoked at any time. For the `{{offer.link}}` placeholder in the quote email template, set `APP_BASE_URL` (`.env`) — otherwise it stays empty.

### Navigation and search
The start page first shows what was left of your income over the last months, then **"Das steht an"** (to do): counts and one button each for receipts to book, payments to match, missing receipts, overdue invoices, drafts, the next VAT return with its deadline and the cash book. Only items that need action are listed. With bookkeeping enabled, it then shows up to which month the books are complete. The sidebar has eleven areas (start, invoices, quotes and orders, receipts, bank, customers, projects, products, taxes, reports, settings); subpages appear only inside the area in use. A plus button creates new items from anywhere, amounts can be hidden, and the theme can follow the device or be set to light or dark. On a phone, a bottom bar leads to start, receipts, bank, invoices and the menu. The search field at the top (also ⌘K / Ctrl+K) finds pages (also by their former names), documents by number or customer, customers and products, and offers quick actions. **Alle Funktionen** (`/funktionen`) is an A to Z directory of everything the software can do, with the direct way there; names used by other invoicing tools work too, and it says plainly what is not included.

**Prepare VAT** (Steuern → Umsatzsteuer, with bookkeeping enabled) walks through the return step by step: book receipts, match payments, add missing receipts, check the figures, enter them in ELSTER yourself, close the period. Returns already filed in your previous software or by your tax advisor can be marked as "Schon woanders abgegeben" (filed elsewhere). The software sends nothing to the tax office.

A badge next to the version number tells you when a newer version is on GitHub (one request a day, no installation data sent; `UPDATE_CHECK=off` turns it off).

### Look and feel (Oberfläche)
All colours, radii, shadows and fonts are design tokens in the `@theme` block of `src/app/globals.css` (`paper`, `sheet`, `ink`, `pen`, `stamp`, `seal`, `ledger`, …); components use the token classes (`bg-sheet`, `text-ink-soft`, …) instead of raw colours. Dark mode follows the system setting (`prefers-color-scheme`) and can be fixed to light or dark in the menu. The fonts (Figtree and IBM Plex Mono) are bundled locally via `@fontsource` (SIL OFL), so no request goes to an external font service. Lists render as cards on narrow screens, charts measure their container and keep a readable 11–13 px label size, and keyboard focus is shown as a 2 px outline.

## Tech stack

Next.js 16 (App Router) · TypeScript (strict) · Prisma 6 · SQLite/PostgreSQL · TailwindCSS · Zod · Vitest.
Money as integer cents, quantities as integer milli-units, tax per EN-16931 group — see [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md).

## Quick start (solo / SQLite — no server needed)

Requirements: **Node.js ≥ 22.22.2** and npm; `unzip` only for `npm run validate:erechnung`.

```bash
git clone https://github.com/c-sakel/open-invoice-germany.git
cd open-invoice-germany
npm install
cp .env.example .env            # DATABASE_URL="file:./dev.db" is the default
npm run db:migrate              # create the schema
npm run db:seed                 # optional demo data
npm run dev                     # http://localhost:3000
```

The SQLite file lives at `prisma/dev.db` and belongs to you alone. On first start you create your admin account under **`/setup`** (after `npm run db:seed` there is a demo login `admin@example.com` / `demo1234` — please change it). For **production**: set `AUTH_SECRET` in `.env` (`openssl rand -base64 32`) and run behind HTTPS.

**Native production run without Docker** (`npm run build && npm start`): `AUTH_SECRET` is mandatory — the app refuses to sign sessions without it. Behind a TLS reverse proxy, forward `X-Forwarded-Proto` (the session cookie is only marked `Secure` for HTTPS; plain HTTP in a LAN works too). If your proxy cannot send that header, set `SESSION_COOKIE_SECURE=true`.

**In the app:** `Settings` (create company) → `Customers` → `New invoice` → add line items → **Finalise** (assigns the number, makes it GoBD-immutable) → **PDF** and **XRechnung** export. Full step-by-step guide: **[docs/ANLEITUNG.md](docs/ANLEITUNG.md)** (German).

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

Two named volumes hold the data next to `oig-db`: `oig-attachments` (document attachments, `ATTACHMENTS_DIR`) and `oig-archive` (write-once document archive, `ARCHIVE_DIR`). Back up all three.

**Upgrading from an image before 1.0.1** (it ran as root): the volumes still belong to root, and the container refuses to start with a hint. Change the owner once:

```bash
docker compose run --rm --user root --cap-add CHOWN --cap-add DAC_READ_SEARCH \
  --entrypoint chown app -R node:node /app/data
```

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

`docker-compose.yml` starts the app + PostgreSQL. XRechnung and ZUGFeRD are generated inside the app, no extra service needed. The Postgres schema lives in `prisma/schema.postgres.prisma` (model-identical, only a different datasource).

## Sending emails (E-Mail-Versand einrichten)

SMTP only — no built-in Resend/SES integration (see [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md)). Steps:

1. Go to **Einstellungen → E-Mail-Versand** and enter your SMTP host, port, security mode, credentials, and sender address.
2. `AUTH_SECRET` (see `.env.example`) also serves as the encryption key for the stored SMTP password — set it before configuring mail, and re-enter the password if you ever rotate `AUTH_SECRET`.
3. Click **Testmail senden** to verify the configuration before using it on real documents.
4. Under **Einstellungen → Vorlagen**, adjust the built-in email templates (subject/body/signature) per document type, or add your own; placeholders like `{{document.number}}` are listed in the editor.
5. Mail is sent as plain text; an optional HTML part (off by default, **Einstellungen → E-Mail → HTML-Version mitsenden**) is added alongside it. There is no delivery/bounce tracking (status stays `SENT`) — see [docs/LIMITATIONEN.md](docs/LIMITATIONEN.md) for the full list of email limitations.

## Tests

```bash
npm test          # Vitest: money, tax, number ranges, GoBD immutability, hash-chain, EN 16931
```

The integration tests prove, among other things, **gapless, immutable number ranges** and that finalised invoices cannot be edited.

## E-invoice validation

```bash
npm run validate:erechnung      # official Schematron rules, no Java
```

Validates the generated XRechnung against the **official Schematron rules** in pure Node via SaxonJS:
- **EN-16931 UBL Schematron** (ConnectingEurope) and
- **XRechnung CIUS / BR-DE** (official KoSIT config 3.0.2; requires `unzip`).

This is essentially the same Schematron check as the **[KoSIT validator](https://github.com/itplr-kosit/validator)** for local checks without Java. In CI the KoSIT validator is the **hard gate** for the same samples (including the XSD check). Fast core rules are part of `npm test`.

### Checking incoming invoices

The Docker image contains the KoSIT validator 1.6.3 (Apache-2.0, includes Saxon-HE under MPL 2.0) with the XRechnung configuration 3.0.2 (Apache-2.0) and the EN 16931 rules (EUPL-1.2, compatible with AGPL-3.0), run as a separate process with a trimmed OpenJDK 21 runtime (GPL-2.0 with Classpath Exception). The artefacts are downloaded at build time with fixed SHA-256 sums (`scripts/fetch-einvoice-validator.sh`, pins in `assets/einvoice-validation/pins.env`); licence texts and sources are listed in [assets/einvoice-validation/LICENSES/README.md](assets/einvoice-validation/LICENSES/README.md) and shipped in the image under `/opt/validator/LICENSES`. For a local run without Docker call the script once and set `EINVOICE_JAVA` (Java 17 or newer). `INCOMING_VALIDATION=off` disables the check.

The account retrieval uses the FinTS library `lib-fints` (LGPL-2.1-or-later), shipped as an unmodified npm package that can be replaced in `node_modules`; this is compatible with the AGPL-3.0 of this software. The bank directory (`src/domain/bank-directory/banks.json`) comes from hbci4java (LGPL-2.1-or-later); origin and licence text are next to it.

## Contributing

Contributions welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Please file legal corrections with a source (statute/BMF letter) against [COMPLIANCE.md](COMPLIANCE.md).

## Maintainer

Developed and maintained by [sakel-it.de](https://sakel-it.de).
Originally based on OpenInvoice Germany by [AutomationsManufaktur](https://automationsmanufaktur.de) ([original repository](https://github.com/automationsmanufaktur-labs/open-invoice-germany)); licence and copyright notices remain in effect.

## License

**[AGPL-3.0](LICENSE).** You may use, modify and self-host the software. Anyone who runs it as a network service must make the (modified) source available to its users — keeping the project free for everyone. Rationale for the licence choice: [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md#4-lizenz-empfehlung).
