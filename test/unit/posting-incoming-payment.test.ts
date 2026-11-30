import { describe, expect, it } from "vitest";
import { computeLineTax, payableOf, planIncomingEntry, type IncomingAllocationLine, type IncomingDocRef } from "@/domain/accounting/posting/incoming";
import { taxCodeByValue } from "@/domain/accounting/tax-code/codes";
import { planIncomingPayment, type IncomingPaymentRef } from "@/domain/accounting/posting/incoming-payment";
import type { ValidatedLineDraft } from "@/domain/accounting/journal/draft";
import { berlinMidnight } from "@/lib/berlin-time";
import { ACC, MemIncoming, SUPPLIER_ID, YEAR, balances, doc, expectCode, skr03Accounts, skr03Categories } from "../helpers/posting-incoming";

function booked(lines: IncomingAllocationLine[], grossCents: number, over: Partial<IncomingDocRef> = {}): MemIncoming {
  return new MemIncoming(
    planIncomingEntry({
      doc: doc({ grossCents, ...over }),
      lines,
      categories: skr03Categories(),
      accounts: skr03Accounts(),
      mode: "OPEN",
      moneyAccount: null,
      taxation: "IST",
    }),
  );
}

let pid = 0;
function pay(amountCents: number, skontoCents = 0): IncomingPaymentRef {
  return { id: `zahlung-${++pid}`, amountCents, skontoCents, paidAt: new Date(`${YEAR}-04-02T08:00:00.000Z`), moneyAccountNumber: ACC.bank };
}

function strip(lines: readonly ValidatedLineDraft[]) {
  return lines.map((l) => ({ a: l.accountNumber, s: l.side, c: l.amountCents, kz: l.vatKz, base: l.vatBaseCents, tc: l.taxCode, cat: l.categoryKey }));
}

/** Kreditor offen (Haben positiv). */
function open(m: MemIncoming): number {
  return 0 - (balances(m.allLines()).get(ACC.payables) ?? 0);
}

const MIXED: IncomingAllocationLine[] = [
  { categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" },
  { categoryKey: "FACHLITERATUR", netCents: 3333, taxCode: "VST7" },
];
const MIXED_GROSS = 15466;

describe("planIncomingPayment: Zahlung", () => {
  it("Vollzahlung: Kreditor an Geld, alle Zeilen gleichen die Belegbuchung aus", () => {
    const m = booked([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }], 11900);
    const p = pay(11900);
    const e = m.post(planIncomingPayment({ booking: m.ref(), payment: p, docType: "INVOICE", payablesAccount: ACC.payables }));
    expect(e.draft.origin).toBe("INCOMING_PAYMENT");
    expect(e.draft.originId).toBe(p.id);
    expect(e.draft.text).toBe("Zahlung Muster Bürobedarf GmbH RE-2442-001");
    expect(e.draft.bookingDate.getTime()).toBe(berlinMidnight(YEAR, 4, 2).getTime());
    expect(strip(e.draft.lines)).toEqual([
      { a: ACC.payables, s: "D", c: 11900, kz: null, base: null, tc: null, cat: null },
      { a: ACC.bank, s: "C", c: 11900, kz: null, base: null, tc: null, cat: null },
    ]);
    expect(e.draft.lines[0].customerId).toBe(SUPPLIER_ID);
    expect(open(m)).toBe(0);
  });

  it("Teilzahlungen bis zum offenen Betrag, danach Überzahlung abgelehnt", () => {
    const m = booked([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }], 11900);
    m.post(planIncomingPayment({ booking: m.ref(), payment: pay(5000), docType: "INVOICE", payablesAccount: ACC.payables }));
    expect(open(m)).toBe(6900);
    expectCode(() => planIncomingPayment({ booking: m.ref(), payment: pay(6901), docType: "INVOICE", payablesAccount: ACC.payables }), "OVERPAYMENT");
    m.post(planIncomingPayment({ booking: m.ref(), payment: pay(6900), docType: "INVOICE", payablesAccount: ACC.payables }));
    expect(open(m)).toBe(0);
    expectCode(() => planIncomingPayment({ booking: m.ref(), payment: pay(1), docType: "INVOICE", payablesAccount: ACC.payables }), "OVERPAYMENT");
  });

  it("Gegenbuchung macht den Betrag wieder offen", () => {
    const m = booked([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }], 11900);
    const e = m.post(planIncomingPayment({ booking: m.ref(), payment: pay(11900), docType: "INVOICE", payablesAccount: ACC.payables }));
    m.reverse(e.id);
    expect(open(m)).toBe(11900);
    m.post(planIncomingPayment({ booking: m.ref(), payment: pay(11900), docType: "INVOICE", payablesAccount: ACC.payables }));
    expect(open(m)).toBe(0);
  });

  it("Gutschrift: Erstattung vom Lieferanten mit getauschten Seiten", () => {
    const m = booked([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }], 11900, { docType: "CREDIT_NOTE" });
    expectCode(() => planIncomingPayment({ booking: m.ref(), payment: pay(11901), docType: "CREDIT_NOTE", payablesAccount: ACC.payables }), "OVERPAYMENT");
    const e = m.post(planIncomingPayment({ booking: m.ref(), payment: pay(11900), docType: "CREDIT_NOTE", payablesAccount: ACC.payables }));
    expect(e.draft.text).toBe("Erstattung Muster Bürobedarf GmbH RE-2442-001");
    expect(strip(e.draft.lines)).toEqual([
      { a: ACC.payables, s: "C", c: 11900, kz: null, base: null, tc: null, cat: null },
      { a: ACC.bank, s: "D", c: 11900, kz: null, base: null, tc: null, cat: null },
    ]);
    expect(open(m)).toBe(0);
  });

  it("sofort bezahlt gebuchter Beleg (Gegenzeile Geldkonto) bekommt keine Zahlung", () => {
    const m = new MemIncoming(
      planIncomingEntry({
        doc: doc(),
        lines: [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }],
        categories: skr03Categories(),
        accounts: skr03Accounts(),
        mode: "PAID",
        moneyAccount: ACC.bank,
        taxation: "SOLL",
      }),
    );
    expectCode(() => planIncomingPayment({ booking: m.ref(), payment: pay(100), docType: "INVOICE", payablesAccount: ACC.payables }), "VALIDATION");
  });

  it("ungültige Zahlungsangaben abgelehnt", () => {
    const m = booked([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }], 11900);
    expectCode(() => planIncomingPayment({ booking: m.ref(), payment: pay(0, 0), docType: "INVOICE", payablesAccount: ACC.payables }), "VALIDATION");
    expectCode(() => planIncomingPayment({ booking: m.ref(), payment: pay(-1), docType: "INVOICE", payablesAccount: ACC.payables }), "VALIDATION");
    expectCode(() => planIncomingPayment({ booking: m.ref(), payment: { ...pay(100), moneyAccountNumber: 0 }, docType: "INVOICE", payablesAccount: ACC.payables }), "VALIDATION");
  });
});

describe("planIncomingPayment: Skonto", () => {
  it("2 % auf 19/7: Aufwand und Vorsteuer anteilig, centgenau, Rest nach größtem Bruchteil", () => {
    const m = booked(MIXED, MIXED_GROSS);
    // 2 % von 15.466 = 309; Anteile [238, 71] (Rest 1 an 19 %), Steuer 38 / 5
    const e = m.post(planIncomingPayment({ booking: m.ref(), payment: pay(MIXED_GROSS - 309, 309), docType: "INVOICE", payablesAccount: ACC.payables }));
    expect(strip(e.draft.lines)).toEqual([
      { a: ACC.payables, s: "D", c: 15466, kz: null, base: null, tc: null, cat: null },
      { a: ACC.bank, s: "C", c: 15157, kz: null, base: null, tc: null, cat: null },
      { a: ACC.buero, s: "C", c: 200, kz: null, base: null, tc: "VST19", cat: "BUEROBEDARF" },
      { a: ACC.literatur, s: "C", c: 66, kz: null, base: null, tc: "VST7", cat: "FACHLITERATUR" },
      { a: ACC.vst19, s: "C", c: 38, kz: "66", base: null, tc: "VST19", cat: null },
      { a: ACC.vst7, s: "C", c: 5, kz: "66", base: null, tc: "VST7", cat: null },
    ]);
    const b = balances(m.allLines());
    expect(open(m)).toBe(0);
    expect(b.get(ACC.vst19)).toBe(1900 - 38);
    expect(b.get(ACC.vst7)).toBe(233 - 5);
    expect(b.get(ACC.buero)).toBe(10000 - 200);
  });

  it("Restverteilung bei Gleichstand deterministisch (erste Zeile)", () => {
    const lines: IncomingAllocationLine[] = [
      { categoryKey: "BUEROBEDARF", netCents: 1000, taxCode: "VST19" },
      { categoryKey: "PORTO", netCents: 1000, taxCode: "VST19" },
    ];
    for (let i = 0; i < 2; i++) {
      const m = booked(lines, 2380);
      const e = m.post(planIncomingPayment({ booking: m.ref(), payment: pay(2377, 3), docType: "INVOICE", payablesAccount: ACC.payables }));
      expect(strip(e.draft.lines).slice(2)).toEqual([
        { a: ACC.buero, s: "C", c: 2, kz: null, base: null, tc: "VST19", cat: "BUEROBEDARF" },
        { a: ACC.porto, s: "C", c: 1, kz: null, base: null, tc: "VST19", cat: "PORTO" },
      ]);
    }
  });

  it("nicht abziehbare Vorsteuer (19 % und 7 %): Skonto ganz gegen den Aufwand", () => {
    const m = booked([{ categoryKey: "GESCHENKE_NICHT_ABZ", netCents: 5000, taxCode: "VST_NICHT_ABZ" }], 5950);
    const e = m.post(planIncomingPayment({ booking: m.ref(), payment: pay(5831, 119), docType: "INVOICE", payablesAccount: ACC.payables }));
    expect(strip(e.draft.lines).slice(2)).toEqual([{ a: ACC.geschenkNichtAbz, s: "C", c: 119, kz: null, base: null, tc: "VST_NICHT_ABZ", cat: "GESCHENKE_NICHT_ABZ" }]);
    const m7 = booked([{ categoryKey: "GESCHENKE_NICHT_ABZ", netCents: 5000, taxCode: "VST_NICHT_ABZ7" }], 5350);
    const e7 = m7.post(planIncomingPayment({ booking: m7.ref(), payment: pay(5243, 107), docType: "INVOICE", payablesAccount: ACC.payables }));
    expect(strip(e7.draft.lines).slice(2)).toEqual([{ a: ACC.geschenkNichtAbz, s: "C", c: 107, kz: null, base: null, tc: "VST_NICHT_ABZ7", cat: "GESCHENKE_NICHT_ABZ" }]);
  });

  it("§ 13b: Umsatzsteuer und Vorsteuer um denselben Betrag gemindert, Basis negativ", () => {
    const m = booked([{ categoryKey: "FREMDLEISTUNG_13B_EU", netCents: 100000, taxCode: "RC13B_EU" }], 100000);
    const e = m.post(planIncomingPayment({ booking: m.ref(), payment: pay(98000, 2000), docType: "INVOICE", payablesAccount: ACC.payables }));
    expect(strip(e.draft.lines).slice(2)).toEqual([
      { a: ACC.fremd, s: "C", c: 2000, kz: null, base: null, tc: "RC13B_EU", cat: "FREMDLEISTUNG_13B_EU" },
      { a: ACC.rcOut, s: "D", c: 380, kz: "46", base: -2000, tc: "RC13B_EU", cat: null },
      { a: ACC.rcIn, s: "C", c: 380, kz: "67", base: null, tc: "RC13B_EU", cat: null },
    ]);
    const b = balances(m.allLines());
    expect(-(b.get(ACC.rcOut) ?? 0)).toBe(19000 - 380);
    expect(b.get(ACC.rcIn)).toBe(19000 - 380);
  });

  it("Skonto bei EUSt-Zeile oder Gutschrift abgelehnt", () => {
    const eust = booked(
      [
        { categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" },
        { categoryKey: "WARENEINKAUF", netCents: 0, taxCode: "EUST", taxCents: 500 },
      ],
      12400,
    );
    expectCode(() => planIncomingPayment({ booking: eust.ref(), payment: pay(12000, 400), docType: "INVOICE", payablesAccount: ACC.payables }), "SKONTO_NOT_ALLOWED");
    eust.post(planIncomingPayment({ booking: eust.ref(), payment: pay(12400), docType: "INVOICE", payablesAccount: ACC.payables }));
    const cn = booked([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }], 11900, { docType: "CREDIT_NOTE" });
    expectCode(() => planIncomingPayment({ booking: cn.ref(), payment: pay(11600, 300), docType: "CREDIT_NOTE", payablesAccount: ACC.payables }), "SKONTO_NOT_ALLOWED");
  });

  it("mehrere Skonti kumulativ = eine Verteilung des Gesamtskontos, auch nach Gegenbuchung", () => {
    const single = booked(MIXED, MIXED_GROSS);
    single.post(planIncomingPayment({ booking: single.ref(), payment: pay(0, 309), docType: "INVOICE", payablesAccount: ACC.payables }));
    const target = balances(single.settlingLines());

    const split = booked(MIXED, MIXED_GROSS);
    split.post(planIncomingPayment({ booking: split.ref(), payment: pay(7000, 150), docType: "INVOICE", payablesAccount: ACC.payables }));
    split.post(planIncomingPayment({ booking: split.ref(), payment: pay(8157, 159), docType: "INVOICE", payablesAccount: ACC.payables }));
    const got = balances(split.settlingLines());
    for (const acc of [ACC.buero, ACC.literatur, ACC.vst19, ACC.vst7]) expect(got.get(acc)).toBe(target.get(acc));
    expect(open(split)).toBe(0);

    const rev = booked(MIXED, MIXED_GROSS);
    const first = rev.post(planIncomingPayment({ booking: rev.ref(), payment: pay(1000, 151), docType: "INVOICE", payablesAccount: ACC.payables }));
    rev.post(planIncomingPayment({ booking: rev.ref(), payment: pay(2000, 7), docType: "INVOICE", payablesAccount: ACC.payables }));
    rev.reverse(first.id);
    rev.post(planIncomingPayment({ booking: rev.ref(), payment: pay(MIXED_GROSS - 2000 - 309, 302), docType: "INVOICE", payablesAccount: ACC.payables }));
    const afterRev = balances(rev.settlingLines());
    for (const acc of [ACC.buero, ACC.literatur, ACC.vst19, ACC.vst7]) expect(afterRev.get(acc)).toBe(target.get(acc));
    expect(open(rev)).toBe(0);
  });
});

/** Deterministischer Zufall (LCG), damit Fehlschläge reproduzierbar sind. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const POOL: { categoryKey: string; taxCode: string }[] = [
  { categoryKey: "BUEROBEDARF", taxCode: "VST19" },
  { categoryKey: "FACHLITERATUR", taxCode: "VST7" },
  { categoryKey: "VERSICHERUNGEN", taxCode: "NO_VST" },
  { categoryKey: "GESCHENKE_NICHT_ABZ", taxCode: "VST_NICHT_ABZ" },
  { categoryKey: "GESCHENKE_NICHT_ABZ", taxCode: "VST_NICHT_ABZ7" },
  { categoryKey: "FREMDLEISTUNG_13B_EU", taxCode: "RC13B_EU" },
  { categoryKey: "FREMDLEISTUNG_13B", taxCode: "RC13B_OTHER" },
  { categoryKey: "WARENEINKAUF", taxCode: "IGE19" },
  { categoryKey: "PORTO", taxCode: "VST19" },
];

/** Brutto = Summe der zahlungswirksamen Beträge der Kontierung. */
function grossOf(lines: readonly IncomingAllocationLine[]): number {
  return lines.reduce((s, l) => {
    const c = taxCodeByValue(l.taxCode);
    if (c === null) throw new Error(l.taxCode);
    return s + payableOf({ netCents: l.netCents, taxCents: computeLineTax(l, c) }, c);
  }, 0);
}

/** Korrekturen (Salden ohne Kreditor/Geld) und Bemessungsgrundlagen je Kz über die ausgleichenden Zeilen. */
function corrections(m: MemIncoming): { accounts: Map<number, number>; kz: Map<string, number> } {
  const lines = m.settlingLines();
  const accounts = balances(lines.filter((l) => l.accountNumber !== ACC.payables && l.accountNumber !== ACC.bank));
  for (const [k, v] of [...accounts]) if (v === 0) accounts.delete(k);
  const kz = new Map<string, number>();
  for (const l of lines) if (l.vatKz !== null && l.vatBaseCents !== null) kz.set(l.vatKz, (kz.get(l.vatKz) ?? 0) + l.vatBaseCents);
  for (const [k, v] of [...kz]) if (v === 0) kz.delete(k);
  return { accounts, kz };
}

describe("planIncomingPayment: Invarianten (Property-Test)", () => {
  it("300 Zahlungsfolgen mit Teilzahlungen, Skonti und Gegenbuchungen: Summen exakt, kumulativ wie eine Verteilung", () => {
    const rnd = lcg(2442);
    const int = (max: number) => Math.floor(rnd() * max);
    let steps = 0;
    let exactChecks = 0;
    let reversalChecks = 0;
    let reversedSinceSkonto = false;
    for (let run = 0; run < 300; run++) {
      reversedSinceSkonto = false;
      const n = 1 + int(4);
      const lines: IncomingAllocationLine[] = [];
      for (let i = 0; i < n; i++) lines.push({ ...POOL[int(POOL.length)], netCents: 1 + int(run % 10 === 0 ? 50 : 200000) });
      const gross = grossOf(lines);
      const m = booked(lines, gross);
      const active: { id: string; amount: number; skonto: number }[] = [];
      for (let step = 0; step < 10 && open(m) > 0; step++) {
        steps++;
        if (active.length > 0 && rnd() < 0.15) {
          const idx = int(active.length);
          if (active[idx].skonto > 0) reversedSinceSkonto = true;
          m.reverse(active[idx].id);
          active.splice(idx, 1);
        } else {
          const remaining = open(m);
          const total = step >= 7 || rnd() < 0.3 ? remaining : 1 + int(remaining);
          const skonto = rnd() < 0.5 ? 0 : Math.min(total, int(Math.ceil(gross * 0.03)) + 1);
          const p = pay(total - skonto, skonto);
          const e = m.post(planIncomingPayment({ booking: m.ref(), payment: p, docType: "INVOICE", payablesAccount: ACC.payables }));
          active.push({ id: e.id, amount: p.amountCents, skonto: p.skontoCents });
          if (skonto > 0) reversedSinceSkonto = false;
        }
        // Kreditor = Brutto − aktive Zahlungen (Betrag + Skonto)
        expect(open(m)).toBe(gross - active.reduce((s, a) => s + a.amount + a.skonto, 0));
        const b = balances(m.allLines());
        // § 13b/ig. Erwerb: Umsatzsteuer = Vorsteuer je Kontenpaar; keine Korrektur über das Gebuchte hinaus
        expect(0 - (b.get(ACC.rcOut) ?? 0)).toBe(b.get(ACC.rcIn) ?? 0);
        expect(0 - (b.get(ACC.igeOut19) ?? 0)).toBe(b.get(ACC.igeIn19) ?? 0);
        for (const acc of [ACC.buero, ACC.literatur, ACC.versicherung, ACC.geschenkNichtAbz, ACC.fremd, ACC.waren, ACC.porto, ACC.vst19, ACC.vst7, ACC.rcIn, ACC.igeIn19]) {
          expect(b.get(acc) ?? 0).toBeGreaterThanOrEqual(0);
        }
        // Kumulativ: nach jeder Skontobuchung sind die Korrekturen = einmalige Verteilung des aktiven Gesamtskontos.
        // Nach der Gegenbuchung eines früheren Skontos (Generalumkehr) stimmt die Summe exakt, die Aufteilung je Konto
        // weicht höchstens um Rundungscent ab; die nächste Skontobuchung gleicht wieder exakt an.
        const total = active.reduce((s, a) => s + a.skonto, 0);
        const got = corrections(m);
        expect([...got.accounts.values()].reduce((s, v) => s + v, 0)).toBe(0 - total);
        if (total === 0) {
          expect(got.accounts.size).toBe(0);
          expect(got.kz.size).toBe(0);
        } else {
          const single = booked(lines, gross);
          single.post(planIncomingPayment({ booking: single.ref(), payment: pay(0, total), docType: "INVOICE", payablesAccount: ACC.payables }));
          const want = corrections(single);
          if (reversedSinceSkonto) {
            for (const acc of new Set([...got.accounts.keys(), ...want.accounts.keys()])) {
              expect(Math.abs((got.accounts.get(acc) ?? 0) - (want.accounts.get(acc) ?? 0))).toBeLessThanOrEqual(n);
            }
            reversalChecks++;
          } else {
            expect(got.accounts).toEqual(want.accounts);
            expect(got.kz).toEqual(want.kz);
            exactChecks++;
          }
        }
      }
    }
    expect(steps).toBeGreaterThan(900);
    expect(exactChecks).toBeGreaterThan(200);
    expect(reversalChecks).toBeGreaterThan(10);
  });
});
