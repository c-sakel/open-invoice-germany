/** Kostenstellen auf den Seiten: ohne Kostenstelle nirgends ein Feld, danach Auswertung, Einstellungen, Filter und CSV. */
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ userId: "u1" as string | null, orgId: "" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams(), notFound: () => { throw new Error("notFound"); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000", "sec-fetch-site": "same-origin" }), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => session.userId }));
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: session.orgId }) }));

import { dbInternal } from "@/lib/db";
import { saveCostCenter } from "@/domain/cost-center/manage";
import EinnahmenPage from "@/app/einnahmen/page";
import KostenstellenPage from "@/app/buchhaltung/kostenstellen/page";
import { GET as Csv } from "@/app/buchhaltung/kostenstellen/csv/route";
import KostenstellenEinstellungen from "@/app/einstellungen/kostenstellen/page";

let center = "";
const html = async (el: Promise<unknown>): Promise<string> => renderToStaticMarkup((await el) as ReactElement);
const sp = (v: Record<string, string> = {}) => ({ searchParams: Promise.resolve(v) });

beforeAll(async () => {
  session.orgId = (await dbInternal.organization.create({ data: { legalName: "Kostenstellen Seiten GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
});
afterAll(() => dbInternal.$disconnect());

describe("Seiten", () => {
  it("ohne Kostenstelle: Hinweis zum Anlegen, kein Filter in der Einnahmenliste", async () => {
    expect(await html(KostenstellenPage(sp()))).toContain("/einstellungen/kostenstellen");
    expect(await html(EinnahmenPage(sp()))).not.toContain("Kostenstelle");
    expect(await html(KostenstellenEinstellungen())).toContain("Kostenstelle");
  });

  it("mit Kostenstelle: Zeile mit Links, Filter in der Einnahmenliste, CSV nur mit Sitzung", async () => {
    center = (await saveCostCenter(session.orgId, null, { number: "100", name: "Werkstatt" }, "t")).id;
    const customerId = (await dbInternal.customer.create({ data: { orgId: session.orgId, name: "Kunde", addressLine1: "Weg 2", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
    await dbInternal.invoice.create({ data: { orgId: session.orgId, customerId, number: "KS-1", status: "SENT", issueDate: new Date("2092-03-01T10:00:00Z"), netTotalCents: 10000, grossTotalCents: 11900, taxTotalCents: 1900, costCenterId: center }, select: { id: true } });
    const page = await html(KostenstellenPage(sp({ zeitraum: "monat", von: "2092-03-01" })));
    expect(page).toContain("Werkstatt");
    expect(page).toContain(`/rechnungen?costCenterId=${center}&amp;from=2092-03-01&amp;to=2092-03-31`);
    expect(page).not.toContain("noch keine Kostenstelle");
    expect(await html(EinnahmenPage(sp({ costCenterId: center })))).toContain("Werkstatt");
    expect(await html(KostenstellenEinstellungen())).toContain("Werkstatt");

    const req = () => new NextRequest("http://localhost:3000/buchhaltung/kostenstellen/csv?zeitraum=monat&von=2092-03-01");
    const res = await Csv(req());
    expect(res.headers.get("content-disposition")).toContain("kostenstellen-2092-03-01-2092-03-31.csv");
    expect(await res.text()).toContain("100;Werkstatt;EUR;100,00");
    session.userId = null;
    expect((await Csv(req())).status).toBe(401);
    session.userId = "u1";
  });
});
