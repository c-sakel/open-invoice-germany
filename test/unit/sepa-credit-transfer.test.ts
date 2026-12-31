import { describe, expect, it } from "vitest";
import { create } from "xmlbuilder2";
import { buildCreditTransferXml, centsToAmount, PAIN_NAMESPACE, SepaFileError, sepaText, type CreditTransferFile } from "@/lib/sepa-credit-transfer";

const DE1 = "DE89370400440532013000";
const AT1 = "AT611904300234573201";

const file = (over: Partial<CreditTransferFile> = {}): CreditTransferFile => ({
  messageId: "OI20260105-ABCDEF123456",
  createdAt: new Date("2026-01-05T09:30:00.000Z"),
  executionDate: "2026-01-06",
  debtor: { name: "Müller & Söhne GmbH", iban: DE1, bic: null },
  transfers: [
    { endToEndId: "OI20260105-ABCDEF123456-001", amountCents: 11900, name: "Bürobedarf Größe KG", iban: AT1, remittance: "Rechnung 2026/17 – Größe <M>" },
    { endToEndId: "OI20260105-ABCDEF123456-002", amountCents: 5, name: "Strom AG", iban: DE1, remittance: "" },
  ],
  ...over,
});
interface Node {
  [key: string]: Node & string;
}
const parse = (xml: string) => create(xml).end({ format: "object" }) as unknown as Node;

describe("SEPA-Ueberweisungsdatei pain.001.001.09", () => {
  it("Kopf, Summen und Reihenfolge der Elemente", () => {
    const xml = buildCreditTransferXml(file());
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain(`<Document xmlns="${PAIN_NAMESPACE}">`);
    const names = [...xml.matchAll(/<([A-Z]\w+)[ >]/gi)].map((m) => m[1]);
    expect(names.slice(1, 32)).toEqual([
      "CstmrCdtTrfInitn",
      "GrpHdr", "MsgId", "CreDtTm", "NbOfTxs", "CtrlSum", "InitgPty", "Nm",
      "PmtInf", "PmtInfId", "PmtMtd", "BtchBookg", "NbOfTxs", "CtrlSum", "PmtTpInf", "SvcLvl", "Cd", "ReqdExctnDt", "Dt", "Dbtr", "Nm", "DbtrAcct", "Id", "IBAN", "DbtrAgt", "FinInstnId", "Othr", "Id", "ChrgBr",
      "CdtTrfTxInf", "PmtId",
    ]);
    const root = parse(xml).Document!.CstmrCdtTrfInitn!;
    expect(root.GrpHdr).toMatchObject({ MsgId: "OI20260105-ABCDEF123456", CreDtTm: "2026-01-05T09:30:00Z", NbOfTxs: "2", CtrlSum: "119.05", InitgPty: { Nm: "Mueller + Soehne GmbH" } });
    expect(root.PmtInf).toMatchObject({ PmtMtd: "TRF", BtchBookg: "false", NbOfTxs: "2", CtrlSum: "119.05", PmtTpInf: { SvcLvl: { Cd: "SEPA" } }, ReqdExctnDt: { Dt: "2026-01-06" }, ChrgBr: "SLEV" });
    expect(root.PmtInf!.DbtrAgt).toEqual({ FinInstnId: { Othr: { Id: "NOTPROVIDED" } } });
  });

  it("Einzelposten: Betrag, Name und Zweck im erlaubten Zeichensatz, keine Anschrift, leerer Zweck entfaellt", () => {
    const xml = buildCreditTransferXml(file());
    const [a, b] = parse(xml).Document!.CstmrCdtTrfInitn!.PmtInf!.CdtTrfTxInf as unknown as Node[];
    expect(a).toEqual({
      PmtId: { EndToEndId: "OI20260105-ABCDEF123456-001" },
      Amt: { InstdAmt: { "@Ccy": "EUR", "#": "119.00" } },
      Cdtr: { Nm: "Buerobedarf Groesse KG" },
      CdtrAcct: { Id: { IBAN: AT1 } },
      RmtInf: { Ustrd: "Rechnung 2026/17 - Groesse M" },
    });
    expect(b!.Amt).toEqual({ InstdAmt: { "@Ccy": "EUR", "#": "0.05" } });
    expect(b).not.toHaveProperty("RmtInf");
    expect(xml).not.toContain("PstlAdr");
  });

  it("eigene BIC steht im BICFI", () => {
    expect(buildCreditTransferXml(file({ debtor: { name: "Muster", iban: DE1, bic: "COBADEFFXXX" } }))).toContain("<BICFI>COBADEFFXXX</BICFI>");
  });

  it("sepaText: Umschrift, Kuerzung, Leerzeichen", () => {
    expect(sepaText("Ärzte & Co. – Žižek_ÆØ 5€", 70)).toBe("Aerzte + Co. - Zizek-AeOe 5EUR");
    expect(sepaText("a\n\tb   c;d", 70)).toBe("a b c,d");
    expect(sepaText("漢字", 70)).toBe("");
    expect(sepaText("ß".repeat(100), 70)).toHaveLength(70);
  });

  it("Betraege aus ganzen Cent", () => {
    expect([1, 10, 99, 100, 123456789].map(centsToAmount)).toEqual(["0.01", "0.10", "0.99", "1.00", "1234567.89"]);
  });

  it("lehnt Ungueltiges ab", () => {
    const t = file().transfers[0]!;
    const bad = (over: Partial<CreditTransferFile>) => expect(() => buildCreditTransferXml(file(over))).toThrow(SepaFileError);
    bad({ transfers: [] });
    bad({ transfers: Array.from({ length: 101 }, (_, i) => ({ ...t, endToEndId: `A${i}` })) });
    bad({ transfers: [t, t] });
    bad({ transfers: [{ ...t, iban: "DE89370400440532013001" }] });
    bad({ transfers: [{ ...t, iban: "CH9300762011623852957" }] });
    bad({ transfers: [{ ...t, amountCents: 0 }] });
    bad({ transfers: [{ ...t, amountCents: 1.5 }] });
    bad({ transfers: [{ ...t, name: "漢字" }] });
    bad({ transfers: [{ ...t, endToEndId: "/A" }] });
    bad({ transfers: [{ ...t, endToEndId: "A//B" }] });
    bad({ executionDate: "2026-02-30" });
    bad({ messageId: "x".repeat(36) });
    bad({ debtor: { name: "Muster", iban: DE1, bic: "kaputt" } });
  });
});
