/** Journal-Seite: Filter-Parsing, PARTIAL-Warnkopf aus dem Status, Statuskarte. Testjahr 2433. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { dbInternal } from "@/lib/db";
import { listJournalEntries } from "@/domain/accounting/journal/read";
import { setupAccountingOrg } from "../helpers/accounting";

const state = vi.hoisted(() => ({ orgId: "" }));
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: state.orgId }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => null }));

const YEAR = 2433;
let partialOrg: string;
let completeOrg: string;

beforeAll(async () => {
  partialOrg = (await setupAccountingOrg({ year: YEAR, start: `${YEAR}-09-18`, name: "Journalseite Teil GmbH" })).orgId;
  completeOrg = (await setupAccountingOrg({ year: YEAR, name: "Journalseite Voll GmbH" })).orgId;
}, 60_000);

async function render(orgId: string, sp: Record<string, string>): Promise<string> {
  state.orgId = orgId;
  const { default: Page } = await import("@/app/buchhaltung/journal/page");
  return renderToStaticMarkup(await Page({ searchParams: Promise.resolve(sp) }));
}

describe("Journal-Seite", () => {
  it("zeigt Hinweis, Statuskarte und bei unvollständigem Jahr den Warnkopf", async () => {
    const html = await render(partialOrg, {});
    expect(html).toContain("Vorerfassung, verbindlich ist die Buchführung der Kanzlei");
    expect(html).toContain("Buchungsaufgaben");
    expect(html).toContain(`Das Jahr ${YEAR} ist unvollständig`);
  });

  it("vollständiges Jahr: kein Warnkopf", async () => {
    expect(await render(completeOrg, {})).not.toContain("ist unvollständig");
  });

  it("Jahresfilter auf anderes Jahr blendet den Warnkopf aus", async () => {
    expect(await render(partialOrg, { year: String(YEAR + 1) })).not.toContain(`Das Jahr ${YEAR} ist unvollständig`);
    expect(await render(partialOrg, { year: String(YEAR) })).toContain(`Das Jahr ${YEAR} ist unvollständig`);
  });

  it("Monat ohne Jahr und ungültige Werte: Hinweis, Seite bleibt ohne Fehler", async () => {
    expect(await render(completeOrg, { month: "3" })).toContain("Der Filter ist ungültig");
    expect(await render(completeOrg, { year: "abc" })).toContain("Der Filter ist ungültig");
    expect(await render(completeOrg, { origin: "NIX" })).toContain("Der Filter ist ungültig");
    expect(await render(completeOrg, { year: String(YEAR), month: "3" })).not.toContain("Der Filter ist ungültig");
  });

  it("Suche in Buchungs- und Zeilentext sowie nach Kontonummer; Filter und Suchtext stehen im Formular", async () => {
    const accounts = await dbInternal.ledgerAccount.findMany({ where: { orgId: completeOrg, number: { in: [4910, 4920, 1200] } }, select: { id: true, number: true } });
    const account = (n: number) => ({ ledgerAccountId: accounts.find((x) => x.number === n)!.id, accountNumber: n });
    const mk = (seq: number, text: string, accountNumber: number) =>
      dbInternal.journalEntry.create({
        data: {
          orgId: completeOrg, fiscalYear: YEAR, seq, documentDate: new Date(`${YEAR}-02-01`), bookingDate: new Date(`${YEAR}-02-01`), text, origin: "MANUAL",
          originKey: `suche-${seq}`, contentSha256: "0".repeat(64), actor: "tester",
          lines: { create: [
            { orgId: completeOrg, lineNo: 1, ...account(accountNumber), side: "D", amountCents: 100, text: `Zeile ${seq}` },
            { orgId: completeOrg, lineNo: 2, ...account(1200), side: "C", amountCents: 100 },
          ] },
        },
      });
    await mk(9001, "Porto Februar", 4910);
    await mk(9002, "Telefon Februar", 4920);
    const find = async (q: string) => (await listJournalEntries(completeOrg, {}, { q })).items.map((e) => e.seq);
    expect(await find("porto")).toEqual([9001]);
    expect(await find("zeile 9002")).toEqual([9002]);
    expect(await find("4920")).toEqual([9002]);
    expect(await find("1200")).toEqual([9002, 9001]);
    const html = await render(completeOrg, { q: "porto", year: String(YEAR) });
    expect(html).toContain("Porto Februar");
    expect(html).not.toContain("Telefon Februar");
    expect(html).toContain('value="porto"');
  });
});
