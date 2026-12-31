/**
 * Ueberweisungsdatei: Auswahl, Sperren, Skonto, geaenderte IBAN, Schutz vor doppeltem Export, Ruecknahme, bezahlt erst durch
 * die Bankzahlung, Mandantentrennung. Testjahr 2471.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import fs, { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { assignBankTransaction } from "@/domain/accounting/bank/assign";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { bookIncomingInvoice } from "@/domain/accounting/incoming/book";
import { receiveIncomingInvoice } from "@/domain/incoming/receive";
import { getOrder, listOrders, orderFile, orderOfReceipt, prepareOrder, revertOrder } from "@/domain/transfer/orders";
import { listPayables, payablesById } from "@/domain/transfer/payables";
import { mkAccountingTx, mkBankAccountingOrg, TEST_IBANS, type BankAccountingOrg } from "../helpers/bank-accounting";
import { mkIncoming } from "../helpers/accounting-incoming";

const NOW = new Date("2471-03-10T10:00:00.000Z");
const TODAY = "2471-03-10";
const BASE = fs.readFileSync(path.resolve(__dirname, "../fixtures/incoming/gen-base-ubl.xml"), "utf8");

let tmp = "";
let prevDir: string | undefined;
let o: BankAccountingOrg;
let other: BankAccountingOrg;
let seq = 0;

interface Opts {
  gross?: number;
  iban?: string | null;
  confirmed?: boolean;
  supplier?: string;
  docType?: "INVOICE" | "RECEIPT" | "CREDIT_NOTE";
  currency?: string;
  org?: string;
}
async function receipt(x: Opts = {}): Promise<string> {
  seq += 1;
  const gross = x.gross ?? 11900;
  const supplierName = x.supplier ?? `Lieferant ${randomUUID().slice(0, 8)} KG`;
  const manual = { supplierName, number: `R-${seq}`, issueDate: "2471-03-01", dueDate: "2471-03-20", currency: x.currency ?? "EUR", grossCents: gross, ...(x.iban === null ? {} : { iban: x.iban ?? TEST_IBANS.B, ibanConfirmed: x.confirmed ?? true }) };
  return mkIncoming(x.org ?? o.orgId, { issueDate: null, grossCents: null, currency: null, number: null, supplierName: null, docType: x.docType, manualJson: JSON.stringify(manual) });
}
/** E-Rechnung mit Skontobedingung (Datei). */
async function skontoInvoice(): Promise<string> {
  seq += 1;
  const xml = BASE.replace("<cbc:ID>RE-2026-0001</cbc:ID>", `<cbc:ID>S-${seq}</cbc:ID>`)
    .replace(/<cbc:IssueDate>[^<]*</, "<cbc:IssueDate>2471-03-05<")
    .replace(/<cbc:DueDate>[^<]*</, "<cbc:DueDate>2471-04-04<")
    .replace(/<cac:PaymentTerms>[\s\S]*?<\/cac:PaymentTerms>/, "")
    .replace(/<cac:TaxTotal>/, "<cac:PaymentTerms><cbc:Note>#SKONTO#TAGE=14#PROZENT=2.00#\n</cbc:Note></cac:PaymentTerms><cac:TaxTotal>");
  return (await receiveIncomingInvoice(o.orgId, Buffer.from(xml), { fileName: `s${seq}.xml`, channel: "UPLOAD", actor: "test", now: NOW })).id;
}
const item = (incomingInvoiceId: string, more: { skonto?: boolean; ibanConfirmed?: boolean } = {}) => ({ incomingInvoiceId, skonto: false, ibanConfirmed: false, ...more });
const prepare = (items: ReturnType<typeof item>[], expectedTotalCents: number, more: object = {}, orgId = o.orgId) => prepareOrder(orgId, { requestKey: randomUUID(), executionDay: TODAY, expectedTotalCents, items, ...more }, "test", NOW);

beforeAll(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "transfer-"));
  prevDir = process.env.ARCHIVE_DIR;
  process.env.ARCHIVE_DIR = tmp;
  o = await mkBankAccountingOrg({ year: 2471 });
  other = await mkBankAccountingOrg({ year: 2471 });
  await dbInternal.organization.updateMany({ where: { id: { in: [o.orgId, other.orgId] } }, data: { iban: TEST_IBANS.A, accountHolder: "Musterbetrieb Müller" } });
});
beforeEach(() => resetRateLimits());
afterAll(async () => {
  if (prevDir === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = prevDir;
  await fsp.rm(tmp, { recursive: true, force: true });
});

describe("Ueberweisungsdatei", () => {
  it("erstellt die Datei, bucht nichts und liefert sie immer gleich aus", async () => {
    const [a, b] = [await receipt({ gross: 11900 }), await receipt({ gross: 5050, iban: "AT611904300234573201" })];
    const entries = await dbInternal.journalEntry.count({ where: { orgId: o.orgId } });
    const { id, created } = await prepare([item(a), item(b)], 16950);
    expect(created).toBe(true);
    const order = await getOrder(o.orgId, id);
    expect(order).toMatchObject({ status: "PREPARED", totalCents: 16950, itemCount: 2, executionDay: TODAY, debtorName: "Musterbetrieb Mueller", debtorIban: TEST_IBANS.A });
    expect(order.items.map((i) => [i.incomingInvoiceId, i.amountCents, i.state])).toEqual([[a, 11900, "PREPARED"], [b, 5050, "PREPARED"]]);
    const file = await orderFile(o.orgId, id);
    expect(file.fileName).toMatch(/^Ueberweisungen-2471-03-10-[0-9A-F]{6}\.xml$/);
    const xml = file.bytes.toString("utf8");
    expect(xml).toContain('<InstdAmt Ccy="EUR">50.50</InstdAmt>');
    expect(xml).toContain("<CtrlSum>169.50</CtrlSum>");
    expect((await orderFile(o.orgId, id)).bytes.equals(file.bytes)).toBe(true);
    // Nichts gebucht, Belegstatus unveraendert.
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } })).toBe(entries);
    expect((await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: a } })).status).toBe("NEW");
    expect(await orderOfReceipt(o.orgId, a)).toMatchObject({ orderId: id, amountCents: 11900 });
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: o.orgId, entity: "PAYMENT_ORDER", entityId: id } });
    expect(log.diffJson).not.toContain(TEST_IBANS.B);
    expect((await verifyOrgChain(o.orgId, "UI")).valid).toBe(true);
  });

  it("nimmt einen Beleg nur einmal auf, auch bei gleichzeitigem Absenden", async () => {
    const a = await receipt();
    await prepare([item(a)], 11900);
    await expect(prepare([item(a)], 11900)).rejects.toThrow(/schon vorbereitet/);
    const b = await receipt();
    const results = await Promise.allSettled([prepare([item(b)], 11900), prepare([item(b)], 11900), prepare([item(b)], 11900)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await dbInternal.paymentOrderItem.count({ where: { incomingInvoiceId: b } })).toBe(1);
  });

  it("gleicher Anfrageschluessel ergibt denselben Sammler; mit anderer Auswahl eine Meldung", async () => {
    const [a, b] = [await receipt(), await receipt()];
    const requestKey = randomUUID();
    const first = await prepare([item(a)], 11900, { requestKey });
    expect(await prepare([item(a)], 11900, { requestKey })).toEqual({ id: first.id, created: false });
    await expect(prepare([item(b)], 11900, { requestKey })).rejects.toThrow(/neu laden/);
  });

  it("Ruecknahme gibt die Belege frei und sperrt die Datei; einzeln und ganz", async () => {
    const [a, b] = [await receipt(), await receipt()];
    const { id } = await prepare([item(a), item(b)], 23800);
    const first = (await getOrder(o.orgId, id)).items[0]!;
    await revertOrder(o.orgId, id, first.id, "test", NOW);
    expect((await getOrder(o.orgId, id)).items.map((i) => i.state)).toEqual(["RELEASED", "PREPARED"]);
    await expect(orderFile(o.orgId, id)).rejects.toThrow(/zurückgenommen/);
    await prepare([item(a)], 11900);
    await expect(prepare([item(b)], 11900)).rejects.toThrow(/schon vorbereitet/);
    await revertOrder(o.orgId, id, null, "test", NOW);
    expect((await getOrder(o.orgId, id)).status).toBe("REVERTED");
    await prepare([item(b)], 11900);
    // Zweites Zuruecknehmen aendert nichts, auch nicht an der neuen Datei.
    await revertOrder(o.orgId, id, null, "test", NOW);
    expect(await orderOfReceipt(o.orgId, b)).not.toBeNull();
  });

  it("geaenderte Bankverbindung nur mit Bestaetigung", async () => {
    const supplier = "Wechselkonto Handel GmbH";
    await receipt({ supplier, iban: TEST_IBANS.B });
    const next = await receipt({ supplier, iban: TEST_IBANS.C });
    const [p] = await payablesById(o.orgId, [next], NOW);
    expect(p!.ibanChanged).toEqual({ previousIban: TEST_IBANS.B });
    await expect(prepare([item(next)], 11900)).rejects.toThrow(/Bankverbindung hat sich geändert/);
    const { id } = await prepare([item(next, { ibanConfirmed: true })], 11900);
    expect((await dbInternal.paymentOrderItem.findFirstOrThrow({ where: { orderId: id } })).ibanConfirmed).toBe(true);
  });

  it("Skonto: Vorschlag nur in der Frist, Abzug in der Datei", async () => {
    const id = await skontoInvoice();
    const [p] = await payablesById(o.orgId, [id], NOW);
    expect(p!.blocked).toBeNull();
    expect(p!.skonto).toEqual([{ until: "2471-03-19", discountCents: Math.round(p!.amountCents * 0.02) }]);
    const cents = p!.amountCents - p!.skonto[0]!.discountCents;
    await expect(prepare([item(id, { skonto: true })], cents, { executionDay: "2471-03-20" })).rejects.toThrow(/Skontofrist/);
    const order = await getOrder(o.orgId, (await prepare([item(id, { skonto: true })], cents, { executionDay: "2471-03-19" })).id);
    expect(order.items[0]).toMatchObject({ amountCents: cents, skontoCents: p!.skonto[0]!.discountCents });
  });

  it("sperrt mit Grund, was nicht ueberwiesen werden kann", async () => {
    const cases: [Opts, RegExp][] = [
      [{ iban: null }, /IBAN fehlt/],
      [{ confirmed: false }, /noch nicht mit dem Beleg abgeglichen/],
      [{ iban: "CH9300762011623852957" }, /außerhalb des Europäischen Wirtschaftsraums/],
      [{ currency: "USD" }, /nicht in Euro/],
    ];
    for (const [opts, reason] of cases) {
      const id = await receipt(opts);
      expect((await payablesById(o.orgId, [id], NOW))[0]!.blocked).toMatch(reason);
      await expect(prepare([item(id)], 11900)).rejects.toThrow(reason);
    }
    // Quittungen, Gutschriften und bezahlte Belege stehen gar nicht zur Wahl.
    const none = [await receipt({ docType: "RECEIPT" }), await receipt({ docType: "CREDIT_NOTE" })];
    expect(await payablesById(o.orgId, none, NOW)).toEqual([]);
  });

  it("lehnt falsche Summe, vergangenen oder zu fernen Tag und fehlendes eigenes Konto ab", async () => {
    const a = await receipt();
    await expect(prepare([item(a)], 11800)).rejects.toThrow(/Summe hat sich geändert/);
    await expect(prepare([item(a)], 11900, { executionDay: "2471-03-09" })).rejects.toThrow(/Vergangenheit/);
    await expect(prepare([item(a)], 11900, { executionDay: "2471-06-30" })).rejects.toThrow(/90 Tage/);
    await expect(prepare([item(a), item(a)], 23800)).rejects.toThrow(/doppelt/);
    const bare = await mkBankAccountingOrg({ year: 2471 });
    await dbInternal.organization.update({ where: { id: bare.orgId }, data: { iban: null } });
    const b = await receipt({ org: bare.orgId });
    await expect(prepare([item(b)], 11900, {}, bare.orgId)).rejects.toThrow(/IBAN für das eigene Konto/);
  });

  it("bezahlt erst durch die zugeordnete Bankzahlung", async () => {
    const id = await receipt();
    await saveIncomingAllocation(o.orgId, id, { lines: [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }] }, "test", { now: NOW });
    await bookIncomingInvoice(o.orgId, id, { mode: "OPEN" }, "test", { now: NOW });
    const { id: orderId } = await prepare([item(id)], 11900);
    expect((await getOrder(o.orgId, orderId)).items[0]!.state).toBe("PREPARED");
    expect((await listPayables(o.orgId, NOW, id)).rows[0]).toMatchObject({ id, booked: true, preparedOrderId: orderId });
    const tx = await mkAccountingTx(o, { amountCents: 11900, day: "2471-03-11", direction: "DBIT", counterpartyIban: TEST_IBANS.B });
    await assignBankTransaction(o.orgId, tx, { expectedAllocatedCents: 0, idempotencyKey: randomUUID(), assignments: [{ target: "INCOMING_PAYMENT", incomingInvoiceId: id, amountCents: 11900 }] }, "test", { createdBy: "user", now: new Date("2471-03-12T10:00:00.000Z") });
    expect((await getOrder(o.orgId, orderId)).items[0]!.state).toBe("PAID");
    expect(await payablesById(o.orgId, [id], NOW)).toEqual([]);
  });

  it("andere Firma sieht und aendert nichts", async () => {
    const a = await receipt();
    await expect(prepare([item(a)], 11900, {}, other.orgId)).rejects.toThrow(/nicht mehr offen/);
    const { id } = await prepare([item(a)], 11900);
    await expect(getOrder(other.orgId, id)).rejects.toThrow(/nicht gefunden/);
    await expect(orderFile(other.orgId, id)).rejects.toThrow(/nicht gefunden/);
    await expect(revertOrder(other.orgId, id, null, "test", NOW)).rejects.toThrow(/nicht gefunden/);
    expect(await orderOfReceipt(other.orgId, a)).toBeNull();
    expect(await listOrders(other.orgId)).toEqual([]);
    expect((await listPayables(other.orgId, NOW)).total).toBe(0);
  });
});
