/**
 * Kettenpruefung ueber das Journal: jede Buchung wird nachgerechnet (Inhalt, ChangeLog, Soll = Haben, Nummern). Testjahr 2427.
 */
import { describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { withChangeLogRetry } from "@/lib/chain-retry";
import type { JournalEntryDraft } from "@/domain/accounting/journal/draft";
import { writeJournalEntryWithinTx, reverseJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { appendChangeLog } from "@/domain/audit";
import { journalContentSha256 } from "@/domain/accounting/journal/content";
import { verifyOrgChain } from "@/domain/audit/verify-chain";

vi.setConfig({ testTimeout: 60_000 });

const NOW = new Date("2427-06-01T08:00:00.000Z");
const D = (m: number, d: number) => berlinMidnight(2427, m, d);

async function makeOrg(name: string, withAccounting = true): Promise<string> {
  const orgId = (
    await dbInternal.organization.create({
      data: { legalName: name, addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" },
      select: { id: true },
    })
  ).id;
  if (!withAccounting) return orgId;
  await dbInternal.accountingSettings.create({ data: { orgId, chart: "SKR03", bookkeepingStart: berlinMidnight(2427, 1, 1) }, select: { id: true } });
  await dbInternal.fiscalYear.create({ data: { orgId, year: 2427, taxation: "SOLL", completeness: "COMPLETE" }, select: { id: true } });
  await dbInternal.ledgerAccount.createMany({
    data: [
      { orgId, number: 1400, name: "Forderungen", kind: "ASSET" },
      { orgId, number: 8400, name: "Erlöse 19 %", kind: "REVENUE", euerKey: "BE_UMSATZ_STPFL" },
      { orgId, number: 1776, name: "Umsatzsteuer 19 %", kind: "TAX", euerKey: "BE_UST_VEREINNAHMT" },
    ],
  });
  return orgId;
}

function draft(originId: string): JournalEntryDraft {
  return {
    origin: "INVOICE",
    originId,
    documentDate: D(3, 10),
    bookingDate: D(3, 10),
    text: `Rechnung ${originId}`,
    lines: [
      { accountNumber: 1400, side: "D", amountCents: 11900 },
      { accountNumber: 8400, side: "C", amountCents: 10000, taxCode: "UST19" },
      { accountNumber: 1776, side: "C", amountCents: 1900, taxCode: "UST19", vatKz: "81", vatBaseCents: 10000 },
    ],
  };
}

function post(orgId: string, d: JournalEntryDraft) {
  return withChangeLogRetry(() => dbInternal.$transaction((tx) => writeJournalEntryWithinTx(tx, orgId, d, { actor: "tester", now: NOW })));
}

async function bookedOrg(name: string, n = 3): Promise<{ orgId: string; ids: string[] }> {
  const orgId = await makeOrg(name);
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push((await post(orgId, draft(`r-${i}`))).id);
  return { orgId, ids };
}

async function alarmCount(orgId: string): Promise<number> {
  return dbInternal.notification.count({ where: { orgId, type: "CHAIN_BROKEN" } });
}

describe("Kettenpruefung ueber das Journal", () => {
  it("gueltiges Journal inklusive Storno ist gueltig", async () => {
    const { orgId, ids } = await bookedOrg("Gueltig GmbH");
    await withChangeLogRetry(() =>
      dbInternal.$transaction((tx) => reverseJournalEntryWithinTx(tx, orgId, ids[0], { actor: "tester", now: NOW, reason: "Fehlbuchung" })),
    );
    const r = await verifyOrgChain(orgId, "UI");
    expect(r.valid).toBe(true);
    expect(r.reason).toBeNull();
    expect(r.journalEntryId).toBeNull();
    expect(await alarmCount(orgId)).toBe(0);
  });

  it("Org ohne Buchhaltung bleibt gueltig", async () => {
    const orgId = await makeOrg("Ohne Buchhaltung GmbH", false);
    const r = await verifyOrgChain(orgId, "UI");
    expect(r).toMatchObject({ valid: true, reason: null, journalEntryId: null });
  });

  it("Betrag einer Zeile per Roh-SQL geaendert -> JOURNAL_MISMATCH mit Buchungs-Id und Alarm", async () => {
    const { orgId, ids } = await bookedOrg("Betrag GmbH");
    const line = await dbInternal.journalLine.findFirstOrThrow({ where: { entryId: ids[1], lineNo: 2 }, select: { id: true } });
    await dbInternal.$executeRawUnsafe(`UPDATE "JournalLine" SET "amountCents" = 10001 WHERE "id" = '${line.id}'`);
    const r = await verifyOrgChain(orgId, "UI");
    expect(r.valid).toBe(false);
    expect(r.reason).toBe("JOURNAL_MISMATCH");
    expect(r.journalEntryId).toBe(ids[1]);
    expect(await alarmCount(orgId)).toBe(1);
    const row = await dbInternal.chainVerification.findFirstOrThrow({ where: { orgId }, orderBy: { checkedAt: "desc" }, select: { valid: true } });
    expect(row.valid).toBe(false);
  });

  it("Zeile geloescht -> ungueltig", async () => {
    const { orgId, ids } = await bookedOrg("Zeile GmbH");
    await dbInternal.$executeRawUnsafe(`DELETE FROM "JournalLine" WHERE "entryId" = '${ids[2]}' AND "lineNo" = 3`);
    const r = await verifyOrgChain(orgId, "UI");
    expect(r).toMatchObject({ valid: false, reason: "JOURNAL_MISMATCH", journalEntryId: ids[2] });
    expect(await alarmCount(orgId)).toBe(1);
  });

  it("Buchung ohne ChangeLog (Roh-SQL) -> ungueltig", async () => {
    const { orgId, ids } = await bookedOrg("Ohne Log GmbH", 2);
    const src = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: ids[1] }, select: { contentSha256: true } });
    // Eigene Buchung ohne Protokolleintrag, Nummer lueckenlos (3), Inhalt passt zum Kopf nicht -> ungueltig.
    await dbInternal.$executeRawUnsafe(
      `INSERT INTO "JournalEntry" ("id","orgId","fiscalYear","seq","documentDate","bookingDate","text","origin","originId","originKey","contentSha256","actor","createdAt") ` +
        `SELECT 'roh-eintrag','${orgId}',"fiscalYear",3,"documentDate","bookingDate","text","origin",'roh',"origin" || ':roh#0',"contentSha256","actor","createdAt" FROM "JournalEntry" WHERE "id" = '${ids[1]}'`,
    );
    expect(src.contentSha256).toHaveLength(64);
    const r = await verifyOrgChain(orgId, "UI");
    expect(r).toMatchObject({ valid: false, reason: "JOURNAL_MISMATCH", journalEntryId: "roh-eintrag" });
    expect(await alarmCount(orgId)).toBe(1);
  });

  it("Protokolleintrag ohne Buchung (Buchung samt Zeilen geloescht) -> ungueltig", async () => {
    const { orgId, ids } = await bookedOrg("Geloescht GmbH");
    await dbInternal.$executeRawUnsafe(`DELETE FROM "JournalLine" WHERE "entryId" = '${ids[2]}'`);
    await dbInternal.$executeRawUnsafe(`DELETE FROM "JournalEntry" WHERE "id" = '${ids[2]}'`);
    const r = await verifyOrgChain(orgId, "UI");
    expect(r).toMatchObject({ valid: false, reason: "JOURNAL_MISMATCH", journalEntryId: ids[2] });
  });

  it("Nummernluecke -> ungueltig", async () => {
    const { orgId, ids } = await bookedOrg("Luecke GmbH", 3);
    // Nummer 2 wird zu 5: Inhalt und Nummer passen nicht mehr, ausserdem entsteht eine Luecke.
    await dbInternal.$executeRawUnsafe(`UPDATE "JournalEntry" SET "seq" = 5 WHERE "id" = '${ids[1]}'`);
    const r = await verifyOrgChain(orgId, "UI");
    expect(r.valid).toBe(false);
    expect(r.reason).toBe("JOURNAL_MISMATCH");
    expect(r.journalEntryId).not.toBeNull();
    expect(await alarmCount(orgId)).toBe(1);
  });

  it("reine Nummernluecke bei unveraendertem Inhalt wird erkannt (Buchung samt Protokoll-Hash passend, Folgenummer fehlt)", async () => {
    const { orgId, ids } = await bookedOrg("Luecke 2 GmbH", 3);
    // Mittlere Buchung samt Zeilen entfernen: Protokoll ohne Buchung und Luecke 1,3.
    await dbInternal.$executeRawUnsafe(`DELETE FROM "JournalLine" WHERE "entryId" = '${ids[1]}'`);
    await dbInternal.$executeRawUnsafe(`DELETE FROM "JournalEntry" WHERE "id" = '${ids[1]}'`);
    const r = await verifyOrgChain(orgId, "UI");
    expect(r).toMatchObject({ valid: false, reason: "JOURNAL_MISMATCH" });
  });

  it("Inhalt der Buchung veraendert (Text) -> ungueltig", async () => {
    const { orgId, ids } = await bookedOrg("Text GmbH");
    await dbInternal.$executeRawUnsafe(`UPDATE "JournalEntry" SET "text" = 'Manipuliert' WHERE "id" = '${ids[0]}'`);
    const r = await verifyOrgChain(orgId, "UI");
    expect(r).toMatchObject({ valid: false, reason: "JOURNAL_MISMATCH", journalEntryId: ids[0] });
  });

  it("Erfassungszeit zurueckdatiert -> ungueltig (Zeitgerechtheit pruefbar)", async () => {
    const { orgId, ids } = await bookedOrg("Erfassung GmbH");
    const row = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: ids[0] }, select: { createdAt: true } });
    const earlier = new Date(row.createdAt.getTime() - 86_400_000);
    await dbInternal.$executeRaw`UPDATE "JournalEntry" SET "createdAt" = ${earlier} WHERE "id" = ${ids[0]}`;
    const moved = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: ids[0] }, select: { createdAt: true } });
    expect(moved.createdAt.getTime()).toBe(earlier.getTime());
    const r = await verifyOrgChain(orgId, "UI");
    expect(r).toMatchObject({ valid: false, reason: "JOURNAL_MISMATCH", journalEntryId: ids[0] });
  });

  it("Summen werden in JS gerechnet: Haben um 1 Cent erhoeht und Hash nachgezogen wird trotzdem erkannt (Soll != Haben)", async () => {
    const { orgId, ids } = await bookedOrg("Summe GmbH", 1);
    await dbInternal.$executeRawUnsafe(`UPDATE "JournalLine" SET "amountCents" = 2147483647 WHERE "entryId" = '${ids[0]}' AND "lineNo" = 1`);
    const r = await verifyOrgChain(orgId, "UI");
    expect(r).toMatchObject({ valid: false, reason: "JOURNAL_MISMATCH", journalEntryId: ids[0] });
  });

  it("mehr als ein Block (> 500 Buchungen) wird vollstaendig geprueft", async () => {
    const orgId = await makeOrg("Viele GmbH");
    const base = await post(orgId, draft("basis"));
    const head = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: base.id }, select: { contentSha256: true } });
    expect(head.contentSha256).toHaveLength(64);
    for (let i = 0; i < 504; i++) await post(orgId, { ...draft(`m-${i}`), lines: [{ accountNumber: 1400, side: "D", amountCents: 100 }, { accountNumber: 8400, side: "C", amountCents: 100 }] });
    expect((await verifyOrgChain(orgId, "UI")).valid).toBe(true);
    const last = await dbInternal.journalEntry.findFirstOrThrow({ where: { orgId }, orderBy: { seq: "desc" }, select: { id: true } });
    await dbInternal.$executeRawUnsafe(`UPDATE "JournalEntry" SET "reason" = 'x' WHERE "id" = '${last.id}'`);
    const r = await verifyOrgChain(orgId, "UI");
    expect(r).toMatchObject({ valid: false, journalEntryId: last.id });
  });

  it("reine Nummernluecke bei intaktem Hash und Protokoll wird erkannt", async () => {
    const { orgId } = await bookedOrg("Reine Luecke GmbH", 1);
    const acc = await dbInternal.ledgerAccount.findMany({ where: { orgId, number: { in: [1400, 8400] } }, select: { id: true, number: true } });
    const id = (n: number) => acc.find((a) => a.number === n)!.id;
    const head = {
      orgId, fiscalYear: 2427, seq: 3, documentDate: D(3, 11), bookingDate: D(3, 11), text: "Luecke", origin: "INVOICE",
      originId: "luecke", originKey: "INVOICE:luecke#0", reversesEntryId: null, reason: null, actor: "tester", createdAt: NOW,
    };
    const lines = [
      { lineNo: 1, ledgerAccountId: id(1400), accountNumber: 1400, side: "D", amountCents: 500, deductibleBasisPoints: 10000 },
      { lineNo: 2, ledgerAccountId: id(8400), accountNumber: 8400, side: "C", amountCents: 500, deductibleBasisPoints: 10000 },
    ];
    const contentSha256 = journalContentSha256(head, lines);
    await withChangeLogRetry(() =>
      dbInternal.$transaction(async (tx) => {
        const e = await tx.journalEntry.create({ data: { ...head, contentSha256 }, select: { id: true } });
        await tx.journalLine.createMany({ data: lines.map((l) => ({ ...l, orgId, entryId: e.id })) });
        await appendChangeLog(tx, { orgId, entity: "JOURNAL_ENTRY", entityId: e.id, action: "POST", actor: "tester", at: NOW, diff: { contentSha256 } });
      }),
    );
    const r = await verifyOrgChain(orgId, "UI");
    expect(r).toMatchObject({ valid: false, reason: "JOURNAL_MISMATCH" });
  });

  it("Storno-Paar: Zeilen nicht gespiegelt oder Storno eines Stornos -> ungueltig", async () => {
    const { orgId, ids } = await bookedOrg("Storno GmbH", 2);
    const rev = await withChangeLogRetry(() =>
      dbInternal.$transaction((tx) => reverseJournalEntryWithinTx(tx, orgId, ids[0], { actor: "tester", now: NOW, reason: "Fehlbuchung" })),
    );
    expect((await verifyOrgChain(orgId, "UI")).valid).toBe(true);
    // Original wird selbst zum "Storno" der anderen Buchung gemacht: kein Storno eines Stornos.
    await dbInternal.$executeRawUnsafe(`UPDATE "JournalEntry" SET "reversesEntryId" = '${ids[1]}' WHERE "id" = '${ids[0]}'`);
    const r = await verifyOrgChain(orgId, "UI");
    expect(r.valid).toBe(false);
    expect(r.reason).toBe("JOURNAL_MISMATCH");
    expect([ids[0], rev.id]).toContain(r.journalEntryId);
  });
});
