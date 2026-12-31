/** CSV-Kontoauszuege: Formate der Banken, Zahlen, Tage, PayPal, kaputte Dateien. Alle Inhalte erfunden. */
import { describe, expect, it } from "vitest";
import { isValidIban } from "@/lib/iban";
import { CamtFormatError } from "@/domain/bank/errors";
import { CsvInputNeededError } from "@/domain/bank/csv/input";
import { parseCsvStatement, type ParseCsvOptions } from "@/domain/bank/csv/parse";
import { PAYPAL_ACCOUNT_ID } from "@/domain/bank/csv/paypal";
import { decodeCsvText, readCsvRecords } from "@/domain/bank/csv/table";
import { dayOrderOf, decimalMarkOf, parseCents, parseDay } from "@/domain/bank/csv/values";
import { encodeCsv, lines, OTHER, OWN, PAYPAL_HEADER, SAMPLES, SHOP } from "../helpers/bank-csv";

const day = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);
const read = (text: string, options: ParseCsvOptions = {}) => parseCsvStatement(text, { includeDebits: true, accountIban: OWN, ...options });
const only = (text: string, options: ParseCsvOptions = {}) => read(text, options).statements.flatMap((s) => s.transactions);
const errorOf = (run: () => unknown): CamtFormatError => {
  try {
    run();
  } catch (e) {
    if (e instanceof CamtFormatError) return e;
    throw e;
  }
  throw new Error("kein Fehler");
};

describe("Formate der Banken", () => {
  it.each(Object.entries(SAMPLES))("%s: Eingang und Ausgang mit Tag, Betrag, Name und Zweck", (_name, sample) => {
    const text = decodeCsvText(encodeCsv(sample.text, sample.encoding));
    const parsed = parseCsvStatement(text, { includeDebits: true, ...(sample.own ? {} : { accountIban: OWN }) });
    expect(parsed).toMatchObject({ format: "CSV", schemaVersion: sample.bank });
    expect(parsed.statements).toHaveLength(1);
    expect(parsed.statements[0]!.accountIban).toBe(OWN);
    const [credit, debit, ...rest] = parsed.statements[0]!.transactions;
    expect(rest).toEqual([]);
    expect(credit).toMatchObject({ amountCents: 11900, direction: "CRDT", currency: "EUR", kind: "REGULAR", isReturn: false });
    expect(debit).toMatchObject({ amountCents: 123456, direction: "DBIT", currency: "EUR", kind: "REGULAR", isReturn: false });
    expect([day(credit!.bookingDate), day(debit!.bookingDate)]).toEqual(["2031-05-05", "2031-05-04"]);
    expect(credit!.remittance).toContain("Rechnung RE-1001");
    expect(debit!.remittance).toContain("Büromöbel 4711");
    if (sample.bank === "commerzbank") {
      // Diese Datei hat keine Spalte fuer den Namen; er steht im Buchungstext.
      expect(credit!.counterpartyName).toBeNull();
      expect(credit!.remittance).toContain("Muster GmbH");
    } else {
      expect([credit!.counterpartyName, debit!.counterpartyName]).toEqual(["Muster GmbH", "Beispiel AG"]);
      expect([credit!.counterpartyIban, debit!.counterpartyIban]).toEqual(["ing", "qonto"].includes(sample.bank) ? [null, null] : [OTHER, SHOP]);
    }
  });

  it.each(Object.entries(SAMPLES).filter(([, s]) => !s.own))("%s: ohne eigenes Konto in der Datei wird gefragt", (_name, sample) => {
    const e = errorOf(() => parseCsvStatement(sample.text, { includeDebits: true }));
    expect(e).toBeInstanceOf(CsvInputNeededError);
    expect(e.code).toBe("CSV_ACCOUNT_REQUIRED");
    expect((e as CsvInputNeededError).table.accountMissing).toBe(true);
  });

  it("trennt die Ende-zu-Ende-Referenz vom Zweck und lässt NOTPROVIDED weg", () => {
    const [a, b] = only(SAMPLES.sparkasseCamt!.text);
    expect([a!.endToEndId, b!.endToEndId]).toEqual(["E2E-1", null]);
    const [c] = only(SAMPLES.sparkasseMt940!.text);
    expect([c!.endToEndId, c!.remittance]).toEqual(["E2E-1", "Rechnung RE-1001"]);
  });

  it("zählt vorgemerkte Umsätze als nicht gebucht", () => {
    for (const key of ["sparkasseCamt", "dkb", "qonto"]) {
      expect(read(SAMPLES[key]!.text), key).toMatchObject({ entryCount: 3, skippedCount: 1, skippedReasons: { NOT_BOOKED: 1 } });
    }
  });

  it("nimmt die eigene IBAN aus dem Dateinamen", () => {
    const parsed = parseCsvStatement(SAMPLES.n26!.text, { includeDebits: true, fileName: `Umsaetze_${OWN}_2031.05.06.csv` });
    expect(parsed.statements[0]!.accountIban).toBe(OWN);
  });

  it("lehnt eine Datei ab, die zu einem anderen als dem ausgewählten Konto gehört", () => {
    expect(errorOf(() => read(SAMPLES.dkb!.text, { accountIban: OTHER })).code).toBe("ACCOUNT_MISMATCH");
  });

  it("liest mehrere Konten in einer Datei getrennt", () => {
    const text = lines("IBAN Auftragskonto;Buchungstag;Name;Verwendungszweck;Betrag", `${OWN};05.05.2031;Muster GmbH;A;1,00`, `${OTHER};05.05.2031;Muster GmbH;B;2,00`);
    expect(parseCsvStatement(text).statements.map((s) => [s.accountIban, s.transactions[0]!.amountCents])).toEqual([[OWN, 100], [OTHER, 200]]);
  });

  it("übernimmt ohne Buchhaltung nur Eingänge", () => {
    const parsed = read(SAMPLES.sparkasseCamt!.text, { includeDebits: false });
    expect(parsed.statements[0]!.transactions.map((t) => t.direction)).toEqual(["CRDT"]);
    expect(parsed.skippedReasons).toEqual({ NOT_BOOKED: 1, OUTGOING: 1 });
  });

  it("erkennt Rücklastschriften und Rückgaben an der Buchungsart, nicht am Entgelt dafür", () => {
    const text = lines(
      "Buchungstag;Buchungstext;Name;Verwendungszweck;Betrag",
      "05.05.2031;Rücklastschrift;Muster GmbH;RE-1;-119,00",
      "05.05.2031;Retourenhülle;Beispiel AG;zurück;50,00",
      "05.05.2031;Entgelt Rücklastschrift;;Entgelt;-3,00",
    );
    expect(only(text).map((t) => [t.isReturn, t.kind])).toEqual([[true, "REGULAR"], [false, "OWN_RETURN"], [false, "REGULAR"]]);
    expect(read(text, { includeDebits: false }).skippedReasons).toEqual({ RETURN_OF_OUTGOING: 1, OUTGOING: 1 });
  });

  it("überspringt Umsätze in fremder Währung mit eigener Meldung", () => {
    const text = lines("Datum;Name;Verwendungszweck;Betrag;Währung", "05.05.2031;Muster GmbH;A;1,00;EUR", "05.05.2031;Muster Inc;B;2,00;USD");
    expect(read(text)).toMatchObject({ skippedReasons: { NON_EUR: 1 } });
    expect(only(text)).toHaveLength(1);
  });
});

describe("Zahlen und Tage", () => {
  it.each([
    ["1.234,56", ",", 123456],
    ["-1.234,56 €", ",", -123456],
    ["- 12,34", ",", -1234],
    ["12,34-", ",", -1234],
    ["\u221212,34", ",", -1234],
    ["+12,3", ",", 1230],
    ["12,34 S", ",", -1234],
    ["12,34 H", ",", 1234],
    ["1.234", ",", 123400],
    ["1,234.50", ".", 123450],
    ["1'234.50", ".", 123450],
    ["12,3400", ",", 1234],
    ["7", null, 700],
  ] as const)("liest %s", (cell, mark, cents) => {
    expect(parseCents(cell, mark)?.cents).toBe(cents);
  });

  it.each([["12,345", ","], ["1.23.4", ","], ["1.234", null], ["abc", ","], ["99999999999,00", ","], ["-1,00-", ","], ["", ","]] as const)("lehnt %s ab", (cell, mark) => {
    expect(parseCents(cell, mark)).toBeNull();
  });

  it("bestimmt das Dezimalzeichen aus der ganzen Spalte", () => {
    expect(decimalMarkOf(["1.234", "5,00"])).toBe(",");
    expect(decimalMarkOf(["1,234", "5.00"])).toBe(".");
    expect(decimalMarkOf(["1.234.567"])).toBe(",");
    expect(decimalMarkOf(["1.234", "7"])).toBeNull();
    expect(decimalMarkOf(["1,50", "1.50"])).toBe("mixed");
  });

  it("liest Tage in deutscher, internationaler und amerikanischer Schreibweise", () => {
    for (const [cell, order] of [["05.05.31", "DMY"], ["5.5.2031", "DMY"], ["2031-05-05T10:00:00", "DMY"], ["05-05-2031 10:00", "DMY"], ["05/05/2031", "MDY"], ["20310505", "DMY"]] as const) {
      expect(day(parseDay(cell, order)), cell).toBe("2031-05-05");
    }
    expect(day(parseDay("03/14/2031", "MDY"))).toBe("2031-03-14");
    for (const cell of ["31.02.2031", "2031-13-01", "heute", "05.05", "05.05.311"]) expect(parseDay(cell, "DMY"), cell).toBeNull();
  });

  it("erkennt die Reihenfolge bei Schrägstrichen und meldet Unsicheres", () => {
    expect(dayOrderOf(["03/04/2031", "03/14/2031"])).toEqual({ order: "MDY", assumed: false });
    expect(dayOrderOf(["14/03/2031"])).toEqual({ order: "DMY", assumed: false });
    expect(dayOrderOf(["03/04/2031"])).toEqual({ order: "DMY", assumed: true });
    expect(dayOrderOf(["14/03/2031", "03/14/2031"])).toBeNull();
    expect(read(lines("Date,Name,Description,Amount", "03/04/2031,Muster GmbH,A,1.50")).notes).toEqual(["DATE_ORDER_ASSUMED"]);
  });
});

describe("PayPal", () => {
  const row = (...cells: string[]): string => cells.map((c) => `"${c}"`).join(",");
  const text = lines(
    PAYPAL_HEADER,
    row("05.05.2031", "10:00:00", "CEST", "Muster GmbH", "Allgemeine Zahlung", "Abgeschlossen", "EUR", "119,00", "-3,32", "115,68", "TX1", "", "RE-1001", "", "115,68", "Haben"),
    row("05.05.2031", "10:05:00", "CEST", "Muster GmbH", "Allgemeine Autorisierung", "Ausstehend", "EUR", "50,00", "0,00", "50,00", "TX2", "", "", "", "115,68", "Memo"),
    row("06.05.2031", "09:00:00", "CEST", "Example Inc", "Zahlung im Einzugsverfahren", "Abgeschlossen", "USD", "-20,00", "0,00", "-20,00", "TX3", "", "", "", "-20,00", "Soll"),
    row("06.05.2031", "09:00:00", "CEST", "", "Allgemeine Währungsumrechnung", "Abgeschlossen", "USD", "20,00", "0,00", "20,00", "TX4", "TX3", "", "", "0,00", "Haben"),
    row("06.05.2031", "09:00:00", "CEST", "", "Allgemeine Währungsumrechnung", "Abgeschlossen", "EUR", "-18,50", "0,00", "-18,50", "TX5", "TX3", "", "", "97,18", "Soll"),
  );

  it("übernimmt nur, was das Guthaben in Euro ändert, und die Gebühr als eigenen Umsatz", () => {
    const parsed = parseCsvStatement(text, { includeDebits: true });
    expect(parsed.schemaVersion).toBe("paypal");
    expect(parsed.statements.map((s) => s.accountIban)).toEqual([PAYPAL_ACCOUNT_ID]);
    const txs = parsed.statements[0]!.transactions;
    expect(txs.map((t) => [t.direction, t.amountCents, t.counterpartyName, t.endToEndId])).toEqual([
      ["CRDT", 11900, "Muster GmbH", "TX1"],
      ["DBIT", 332, "PayPal", "TX1-FEE"],
      ["DBIT", 1850, "Example Inc", "TX5"],
    ]);
    expect(txs[0]!.remittance).toContain("RE-1001");
    expect(parsed).toMatchObject({ entryCount: 6, skippedCount: 3, skippedReasons: { NOT_BOOKED: 1, NON_EUR: 2 }, notes: [] });
    // Summe der Umsaetze = Guthaben nach dem letzten.
    expect(txs.reduce((n, t) => n + (t.direction === "CRDT" ? t.amountCents : -t.amountCents), 0)).toBe(9718);
  });

  it("liest den englischen Export mit amerikanischem Datum", () => {
    const en = lines(
      '"Date","Time","TimeZone","Name","Type","Status","Currency","Gross","Fee","Net","Transaction ID","Reference Txn ID","Balance","Balance Impact"',
      row("05/14/2031", "10:00:00", "PDT", "Muster GmbH", "Payment", "Completed", "EUR", "1,119.00", "-3.32", "1,115.68", "TX1", "", "1,115.68", "Credit"),
      row("05/15/2031", "10:00:00", "PDT", "Muster GmbH", "Order", "Completed", "EUR", "5.00", "0.00", "5.00", "TX2", "", "1,115.68", "Memo"),
    );
    const parsed = parseCsvStatement(en, { includeDebits: true });
    expect(parsed.statements[0]!.transactions.map((t) => [day(t.bookingDate), t.amountCents])).toEqual([["2031-05-14", 111900], ["2031-05-14", 332]]);
    expect(parsed.skippedReasons).toEqual({ NO_BALANCE_EFFECT: 1 });
  });

  it("meldet, wenn die Spalte zur Auswirkung fehlt, und lässt erkennbare Vormerkungen aus", () => {
    const old = lines(
      '"Datum","Uhrzeit","Zeitzone","Name","Typ","Status","Währung","Brutto","Gebühr","Netto","Transaktionscode"',
      row("05.05.2031", "10:00:00", "CEST", "Muster GmbH", "Allgemeine Zahlung", "Abgeschlossen", "EUR", "10,00", "0,00", "10,00", "TX1"),
      row("05.05.2031", "10:00:00", "CEST", "Muster GmbH", "Allgemeine Autorisierung", "Abgeschlossen", "EUR", "10,00", "0,00", "10,00", "TX2"),
      row("05.05.2031", "10:00:00", "CEST", "Muster GmbH", "Allgemeine Zahlung", "Ausstehend", "EUR", "10,00", "0,00", "10,00", "TX3"),
    );
    const parsed = parseCsvStatement(old);
    expect(parsed.statements[0]!.transactions.map((t) => t.endToEndId)).toEqual(["TX1"]);
    expect(parsed.notes).toEqual(["IMPACT_UNKNOWN"]);
  });

  it("nimmt den Nettobetrag, wenn Brutto und Gebühr nicht aufgehen", () => {
    const odd = lines(PAYPAL_HEADER, row("05.05.2031", "", "", "Muster GmbH", "Zahlung", "Abgeschlossen", "EUR", "10,00", "-1,00", "8,00", "TX1", "", "", "", "8,00", "Haben"));
    expect(parseCsvStatement(odd, { includeDebits: true }).statements[0]!.transactions.map((t) => t.amountCents)).toEqual([800]);
  });

  it("hat eine Kennung, die als IBAN eines Geldkontos eingetragen werden kann", () => {
    expect(isValidIban(PAYPAL_ACCOUNT_ID)).toBe(true);
  });
});

describe("Zuordnung von Hand", () => {
  const strange = lines("Tag;Wer;Wofür;Wieviel", "05.05.2031;Muster GmbH;A;1,50", "06.05.2031;Beispiel AG;B;-2,00");

  it("fragt bei unbekannten Spalten und zeigt Kopf und erste Zeilen", () => {
    const e = errorOf(() => parseCsvStatement(strange)) as CsvInputNeededError;
    expect(e.code).toBe("CSV_COLUMNS_UNKNOWN");
    expect(e.message).not.toMatch(/Muster|Wieviel/);
    expect(e.table).toMatchObject({ delimiter: ";", headerRow: 0, columns: ["Tag", "Wer", "Wofür", "Wieviel"], guess: {}, accountMissing: true });
    expect(e.table.rows[0]).toEqual(["05.05.2031", "Muster GmbH", "A", "1,50"]);
  });

  it("liest mit der Zuordnung", () => {
    const mapping = { delimiter: ";" as const, headerRow: 0, columns: { bookingDate: 0, name: 1, remittance: 2, amount: 3 } };
    expect(only(strange, { mapping }).map((t) => [t.direction, t.amountCents, t.counterpartyName, t.remittance])).toEqual([["CRDT", 150, "Muster GmbH", "A"], ["DBIT", 200, "Beispiel AG", "B"]]);
    expect(errorOf(() => read(strange, { mapping: { ...mapping, columns: { ...mapping.columns, amount: 9 } } })).code).toBe("MALFORMED");
  });

  it("liest eine Datei ohne Kopfzeile nach Zuordnung", () => {
    const bare = lines("05.05.2031;Muster GmbH;1,50", "06.05.2031;Beispiel AG;-2,00");
    const e = errorOf(() => parseCsvStatement(bare)) as CsvInputNeededError;
    expect(e.table).toMatchObject({ headerRow: -1, columns: ["", "", ""] });
    expect(only(bare, { mapping: { delimiter: ";", headerRow: -1, columns: { bookingDate: 0, name: 1, amount: 2 } } })).toHaveLength(2);
  });

  it("fragt auf Wunsch auch bei bekannten Spalten und belegt sie vor", () => {
    const e = errorOf(() => read(SAMPLES.sparkasseCamt!.text, { mapping: "ask" })) as CsvInputNeededError;
    expect(e.table.guess).toMatchObject({ bookingDate: 1, amount: 14, name: 11, remittance: 4 });
    expect(e.table.accountMissing).toBe(false);
  });

  it("gibt gleichen Kopfzeilen dasselbe Kennzeichen", () => {
    const sig = (t: string) => (errorOf(() => parseCsvStatement(t)) as CsvInputNeededError).table.signature;
    expect(sig(strange)).toBe(sig(lines("Tag;Wer;Wofür;Wieviel", "07.05.2031;Muster GmbH;C;3,00")));
    expect(sig(strange)).not.toBe(sig(lines("Tag;Wer;Wofür;Summe EUR brutto", "07.05.2031;Muster GmbH;C;3,00")));
  });
});

describe("kaputte Dateien", () => {
  const head = "Buchungstag;Name;Verwendungszweck;Betrag";
  it.each([
    ["Text ohne Tabelle", "Guten Tag,\nhier steht nichts.", "MALFORMED"],
    ["leere Datei", "", "MALFORMED"],
    ["unlesbarer Betrag", lines(head, "05.05.2031;Geheim GmbH;x;zwölf"), "BAD_AMOUNT"],
    ["fehlender Betrag", lines(head, "05.05.2031;Geheim GmbH;x;"), "BAD_AMOUNT"],
    ["mehrdeutiger Betrag", lines(head, "05.05.2031;Geheim GmbH;x;1.234"), "BAD_AMOUNT"],
    ["gemischte Dezimalzeichen", lines(head, "05.05.2031;Geheim GmbH;x;1,50", "05.05.2031;Geheim GmbH;x;1.50"), "BAD_AMOUNT"],
    ["unmögliches Datum", lines(head, "31.02.2031;Geheim GmbH;x;1,00"), "BAD_DATE"],
    ["abgeschnittene Zeile", lines(head, "05.05.2031;Geheim GmbH;x;1,00", "05.0;Geheim"), "BAD_DATE"],
    ["zu viele Spalten in einer Zeile", lines(head, "05.05.2031;Geheim GmbH;x;1,00;y"), "MALFORMED"],
    ["offenes Anführungszeichen", lines(head, '05.05.2031;"Geheim GmbH;x;1,00'), "MALFORMED"],
    ["Soll und Haben zugleich", lines("Buchungstag;Name;Soll;Haben", "05.05.2031;Geheim GmbH;1,00;2,00"), "BAD_AMOUNT"],
    ["Vorzeichenspalte leer", lines("Buchungstag;Name;Betrag;Soll/Haben", "05.05.2031;Geheim GmbH;1,00;"), "BAD_AMOUNT"],
  ])("%s", (_name, text, code) => {
    const e = errorOf(() => read(text));
    expect(e.code).toBe(code);
    expect(e.message).not.toContain("Geheim");
  });

  it("nennt die Zeile der Datei, auch nach Vorspann und mehrzeiligen Feldern", () => {
    const text = lines("Konto;x", "", head, '05.05.2031;"Muster', 'GmbH";x;1,00', "05.05.2031;Muster GmbH;x;abc");
    expect(errorOf(() => read(text)).message).toMatch(/^Zeile 6:/);
  });

  it("verträgt Anführungszeichen im Text, Zeilenumbrüche im Feld und Hinweise unter der Tabelle", () => {
    const text = lines(head, '"05.05.2031";"Firma "Muster" GmbH";"Zeile 1', 'Zeile 2 ""x""";"1,00"', "", "Alle Angaben ohne Gewähr");
    expect(only(text)).toMatchObject([{ counterpartyName: 'Firma "Muster" GmbH', remittance: 'Zeile 1 Zeile 2 "x"' }]);
  });

  it("begrenzt Zeilen, Spalten und Feldlänge", () => {
    expect(errorOf(() => readCsvRecords("a;b;c\n".repeat(50_300), ";")).code).toBe("TOO_MANY_ENTRIES");
    expect(errorOf(() => readCsvRecords("a;".repeat(200), ";")).code).toBe("MALFORMED");
    expect(errorOf(() => readCsvRecords("a".repeat(6000), ";")).code).toBe("MALFORMED");
  });
});
