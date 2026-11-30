/**
 * ZM-Werte je Meldezeitraum (Integration, SQLite): Zeilen L/S je USt-IdNr., Minderungen im Zeitraum der Buchung, Skonto ueber
 * die ausgeglichene Buchung, EL fuer Griechenland, Klaerposten ohne/mit ungueltiger USt-IdNr., Monatswarnung, Kleinunternehmer,
 * fehlender Zeitraum, CSV. Testjahr 2485.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { setZmPeriod, getAccountingSettings } from "@/domain/accounting/settings";
import { getZmReport } from "@/domain/accounting/report/zm/report";
import { zmCsv } from "@/domain/accounting/report/zm/csv";
import { zmDue } from "@/domain/accounting/report/deadlines";
import { invoiceInput, mkPostingOrg, pay, type PostingTestOrg } from "../helpers/posting-fixtures";

const YEAR = 2485;
const NOW = new Date(`${YEAR + 1}-01-15T08:00:00Z`);
const at = (iso: string) => new Date(`${iso}T10:00:00.000Z`);

let seq = 9000;

async function customerWith(o: PostingTestOrg, vatId: string | null): Promise<string> {
  const c = await dbInternal.customer.create({
    data: { orgId: o.orgId, name: "Kunde EU", addressLine1: "Rue 1", postalCode: "75001", city: "Paris", type: "BUSINESS", ...(vatId ? { vatId } : {}) },
    select: { id: true },
  });
  return c.id;
}

async function invoiceFor(o: PostingTestOrg, customerId: string, issue: string): Promise<{ id: string; number: string }> {
  const when = at(issue);
  const draft = await createDraftInvoice(o.orgId, invoiceInput({ ...o, customerId }, when), { now: when });
  const fin = await finalizeInvoice(draft.id, { now: when, actor: "tester" });
  return { id: fin.id, number: fin.number ?? "" };
}

interface LineSpec {
  kz: "41" | "21";
  base: number;
  settlesEntryId?: string;
}

/** Journalbuchung von Hand (am Guard vorbei, wie die Schema-Tests): Erloes- und Forderungszeile. */
async function entry(o: PostingTestOrg, accountId: string, origin: string, originId: string | null, booking: string, lines: LineSpec[]): Promise<string> {
  seq += 1;
  const e = await dbInternal.journalEntry.create({
    data: {
      orgId: o.orgId,
      fiscalYear: YEAR,
      seq,
      documentDate: at(booking),
      bookingDate: at(booking),
      text: "ZM-Test",
      origin,
      originId,
      originKey: `${origin}:zm-${randomUUID()}`,
      contentSha256: "c".repeat(64),
      actor: "tester",
      lines: {
        create: lines.map((l, i) => ({
          orgId: o.orgId,
          lineNo: i + 1,
          ledgerAccountId: accountId,
          accountNumber: 8336,
          side: l.base >= 0 ? "C" : "D",
          amountCents: Math.abs(l.base),
          vatKz: l.kz,
          vatBaseCents: l.base,
          taxCode: l.kz === "41" ? "UST0_IGL" : "UST0_IG_LEISTUNG",
          ...(l.settlesEntryId ? { settlesEntryId: l.settlesEntryId } : {}),
        })),
      },
    },
    select: { id: true },
  });
  return e.id;
}

async function anyAccountId(orgId: string): Promise<string> {
  const a = await dbInternal.ledgerAccount.findFirst({ where: { orgId }, select: { id: true } });
  if (!a) throw new Error("Konto fehlt");
  return a.id;
}

describe("ZM-Werte (Quartal)", () => {
  let o: PostingTestOrg;
  let acc: string;
  let frInv: { id: string; number: string };
  let frEntry: string;
  let noIdInv: { id: string; number: string };
  let deInv: { id: string; number: string };

  beforeAll(async () => {
    o = await mkPostingOrg({ year: YEAR, name: "ZM Quartal" });
    acc = await anyAccountId(o.orgId);
    await setZmPeriod(o.orgId, { zmPeriod: "QUARTER" }, "tester", { now: NOW });
    const fr = await customerWith(o, "FR 12.345.678.901");
    const gr = await customerWith(o, "GR123456789");
    const none = await customerWith(o, null);
    const de = await customerWith(o, "DE123456789");
    frInv = await invoiceFor(o, fr, `${YEAR}-01-10`);
    const grInv = await invoiceFor(o, gr, `${YEAR}-01-12`);
    noIdInv = await invoiceFor(o, none, `${YEAR}-02-03`);
    deInv = await invoiceFor(o, de, `${YEAR}-02-04`);
    // Zwei IGL an denselben Kunden + eine sonstige Leistung
    frEntry = await entry(o, acc, "INVOICE", frInv.id, `${YEAR}-01-10`, [{ kz: "41", base: 100_050 }]);
    await entry(o, acc, "INVOICE", frInv.id, `${YEAR}-02-10`, [{ kz: "41", base: 50_075 }, { kz: "21", base: 20_000 }]);
    await entry(o, acc, "INVOICE", grInv.id, `${YEAR}-01-12`, [{ kz: "41", base: 30_000 }]);
    await entry(o, acc, "INVOICE", noIdInv.id, `${YEAR}-02-03`, [{ kz: "41", base: 7_000 }]);
    await entry(o, acc, "INVOICE", deInv.id, `${YEAR}-02-04`, [{ kz: "21", base: 1_000 }]);
    // Teilgutschrift im Folgemonat des Quartals (April = Q2) und Skonto (ueber die ausgeglichene Buchung) im Maerz
    await entry(o, acc, "INVOICE", frInv.id, `${YEAR}-04-02`, [{ kz: "41", base: -25_000, settlesEntryId: frEntry }]);
    // Skonto ueber eine echte Zahlung der Rechnung (Pfad Zahlung -> Rechnung, ohne Verweis auf die ausgeglichene Buchung)
    const rec = await pay(o, frInv.id, 1_000, at(`${YEAR}-03-20`));
    await entry(o, acc, "PAYMENT", rec.recorded.id, `${YEAR}-03-20`, [{ kz: "41", base: -3_000 }]);
    // Zeile ohne Rechnung (Handbuchung)
    await entry(o, acc, "MANUAL", null, `${YEAR}-03-01`, [{ kz: "41", base: 400 }]);
  }, 60_000);

  it("Zeilen je USt-IdNr. und Art, Skonto mindert, Griechenland EL, ganze Euro erst nach der Summe", async () => {
    const r = await getZmReport(o.orgId, { year: YEAR, period: "Q1", now: NOW });
    expect(r.zmPeriod).toBe("QUARTER");
    expect(r.complete).toBe(true);
    expect(r.rounding).toEqual({ mode: "TRUNCATE", verified: false });
    expect(r.rows).toEqual([
      { vatId: "EL123456789", countryCode: "EL", kind: "L", cents: 30_000, euro: 300 },
      // 100050 + 50075 - 3000 = 147125 -> 1471 Euro
      { vatId: "FR12345678901", countryCode: "FR", kind: "L", cents: 147_125, euro: 1471 },
      { vatId: "FR12345678901", countryCode: "FR", kind: "S", cents: 20_000, euro: 200 },
    ]);
    expect(r.due).toEqual(zmDue(YEAR, "Q1"));
    expect(r.valuesSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("fehlende, inlaendische und fehlende Rechnung: Klaerposten mit Rechnungsnummer, CSV abgelehnt", async () => {
    const r = await getZmReport(o.orgId, { year: YEAR, period: "Q1", now: NOW });
    expect(r.clarify.map((c) => [c.reason, c.kind, c.cents, c.invoiceNumber]).sort()).toEqual(
      [
        ["INVALID", "S", 1_000, deInv.number],
        ["MISSING", "L", 7_000, noIdInv.number],
        ["NO_INVOICE", "L", 400, null],
      ].sort(),
    );
    expect(r.clarify.every((c) => c.code === "ZM_VAT_ID_MISSING")).toBe(true);
    expect(() => zmCsv(r)).toThrowError(expect.objectContaining({ code: "VALIDATION" }));
  });

  it("Teilgutschrift im Folgequartal: negativer Betrag dort", async () => {
    const q2 = await getZmReport(o.orgId, { year: YEAR, period: "Q2", now: NOW });
    expect(q2.rows).toEqual([{ vatId: "FR12345678901", countryCode: "FR", kind: "L", cents: -25_000, euro: -250 }]);
    expect(q2.clarify).toEqual([]);
    const csv = new TextDecoder().decode(zmCsv(q2));
    expect(csv.split("\n").slice(3)).toEqual(["FR12345678901,-250,L"]);
  });

  it("Monatsschluessel bei Quartalseinstellung wird abgelehnt", async () => {
    await expect(getZmReport(o.orgId, { year: YEAR, period: "01", now: NOW })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(getZmReport(o.orgId, { year: YEAR, period: "13", now: NOW })).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("Lieferung im Vormonat des Quartals, Rechnung spaeter: L im Folgemonat der Lieferung, S im Monat der Ausfuehrung; Hinweis", async () => {
    // Lieferung/Ausfuehrung 20.12. des Vorjahres: Rechnung vom 10.02. liegt nach Ende des Folgemonats (Januar) -> L im Januar
    await dbInternal.invoice.update({ where: { id: frInv.id }, data: { deliveryDate: at(`${YEAR - 1}-12-20`) }, select: { id: true } });
    const r = await getZmReport(o.orgId, { year: YEAR, period: "Q1", now: NOW });
    expect(r.notices).toEqual([{ code: "INVOICE_AFTER_FOLLOWING_MONTH", invoiceNumber: frInv.number }]);
    // S (20.000) liegt im Dezember des Vorjahres, nicht mehr im Q1
    expect(r.rows.find((x) => x.vatId === "FR12345678901" && x.kind === "S")).toBeUndefined();
    const prev = await getZmReport(o.orgId, { year: YEAR - 1, period: "Q4", now: NOW });
    expect(prev.rows).toEqual([{ vatId: "FR12345678901", countryCode: "FR", kind: "S", cents: 20_000, euro: 200 }]);
  });

  it("noch laufender Zeitraum ist nicht vollstaendig", async () => {
    const r = await getZmReport(o.orgId, { year: YEAR, period: "Q1", now: at(`${YEAR}-02-01`) });
    expect(r.complete).toBe(false);
  });
});

describe("ZM Monatswarnung und Monatsmeldung", () => {
  it("Quartal mit Lieferungen > 50.000 EUR: Warnung mit Monat der Ueberschreitung", async () => {
    const o = await mkPostingOrg({ year: YEAR, name: "ZM Grenze" });
    const acc = await anyAccountId(o.orgId);
    await setZmPeriod(o.orgId, { zmPeriod: "QUARTER" }, "tester", { now: NOW });
    const c = await customerWith(o, "AT U12345678".replace(" ", ""));
    const inv = await invoiceFor(o, c, `${YEAR}-01-05`);
    await entry(o, acc, "INVOICE", inv.id, `${YEAR}-01-05`, [{ kz: "41", base: 3_000_000 }]);
    await entry(o, acc, "INVOICE", inv.id, `${YEAR}-02-05`, [{ kz: "41", base: 2_000_000 }]);
    let r = await getZmReport(o.orgId, { year: YEAR, period: "Q1", now: NOW });
    expect(r.warnings).toEqual([]); // genau 50.000 EUR: nicht ueberschritten
    const inv2 = await invoiceFor(o, c, `${YEAR}-03-05`);
    await entry(o, acc, "INVOICE", inv2.id, `${YEAR}-03-05`, [{ kz: "41", base: 1 }]);
    r = await getZmReport(o.orgId, { year: YEAR, period: "Q1", now: NOW });
    expect(r.warnings).toEqual([{ code: "ZM_MONTHLY_REQUIRED", reason: "CURRENT_QUARTER", month: 3, priorYear: null, priorQuarter: null, due: zmDue(YEAR, "03") }]);
    await entry(o, acc, "INVOICE", inv.id, `${YEAR}-02-06`, [{ kz: "41", base: 1 }]);
    r = await getZmReport(o.orgId, { year: YEAR, period: "Q1", now: NOW });
    expect(r.warnings[0]?.month).toBe(2);
  }, 60_000);

  it("Monatsmeldung: nur der Monat, keine Quartalswarnung", async () => {
    const o = await mkPostingOrg({ year: YEAR, name: "ZM Monat" });
    const acc = await anyAccountId(o.orgId);
    await setZmPeriod(o.orgId, { zmPeriod: "MONTH" }, "tester", { now: NOW });
    const c = await customerWith(o, "IT12345678901");
    const inv = await invoiceFor(o, c, `${YEAR}-05-05`);
    await entry(o, acc, "INVOICE", inv.id, `${YEAR}-05-05`, [{ kz: "41", base: 9_000_000 }]);
    await entry(o, acc, "INVOICE", inv.id, `${YEAR}-06-05`, [{ kz: "41", base: 100 }]);
    const r = await getZmReport(o.orgId, { year: YEAR, period: "05", now: NOW });
    expect(r.rows).toEqual([{ vatId: "IT12345678901", countryCode: "IT", kind: "L", cents: 9_000_000, euro: 90_000 }]);
    expect(r.warnings).toEqual([]);
    expect(r.due).toEqual(zmDue(YEAR, "05"));
    expect(r.notices).toEqual([]);
    await expect(getZmReport(o.orgId, { year: YEAR, period: "Q2", now: NOW })).rejects.toMatchObject({ code: "VALIDATION" });
  }, 60_000);
});

describe("ZM Meldezeitraum nach § 18a Abs. 8 UStG", () => {
  it("L: Rechnung spaet -> Folgemonat der Lieferung; Rechnung frueh -> Rechnungsmonat; deliveryEnd zaehlt", async () => {
    const o = await mkPostingOrg({ year: YEAR, name: "ZM Abs8 L" });
    const acc = await anyAccountId(o.orgId);
    await setZmPeriod(o.orgId, { zmPeriod: "MONTH" }, "tester", { now: NOW });
    const c = await customerWith(o, "FR12345678901");
    const late = await invoiceFor(o, c, `${YEAR}-06-05`);
    await dbInternal.invoice.update({ where: { id: late.id }, data: { deliveryDate: at(`${YEAR}-03-10`) }, select: { id: true } });
    await entry(o, acc, "INVOICE", late.id, `${YEAR}-06-05`, [{ kz: "41", base: 10_000 }]);
    const early = await invoiceFor(o, c, `${YEAR}-03-05`);
    await dbInternal.invoice.update({ where: { id: early.id }, data: { deliveryDate: at(`${YEAR}-05-20`) }, select: { id: true } });
    await entry(o, acc, "INVOICE", early.id, `${YEAR}-03-05`, [{ kz: "41", base: 20_000 }]);
    const ranged = await invoiceFor(o, c, `${YEAR}-07-20`);
    await dbInternal.invoice.update({ where: { id: ranged.id }, data: { deliveryDate: at(`${YEAR}-05-20`), deliveryEnd: at(`${YEAR}-06-25`) }, select: { id: true } });
    await entry(o, acc, "INVOICE", ranged.id, `${YEAR}-07-20`, [{ kz: "41", base: 40_000 }]);
    const get = (period: string) => getZmReport(o.orgId, { year: YEAR, period, now: NOW });
    const apr = await get("04");
    expect(apr.rows.map((r) => r.cents)).toEqual([10_000]);
    expect(apr.notices).toEqual([{ code: "INVOICE_AFTER_FOLLOWING_MONTH", invoiceNumber: late.number }]);
    expect((await get("06")).rows).toEqual([]);
    expect((await get("03")).rows.map((r) => r.cents)).toEqual([20_000]);
    // deliveryEnd 25.06. -> Folgemonat Juli = Rechnungsmonat: kein Hinweis
    const jul = await get("07");
    expect(jul.rows.map((r) => r.cents)).toEqual([40_000]);
    expect(jul.notices).toEqual([]);
  }, 60_000);

  it("S: Zeitraum der Ausfuehrung ueber die Monatsgrenze, Rueckfall Rechnungsdatum mit Hinweis; Monatsmelder bekommt den Quartalshinweis", async () => {
    const o = await mkPostingOrg({ year: YEAR, name: "ZM Abs8 S" });
    const acc = await anyAccountId(o.orgId);
    await setZmPeriod(o.orgId, { zmPeriod: "MONTH" }, "tester", { now: NOW });
    const c = await customerWith(o, "FR12345678901");
    const a = await invoiceFor(o, c, `${YEAR}-01-31`);
    await dbInternal.invoice.update({ where: { id: a.id }, data: { deliveryDate: at(`${YEAR}-01-15`), deliveryEnd: at(`${YEAR}-02-02`) }, select: { id: true } });
    await entry(o, acc, "INVOICE", a.id, `${YEAR}-01-31`, [{ kz: "21", base: 50_000 }]);
    const b = await invoiceFor(o, c, `${YEAR}-04-10`);
    await dbInternal.invoice.update({ where: { id: b.id }, data: { deliveryDate: null, deliveryEnd: null }, select: { id: true } });
    await entry(o, acc, "INVOICE", b.id, `${YEAR}-04-10`, [{ kz: "21", base: 7_000 }]);
    const get = (period: string) => getZmReport(o.orgId, { year: YEAR, period, now: NOW });
    expect((await get("01")).rows).toEqual([]);
    const feb = await get("02");
    expect(feb.rows).toEqual([{ vatId: "FR12345678901", countryCode: "FR", kind: "S", cents: 50_000, euro: 500 }]);
    expect(feb.notices).toEqual([{ code: "ZM_SERVICES_QUARTER_MONTH", invoiceNumber: null }]);
    const apr = await get("04");
    expect(apr.rows.map((r) => r.cents)).toEqual([7_000]);
    expect(apr.notices).toContainEqual({ code: "SERVICE_DATE_MISSING", invoiceNumber: b.number });
  }, 60_000);

  it("Quartalsmelder: Ueberschreitung in einem der vier vorangegangenen Quartale -> Warnung", async () => {
    const o = await mkPostingOrg({ year: YEAR, name: "ZM Vorquartal" });
    const acc = await anyAccountId(o.orgId);
    await setZmPeriod(o.orgId, { zmPeriod: "QUARTER" }, "tester", { now: NOW });
    const c = await customerWith(o, "FR12345678901");
    const inv = await invoiceFor(o, c, `${YEAR - 1}-11-05`);
    await entry(o, acc, "INVOICE", inv.id, `${YEAR - 1}-11-05`, [{ kz: "41", base: 6_000_000 }]);
    const r = await getZmReport(o.orgId, { year: YEAR, period: "Q1", now: NOW });
    expect(r.warnings).toEqual([{ code: "ZM_MONTHLY_REQUIRED", reason: "PRIOR_QUARTER", month: null, priorYear: YEAR - 1, priorQuarter: 4, due: null }]);
    // fuenf Quartale zurueck zaehlt nicht mehr
    const far = await getZmReport(o.orgId, { year: YEAR + 1, period: "Q2", now: NOW });
    expect(far.warnings).toEqual([]);
  }, 60_000);

  it("USt-IdNr.: unter 7 Zeichen und XI bei sonstigen Leistungen -> Klaerposten INVALID", async () => {
    const o = await mkPostingOrg({ year: YEAR, name: "ZM Laenge" });
    const acc = await anyAccountId(o.orgId);
    await setZmPeriod(o.orgId, { zmPeriod: "MONTH" }, "tester", { now: NOW });
    const short = await invoiceFor(o, await customerWith(o, "FR12"), `${YEAR}-03-05`);
    const xi = await invoiceFor(o, await customerWith(o, "XI123456789"), `${YEAR}-03-06`);
    const xiGoods = await invoiceFor(o, await customerWith(o, "XI123456789"), `${YEAR}-03-07`);
    await entry(o, acc, "INVOICE", short.id, `${YEAR}-03-05`, [{ kz: "41", base: 1_000 }]);
    await entry(o, acc, "INVOICE", xi.id, `${YEAR}-03-06`, [{ kz: "21", base: 2_000 }]);
    await entry(o, acc, "INVOICE", xiGoods.id, `${YEAR}-03-07`, [{ kz: "41", base: 3_000 }]);
    const r = await getZmReport(o.orgId, { year: YEAR, period: "03", now: NOW });
    expect(r.clarify.map((c) => [c.reason, c.kind, c.invoiceNumber]).sort()).toEqual([["INVALID", "L", short.number], ["INVALID", "S", xi.number]].sort());
    expect(r.rows).toEqual([{ vatId: "XI123456789", countryCode: "XI", kind: "L", cents: 3_000, euro: 30 }]);
  }, 60_000);

  it("kein -0 bei Betraegen unter einem Euro im Minus", async () => {
    const o = await mkPostingOrg({ year: YEAR, name: "ZM Minus" });
    const acc = await anyAccountId(o.orgId);
    await setZmPeriod(o.orgId, { zmPeriod: "MONTH" }, "tester", { now: NOW });
    const inv = await invoiceFor(o, await customerWith(o, "FR12345678901"), `${YEAR}-03-05`);
    await entry(o, acc, "INVOICE", inv.id, `${YEAR}-03-20`, [{ kz: "41", base: -50 }]);
    const r = await getZmReport(o.orgId, { year: YEAR, period: "03", now: NOW });
    expect(Object.is(r.rows[0]?.euro, 0)).toBe(true);
    expect(new TextDecoder().decode(zmCsv(r)).split("\n").slice(3)).toEqual([]);
  }, 60_000);
});

describe("ZM Zeitraum, Kleinunternehmer, Fremdzugriff", () => {
  it("Zeitraum fehlt -> ZM_PERIOD_MISSING; Einstellung per setZmPeriod mit ChangeLog", async () => {
    const o = await mkPostingOrg({ year: YEAR, name: "ZM Ohne" });
    await expect(getZmReport(o.orgId, { year: YEAR, period: "Q1", now: NOW })).rejects.toMatchObject({ code: "ZM_PERIOD_MISSING" });
    expect((await getAccountingSettings(o.orgId)).zmPeriod).toBeNull();
    await expect(setZmPeriod(o.orgId, { zmPeriod: "WEEK" }, "tester")).rejects.toMatchObject({ code: "VALIDATION" });
    const s = await setZmPeriod(o.orgId, { zmPeriod: "MONTH" }, "tester", { now: NOW });
    expect(s.zmPeriod).toBe("MONTH");
    await setZmPeriod(o.orgId, { zmPeriod: "MONTH" }, "tester", { now: NOW });
    await setZmPeriod(o.orgId, { zmPeriod: "QUARTER" }, "tester", { now: NOW });
    const logs = await dbInternal.changeLog.findMany({ where: { orgId: o.orgId, action: "ZM_PERIOD" }, select: { diffJson: true }, orderBy: { id: "asc" } });
    expect(logs.map((l) => JSON.parse(l.diffJson))).toEqual([{ from: null, to: "MONTH" }, { from: "MONTH", to: "QUARTER" }]);
  }, 60_000);

  it("Kleinunternehmer: leer mit Hinweis", async () => {
    const o = await mkPostingOrg({ year: YEAR, name: "ZM Klein" });
    const acc = await anyAccountId(o.orgId);
    await setZmPeriod(o.orgId, { zmPeriod: "QUARTER" }, "tester", { now: NOW });
    const c = await customerWith(o, "FR12345678901");
    const inv = await invoiceFor(o, c, `${YEAR}-01-05`);
    await entry(o, acc, "INVOICE", inv.id, `${YEAR}-01-05`, [{ kz: "41", base: 100_000 }]);
    await dbInternal.organization.update({ where: { id: o.orgId }, data: { smallBusiness: true }, select: { id: true } });
    const r = await getZmReport(o.orgId, { year: YEAR, period: "Q1", now: NOW });
    expect(r.smallBusiness).toBe(true);
    expect(r.rows).toEqual([]);
    expect(r.notices).toEqual([{ code: "SMALL_BUSINESS_NO_ZM", invoiceNumber: null }]);
  }, 60_000);

  it("fremde Firma sieht nichts (Org-Scope)", async () => {
    const a = await mkPostingOrg({ year: YEAR, name: "ZM Scope A" });
    const b = await mkPostingOrg({ year: YEAR, name: "ZM Scope B" });
    const acc = await anyAccountId(a.orgId);
    await setZmPeriod(a.orgId, { zmPeriod: "QUARTER" }, "tester", { now: NOW });
    await setZmPeriod(b.orgId, { zmPeriod: "QUARTER" }, "tester", { now: NOW });
    const c = await customerWith(a, "FR12345678901");
    const inv = await invoiceFor(a, c, `${YEAR}-01-05`);
    await entry(a, acc, "INVOICE", inv.id, `${YEAR}-01-05`, [{ kz: "41", base: 100_000 }]);
    const rb = await getZmReport(b.orgId, { year: YEAR, period: "Q1", now: NOW });
    expect(rb.rows).toEqual([]);
    expect(rb.clarify).toEqual([]);
  }, 60_000);
});
