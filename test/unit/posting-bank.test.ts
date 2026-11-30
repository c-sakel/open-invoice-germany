import { describe, expect, it } from "vitest";
import { planBankCashEntry, planBankCategoryEntry, bankCategoryUsable, type BankCategoryEntryInput } from "@/domain/accounting/posting/bank";
import type { ManualAccount, ManualCategory } from "@/domain/accounting/posting/manual";
import { categoryRows, chartRows } from "@/domain/accounting/chart";
import { deriveKz } from "@/domain/accounting/posting/kz";
import { validateEntryDraft, type JournalEntryDraft } from "@/domain/accounting/journal/draft";
import { AccountingError } from "@/domain/accounting/errors";

// Testjahr 2459 (reine Funktionen, keine Datenbank). SKR03: Bank 1200, Kasse 1000, Geldtransit 1360.
const accounts: ManualAccount[] = chartRows("SKR03")
  .filter((r): r is typeof r & { number: number } => r.number !== null)
  .map((r) => ({ number: r.number, kind: r.kind, systemKey: r.systemKey ?? null, archived: false }));
const categories: ManualCategory[] = categoryRows("SKR03").map((c) => ({
  key: c.key,
  direction: c.direction,
  accountNumber: c.accountNumber,
  defaultTaxCode: c.defaultTaxCode,
  deductibleBasisPoints: c.deductibleBasisPoints,
  archived: false,
}));
const cat = (key: string): ManualCategory | undefined => categories.find((c) => c.key === key);

function plan(over: Partial<BankCategoryEntryInput> & { categoryKey?: string } = {}): JournalEntryDraft {
  const { categoryKey, ...rest } = over;
  return planBankCategoryEntry({
    direction: "DBIT",
    amountCents: 11900,
    day: "2459-03-15",
    category: cat(categoryKey ?? "BUEROBEDARF"),
    moneyAccount: 1200,
    accounts,
    taxation: "SOLL",
    assignmentId: "asg-2459-0001",
    text: "Umsatz",
    ...rest,
  });
}

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(AccountingError);
    expect((e as AccountingError).code).toBe(code);
    return;
  }
  throw new Error(`kein Fehler, erwartet ${code}`);
}

const line = (d: JournalEntryDraft, n: number) => {
  const l = d.lines.find((x) => x.accountNumber === n);
  if (!l) throw new Error(`Zeile ${n} fehlt`);
  return l;
};

function checked(d: JournalEntryDraft) {
  const v = validateEntryDraft(d);
  expect(v.lines.filter((l) => l.side === "D").reduce((s, l) => s + l.amountCents, 0)).toBe(v.lines.filter((l) => l.side === "C").reduce((s, l) => s + l.amountCents, 0));
  return v;
}

describe("Bankbuchung auf Kategorie", () => {
  it("Kopf: Herkunft BANK, Herkunfts-Id = Zuordnung, Berliner Mitternacht", () => {
    const d = plan();
    expect(d.origin).toBe("BANK");
    expect(d.originId).toBe("asg-2459-0001");
    expect(d.bookingDate).toEqual(d.documentDate);
    checked(d);
  });

  it("Gebühr DBIT ohne Steuer: Aufwand brutto an Bank", () => {
    const d = plan({ categoryKey: "BANKGEBUEHREN", amountCents: 990 });
    expect(d.lines).toHaveLength(2);
    expect(line(d, 1200)).toMatchObject({ side: "C", amountCents: 990 });
    expect(d.lines.find((l) => l.side === "D")).toMatchObject({ amountCents: 990, categoryKey: "BANKGEBUEHREN" });
    expect(d.lines.every((l) => (l.vatKz ?? null) === null)).toBe(true);
    checked(d);
  });

  it("Software 119 DBIT mit VST19: netto 100, Vorsteuer 19 mit Kz, Bank 119", () => {
    const d = plan({ categoryKey: "SOFTWARE", amountCents: 11900, taxCode: "VST19" });
    expect(d.lines.find((l) => l.categoryKey === "SOFTWARE")).toMatchObject({ side: "D", amountCents: 10000 });
    const vst = d.lines.find((l) => l.taxCode === "VST19" && l.vatKz);
    expect(vst).toMatchObject({ side: "D", amountCents: 1900, vatKz: "66" });
    expect(line(d, 1200)).toMatchObject({ side: "C", amountCents: 11900 });
    checked(d);
  });

  it("Einnahme 119 CRDT: Umsatzsteuer sofort fällig, bei Soll und Ist gleich, mit Kz", () => {
    const soll = plan({ direction: "CRDT", categoryKey: "EINNAHME_19", amountCents: 11900, taxCode: "UST19", taxation: "SOLL" });
    const ist = plan({ direction: "CRDT", categoryKey: "EINNAHME_19", amountCents: 11900, taxCode: "UST19", taxation: "IST" });
    expect(ist.lines).toEqual(soll.lines);
    expect(line(soll, 1200)).toMatchObject({ side: "D", amountCents: 11900 });
    const ust = soll.lines.find((l) => l.taxCode === "UST19" && l.vatKz !== null && l.side === "C" && l.amountCents === 1900);
    expect(ust).toMatchObject({ vatKz: "81", vatBaseCents: 10000 });
    expect(soll.lines.find((l) => l.categoryKey === "EINNAHME_19")).toMatchObject({ side: "C", amountCents: 10000 });
    // keine Zeile auf einem Konto „nicht fällig“
    const notDue = accounts.filter((a) => a.systemKey?.startsWith("VAT_OUT_NOT_DUE")).map((a) => a.number);
    expect(soll.lines.some((l) => notDue.includes(l.accountNumber))).toBe(false);
    // Kennzahl entspricht der Ableitung der Buchungsregel
    for (const l of soll.lines) {
      const a = accounts.find((x) => x.number === l.accountNumber);
      if (!a) throw new Error("Konto");
      expect(deriveKz({ side: l.side, taxCode: l.taxCode, vatBaseCents: l.vatBaseCents }, a)).toMatchObject({ vatKz: l.vatKz ?? null });
    }
    checked(soll);
  });

  it("USt-Zahlung DBIT und Erstattung CRDT ohne Kz", () => {
    const pay = plan({ categoryKey: "UST_ZAHLUNG", amountCents: 50000 });
    const refund = plan({ direction: "CRDT", categoryKey: "UST_ZAHLUNG", amountCents: 50000 });
    for (const d of [pay, refund]) {
      expect(d.lines).toHaveLength(2);
      expect(d.lines.every((l) => (l.vatKz ?? null) === null && (l.taxCode ?? null) === null)).toBe(true);
      checked(d);
    }
    expect(line(pay, 1200).side).toBe("C");
    expect(line(refund, 1200).side).toBe("D");
  });

  it("Steuerschlüssel bei Steuerzahlung, Privat und Umbuchung -> VALIDATION", () => {
    expectCode(() => plan({ categoryKey: "UST_ZAHLUNG", taxCode: "VST19" }), "VALIDATION");
    expectCode(() => plan({ categoryKey: "PRIVATENTNAHME", taxCode: "VST19" }), "VALIDATION");
    expectCode(() => plan({ categoryKey: "UMBUCHUNG", taxCode: "VST19" }), "VALIDATION");
  });

  it("Privatentnahme DBIT (D Entnahme / C Bank), Einlage CRDT; Einlage als DBIT und Entnahme als CRDT abgelehnt", () => {
    const out = plan({ categoryKey: "PRIVATENTNAHME", amountCents: 20000 });
    expect(line(out, 1800)).toMatchObject({ side: "D", amountCents: 20000 });
    expect(line(out, 1200).side).toBe("C");
    const dep = plan({ direction: "CRDT", categoryKey: "PRIVATEINLAGE", amountCents: 20000 });
    expect(line(dep, 1890)).toMatchObject({ side: "C", amountCents: 20000 });
    expect(line(dep, 1200).side).toBe("D");
    checked(out);
    checked(dep);
    expectCode(() => plan({ categoryKey: "PRIVATEINLAGE" }), "BANK_DIRECTION_MISMATCH");
    expectCode(() => plan({ direction: "CRDT", categoryKey: "PRIVATENTNAHME" }), "BANK_DIRECTION_MISMATCH");
  });

  it("Private Steuern nur als Ausgabe (D8)", () => {
    checked(plan({ categoryKey: "PRIVATSTEUERN" }));
    expectCode(() => plan({ direction: "CRDT", categoryKey: "PRIVATSTEUERN" }), "BANK_DIRECTION_MISMATCH");
  });

  it("Richtung D8: Einnahme-Kategorie als DBIT und Ausgabe-Kategorie als CRDT -> BANK_DIRECTION_MISMATCH", () => {
    expectCode(() => plan({ categoryKey: "EINNAHME_19", taxCode: "UST19" }), "BANK_DIRECTION_MISMATCH");
    expectCode(() => plan({ direction: "CRDT", categoryKey: "BUEROBEDARF" }), "BANK_DIRECTION_MISMATCH");
  });

  it("archiviert, unbekannt, ohne Konto -> CATEGORY_UNUSABLE", () => {
    expectCode(() => plan({ category: { ...cat("BUEROBEDARF")!, archived: true } }), "CATEGORY_UNUSABLE");
    expectCode(() => plan({ category: { ...cat("BUEROBEDARF")!, accountNumber: null } }), "CATEGORY_UNUSABLE");
    expectCode(() => plan({ category: undefined }), "CATEGORY_UNUSABLE");
    const archivedAccount = accounts.map((a) => (a.number === cat("BUEROBEDARF")!.accountNumber ? { ...a, archived: true } : a));
    expectCode(() => plan({ accounts: archivedAccount }), "CATEGORY_UNUSABLE");
  });

  it("Umbuchung beide Richtungen über das Geldtransitkonto, ohne Steuer, je Umsatz eine Buchung", () => {
    const out = plan({ categoryKey: "UMBUCHUNG", amountCents: 100000 });
    expect(out.lines).toEqual([
      expect.objectContaining({ accountNumber: 1360, side: "D", amountCents: 100000 }),
      expect.objectContaining({ accountNumber: 1200, side: "C", amountCents: 100000 }),
    ]);
    const inn = plan({ direction: "CRDT", categoryKey: "UMBUCHUNG", amountCents: 100000 });
    expect(inn.lines).toEqual([
      expect.objectContaining({ accountNumber: 1200, side: "D", amountCents: 100000 }),
      expect.objectContaining({ accountNumber: 1360, side: "C", amountCents: 100000 }),
    ]);
    expect(out.lines.concat(inn.lines).every((l) => (l.taxCode ?? null) === null && (l.vatKz ?? null) === null)).toBe(true);
    checked(out);
    checked(inn);
  });

  it("Geldkonto muss ein Geldkonto sein; Betrag und Zuordnung geprüft", () => {
    expectCode(() => plan({ moneyAccount: 8400 }), "VALIDATION");
    expectCode(() => plan({ moneyAccount: 1299 }), "ACCOUNT_UNKNOWN");
    expectCode(() => plan({ amountCents: 0 }), "AMOUNT_INVALID");
    expectCode(() => plan({ amountCents: 1.5 }), "AMOUNT_INVALID");
    expectCode(() => plan({ assignmentId: "  " }), "ORIGIN_MISSING");
    expectCode(() => plan({ day: "2459-13-01" }), "VALIDATION");
  });

  it("Steuerschlüssel der Regel in der Vorabprüfung: Richtung, unbekannt, steuerfreie Kategorien", () => {
    expect(bankCategoryUsable(cat("SOFTWARE"), accounts, "DBIT", "VST19")).toBe(true);
    expect(bankCategoryUsable(cat("SOFTWARE"), accounts, "DBIT", "UST19")).toBe(false);
    expect(bankCategoryUsable(cat("SOFTWARE"), accounts, "DBIT", "XYZ")).toBe(false);
    expect(bankCategoryUsable(cat("UST_ZAHLUNG"), accounts, "DBIT", "VST19")).toBe(false);
    expect(bankCategoryUsable(cat("EINNAHME_19"), accounts, "CRDT", "UST19")).toBe(true);
    expect(bankCategoryUsable(cat("SOFTWARE"), accounts, "DBIT", null)).toBe(true);
  });

  it("bankCategoryUsable spiegelt die Prüfung ohne Fehler", () => {
    expect(bankCategoryUsable(cat("BANKGEBUEHREN"), accounts, "DBIT")).toBe(true);
    expect(bankCategoryUsable(cat("BANKGEBUEHREN"), accounts, "CRDT")).toBe(false);
    expect(bankCategoryUsable(cat("ANLAGE_PKW"), accounts, "DBIT")).toBe(true);
    expect(bankCategoryUsable(cat("ANLAGE_PKW"), accounts, "CRDT")).toBe(false);
    expect(bankCategoryUsable(undefined, accounts, "DBIT")).toBe(false);
  });
});

describe("Anlagenkauf als Bankziel (Plan 24d D8)", () => {
  it("DBIT „Anlagenkauf Büroeinrichtung“ 1.190,00: D 0420 1.000,00 / D Vorsteuer 190,00 Kz 66 / C Bank 1.190,00", () => {
    const d = plan({ categoryKey: "ANLAGE_BUEROEINRICHTUNG", amountCents: 119_000 });
    expect(d.lines).toEqual([
      expect.objectContaining({ accountNumber: 420, side: "D", amountCents: 100_000, taxCode: "VST19", categoryKey: "ANLAGE_BUEROEINRICHTUNG" }),
      expect.objectContaining({ accountNumber: 1576, side: "D", amountCents: 19_000, taxCode: "VST19", vatKz: "66" }),
      expect.objectContaining({ accountNumber: 1200, side: "C", amountCents: 119_000 }),
    ]);
    expect(checked(d).totalCents).toBe(119_000);
  });

  it("Vorsteuer wie eine Ausgabe: gleiche Zeilen wie eine EXPENSE-Kategorie mit demselben Schlüssel", () => {
    const asset = plan({ categoryKey: "ANLAGE_BGA", amountCents: 59_500 });
    const expense = plan({ categoryKey: "BUEROBEDARF", amountCents: 59_500, taxCode: "VST19" });
    const shape = (x: JournalEntryDraft) => x.lines.map((l) => [l.side, l.amountCents, l.taxCode ?? null, l.vatKz ?? null]);
    expect(shape(asset)).toEqual(shape(expense));
    expect(asset.lines[0]).toMatchObject({ accountNumber: 300, side: "D", amountCents: 50_000 });
    const noTax = plan({ categoryKey: "ANLAGE_BGA", amountCents: 10_000, taxCode: "NO_VST" });
    expect(noTax.lines).toEqual([expect.objectContaining({ accountNumber: 300, side: "D", amountCents: 10_000 }), expect.objectContaining({ accountNumber: 1200, side: "C", amountCents: 10_000 })]);
  });

  it("nur DBIT: Anlagenkauf als Einnahme (CRDT) -> BANK_DIRECTION_MISMATCH; Ausgangsschlüssel -> VALIDATION", () => {
    expectCode(() => plan({ direction: "CRDT", categoryKey: "ANLAGE_PKW" }), "BANK_DIRECTION_MISMATCH");
    expectCode(() => plan({ categoryKey: "ANLAGE_PKW", taxCode: "UST19" }), "VALIDATION");
  });
});

describe("Steuer je Satz (Eigenschaft)", () => {
  it("für Beträge 1..2000 und 119/1190/9999..: Entwurf gültig, Steuer = Brutto*Satz/(100+Satz) kaufmännisch, Netto + Steuer = Brutto", () => {
    const grosses = [...Array.from({ length: 2000 }, (_, i) => i + 1), 99_999, 1_234_567, 21_474_836];
    for (const [key, code, rate, dir] of [
      ["SOFTWARE", "VST19", 1900, "DBIT"],
      ["SOFTWARE", "VST7", 700, "DBIT"],
      ["EINNAHME_19", "UST19", 1900, "CRDT"],
      ["EINNAHME_7", "UST7", 700, "CRDT"],
    ] as const) {
      for (const gross of grosses) {
        const d = plan({ direction: dir, categoryKey: key, taxCode: code, amountCents: gross });
        const v = validateEntryDraft(d);
        const expectedTax = Number((BigInt(gross) * BigInt(rate) * BigInt(2) + BigInt(10000 + rate)) / (BigInt(10000 + rate) * BigInt(2)));
        const taxLine = d.lines.find((l) => l.taxCode === code && (l.accountNumber !== cat(key)!.accountNumber));
        expect(taxLine?.amountCents ?? 0).toBe(expectedTax);
        const catLine = d.lines.find((l) => l.categoryKey === key)!;
        expect(catLine.amountCents + expectedTax).toBe(gross);
        expect(v.totalCents).toBe(gross);
      }
    }
  });
});

describe("Bank und Kasse", () => {
  const base = { amountCents: 30000, day: "2459-04-02", bankMoney: 1200, cashMoney: 1000, assignmentId: "asg-2459-0002" } as const;

  it("Abhebung (DBIT): D Kasse / C Bank", () => {
    const d = planBankCashEntry({ ...base, direction: "DBIT", accounts });
    expect(d.origin).toBe("BANK");
    expect(d.originId).toBe("asg-2459-0002");
    expect(d.lines).toEqual([
      expect.objectContaining({ accountNumber: 1000, side: "D", amountCents: 30000 }),
      expect.objectContaining({ accountNumber: 1200, side: "C", amountCents: 30000 }),
    ]);
    checked(d);
  });

  it("Einzahlung (CRDT): D Bank / C Kasse", () => {
    const d = planBankCashEntry({ ...base, direction: "CRDT", accounts });
    expect(d.lines).toEqual([
      expect.objectContaining({ accountNumber: 1200, side: "D", amountCents: 30000 }),
      expect.objectContaining({ accountNumber: 1000, side: "C", amountCents: 30000 }),
    ]);
    checked(d);
  });

  it("Bank und Kasse müssen zur Art passen: zwei Bankkonten, Kasse als Bank, Transit -> VALIDATION", () => {
    const withBank2 = [...accounts, { number: 1210, kind: "MONEY" as const, systemKey: "BANK", archived: false }];
    expectCode(() => planBankCashEntry({ ...base, direction: "DBIT", cashMoney: 1210, accounts: withBank2 }), "VALIDATION");
    expectCode(() => planBankCashEntry({ ...base, direction: "DBIT", bankMoney: 1000, cashMoney: 1200, accounts }), "VALIDATION");
    expectCode(() => planBankCashEntry({ ...base, direction: "DBIT", cashMoney: 1360, accounts }), "VALIDATION");
  });

  it("gleiche Konten, kein Geldkonto, archiviert, Betrag 0 -> Fehler", () => {
    expectCode(() => planBankCashEntry({ ...base, direction: "DBIT", cashMoney: 1200, accounts }), "VALIDATION");
    expectCode(() => planBankCashEntry({ ...base, direction: "DBIT", cashMoney: 8400, accounts }), "VALIDATION");
    expectCode(() => planBankCashEntry({ ...base, direction: "DBIT", accounts: accounts.map((a) => (a.number === 1000 ? { ...a, archived: true } : a)) }), "ACCOUNT_ARCHIVED");
    expectCode(() => planBankCashEntry({ ...base, direction: "DBIT", amountCents: 0, accounts }), "AMOUNT_INVALID");
  });
});
