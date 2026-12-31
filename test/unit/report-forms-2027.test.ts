/**
 * Formulartabellen 2027 (rein): USt-Voranmeldung 2027 mit denselben Zeilen, Kennzahlen und Rechenregeln wie 2026, aber als
 * ungeprüft gekennzeichnet; Anlage EÜR 2027 nicht veröffentlicht -> letzte bekannte Fassung 2026 mit Hinweis.
 */
import { describe, expect, it } from "vitest";
import { publishedBaseRateHint } from "@/domain/dunning/base-rate";
import { aveuerValues, type RegisterRow } from "@/domain/accounting/asset/register";
import { defaultEuerFormYear, euerFormPendingText, euerForms, ustvaForms } from "@/domain/accounting/report/forms";
import { FORM_SOURCES } from "@/domain/accounting/report/forms/sources";
import { USTVA_LINES_2026 } from "@/domain/accounting/report/vat/ustva-2026";
import { USTVA_LINES_2027, ustvaLineByKz2027 } from "@/domain/accounting/report/vat/ustva-2027";

/** [Kennzahl, Zeile] fest notiert, damit eine Änderung an der Tabelle 2026 hier auffällt. */
const EXPECTED: ReadonlyArray<[number, number]> = [
  [81, 13], [86, 14], [41, 19], [43, 22], [21, 35], [60, 34], [45, 36], [46, 30], [47, 30], [84, 32], [85, 32],
  [89, 25], [93, 26], [66, 38], [61, 39], [62, 40], [67, 41], [39, 49], [83, 50],
];

describe("USt-Voranmeldung 2027", () => {
  it("Kennzahlen, Zeilen und Rechenregeln", () => {
    for (const [kz, line] of EXPECTED) expect(ustvaLineByKz2027(kz)?.line, `Kz ${kz}`).toBe(line);
    const core = (l: (typeof USTVA_LINES_2026)[number]) => ({ line: l.line, kz: l.kz, taxKz: l.taxKz, kind: l.kind, text: l.text, rule: l.rule });
    expect(USTVA_LINES_2027.map(core)).toEqual(USTVA_LINES_2026.map(core));
  });

  it("nichts gilt als am Vordruck geprüft; Tabelle 2026 bleibt geprüft", () => {
    const f = ustvaForms(2027)?.ustva;
    if (!f) throw new Error("Tabelle 2027 fehlt");
    for (const l of [...f.lines, ...f.prepaymentLines, f.correctionLine, f.prepaymentCorrectionLine]) expect(l).toMatchObject({ verified: false, page: null, source: "USTVA_2027" });
    expect(FORM_SOURCES.USTVA_2027.sha256).toBeNull();
    expect(ustvaForms(2027)?.unverifiedNote).toContain("noch nicht am Vordruck selbst geprüft");
    for (const l of USTVA_LINES_2026) expect(l.source).toBe("USTVA_2026");
  });

  it("Sondervorauszahlung: Jahreszahlen angepasst, Kz 38 in Zeile 9", () => {
    const lines = ustvaForms(2027)?.ustva.prepaymentLines ?? [];
    expect(lines.find((l) => l.line === 8)?.text).toContain("Kalenderjahr 2026");
    expect(lines.find((l) => l.kz === 38)).toMatchObject({ line: 9, text: "2. Davon 1/11 = Sondervorauszahlung 2027" });
    expect(lines.some((l) => l.text.includes("2025"))).toBe(false);
  });
});

describe("Anlage EÜR 2027 (nicht veröffentlicht)", () => {
  it("Standard ist die Fassung 2026; andere Jahre bleiben beim Berichtsjahr", () => {
    expect([2025, 2026, 2027, 2028].map(defaultEuerFormYear)).toEqual([2025, 2026, 2026, 2028]);
    expect(euerForms(2027)).toBeNull();
  });

  it("Hinweis nur für 2027 nach Fassung 2026", () => {
    expect(euerFormPendingText(2027, 2026)).toBe("Vordruck 2027 noch nicht veröffentlicht (Stand 30.12.2026), Zeilen nach Vordruck 2026. Vor der Abgabe am Vordruck 2027 prüfen.");
    expect(euerFormPendingText(2026, 2026)).toBeNull();
    expect(euerFormPendingText(2028, 2026)).toBeNull();
  });

  it("AVEÜR: Sammelposten rücken um ein Jahr, der Posten 2027 steht in der Zeile des laufenden Jahres", () => {
    const zero = { startCents: 0, additionsCents: 0, afaCents: 0, disposalsCents: 0, endCents: 0 };
    const groups = { INTANGIBLE: zero, VEHICLE: zero, OFFICE: zero, OTHER: zero } as unknown as Parameters<typeof aveuerValues>[3];
    const pool = { method: "POOL", poolYear: 2027, group: "OTHER", costCents: 50_000, bookValueStartCents: 0, additionsCents: 50_000, depreciationCents: 10_000, plannedDepreciationCents: 10_000, disposalCents: 0, bookValueEndCents: 40_000, hint: null } as unknown as RegisterRow;
    const values = aveuerValues(2026, 2027, [pool], groups) ?? [];
    const formation = values.filter((v) => v.kind === "POOL_FORMATION" || v.kind === "POOL_COST");
    expect(formation.find((v) => v.poolYear === 2027)).toMatchObject({ formPoolYear: 2026, valueCents: 50_000 });
    expect(new Set(values.flatMap((v) => v.poolYear ?? []))).toEqual(new Set([2027, 2026, 2025, 2024, 2023]));
    expect(values.find((v) => v.kind === "TOTAL_POOL_RELEASE")?.valueCents).toBe(10_000);
  });
});

describe("bekannt gegebener Basiszinssatz", () => {
  it("nennt den Satz des Halbjahres, sonst nichts", () => {
    expect(publishedBaseRateHint(new Date("2027-01-01T00:00:00.000Z"))).toBe(" Die Deutsche Bundesbank hat 2,02 % bekannt gegeben (22.12.2026).");
    expect(publishedBaseRateHint(new Date("2026-07-01T00:00:00.000Z"))).toContain("1,52 %");
    expect(publishedBaseRateHint(new Date("2027-07-01T00:00:00.000Z"))).toBe("");
  });
});
