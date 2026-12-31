/**
 * Lernende Buchungsvorschläge mit Datenbank: Lieferant an Kontakt, USt-IdNr., IBAN und Name, Ausnahme und Storno, fremde
 * Firma, Ausland, Kleinunternehmer, Zahlweg, Stichwörter aus E-Rechnungen, Vorgabe und Vergessen, Kontaktvorschlag.
 * Testjahr 2441, erfundene Werte.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { NotFoundError } from "@/domain/errors";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { AccountingError } from "@/domain/accounting/errors";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { bookIncomingInvoice, reverseIncomingBooking } from "@/domain/accounting/incoming/book";
import { getIncomingAccounting } from "@/domain/accounting/incoming/read";
import { forgetSupplier, forgetSupplierRule, getSupplierLearning, listLearnedSuppliers, pinSupplierPosting } from "@/domain/accounting/incoming/supplier-rule";
import { suggestContactsForDocument } from "@/domain/incoming/supplier-history";
import { receiveIncomingInvoice } from "@/domain/incoming/receive";
import { serializeIncomingAccounting } from "@/api/serializers/accounting-incoming";
import { loadIncomingPanelCore } from "@/components/incoming/incoming-accounting-core";
import { forgetSupplierCore, loadLearningCore, pinSupplierCore } from "@/components/incoming/incoming-learning-core";
import type { AllocationLineInput } from "@/schemas/accounting-incoming";
import { setupAccountingOrg } from "../helpers/accounting";
import { grossOf, mkIncoming, mkSupplier, systemAccount, type MkIncomingOptions } from "../helpers/accounting-incoming";
import { TEST_IBANS } from "../helpers/bank-accounting";

const YEAR = 2441;
const previousSecret = process.env.AUTH_SECRET;
beforeAll(() => {
  process.env.AUTH_SECRET = previousSecret ?? "test-auth-secret-mindestens-16-zeichen";
});
afterAll(() => {
  if (previousSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previousSecret;
});

let clock = Date.UTC(YEAR, 5, 1, 8);
/** Jede Buchung eine Minute später: die Reihenfolge ist eindeutig. */
const tick = (): Date => new Date((clock += 60_000));

const L = (categoryKey: string, taxCode = "VST19", netCents = 10_000, text?: string): AllocationLineInput => ({ categoryKey, taxCode, netCents, ...(text !== undefined ? { text } : {}) }) as AllocationLineInput;
const org = async (name: string): Promise<string> => (await setupAccountingOrg({ year: YEAR, enabled: true, name })).orgId;

/** Von Hand erfasster Beleg mit bestätigter IBAN. */
const withIban = (iban: string, supplierName: string, extra: Record<string, unknown> = {}): Partial<MkIncomingOptions> => ({
  supplierName: null,
  manualJson: JSON.stringify({ supplierName, issueDate: `${YEAR}-03-10`, grossCents: 11900, currency: "EUR", iban, ibanConfirmed: true, ...extra }),
});

const doc = (orgId: string, opts: Partial<MkIncomingOptions> = {}): Promise<string> =>
  mkIncoming(orgId, { issueDate: new Date(Date.UTC(YEAR, 2, 10, 10)), grossCents: 11900, supplierName: null, ...opts });

async function booked(orgId: string, opts: Partial<MkIncomingOptions>, lines: AllocationLineInput[], mode: { mode: "OPEN" } | { mode: "PAID"; moneyAccountNumber: number } = { mode: "OPEN" }): Promise<string> {
  const id = await doc(orgId, { grossCents: grossOf(lines), ...opts });
  await saveIncomingAllocation(orgId, id, { lines }, "tester", { now: tick() });
  await bookIncomingInvoice(orgId, id, mode, "tester", { now: tick() });
  return id;
}

/** Vorschlag eines neuen Belegs: [Kategorie, Schlüssel] je Zeile, Begründung und Zahlweg. */
async function suggest(orgId: string, opts: Partial<MkIncomingOptions>) {
  const v = await getIncomingAccounting(orgId, await doc(orgId, opts));
  return { lines: v.suggestion.map((l) => [l.categoryKey, l.taxCode]), text: v.suggestion[0]?.text, reason: v.suggestionReason, payment: v.suggestedPaymentMethod };
}
const NOTHING = { lines: [["SONSTIGER_AUFWAND", "VST19"]], reason: null, payment: null };

describe("Lieferant wiedererkennen", () => {
  let o: string;
  beforeAll(async () => {
    o = await org("Lernen Merkmale");
  });

  it("USt-IdNr.: Ausnahme prägt nicht, Text und Zahlweg kommen mit, der Grund ist genannt", async () => {
    const s = { supplierName: "Nordlicht Muster AG", supplierVatId: "DE811111111" };
    await booked(o, s, [L("SOFTWARE", "VST19", 10_000, "Lizenz")]);
    await booked(o, s, [L("SOFTWARE", "VST19", 10_000, "Lizenz")]);
    await booked(o, s, [L("BUEROBEDARF", "VST19", 10_000, "Einmalig")]);
    // Schreibweise der Nummer egal, Name des Belegs egal.
    expect(await suggest(o, { supplierVatId: "de 811 111 111", supplierName: "Nordlicht Holding" })).toEqual({
      lines: [["SOFTWARE", "VST19"]],
      text: "Lizenz",
      reason: "wie bei 2 der letzten 3 Belege dieses Lieferanten",
      payment: { method: "OPEN", mode: "OPEN", moneyAccountNumber: null },
    });
  });

  it("Kontakt geht vor USt-IdNr.", async () => {
    const contact = await mkSupplier(o, "Kontakt Muster KG");
    await booked(o, { supplierContactId: contact, supplierName: "Kontakt Muster KG" }, [L("INTERNET")]);
    await booked(o, { supplierName: "Andere Muster", supplierVatId: "DE822222222" }, [L("BUEROBEDARF")]);
    expect((await suggest(o, { supplierContactId: contact, supplierVatId: "DE822222222" })).lines).toEqual([["INTERNET", "VST19"]]);
  });

  it("bestätigte IBAN: Treffer mit Begründung; unbestätigt nie; gespeichert wird nur der Prüfwert", async () => {
    const id = await booked(o, withIban(TEST_IBANS.C, "Iban Muster"), [L("FACHLITERATUR", "VST7", 10_000)]);
    // Andere Schreibweise desselben Namens.
    const next = withIban(TEST_IBANS.C, "MUSTER, Iban GmbH");
    expect(await suggest(o, next)).toMatchObject({ lines: [["FACHLITERATUR", "VST7"]], reason: "gleiche IBAN, wie beim letzten Beleg" });
    const open = JSON.parse(next.manualJson!);
    expect((await suggest(o, { manualJson: JSON.stringify({ ...open, ibanConfirmed: false }) })).reason).toBeNull();
    await pinSupplierPosting(o, id, "tester", { now: tick() });
    const rules = await dbInternal.incomingSupplierRule.findMany({ where: { orgId: o, kind: "IBAN" } });
    expect(rules).toHaveLength(1);
    const logs = await dbInternal.changeLog.findMany({ where: { orgId: o, entity: "INCOMING_SUPPLIER_RULE" } });
    expect(JSON.stringify([rules, logs])).not.toContain(TEST_IBANS.C.slice(4));
  });

  it("IBAN mehrerer Lieferanten (Zahlungsdienst) sagt nichts aus", async () => {
    await booked(o, withIban(TEST_IBANS.D, "Haendler Eins Muster"), [L("SOFTWARE")]);
    await booked(o, withIban(TEST_IBANS.D, "Haendler Zwei Muster"), [L("SOFTWARE")]);
    expect(await suggest(o, withIban(TEST_IBANS.D, "Haendler Drei Muster"))).toMatchObject(NOTHING);
  });

  it("IBAN eines Zahlungsdienstes: Kategorie, Steuer und Vorgabe gehen nie auf einen anders benannten Lieferanten über", async () => {
    const own = await org("Lernen Zahlungsdienst");
    const id = await booked(own, withIban(TEST_IBANS.D, "Alpenbuch Verlag GmbH"), [L("FACHLITERATUR", "VST7")]);
    const other = withIban(TEST_IBANS.D, "Kabelwerk Muster KG");
    expect(await suggest(own, other)).toMatchObject(NOTHING);
    // Auch nicht bei bekannter USt-IdNr. nur auf dem neuen Beleg oder einem gemeinsamen Allerweltswort.
    expect(await suggest(own, withIban(TEST_IBANS.D, "Kabelwerk Muster KG", { supplierVatId: "DE866666666" }))).toMatchObject(NOTHING);
    expect(await suggest(own, withIban(TEST_IBANS.D, "Muster Verlag GmbH"))).toMatchObject(NOTHING);
    expect((await suggest(own, withIban(TEST_IBANS.D, "Alpenbuch"))).lines).toEqual([["FACHLITERATUR", "VST7"]]);

    await pinSupplierPosting(own, id, "tester", { now: tick() });
    expect(await suggest(own, other)).toMatchObject(NOTHING);
    expect((await suggest(own, withIban(TEST_IBANS.D, "Alpenbuch Verlag"))).reason).toBe("feste Vorgabe für diesen Lieferanten");
    // Vergessen beim anderen Lieferanten lässt die Vorgabe stehen.
    await forgetSupplier(own, await doc(own, withIban(TEST_IBANS.D, "Kabelwerk Muster KG", { supplierVatId: "DE866666666" })), "tester", { now: tick() });
    expect((await suggest(own, withIban(TEST_IBANS.D, "Alpenbuch Verlag"))).reason).toBe("feste Vorgabe für diesen Lieferanten");
  });

  it("gleicher Name ohne Rechtsform: nur Kategorie, Steuer aus dem Beleg, kein Zahlweg, Prüfhinweis", async () => {
    await booked(o, { supplierName: "Seltener Verlag GmbH" }, [L("FACHLITERATUR", "VST7")]);
    expect(await suggest(o, { supplierName: "SELTENER  Verlag" })).toEqual({ lines: [["FACHLITERATUR", "VST19"]], text: undefined, reason: "gleicher Name, bitte prüfen", payment: null });
    expect(await suggest(o, { supplierName: "Seltener Verlag Nord" })).toMatchObject(NOTHING);
  });

  it("gleicher Name, aber andere USt-IdNr. oder anderer Kontakt: nicht derselbe", async () => {
    await booked(o, { supplierName: "Doppelname Muster", supplierVatId: "DE833333333" }, [L("SOFTWARE")]);
    expect(await suggest(o, { supplierName: "Doppelname Muster", supplierVatId: "DE844444444" })).toMatchObject(NOTHING);
    // Ohne widersprechende Angabe reicht der Name für die Kategorie.
    expect((await suggest(o, { supplierName: "Doppelname Muster" })).reason).toBe("gleicher Name, bitte prüfen");
  });

  it("stornierte Buchungen zählen nicht", async () => {
    const s = { supplierName: "Storno Muster", supplierVatId: "DE855555555" };
    const id = await booked(o, s, [L("SOFTWARE")]);
    expect((await suggest(o, s)).lines).toEqual([["SOFTWARE", "VST19"]]);
    await reverseIncomingBooking(o, id, { reason: "Falsch kontiert, neu buchen" }, "tester", { now: tick() });
    expect(await suggest(o, s)).toMatchObject(NOTHING);
  });

  it("archivierte Kategorie wird nie vorgeschlagen", async () => {
    const s = { supplierName: "Archiv Muster", supplierVatId: "DE866666666" };
    await booked(o, s, [L("REISEKOSTEN")]);
    expect((await suggest(o, s)).lines[0]![0]).toBe("REISEKOSTEN");
    await dbInternal.bookingCategory.updateMany({ where: { orgId: o, key: "REISEKOSTEN" }, data: { archived: true } });
    expect((await suggest(o, s)).lines).toEqual([["SONSTIGER_AUFWAND", "VST19"]]);
  });

  it("Bewirtung wird wieder 70/30 geteilt", async () => {
    const s = { supplierName: "Gasthaus Muster", supplierVatId: "DE877777777" };
    await booked(o, s, [L("BEWIRTUNG_ABZ", "VST19", 7_000, "Anlass A"), L("BEWIRTUNG_NICHT_ABZ", "VST19", 3_000, "Anlass A")]);
    expect(await suggest(o, s)).toMatchObject({ lines: [["BEWIRTUNG_ABZ", "VST19"], ["BEWIRTUNG_NICHT_ABZ", "VST19"]], text: undefined });
  });

  it("fremde Firma: weder Vorschlag noch Vorgabe noch Kontakt", async () => {
    const other = await org("Lernen Fremd");
    const s = { supplierName: "Grenz Muster", supplierVatId: "DE888888888" };
    const id = await booked(o, { ...s, supplierContactId: await mkSupplier(o, "Grenz Muster") }, [L("SOFTWARE")]);
    expect(await suggest(other, s)).toMatchObject(NOTHING);
    expect(await suggestContactsForDocument(other, await doc(other, s))).toEqual([]);
    expect(await suggestContactsForDocument(other, id)).toEqual([]);
    for (const f of [getSupplierLearning, pinSupplierPosting, forgetSupplier]) await expect(f(other, id, "tester")).rejects.toBeInstanceOf(NotFoundError);
    expect(await listLearnedSuppliers(other)).toEqual([]);
    expect(await dbInternal.incomingSupplierRule.count({ where: { orgId: other } })).toBe(0);
  });

  it("Lieferant im Ausland: § 13b des Belegs geht vor, auch gegen eine falsche Historie", async () => {
    const s = { supplierName: "Wien Muster", supplierVatId: "ATU11111111" };
    await booked(o, s, [L("SOFTWARE", "RC13B_EU")]);
    expect((await suggest(o, { ...s, grossCents: 10_000 })).lines).toEqual([["SOFTWARE", "RC13B_EU"]]);
    // Nur über den Namen erkannt: Schlüssel allein aus dem Beleg.
    expect((await suggest(o, { supplierName: "Wien Muster" })).lines).toEqual([["SOFTWARE", "VST19"]]);
  });

  it("EU-Lieferant, 0 % ohne Steuerkategorie: ig. Erwerb nur bei eindeutiger eigener Historie, der Grund ist genannt", async () => {
    const s = { supplierName: "Linz Muster", supplierVatId: "ATU22222222", grossCents: 10_000 };
    const zero = { ...s, manualJson: JSON.stringify({ supplierName: "Linz Muster", issueDate: `${YEAR}-03-10`, grossCents: 10_000, currency: "EUR", taxes: [{ rateBasisPoints: 0, netCents: 10_000, taxCents: 0 }] }) };
    expect((await suggest(o, zero)).lines).toEqual([["SONSTIGER_AUFWAND", "RC13B_EU"]]);
    await booked(o, s, [L("BUEROBEDARF", "IGE19")]);
    expect(await suggest(o, zero)).toMatchObject({
      lines: [["BUEROBEDARF", "IGE19"]],
      reason: "wie beim letzten Beleg dieses Lieferanten; innergemeinschaftlicher Erwerb wie bisher, bei einer Dienstleistung § 13b wählen",
    });
    // Auch eine Dienstleistung gebucht: nicht mehr eindeutig, es bleibt bei § 13b.
    await booked(o, s, [L("BUEROBEDARF", "IGE19", 9_000), L("SOFTWARE", "RC13B_EU", 1_000)]);
    expect(await suggest(o, zero)).toMatchObject({ lines: [["BUEROBEDARF", "RC13B_EU"]], reason: "wie bei den letzten 2 Belegen dieses Lieferanten; Steuer nach den Angaben des Belegs" });
  });
});

describe("Zahlweg", () => {
  it("offen, Bank, Kasse, privat; Konto nur, wenn direkt buchbar", async () => {
    const o = await org("Lernen Zahlweg");
    const [bank, cash, deposit] = await Promise.all([systemAccount(o, "BANK"), systemAccount(o, "CASH"), systemAccount(o, "PRIVATE_DEPOSIT")]);
    const wege = [["DE800000001", "BANK", bank], ["DE800000002", "CASH", cash], ["DE800000003", "PRIVATE", deposit]] as const;
    for (const [supplierVatId, method, moneyAccountNumber] of wege) {
      await booked(o, { supplierVatId }, [L("BUEROBEDARF")], { mode: "PAID", moneyAccountNumber });
      expect((await suggest(o, { supplierVatId })).payment, method).toEqual({ method, mode: "PAID", moneyAccountNumber });
      // Gutschrift: eigene Reihe, hier noch ohne Buchung.
      expect((await suggest(o, { supplierVatId, docType: "CREDIT_NOTE" })).payment).toBeNull();
    }
    // Dieselben Felder in der Oberfläche und per REST/MCP.
    const id = await doc(o, { supplierVatId: "DE800000002" });
    const expected = { suggestionReason: "wie beim letzten Beleg dieses Lieferanten", suggestedPaymentMethod: { method: "CASH", mode: "PAID", moneyAccountNumber: cash } };
    expect(await loadIncomingPanelCore(o, id)).toMatchObject(expected);
    expect(serializeIncomingAccounting(await getIncomingAccounting(o, id))).toMatchObject(expected);
    // Bankkonto mit IBAN läuft über den Bankumsatz: Zahlweg ja, Konto nein.
    await dbInternal.ledgerAccount.updateMany({ where: { orgId: o, number: bank }, data: { iban: TEST_IBANS.A } });
    expect((await suggest(o, { supplierVatId: "DE800000001" })).payment).toEqual({ method: "BANK", mode: "PAID", moneyAccountNumber: null });
  });
});

describe("Kleinunternehmer", () => {
  it("aus Buchungen mit Vorsteuer wird nie Vorsteuer vorgeschlagen, auch nicht bei fester Vorgabe", async () => {
    const o = await org("Lernen Kleinunternehmer");
    const s = { supplierName: "Klein Muster", supplierVatId: "DE899999999" };
    const id = await booked(o, s, [L("SOFTWARE")]);
    await dbInternal.organization.update({ where: { id: o }, data: { smallBusiness: true }, select: { id: true } });
    expect((await suggest(o, s)).lines).toEqual([["SOFTWARE", "VST_NICHT_ABZ"]]);
    await pinSupplierPosting(o, id, "tester", { now: tick() });
    expect(await suggest(o, s)).toMatchObject({ lines: [["SOFTWARE", "VST_NICHT_ABZ"]], reason: "feste Vorgabe für diesen Lieferanten" });
  });
});

describe("Stichwörter bei unbekanntem Lieferanten", () => {
  const base = fs.readFileSync(path.resolve(__dirname, "../fixtures/incoming/gen-base-ubl.xml"), "utf8");
  const invoice = async (o: string, n: number, item: string): Promise<string> => {
    const xml = base
      .replace("RE-2026-0001", `RE-L-${n}`)
      .replace("<cbc:CompanyID>DE123456789</cbc:CompanyID>", `<cbc:CompanyID>DE70000000${n}</cbc:CompanyID>`)
      .replace(/<cbc:RegistrationName>[^<]*<\/cbc:RegistrationName>/, `<cbc:RegistrationName>Anbieter ${"ABCDEFG"[n]} Muster</cbc:RegistrationName>`)
      .replace(/<cbc:ID>DE02120300000000202051<\/cbc:ID>/, `<cbc:ID>${[TEST_IBANS.A, TEST_IBANS.B, TEST_IBANS.C, TEST_IBANS.D, TEST_IBANS.UNMAPPED][n]}</cbc:ID>`)
      .replace("Beratung vor Ort", item)
      .replace("Wartungspauschale", item)
      .replace("<cbc:IssueDate>2026-06-09</cbc:IssueDate>", `<cbc:IssueDate>${YEAR}-03-09</cbc:IssueDate>`);
    return (await receiveIncomingInvoice(o, Buffer.from(xml, "utf8"), { fileName: `l${n}.xml`, channel: "UPLOAD", actor: "tester", now: tick() })).id;
  };

  it("gleiche Positionswörter aus zwei eigenen Buchungen: Kategorie mit Prüfhinweis; Widerspruch: kein Vorschlag", async () => {
    const o = await org("Lernen Stichwörter");
    const bookAs = async (id: string, categoryKey: string) => {
      const v = await getIncomingAccounting(o, id);
      await saveIncomingAllocation(o, id, { lines: v.suggestion.map((l) => ({ categoryKey, netCents: l.netCents, taxCode: l.taxCode, taxCents: l.taxCents })) }, "tester", { now: tick() });
      await bookIncomingInvoice(o, id, { mode: "OPEN" }, "tester", { now: tick() });
    };
    await bookAs(await invoice(o, 0, "Kopierpapier weiss"), "BUEROBEDARF");
    const unknown = await invoice(o, 2, "Kopierpapier gelb");
    expect(await getIncomingAccounting(o, unknown)).toMatchObject({ suggestionReason: null }); // einmal ist zu wenig
    await bookAs(await invoice(o, 1, "Kopierpapier blau"), "BUEROBEDARF");
    const v = await getIncomingAccounting(o, unknown);
    expect(v.suggestion.map((l) => [l.categoryKey, l.taxCode])).toEqual([["BUEROBEDARF", "VST19"]]);
    expect(v).toMatchObject({ suggestionReason: "gleiche Wörter wie in früheren Buchungen (kopierpapier), bitte prüfen", suggestedPaymentMethod: null });
    await bookAs(await invoice(o, 3, "Kopierpapier gruen"), "SOFTWARE");
    expect((await getIncomingAccounting(o, unknown)).suggestionReason).toBeNull();
  });
});

describe("Immer so vorschlagen und vergessen", () => {
  let o: string;
  const s = { supplierName: "Vorgabe Muster", supplierVatId: "DE811112222" };
  beforeAll(async () => {
    o = await org("Lernen Vorgabe");
  });

  it("Vorgabe schlägt die Historie, vergessen löscht beides; Buchungen bleiben, jede Änderung steht im Protokoll", async () => {
    await booked(o, s, [L("SOFTWARE")]);
    await booked(o, s, [L("SOFTWARE")]);
    const special = await booked(o, s, [L("BUEROBEDARF")]);
    const before = await dbInternal.incomingInvoice.findMany({ where: { orgId: o }, orderBy: { id: "asc" }, include: { allocations: true } });
    const entries = await dbInternal.journalEntry.count({ where: { orgId: o } });

    await pinSupplierPosting(o, special, "tester", { now: tick() });
    await pinSupplierPosting(o, special, "tester", { now: tick() }); // Wiederholung: weiter eine Zeile
    expect(await dbInternal.incomingSupplierRule.findMany({ where: { orgId: o } })).toEqual([expect.objectContaining({ kind: "VAT", key: "DE811112222", label: "Vorgabe Muster", categoryKey: "BUEROBEDARF", taxCode: "VST19" })]);
    expect(await suggest(o, s)).toMatchObject({ lines: [["BUEROBEDARF", "VST19"]], reason: "feste Vorgabe für diesen Lieferanten" });
    expect(await getSupplierLearning(o, special)).toMatchObject({ kind: "VAT", bookings: 2, pinned: { categoryKey: "BUEROBEDARF", categoryName: "Bürobedarf" }, pinnable: { categoryKey: "BUEROBEDARF" }, pinHint: null });

    await forgetSupplier(o, special, "tester", { now: tick() });
    expect(await suggest(o, s)).toMatchObject(NOTHING);
    expect(await getSupplierLearning(o, special)).toMatchObject({ kind: "VAT", bookings: 0, pinned: null });
    expect(await dbInternal.incomingInvoice.findMany({ where: { orgId: o, id: { in: before.map((b) => b.id) } }, orderBy: { id: "asc" }, include: { allocations: true } })).toEqual(before);
    expect(await dbInternal.journalEntry.count({ where: { orgId: o } })).toBe(entries);

    // Neue Buchungen nach dem Stichtag zählen wieder.
    await booked(o, s, [L("INTERNET")]);
    expect(await suggest(o, s)).toMatchObject({ lines: [["INTERNET", "VST19"]], reason: "wie beim letzten Beleg dieses Lieferanten" });

    const logs = await dbInternal.changeLog.findMany({ where: { orgId: o, entity: "INCOMING_SUPPLIER_RULE" }, orderBy: { id: "asc" } });
    expect(logs.map((l) => l.action)).toEqual(["PIN", "PIN", "FORGET"]);
    expect(JSON.stringify(logs.map((l) => l.diffJson))).not.toMatch(/DE811112222|Vorgabe Muster/);
    expect((await verifyOrgChain(o, "UI")).valid).toBe(true);
  });

  it("vergessen gilt auch für später zugeordnete Kontakte derselben USt-IdNr.", async () => {
    const vat = { supplierName: "Spaeter Muster", supplierVatId: "DE811113333" };
    const id = await booked(o, vat, [L("SOFTWARE")]);
    await forgetSupplier(o, id, "tester", { now: tick() });
    const contact = await mkSupplier(o, "Spaeter Muster");
    await dbInternal.incomingInvoice.update({ where: { id }, data: { supplierContactId: contact }, select: { id: true } });
    expect(await suggest(o, { supplierContactId: contact })).toMatchObject(NOTHING);
  });

  it("nicht festhaltbar: ohne Kontierung, mehrere Kategorien, unbekannter Lieferant, Buchhaltung aus", async () => {
    const reason = async (p: Promise<unknown>) => p.then(() => "OK", (e: unknown) => (e instanceof AccountingError ? e.code : String(e)));
    const empty = await doc(o, s);
    expect(await reason(pinSupplierPosting(o, empty, "tester"))).toBe("VALIDATION");
    expect((await getSupplierLearning(o, empty)).pinHint).toBe("Bitte zuerst die Kontierung speichern.");
    await saveIncomingAllocation(o, empty, { lines: [L("SOFTWARE", "VST19", 5_000), L("BUEROBEDARF", "VST19", 5_000)] }, "tester", { now: tick() });
    expect(await reason(pinSupplierPosting(o, empty, "tester"))).toBe("VALIDATION");
    const unknown = await doc(o);
    await saveIncomingAllocation(o, unknown, { lines: [L("SOFTWARE")] }, "tester", { now: tick() });
    expect((await getSupplierLearning(o, unknown)).kind).toBeNull();
    expect(await reason(pinSupplierPosting(o, unknown, "tester"))).toBe("VALIDATION");
    const off = (await setupAccountingOrg({ year: YEAR, name: "Lernen aus" })).orgId;
    const id = await doc(off, s);
    expect(await reason(forgetSupplier(off, id, "tester"))).toBe("NOT_ENABLED");
    expect(await loadLearningCore(off, id)).toBeNull();
  });

  it("mehrere Steuersätze einer Kategorie: Vorgabe ohne Schlüssel", async () => {
    const mixed = { supplierName: "Gemischt Muster", supplierVatId: "DE811114444" };
    const id = await booked(o, mixed, [L("BUEROBEDARF", "VST19", 5_000), L("BUEROBEDARF", "VST7", 5_000)]);
    await pinSupplierPosting(o, id, "tester", { now: tick() });
    expect((await getSupplierLearning(o, id)).pinned).toMatchObject({ categoryKey: "BUEROBEDARF", taxCode: null });
  });

  it("Übersicht: je Lieferant eine Zeile, Vorgabe auch ohne Buchung; vergessen über die Aktionen", async () => {
    const org2 = await org("Lernen Übersicht");
    const contact = await mkSupplier(org2, "Anker Muster KG");
    await booked(org2, { supplierVatId: "DE811115555", supplierName: "Anker" }, [L("SOFTWARE")]);
    const withContact = await booked(org2, { supplierVatId: "DE811115555", supplierContactId: contact, supplierName: "Anker" }, [L("SOFTWARE")]);
    const draft = await doc(org2, { supplierName: "Zeder Muster" });
    await saveIncomingAllocation(org2, draft, { lines: [L("INTERNET")] }, "tester", { now: tick() });
    expect(await pinSupplierCore(org2, "tester", draft, { now: tick() })).toEqual({ ok: true, data: null });
    const rows = await listLearnedSuppliers(org2);
    expect(rows).toEqual([
      expect.objectContaining({ label: "Anker Muster KG", kind: "CONTACT", categoryKey: "SOFTWARE", pinned: false, count: 2, total: 2, incomingInvoiceId: withContact, ruleId: null }),
      expect.objectContaining({ label: "Zeder Muster", kind: "NAME", categoryKey: "INTERNET", taxCode: null, pinned: true, count: 0, incomingInvoiceId: null }),
    ]);
    for (const r of rows) expect(await forgetSupplierCore(org2, "tester", { incomingInvoiceId: r.incomingInvoiceId, ruleId: r.ruleId }, { now: tick() })).toEqual({ ok: true, data: null });
    expect(await listLearnedSuppliers(org2)).toEqual([]);
    expect(await forgetSupplierCore(org2, "tester", {})).toMatchObject({ ok: false });
    await expect(forgetSupplierRule(o, (await dbInternal.incomingSupplierRule.findFirstOrThrow({ where: { orgId: org2 } })).id, "tester")).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("Kontaktvorschlag aus früheren Zuordnungen", () => {
  it("IBAN und Name führen zum Kontakt, zugeordnet wird nichts", async () => {
    const o = await org("Lernen Kontakt");
    const contact = await mkSupplier(o, "Kontaktname Muster KG");
    await doc(o, { ...withIban(TEST_IBANS.C, "Rechnungsname Muster"), supplierContactId: contact });
    const byIban = await doc(o, withIban(TEST_IBANS.C, "Unbekannt geschrieben"));
    expect(await suggestContactsForDocument(o, byIban)).toEqual([expect.objectContaining({ id: contact, match: "IBAN" })]);
    const byName = await doc(o, { supplierName: "Rechnungsname Muster" });
    expect(await suggestContactsForDocument(o, byName)).toEqual([expect.objectContaining({ id: contact, match: "NAME" })]);
    expect(await dbInternal.incomingInvoice.count({ where: { id: { in: [byIban, byName] }, supplierContactId: null } })).toBe(2);
    // Zweiter Kontakt mit derselben IBAN: über die IBAN kein Vorschlag mehr.
    await doc(o, { ...withIban(TEST_IBANS.C, "Zweiter Muster"), supplierContactId: await mkSupplier(o, "Zweiter Kontakt KG") });
    expect(await suggestContactsForDocument(o, byIban)).toEqual([]);
  });
});
