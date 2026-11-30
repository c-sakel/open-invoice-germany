/**
 * Bankregeln: anlegen, ändern (PATCH), archivieren, Autobuchung schalten (nur ohne Belegpflicht), Regelvorschläge mit
 * Trefferprotokoll `SUGGESTED` (einmal), Gegenkonto-IBAN nur als HMAC, Treffer unveränderlich. Testjahr 2464.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal, prisma, BankAccountingImmutableError } from "@/lib/db";
import { AccountingError } from "@/domain/accounting/errors";
import { NotFoundError } from "@/domain/errors";
import { bankIbanHash } from "@/domain/bank/suggest";
import { archiveBankRule, bankRuleIdFor, createBankRule, listBankRuleHits, listBankRules, setRuleAutoBook, updateBankRule } from "@/domain/accounting/bank/rules";
import { ruleSuggestions } from "@/domain/accounting/bank/rule-run";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { TEST_IBANS, mkAccountingTx, mkBankAccountingOrg, type BankAccountingOrg } from "../helpers/bank-accounting";

const NOW = new Date("2464-06-01T08:00:00.000Z");
const LATER = new Date("2464-06-02T08:00:00.000Z");
const opts = { now: NOW };
const SUPPLIER_IBAN = TEST_IBANS.C;
const SUPPLIER_DIGITS = SUPPLIER_IBAN.slice(4);

let o: BankAccountingOrg;
let other: BankAccountingOrg;
const previousSecret = process.env.AUTH_SECRET;

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof AccountingError) return e.code;
    if (e instanceof NotFoundError) return "NOT_FOUND";
    throw e;
  }
  return "OK";
};

const feeRule = (extra: Record<string, unknown> = {}) => ({ name: "Kontoführung", direction: "DBIT", textContains: "Kontoführung", categoryKey: "BANKGEBUEHREN", ...extra });

const ruleRow = (id: string) => dbInternal.bankRule.findUniqueOrThrow({ where: { id } });
const hitsOf = (transactionId: string) =>
  dbInternal.bankRuleHit.findMany({ where: { transactionId }, orderBy: { createdAt: "asc" }, select: { ruleId: true, outcome: true, reasonCode: true, assignmentId: true } });
const logsOf = (orgId: string, entityId: string) =>
  dbInternal.changeLog.findMany({ where: { orgId, entity: "BANK_RULE", entityId }, orderBy: { id: "asc" }, select: { action: true, actor: true, diffJson: true } });

beforeAll(async () => {
  process.env.AUTH_SECRET = previousSecret ?? "test-auth-secret-mindestens-16-zeichen";
  o = await mkBankAccountingOrg({ year: 2464, name: "Bankregeln" });
  other = await mkBankAccountingOrg({ year: 2464, name: "Bankregeln Fremd" });
}, 120_000);

afterAll(() => {
  if (previousSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previousSecret;
});

describe("Regel anlegen", () => {
  it("Gegenkonto-IBAN nur als HMAC, eigene IBAN maskiert in der Sicht, ChangeLog ohne IBAN und Text", async () => {
    const r = await createBankRule(o.orgId, feeRule({ counterpartyIban: "de02 1001 0010 9307 1186 03", accountIban: TEST_IBANS.A, priority: 10 }), "tester", opts);
    expect(r).toMatchObject({ name: "Kontoführung", enabled: true, archived: false, hasCounterpartyIban: true, categoryKey: "BANKGEBUEHREN", autoBook: false, priority: 10 });
    expect(r.accountIbanMasked).toBe("DE89 **** 3000");
    const row = await ruleRow(r.id);
    expect(row.counterpartyIbanHash).toBe(bankIbanHash(SUPPLIER_IBAN));
    expect(JSON.stringify(row)).not.toContain(SUPPLIER_DIGITS);
    expect(JSON.stringify(r)).not.toContain(SUPPLIER_DIGITS);
    expect(JSON.stringify(r)).not.toContain(row.counterpartyIbanHash!);
    const logs = await logsOf(o.orgId, r.id);
    expect(logs).toHaveLength(1);
    expect(logs[0]!.action).toBe("CREATE");
    expect(logs[0]!.diffJson).not.toContain(SUPPLIER_DIGITS);
    expect(logs[0]!.diffJson).not.toContain(TEST_IBANS.A.slice(4));
    expect(JSON.parse(logs[0]!.diffJson)).not.toHaveProperty("textContains"); // Regeltext nur als Länge
    expect(JSON.parse(logs[0]!.diffJson)).toMatchObject({ hasCounterpartyIban: true, hasAccountIban: true, textLength: 12, categoryKey: "BANKGEBUEHREN" });
  });

  it("Autobuchung im Eingang wird ignoriert (nur über die Oberfläche schaltbar)", async () => {
    const r = await createBankRule(o.orgId, feeRule({ autoBook: true, autoBookMaxCents: 1000 }), "tester", opts);
    expect(r).toMatchObject({ autoBook: false, autoBookMaxCents: null, autoBookEnabledAt: null });
  });

  it("Kategorie nutzbar und passend zur Richtung, Steuerschlüssel passend, mindestens eine Bedingung", async () => {
    expect(await code(createBankRule(o.orgId, { name: "Ohne", categoryKey: "BANKGEBUEHREN" }, "tester", opts))).toBe("VALIDATION");
    expect(await code(createBankRule(o.orgId, feeRule({ categoryKey: "GIBT_ES_NICHT" }), "tester", opts))).toBe("CATEGORY_UNUSABLE");
    expect(await code(createBankRule(o.orgId, feeRule({ direction: "CRDT" }), "tester", opts))).toBe("BANK_DIRECTION_MISMATCH");
    expect(await code(createBankRule(o.orgId, feeRule({ categoryKey: "ZINSERTRAG" }), "tester", opts))).toBe("BANK_DIRECTION_MISMATCH");
    expect(await code(createBankRule(o.orgId, feeRule({ categoryKey: "SOFTWARE", taxCode: "UST19" }), "tester", opts))).toBe("RULE_INVALID");
    expect(await code(createBankRule(o.orgId, feeRule({ categoryKey: "PRIVATENTNAHME", taxCode: "VST19" }), "tester", opts))).toBe("RULE_INVALID");
    // Ohne Richtung genügt eine passende Richtung.
    expect(await code(createBankRule(o.orgId, { name: "Zinsen", textContains: "Zinsen", categoryKey: "ZINSERTRAG" }, "tester", opts))).toBe("OK");
    expect(await code(createBankRule(o.orgId, feeRule({ categoryKey: "SOFTWARE", taxCode: "VST19" }), "tester", opts))).toBe("OK");
    expect(await code(createBankRule(o.orgId, feeRule({ counterpartyIban: "DE00120300000000202051" }), "tester", opts))).toBe("VALIDATION");
  });

  it("ohne Schlüssel keine Gegenkonto-Bedingung (nie Klartext)", async () => {
    const saved = process.env.AUTH_SECRET;
    delete process.env.AUTH_SECRET;
    try {
      expect(await code(createBankRule(o.orgId, feeRule({ counterpartyIban: SUPPLIER_IBAN }), "tester", opts))).toBe("RULE_INVALID");
    } finally {
      process.env.AUTH_SECRET = saved;
    }
  });

  it("Buchhaltung aus -> NOT_ENABLED", async () => {
    const off = await mkBankAccountingOrg({ year: 2464, enabled: false, name: "Bankregeln aus" });
    expect(await code(createBankRule(off.orgId, feeRule(), "tester", opts))).toBe("NOT_ENABLED");
  }, 60_000);
});

describe("Regel ändern", () => {
  it("PATCH: fehlendes Feld bleibt (auch Gegenkonto), null entfernt; ChangeLog nennt die Felder; gleicher Inhalt -> unverändert", async () => {
    const r = await createBankRule(o.orgId, feeRule({ counterpartyIban: SUPPLIER_IBAN }), "tester", opts);
    const u = await updateBankRule(o.orgId, r.id, { name: "Kontoführung neu", amountMaxCents: 1000 }, "tester2", { now: LATER });
    expect(u.changed).toBe(true);
    expect(u.rule).toMatchObject({ name: "Kontoführung neu", amountMaxCents: 1000, hasCounterpartyIban: true, textContains: "Kontoführung" });
    expect((await ruleRow(r.id)).counterpartyIbanHash).toBe(bankIbanHash(SUPPLIER_IBAN));
    const same = await updateBankRule(o.orgId, r.id, { name: "Kontoführung neu" }, "tester2", { now: LATER });
    expect(same.changed).toBe(false);
    const removed = await updateBankRule(o.orgId, r.id, { counterpartyIban: null }, "tester2", { now: LATER });
    expect(removed.rule.hasCounterpartyIban).toBe(false);
    expect((await ruleRow(r.id)).counterpartyIbanHash).toBeNull();
    const logs = await logsOf(o.orgId, r.id);
    expect(logs.map((l) => l.action)).toEqual(["CREATE", "UPDATE", "UPDATE"]);
    expect(JSON.parse(logs[1]!.diffJson).changed).toEqual(["name", "amountMaxCents"]);
    expect(JSON.parse(logs[2]!.diffJson).changed).toEqual(["counterpartyIbanHash"]);
    for (const l of logs) expect(l.diffJson).not.toContain(SUPPLIER_DIGITS);
  });

  it("alle Bedingungen entfernt / Spanne verdreht -> VALIDATION; fremde Regel -> 404; Richtung passt nicht -> abgelehnt", async () => {
    const r = await createBankRule(o.orgId, feeRule(), "tester", opts);
    expect(await code(updateBankRule(o.orgId, r.id, { direction: null, textContains: null }, "tester", opts))).toBe("VALIDATION");
    expect(await code(updateBankRule(o.orgId, r.id, { amountMinCents: 500, amountMaxCents: 100 }, "tester", opts))).toBe("VALIDATION");
    expect(await code(updateBankRule(other.orgId, r.id, { name: "X" }, "tester", opts))).toBe("NOT_FOUND");
    expect(await code(updateBankRule(o.orgId, r.id, { direction: "CRDT" }, "tester", opts))).toBe("BANK_DIRECTION_MISMATCH");
    expect(await code(updateBankRule(o.orgId, "gibt-es-nicht", { name: "X" }, "tester", opts))).toBe("NOT_FOUND");
  });

  it("mit Autobuchung: Änderung startet die Autobuchung neu (nur künftig), Kategorie mit Belegpflicht abgelehnt", async () => {
    await dbInternal.bookingCategory.updateMany({ where: { orgId: o.orgId, key: "ZINSAUFWAND" }, data: { receiptRequired: false } });
    const r = await createBankRule(o.orgId, feeRule({ categoryKey: "ZINSAUFWAND", textContains: "Sollzinsen" }), "tester", opts);
    await setRuleAutoBook(o.orgId, r.id, { enabled: true, maxCents: 2000, confirm: true }, "tester", opts);
    expect((await ruleRow(r.id)).autoBookEnabledAt?.toISOString()).toBe(NOW.toISOString());
    const renamed = await updateBankRule(o.orgId, r.id, { name: "Sollzinsen Konto" }, "tester", { now: LATER });
    expect(renamed.rule.autoBookEnabledAt?.toISOString()).toBe(NOW.toISOString()); // Name ändert keinen Treffer
    const u = await updateBankRule(o.orgId, r.id, { amountMaxCents: 1500 }, "tester", { now: LATER });
    expect(u.rule.autoBookEnabledAt?.toISOString()).toBe(LATER.toISOString());
    expect(u.rule.autoBook).toBe(true);
    expect(await code(updateBankRule(o.orgId, r.id, { categoryKey: "BANKGEBUEHREN" }, "tester", opts))).toBe("AUTOBOOK_NOT_ALLOWED");
  });
});

describe("Idempotenz", () => {
  it("Anlegen: Regel-Id je Firma aus dem Schlüssel, gleicher Inhalt -> Replay, anderer Inhalt -> Konflikt, andere Firma unabhängig", async () => {
    const key = `rule-${randomUUID()}`;
    const first = await createBankRule(o.orgId, feeRule({ idempotencyKey: key, counterpartyIban: SUPPLIER_IBAN }), "tester", opts);
    expect(first.replayed).toBe(false);
    expect(first.id).toBe(bankRuleIdFor(o.orgId, "create", key));
    const again = await createBankRule(o.orgId, feeRule({ idempotencyKey: key, counterpartyIban: SUPPLIER_IBAN }), "tester", opts);
    expect(again).toMatchObject({ id: first.id, replayed: true });
    expect(await dbInternal.bankRule.count({ where: { id: first.id } })).toBe(1);
    expect((await logsOf(o.orgId, first.id)).map((l) => l.action)).toEqual(["CREATE"]);
    expect(await code(createBankRule(o.orgId, feeRule({ idempotencyKey: key, counterpartyIban: TEST_IBANS.D }), "tester", opts))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(createBankRule(o.orgId, feeRule({ idempotencyKey: key, priority: 7, counterpartyIban: SUPPLIER_IBAN }), "tester", opts))).toBe("IDEMPOTENCY_CONFLICT");
    const foreign = await createBankRule(other.orgId, feeRule({ idempotencyKey: key }), "tester", opts);
    expect(foreign.id).not.toBe(first.id);
    expect((await logsOf(o.orgId, first.id))[0]!.diffJson).not.toContain(SUPPLIER_DIGITS);
  });

  it("Ändern: gleiche Änderung erneut -> Replay ohne zweiten Eintrag, andere Änderung oder andere Regel -> Konflikt", async () => {
    const r = await createBankRule(o.orgId, feeRule(), "tester", opts);
    const r2 = await createBankRule(o.orgId, feeRule(), "tester", opts);
    const key = `upd-${randomUUID()}`;
    const u = await updateBankRule(o.orgId, r.id, { amountMaxCents: 800, idempotencyKey: key }, "tester", opts);
    expect(u).toMatchObject({ changed: true, replayed: false });
    // Zwischendurch geändert: die Wiederholung bleibt ein Replay und überschreibt nichts.
    await updateBankRule(o.orgId, r.id, { amountMaxCents: 900 }, "tester", opts);
    const again = await updateBankRule(o.orgId, r.id, { amountMaxCents: 800, idempotencyKey: key }, "tester", opts);
    expect(again).toMatchObject({ replayed: true, rule: { amountMaxCents: 900 } });
    expect((await logsOf(o.orgId, r.id)).map((l) => l.action)).toEqual(["CREATE", "UPDATE", "UPDATE"]);
    expect(await code(updateBankRule(o.orgId, r.id, { amountMaxCents: 700, idempotencyKey: key }, "tester", opts))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(updateBankRule(o.orgId, r2.id, { amountMaxCents: 800, idempotencyKey: key }, "tester", opts))).toBe("IDEMPOTENCY_CONFLICT");
  });
});

describe("Autobuchung schalten", () => {
  it("Kategorie mit Belegpflicht nicht einschaltbar; Bestätigung und Grenze Pflicht, Grenze höchstens 50.000", async () => {
    const r = await createBankRule(o.orgId, feeRule({ categoryKey: "SOFTWARE" }), "tester", opts);
    expect(await code(setRuleAutoBook(o.orgId, r.id, { enabled: true, maxCents: 1000, confirm: true }, "tester", opts))).toBe("AUTOBOOK_NOT_ALLOWED");
    expect((await ruleRow(r.id)).autoBook).toBe(false);
    const ok = await createBankRule(o.orgId, feeRule({ categoryKey: "VERPFLEGUNGSMEHRAUFWAND" }), "tester", opts);
    expect(await code(setRuleAutoBook(o.orgId, ok.id, { enabled: true, maxCents: 1000 }, "tester", opts))).toBe("VALIDATION");
    expect(await code(setRuleAutoBook(o.orgId, ok.id, { enabled: true, confirm: true }, "tester", opts))).toBe("VALIDATION");
    expect(await code(setRuleAutoBook(o.orgId, ok.id, { enabled: true, maxCents: 50_001, confirm: true }, "tester", opts))).toBe("VALIDATION");
    expect(await code(setRuleAutoBook(other.orgId, ok.id, { enabled: true, maxCents: 1000, confirm: true }, "tester", opts))).toBe("NOT_FOUND");
  });

  it("ein/aus mit ChangeLog AUTOBOOK_ON/OFF; erneut aus -> unverändert; geschützter Client darf die Felder nicht schreiben", async () => {
    const r = await createBankRule(o.orgId, feeRule({ categoryKey: "VERPFLEGUNGSMEHRAUFWAND" }), "tester", opts);
    const on = await setRuleAutoBook(o.orgId, r.id, { enabled: true, maxCents: 990, confirm: true }, "tester", opts);
    expect(on.rule).toMatchObject({ autoBook: true, autoBookMaxCents: 990 });
    expect(on.rule.autoBookEnabledAt?.toISOString()).toBe(NOW.toISOString());
    const off = await setRuleAutoBook(o.orgId, r.id, { enabled: false, confirm: true }, "tester", { now: LATER });
    expect(off).toMatchObject({ changed: true, rule: { autoBook: false, autoBookEnabledAt: null } });
    expect((await setRuleAutoBook(o.orgId, r.id, { enabled: false, confirm: true }, "tester", opts)).changed).toBe(false);
    expect((await logsOf(o.orgId, r.id)).map((l) => l.action)).toEqual(["CREATE", "AUTOBOOK_ON", "AUTOBOOK_OFF"]);
    await expect(prisma.bankRule.update({ where: { id: r.id }, data: { autoBook: true } })).rejects.toBeInstanceOf(BankAccountingImmutableError);
    await expect(prisma.bankRule.update({ where: { id: r.id }, data: { autoBookEnabledAt: NOW } })).rejects.toBeInstanceOf(BankAccountingImmutableError);
  });
});

describe("Archivieren", () => {
  it("archiviert = aus, trifft nicht mehr, nicht mehr änderbar oder einschaltbar; zweites Archivieren unverändert", async () => {
    const r = await createBankRule(o.orgId, feeRule({ textContains: "Archivtest", categoryKey: "VERPFLEGUNGSMEHRAUFWAND" }), "tester", opts);
    await setRuleAutoBook(o.orgId, r.id, { enabled: true, maxCents: 990, confirm: true }, "tester", opts);
    const txId = await mkAccountingTx(o, { amountCents: 500, day: "2464-03-10", direction: "DBIT", remittance: "Archivtest Juni" });
    expect((await ruleSuggestions(o.orgId, [txId])).get(txId)?.ruleId).toBe(r.id);
    const a = await archiveBankRule(o.orgId, r.id, "tester", opts);
    expect(a).toMatchObject({ changed: true, rule: { archived: true, enabled: false, autoBook: false } });
    expect((await archiveBankRule(o.orgId, r.id, "tester", opts)).changed).toBe(false);
    const txId2 = await mkAccountingTx(o, { amountCents: 500, day: "2464-03-11", direction: "DBIT", remittance: "Archivtest Juli" });
    expect((await ruleSuggestions(o.orgId, [txId2])).has(txId2)).toBe(false);
    expect(await hitsOf(txId2)).toEqual([]);
    expect(await code(updateBankRule(o.orgId, r.id, { name: "Neu" }, "tester", opts))).toBe("RULE_INVALID");
    expect(await code(setRuleAutoBook(o.orgId, r.id, { enabled: true, maxCents: 990, confirm: true }, "tester", opts))).toBe("AUTOBOOK_NOT_ALLOWED");
    expect((await listBankRules(o.orgId)).some((x) => x.id === r.id)).toBe(false);
    expect((await listBankRules(o.orgId, { includeArchived: true })).some((x) => x.id === r.id)).toBe(true);
    expect((await logsOf(o.orgId, r.id)).map((l) => l.action)).toEqual(["CREATE", "AUTOBOOK_ON", "ARCHIVE"]);
    expect(await code(archiveBankRule(other.orgId, r.id, "tester", opts))).toBe("NOT_FOUND");
  });
});

describe("Regelvorschläge und Trefferprotokoll", () => {
  it("beste Regel nach Priorität, Gegenkonto per HMAC, SUGGESTED genau einmal, Richtung der Kategorie beachtet", async () => {
    const low = await createBankRule(o.orgId, { name: "Lieferant allgemein", counterpartyIban: TEST_IBANS.D, categoryKey: "BUEROBEDARF", priority: 500 }, "tester", opts);
    const high = await createBankRule(o.orgId, { name: "Lieferant Porto", counterpartyIban: TEST_IBANS.D, textContains: "porto", categoryKey: "PORTO", priority: 5 }, "tester", opts);
    const txId = await mkAccountingTx(o, { amountCents: 870, day: "2464-03-12", direction: "DBIT", counterpartyIban: TEST_IBANS.D, remittance: "PORTO Marken" });
    const s = await ruleSuggestions(o.orgId, [txId]);
    expect(s.get(txId)).toMatchObject({ ruleId: high.id, categoryKey: "PORTO", categoryName: "Porto", autoBook: false });
    await ruleSuggestions(o.orgId, [txId, txId]);
    expect(await hitsOf(txId)).toEqual([{ ruleId: high.id, outcome: "SUGGESTED", reasonCode: null, assignmentId: null }]);
    // Andere Gegenkonto-IBAN: keine der beiden Regeln.
    const foreignIban = await mkAccountingTx(o, { amountCents: 870, day: "2464-03-12", direction: "DBIT", counterpartyIban: TEST_IBANS.B, remittance: "PORTO Marken" });
    expect((await ruleSuggestions(o.orgId, [foreignIban])).has(foreignIban)).toBe(false);
    // Gutschrift: Ausgabekategorien passen nicht zur Richtung.
    const credit = await mkAccountingTx(o, { amountCents: 870, day: "2464-03-12", direction: "CRDT", counterpartyIban: TEST_IBANS.D, remittance: "PORTO Erstattung" });
    expect((await ruleSuggestions(o.orgId, [credit])).has(credit)).toBe(false);
    expect(low.id).not.toBe(high.id);
  });

  it("fremde und zugeordnete Umsätze nie; Buchhaltung aus -> leer", async () => {
    await createBankRule(other.orgId, feeRule({ textContains: "Fremdregel" }), "tester", opts);
    const foreign = await mkAccountingTx(other, { amountCents: 300, day: "2464-03-13", direction: "DBIT", remittance: "Fremdregel" });
    expect((await ruleSuggestions(o.orgId, [foreign])).size).toBe(0);
    const matched = await mkAccountingTx(other, { amountCents: 300, day: "2464-03-13", direction: "DBIT", remittance: "Fremdregel", status: "MATCHED" });
    expect((await ruleSuggestions(other.orgId, [matched])).size).toBe(0);
    await dbInternal.accountingSettings.update({ where: { orgId: other.orgId }, data: { enabled: false } });
    try {
      expect((await ruleSuggestions(other.orgId, [foreign])).size).toBe(0);
      expect(await hitsOf(foreign)).toEqual([]);
    } finally {
      await dbInternal.accountingSettings.update({ where: { orgId: other.orgId }, data: { enabled: true } });
    }
    expect((await ruleSuggestions(other.orgId, [foreign])).size).toBe(1);
    expect(await listBankRuleHits(other.orgId, { transactionId: foreign })).toEqual([expect.objectContaining({ outcome: "SUGGESTED", transactionId: foreign })]);
    expect(await listBankRuleHits(o.orgId, { transactionId: foreign })).toEqual([]);
  });

  it("Treffer sind unveränderlich (geschützter Client)", async () => {
    const hit = await dbInternal.bankRuleHit.findFirstOrThrow({ where: { orgId: o.orgId }, select: { id: true } });
    await expect(prisma.bankRuleHit.update({ where: { id: hit.id }, data: { reasonCode: "X" } })).rejects.toBeInstanceOf(BankAccountingImmutableError);
    await expect(prisma.bankRuleHit.delete({ where: { id: hit.id } })).rejects.toBeInstanceOf(BankAccountingImmutableError);
    await expect(prisma.bankRuleHit.deleteMany({ where: { orgId: o.orgId } })).rejects.toBeInstanceOf(BankAccountingImmutableError);
    await expect(prisma.bankRule.delete({ where: { id: (await dbInternal.bankRule.findFirstOrThrow({ where: { orgId: o.orgId }, select: { id: true } })).id } })).rejects.toBeInstanceOf(
      BankAccountingImmutableError,
    );
  });

  it("Kette gültig", async () => {
    expect((await verifyOrgChain(o.orgId, "UI")).valid).toBe(true);
  });
});
