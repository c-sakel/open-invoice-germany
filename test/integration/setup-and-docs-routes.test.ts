/** Ersteinrichtung legt genau ein Inhaberkonto an; die API-Dokumentation leitet nur innerhalb der Instanz weiter. */
import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }) }));

import { dbInternal } from "@/lib/db";
import { POST as setup } from "@/app/api/auth/setup/route";
import { GET as docs } from "@/app/api/docs/route";

const post = (email: string, password = "ein-langes-passwort") => setup(new Request("http://localhost/api/auth/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) }));

describe("Ersteinrichtung", () => {
  it("kurzes Passwort wird abgelehnt; von fuenf gleichzeitigen Anfragen gewinnt eine", async () => {
    process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
    await dbInternal.user.deleteMany();
    expect((await post("kurz@example.org", "123456789")).status).toBe(400);
    const res = await Promise.all(Array.from({ length: 5 }, (_, i) => post(`erst${i}@example.org`)));
    expect(res.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409]);
    expect(await dbInternal.user.count()).toBe(1);
    expect((await post("spaet@example.org")).status).toBe(409);
  });
});

describe("API-Dokumentation", () => {
  it("ohne Anmeldung: relative Weiterleitung, auch bei fremdem Host", async () => {
    const res = await docs(new Request("http://10.0.0.5:3000/api/docs", { headers: { accept: "text/html", host: "fremd.example.net" } }));
    expect(res.status).toBeGreaterThanOrEqual(302);
    expect(res.headers.get("location")).toBe("/login?from=%2Fapi%2Fdocs");
  });
});
