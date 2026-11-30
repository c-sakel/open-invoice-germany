/**
 * Fixtures der Anlagen-Tests: Anlagenkauf über eine Bankzuordnung (Kandidatenzeile), AfA eines Jahres buchen (Ersatz für den
 * Jahreslauf, gleiche Buchungsregel und Ereignisschlüssel), Geschäftsjahr nachtragen. Fiktive Daten, kein Netz.
 */
import { randomUUID } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { assignBankTransaction } from "@/domain/accounting/bank/assign";
import { writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { assetDay, depreciationEventKey, planDepreciation } from "@/domain/accounting/posting/asset";
import { asGroup, asMethod, loadAssetLedgerWithinTx } from "@/domain/accounting/asset/read";
import { mkAccountingTx, type BankAccountingOrg } from "./bank-accounting";

/** Anlagenkauf per Bank (DBIT, Kategorie der Richtung ASSET); liefert Zuordnung, Buchung und die Soll-Zeile auf dem Anlagekonto. */
export async function buyAssetViaBank(o: BankAccountingOrg, opts: { day: string; grossCents: number; categoryKey?: string; now: Date }) {
  const txId = await mkAccountingTx(o, { amountCents: opts.grossCents, day: opts.day, direction: "DBIT" });
  const r = await assignBankTransaction(
    o.orgId,
    txId,
    { expectedAllocatedCents: 0, idempotencyKey: `buy-${randomUUID()}`, assignments: [{ target: "CATEGORY", categoryKey: opts.categoryKey ?? "ANLAGE_BUEROEINRICHTUNG", amountCents: opts.grossCents }] },
    "tester",
    { now: opts.now, createdBy: "user" },
  );
  const a = r.assignments[0]!;
  const lines = await dbInternal.journalLine.findMany({
    where: { entryId: a.journalEntryId! },
    orderBy: { lineNo: "asc" },
    select: { id: true, accountNumber: true, side: true, amountCents: true, ledgerAccount: { select: { kind: true } } },
  });
  const assetLine = lines.find((l) => l.side === "D" && l.ledgerAccount.kind === "ASSET");
  if (!assetLine) throw new Error("Soll-Zeile auf Anlagekonto fehlt");
  return { txId, assignment: a, entryId: a.journalEntryId!, lines, assetLineId: assetLine.id };
}

/** Bucht die AfA eines Jahres wie der Jahreslauf (Ereignis DEPRECIATION + Journal D AfA / C Anlagekonto). */
export async function bookDepreciation(orgId: string, assetId: string, year: number, amountCents: number, now: Date, dayIso = `${year}-12-31`): Promise<{ eventId: string; entryId: string }> {
  return dbInternal.$transaction(async (tx) => {
    const asset = await tx.fixedAsset.findFirstOrThrow({ where: { id: assetId, orgId }, select: { number: true, method: true, group: true, ledgerAccount: { select: { number: true } } } });
    const settings = await tx.accountingSettings.findUniqueOrThrow({ where: { orgId }, select: { chart: true } });
    const accounts = await loadAssetLedgerWithinTx(tx, orgId);
    const eventId = randomUUID();
    const day = assetDay(dayIso);
    const draft = planDepreciation({
      asset: { number: asset.number, method: asMethod(asset.method), group: asGroup(asset.group), accountNumber: asset.ledgerAccount.number },
      eventId,
      year,
      amountCents,
      day,
      chart: settings.chart === "SKR04" ? "SKR04" : "SKR03",
      accounts,
    });
    const entry = await writeJournalEntryWithinTx(tx, orgId, draft, { actor: "test", now });
    const generation = await tx.assetEvent.count({ where: { orgId, assetId, kind: "DEPRECIATION", year } });
    await tx.assetEvent.create({
      data: { id: eventId, orgId, assetId, kind: "DEPRECIATION", year, eventDate: day, amountCents, journalEntryId: entry.id, eventKey: depreciationEventKey(assetId, year, generation), createdBy: "test" },
      select: { id: true },
    });
    return { eventId, entryId: entry.id };
  });
}

/** Geschäftsjahr nachtragen (Testabkürzung, ohne Einrichtungsdienst). */
export async function addFiscalYear(orgId: string, year: number): Promise<void> {
  await dbInternal.fiscalYear.create({ data: { orgId, year, taxation: "SOLL", completeness: "COMPLETE" }, select: { id: true } });
}

/** Ledger-Id eines Kontos der Firma. */
export async function accountId(orgId: string, number: number): Promise<string> {
  return (await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId, number }, select: { id: true } })).id;
}
