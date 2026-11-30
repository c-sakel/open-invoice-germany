import { describe, expect, it } from "vitest";
import { categoryRows, chartRows } from "@/domain/accounting/chart";
import { AccountingError } from "@/domain/accounting/errors";
import { validateEntryDraft } from "@/domain/accounting/journal/draft";
import { assertCategoryUsableForFlow, planCategoryLines, planManualEntry, type ManualAccount, type ManualCategory } from "@/domain/accounting/posting/manual";
import { planWithdrawal } from "@/domain/accounting/posting/withdrawal";

const ROWS = chartRows("SKR03");
const ACCOUNTS: ManualAccount[] = ROWS.flatMap((r) => (r.number === null ? [] : [{ number: r.number, kind: r.kind, systemKey: r.systemKey ?? null, archived: false }]));
const CATEGORIES: ManualCategory[] = categoryRows("SKR03").map((c) => ({
  key: c.key,
  direction: c.direction,
  accountNumber: c.accountNumber,
  defaultTaxCode: c.defaultTaxCode,
  deductibleBasisPoints: c.deductibleBasisPoints,
  archived: false,
}));
const cat = (key: string): ManualCategory => {
  const c = CATEGORIES.find((x) => x.key === key);
  if (!c) throw new Error(key);
  return c;
};
const KEY = "wd-unit-00000001";
const plan = (key: string, netCents: number, accounts: readonly ManualAccount[] = ACCOUNTS, smallBusiness = false) =>
  planWithdrawal({ category: cat(key), netCents, day: "2026-03-10", accounts, reason: "Entnahme Ware privat", idempotencyKey: KEY, smallBusiness });
const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return e instanceof AccountingError ? e.code : `OTHER:${String(e)}`;
  }
  return "OK";
};

describe("planWithdrawal", () => {
  it("19 %: netto 100,00 -> D Privat 119,00 / C Erlös 100,00 / C USt 19,00 mit Kz 81 und Basis 100,00", () => {
    const d = plan("WERTABGABE_WAREN_19", 10_000);
    expect(d.origin).toBe("MANUAL");
    expect(d.text).toBe("Unentgeltliche Wertabgabe");
    expect(d.reason).toBe("Entnahme Ware privat");
    expect(d.idempotencyKey).toBe(KEY);
    expect(d.lines).toEqual([
      { accountNumber: 1800, side: "D", amountCents: 11_900 },
      { accountNumber: 8910, side: "C", amountCents: 10_000, categoryKey: "WERTABGABE_WAREN_19", deductibleBasisPoints: 10000, taxCode: "UST19" },
      { accountNumber: 1776, side: "C", amountCents: 1_900, taxCode: "UST19", vatKz: "81", vatBaseCents: 10_000 },
    ]);
    expect(() => validateEntryDraft(d)).not.toThrow();
  });

  it("Kleinunternehmer (Ruling P10, § 19 UStG): 19-%-Kategorie ohne USt, keine Steuerzeile, keine Kz 81/86, Erlöszeile UST0_KU", () => {
    for (const key of ["WERTABGABE_WAREN_19", "WERTABGABE_KFZ_19", "WERTABGABE_LEISTUNG_7", "WERTABGABE_KFZ_OHNE"]) {
      const d = plan(key, 10_000, ACCOUNTS, true);
      expect(d.lines, key).toEqual([
        { accountNumber: 1800, side: "D", amountCents: 10_000 },
        { accountNumber: cat(key).accountNumber, side: "C", amountCents: 10_000, categoryKey: key, deductibleBasisPoints: 10000, taxCode: "UST0_KU" },
      ]);
      expect(d.lines.some((l) => l.vatKz !== undefined || l.vatBaseCents !== undefined), key).toBe(false);
      expect(() => validateEntryDraft(d)).not.toThrow();
    }
  });

  it("7 %: Kz 86, Steuer auf das 7-%-Konto", () => {
    const d = plan("WERTABGABE_LEISTUNG_7", 20_000);
    expect(d.lines.map((l) => [l.accountNumber, l.side, l.amountCents, l.vatKz ?? null, l.vatBaseCents ?? null])).toEqual([
      [1800, "D", 21_400, null, null],
      [8932, "C", 20_000, null, null],
      [1771, "C", 1_400, "86", 20_000],
    ]);
  });

  it("nie „nicht fällig“: kein Konto VAT_OUT_NOT_DUE im Entwurf, unabhängig von der Versteuerung", () => {
    const d = plan("WERTABGABE_KFZ_19", 12_345);
    const notDue = ACCOUNTS.filter((a) => a.systemKey?.startsWith("VAT_OUT_NOT_DUE_")).map((a) => a.number);
    expect(notDue.length).toBeGreaterThan(0);
    expect(d.lines.some((l) => notDue.includes(l.accountNumber))).toBe(false);
    expect(d.lines.find((l) => l.accountNumber === 1776)?.vatKz).toBe("81");
  });

  it("Steuer halb-auf gerundet (netto 1234 Cent -> 234,46 -> 234)", () => {
    const d = plan("WERTABGABE_WAREN_19", 1_234);
    expect(d.lines[2].amountCents).toBe(234);
    expect(d.lines[0].amountCents).toBe(1_468);
  });

  it("ohne USt: D Privat / C Konto, keine Kennzahl, kein Steuerschlüssel", () => {
    const d = plan("WERTABGABE_KFZ_OHNE", 5_000);
    expect(d.lines).toEqual([
      { accountNumber: 1800, side: "D", amountCents: 5_000 },
      { accountNumber: 8924, side: "C", amountCents: 5_000, categoryKey: "WERTABGABE_KFZ_OHNE", deductibleBasisPoints: 10000 },
    ]);
  });

  it("Kleinstbetrag mit Steuer 0: Erlöszeile trägt Kz und Basis", () => {
    const d = plan("WERTABGABE_WAREN_19", 2);
    expect(d.lines).toHaveLength(2);
    expect(d.lines[1]).toMatchObject({ accountNumber: 8910, amountCents: 2, taxCode: "UST19", vatKz: "81", vatBaseCents: 2 });
    expect(d.lines[0].amountCents).toBe(2);
    expect(() => validateEntryDraft(d)).not.toThrow();
  });

  it("Kfz-Kategorie liegt auf dem Konto mit EÜR-Schlüssel BE_ENTNAHME_KFZ", () => {
    const d = plan("WERTABGABE_KFZ_19", 10_000);
    const account = ROWS.find((r) => r.number === d.lines[1].accountNumber);
    expect(account?.euerKey).toBe("BE_ENTNAHME_KFZ");
    const other = ROWS.find((r) => r.number === plan("WERTABGABE_TELEFON_19", 10_000).lines[1].accountNumber);
    expect(other?.euerKey).toBe("BE_ENTNAHME_SONST");
  });

  it("Fehler: keine Wertabgabe-Kategorie, archiviert, ohne Konto, Konto anderer Art, Betrag", () => {
    expect(code(() => planWithdrawal({ category: cat("EINNAHME_19"), netCents: 100, day: "2026-03-10", accounts: ACCOUNTS, reason: "Entnahme Ware privat", idempotencyKey: KEY, smallBusiness: false }))).toBe("WITHDRAWAL_CATEGORY");
    expect(code(() => planWithdrawal({ category: undefined, netCents: 100, day: "2026-03-10", accounts: ACCOUNTS, reason: "Entnahme Ware privat", idempotencyKey: KEY, smallBusiness: false }))).toBe("WITHDRAWAL_CATEGORY");
    expect(code(() => planWithdrawal({ category: { ...cat("WERTABGABE_WAREN_19"), archived: true }, netCents: 100, day: "2026-03-10", accounts: ACCOUNTS, reason: "Entnahme Ware privat", idempotencyKey: KEY, smallBusiness: false }))).toBe("WITHDRAWAL_CATEGORY");
    expect(code(() => planWithdrawal({ category: { ...cat("WERTABGABE_WAREN_19"), accountNumber: null }, netCents: 100, day: "2026-03-10", accounts: ACCOUNTS, reason: "Entnahme Ware privat", idempotencyKey: KEY, smallBusiness: false }))).toBe("WITHDRAWAL_CATEGORY");
    expect(code(() => plan("WERTABGABE_WAREN_19", 100, ACCOUNTS.map((a) => (a.number === 8910 ? { ...a, kind: "EXPENSE" as const } : a))))).toBe("WITHDRAWAL_CATEGORY");
    expect(code(() => plan("WERTABGABE_WAREN_19", 0))).toBe("AMOUNT_INVALID");
  });

  it("Fehler: Konten fehlen oder sind archiviert", () => {
    expect(code(() => plan("WERTABGABE_WAREN_19", 100, ACCOUNTS.filter((a) => a.systemKey !== "PRIVATE_WITHDRAWAL")))).toBe("ACCOUNT_UNKNOWN");
    expect(code(() => plan("WERTABGABE_WAREN_19", 100, ACCOUNTS.filter((a) => a.systemKey !== "VAT_OUT_19")))).toBe("ACCOUNT_UNKNOWN");
    expect(code(() => plan("WERTABGABE_WAREN_19", 100, ACCOUNTS.map((a) => (a.number === 8910 ? { ...a, archived: true } : a))))).toBe("ACCOUNT_ARCHIVED");
    expect(code(() => plan("WERTABGABE_WAREN_19", 100, ACCOUNTS.map((a) => (a.systemKey === "VAT_OUT_19" ? { ...a, archived: true } : a))))).toBe("ACCOUNT_ARCHIVED");
    // Steuerfrei braucht das Steuerkonto nicht.
    expect(code(() => plan("WERTABGABE_KFZ_OHNE", 100, ACCOUNTS.filter((a) => a.systemKey !== "VAT_OUT_19")))).toBe("OK");
  });

  it("Kategorie mit unpassendem Standardschlüssel (Eingang, 0 %) -> WITHDRAWAL_CATEGORY", () => {
    for (const tax of ["VST19", "UST0_AUSFUHR", "NOPE"]) {
      expect(code(() => planWithdrawal({ category: { ...cat("WERTABGABE_WAREN_19"), defaultTaxCode: tax }, netCents: 100, day: "2026-03-10", accounts: ACCOUNTS, reason: "Entnahme Ware privat", idempotencyKey: KEY, smallBusiness: false })), tax).toBe("WITHDRAWAL_CATEGORY");
    }
  });
});

describe("WITHDRAWAL-Zweig in posting/manual.ts lässt bestehende Handbuchungen unberührt", () => {
  const base = { date: "2026-03-10", text: "Handbuchung", reason: "Beleg liegt in Papierform vor", idempotencyKey: "manual-unit-0001" };
  const ctx = { categories: CATEGORIES, accounts: ACCOUNTS, taxation: "SOLL" as const };
  const lines = (categoryKey: string, flow: "IN" | "OUT", gross: number) =>
    planManualEntry({ ...base, mode: "CATEGORY", categoryKey, flow, grossCents: gross, moneyAccountNumber: 1200 }, ctx).lines.map((l) => [l.accountNumber, l.side, l.amountCents]);

  it("Einnahme, Ausgabe, Anlage, Privat, Steuerzahlung, Umbuchung buchen wie zuvor", () => {
    expect(lines("EINNAHME_19", "IN", 11_900)).toEqual([[1200, "D", 11_900], [8400, "C", 10_000], [1776, "C", 1_900]]);
    expect(lines("BUEROBEDARF", "OUT", 11_900)).toEqual([[4930, "D", 10_000], [1576, "D", 1_900], [1200, "C", 11_900]]);
    expect(lines("ANLAGE_BUEROEINRICHTUNG", "OUT", 11_900)).toEqual([[420, "D", 10_000], [1576, "D", 1_900], [1200, "C", 11_900]]);
    expect(lines("PRIVATENTNAHME", "OUT", 5_000)).toEqual([[1800, "D", 5_000], [1200, "C", 5_000]]);
    expect(lines("PRIVATEINLAGE", "IN", 5_000)).toEqual([[1200, "D", 5_000], [1890, "C", 5_000]]);
    expect(lines("UST_ZAHLUNG", "OUT", 5_000)).toEqual([[1780, "D", 5_000], [1200, "C", 5_000]]);
  });

  it("falsche Richtung der bestehenden Arten wird weiter abgelehnt", () => {
    expect(code(() => lines("EINNAHME_19", "OUT", 100))).toBe("VALIDATION");
    expect(code(() => lines("BUEROBEDARF", "IN", 100))).toBe("VALIDATION");
    expect(code(() => lines("PRIVATENTNAHME", "IN", 100))).toBe("VALIDATION");
    expect(code(() => lines("PRIVATEINLAGE", "OUT", 100))).toBe("VALIDATION");
  });

  it("WITHDRAWAL wird in jeder Richtung abgelehnt (Handbuchung, Bank/Kasse)", () => {
    for (const flow of ["IN", "OUT"] as const) {
      expect(code(() => lines("WERTABGABE_WAREN_19", flow, 11_900)), flow).toBe("VALIDATION");
      expect(code(() => assertCategoryUsableForFlow(cat("WERTABGABE_WAREN_19"), ACCOUNTS, flow)), flow).toBe("BANK_DIRECTION_MISMATCH");
      expect(
        code(() => planCategoryLines({ category: cat("WERTABGABE_KFZ_OHNE"), flow, grossCents: 1_000, moneyAccountNumber: 1200 }, ACCOUNTS, { bankRules: true, flowMismatchCode: "BANK_DIRECTION_MISMATCH" })),
        flow,
      ).toBe("BANK_DIRECTION_MISMATCH");
    }
  });
});
