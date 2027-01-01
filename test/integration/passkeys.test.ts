/** Passkeys: Hinzufügen und Anmelden mit echten Unterschriften, dazu die Wege, die scheitern müssen. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { resetRateLimits } from "@/lib/rate-limit";
import { beginPasskeyLogin, beginPasskeyRegistration, finishPasskeyLogin, finishPasskeyRegistration, listPasskeys, passkeyLoginAvailable, passkeySite, removePasskey } from "@/domain/auth/passkeys";
import { confirmAccount } from "@/domain/auth/two-factor";
import { TestAuthenticator } from "../helpers/authenticator";

const ORIGIN = "https://rechnung.example.com";
const PASSWORD = "nur-fuer-den-test-1";
let n = 0;
const newUser = (data: Record<string, unknown> = {}) => dbInternal.user.create({ data: { email: `passkey-${++n}@example.com`, passwordHash: hashPassword(PASSWORD), role: "INHABER", ...data } });
const device = (origin = ORIGIN, rpID = "rechnung.example.com") => new TestAuthenticator(origin, rpID);

async function enroll(userId: string, key: TestAuthenticator): Promise<boolean> {
  const begun = await beginPasskeyRegistration(userId);
  if ("error" in begun) throw new Error(begun.error);
  return finishPasskeyRegistration(userId, { response: key.register(begun.options.challenge) }, begun.challengeId, "Chrome auf macOS");
}
async function login(key: TestAuthenticator) {
  const begun = (await beginPasskeyLogin())!;
  return finishPasskeyLogin({ response: key.login(begun.options.challenge) }, begun.challengeId);
}

beforeEach(async () => {
  vi.stubEnv("APP_BASE_URL", ORIGIN);
  resetRateLimits();
  await dbInternal.userPasskey.deleteMany();
});

describe("Passkeys", () => {
  it("hinzufügen, anmelden, entfernen", async () => {
    const u = await newUser();
    const key = device();
    expect(await passkeyLoginAvailable()).toBe(false);
    expect(await enroll(u.id, key)).toBe(true);
    expect(await passkeyLoginAvailable()).toBe(true);
    expect(await login(key)).toEqual({ status: "ok", userId: u.id });
    const [row] = await listPasskeys(u.id);
    expect(row).toMatchObject({ name: "Chrome auf macOS", lastUsedAt: expect.any(String) });
    expect(await removePasskey((await newUser()).id, row!.id)).toBe(false);
    expect(await removePasskey(u.id, row!.id)).toBe(true);
    expect(await login(key)).toEqual({ status: "invalid" });
  });

  it("die Abfrage gilt einmal, nur für ihren Zweck und nur fünf Minuten", async () => {
    const u = await newUser();
    const key = device();
    await enroll(u.id, key);
    const begun = (await beginPasskeyLogin())!;
    const body = { response: key.login(begun.options.challenge) };
    const [a, b] = await Promise.all([finishPasskeyLogin(body, begun.challengeId), finishPasskeyLogin(body, begun.challengeId)]);
    expect([a.status, b.status].sort()).toEqual(["invalid", "ok"]);
    expect(await finishPasskeyLogin(body, undefined)).toEqual({ status: "invalid" });
    // Eine Abfrage zum Hinzufügen taugt nicht zum Anmelden und nicht für ein anderes Konto.
    const reg = await beginPasskeyRegistration(u.id);
    if ("error" in reg) throw new Error(reg.error);
    expect(await finishPasskeyLogin({ response: key.login(reg.options.challenge) }, reg.challengeId)).toEqual({ status: "invalid" });
    const other = device();
    expect(await finishPasskeyRegistration((await newUser()).id, { response: other.register(reg.options.challenge) }, reg.challengeId, "x")).toBe(false);
    const late = (await beginPasskeyLogin())!;
    expect(await finishPasskeyLogin({ response: key.login(late.options.challenge) }, late.challengeId, { now: new Date(Date.now() + 5 * 60_000 + 1) })).toEqual({ status: "invalid" });
  });

  it("lehnt fremde Herkunft, fremde Adresse, fehlende Prüfung der Person, falschen Schlüssel und zurückgesetzten Zähler ab", async () => {
    const u = await newUser();
    expect(await enroll(u.id, device("https://boese.example.net"))).toBe(false);
    expect(await enroll(u.id, device(ORIGIN, "example.net"))).toBe(false);
    const lazy = device();
    lazy.userVerified = false;
    expect(await enroll(u.id, lazy)).toBe(false);

    const key = device();
    await enroll(u.id, key);
    key.userVerified = false;
    expect(await login(key)).toEqual({ status: "invalid" });
    key.userVerified = true;
    const wrong = device();
    Object.assign(wrong, { id: key.id });
    expect(await login(wrong)).toEqual({ status: "invalid" });
    expect((await login(key)).status).toBe("ok");
    key.counter = 0;
    expect(await login(key)).toEqual({ status: "invalid" });
  });

  it("gesperrte und abgelaufene Konten kommen nicht hinein, eine Passwortsperre hält den Inhaber nicht auf", async () => {
    const u = await newUser({ lockedUntil: new Date(Date.now() + 600_000), failedLoginCount: 5 });
    const key = device();
    await enroll(u.id, key);
    expect((await login(key)).status).toBe("ok");
    await dbInternal.user.update({ where: { id: u.id }, data: { blockedAt: new Date() } });
    expect(await login(key)).toEqual({ status: "access_ended" });
  });

  it("ein Gerät gehört nur zu einem Konto", async () => {
    const key = device();
    expect(await enroll((await newUser()).id, key)).toBe(true);
    expect(await enroll((await newUser()).id, key)).toBe(false);
  });

  it("Bestätigung: Passwort allein nur ohne Zwei-Faktor-Anmeldung", async () => {
    const plain = await newUser();
    expect((await confirmAccount(plain.id, { password: "falsch" })).status).toBe("invalid");
    expect((await confirmAccount(plain.id, { password: PASSWORD })).status).toBe("ok");
    const strong = await newUser({ totpEnabledAt: new Date(), totpSecretEnc: "x" });
    expect((await confirmAccount(strong.id, { password: PASSWORD })).status).toBe("invalid");
    expect((await confirmAccount(strong.id, { password: PASSWORD, code: "000000" })).status).toBe("invalid");
  });

  it("nur mit https oder localhost, nie mit IP-Adresse", () => {
    for (const [url, ok] of [["https://a.example.com/", true], ["http://localhost:3000", true], ["http://a.example.com", false], ["https://192.0.2.1", false], ["", false], ["kein-url", false]] as const) {
      vi.stubEnv("APP_BASE_URL", url);
      expect(passkeySite() !== null, url).toBe(ok);
    }
  });
});
