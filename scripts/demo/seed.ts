/**
 * Vorfuehrdaten: eine erfundene Firma mit einem ganzen Jahr Betrieb (Rechnungen, Belege, Bank, Kasse, Projekte, Lager), angelegt
 * ueber dieselben Dienste wie in der Oberflaeche. Fuer Bilder und zum Ausprobieren, nie fuer eine Datenbank mit echten Daten:
 * Das Skript bricht ab, sobald eine Firma existiert.
 *
 *   npm run db:migrate && npm run db:demo
 *
 * DEMO_TODAY=JJJJ-MM-TT verschiebt das Ende des Zeitraums (Standard: heute).
 */
import { setClock } from "./clock";
import "dotenv/config";
import { randomUUID } from "node:crypto";
import PDFDocument from "pdfkit";
import { dbInternal } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { QUESTIONS } from "@/lib/procedure-doc/questions";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createCustomer } from "@/domain/customer/save";
import { createProduct } from "@/domain/product/save";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { createInvoiceSchema, createRecurringSchema } from "@/schemas";
import { createBusinessDocument } from "@/domain/document/create";
import { setQuoteStatus } from "@/domain/document/status";
import { createDeliveryNote } from "@/domain/delivery-note/create";
import { createRecurring } from "@/domain/recurring/create";
import { runDueRecurring } from "@/domain/recurring/run";
import { createDunning } from "@/domain/dunning/create";
import { saveProject } from "@/domain/project/manage";
import { saveTimeEntry, startTimer } from "@/domain/time/entries";
import { saveTask } from "@/domain/task/tasks";
import { createPortalLink } from "@/domain/portal/link";
import { savePortalSettings } from "@/domain/portal/settings";
import { setManualBalance } from "@/domain/forecast/balance";
import { bookStock } from "@/domain/stock/book";
import { saveLocation } from "@/domain/stock/locations";
import { saveCostCenter } from "@/domain/cost-center/manage";
import { createExpense } from "@/domain/expense/manage";
import { saveTravelEntry } from "@/domain/travel/entries";
import { completeAccountingSetup, previewAccountingSetup } from "@/domain/accounting/setup";
import { setAccountingEnabled } from "@/domain/accounting/settings";
import { setLedgerIban } from "@/domain/accounting/bank/money-accounts";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { confirmDatevMapping, getDatevSettings, saveDatevSettings } from "@/domain/export/datev/settings";
import { importBankStatement } from "@/domain/bank/import";
import { acceptBankProposal, openProposals } from "@/domain/accounting/bank/proposal";
import { assignBankTransaction } from "@/domain/accounting/bank/assign";
import { receiveIncomingInvoice } from "@/domain/incoming/receive";
import { updateIncomingInvoice } from "@/domain/incoming/update";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { bookIncomingInvoice } from "@/domain/accounting/incoming/book";
import { createCashBook } from "@/domain/accounting/cash/book";
import { addCashEntry } from "@/domain/accounting/cash/entry";
import { countCash } from "@/domain/accounting/cash/count";
import { createFixedAsset } from "@/domain/accounting/asset/create";
import { listAssetCandidates } from "@/domain/accounting/asset/read";
import { getVatReturn } from "@/domain/accounting/report/vat/report";
import { markReportSubmitted } from "@/domain/accounting/report/snapshot";
import { runScheduledJobs } from "@/domain/scheduler/runner";
import { closePeriod } from "@/domain/accounting/period";
import { approveProcedureDoc, saveAnswers } from "@/domain/procedure-doc/store";

const ACTOR = "admin@example.com";
const DAY_MS = 86_400_000;
const today = new Date(`${process.env.DEMO_TODAY ?? new Date().toISOString().slice(0, 10)}T09:30:00.000Z`);
const firstMonth = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 11, 1));
const iso = (d: Date): string => d.toISOString().slice(0, 10);
const plus = (d: Date, days: number): Date => new Date(d.getTime() + days * DAY_MS);
const ago = (days: number): Date => plus(today, -days);
/** Tag `day` im Monat `month` (0 = erster Monat des Zeitraums). */
const at = (month: number, day: number): Date => new Date(Date.UTC(firstMonth.getUTCFullYear(), firstMonth.getUTCMonth() + month, day, 9, 0, 0));

/** Vorgaenge des Jahres; laufen in der Reihenfolge ihres Datums. */
const plan: { on: Date; run: () => Promise<unknown> }[] = [];
const on = (date: Date, run: () => Promise<unknown>): void => void (date <= today && plan.push({ on: date, run }));

// ── Stammdaten ──────────────────────────────────────────────────────────────────────────────────────────────────

const OWN_IBAN = "DE02120300000000202051";
const IBANS = ["DE89370400440532013000", "DE02100100109307118603", "DE02500105170137075030", "DE02300209000106531065"] as const;

interface Buyer {
  key: string;
  name: string;
  street: string;
  zip: string;
  city: string;
  type?: "BUSINESS" | "CONSUMER";
  vatId?: string;
}
const BUYERS: readonly Buyer[] = [
  { key: "hotel", name: "Hotel Muster am See GmbH", street: "Uferpromenade 7", zip: "23683", city: "Scharbeutz", vatId: "DE111111117" },
  { key: "hv", name: "Hausverwaltung Beispiel GmbH", street: "Hafenstr. 12", zip: "20457", city: "Hamburg", vatId: "DE123456788" },
  { key: "gastro", name: "Altstadt Gastro Muster UG", street: "Am Sande 3", zip: "21335", city: "Lüneburg" },
  { key: "kita", name: "Kita Regenbogen Muster e. V.", street: "Schulweg 18", zip: "21339", city: "Lüneburg" },
  { key: "praxis", name: "Praxis Dr. Beispiel", street: "Bahnhofstr. 41", zip: "21423", city: "Winsen" },
  { key: "baecker", name: "Bäckerei Musterkorn", street: "Marktplatz 2", zip: "29525", city: "Uelzen" },
  { key: "familie", name: "Erika Musterfrau", street: "Gartenweg 4", zip: "21337", city: "Lüneburg", type: "CONSUMER" },
  { key: "yoga", name: "Studio Beispielhaft", street: "Grapengießerstr. 9", zip: "21335", city: "Lüneburg" },
];

interface Item {
  key: string;
  name: string;
  description?: string;
  no: string;
  unit: string;
  cents: number;
  stock?: { count: number; min: number; place: string; gtin: string };
}
const ITEMS: readonly Item[] = [
  { key: "meister", name: "Arbeitsstunde Meister", no: "L-100", unit: "HUR", cents: 7800 },
  { key: "geselle", name: "Arbeitsstunde Geselle", no: "L-110", unit: "HUR", cents: 6200 },
  { key: "anfahrt", name: "Anfahrt bis 30 km", no: "L-200", unit: "C62", cents: 4500 },
  { key: "maler", name: "Wandfläche streichen", description: "Abkleben, zweimal streichen, Endreinigung", no: "L-310", unit: "MTK", cents: 1290 },
  { key: "parkett", name: "Parkett schleifen und ölen", no: "L-320", unit: "MTK", cents: 3850 },
  { key: "wartung", name: "Wartungspauschale Gebäudetechnik", no: "L-400", unit: "C62", cents: 24900 },
  { key: "leuchte", name: "LED-Wandleuchte Modell Nord", no: "M-1010", unit: "C62", cents: 8900, stock: { count: 96, min: 20, place: "A-01", gtin: "4006381333931" } },
  { key: "schalter", name: "Lichtschalter weiß, Set", no: "M-1020", unit: "C62", cents: 1450, stock: { count: 130, min: 40, place: "A-02", gtin: "96385074" } },
  { key: "griff", name: "Türdrücker Edelstahl", no: "M-2010", unit: "C62", cents: 3490, stock: { count: 38, min: 30, place: "B-01", gtin: "5901234123457" } },
  { key: "farbe", name: "Wandfarbe matt, 10 l", no: "M-3010", unit: "C62", cents: 5990, stock: { count: 78, min: 12, place: "C-01", gtin: "4012345678901" } },
  { key: "oel", name: "Hartöl für Parkett, 2,5 l", no: "M-3020", unit: "C62", cents: 6450, stock: { count: 31, min: 8, place: "C-02", gtin: "9780201379624" } },
];

const ids = { buyer: new Map<string, string>(), item: new Map<string, string>(), project: new Map<string, string>(), supplier: new Map<string, string>(), center: new Map<string, string>(), person: new Map<string, string>() };
const need = (m: Map<string, string>, key: string): string => {
  const v = m.get(key);
  if (v === undefined) throw new Error(`Vorführdaten: ${key} fehlt`);
  return v;
};
let orgId = "";

// ── Bank: gesammelte Umsaetze, je Monat ein Kontoauszug ──────────────────────────────────────────────────────────

interface BankRow {
  on: Date;
  name: string;
  iban: string;
  text: string;
  /** Vorzeichen wie auf dem Auszug. */
  cents: number;
  category?: string;
}
const bankRows: BankRow[] = [];
const euro = (cents: number): string => (cents / 100).toFixed(2).replace(".", ",");
const csvDay = (d: Date): string => `${iso(d).slice(8, 10)}.${iso(d).slice(5, 7)}.${iso(d).slice(2, 4)}`;

function statement(rows: readonly BankRow[]): Uint8Array {
  const head = ["Auftragskonto", "Buchungstag", "Valutadatum", "Buchungstext", "Verwendungszweck", "Glaeubiger ID", "Mandatsreferenz", "Kundenreferenz (End-to-End)", "Sammlerreferenz", "Lastschrift Ursprungsbetrag", "Auslagenersatz Ruecklastschrift", "Beguenstigter/Zahlungspflichtiger", "Kontonummer/IBAN", "BIC (SWIFT-Code)", "Betrag", "Waehrung", "Info"];
  const body = rows.map((r) => [OWN_IBAN, csvDay(r.on), csvDay(r.on), r.cents > 0 ? "GUTSCHR. UEBERWEISUNG" : "ONLINE-UEBERWEISUNG", r.text, "", "", "NOTPROVIDED", "", "", "", r.name, r.iban, "", euro(r.cents), "EUR", "Umsatz gebucht"]);
  return Buffer.from([head, ...body].map((l) => l.map((c) => `"${c}"`).join(";")).join("\r\n"), "latin1");
}

/** Auszug einlesen; alles vor `settleBefore` ist schon zugeordnet, der Rest wartet mit Vorschlag auf die Bestaetigung. */
async function importMonth(from: Date, to: Date, settleBefore: Date): Promise<void> {
  const rows = bankRows.filter((r) => r.on >= from && r.on < to).sort((a, b) => a.on.getTime() - b.on.getTime());
  if (rows.length === 0) return;
  await importBankStatement(orgId, statement(rows), { actor: ACTOR, source: "UI", fileName: `Umsaetze-${iso(from).slice(0, 7)}.csv` });
  const where = { bookingDate: { lt: settleBefore } };
  for (const r of rows) {
    if (r.category === undefined || r.on >= settleBefore) continue;
    const tx = await dbInternal.bankTransaction.findFirst({ where: { orgId, status: "OPEN", remittance: r.text, amountCents: Math.abs(r.cents) }, select: { id: true } });
    if (tx) await assignBankTransaction(orgId, tx.id, { expectedAllocatedCents: 0, idempotencyKey: randomUUID(), assignments: [{ target: "CATEGORY", categoryKey: r.category, amountCents: Math.abs(r.cents) }] }, ACTOR, { createdBy: "user" });
  }
  const open = await openProposals(orgId, where);
  for (const [id, p] of await open.describe(open.ids)) {
    if (p.acceptable) await acceptBankProposal(orgId, id, p.fingerprint, ACTOR, { createdBy: "user" });
  }
}

// ── Ausgangsrechnungen ──────────────────────────────────────────────────────────────────────────────────────────

const line = (key: string, quantity: number, long?: string) => {
  const p = ITEMS.find((i) => i.key === key);
  if (!p) throw new Error(`Artikel ${key} fehlt`);
  return { productId: need(ids.item, key), description: p.name, ...(long ?? p.description ? { descriptionLong: long ?? p.description } : {}), articleNumber: p.no, quantityMilli: Math.round(quantity * 1000), unit: p.unit, unitNetPriceCents: p.cents, taxRate: 19, taxCategory: "S" as const };
};
type Line = [key: string, quantity: number, long?: string];

interface Sale {
  on: Date;
  buyer: string;
  subject: string;
  lines: Line[];
  /** Tage bis zur Zahlung; null = noch offen. */
  paidAfter: number | null;
  partCents?: number;
  project?: string;
  center?: string;
  draft?: boolean;
  skonto?: boolean;
}

async function sell(s: Sale): Promise<void> {
  const input = createInvoiceSchema.parse({
    customerId: need(ids.buyer, s.buyer),
    subject: s.subject,
    issueDate: iso(s.on),
    deliveryDate: iso(plus(s.on, -2)),
    dueDate: iso(plus(s.on, 14)),
    headerText: "Vielen Dank für deinen Auftrag. Wir berechnen die folgenden Leistungen:",
    ...(s.skonto ? { skonto1Permille: 20, skonto1Days: 7 } : {}),
    ...(s.project ? { projectId: need(ids.project, s.project) } : {}),
    ...(s.center ? { costCenterId: need(ids.center, s.center) } : {}),
    lines: s.lines.map(([k, q, long]) => line(k, q, long)),
  });
  const draft = await createDraftInvoice(orgId, input, { now: s.on });
  if (s.draft) return;
  const inv = await finalizeInvoice(draft.id, { now: s.on, actor: ACTOR });
  if (s.paidAfter === null) return;
  const buyer = BUYERS.find((b) => b.key === s.buyer);
  bankRows.push({ on: plus(s.on, s.paidAfter), name: buyer?.name ?? "", iban: IBANS[BUYERS.findIndex((b) => b.key === s.buyer) % IBANS.length] ?? IBANS[0], text: `Rechnung ${inv.number}`, cents: s.partCents ?? inv.grossTotalCents });
}

// ── Eingangsrechnungen ──────────────────────────────────────────────────────────────────────────────────────────

interface Supplier {
  name: string;
  street: string;
  city: string;
  category: string;
  taxCode: "VST19" | "VST7" | "NO_VST";
}
const SUPPLIERS: Readonly<Record<string, Supplier>> = {
  holz: { name: "Holzhandel Beispiel KG", street: "Industriestr. 20", city: "21337 Lüneburg", category: "WARENEINKAUF", taxCode: "VST19" },
  farben: { name: "Farben Muster Großhandel GmbH", street: "Gewerbering 8", city: "21079 Hamburg", category: "WARENEINKAUF", taxCode: "VST19" },
  elektro: { name: "Elektro Muster Großhandel", street: "Am Alten Gleis 2", city: "30179 Hannover", category: "WARENEINKAUF", taxCode: "VST19" },
  sub: { name: "Trockenbau Probe GbR", street: "Dorfstr. 33", city: "21365 Adendorf", category: "FREMDLEISTUNGEN", taxCode: "VST19" },
  miete: { name: "Gewerbehof Beispiel GmbH", street: "Lindenstr. 1", city: "21337 Lüneburg", category: "MIETE", taxCode: "VST19" },
  telefon: { name: "Telefon Muster AG", street: "Netzplatz 1", city: "53113 Bonn", category: "TELEFON", taxCode: "VST19" },
  leasing: { name: "Autoleasing Beispiel GmbH", street: "Ring 100", city: "38440 Wolfsburg", category: "KFZ_LEASING", taxCode: "VST19" },
  tanken: { name: "Tankstelle Muster", street: "Hamburger Str. 77", city: "21339 Lüneburg", category: "KFZ_BETRIEB", taxCode: "VST19" },
  software: { name: "Cloud Beispiel GmbH", street: "Serverweg 5", city: "10115 Berlin", category: "SOFTWARE", taxCode: "VST19" },
  buero: { name: "Büro Muster Versand", street: "Papierallee 12", city: "28195 Bremen", category: "BUEROBEDARF", taxCode: "VST19" },
  versicherung: { name: "Versicherung Beispiel AG", street: "Sicherheitsplatz 3", city: "50667 Köln", category: "VERSICHERUNGEN", taxCode: "NO_VST" },
  maschinen: { name: "Maschinen Muster GmbH", street: "Werkstr. 9", city: "33602 Bielefeld", category: "ANLAGE_BGA", taxCode: "VST19" },
};

function receiptPdf(s: Supplier, d: { number: string; on: Date; due: Date; text: string; net: number; tax: number }): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 60 });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c)).on("end", () => resolve(new Uint8Array(Buffer.concat(chunks)))).on("error", reject);
    const de = (x: Date): string => iso(x).split("-").reverse().join(".");
    doc.rect(0, 0, 596, 14).fill("#2f5d8a").fillColor("#1f2937");
    doc.font("Helvetica-Bold").fontSize(17).text(s.name, 60, 50);
    doc.font("Helvetica").fontSize(9).fillColor("#6b7280").text(`${s.street} · ${s.city}`);
    doc.fontSize(10).fillColor("#1f2937").text("Muster Handwerk GmbH\nLindenstr. 5\n21337 Lüneburg", 60, 130);
    doc.font("Helvetica-Bold").fontSize(15).text(`Rechnung ${d.number}`, 60, 230);
    doc.font("Helvetica").fontSize(10).text(`Rechnungsdatum: ${de(d.on)}\nFällig am: ${de(d.due)}`, 60, 256);
    const row = (y: number, l: string, r: string, bold = false): void => void doc.font(bold ? "Helvetica-Bold" : "Helvetica").text(l, 60, y, { width: 330 }).text(r, 400, y, { width: 135, align: "right" });
    row(320, "Leistung", "Betrag", true);
    doc.moveTo(60, 336).lineTo(535, 336).strokeColor("#cbd5e1").stroke();
    row(346, d.text, `${euro(d.net)} EUR`);
    doc.moveTo(60, 372).lineTo(535, 372).stroke();
    row(384, "Nettobetrag", `${euro(d.net)} EUR`);
    row(402, d.tax > 0 ? "Umsatzsteuer 19 %" : "Umsatzsteuerfrei nach § 4 Nr. 10 UStG", `${euro(d.tax)} EUR`);
    row(424, "Gesamtbetrag", `${euro(d.net + d.tax)} EUR`, true);
    doc.font("Helvetica").fontSize(9).fillColor("#6b7280").text(`Bitte überweise den Betrag bis zum ${de(d.due)} auf das Konto ${IBANS[0]}.`, 60, 480);
    doc.end();
  });
}

interface Buy {
  on: Date;
  from: string;
  text: string;
  net: number;
  paidAfter: number | null;
  /** false = liegt noch ungebucht im Eingang. */
  book?: boolean;
  project?: string;
  center?: string;
}
let receiptNo = 4100;

async function buy(b: Buy): Promise<void> {
  const s = SUPPLIERS[b.from];
  if (!s) throw new Error(`Lieferant ${b.from} fehlt`);
  const tax = s.taxCode === "VST19" ? Math.round(b.net * 0.19) : 0;
  const number = `${b.from.slice(0, 2).toUpperCase()}-${(receiptNo += 7)}`;
  const due = plus(b.on, 14);
  const pdf = await receiptPdf(s, { number, on: b.on, due, text: b.text, net: b.net, tax });
  const { id } = await receiveIncomingInvoice(orgId, pdf, { fileName: `${s.name.split(" ")[0]}-${number}.pdf`, channel: "UPLOAD", actor: ACTOR });
  await updateIncomingInvoice(
    orgId,
    id,
    {
      supplierContactId: need(ids.supplier, b.from),
      manual: { supplierName: s.name, number, issueDate: iso(b.on), dueDate: iso(due), grossCents: b.net + tax, netCents: b.net, taxCents: tax, taxes: [{ rateBasisPoints: tax > 0 ? 1900 : 0, netCents: b.net, taxCents: tax }], iban: IBANS[0], ibanConfirmed: true },
      ...(b.project ? { projectId: need(ids.project, b.project) } : {}),
      ...(b.center ? { costCenterId: need(ids.center, b.center) } : {}),
    },
    ACTOR,
  );
  if (b.book === false) return;
  await saveIncomingAllocation(orgId, id, { lines: [{ categoryKey: s.category, netCents: b.net, taxCode: s.taxCode, text: b.text }] }, ACTOR);
  await bookIncomingInvoice(orgId, id, { mode: "OPEN" }, ACTOR);
  if (b.paidAfter !== null) bankRows.push({ on: plus(b.on, b.paidAfter), name: s.name, iban: IBANS[0], text: `Rechnung ${number}`, cents: -(b.net + tax) });
}

// ── Ablauf ──────────────────────────────────────────────────────────────────────────────────────────────────────

async function masterData(): Promise<void> {
  const passwordHash = hashPassword("demo1234");
  ids.person.set("max", (await dbInternal.user.create({ data: { email: ACTOR, passwordHash, role: "INHABER" } })).id);
  const org = await dbInternal.organization.create({
    data: { legalName: "Muster Handwerk GmbH", addressLine1: "Lindenstr. 5", postalCode: "21337", city: "Lüneburg", country: "DE", vatId: "DE123456789", taxNumber: "33/123/45678", email: "info@muster-handwerk.example", phone: "+49 4131 999000", iban: OWN_IBAN, bic: "BYLADEM1001", bankName: "Muster Bank", electronicAddress: "info@muster-handwerk.example" },
    select: { id: true },
  });
  orgId = org.id;
  ids.person.set("erika", (await dbInternal.user.create({ data: { orgId, email: "erika@example.com", passwordHash, role: "MITARBEIT", lastLoginAt: ago(1) } })).id);
  await ensureOrgMasterdata(dbInternal, orgId);

  for (const b of BUYERS) {
    const c = await createCustomer(orgId, { type: b.type ?? "BUSINESS", name: b.name, addressLine1: b.street, postalCode: b.zip, city: b.city, vatId: b.vatId, email: `rechnung@${b.key}.example`, defaultPaymentTermsDays: 14 }, ACTOR);
    ids.buyer.set(b.key, c.id);
  }
  for (const [key, s] of Object.entries(SUPPLIERS)) {
    const c = await createCustomer(orgId, { type: "BUSINESS", name: s.name, addressLine1: s.street, postalCode: s.city.slice(0, 5), city: s.city.slice(6), email: `kontakt@${key}.example` }, ACTOR);
    ids.supplier.set(key, c.id);
  }

  const places = new Map<string, string>();
  for (const [code, name] of [["A-01", "Regal A, Fach 1"], ["A-02", "Regal A, Fach 2"], ["B-01", "Regal B, Fach 1"], ["C-01", "Farblager, links"], ["C-02", "Farblager, rechts"]] as const) places.set(code, (await saveLocation(orgId, null, { code, name })).id);
  for (const p of ITEMS) {
    const stock = p.stock ? { trackStock: true, minStockMilli: p.stock.min * 1000, gtin: p.stock.gtin, defaultLocationId: places.get(p.stock.place) } : {};
    const row = await createProduct(orgId, { name: p.name, description: p.description, articleNumber: p.no, unit: p.unit, netPriceCents: p.cents, taxRate: 19, taxCategory: "S", ...stock }, ACTOR);
    ids.item.set(p.key, row.id);
    if (p.stock) await bookStock(orgId, row.id, { type: "COUNT", quantityMilli: p.stock.count * 1000, locationId: places.get(p.stock.place), note: "Anfangsbestand" }, { actor: ACTOR });
  }
  for (const [number, name] of [["100", "Renovierung"], ["200", "Wartung und Service"]] as const) ids.center.set(number, (await saveCostCenter(orgId, null, { number, name }, ACTOR)).id);

  const project = async (key: string, v: Record<string, unknown>): Promise<void> => void ids.project.set(key, (await saveProject(orgId, v, ACTOR)).id);
  await project("hotel", { name: "Hotelzimmer renovieren", number: "P-07", customerId: need(ids.buyer, "hotel"), color: "blue", budgetMinutes: 160 * 60, budgetCents: 2_400_000, rateCents: 6800, startOn: iso(ago(75)), endOn: iso(plus(today, 30)) });
  await project("kita", { name: "Gruppenräume streichen", number: "P-08", customerId: need(ids.buyer, "kita"), color: "green", budgetCents: 680_000, rateCents: 6200, startOn: iso(ago(50)) });
  await project("praxis", { name: "Praxisumbau Empfang", number: "P-09", customerId: need(ids.buyer, "praxis"), color: "violet", budgetMinutes: 60 * 60, rateCents: 7200, startOn: iso(ago(24)) });
}

async function bookkeeping(): Promise<void> {
  const start = iso(firstMonth);
  const firstYear = firstMonth.getUTCFullYear();
  const years = Array.from({ length: today.getUTCFullYear() - firstYear + 1 }, (_, i) => ({ year: firstYear + i, taxation: "SOLL", completeness: "COMPLETE" }));
  const base = { chart: "SKR03", bookkeepingStart: start, years, vatPeriod: "MONTH", permanentExtension: false, creditorMode: "COLLECTIVE", openingBalances: [{ accountNumber: 1200, cents: 1_850_000, side: "D" }] };
  const { gaps } = await previewAccountingSetup(orgId, { ...base, missingAccounts: [] });
  const missingAccounts = [
    ...gaps.system.map((g, i) => ({ systemKey: g.systemKey, number: 9600 + i, name: g.name })),
    ...gaps.datev.map((g) => ({ number: g.number, name: `Konto ${g.number}`, kind: g.kind })),
  ];
  await completeAccountingSetup(orgId, { ...base, missingAccounts }, ACTOR);
  await saveDatevSettings(orgId, { consultantNumber: 1001, clientNumber: 1 }, ACTOR);
  await confirmDatevMapping(orgId, "Zuordnung mit der Kanzlei geprüft", ACTOR);
  await setAccountingEnabled(orgId, true, ACTOR, { env: { ACCOUNTING_ENABLE: "1" } });
  const bank = (await getDatevSettings(orgId)).bankAccount;
  if (bank) await setLedgerIban(orgId, { accountNumber: bank, iban: OWN_IBAN }, ACTOR);
}

/** Wiederkehrendes und je Monat ein paar Auftraege. */
function planYear(): void {
  const jobs: Omit<Sale, "on" | "paidAfter">[] = [
    { buyer: "hotel", subject: "Renovierung Zimmer 101 bis 104", lines: [["meister", 38], ["geselle", 62], ["maler", 210], ["farbe", 4]], center: "100" },
    { buyer: "hv", subject: "Treppenhaus Hafenstr. 12", lines: [["geselle", 44], ["maler", 180], ["leuchte", 6]], center: "100" },
    { buyer: "gastro", subject: "Gastraum Parkett", lines: [["parkett", 96], ["oel", 2], ["anfahrt", 2]], center: "100" },
    { buyer: "praxis", subject: "Türen und Beschläge", lines: [["meister", 12], ["griff", 2], ["anfahrt", 1]], center: "100" },
    { buyer: "baecker", subject: "Ladenbeleuchtung", lines: [["geselle", 16], ["leuchte", 4], ["schalter", 8], ["anfahrt", 1]], center: "200" },
    { buyer: "familie", subject: "Wohnzimmer und Flur", lines: [["maler", 84], ["geselle", 9], ["anfahrt", 1]], center: "100" },
    { buyer: "yoga", subject: "Dielen schleifen", lines: [["parkett", 58], ["oel", 1], ["anfahrt", 1]], center: "100" },
    { buyer: "kita", subject: "Reparaturen Außenbereich", lines: [["meister", 9], ["geselle", 14], ["anfahrt", 2]], center: "200" },
  ];
  const factor = [0.72, 0.8, 0.95, 1.05, 1.1, 1.2, 0.9, 0.85, 1.15, 1.25, 1.3, 1];
  for (let m = 0; m < 12; m++) {
    for (let k = 0; k < 4; k++) {
      const job = jobs[(m * 3 + k * 2 + (k > 1 ? 1 : 0)) % jobs.length];
      if (!job) continue;
      const date = at(m, 4 + k * 7);
      if (date > ago(9)) continue;
      const scaled = job.lines.map(([key, q, l]): Line => [key, ITEMS.find((i) => i.key === key)?.stock ? q : Math.max(1, Math.round(q * (factor[m] ?? 1))), l]);
      // Die letzten sechs Wochen zeigen alles nebeneinander: bezahlt, offen, ueberfaellig.
      const age = Math.round((today.getTime() - date.getTime()) / DAY_MS);
      const open = (age > 20 && age < 32 && k > 1) || (age <= 14 && k !== 0);
      on(date, () => sell({ ...job, on: date, lines: scaled, paidAfter: open ? null : 6 + ((m * 5 + k * 3) % 9) }));
    }
    const monthly: [number, string, string, number][] = [[1, "miete", "Miete Werkstatt und Büro", 145_000], [3, "telefon", "Telefon und Internet", 8990], [5, "leasing", "Leasingrate Transporter", 38_900], [8, "software", "Software für Büro und Planung", 6900], [12, "tanken", "Diesel, Sammelrechnung", 31_200 + m * 740]];
    for (const [day, from, text, net] of monthly) on(at(m, day), () => buy({ on: at(m, day), from, text, net, paidAfter: 4 }));
    on(at(m, 9), () => buy({ on: at(m, 9), from: "holz", text: "Parkett und Leisten", net: Math.round(118_000 * (factor[m] ?? 1)), paidAfter: 10, center: "100" }));
    on(at(m, 14), () => buy({ on: at(m, 14), from: "farben", text: "Wandfarbe, Abdeckmaterial", net: Math.round(64_000 * (factor[m] ?? 1)), paidAfter: 9, center: "100" }));
    on(at(m, 18), () => buy({ on: at(m, 18), from: "sub", text: "Trockenbau nach Aufmaß", net: Math.round(640_000 * (factor[m] ?? 1)), paidAfter: 12, center: "100" }));
    if (m % 3 === 1) on(at(m, 20), () => buy({ on: at(m, 20), from: "elektro", text: "Leuchten und Schalter", net: 92_400, paidAfter: 11, center: "200" }));
    if (m % 4 === 2) on(at(m, 22), () => buy({ on: at(m, 22), from: "buero", text: "Papier, Toner, Ordner", net: 14_360, paidAfter: 6 }));
    if (m === 2) on(at(m, 6), () => buy({ on: at(m, 6), from: "versicherung", text: "Betriebshaftpflicht, Jahresbeitrag", net: 128_400, paidAfter: 8 }));
    bankRows.push({ on: at(m, 27), name: "Muster Bank", iban: IBANS[1], text: `Kontoführung ${iso(at(m, 27)).slice(0, 7)}`, cents: -1290, category: "BANKGEBUEHREN" });
  }
  on(at(10, 3), () => sell({ on: at(10, 3), buyer: "hotel", subject: "Renovierung Speisesaal", lines: [["meister", 34], ["geselle", 70], ["maler", 260], ["farbe", 5]], paidAfter: 12, center: "100" }));
  on(at(11, 1), () => sell({ on: at(11, 1), buyer: "hv", subject: "Fassade Innenhof", lines: [["meister", 30], ["geselle", 64], ["maler", 240]], paidAfter: 5, center: "100" }));
  on(at(3, 11), () => buy({ on: at(3, 11), from: "maschinen", text: "Parkettschleifmaschine Profi 300", net: 489_000, paidAfter: 7 }));
}

/** Was auf den Bildern gerade passiert: offene Vorschlaege, neue Belege, Angebote, Projekte, Aufgaben. */
function planPresent(): void {
  const contract = (key: string, title: string, buyer: string, item: string, quantity: number, interval: "MONTHLY" | "QUARTERLY"): void =>
    on(at(1, 2), () => createRecurring(orgId, createRecurringSchema.parse({ customerId: need(ids.buyer, buyer), title, interval, startDate: iso(at(1, 2)), autoFinalize: true, autoSend: false, lines: [line(item, quantity)] }), ACTOR).then((r) => (ids.project.set(`abo-${key}`, r.id), r)));
  contract("hotel", "Wartungsvertrag Haustechnik", "hotel", "wartung", 1, "MONTHLY");
  contract("hv", "Hausmeisterservice Hafenstraße", "hv", "geselle", 12, "MONTHLY");
  contract("praxis", "Quartalswartung Praxis", "praxis", "wartung", 1, "QUARTERLY");

  const quote = (days: number, buyer: string, subject: string, lines: Line[], status: "DRAFT" | "SENT" | "ACCEPTED" | "REJECTED", kind: "ANGEBOT" | "AUFTRAGSBESTAETIGUNG" = "ANGEBOT", project?: string): void =>
    on(ago(days), async () => {
      const q = await createBusinessDocument(orgId, { kind, customerId: need(ids.buyer, buyer), subject, validUntil: iso(plus(ago(days), 30)), headerText: "Gern bieten wir dir folgende Leistungen an:", ...(project ? { projectId: need(ids.project, project) } : {}), lines: lines.map(([k, n, l]) => line(k, n, l)) }, { actor: ACTOR });
      if (status !== "DRAFT") await setQuoteStatus(orgId, q.id, "SENT", { actor: ACTOR });
      if (status === "ACCEPTED" || status === "REJECTED") await setQuoteStatus(orgId, q.id, status, { actor: ACTOR });
    });
  quote(82, "hotel", "Renovierung Zimmer 201 bis 208", [["meister", 60], ["geselle", 100], ["maler", 420], ["leuchte", 16]], "ACCEPTED", "ANGEBOT", "hotel");
  quote(54, "kita", "Gruppenräume streichen", [["maler", 310], ["geselle", 28], ["farbe", 12]], "ACCEPTED", "ANGEBOT", "kita");
  quote(40, "gastro", "Terrassendielen erneuern", [["geselle", 36], ["parkett", 48]], "REJECTED");
  quote(27, "praxis", "Umbau Empfang", [["meister", 24], ["geselle", 30], ["leuchte", 5], ["griff", 4]], "ACCEPTED", "ANGEBOT", "praxis");
  quote(9, "baecker", "Backstube streichen", [["maler", 190], ["farbe", 6], ["anfahrt", 2]], "SENT");
  quote(4, "hv", "Kellertüren austauschen", [["meister", 14], ["griff", 12]], "SENT");
  quote(1, "familie", "Dachzimmer ausbauen", [["geselle", 40], ["maler", 65]], "DRAFT");
  on(ago(6), () => createDeliveryNote(orgId, { customerId: need(ids.buyer, "hotel"), deliveryDate: iso(ago(6)), lines: [{ description: "LED-Wandleuchte Modell Nord", articleNumber: "M-1010", quantityMilli: 8000, unit: "C62" }] }, { actor: ACTOR }));

  // Zeiten: Werktage der letzten Wochen, heute laeuft die Uhr.
  const work: [string, string, number][] = [["hotel", "Zimmer 201 spachteln und schleifen", 450], ["hotel", "Zimmer 202 streichen", 420], ["kita", "Gruppenraum Blau streichen", 300], ["hotel", "Leuchten montieren", 255], ["praxis", "Empfangstheke aufbauen", 390], ["hotel", "Zimmer 203 streichen", 465]];
  for (let d = 46; d >= 1; d--) {
    const day = ago(d);
    if ([0, 6].includes(day.getUTCDay())) continue;
    for (const offset of d % 3 === 0 ? [0, 2] : [0]) {
      const w = work[(d + offset) % work.length];
      if (!w) continue;
      on(day, () => saveTimeEntry(orgId, { projectId: need(ids.project, w[0]), day: iso(day), minutes: offset === 0 ? w[2] : 90, activity: w[1] }, need(ids.person, d % 5 === 0 ? "erika" : "max")));
    }
  }
  on(today, () => startTimer(orgId, { projectId: need(ids.project, "hotel"), activity: "Zimmer 205 streichen" }, need(ids.person, "max"), new Date(today.getTime() - 82 * 60_000)));

  on(ago(7), () => sell({ on: ago(7), buyer: "hotel", subject: "Renovierung Zimmer 201 bis 204, erster Abschnitt", lines: [["meister", 22], ["geselle", 48], ["maler", 196], ["leuchte", 8]], paidAfter: null, project: "hotel", center: "100", skonto: true }));
  on(ago(5), () => sell({ on: ago(5), buyer: "kita", subject: "Gruppenraum Blau", lines: [["maler", 118], ["geselle", 11], ["farbe", 5]], paidAfter: 3, project: "kita", center: "100" }));
  on(ago(0), () => sell({ on: ago(0), buyer: "praxis", subject: "Umbau Empfang", lines: [["meister", 12, "Theke aufbauen, Anschlüsse setzen"], ["geselle", 16], ["leuchte", 5], ["griff", 4]], paidAfter: null, draft: true, project: "praxis" }));
  on(ago(12), () => buy({ on: ago(12), from: "farben", text: "Wandfarbe Hotel, Zimmer 201 bis 208", net: 88_240, paidAfter: 10, project: "hotel", center: "100" }));
  on(ago(3), () => buy({ on: ago(3), from: "holz", text: "Eichenleisten und Parkettkleber", net: 47_350, paidAfter: null, book: false }));
  on(ago(2), () => buy({ on: ago(2), from: "elektro", text: "Wandleuchten und Schalter", net: 63_900, paidAfter: null, book: false }));
  on(ago(1), () => buy({ on: ago(1), from: "buero", text: "Toner und Versandtaschen", net: 8_740, paidAfter: null, book: false }));
  on(ago(3), async () => void bankRows.push({ on: ago(2), name: "Tankstelle Muster", iban: IBANS[2], text: "Kartenzahlung Tankstelle", cents: -8_460 }));

  const task = (title: string, due: number, repeat?: "MONTHLY" | "QUARTERLY" | "YEARLY"): void => on(ago(8), () => saveTask(orgId, { title, dueOn: iso(plus(today, due)), ...(repeat ? { repeat } : {}) }, ACTOR));
  task("Angebot Backstube nachfassen", 0);
  task("Material für Zimmer 205 bestellen", 1);
  task("Umsatzsteuer-Voranmeldung abgeben", 12, "MONTHLY");
  task("Transporter zur Inspektion", 20, "YEARLY");

  on(ago(30), () => createExpense(orgId, { name: "Miete Werkstatt und Büro", interval: "MONTHLY", amountCents: 172_550, nextDue: iso(plus(today, 16)) }, null, ACTOR));
  on(ago(30), () => createExpense(orgId, { name: "Leasingrate Transporter", interval: "MONTHLY", amountCents: 46_291, nextDue: iso(plus(today, 20)), cancelNote: "Vertrag endet im Mai" }, null, ACTOR));
  on(ago(30), () => createExpense(orgId, { name: "Betriebshaftpflicht", interval: "YEARLY", amountCents: 128_400, nextDue: iso(plus(today, 80)) }, null, ACTOR));
  on(ago(4), () => saveTravelEntry(orgId, { kind: "DRIVE", day: iso(ago(4)), fromPlace: "Lüneburg", toPlace: "Scharbeutz", purpose: "Abnahme Zimmer 201 bis 204", customerId: need(ids.buyer, "hotel"), km: 118, roundTrip: true }, ACTOR));

  on(ago(40), async () => {
    const { id: cashBookId } = await createCashBook(orgId, { name: "Barkasse Werkstatt" }, ACTOR);
    const cash = (days: number, direction: "IN" | "OUT", amountCents: number, categoryKey: string, text: string): void => on(ago(days), () => addCashEntry(orgId, { cashBookId, date: iso(ago(days)), direction, amountCents, categoryKey, text, idempotencyKey: randomUUID() }, ACTOR));
    cash(39, "IN", 30_000, "PRIVATEINLAGE", "Wechselgeld eingelegt");
    cash(31, "IN", 17_850, "EINNAHME_19", "Kleinreparatur bar bezahlt");
    cash(26, "OUT", 2_380, "BUEROBEDARF", "Briefmarken und Stifte");
    cash(19, "IN", 9_520, "EINNAHME_19", "Türschloss getauscht");
    cash(11, "OUT", 4_165, "WARENEINKAUF", "Dübel und Schrauben");
    cash(3, "IN", 23_800, "EINNAHME_19", "Regal montiert");
    on(ago(1), () => countCash(orgId, { cashBookId, date: iso(ago(1)), countedCents: 74_625, idempotencyKey: randomUUID() }, ACTOR));
  });
}

async function runPlan(): Promise<void> {
  // Eintraege duerfen weitere Eintraege anlegen (Kasse), deshalb jedes Mal der naechste nach Datum.
  let month = 0;
  const steps = new Map<number, Date>(Array.from({ length: 12 }, (_, m) => [m, at(m + 1, 1)]));
  while (plan.length > 0) {
    plan.sort((a, b) => a.on.getTime() - b.on.getTime());
    const next = plan[0]!;
    const due = steps.get(month);
    if (due !== undefined && next.on >= due) {
      await monthEnd(month, due);
      month += 1;
      continue;
    }
    plan.shift();
    setClock(next.on);
    await next.run();
  }
  setClock(ago(0));
  await runDueRecurring();
  await runPostingTasks({ actor: "system" });
  await importMonth(at(11, 1), plus(today, 1), ago(8));
}

async function monthEnd(month: number, due: Date): Promise<void> {
  setClock(due);
  await runDueRecurring();
  for (const inv of await dbInternal.invoice.findMany({ where: { orgId, recurringInvoiceId: { not: null }, status: "FINALIZED", issueDate: { gte: at(month, 1), lt: due } }, select: { number: true, grossTotalCents: true, customer: { select: { name: true } }, issueDate: true } })) {
    bankRows.push({ on: plus(inv.issueDate ?? due, 5), name: inv.customer?.name ?? "", iban: IBANS[2], text: `Rechnung ${inv.number}`, cents: inv.grossTotalCents });
  }
  await runPostingTasks({ actor: "system" });
  await importMonth(at(month, 1), due, due);
  console.log(`  ${iso(at(month, 1)).slice(0, 7)} fertig`);
}

async function finish(): Promise<void> {
  // Die Beispielbank liefert keinen Saldo mit, deshalb einmal von Hand.
  await setManualBalance(orgId, 4_138_620, ACTOR);
  // Mahnungen zu dem, was wirklich ueberfaellig ist.
  const overdue = await dbInternal.invoice.findMany({ where: { orgId, status: { in: ["FINALIZED", "PARTIALLY_PAID"] }, dueDate: { lt: ago(8) } }, orderBy: { dueDate: "asc" }, select: { id: true } });
  for (const inv of overdue.slice(0, 2)) await createDunning(inv.id, { actor: ACTOR, orgId });

  const [asset] = (await listAssetCandidates(orgId)).filter((c) => c.amountCents >= 480_000);
  if (asset) await createFixedAsset(orgId, { source: "LINE", acquisitionLineId: asset.lineId, name: "Parkettschleifmaschine Profi 300", group: "OTHER", method: "LINEAR", usefulLifeMonths: 96, idempotencyKey: randomUUID() }, ACTOR);

  for (let m = 0; m < 9; m++) {
    const d = at(m, 1);
    await closePeriod(orgId, d.getUTCFullYear(), d.getUTCMonth() + 1, ACTOR).catch((e: unknown) => console.log(`  Monat ${iso(d).slice(0, 7)} bleibt offen: ${e instanceof Error ? e.message : String(e)}`));
  }

  for (let m = 0; m < 11; m++) {
    const d = at(m, 1);
    const year = d.getUTCFullYear();
    const periodKey = iso(d).slice(5, 7);
    const vat = await getVatReturn(orgId, { year, period: periodKey });
    await markReportSubmitted(orgId, { kind: "USTVA", year, periodKey, formYear: year, valuesSha256: vat.valuesSha256, confirm: true, idempotencyKey: randomUUID() }, ACTOR);
  }

  // Kundencenter mit einem gueltigen Link fuer das Hotel; der Link wird verschluesselt abgelegt und braucht dafuer AUTH_SECRET.
  await savePortalSettings(orgId, { enabled: true }, ACTOR);
  if (process.env.AUTH_SECRET) {
    const portal = await createPortalLink(orgId, need(ids.buyer, "hotel"), {}, { actor: ACTOR, baseUrl: process.env.APP_BASE_URL || "http://localhost:3000" });
    console.log(`Kundencenter Hotel Muster am See: ${portal.url}`);
  }

  const answers: Record<string, string | string[]> = {};
  const given: Record<string, string | string[]> = { business: "Renovierung und Gebäudeservice für Betriebe und Privathaushalte", profit: "BALANCE", staff: "MEDIUM", sites: "ONE", responsible: "Max Muster", hasDeputy: "YES", deputy: "Erika Beispiel", inWays: ["MAIL", "PAPER"], scan: "ALL", hosting: "OFFICE", backupRhythm: "DAILY", backupWho: "Erika Beispiel", restoreDone: "YES", restoreDate: iso(ago(35)), emergency: "IT-Service Muster", advisor: "YES", advisorName: "Kanzlei Beispiel", payroll: "Kanzlei Beispiel", before: "PAPER", beforeUntil: iso(plus(firstMonth, -1)) };
  for (const q of QUESTIONS) {
    if (q.showIf && !q.showIf(answers)) continue;
    answers[q.key] = given[q.key] ?? (q.kind === "multi" ? (q.options ?? []).slice(0, 1).map((o) => o.value) : q.kind === "choice" ? (q.options?.[0]?.value ?? "") : q.kind === "date" ? iso(ago(60)) : (q.placeholder ?? "Ordner im Büro").replace(/^z\. B\. /, ""));
  }
  await saveAnswers(orgId, answers, ACTOR);
  await approveProcedureDoc(orgId, { version: 1, name: "Max Muster", validFrom: iso(ago(5)), reason: "Erste Fassung", confirmed: true }, ACTOR);
  // Was sonst nachts laeuft: Archiv, Pruefungen, Kontrollen, Meldungen.
  process.env.ARCHIVE_JOB_BATCH = "200";
  await runScheduledJobs({ jobs: ["archive", "audit", "controls", "notifications"], trigger: "MANUAL" });
}

async function main(): Promise<void> {
  if (await dbInternal.organization.findFirst({ select: { id: true } })) throw new Error("In dieser Datenbank gibt es schon eine Firma. Vorführdaten nur in eine leere Datenbank.");
  setClock(firstMonth);
  await masterData();
  await bookkeeping();
  planYear();
  planPresent();
  await runPlan();
  await finish();
  console.log("Vorführdaten fertig. Anmeldung: admin@example.com / demo1234");
}

main()
  .catch((e: unknown) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => dbInternal.$disconnect());
