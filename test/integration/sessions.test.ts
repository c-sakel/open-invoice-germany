/** Angemeldete Geräte: Abmelden wirkt auf dem Server, je Gerät und für alle anderen. */
import { beforeEach, describe, expect, it, vi } from "vitest";
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 20_0 like Mac OS X) AppleWebKit/605 Version/20.0 Mobile/15E148 Safari/604.1" }),
  cookies: async () => ({ get: (k: string) => (jar.has(k) ? { value: jar.get(k)! } : undefined), set: (k: string, v: string) => void jar.set(k, v) }),
}));
import { dbInternal } from "@/lib/db";
import { deviceName } from "@/lib/auth/device-name";
import { hashPassword } from "@/lib/auth/password";
import { clearSession, setSession, viewerFromToken } from "@/lib/auth/server";
import { createSessionToken } from "@/lib/auth/session";
import { changePassword } from "@/domain/auth/login";
import { endOtherSessions, endSession, listSessions, openSession, touchSession } from "@/domain/auth/sessions";

let n = 0;
const newUser = () => dbInternal.user.create({ data: { email: `geraete-${++n}@example.com`, passwordHash: hashPassword("altes-passwort-1"), role: "INHABER" } });
beforeEach(() => jar.clear());

describe("Angemeldete Geräte", () => {
  it("Abmelden beendet auch eine Kopie des Cookies", async () => {
    const u = await newUser();
    await setSession(u.id);
    const copy = jar.get("oig_session");
    expect(await viewerFromToken(copy)).toMatchObject({ id: u.id });
    await clearSession();
    expect(await viewerFromToken(copy)).toBeNull();
  });

  it("neu anmelden im selben Browser ersetzt die alte Sitzung", async () => {
    const u = await newUser();
    await setSession(u.id);
    const old = jar.get("oig_session");
    await setSession(u.id, "PASSKEY");
    expect(await viewerFromToken(old)).toBeNull();
    const viewer = (await viewerFromToken(jar.get("oig_session")))!;
    expect(await listSessions(u.id, viewer.sessionId)).toMatchObject([{ device: "Safari auf iPhone", method: "Passkey", current: true }]);
  });

  it("ein Gerät oder alle anderen abmelden, fremde Kennungen treffen nichts", async () => {
    const u = await newUser();
    const tokens = [await openSession(u.id, { device: "A" }), await openSession(u.id, { device: "B" }), await openSession(u.id, { device: "C" })];
    const ids = (await Promise.all(tokens.map((t) => viewerFromToken(t)))).map((v) => v!.sessionId);
    expect(await endSession((await newUser()).id, ids[1]!)).toBe(false);
    expect(await endSession(u.id, ids[1]!)).toBe(true);
    expect(await viewerFromToken(tokens[1])).toBeNull();
    expect(await endOtherSessions(u.id, ids[0]!)).toBe(1);
    expect(await viewerFromToken(tokens[0])).not.toBeNull();
    expect(await viewerFromToken(tokens[2])).toBeNull();
  });

  it("ohne Zeile, mit fremder Zeile oder nach Ablauf gilt das Token nicht", async () => {
    const [u, other] = [await newUser(), await newUser()];
    expect(await viewerFromToken(await createSessionToken(u.id))).toBeNull();
    const foreign = (await viewerFromToken(await openSession(other.id, { device: "X" })))!.sessionId;
    expect(await viewerFromToken(await createSessionToken(u.id, null, 0, foreign))).toBeNull();
    const t = await openSession(u.id, { device: "X" });
    const { sessionId } = (await viewerFromToken(t))!;
    await dbInternal.userSession.update({ where: { id: sessionId }, data: { expiresAt: new Date(Date.now() - 1) } });
    expect(await viewerFromToken(t)).toBeNull();
  });

  it("ein neues Passwort leert die Liste", async () => {
    const u = await newUser();
    await openSession(u.id, { device: "A" });
    await changePassword(u.id, { currentPassword: "altes-passwort-1", newPassword: "neues-passwort-2", newPasswordRepeat: "neues-passwort-2" });
    expect(await listSessions(u.id, "")).toEqual([]);
  });

  it("zuletzt aktiv wird höchstens alle zehn Minuten geschrieben", async () => {
    const u = await newUser();
    const v = (await viewerFromToken(await openSession(u.id, { device: "A" })))!;
    const at = async () => (await dbInternal.userSession.findUniqueOrThrow({ where: { id: v.sessionId } })).lastSeenAt.getTime();
    const start = await at();
    await touchSession(v.sessionId, v.lastSeenAt, new Date(start + 9 * 60_000));
    expect(await at()).toBe(start);
    await touchSession(v.sessionId, v.lastSeenAt, new Date(start + 11 * 60_000));
    expect(await at()).toBe(start + 11 * 60_000);
  });

  it("lesbare Gerätenamen", () => {
    expect(deviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/143.0 Safari/537.36")).toBe("Chrome auf macOS");
    expect(deviceName("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/143.0 Safari/537.36 Edg/143.0")).toBe("Edge auf Windows");
    expect(deviceName(null)).toBe("Unbekanntes Gerät");
  });
});
