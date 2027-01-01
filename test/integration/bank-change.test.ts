/** Jede Änderung der Firmen-Bankverbindung steht im Änderungsprotokoll, egal ob Oberfläche oder KI-Assistent. */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { server } from "@/mcp/server";

type Tool = { handler: (args: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }> };
const setup = (args: object) => (server as unknown as { _registeredTools: Record<string, Tool> })._registeredTools.setup_company!.handler(args);
const base = { legalName: "Bankweg GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin", taxNumber: "30/123/45678" };
let orgId: string;
const entries = () => dbInternal.changeLog.findMany({ where: { orgId, action: "BANK_DETAILS" }, orderBy: { at: "asc" } });

beforeAll(async () => {
  const org = await dbInternal.organization.create({ data: { ...base, iban: "DE02120300000000202051", createdAt: new Date(0) } });
  orgId = org.id;
});

describe("setup_company", () => {
  it("protokolliert alt und neu, sobald sich die Bankverbindung ändert", async () => {
    expect((await setup({ ...base, iban: "DE89370400440532013000", bankName: "Musterbank" })).isError).toBeUndefined();
    const [entry, ...rest] = await entries();
    expect(rest).toEqual([]);
    expect(entry!.actor).toBe("mcp");
    expect(JSON.parse(entry!.diffJson)).toEqual({
      target: "ORGANIZATION",
      changes: { iban: { from: "DE02120300000000202051", to: "DE89370400440532013000" }, bankName: { from: null, to: "Musterbank" } },
    });
  });

  it("andere Angaben allein erzeugen keinen Eintrag", async () => {
    await setup({ ...base, phone: "030 1234" });
    expect(await entries()).toHaveLength(1);
  });
});

it("Firmendaten ändert nur ein Weg, der protokolliert", () => {
  const root = path.resolve(__dirname, "../../src");
  const writers = (readdirSync(root, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f) && !f.startsWith("generated"))
    .filter((f) => /\borganization\.(update|updateMany|upsert)\(/.test(readFileSync(path.join(root, f), "utf8")));
  expect(writers).toEqual(["domain/masterdata/organization.ts"]);
});
