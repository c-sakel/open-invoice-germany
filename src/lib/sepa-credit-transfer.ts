/**
 * SEPA-Ueberweisungsdatei pain.001.001.09 (ISO 20022, Ausgabe 2019), ab November 2026 die Version fuer SEPA-Ueberweisungen in Deutschland.
 * Reine Funktion ohne Datenbank und Netz.
 *
 * Bewusst schmal: nur Euro und nur Konten im Europaeischen Wirtschaftsraum. Dort genuegt die IBAN; eine Anschrift ist
 * freiwillig und entfaellt deshalb (unstrukturierte Anschriften laufen aus). Ausserhalb
 * des EWR waere eine strukturierte Anschrift Pflicht.
 * `BtchBookg=false`: jede Ueberweisung steht einzeln auf dem Kontoauszug und laesst sich dort ihrem Beleg zuordnen.
 */
import { create } from "xmlbuilder2";
import { isValidIban, normalizeIban } from "@/lib/iban";
import { isIsoDay } from "@/lib/iso-day";
import { MAX_TRANSFERS } from "@/schemas/transfer";

export const PAIN_NAMESPACE = "urn:iso:std:iso:20022:tech:xsd:pain.001.001.09";
export const MAX_NAME = 70;
export const MAX_REMITTANCE = 140;
/** Hoechstbetrag einer SEPA-Ueberweisung laut Rulebook ist 999.999.999,99 EUR; die Belegspalten enden frueher. */
const MAX_CENTS = 2_147_483_647;

/** Laender des EWR mit eigener IBAN-Kennung. */
const EEA = new Set("AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IS IT LI LT LU LV MT NL NO PL PT RO SE SI SK".split(" "));
export const isEeaIban = (iban: string): boolean => EEA.has(iban.slice(0, 2));

const REPLACE: Readonly<Record<string, string>> = { ä: "ae", ö: "oe", ü: "ue", Ä: "Ae", Ö: "Oe", Ü: "Ue", ß: "ss", ẞ: "SS", æ: "ae", Æ: "Ae", ø: "oe", Ø: "Oe", å: "a", Å: "A", œ: "oe", Œ: "Oe", ł: "l", Ł: "L", đ: "d", Đ: "D", ð: "d", Ð: "D", þ: "th", Þ: "Th", "&": "+", "@": "(at)", _: "-", "–": "-", "—": "-", "’": "'", "‘": "'", "´": "'", "`": "'", "€": "EUR", ";": ",", "#": "." };

/** Text im SEPA-Zeichensatz (Buchstaben ohne Akzente, Ziffern, `/ - ? : ( ) . , ' +`, Leerzeichen); anderes wird Leerzeichen. */
export function sepaText(input: string, max: number): string {
  const plain = [...input.normalize("NFC")].map((c) => REPLACE[c] ?? c).join("").normalize("NFD").replace(/\p{M}/gu, "");
  return plain.replace(/[^A-Za-z0-9/\-?:().,'+ ]/g, " ").replace(/ +/g, " ").trim().slice(0, max).trim();
}

/** Kennungen duerfen nicht mit "/" beginnen oder enden und kein "//" enthalten. */
const ID_PATTERN = /^(?!\/)(?!.*\/\/)[A-Za-z0-9/\-?:().,'+ ]{1,35}(?<!\/)$/;
const BIC_PATTERN = /^[A-Z0-9]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/;

export interface CreditTransfer {
  endToEndId: string;
  amountCents: number;
  name: string;
  iban: string;
  remittance: string;
}

export interface CreditTransferFile {
  messageId: string;
  createdAt: Date;
  /** Ausfuehrungstag `JJJJ-MM-TT`. */
  executionDate: string;
  debtor: { name: string; iban: string; bic: string | null };
  transfers: readonly CreditTransfer[];
}

export class SepaFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SepaFileError";
  }
}

export const centsToAmount = (cents: number): string => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

function checkedIban(raw: string, whose: string): string {
  const iban = normalizeIban(raw);
  if (!isValidIban(iban)) throw new SepaFileError(`${whose}: Die IBAN ist ungültig (Prüfziffer).`);
  if (!isEeaIban(iban)) throw new SepaFileError(`${whose}: Konten außerhalb des Europäischen Wirtschaftsraums gehen nur direkt im Onlinebanking.`);
  return iban;
}

function checkedName(raw: string, whose: string): string {
  const name = sepaText(raw, MAX_NAME);
  if (name === "") throw new SepaFileError(`${whose}: Der Name fehlt oder enthält keine erlaubten Zeichen.`);
  return name;
}

function checkedId(id: string): string {
  if (!ID_PATTERN.test(id)) throw new SepaFileError("Kennung der Datei: ungültige Zeichen.");
  return id;
}

export function buildCreditTransferXml(file: CreditTransferFile): string {
  const { transfers, debtor } = file;
  if (transfers.length === 0) throw new SepaFileError("Keine Überweisung ausgewählt.");
  if (transfers.length > MAX_TRANSFERS) throw new SepaFileError(`Höchstens ${MAX_TRANSFERS} Überweisungen je Datei.`);
  if (!isIsoDay(file.executionDate)) throw new SepaFileError("Ausführungstag: ungültiges Datum.");
  const debtorName = checkedName(debtor.name, "Eigenes Konto");
  const debtorIban = checkedIban(debtor.iban, "Eigenes Konto");
  if (debtor.bic !== null && !BIC_PATTERN.test(debtor.bic)) throw new SepaFileError("Eigenes Konto: Die BIC ist ungültig.");
  if (new Set(transfers.map((t) => t.endToEndId)).size !== transfers.length) throw new SepaFileError("Kennung der Überweisung doppelt vergeben.");
  const total = transfers.reduce((sum, t) => {
    if (!Number.isInteger(t.amountCents) || t.amountCents < 1 || t.amountCents > MAX_CENTS) throw new SepaFileError(`${t.name}: Der Betrag ist ungültig.`);
    return sum + t.amountCents;
  }, 0);
  const count = String(transfers.length);
  const sum = centsToAmount(total);

  const doc = create({ version: "1.0", encoding: "UTF-8" }).ele(PAIN_NAMESPACE, "Document");
  const root = doc.ele("CstmrCdtTrfInitn");
  const head = root.ele("GrpHdr");
  head.ele("MsgId").txt(checkedId(file.messageId));
  head.ele("CreDtTm").txt(`${file.createdAt.toISOString().slice(0, 19)}Z`);
  head.ele("NbOfTxs").txt(count);
  head.ele("CtrlSum").txt(sum);
  head.ele("InitgPty").ele("Nm").txt(debtorName);

  const batch = root.ele("PmtInf");
  batch.ele("PmtInfId").txt(checkedId(file.messageId));
  batch.ele("PmtMtd").txt("TRF");
  batch.ele("BtchBookg").txt("false");
  batch.ele("NbOfTxs").txt(count);
  batch.ele("CtrlSum").txt(sum);
  batch.ele("PmtTpInf").ele("SvcLvl").ele("Cd").txt("SEPA");
  batch.ele("ReqdExctnDt").ele("Dt").txt(file.executionDate);
  batch.ele("Dbtr").ele("Nm").txt(debtorName);
  batch.ele("DbtrAcct").ele("Id").ele("IBAN").txt(debtorIban);
  const agent = batch.ele("DbtrAgt").ele("FinInstnId");
  if (debtor.bic !== null) agent.ele("BICFI").txt(debtor.bic);
  else agent.ele("Othr").ele("Id").txt("NOTPROVIDED");
  batch.ele("ChrgBr").txt("SLEV");

  for (const t of transfers) {
    const tx = batch.ele("CdtTrfTxInf");
    tx.ele("PmtId").ele("EndToEndId").txt(checkedId(t.endToEndId));
    tx.ele("Amt").ele("InstdAmt", { Ccy: "EUR" }).txt(centsToAmount(t.amountCents));
    tx.ele("Cdtr").ele("Nm").txt(checkedName(t.name, t.name || "Empfänger"));
    tx.ele("CdtrAcct").ele("Id").ele("IBAN").txt(checkedIban(t.iban, t.name));
    const remittance = sepaText(t.remittance, MAX_REMITTANCE);
    if (remittance !== "") tx.ele("RmtInf").ele("Ustrd").txt(remittance);
  }
  return `${doc.doc().end({ prettyPrint: true })}\n`;
}
