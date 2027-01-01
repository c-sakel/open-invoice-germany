/**
 * Jede Server-Aktion prueft ihre eigene Stufe, zusaetzlich zur Pruefung im Proxy.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

const req = vi.hoisted(() => ({ token: "", action: { file: "src/app/actions/masterdata.ts", name: "archiveProduct" } }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "next-action": "kennung", host: "localhost", "sec-fetch-site": "same-origin" }),
  cookies: async () => ({ get: () => ({ value: req.token }) }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/action-names", async (orig) => ({ ...(await orig<typeof import("@/lib/auth/action-names")>()), resolveActionName: () => req.action }));

import { dbInternal } from "@/lib/db";
import { addMissingAccountAction } from "@/app/actions/accounting";
import { archiveProduct, saveOrganization } from "@/app/actions/masterdata";
import { reopenOssReturnAction } from "@/app/actions/oss";
import { FORBIDDEN_MESSAGE } from "@/lib/auth/gate";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { sessionTokenFor } from "../helpers/session";

let orgId: string;
const tokens: Record<string, string> = {};
const form = () => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ legalName: "Stufen GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin", country: "DE", taxNumber: "1", iban: "DE89370400440532013000" })) fd.set(k, v);
  return fd;
};
const iban = async () => (await dbInternal.organization.findUniqueOrThrow({ where: { id: orgId } })).iban;

beforeAll(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  // Die Aktion aendert die aelteste Organisation.
  const org = await dbInternal.organization.create({ data: { legalName: "Stufen GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin", iban: "DE02120300000000202051", createdAt: new Date(0) } });
  orgId = org.id;
  for (const role of ["INHABER", "MITARBEIT", "STEUERBUERO"]) {
    const u = await dbInternal.user.create({ data: { email: `stufe-${role}@example.org`, passwordHash: "x", role, orgId } });
    tokens[role] = await sessionTokenFor(u.id);
  }
});

describe("Stufe der laufenden Aktion", () => {
  it("eine Inhaber-Aktion verlangt immer die Rolle Inhaber", async () => {
    req.token = tokens.MITARBEIT!;
    await expect(saveOrganization({ ok: true }, form())).rejects.toMatchObject({ code: "FORBIDDEN" });
    const smuggled = { get: saveOrganization.bind(null, { ok: true }, form()) } as unknown as FormData;
    await expect(archiveProduct(smuggled)).rejects.toThrow("Formular erwartet");
    expect(await iban()).toBe("DE02120300000000202051");
  });

  it("ohne Angabe gilt die Stufe fuer taegliche Arbeit; Leser brauchen eine ausdruecklich lesende Aktion", async () => {
    req.token = tokens.MITARBEIT!;
    await expect(requireActionOrg()).resolves.toMatchObject({ id: orgId });
    await expect(requireActionOrg("owner")).rejects.toMatchObject({ code: "FORBIDDEN" });
    req.token = tokens.STEUERBUERO!;
    req.action = { file: "src/app/actions/accounting.ts", name: "loadClarifyCountAction" };
    await expect(requireSessionActor("read")).resolves.toBeTruthy();
    await expect(requireSessionActor()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("Kontenrahmen ergaenzen und eine abgegebene OSS-Meldung wieder oeffnen macht nur der Inhaber", async () => {
    req.token = tokens.MITARBEIT!;
    req.action = { file: "src/app/actions/accounting.ts", name: "addMissingAccountAction" };
    await expect(addMissingAccountAction({ number: 4711, name: "Test", kind: "EXPENSE" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    req.action = { file: "src/app/actions/oss.ts", name: "reopenOssReturnAction" };
    expect(await reopenOssReturnAction({ year: 2026, quarter: 1 })).toEqual({ ok: false, error: FORBIDDEN_MESSAGE });
  });

  it("Inhaber aendert die Bankverbindung; das Aenderungsprotokoll nennt alt, neu und die Person", async () => {
    req.token = tokens.INHABER!;
    req.action = { file: "src/app/actions/masterdata.ts", name: "saveOrganization" };
    await expect(saveOrganization({ ok: true }, form())).rejects.toThrow("NEXT_REDIRECT");
    expect(await iban()).toBe("DE89370400440532013000");
    const entry = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId, action: "BANK_DETAILS" } });
    const owner = await dbInternal.user.findFirstOrThrow({ where: { email: "stufe-INHABER@example.org" } });
    expect(entry.actor).toBe(owner.id);
    expect(JSON.parse(entry.diffJson)).toEqual({ target: "ORGANIZATION", changes: { iban: { from: "DE02120300000000202051", to: "DE89370400440532013000" } } });
  });
});
