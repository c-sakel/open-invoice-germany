/**
 * Journal-Entwurf: reine Pruefung (Soll = Haben, Zeilen, Betraege, Herkunft, Steuerschluessel, Daten). Testjahr 2423.
 */
import { describe, expect, it } from "vitest";
import { berlinMidnight } from "@/lib/berlin-time";
import { AccountingError } from "@/domain/accounting/errors";
import { MAX_JOURNAL_CENTS } from "@/domain/accounting/constants";
import { TAX_CODE_LIST } from "@/domain/accounting/tax-code/codes";
import { truncateJournalText, validateEntryDraft, type JournalEntryDraft, type JournalLineDraft } from "@/domain/accounting/journal/draft";

const DAY = berlinMidnight(2423, 3, 15);

function line(over: Partial<JournalLineDraft> = {}): JournalLineDraft {
  return { accountNumber: 1200, side: "D", amountCents: 11900, ...over };
}

function draft(over: Partial<JournalEntryDraft> = {}): JournalEntryDraft {
  return {
    origin: "INVOICE",
    originId: "inv-1",
    documentDate: DAY,
    bookingDate: DAY,
    text: "Rechnung RE-1",
    lines: [line(), line({ accountNumber: 8400, side: "C", amountCents: 10000 }), line({ accountNumber: 1776, side: "C", amountCents: 1900 })],
    ...over,
  };
}

function codeOf(fn: () => unknown): string | null {
  try {
    fn();
  } catch (e) {
    return e instanceof AccountingError ? e.code : `OTHER:${String(e)}`;
  }
  return null;
}

describe("validateEntryDraft", () => {
  it("gueltiger Entwurf: Steuerzeichen entfernt, Text getrimmt", () => {
    const out = validateEntryDraft(draft({ text: "  Rechnung\u0007 RE-1\n " }));
    expect(out.text).toBe("Rechnung RE-1");
    expect(out.lines).toHaveLength(3);
    expect(out.lines[0].deductibleBasisPoints).toBe(10000);
  });

  it("unausgeglichen -> UNBALANCED", () => {
    expect(codeOf(() => validateEntryDraft(draft({ lines: [line(), line({ side: "C", accountNumber: 8400, amountCents: 11899 })] })))).toBe("UNBALANCED");
  });

  it("eine Zeile / keine Zeile -> TOO_FEW_LINES", () => {
    expect(codeOf(() => validateEntryDraft(draft({ lines: [line()] })))).toBe("TOO_FEW_LINES");
    expect(codeOf(() => validateEntryDraft(draft({ lines: [] })))).toBe("TOO_FEW_LINES");
  });

  it("Betrag 0, negativ, Kommazahl, zu gross -> AMOUNT_INVALID; Obergrenze erlaubt", () => {
    for (const bad of [0, -100, 1.5, MAX_JOURNAL_CENTS + 1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const lines = [line({ amountCents: bad }), line({ side: "C", accountNumber: 8400, amountCents: bad })];
      expect(codeOf(() => validateEntryDraft(draft({ lines })))).toBe("AMOUNT_INVALID");
    }
    const max = [line({ amountCents: MAX_JOURNAL_CENTS }), line({ side: "C", accountNumber: 8400, amountCents: MAX_JOURNAL_CENTS })];
    expect(codeOf(() => validateEntryDraft(draft({ lines: max })))).toBeNull();
  });

  it("Herkunft: fehlend/unbekannt, ohne Id -> ORIGIN_MISSING; MANUAL/IMPORT mit Begruendung ohne Id erlaubt", () => {
    expect(codeOf(() => validateEntryDraft(draft({ origin: "" as never })))).toBe("ORIGIN_MISSING");
    expect(codeOf(() => validateEntryDraft(draft({ origin: "SONSTWAS" as never })))).toBe("ORIGIN_MISSING");
    expect(codeOf(() => validateEntryDraft(draft({ originId: undefined })))).toBe("ORIGIN_MISSING");
    expect(codeOf(() => validateEntryDraft(draft({ originId: "  " })))).toBe("ORIGIN_MISSING");
    expect(codeOf(() => validateEntryDraft(draft({ origin: "MANUAL", originId: undefined })))).toBe("ORIGIN_MISSING");
    expect(codeOf(() => validateEntryDraft(draft({ origin: "PAYMENT", originId: undefined, reason: "Begruendung" })))).toBe("ORIGIN_MISSING");
    expect(codeOf(() => validateEntryDraft(draft({ origin: "MANUAL", originId: undefined, reason: "Umbuchung Fehlbuchung" })))).toBeNull();
    expect(codeOf(() => validateEntryDraft(draft({ origin: "IMPORT", originId: undefined, reason: "Eröffnung" })))).toBeNull();
  });

  it("Steuerschluessel nur aus der Codeliste", () => {
    const ok = draft({ lines: [line(), line({ side: "C", accountNumber: 8400, amountCents: 10000, taxCode: "UST19" }), line({ side: "C", accountNumber: 1776, amountCents: 1900, taxCode: "UST19", vatKz: "81", vatBaseCents: 10000 })] });
    expect(codeOf(() => validateEntryDraft(ok))).toBeNull();
    const bad = draft({ lines: [line(), line({ side: "C", accountNumber: 8400, amountCents: 11900, taxCode: "UST99" })] });
    expect(codeOf(() => validateEntryDraft(bad))).toBe("VALIDATION");
  });

  it("alle Schluessel der Codeliste erlaubt; Kennzahl muss zum Schluessel passen", () => {
    for (const tc of TAX_CODE_LIST) {
      const kz = [tc.vatKzBase, tc.vatKzTax, tc.vatKzInput].find((k) => k !== null);
      const lines = [line({ taxCode: tc.code, vatKz: kz === undefined ? null : String(kz) }), line({ side: "C", accountNumber: 8400 })];
      expect(codeOf(() => validateEntryDraft(draft({ lines })))).toBeNull();
    }
    const rc = [line({ taxCode: "RC13B_EU", vatKz: "47" }), line({ side: "C", accountNumber: 8400, taxCode: "RC13B_EU", vatKz: "67" })];
    expect(codeOf(() => validateEntryDraft(draft({ lines: rc })))).toBeNull();
    const wrong = [line({ taxCode: "UST19", vatKz: "86" }), line({ side: "C", accountNumber: 8400 })];
    expect(codeOf(() => validateEntryDraft(draft({ lines: wrong })))).toBe("VALIDATION");
    const noKz = [line({ taxCode: "UST0_KU", vatKz: "81" }), line({ side: "C", accountNumber: 8400 })];
    expect(codeOf(() => validateEntryDraft(draft({ lines: noKz })))).toBe("VALIDATION");
  });

  it("abzugsfaehiger Anteil 0..10000 Basispunkte", () => {
    for (const bp of [0, 7000, 10000]) {
      expect(codeOf(() => validateEntryDraft(draft({ lines: [line({ deductibleBasisPoints: bp }), line({ side: "C", accountNumber: 8400 })] })))).toBeNull();
    }
    for (const bp of [-1, 10001, 50.5]) {
      expect(codeOf(() => validateEntryDraft(draft({ lines: [line({ deductibleBasisPoints: bp }), line({ side: "C", accountNumber: 8400 })] })))).toBe("VALIDATION");
    }
  });

  it("Daten muessen Berliner Mitternacht sein", () => {
    expect(codeOf(() => validateEntryDraft(draft({ bookingDate: new Date("2423-03-15T00:00:00.000Z") })))).toBe("VALIDATION");
    expect(codeOf(() => validateEntryDraft(draft({ documentDate: new Date(DAY.getTime() + 1) })))).toBe("VALIDATION");
    expect(codeOf(() => validateEntryDraft(draft({ bookingDate: new Date(Number.NaN) })))).toBe("VALIDATION");
    // Sommerzeit: 15.07. 00:00 Berlin = 22:00 UTC am Vortag
    const summer = berlinMidnight(2423, 7, 15);
    expect(summer.toISOString()).toBe("2423-07-14T22:00:00.000Z");
    expect(codeOf(() => validateEntryDraft(draft({ bookingDate: summer, documentDate: summer })))).toBeNull();
  });

  it("Text 1..200 Zeichen nach Bereinigung, Seite nur D/C, Konto ganze Zahl", () => {
    expect(codeOf(() => validateEntryDraft(draft({ text: " \u0000\t " })))).toBe("VALIDATION");
    expect(codeOf(() => validateEntryDraft(draft({ text: "x".repeat(201) })))).toBe("VALIDATION");
    expect(codeOf(() => validateEntryDraft(draft({ text: "x".repeat(200) })))).toBeNull();
    expect(codeOf(() => validateEntryDraft(draft({ lines: [line({ side: "X" as never }), line({ side: "C", accountNumber: 8400 })] })))).toBe("VALIDATION");
    expect(codeOf(() => validateEntryDraft(draft({ lines: [line({ accountNumber: 12.5 }), line({ side: "C", accountNumber: 8400 })] })))).toBe("VALIDATION");
  });

  it("Bemessungsgrundlage ganze Cent mit Vorzeichen", () => {
    expect(codeOf(() => validateEntryDraft(draft({ lines: [line({ vatBaseCents: -10000 }), line({ side: "C", accountNumber: 8400 })] })))).toBeNull();
    expect(codeOf(() => validateEntryDraft(draft({ lines: [line({ vatBaseCents: 1.5 }), line({ side: "C", accountNumber: 8400 })] })))).toBe("VALIDATION");
  });

  it("Bidi- und Formatzeichen werden entfernt, Umbrueche werden Leerzeichen", () => {
    const [rlo, zwsp, lri] = [0x202e, 0x200b, 0x2066].map((c) => String.fromCharCode(c));
    expect(validateEntryDraft(draft({ text: `Re${rlo}chnung${zwsp}${lri} RE-1\r\nTeil 2` })).text).toBe("Rechnung RE-1 Teil 2");
    expect(codeOf(() => validateEntryDraft(draft({ lines: [line({ customerId: `kd${rlo}1` }), line({ side: "C", accountNumber: 8400 })] })))).toBe("VALIDATION");
  });

  it("Idempotenz-Id nur fuer MANUAL/IMPORT ohne Herkunfts-Id, Format geprueft", () => {
    const manual = { origin: "MANUAL" as const, originId: undefined, reason: "Privatentnahme bar" };
    expect(validateEntryDraft(draft({ ...manual, idempotencyKey: "0b6e4d2a-3c1f-4e8a-9d7b-5f2c1a0e9b84" })).idempotencyKey).toBe("0b6e4d2a-3c1f-4e8a-9d7b-5f2c1a0e9b84");
    expect(validateEntryDraft(draft(manual)).idempotencyKey).toBeNull();
    expect(codeOf(() => validateEntryDraft(draft({ idempotencyKey: "0b6e4d2a-3c1f-4e8a-9d7b-5f2c1a0e9b84" })))).toBe("VALIDATION");
    for (const bad of ["kurz", "mit#raute-123", "mit leerzeichen 1", "x".repeat(101)]) {
      expect(codeOf(() => validateEntryDraft(draft({ ...manual, idempotencyKey: bad })))).toBe("VALIDATION");
    }
  });

  it("truncateJournalText zerschneidet kein Surrogatpaar", () => {
    const smile = "\u{1F600}";
    const text = `${"a".repeat(199)}${smile}`;
    expect(truncateJournalText(text, 200)).toBe("a".repeat(199));
    expect(truncateJournalText(`${"a".repeat(198)}${smile}`, 200)).toBe(`${"a".repeat(198)}${smile}`);
    expect(truncateJournalText("kurz", 200)).toBe("kurz");
  });
});
