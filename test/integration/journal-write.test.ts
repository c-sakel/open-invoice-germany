/**
 * Journal-Dienst: Schreiben, lueckenlose Nummer, Herkunftsschluessel, Storno, ChangeLog-Kette, Rollback, Lesen. Testjahr 2423.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal, prisma } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { verifyChain } from "@/domain/changelog";
import { AccountingError, JournalImmutableError } from "@/domain/accounting/errors";
import type { JournalEntryDraft } from "@/domain/accounting/journal/draft";
import { journalContentSha256 } from "@/domain/accounting/journal/content";
import { assertBookableWithinTx } from "@/domain/accounting/journal/bookable";
import { reverseJournalEntryWithinTx, writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { accountBalance, getJournalEntry, listJournalEntries } from "@/domain/accounting/journal/read";

const NOW = new Date("2423-06-01T08:00:00.000Z");
const START = berlinMidnight(2423, 1, 1);
const D = (m: number, d: number, y = 2423) => berlinMidnight(y, m, d);

async function makeOrg(name: string, opts: { settings?: boolean; years?: number[] } = {}): Promise<string> {
  const orgId = (
    await dbInternal.organization.create({
      data: { legalName: name, addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" },
      select: { id: true },
    })
  ).id;
  if (opts.settings !== false) {
    await dbInternal.accountingSettings.create({ data: { orgId, chart: "SKR03", bookkeepingStart: START }, select: { id: true } });
  }
  for (const year of opts.years ?? [2423, 2424]) {
    await dbInternal.fiscalYear.create({ data: { orgId, year, taxation: "SOLL", completeness: "COMPLETE" }, select: { id: true } });
  }
  await dbInternal.ledgerAccount.createMany({
    data: [
      { orgId, number: 1200, name: "Bank", kind: "MONEY", euerKey: "NEUTRAL_GELD" },
      { orgId, number: 1400, name: "Forderungen", kind: "ASSET" },
      { orgId, number: 8400, name: "Erlöse 19 %", kind: "REVENUE", euerKey: "BE_UMSATZ_STPFL" },
      { orgId, number: 1776, name: "Umsatzsteuer 19 %", kind: "TAX", euerKey: "BE_UST_VEREINNAHMT" },
      { orgId, number: 4999, name: "Alt", kind: "EXPENSE", archived: true },
    ],
  });
  return orgId;
}

function invoiceDraft(originId: string, over: Partial<JournalEntryDraft> = {}): JournalEntryDraft {
  return {
    origin: "INVOICE",
    originId,
    documentDate: D(3, 10),
    bookingDate: D(3, 10),
    text: `Rechnung ${originId}`,
    lines: [
      { accountNumber: 1400, side: "D", amountCents: 11900, customerId: "kd-1" },
      { accountNumber: 8400, side: "C", amountCents: 10000, taxCode: "UST19" },
      { accountNumber: 1776, side: "C", amountCents: 1900, taxCode: "UST19", vatKz: "81", vatBaseCents: 10000 },
    ],
    ...over,
  };
}

function post(orgId: string, draft: JournalEntryDraft) {
  return withChangeLogRetry(() => dbInternal.$transaction((tx) => writeJournalEntryWithinTx(tx, orgId, draft, { actor: "tester", now: NOW })));
}

function reverse(orgId: string, entryId: string) {
  return withChangeLogRetry(() =>
    dbInternal.$transaction((tx) => reverseJournalEntryWithinTx(tx, orgId, entryId, { actor: "tester", now: NOW, reason: "Fehlbuchung" })),
  );
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof AccountingError ? e.code : `OTHER:${String(e)}`;
  }
  return "OK";
}

let orgId = "";

beforeAll(async () => {
  orgId = await makeOrg("Journal GmbH");
});

describe("writeJournalEntryWithinTx", () => {
  it("legt Kopf, Zeilen (lineNo ab 1) und Snapshots an", async () => {
    const res = await post(orgId, invoiceDraft("inv-a"));
    const entry = await dbInternal.journalEntry.findUniqueOrThrow({
      where: { id: res.id },
      select: { fiscalYear: true, seq: true, originKey: true, origin: true, originId: true, actor: true, contentSha256: true, lines: { orderBy: { lineNo: "asc" }, select: { lineNo: true, accountNumber: true, euerKey: true, side: true, amountCents: true, ledgerAccountId: true, customerId: true, deductibleBasisPoints: true, orgId: true } } },
    });
    expect(entry.fiscalYear).toBe(2423);
    expect(entry.originKey).toBe("INVOICE:inv-a#0");
    expect(entry.actor).toBe("tester");
    expect(entry.contentSha256).toBe(res.contentSha256);
    expect(entry.lines.map((l) => l.lineNo)).toEqual([1, 2, 3]);
    expect(entry.lines.map((l) => l.accountNumber)).toEqual([1400, 8400, 1776]);
    expect(entry.lines.map((l) => l.euerKey)).toEqual([null, "BE_UMSATZ_STPFL", "BE_UST_VEREINNAHMT"]);
    expect(entry.lines[0].customerId).toBe("kd-1");
    expect(entry.lines.every((l) => l.orgId === orgId && l.deductibleBasisPoints === 10000)).toBe(true);
    const acc = await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId, number: 8400 }, select: { id: true } });
    expect(entry.lines[1].ledgerAccountId).toBe(acc.id);
  });

  it("unbekanntes und archiviertes Konto", async () => {
    const unknown = invoiceDraft("inv-u", { lines: [{ accountNumber: 1400, side: "D", amountCents: 100 }, { accountNumber: 7777, side: "C", amountCents: 100 }] });
    expect(await code(post(orgId, unknown))).toBe("ACCOUNT_UNKNOWN");
    const archived = invoiceDraft("inv-ar", { lines: [{ accountNumber: 4999, side: "D", amountCents: 100 }, { accountNumber: 1200, side: "C", amountCents: 100 }] });
    expect(await code(post(orgId, archived))).toBe("ACCOUNT_ARCHIVED");
  });

  it("Konto einer anderen Firma gilt als unbekannt", async () => {
    const other = await makeOrg("Fremd GmbH");
    await dbInternal.ledgerAccount.create({ data: { orgId: other, number: 7000, name: "Nur fremd", kind: "EXPENSE" }, select: { id: true } });
    const d = invoiceDraft("inv-f", { lines: [{ accountNumber: 7000, side: "D", amountCents: 100 }, { accountNumber: 1200, side: "C", amountCents: 100 }] });
    expect(await code(post(orgId, d))).toBe("ACCOUNT_UNKNOWN");
  });

  it("vor Buchfuehrungsbeginn -> BEFORE_START, ohne Geschaeftsjahr -> FISCAL_YEAR_MISSING, ohne Einrichtung -> NOT_SET_UP", async () => {
    expect(await code(post(orgId, invoiceDraft("inv-b", { bookingDate: D(12, 31, 2422), documentDate: D(12, 31, 2422) })))).toBe("BEFORE_START");
    expect(await code(post(orgId, invoiceDraft("inv-y", { bookingDate: D(1, 2, 2425), documentDate: D(1, 2, 2425) })))).toBe("FISCAL_YEAR_MISSING");
    const bare = await makeOrg("Ohne Einrichtung GmbH", { settings: false });
    expect(await code(post(bare, invoiceDraft("inv-n")))).toBe("NOT_SET_UP");
  });

  it("Pruefung des Entwurfs greift vor dem Schreiben (UNBALANCED, TOO_FEW_LINES, AMOUNT_INVALID)", async () => {
    expect(await code(post(orgId, invoiceDraft("inv-x1", { lines: [{ accountNumber: 1400, side: "D", amountCents: 100 }, { accountNumber: 8400, side: "C", amountCents: 99 }] })))).toBe("UNBALANCED");
    expect(await code(post(orgId, invoiceDraft("inv-x2", { lines: [{ accountNumber: 1400, side: "D", amountCents: 100 }] })))).toBe("TOO_FEW_LINES");
    expect(await code(post(orgId, invoiceDraft("inv-x3", { lines: [{ accountNumber: 1400, side: "D", amountCents: 0 }, { accountNumber: 8400, side: "C", amountCents: 0 }] })))).toBe("AMOUNT_INVALID");
  });

  it("Nummern 1..n lueckenlos je Jahr, neues Jahr beginnt bei 1", async () => {
    const o = await makeOrg("Nummern GmbH");
    const seqs2423: number[] = [];
    for (let i = 0; i < 4; i++) seqs2423.push((await post(o, invoiceDraft(`n-${i}`))).seq);
    // Fehlversuch dazwischen verbraucht keine Nummer
    expect(await code(post(o, invoiceDraft("n-bad", { lines: [{ accountNumber: 7777, side: "D", amountCents: 1 }, { accountNumber: 1200, side: "C", amountCents: 1 }] })))).toBe("ACCOUNT_UNKNOWN");
    seqs2423.push((await post(o, invoiceDraft("n-4"))).seq);
    expect(seqs2423).toEqual([1, 2, 3, 4, 5]);
    const next = await post(o, invoiceDraft("n-2424", { bookingDate: D(1, 1, 2424), documentDate: D(12, 30, 2423) }));
    expect(next).toMatchObject({ fiscalYear: 2424, seq: 1 });
    expect((await post(o, invoiceDraft("n-2423-late"))).seq).toBe(6);
    expect((await post(o, invoiceDraft("n-2424-b", { bookingDate: D(2, 1, 2424), documentDate: D(2, 1, 2424) }))).seq).toBe(2);
  });

  it("gleiche Herkunft zweimal -> DUPLICATE_ORIGIN; MANUAL ohne Id: gleiche Begruendung kollidiert nie, Idempotenz-Id greift", async () => {
    await post(orgId, invoiceDraft("inv-dup"));
    expect(await code(post(orgId, invoiceDraft("inv-dup")))).toBe("DUPLICATE_ORIGIN");
    const manual: JournalEntryDraft = {
      origin: "MANUAL",
      reason: "Privatentnahme bar",
      documentDate: D(4, 1),
      bookingDate: D(4, 1),
      text: "Handbuchung",
      lines: [{ accountNumber: 1200, side: "D", amountCents: 500 }, { accountNumber: 1400, side: "C", amountCents: 500 }],
    };
    const first = await post(orgId, manual);
    const second = await post(orgId, manual);
    expect(first.originKey).toMatch(/^MANUAL:[0-9a-f-]{36}$/);
    expect(second.originKey).toMatch(/^MANUAL:[0-9a-f-]{36}$/);
    expect(second.originKey).not.toBe(first.originKey);

    const keyed = { ...manual, idempotencyKey: "4f3a2b1c-0d9e-4c8b-a7f6-e5d4c3b2a190" };
    const once = await post(orgId, keyed);
    expect(once.originKey).toBe("MANUAL:4f3a2b1c-0d9e-4c8b-a7f6-e5d4c3b2a190");
    expect(await code(post(orgId, keyed))).toBe("DUPLICATE_ORIGIN");
    expect(await dbInternal.journalEntry.count({ where: { orgId, originKey: once.originKey } })).toBe(1);
  });

  it("Ausgleich eines offenen Postens nur mit Buchung derselben Firma", async () => {
    const inv = await post(orgId, invoiceDraft("inv-s"));
    const pay = await post(orgId, {
      origin: "PAYMENT",
      originId: "pay-s",
      documentDate: D(3, 20),
      bookingDate: D(3, 20),
      text: "Zahlung",
      lines: [{ accountNumber: 1200, side: "D", amountCents: 11900 }, { accountNumber: 1400, side: "C", amountCents: 11900, settlesEntryId: inv.id }],
    });
    const line = await dbInternal.journalLine.findFirstOrThrow({ where: { entryId: pay.id, lineNo: 2 }, select: { settlesEntryId: true } });
    expect(line.settlesEntryId).toBe(inv.id);
    const other = await makeOrg("Ausgleich Fremd GmbH");
    const foreign = await post(other, invoiceDraft("inv-fremd"));
    expect(
      await code(
        post(orgId, {
          origin: "PAYMENT",
          originId: "pay-f",
          documentDate: D(3, 20),
          bookingDate: D(3, 20),
          text: "Zahlung",
          lines: [{ accountNumber: 1200, side: "D", amountCents: 100 }, { accountNumber: 1400, side: "C", amountCents: 100, settlesEntryId: foreign.id }],
        }),
      ),
    ).toBe("VALIDATION");
  });

  it("geschuetzter Client kann nicht ins Journal schreiben", async () => {
    await expect(prisma.$transaction((tx) => writeJournalEntryWithinTx(tx as unknown as Prisma.TransactionClient, orgId, invoiceDraft("inv-p"), { actor: "tester", now: NOW }))).rejects.toBeInstanceOf(JournalImmutableError);
    expect(await dbInternal.journalEntry.count({ where: { orgId, originId: "inv-p" } })).toBe(0);
  });

  it("Rollback bei Fehler hinterlaesst weder Kopf noch Zeilen noch Nummer noch ChangeLog", async () => {
    const o = await makeOrg("Rollback GmbH");
    await post(o, invoiceDraft("r-1"));
    const before = {
      entries: await dbInternal.journalEntry.count({ where: { orgId: o } }),
      lines: await dbInternal.journalLine.count({ where: { orgId: o } }),
      logs: await dbInternal.changeLog.count({ where: { orgId: o } }),
    };
    await expect(
      dbInternal.$transaction(async (tx) => {
        await writeJournalEntryWithinTx(tx, o, invoiceDraft("r-2"), { actor: "tester", now: NOW });
        throw new Error("Abbruch nach dem Schreiben");
      }),
    ).rejects.toThrow("Abbruch nach dem Schreiben");
    expect({
      entries: await dbInternal.journalEntry.count({ where: { orgId: o } }),
      lines: await dbInternal.journalLine.count({ where: { orgId: o } }),
      logs: await dbInternal.changeLog.count({ where: { orgId: o } }),
    }).toEqual(before);
    expect((await post(o, invoiceDraft("r-2"))).seq).toBe(2);
  });
});

describe("reverseJournalEntryWithinTx", () => {
  it("Generalumkehr: Seiten getauscht, gleiche Konten und Snapshots, Bemessungsgrundlage negiert, gleiche Daten", async () => {
    const orig = await post(orgId, invoiceDraft("inv-r"));
    const rev = await reverse(orgId, orig.id);
    const [o, r] = await Promise.all(
      [orig.id, rev.id].map((id) =>
        dbInternal.journalEntry.findUniqueOrThrow({
          where: { id },
          select: {
            documentDate: true, bookingDate: true, origin: true, originId: true, originKey: true, reversesEntryId: true, reason: true, fiscalYear: true,
            lines: { orderBy: { lineNo: "asc" }, select: { lineNo: true, side: true, amountCents: true, ledgerAccountId: true, accountNumber: true, euerKey: true, taxCode: true, vatKz: true, vatBaseCents: true, customerId: true, settlesEntryId: true } },
          },
        }),
      ),
    );
    expect(r.reversesEntryId).toBe(orig.id);
    expect(r.originKey).toBe(`REV:${orig.id}`);
    expect(r.reason).toBe("Fehlbuchung");
    expect(r.documentDate.getTime()).toBe(o.documentDate.getTime());
    expect(r.bookingDate.getTime()).toBe(o.bookingDate.getTime());
    expect(r.fiscalYear).toBe(o.fiscalYear);
    expect(r.lines).toHaveLength(o.lines.length);
    r.lines.forEach((l, i) => {
      const src = o.lines[i];
      expect(l.side).toBe(src.side === "D" ? "C" : "D");
      expect(l).toMatchObject({ amountCents: src.amountCents, ledgerAccountId: src.ledgerAccountId, accountNumber: src.accountNumber, euerKey: src.euerKey, taxCode: src.taxCode, vatKz: src.vatKz, customerId: src.customerId });
    });
    expect(r.lines[2].vatBaseCents).toBe(-10000);
    expect(r.lines[0].vatBaseCents).toBeNull();
    const sum = (side: string) => r.lines.filter((l) => l.side === side).reduce((a, l) => a + l.amountCents, 0);
    expect(sum("D")).toBe(sum("C"));
    expect(sum("D")).toBe(11900);

    // Danach neue Buchung derselben Herkunft erlaubt (#1)
    const again = await post(orgId, invoiceDraft("inv-r"));
    expect(again.originKey).toBe("INVOICE:inv-r#1");
    expect(await code(post(orgId, invoiceDraft("inv-r")))).toBe("DUPLICATE_ORIGIN");
    // auch die zweite Generation laesst sich stornieren und neu buchen (#2)
    await reverse(orgId, again.id);
    expect((await post(orgId, invoiceDraft("inv-r"))).originKey).toBe("INVOICE:inv-r#2");
  });

  it("Storno eines Stornos und zweites Storno werden abgelehnt; fremde/unbekannte Buchung ebenso", async () => {
    const orig = await post(orgId, invoiceDraft("inv-rr"));
    const rev = await reverse(orgId, orig.id);
    expect(await code(reverse(orgId, rev.id))).toBe("REVERSAL_OF_REVERSAL");
    expect(await code(reverse(orgId, orig.id))).toBe("ALREADY_REVERSED");
    expect(await code(reverse(orgId, "gibt-es-nicht"))).toBe("VALIDATION");
    const other = await makeOrg("Storno Fremd GmbH");
    expect(await code(reverse(other, orig.id))).toBe("VALIDATION");
  });

  it("Storno-Text wird ohne zerschnittenes Surrogatpaar gekuerzt", async () => {
    const smile = "\u{1F600}";
    const orig = await post(orgId, invoiceDraft("inv-emo", { text: `${"x".repeat(170)}${smile.repeat(15)}` }));
    const rev = await reverse(orgId, orig.id);
    const row = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: rev.id }, select: { text: true } });
    expect(row.text.startsWith("Storno Nr. ")).toBe(true);
    expect(row.text.length).toBeLessThanOrEqual(200);
    expect(() => encodeURIComponent(row.text)).not.toThrow();
  });

  it("Buchbarkeit liefert das effektive Buchungsdatum und Geschaeftsjahr", async () => {
    const res = await dbInternal.$transaction((tx) => assertBookableWithinTx(tx, orgId, D(5, 2), "REVERSE"));
    expect(res.fiscalYear).toBe(2423);
    expect(res.bookingDate.getTime()).toBe(D(5, 2).getTime());
  });

  it("Storno ohne Begruendung abgelehnt", async () => {
    const orig = await post(orgId, invoiceDraft("inv-rg"));
    expect(
      await code(dbInternal.$transaction((tx) => reverseJournalEntryWithinTx(tx, orgId, orig.id, { actor: "tester", now: NOW, reason: "  " }))),
    ).toBe("VALIDATION");
  });
});

describe("ChangeLog-Kette", () => {
  it("je Buchung ein Eintrag mit passendem contentSha256, Kette gueltig", async () => {
    const o = await makeOrg("Kette GmbH");
    const a = await post(o, invoiceDraft("k-1"));
    const b = await reverse(o, a.id);
    const c = await post(o, invoiceDraft("k-1"));

    const entries = await dbInternal.journalEntry.findMany({
      where: { orgId: o },
      select: {
        id: true, orgId: true, fiscalYear: true, seq: true, documentDate: true, bookingDate: true, text: true, origin: true, originId: true, originKey: true,
        reversesEntryId: true, reason: true, actor: true, createdAt: true, contentSha256: true,
        lines: { select: { lineNo: true, ledgerAccountId: true, accountNumber: true, side: true, amountCents: true, taxCode: true, vatKz: true, vatBaseCents: true, categoryKey: true, euerKey: true, deductibleBasisPoints: true, settlesEntryId: true, customerId: true, text: true } },
      },
    });
    expect(entries.map((e) => e.id).sort()).toEqual([a.id, b.id, c.id].sort());
    const logs = await dbInternal.changeLog.findMany({ where: { orgId: o }, orderBy: { id: "asc" }, select: { entity: true, entityId: true, action: true, actor: true, at: true, diffJson: true, prevHash: true, hash: true } });
    expect(logs.map((l) => [l.entityId, l.action])).toEqual([
      [a.id, "POST"],
      [b.id, "REVERSE"],
      [c.id, "POST"],
    ]);
    for (const e of entries) {
      expect(journalContentSha256(e, e.lines)).toBe(e.contentSha256);
      const log = logs.find((l) => l.entityId === e.id);
      expect(log?.entity).toBe("JOURNAL_ENTRY");
      const diff = JSON.parse(log?.diffJson ?? "{}") as Record<string, unknown>;
      expect(diff).toMatchObject({ seq: e.seq, fiscalYear: e.fiscalYear, origin: e.origin, originId: e.originId, contentSha256: e.contentSha256, totalCents: 11900 });
    }
    const chain = logs.map((l) => ({
      prevHash: l.prevHash,
      hash: l.hash,
      payload: { entity: l.entity, entityId: l.entityId, action: l.action, actor: l.actor, at: l.at.toISOString(), diff: JSON.parse(l.diffJson) as unknown },
    }));
    expect(verifyChain(chain)).toEqual({ valid: true, brokenIndex: null });
  });
});

describe("Lesen", () => {
  it("listJournalEntries filtert nach Jahr/Monat/Herkunft und blaettert per Cursor", async () => {
    const o = await makeOrg("Liste GmbH");
    for (let i = 1; i <= 5; i++) await post(o, invoiceDraft(`l-${i}`, { bookingDate: D(i, 5), documentDate: D(i, 5) }));
    await post(o, invoiceDraft("l-2424", { bookingDate: D(1, 5, 2424), documentDate: D(1, 5, 2424) }));

    const all2423 = await listJournalEntries(o, { year: 2423 });
    expect(all2423.items.map((e) => e.seq)).toEqual([5, 4, 3, 2, 1]);
    expect(all2423.items[0].lines.map((l) => l.lineNo)).toEqual([1, 2, 3]);
    expect(all2423.items[0].totalCents).toBe(11900);

    const page1 = await listJournalEntries(o, { year: 2423, limit: 2 });
    expect(page1.items.map((e) => e.seq)).toEqual([5, 4]);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await listJournalEntries(o, { year: 2423, limit: 2, cursor: page1.nextCursor ?? undefined });
    expect(page2.items.map((e) => e.seq)).toEqual([3, 2]);
    const page3 = await listJournalEntries(o, { year: 2423, limit: 2, cursor: page2.nextCursor ?? undefined });
    expect(page3.items.map((e) => e.seq)).toEqual([1]);
    expect(page3.nextCursor).toBeNull();

    expect((await listJournalEntries(o, { year: 2423, month: 3 })).items.map((e) => e.originId)).toEqual(["l-3"]);
    expect((await listJournalEntries(o, { origin: "PAYMENT" })).items).toEqual([]);
    expect((await listJournalEntries(o, {})).items).toHaveLength(6);
    expect((await listJournalEntries(orgId, { year: 2424 })).items.some((e) => e.originId === "l-2424")).toBe(false);
  });

  it("getJournalEntry nur innerhalb der Firma, mit Zeilen und Storno-Verweis", async () => {
    const o = await makeOrg("Einzel GmbH");
    const a = await post(o, invoiceDraft("g-1"));
    const rev = await reverse(o, a.id);
    const got = await getJournalEntry(o, a.id);
    expect(got?.seq).toBe(1);
    expect(got?.reversedById).toBe(rev.id);
    expect(got?.lines.map((l) => l.side)).toEqual(["D", "C", "C"]);
    expect((await getJournalEntry(o, rev.id))?.reversesEntryId).toBe(a.id);
    expect(await getJournalEntry(orgId, a.id)).toBeNull();
  });

  it("accountBalance summiert Soll und Haben je Konto", async () => {
    const o = await makeOrg("Saldo GmbH");
    const a = await post(o, invoiceDraft("b-1"));
    await post(o, invoiceDraft("b-2"));
    await reverse(o, a.id);
    await post(o, invoiceDraft("b-3", { bookingDate: D(1, 5, 2424), documentDate: D(1, 5, 2424) }));
    expect(await accountBalance(o, 1400, { year: 2423 })).toEqual({ accountNumber: 1400, debitCents: 23800, creditCents: 11900, balanceCents: 11900 });
    expect(await accountBalance(o, 8400)).toEqual({ accountNumber: 8400, debitCents: 10000, creditCents: 30000, balanceCents: -20000 });
    expect(await accountBalance(o, 1200)).toEqual({ accountNumber: 1200, debitCents: 0, creditCents: 0, balanceCents: 0 });
    expect(await accountBalance(o, 1400, { until: D(12, 31, 2423) })).toMatchObject({ balanceCents: 11900 });
  });
});

describe("Perioden und Storno-Datum", () => {
  const N = new Date("2423-04-10T08:00:00.000Z");
  const closeRow = (orgId: string, year: number, month: number) =>
    dbInternal.accountingPeriod.create({ data: { orgId, year, month, status: "CLOSED", closedAt: N, closedBy: "t" }, select: { id: true } });
  const rev = (orgId: string, id: string, now = N) =>
    withChangeLogRetry(() => dbInternal.$transaction((tx) => reverseJournalEntryWithinTx(tx, orgId, id, { actor: "tester", now, reason: "Fehlbuchung" })));

  it("neue Buchung in geschlossenem Monat -> PERIOD_CLOSED, Nachbarmonat bleibt buchbar", async () => {
    const o = await makeOrg("Periode Post");
    await closeRow(o, 2423, 3);
    expect(await code(post(o, invoiceDraft("p1", { documentDate: D(3, 31), bookingDate: D(3, 31) })))).toBe("PERIOD_CLOSED");
    expect(await code(post(o, invoiceDraft("p2", { documentDate: D(4, 1), bookingDate: D(4, 1) })))).toBe("OK");
    expect(await code(post(o, invoiceDraft("p3", { documentDate: D(2, 28), bookingDate: D(2, 28) })))).toBe("OK");
  });

  it("Storno aus geschlossenem Monat -> 1. des Folgemonats, uebernaechster bei zwei geschlossenen", async () => {
    const o = await makeOrg("Periode Storno");
    const a = await post(o, invoiceDraft("s1"));
    const b = await post(o, invoiceDraft("s2"));
    await closeRow(o, 2423, 3);
    const ra = await rev(o, a.id);
    const rowA = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: ra.id }, select: { bookingDate: true } });
    expect(rowA.bookingDate.getTime()).toBe(D(4, 1).getTime());
    await closeRow(o, 2423, 4);
    const rb = await rev(o, b.id);
    const rowB = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: rb.id }, select: { bookingDate: true } });
    expect(rowB.bookingDate.getTime()).toBe(D(5, 1).getTime());
  });

  it("Buchbarkeit meldet shifted nur bei Verschiebung", async () => {
    const o = await makeOrg("Periode Shift");
    await closeRow(o, 2423, 3);
    const moved = await dbInternal.$transaction((tx) => assertBookableWithinTx(tx, o, D(3, 10), "REVERSE", { now: N }));
    expect(moved).toMatchObject({ fiscalYear: 2423, shifted: true });
    expect(moved.bookingDate.getTime()).toBe(D(4, 1).getTime());
    const same = await dbInternal.$transaction((tx) => assertBookableWithinTx(tx, o, D(5, 2), "REVERSE", { now: N }));
    expect(same.shifted).toBe(false);
    expect(same.bookingDate.getTime()).toBe(D(5, 2).getTime());
  });

  it("kein offener Monat bis zum Monat nach dem laufenden -> NO_OPEN_PERIOD", async () => {
    const o = await makeOrg("Periode Keiner");
    const a = await post(o, invoiceDraft("n1"));
    for (const m of [3, 4, 5]) await closeRow(o, 2423, m); // jetzt = April, Grenze = Mai
    expect(await code(rev(o, a.id))).toBe("NO_OPEN_PERIOD");
  });

  it("Geschaeftsjahr des verschobenen Datums fehlt -> FISCAL_YEAR_MISSING", async () => {
    const o = await makeOrg("Periode Jahr", { years: [2423] });
    const a = await post(o, invoiceDraft("j1", { documentDate: D(12, 15), bookingDate: D(12, 15) }));
    await closeRow(o, 2423, 12);
    expect(await code(rev(o, a.id, new Date("2424-01-10T08:00:00.000Z")))).toBe("FISCAL_YEAR_MISSING");
  });
});
