/** Web-App-Manifest: Name der Instanz, Symbole, Kurzbefehl zum Scanner; eigenes Favicon nur, wenn es gross genug ist. */
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { storeFile } from "@/lib/attachments/storage";
import { pngSize } from "@/lib/images/png-size";
import { readFileSync } from "node:fs";

const session = vi.hoisted(() => ({ orgId: "" }));
vi.mock("@/lib/org", () => ({
  getActiveOrg: async () => {
    if (!session.orgId) throw new Error("keine Organisation");
    return { id: session.orgId };
  },
}));
const { default: manifest } = await import("@/app/manifest");

beforeAll(() => {
  process.env.ATTACHMENTS_DIR = mkdtempSync(path.join(os.tmpdir(), "oig-manifest-"));
  writeFileSync(path.join(process.env.ATTACHMENTS_DIR, ".keep"), "");
});
afterEach(() => {
  session.orgId = "";
});

async function orgWithIcon(file: string | null): Promise<string> {
  const org = await dbInternal.organization.create({ data: { legalName: "Manifest GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } });
  const faviconPath = file ? (await storeFile(org.id, readFileSync(path.join("public/icons", file)), "image/png", file)).storagePath : null;
  await dbInternal.brandingSettings.create({ data: { orgId: org.id, appName: "Belegbüro", appShortName: "Büro", faviconPath } });
  return org.id;
}

describe("manifest.webmanifest", () => {
  it("ohne Organisation: Produktname, mitgelieferte Symbole in der angegebenen Groesse, Kurzbefehl zum Scanner", async () => {
    const m = await manifest();
    expect(m).toMatchObject({ name: "OpenInvoice Germany", display: "standalone", start_url: "/" });
    expect(m.shortcuts).toMatchObject([{ name: "Beleg scannen", url: "/eingang?scan=1" }]);
    for (const icon of m.icons ?? []) {
      const file = path.join("public", icon.src);
      expect(existsSync(file)).toBe(true);
      const size = pngSize(readFileSync(file))!;
      expect(`${size.width}x${size.height}`).toBe(icon.sizes);
    }
  });

  it("eigene Marke: Name und eigenes Symbol ab 192 px", async () => {
    session.orgId = await orgWithIcon("app-192.png");
    const m = await manifest();
    expect(m).toMatchObject({ name: "Belegbüro", short_name: "Büro" });
    expect(m.icons).toEqual([{ src: expect.stringMatching(/^\/api\/branding\/icon\?v=\d+$/), sizes: "192x192", type: "image/png" }]);
  });

  it("zu kleines eigenes Favicon: mitgeliefertes Symbol", async () => {
    session.orgId = await orgWithIcon("app-180.png");
    expect((await manifest()).icons?.[0]?.src).toBe("/icons/app-192.png");
  });
});
