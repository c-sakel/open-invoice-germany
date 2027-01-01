/** One-Stop-Shop (rein): Einordnung, Aufteilung, Fristen und Importdatei. */
import { describe, expect, it } from "vitest";
import { ossKindWeights, ossVerdict, splitOssAmounts, type OssSource } from "@/domain/oss/classify";
import { ossPortalCsv } from "@/domain/oss/csv";
import { ossDue, ossQuarters } from "@/domain/oss/quarters";
import type { OssReport } from "@/domain/oss/report";
import { declaredQuarter, ossFigures, type OssEvent } from "@/domain/oss/report-calc";
import { rateToBasisPoints, standardRateBasisPoints } from "@/domain/oss/standard-rates";

const since = new Date("2027-01-01T00:00:00+01:00");
const source = (countryCode: string, over: Partial<OssSource> = {}): OssSource => ({
  taxScheme: "REGULAR", buyer: { countryCode, vatId: null }, issueDate: new Date("2027-02-03T10:00:00Z"), deliveryDate: null, deliveryEnd: null, lines: [], decision: null, ...over,
});

describe("Einordnung", () => {
  it.each([
    ["Belgien 21 %", source("BE"), 21, since, "OSS"],
    ["Zypern 19 %", source("CY"), 19, since, "OSS"],
    ["Österreich 19 %", source("AT"), 19, since, "CHECK_RATE"],
    ["Österreich 19 %, bestätigt", source("AT", { decision: "DOMESTIC" }), 19, since, "DOMESTIC"],
    ["Österreich 19 % ohne OSS", source("AT"), 19, null, "DOMESTIC"],
    ["Belgien 21 % ohne OSS", source("BE"), 21, null, "NOT_SET"],
    ["Leistung am Vortag des Beginns", source("BE", { deliveryDate: new Date("2026-12-31T10:00:00Z") }), 21, since, "NOT_SET"],
    ["Firma mit USt-IdNr.", source("BE", { buyer: { countryCode: "BE", vatId: "BE0123456789" } }), 21, since, "DOMESTIC"],
    ["Deutschland", source("DE"), 19, since, "DOMESTIC"],
    ["Schweiz", source("CH"), 19, since, "DOMESTIC"],
    ["Kleinunternehmer", source("BE", { taxScheme: "KLEINUNTERNEHMER" }), 21, since, "DOMESTIC"],
  ] as const)("%s", (_name, src, rate, start, verdict) => {
    expect(ossVerdict(src, "S", rate, { since: start })).toBe(verdict);
  });

  it("Sätze als Basispunkte mit Änderungen im Zeitverlauf", () => {
    expect(rateToBasisPoints(25.5)).toBe(2550);
    expect(standardRateBasisPoints("EE", new Date("2025-06-30T10:00:00Z"))).toBe(2200);
    expect(standardRateBasisPoints("EE", new Date("2025-07-01T10:00:00Z"))).toBe(2400);
    expect(standardRateBasisPoints("DE", since)).toBeNull();
  });

  it("teilt gemischte Rechnungen centgenau auf; ohne Angabe gilt die Voreinstellung", () => {
    const lines = [
      { lineType: "ITEM", taxCategory: "S", taxRate: 21, lineNetCents: 1000, ossCategory: "GOODS_DISTANCE" },
      { lineType: "ITEM", taxCategory: "S", taxRate: 21, lineNetCents: 2000, ossCategory: null },
    ];
    expect(ossKindWeights({ lines }, "S", 21, "SERVICE")).toEqual({ SERVICE: 2000, GOODS: 1000 });
    expect(ossKindWeights({ lines }, "S", 21, "GOODS")).toEqual({ SERVICE: 0, GOODS: 3000 });
    for (const sign of [1, -1]) {
      const parts = splitOssAmounts({ SERVICE: 2000, GOODS: 1000 }, sign * 2999, sign * 630);
      expect(parts.reduce((s, p) => s + p.netCents, 0)).toBe(sign * 2999);
      expect(parts.reduce((s, p) => s + p.taxCents, 0)).toBe(sign * 630);
    }
  });
});

describe("Fristen", () => {
  it("letzter Tag des Folgemonats, auch am Wochenende", () => {
    expect([1, 2, 3, 4].map((quarter) => ossDue({ year: 2027, quarter }))).toEqual(["2027-04-30", "2027-07-31", "2027-10-31", "2028-01-31"]);
    expect(new Date("2027-10-31").getUTCDay()).toBe(0);
  });

  it("Quartale vom Beginn bis heute", () => {
    expect(ossQuarters(new Date("2026-11-15T10:00:00Z"), new Date("2027-05-01T10:00:00Z"))).toEqual([{ year: 2027, quarter: 2 }, { year: 2027, quarter: 1 }, { year: 2026, quarter: 4 }]);
  });
});

describe("Meldung", () => {
  const event = (over: Partial<OssEvent>): OssEvent => ({
    period: { year: 2027, quarter: 1 }, docDay: "2027-02-03", recordedAt: new Date("2027-02-03T10:00:00Z"), countryCode: "GR", kind: "SERVICE", rateBasisPoints: 2400, netCents: 10000, taxCents: 2400, ...over,
  });

  it("nach der Abgabe erfasst: nächste Meldung, auch bei altem Belegdatum", () => {
    const late = event({ recordedAt: new Date("2027-04-10T10:00:00Z") });
    expect(declaredQuarter(late, new Map())).toBe(2027 * 4);
    expect(declaredQuarter(late, new Map([[2027 * 4, new Date("2027-04-05T10:00:00Z")]]))).toBe(2027 * 4 + 1);
  });

  it("Importdatei: Griechenland als EL, ermäßigter Satz, Waren nach Dienstleistungen", () => {
    const figures = ossFigures([event({}), event({ rateBasisPoints: 1300, taxCents: 1305, netCents: 10039 }), event({ kind: "GOODS", countryCode: "AT", rateBasisPoints: 2000, taxCents: 2000 })], new Map(), { year: 2027, quarter: 1 });
    const report: OssReport = { ...figures, year: 2027, quarter: 1, dueOn: "2027-04-30", ended: true, nil: false, undecided: [], notices: [], valuesSha256: "", submission: null };
    expect(ossPortalCsv(report)).toBe("#v2.0\n1,AT\n1,EL\n2,EL,STANDARD,24.00,100.00,24.00\n2,EL,REDUCED,13.00,100.39,13.05\n3,AT,STANDARD,20.00,100.00,20.00");
    expect(() => ossPortalCsv({ ...report, ended: false })).toThrow(/erst nach dem Ende/);
  });
});
