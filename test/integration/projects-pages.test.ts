/** Projekte und Zeiten auf den Seiten: leerer Zustand, Übersicht, Projektseite, Zeiten, Dateien nur mit Sitzung, Aktionen. */
import { renderToReadableStream } from "react-dom/server";
import type { ReactElement } from "react";
import { NextRequest } from "next/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { toGrant } from "@/lib/auth/roles";

const session = vi.hoisted(() => ({ userId: "u1" as string | null, orgId: "" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams(), notFound: () => { throw new Error("notFound"); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000", "sec-fetch-site": "same-origin" }), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => session.userId }));
vi.mock("@/lib/auth/viewer-access", async (orig) => {
  const real = await orig<typeof import("@/lib/auth/viewer-access")>();
  return { ...real, pageRights: async () => real.rightsFor("INHABER"), getAccessViewer: async () => ({ id: "tester", ...toGrant("INHABER") }), accessViewerFromToken: async () => (session.userId === null ? null : { id: session.userId, ...toGrant("INHABER") }) };
});
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: session.orgId }) }));

import { assignProjectAction, saveProjectAction } from "@/app/actions/projects";
import ProjektePage from "@/app/projekte/page";
import ProjektPage from "@/app/projekte/[id]/page";
import RechnungenPage from "@/app/rechnungen/page";
import ZeitenPage from "@/app/zeiten/page";
import { GET as Csv } from "@/app/zeiten/csv/route";
import { GET as Nachweis } from "@/app/zeiten/nachweis/route";
import { saveProject } from "@/domain/project/manage";
import { saveTimeEntry } from "@/domain/time/entries";
import { dbInternal } from "@/lib/db";

/** Wartet auch auf Teile, die nachladen. */
const html = async (el: Promise<unknown>): Promise<string> => {
  const stream = await renderToReadableStream((await el) as ReactElement);
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll("<!-- -->", "");
};
const sp = (v: Record<string, string> = {}) => ({ searchParams: Promise.resolve(v) });
const mkOrg = async (legalName: string) => (await dbInternal.organization.create({ data: { legalName, addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
let customerId = "";

beforeAll(async () => {
  session.orgId = await mkOrg("Projekte Seiten GmbH");
  customerId = (await dbInternal.customer.create({ data: { orgId: session.orgId, name: "Badkunde", addressLine1: "Weg 2", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
});

describe("Seiten", () => {
  it("ohne Projekt: Hinweis zum Anlegen und kein Projektfeld in der Rechnungsliste", async () => {
    expect(await html(ProjektePage(sp() as never))).toContain("Erstes Projekt anlegen");
    expect(await html(RechnungenPage(sp({ projectId: "x" }) as never))).not.toContain('>ohne Projekt<');
  });

  it("mit Projekt: Übersicht, Projektseite, Zeiten, Filter, CSV und Nachweis", async () => {
    const { id } = await saveProject(session.orgId, { name: "Badsanierung", number: "P-1", customerId, budgetMinutes: 60, rateCents: 6000 }, "u1");
    await saveTimeEntry(session.orgId, { projectId: id, day: "2694-03-01", minutes: 90, activity: "Fliesen legen" }, "u1");
    expect(await html(ProjektePage(sp() as never))).toMatch(/Badsanierung[\s\S]*Über dem Budget/);
    const page = await html(ProjektPage({ params: Promise.resolve({ id }), ...sp() } as never));
    for (const text of ["Badsanierung", "Badkunde", "1:30 Std.", "Fliesen legen", "Uhr starten", `/rechnungen/neu?`, `projekt=${id}`]) expect(page).toContain(text);
    expect(await html(RechnungenPage(sp({ projectId: id }) as never))).toContain('P-1 Badsanierung, Badkunde');
    expect(await html(ZeitenPage(sp({ ansicht: "liste", projekt: id }) as never))).toContain("Fliesen legen");

    const req = (path: string) => new NextRequest(`http://localhost:3000/zeiten/${path}?projekt=${id}`);
    expect(await (await Csv(req("csv"))).text()).toContain("Fliesen legen");
    expect((await Nachweis(req("nachweis"))).headers.get("content-type")).toBe("application/pdf");
    expect((await Nachweis(new NextRequest("http://localhost:3000/zeiten/nachweis?von=2600-01-01&bis=2600-01-02"))).status).toBe(404);
    session.userId = null;
    expect([(await Csv(req("csv"))).status, (await Nachweis(req("nachweis"))).status]).toEqual([401, 401]);
    session.userId = "u1";
  });

  it("fremdes Projekt gibt es nicht, weder als Seite noch zum Zuordnen; Aktionen brauchen eine Anmeldung", async () => {
    const other = await mkOrg("Projekte Seiten Fremd GmbH");
    const foreign = (await saveProject(other, { name: "Fremd" }, "x")).id;
    await expect(html(ProjektPage({ params: Promise.resolve({ id: foreign }), ...sp() } as never))).rejects.toThrow("notFound");
    const invoice = await dbInternal.invoice.create({ data: { orgId: session.orgId, customerId, number: "PS-1", status: "SENT", issueDate: new Date("2694-03-01T10:00:00Z"), netTotalCents: 1, taxTotalCents: 0, grossTotalCents: 1 }, select: { id: true } });
    expect(await assignProjectAction("INVOICE", invoice.id, foreign)).toMatchObject({ error: "Projekt nicht gefunden." });
    session.userId = null;
    const before = await dbInternal.project.count({ where: { orgId: session.orgId } });
    await saveProjectAction({ name: "Ohne Anmeldung" }).catch(() => undefined);
    expect(await dbInternal.project.count({ where: { orgId: session.orgId } })).toBe(before);
    session.userId = "u1";
  });
});
