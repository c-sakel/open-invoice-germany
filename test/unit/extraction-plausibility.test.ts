import { describe, expect, it } from "vitest";
import { checkSuggestion } from "@/domain/incoming/extract/plausibility";
import type { ExtractionSuggestion } from "@/schemas/extraction";

const ctx = { receivedAt: new Date("2026-11-20T10:00:00.000Z"), ownIbans: [] as string[], ownVatIds: [] as string[] };
const GOOD_IBAN = "DE89370400440532013000";

function base(over: Partial<ExtractionSuggestion> = {}): ExtractionSuggestion {
  return {
    supplierName: "Muster Lieferant GmbH",
    supplierVatId: null,
    number: "R-1",
    issueDate: "2026-11-10",
    dueDate: "2026-11-24",
    currency: "EUR",
    grossCents: 11900,
    netCents: 10000,
    taxCents: 1900,
    taxes: [{ rateBasisPoints: 1900, netCents: 10000, taxCents: 1900 }],
    iban: null,
    docType: null,
    ...over,
  };
}

describe("Plausibilitaet des Auslesevorschlags", () => {
  it("gueltiger Beleg mit 19 % ist plausibel", () => {
    const r = checkSuggestion(base(), ctx);
    expect(r.plausible).toBe(true);
    expect(r.hints).toEqual([]);
    expect(r.suggestion.taxes).toHaveLength(1);
  });

  it("gemischte Saetze 7 % und 19 %", () => {
    const r = checkSuggestion(
      base({
        netCents: 20000,
        taxCents: 2600,
        grossCents: 22600,
        taxes: [
          { rateBasisPoints: 1900, netCents: 10000, taxCents: 1900 },
          { rateBasisPoints: 700, netCents: 10000, taxCents: 700 },
        ],
      }),
      ctx,
    );
    expect(r.plausible).toBe(true);
    expect(r.suggestion.taxes).toHaveLength(2);
  });

  it("Rundung um 1 Cent ist ok, 2 Cent ergeben SUM_MISMATCH und die Werte bleiben", () => {
    // 999 ct x 19 % = 189,81 ct: korrekt gerundet 190; abgeschnitten 189 weicht um 1 Cent ab (Toleranz), 188 um 2 Cent.
    const t = (tax: number) => [{ rateBasisPoints: 1900, netCents: 999, taxCents: tax }];
    const exact = checkSuggestion(base({ netCents: 999, taxCents: 190, grossCents: 1189, taxes: t(190) }), ctx);
    expect(exact.plausible).toBe(true);
    const oneCent = checkSuggestion(base({ netCents: 999, taxCents: 189, grossCents: 1188, taxes: t(189) }), ctx);
    expect(oneCent.plausible).toBe(true);
    expect(oneCent.hints).not.toContain("SUM_MISMATCH");
    const twoCents = checkSuggestion(base({ netCents: 999, taxCents: 188, grossCents: 1187, taxes: t(188) }), ctx);
    expect(twoCents.plausible).toBe(false);
    expect(twoCents.hints).toContain("SUM_MISMATCH");
    // Summenprobe netto + Steuer = brutto mit 1 Cent Rundungsdifferenz.
    const sumOff1 = checkSuggestion(base({ netCents: 999, taxCents: 190, grossCents: 1190, taxes: t(190) }), ctx);
    expect(sumOff1.plausible).toBe(true);
    const sumOff2 = checkSuggestion(base({ netCents: 999, taxCents: 190, grossCents: 1191, taxes: t(190) }), ctx);
    expect(sumOff2.hints).toContain("SUM_MISMATCH");
    const bad = checkSuggestion(base({ taxCents: 1902, grossCents: 11902, taxes: [{ rateBasisPoints: 1900, netCents: 10000, taxCents: 1902 }] }), ctx);
    expect(bad.plausible).toBe(false);
    expect(bad.hints).toContain("SUM_MISMATCH");
    expect(bad.suggestion.taxCents).toBe(1902);
    expect(bad.suggestion.taxes).toHaveLength(1);
  });

  it("Satz 16 % gilt nur im zweiten Halbjahr 2020", () => {
    const t16 = [{ rateBasisPoints: 1600, netCents: 10000, taxCents: 1600 }];
    const in2024 = checkSuggestion(base({ issueDate: "2024-05-05", dueDate: null, taxCents: 1600, grossCents: 11600, taxes: t16 }), { ...ctx, receivedAt: new Date("2024-05-10T10:00:00.000Z") });
    expect(in2024.hints).toContain("RATE_UNKNOWN");
    expect(in2024.suggestion.taxes).toHaveLength(0);
    const in2020 = checkSuggestion(base({ issueDate: "2020-09-05", dueDate: null, taxCents: 1600, grossCents: 11600, taxes: t16 }), { ...ctx, receivedAt: new Date("2020-09-10T10:00:00.000Z") });
    expect(in2020.hints).not.toContain("RATE_UNKNOWN");
    expect(in2020.suggestion.taxes).toHaveLength(1);
    expect(in2020.plausible).toBe(true);
  });

  it("Datum 30 Tage in der Zukunft entfaellt", () => {
    const r = checkSuggestion(base({ issueDate: "2026-12-20", dueDate: null }), ctx);
    expect(r.suggestion.issueDate).toBeNull();
    expect(r.hints).toContain("DATE_OUT_OF_RANGE");
  });

  it("Faelligkeit vor dem Rechnungsdatum entfaellt", () => {
    const r = checkSuggestion(base({ dueDate: "2026-11-01" }), ctx);
    expect(r.suggestion.dueDate).toBeNull();
    expect(r.hints).toContain("DUE_BEFORE_ISSUE");
  });

  it("IBAN mit falscher Pruefziffer entfaellt, gueltige bleibt", () => {
    const bad = checkSuggestion(base({ iban: "DE89370400440532013001" }), ctx);
    expect(bad.suggestion.iban).toBeNull();
    expect(bad.hints).toContain("IBAN_INVALID");
    const good = checkSuggestion(base({ iban: "DE89 3704 0044 0532 0130 00" }), ctx);
    expect(good.suggestion.iban).toBe(GOOD_IBAN);
  });

  it("eigene IBAN und eigene USt-IdNr. werden entfernt", () => {
    const r = checkSuggestion(base({ iban: GOOD_IBAN, supplierVatId: "DE 123456789" }), { ...ctx, ownIbans: [GOOD_IBAN], ownVatIds: ["DE123456789"] });
    expect(r.suggestion.iban).toBeNull();
    expect(r.suggestion.supplierVatId).toBeNull();
    expect(r.hints).toEqual(expect.arrayContaining(["IBAN_OWN", "VAT_OWN"]));
  });

  it("Steuerzeichen im Namen werden entfernt, 500 Zeichen auf 200 gekappt", () => {
    const r = checkSuggestion(base({ supplierName: "Muster\u0000 \u0007Lieferant\n\n  GmbH" }), ctx);
    expect(r.suggestion.supplierName).toBe("Muster Lieferant GmbH");
    const long = checkSuggestion(base({ supplierName: "x".repeat(500) }), ctx);
    expect(long.suggestion.supplierName).toHaveLength(200);
  });
});
