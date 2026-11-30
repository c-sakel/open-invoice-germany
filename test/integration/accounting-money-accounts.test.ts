/**
 * Geldkonten je IBAN: IBAN setzen/aendern/sperren (Konto, Eindeutigkeit, Sperre nach Buchung, ChangeLog maskiert),
 * Aufloesung, Liste sowie Zahlungen aus dem Bankabgleich auf das Geldkonto der IBAN (MISSING_BANK_LINK statt raten,
 * Bestand ohne IBAN-Konten). Testjahr 2458.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { AccountingError } from "@/domain/accounting/errors";
import { createManualEntry } from "@/domain/accounting/manual-entry";
import { listMoneyAccounts, resolveBankMoneyAccount, setLedgerIban } from "@/domain/accounting/bank/money-accounts";
import { retryTasks } from "@/domain/accounting/clarify";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { getDatevSettings } from "@/domain/export/datev/settings";
import { recordPayment } from "@/domain/invoice/payment";
import { setupAccountingOrg, type AccountingTestOrg } from "../helpers/accounting";
import { systemAccount } from "../helpers/accounting-incoming";
import { entriesFor, mkPostingInvoice, mkPostingOrg, taskFor, type PostingTestOrg } from "../helpers/posting-fixtures";

const YEAR = 2458;
const IBAN_A = "DE89370400440532013000";
const IBAN_B = "DE02120300000000202051";
const IBAN_C = "DE12500105170648489890";
const IBAN_X = "GB82WEST12345698765432";
const ISSUE = new Date("2458-03-02T10:00:00.000Z");
const PAID = new Date("2458-03-05T10:00:00.000Z");
const RUN = new Date("2458-03-06T10:00:00.000Z");

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof AccountingError ? e.code : `OTHER:${e instanceof Error ? e.message : String(e)}`;
  }
  return "OK";
}

const mkAccount = (orgId: string, number: number, kind: string, extra: { archived?: boolean; systemKey?: string } = {}) =>
  dbInternal.ledgerAccount.create({ data: { orgId, number, name: `Konto ${number}`, kind, ...extra }, select: { id: true } });

describe("IBAN am Konto", () => {
  let org: AccountingTestOrg;
  let orgId: string;
  let bank: number;
  const set = (accountNumber: number, iban: string | null, o = orgId) => setLedgerIban(o, { accountNumber, iban }, "tester", { now: org.now });

  beforeAll(async () => {
    org = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Geldkonten IBAN" });
    orgId = org.orgId;
    bank = await systemAccount(orgId, "BANK");
    await mkAccount(orgId, 1210, "MONEY");
    await mkAccount(orgId, 1220, "MONEY");
  }, 60_000);

  it("setzt die IBAN normalisiert am Systemkonto BANK; ChangeLog nur maskiert und als HMAC", async () => {
    const r = await set(bank, "de89 3704 0044 0532 0130 00");
    expect(r).toEqual({ accountNumber: bank, ibanMasked: "DE89 **** 3000", changed: true });
    const row = await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId, number: bank }, select: { iban: true } });
    expect(row.iban).toBe(IBAN_A);
    const log = await dbInternal.changeLog.findMany({ where: { orgId, entity: "LEDGER_ACCOUNT", action: "IBAN_SET" }, select: { diffJson: true } });
    expect(log).toHaveLength(1);
    expect(log[0]?.diffJson).toContain("DE89 **** 3000");
    expect(log[0]?.diffJson).toContain("ibanHmac");
    expect(log[0]?.diffJson).not.toContain("370400440532013000");
  });

  it("gleicher Wert ist keine Aenderung und schreibt nicht", async () => {
    const before = await dbInternal.changeLog.count({ where: { orgId } });
    expect(await set(bank, IBAN_A)).toMatchObject({ changed: false });
    expect(await dbInternal.changeLog.count({ where: { orgId } })).toBe(before);
  });

  it("ungueltige IBAN, ungueltige Eingabe und unbekanntes Konto", async () => {
    expect(await codeOf(set(1210, "DE00 1234 5678"))).toBe("VALIDATION");
    expect(await codeOf(set(1210, "DE89370400440532013001"))).toBe("VALIDATION");
    expect(await codeOf(setLedgerIban(orgId, { accountNumber: "1210", iban: IBAN_B }, "tester"))).toBe("VALIDATION");
    expect(await codeOf(setLedgerIban(orgId, { accountNumber: 1210, iban: IBAN_B, extra: 1 }, "tester"))).toBe("VALIDATION");
    expect(await codeOf(set(7777777, IBAN_B))).toBe("ACCOUNT_UNKNOWN");
  });

  it("doppelte IBAN -> IBAN_IN_USE; auch fremde Firmen blockieren nicht", async () => {
    expect(await codeOf(set(1210, IBAN_A))).toBe("IBAN_IN_USE");
    const other = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Geldkonten Fremd" });
    const otherBank = await systemAccount(other.orgId, "BANK");
    expect(await codeOf(setLedgerIban(other.orgId, { accountNumber: otherBank, iban: IBAN_A }, "tester", { now: other.now }))).toBe("OK");
  });

  it("nur Geldkonten ohne Kassenbuch, nicht archiviert, nach der Einrichtung", async () => {
    const receivables = await systemAccount(orgId, "RECEIVABLES");
    expect(await codeOf(set(receivables, IBAN_B))).toBe("VALIDATION");
    const cash = await mkAccount(orgId, 1230, "MONEY");
    await dbInternal.cashBook.create({ data: { orgId, name: "Kasse 1", ledgerAccountId: cash.id, createdBy: "tester" }, select: { id: true } });
    expect(await codeOf(set(1230, IBAN_B))).toBe("VALIDATION");
    expect(await codeOf(set(await systemAccount(orgId, "CASH"), IBAN_B))).toBe("VALIDATION");
    await mkAccount(orgId, 1240, "MONEY", { archived: true });
    expect(await codeOf(set(1240, IBAN_B))).toBe("ACCOUNT_ARCHIVED");
    const raw = await dbInternal.organization.create({ data: { legalName: "Ohne Einrichtung", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } });
    expect(await codeOf(setLedgerIban(raw.id, { accountNumber: 1200, iban: IBAN_B }, "tester"))).toBe("NOT_SET_UP");
  });

  it("Aendern und Entfernen ohne Buchungszeile erlaubt; mit Buchungszeile IBAN_LOCKED, erstes Setzen weiter erlaubt", async () => {
    await set(1210, IBAN_B);
    await set(1210, IBAN_C); // ohne Zeilen: aendern erlaubt
    await set(1210, null); // entfernen erlaubt
    expect((await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId, number: 1210 }, select: { iban: true } })).iban).toBeNull();

    // Bestand: 1210 und 1220 bekommen Buchungszeilen, noch ohne IBAN (wie nach dem Bestandsaufbau).
    await createManualEntry(
      orgId,
      { mode: "ACCOUNTS", debitAccount: 1210, creditAccount: 1220, amountCents: 500, date: `${YEAR}-03-10`, text: "Umbuchung Test", reason: "Bestand vor Geldkonto je IBAN", idempotencyKey: randomUUID() },
      "tester",
      { now: org.now },
    );
    expect(await codeOf(set(1210, IBAN_B))).toBe("OK"); // erstes Setzen nach Buchungen erlaubt
    expect(await codeOf(set(1210, IBAN_C))).toBe("IBAN_LOCKED");
    expect(await codeOf(set(1210, null))).toBe("IBAN_LOCKED");
    expect((await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId, number: 1210 }, select: { iban: true } })).iban).toBe(IBAN_B);
  });

  it("resolveBankMoneyAccount liefert das Konto der IBAN, sonst MONEY_ACCOUNT_MISSING", async () => {
    const found = await dbInternal.$transaction((tx) => resolveBankMoneyAccount(tx, orgId, "de02 1203 0000 0000 2020 51"));
    expect(found).toBe(1210);
    expect(await codeOf(dbInternal.$transaction((tx) => resolveBankMoneyAccount(tx, orgId, IBAN_C)))).toBe("MONEY_ACCOUNT_MISSING");
    expect(await codeOf(dbInternal.$transaction((tx) => resolveBankMoneyAccount(tx, orgId, "")))).toBe("MONEY_ACCOUNT_MISSING");
    // Fremde Firma: IBAN_A gehoert dort einem Konto, hier dem BANK-Konto
    expect(await dbInternal.$transaction((tx) => resolveBankMoneyAccount(tx, orgId, IBAN_A))).toBe(bank);
  });

  it("listMoneyAccounts: IBAN maskiert, Kasse, gesperrt, nicht zugeordnete IBANs aus Importen", async () => {
    const imp = await dbInternal.bankStatementImport.create({
      data: { orgId, fileSha256: randomUUID(), format: "CAMT053", schemaVersion: "camt.053.001.08", entryCount: 0, importedCount: 0, duplicateCount: 0, skippedCount: 0, createdBy: "test" },
      select: { id: true },
    });
    await dbInternal.bankTransaction.create({
      data: { orgId, importId: imp.id, accountIban: IBAN_C, fingerprint: randomUUID(), bookingDate: new Date(`${YEAR}-03-01T00:00:00Z`), amountCents: 100, currency: "EUR", direction: "CRDT" },
      select: { id: true },
    });
    const list = await listMoneyAccounts(orgId);
    const text = JSON.stringify(list);
    expect(text).not.toContain(IBAN_A);
    expect(text).not.toContain(IBAN_C);
    expect(list.accounts.find((a) => a.number === bank)).toMatchObject({ ibanMasked: "DE89 **** 3000", isCash: false });
    expect(list.accounts.find((a) => a.number === 1210)).toMatchObject({ ibanMasked: "DE02 **** 2051", hasLines: true });
    expect(list.accounts.find((a) => a.number === 1220)).toMatchObject({ ibanMasked: null, hasLines: true });
    expect(list.accounts.find((a) => a.number === 1230)).toMatchObject({ isCash: true });
    expect(list.unassigned).toEqual([{ ibanMasked: "DE12 **** 9890", rows: 1 }]);
  });
});

describe("Zahlung aus dem Bankabgleich", () => {
  let withIban: PostingTestOrg;
  let legacy: PostingTestOrg;
  let seq = 0;

  async function payViaBank(o: PostingTestOrg, iban: string): Promise<{ paymentId: string; invoiceId: string }> {
    seq += 1;
    const inv = await mkPostingInvoice(o, ISSUE);
    const rec = await recordPayment(
      inv.id,
      { amountCents: inv.grossCents, paidAt: PAID, method: "TRANSFER", isSkonto: false, applySkonto: false },
      { now: PAID, orgId: o.orgId, actor: "tester", provider: "BANK", providerPaymentId: `tx${seq}:1` },
    );
    const tx = await dbInternal.bankTransaction.create({
      data: {
        orgId: o.orgId, importId: o.importId, accountIban: iban, fingerprint: randomUUID(), bookingDate: new Date("2458-03-05T00:00:00Z"),
        amountCents: inv.grossCents, allocatedCents: inv.grossCents, currency: "EUR", direction: "CRDT", status: "MATCHED",
      },
      select: { id: true },
    });
    await dbInternal.bankMatch.create({
      data: { orgId: o.orgId, transactionId: tx.id, invoiceId: inv.id, paymentId: rec.recorded.id, amountCents: inv.grossCents, kind: "PAYMENT", confirmedBy: "tester" },
      select: { id: true },
    });
    return { paymentId: rec.recorded.id, invoiceId: inv.id };
  }

  const moneyLine = async (o: PostingTestOrg, paymentId: string): Promise<number> => {
    const [entry] = await entriesFor(o.orgId, "PAYMENT", paymentId);
    const line = entry?.lines.find((l) => l.side === "D");
    if (!line) throw new Error("Zahlungsbuchung fehlt");
    return line.accountNumber;
  };

  beforeAll(async () => {
    withIban = await mkPostingOrg({ year: YEAR, name: "Zahlung je IBAN" });
    legacy = await mkPostingOrg({ year: YEAR, name: "Zahlung Bestand" });
    await mkAccount(withIban.orgId, 1210, "MONEY");
    await mkAccount(withIban.orgId, 1220, "MONEY");
    const now = new Date("2458-06-01T08:00:00Z");
    await setLedgerIban(withIban.orgId, { accountNumber: 1210, iban: IBAN_A }, "tester", { now });
    await setLedgerIban(withIban.orgId, { accountNumber: 1220, iban: IBAN_B }, "tester", { now });
  }, 60_000);

  it("bucht auf das Geldkonto der IBAN des Umsatzes", async () => {
    const a = await payViaBank(withIban, IBAN_B);
    const b = await payViaBank(withIban, IBAN_A);
    await runPostingTasks({ orgId: withIban.orgId, now: RUN });
    expect(await taskFor(withIban.orgId, "PAYMENT", a.paymentId)).toMatchObject({ status: "POSTED" });
    expect(await moneyLine(withIban, a.paymentId)).toBe(1220);
    expect(await moneyLine(withIban, b.paymentId)).toBe(1210);
  });

  it("unbekannte IBAN bei IBAN-Konten -> BLOCKED MISSING_BANK_LINK mit festem Text; nach Zuordnung und Retry gebucht", async () => {
    const p = await payViaBank(withIban, IBAN_C);
    await runPostingTasks({ orgId: withIban.orgId, now: RUN });
    const task = await taskFor(withIban.orgId, "PAYMENT", p.paymentId);
    expect(task).toMatchObject({ status: "BLOCKED", reasonCode: "MISSING_BANK_LINK", reasonText: "Bankverbindung der Zahlung fehlt, von Hand zuordnen" });
    expect(JSON.stringify(task)).not.toContain(IBAN_C);
    expect(await entriesFor(withIban.orgId, "PAYMENT", p.paymentId)).toHaveLength(0);

    const bank = await systemAccount(withIban.orgId, "BANK");
    await setLedgerIban(withIban.orgId, { accountNumber: bank, iban: IBAN_C }, "tester", { now: RUN });
    await retryTasks(withIban.orgId, { ids: [task!.id] }, "tester", { now: RUN });
    await runPostingTasks({ orgId: withIban.orgId, now: RUN });
    expect(await taskFor(withIban.orgId, "PAYMENT", p.paymentId)).toMatchObject({ status: "POSTED" });
    expect(await moneyLine(withIban, p.paymentId)).toBe(bank);
  });

  it("ohne IBAN-Konten bleibt es beim Bankkonto der Einstellungen (Bestand), auch bei bekannter IBAN am Umsatz", async () => {
    const p = await payViaBank(legacy, IBAN_X);
    await runPostingTasks({ orgId: legacy.orgId, now: RUN });
    expect(await taskFor(legacy.orgId, "PAYMENT", p.paymentId)).toMatchObject({ status: "POSTED" });
    const settings = await getDatevSettings(legacy.orgId);
    expect(await moneyLine(legacy, p.paymentId)).toBe(settings.bankAccount);
  });

  it("Zahlung ohne Bankumsatz bei zwei oder mehr aktiven IBAN-Konten -> MISSING_BANK_LINK (nie raten)", async () => {
    const inv = await mkPostingInvoice(withIban, ISSUE);
    const rec = await recordPayment(inv.id, { amountCents: inv.grossCents, paidAt: PAID, method: "TRANSFER", isSkonto: false, applySkonto: false }, { now: PAID, orgId: withIban.orgId, actor: "tester" });
    await runPostingTasks({ orgId: withIban.orgId, now: RUN });
    expect(await taskFor(withIban.orgId, "PAYMENT", rec.recorded.id)).toMatchObject({ status: "BLOCKED", reasonCode: "MISSING_BANK_LINK" });
  });
});

describe("genau ein IBAN-Konto und archivierte Konten", () => {
  let one: PostingTestOrg;
  const bankPay = async (o: PostingTestOrg, iban: string | null, n: number) => {
    const inv = await mkPostingInvoice(o, ISSUE);
    const rec = await recordPayment(
      inv.id,
      { amountCents: inv.grossCents, paidAt: PAID, method: "TRANSFER", isSkonto: false, applySkonto: false },
      { now: PAID, orgId: o.orgId, actor: "tester", provider: "BANK", providerPaymentId: `one${n}:1` },
    );
    if (iban !== null) {
      const tx = await dbInternal.bankTransaction.create({
        data: { orgId: o.orgId, importId: o.importId, accountIban: iban, fingerprint: randomUUID(), bookingDate: new Date("2458-03-05T00:00:00Z"), amountCents: inv.grossCents, allocatedCents: inv.grossCents, currency: "EUR", direction: "CRDT", status: "MATCHED" },
        select: { id: true },
      });
      await dbInternal.bankMatch.create({ data: { orgId: o.orgId, transactionId: tx.id, invoiceId: inv.id, paymentId: rec.recorded.id, amountCents: inv.grossCents, kind: "PAYMENT", confirmedBy: "tester" }, select: { id: true } });
    }
    return rec.recorded.id;
  };

  beforeAll(async () => {
    one = await mkPostingOrg({ year: YEAR, name: "Ein IBAN Konto" });
    await mkAccount(one.orgId, 1210, "MONEY");
    await setLedgerIban(one.orgId, { accountNumber: 1210, iban: IBAN_A }, "tester", { now: new Date("2458-06-01T08:00:00Z") });
  }, 60_000);

  it("bei genau einem aktiven IBAN-Konto bucht eine Zahlung ohne IBAN auf das Bankkonto der Einstellungen", async () => {
    const id = await bankPay(one, null, 1);
    await runPostingTasks({ orgId: one.orgId, now: RUN });
    expect(await taskFor(one.orgId, "PAYMENT", id)).toMatchObject({ status: "POSTED" });
    const settings = await getDatevSettings(one.orgId);
    const [entry] = await entriesFor(one.orgId, "PAYMENT", id);
    expect(entry?.lines.find((l) => l.side === "D")?.accountNumber).toBe(settings.bankAccount);
  });

  it("archiviertes IBAN-Konto: Buchung darauf -> MISSING_BANK_LINK, kein Ausweichen; Zuordnung wirkt nicht mehr", async () => {
    const id = await bankPay(one, IBAN_A, 2);
    await dbInternal.ledgerAccount.update({ where: { orgId_number: { orgId: one.orgId, number: 1210 } }, data: { archived: true }, select: { id: true } });
    await runPostingTasks({ orgId: one.orgId, now: RUN });
    expect(await taskFor(one.orgId, "PAYMENT", id)).toMatchObject({ status: "BLOCKED", reasonCode: "MISSING_BANK_LINK" });
    expect(await entriesFor(one.orgId, "PAYMENT", id)).toHaveLength(0);
  });

  it("archiviertes IBAN-Konto allein schaltet den IBAN-Modus fuer andere Bankzahlungen nicht ein", async () => {
    const id = await bankPay(one, "DE02120300000000202051", 3);
    await runPostingTasks({ orgId: one.orgId, now: RUN });
    expect(await taskFor(one.orgId, "PAYMENT", id)).toMatchObject({ status: "POSTED" });
  });
});
