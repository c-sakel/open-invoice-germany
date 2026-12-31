/** Rechnungen ohne Umsatzsteuer im Schema REGULAR: Frage statt Kontonummer, danach buchen Rechnung und Zahlung von selbst. */
import { describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { answerZeroRateQuestion, openZeroRateQuestions } from "@/domain/accounting/zero-rate";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { entriesFor, invoiceInput, mkPostingOrg, pay, taskFor, type PostingTestOrg } from "../helpers/posting-fixtures";

const YEAR = 2431;
const NOW = new Date(`${YEAR}-06-15T10:00:00.000Z`);

async function zeroInvoice(o: PostingTestOrg, category: "G" | "AE", day: string): Promise<string> {
  const issue = new Date(`${YEAR}-${day}T10:00:00.000Z`);
  const input = invoiceInput(o, issue, { taxRate: 0 });
  const draft = await createDraftInvoice(o.orgId, { ...input, lines: input.lines.map((l) => ({ ...l, taxCategory: category })) }, { now: issue });
  // Wie aus der Schnittstelle: Regelbesteuerung, Kategorie je Position. Die Pflichtangaben prüft ein anderer Test.
  const fin = await finalizeInvoice(draft.id, { now: issue, actor: "tester" });
  return fin.id;
}

describe("Rechnungen ohne Umsatzsteuer", () => {
  it.each([
    ["G", "SERVICE", 8338, "45"],
    ["G", "GOODS", 8120, "43"],
    ["AE", "SERVICE", 8336, "21"],
  ] as const)("%s, Antwort %s: Konto %i, Kennzahl %s", async (category, choice, account, kz) => {
    const o = await mkPostingOrg({ year: YEAR, enabled: true, name: `Ohne Steuer ${category} ${choice}` });
    await dbInternal.customer.update({ where: { id: o.customerId }, data: category === "G" ? { countryCode: "CH" } : { countryCode: "FR", vatId: "FR40303265045" } });
    expect(await openZeroRateQuestions(o.orgId)).toEqual([]);
    const id = await zeroInvoice(o, category, "03-04");
    await pay(o, id, 10000, new Date(`${YEAR}-03-10T10:00:00.000Z`));
    await runPostingTasks({ orgId: o.orgId, now: NOW });
    expect(await taskFor(o.orgId, "INVOICE", id)).toMatchObject({ status: "BLOCKED", reasonCode: "MISSING_MAPPING" });
    expect(await openZeroRateQuestions(o.orgId)).toEqual([{ category, count: 1 }]);

    expect(await answerZeroRateQuestion(o.orgId, category, choice, "tester")).toEqual({ account, released: 1 });
    expect(await openZeroRateQuestions(o.orgId)).toEqual([]);
    await runPostingTasks({ orgId: o.orgId, now: NOW });
    const [entry] = await entriesFor(o.orgId, "INVOICE", id);
    expect(entry?.lines).toContainEqual(expect.objectContaining({ accountNumber: account, side: "C", amountCents: 10000, vatKz: kz, vatBaseCents: 10000 }));
    const payment = await dbInternal.payment.findFirstOrThrow({ where: { invoiceId: id }, select: { id: true } });
    expect(await taskFor(o.orgId, "PAYMENT", payment.id)).toMatchObject({ status: "POSTED" });

    // Eine bestehende Zuordnung wird nie überschrieben.
    await expect(answerZeroRateQuestion(o.orgId, category, choice, "tester")).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("lehnt Antworten ab, die nicht zum Steuerfall gehören", async () => {
    const o = await mkPostingOrg({ year: YEAR, enabled: true, name: "Ohne Steuer falsch" });
    await expect(answerZeroRateQuestion(o.orgId, "G", "DOMESTIC", "tester")).rejects.toMatchObject({ code: "VALIDATION" });
  });
});
