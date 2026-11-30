/**
 * ZM-CSV (CSV v3.0): Bytes gegen Fixture, Kopfzeilen aus der Importhilfe, Klaerposten blockieren, Zeilengrenze 1.500.
 */
import { describe, expect, it } from "vitest";
import { AccountingError } from "@/domain/accounting/errors";
import { ZM_CSV } from "@/domain/accounting/report/forms/sources";
import { zmCsv, zmPortalCsv } from "@/domain/accounting/report/zm/csv";
import type { ZmReport, ZmRow } from "@/domain/accounting/report/zm/report";

const row = (vatId: string, kind: "L" | "S", cents: number): ZmRow => ({ vatId, countryCode: vatId.slice(0, 2), kind, cents, euro: Math.trunc(cents / 100) });

function report(rows: ZmRow[], extra: Partial<ZmReport> = {}): ZmReport {
  return {
    year: 2026,
    period: "Q1",
    zmPeriod: "QUARTER",
    from: new Date("2025-12-31T23:00:00.000Z"),
    to: new Date("2026-03-31T22:00:00.000Z"),
    due: new Date("2026-04-27T00:00:00.000Z"),
    complete: true,
    smallBusiness: false,
    rounding: { mode: "TRUNCATE", verified: false },
    rows,
    clarify: [],
    warnings: [],
    notices: [],
    values: {},
    valuesSha256: "0".repeat(64),
    ...extra,
  };
}

const text = (b: Uint8Array) => new TextDecoder().decode(b);

describe("zmCsv", () => {
  it("Bytes gegen Fixture: Versionszeilen, Kopfzeile, Komma, LF, ganze Euro, EL, kein BOM, kein Schlusszeilenumbruch", () => {
    const bytes = zmCsv(report([row("EL123456789", "L", 12_345), row("FR12345678901", "L", 10_099_99), row("FR12345678901", "S", -150)]));
    const expected = [
      "#v3.0",
      "#ve3.2.1",
      "Umsatzsteuer-Identifikationsnummer (USt-IdNr.),Summe (Euro),Art der Leistung",
      "EL123456789,123,L",
      "FR12345678901,10099,L",
      "FR12345678901,-1,S",
    ].join("\n");
    expect(text(bytes)).toBe(expected);
    expect([...bytes.slice(0, 3)]).not.toEqual([0xef, 0xbb, 0xbf]);
    expect(ZM_CSV.encoding).toBe("UTF-8");
  });

  it("Summe 0 Euro entfaellt (auch nach dem Kuerzen)", () => {
    const out = text(zmCsv(report([row("FR12345678901", "L", 99), row("ATU12345678", "L", 100)])));
    expect(out.split("\n").slice(3)).toEqual(["ATU12345678,1,L"]);
  });

  it("Klaerposten blockieren den Export (VALIDATION mit Hinweis)", () => {
    const r = report([row("FR12345678901", "L", 100)], { clarify: [{ code: "ZM_VAT_ID_MISSING", reason: "MISSING", kind: "L", cents: 100, invoiceNumber: "R-1" }] });
    try {
      zmCsv(r);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(AccountingError);
      expect((e as AccountingError).code).toBe("VALIDATION");
      expect((e as AccountingError).details).toEqual(["ZM_VAT_ID_MISSING"]);
    }
  });

  it("1.500 Zeilen gehen, 1.501 nicht (ZM_TOO_MANY_LINES)", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => row(`FR${String(10_000_000_000 + i)}`, "L", 100));
    expect(text(zmCsv(report(many(1500)))).split("\n")).toHaveLength(3 + 1500);
    expect(() => zmCsv(report(many(1501)))).toThrowError(expect.objectContaining({ code: "ZM_TOO_MANY_LINES" }));
  });

  it("Formelanfang oder Sonderzeichen in der USt-IdNr. wird abgelehnt statt veraendert", () => {
    expect(() => zmCsv(report([row("=1+1", "L", 100)]))).toThrowError(expect.objectContaining({ code: "VALIDATION" }));
    expect(() => zmCsv(report([row("FR1,2", "L", 100)]))).toThrowError(expect.objectContaining({ code: "VALIDATION" }));
  });

  it("nicht ganzzahliger Euro-Wert wird abgelehnt", () => {
    expect(() => zmCsv(report([{ ...row("FR12345678901", "L", 100), euro: 1.5 }]))).toThrowError(expect.objectContaining({ code: "VALIDATION" }));
  });

  it("ohne Zeilen nur Versionszeilen und Kopf", () => {
    expect(text(zmCsv(report([])))).toBe(["#v3.0", "#ve3.2.1", ZM_CSV.header].join("\n"));
  });
});

describe("zmPortalCsv (gemeinsame Prüfung für UI, REST und MCP)", () => {
  it("vor dem Ende des Meldezeitraums gesperrt (ZM_NOT_ENDED)", () => {
    expect(() => zmPortalCsv(report([row("FR12345678901", "L", 100)], { complete: false }))).toThrowError(expect.objectContaining({ code: "ZM_NOT_ENDED" }));
  });

  it("Kleinunternehmer gesperrt (ZM_SMALL_BUSINESS), auch bei beendetem Zeitraum", () => {
    expect(() => zmPortalCsv(report([], { smallBusiness: true }))).toThrowError(expect.objectContaining({ code: "ZM_SMALL_BUSINESS" }));
  });

  it("danach gelten die Sperren von zmCsv; sonst identische Bytes", () => {
    const ok = report([row("FR12345678901", "L", 10_000)]);
    expect(text(zmPortalCsv(ok))).toBe(text(zmCsv(ok)));
    expect(() => zmPortalCsv(report([], { clarify: [{ code: "ZM_VAT_ID_MISSING", reason: "MISSING", kind: "L", cents: 100, invoiceNumber: "R-1" }] }))).toThrowError(expect.objectContaining({ code: "VALIDATION" }));
  });
});
