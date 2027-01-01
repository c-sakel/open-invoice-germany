/** Noch einmal ausweisen, bevor weitreichende Rechte entstehen: die gemeinsame Pruefung und jede Stelle, die sie verlangt. */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const req = vi.hoisted(() => ({ token: "", action: null as null | { file: string; name: string } }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost", "sec-fetch-site": "same-origin", ...(req.action ? { "next-action": "kennung" } : {}) }),
  cookies: async () => ({ get: () => ({ value: req.token }) }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/action-names", async (orig) => ({ ...(await orig<typeof import("@/lib/auth/action-names")>()), resolveActionName: () => req.action }));
// Die Anfrage des Assistenten ist hier nicht das Thema: Gezaehlt wird, ob die Entscheidung ueberhaupt ankommt.
const decided = vi.hoisted(() => vi.fn(async () => ({ location: "https://assistent.example/callback?code=x" })));
vi.mock("@/domain/mcp/authorize", async (orig) => ({ ...(await orig<typeof import("@/domain/mcp/authorize")>()), decideAuthorizeRequest: decided }));

import { inviteUserAction, renewInvitationAction, setUserBlockedAction, updateUserAction } from "@/app/actions/users";
import { PATCH as patchKey } from "@/app/api/api-keys/[id]/route";
import { POST as rotateKey } from "@/app/api/api-keys/[id]/rotate/route";
import { POST as createKey } from "@/app/api/api-keys/route";
import { POST as connect } from "@/app/api/settings/mcp/connect/route";
import { POST as beginConfirm } from "@/app/api/account/passkeys/confirm/route";
import { LOCK_THRESHOLD } from "@/domain/auth/attempts";
import { requireConfirmation } from "@/domain/auth/confirm";
import { ConfirmationError } from "@/domain/auth/confirm-error";
import { beginPasskeyConfirm, beginPasskeyLogin, beginPasskeyRegistration, finishPasskeyLogin, finishPasskeyRegistration } from "@/domain/auth/passkeys";
import { beginTotpSetup, enableTotp } from "@/domain/auth/two-factor";
import { setMcpEnabled } from "@/domain/mcp/settings";
import { hashPassword } from "@/lib/auth/password";
import { base32Decode, hotp, totpStep } from "@/lib/auth/totp";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { TestAuthenticator } from "../helpers/authenticator";
import { sessionTokenFor } from "../helpers/session";

const ORIGIN = "https://rechnung.example.com";
const PASSWORD = "nur-fuer-den-test-1";
const HASH = hashPassword(PASSWORD);
const PROOF = { password: PASSWORD };
let orgId: string;
let ownerId: string;
let n = 0;
const newUser = (role = "INHABER", data: Record<string, unknown> = {}) => dbInternal.user.create({ data: { email: `ausweis-${++n}@example.org`, passwordHash: HASH, role, orgId, ...data } });
const failed = async (id: string) => (await dbInternal.user.findUniqueOrThrow({ where: { id } })).failedLoginCount;
const refusal = async (userId: string, proof: unknown, now?: Date) => {
  const e = await requireConfirmation(userId, proof, now ? { now } : {}).then(() => null, (x: unknown) => x);
  if (e !== null && !(e instanceof ConfirmationError)) throw e;
  return e;
};

beforeAll(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  vi.stubEnv("APP_BASE_URL", ORIGIN);
  orgId = (await dbInternal.organization.create({ data: { legalName: "Ausweis GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin", createdAt: new Date(0) } })).id;
  ownerId = (await newUser()).id;
  await setMcpEnabled(orgId, true, ownerId);
});
beforeEach(async () => {
  resetRateLimits();
  decided.mockClear();
  req.action = null;
  req.token = await sessionTokenFor(ownerId);
  await dbInternal.user.update({ where: { id: ownerId }, data: { failedLoginCount: 0, lockedUntil: null } });
});

describe("Gemeinsame Pruefung", () => {
  it("fragt erst nach und zaehlt das nicht als Fehlversuch; das richtige Passwort genuegt", async () => {
    const u = await newUser();
    expect(await refusal(u.id, undefined)).toMatchObject({ means: { code: false, passkey: false }, retryAfterMs: null });
    for (const proof of [null, "x", {}, { password: "" }, { password: PASSWORD, userId: ownerId }]) expect(await refusal(u.id, proof)).not.toBeNull();
    expect(await failed(u.id)).toBe(0);
    expect(await refusal(u.id, PROOF)).toBeNull();
  });

  it("falsche Passwoerter sperren das Konto wie bei der Anmeldung, danach hilft auch das richtige nicht", async () => {
    const u = await newUser();
    expect((await refusal(u.id, { password: "falsch" }))!.message).toBe("Das Passwort ist falsch.");
    expect(await failed(u.id)).toBe(1);
    for (let i = 1; i < LOCK_THRESHOLD; i++) await refusal(u.id, { password: "falsch" });
    expect((await dbInternal.user.findUniqueOrThrow({ where: { id: u.id } })).lockedUntil).not.toBeNull();
    const locked = await refusal(u.id, PROOF);
    expect(locked!.retryAfterMs).toBeGreaterThan(0);
  });

  it("mit Zwei-Faktor-Anmeldung zaehlt das Passwort nur zusammen mit dem Code", async () => {
    const u = await newUser();
    const now = new Date();
    const secret = base32Decode((await beginTotpSetup(u.id)).secret);
    await enableTotp(u.id, { password: PASSWORD, code: hotp(secret, totpStep(now)) }, { now });
    expect(await refusal(u.id, undefined, now)).toMatchObject({ means: { code: true } });
    expect(await refusal(u.id, PROOF, now)).not.toBeNull();
    const later = new Date(now.getTime() + 60_000);
    const code = hotp(secret, totpStep(later));
    expect(await refusal(u.id, { password: PASSWORD, code }, later)).toBeNull();
    expect(await refusal(u.id, { password: PASSWORD, code }, later)).not.toBeNull();
  });
});

describe("Mit Passkey", () => {
  const device = () => new TestAuthenticator(ORIGIN, "rechnung.example.com");
  async function enroll(userId: string) {
    const key = device();
    const begun = await beginPasskeyRegistration(userId);
    if ("error" in begun) throw new Error(begun.error);
    expect(await finishPasskeyRegistration(userId, { response: key.register(begun.options.challenge) }, begun.challengeId, "Test")).toBe(true);
    return key;
  }
  const sign = (key: TestAuthenticator, b: { options: { challenge: string }; challengeId: string }) => ({ passkey: { challengeId: b.challengeId, response: key.login(b.options.challenge) } });

  it("ersetzt Passwort und Code, gilt einmal und nur mit einem Passkey desselben Kontos", async () => {
    const [a, b] = [await newUser(), await newUser()];
    const [keyA, keyB] = [await enroll(a.id), await enroll(b.id)];
    expect(await refusal(a.id, undefined)).toMatchObject({ means: { passkey: true } });
    const proof = sign(keyA, (await beginPasskeyConfirm(a.id))!);
    expect(await refusal(a.id, proof)).toBeNull();
    expect(await refusal(a.id, proof)).not.toBeNull();
    expect(await refusal(a.id, sign(keyB, (await beginPasskeyConfirm(a.id))!))).not.toBeNull();
    expect(await refusal(b.id, sign(keyB, (await beginPasskeyConfirm(a.id))!))).not.toBeNull();
    expect(await beginPasskeyConfirm((await newUser()).id)).toBeNull();
  });

  it("Abfragen taugen nur fuer ihren Zweck: nicht zum Anmelden, nicht zum Hinzufuegen und umgekehrt", async () => {
    const u = await newUser();
    const key = await enroll(u.id);
    const forLogin = (await beginPasskeyConfirm(u.id))!;
    expect(await finishPasskeyLogin({ response: key.login(forLogin.options.challenge) }, forLogin.challengeId)).toEqual({ status: "invalid" });
    const forNew = (await beginPasskeyConfirm(u.id))!;
    expect(await finishPasskeyRegistration(u.id, { response: device().register(forNew.options.challenge) }, forNew.challengeId, "x")).toBe(false);
    expect(await refusal(u.id, sign(key, (await beginPasskeyLogin())!))).not.toBeNull();
    const reg = await beginPasskeyRegistration(u.id);
    if ("error" in reg) throw new Error(reg.error);
    expect(await refusal(u.id, sign(key, reg))).not.toBeNull();
  });

  it("die Route gibt nur dem angemeldeten Konto eine Abfrage", async () => {
    const u = await newUser();
    const post = () => beginConfirm(new Request(`${ORIGIN}/api/account/passkeys/confirm`, { method: "POST" }));
    req.token = await sessionTokenFor(u.id);
    expect((await post()).status).toBe(404);
    await enroll(u.id);
    expect(await (await post()).json()).toMatchObject({ challengeId: expect.stringMatching(/^confirm_/), options: { challenge: expect.any(String) } });
    req.token = "";
    expect((await post()).status).toBe(401);
  });
});

describe("Benutzer", () => {
  const rights = (role: "INHABER" | "MITARBEIT") => ({ role, totpRequired: false, accessUntil: null });
  const as = (name: string) => void (req.action = { file: "src/app/actions/users.ts", name });
  const roleOf = async (id: string) => (await dbInternal.user.findUniqueOrThrow({ where: { id } })).role;

  it("einen Inhaber einladen oder dessen Link erneuern braucht den Nachweis, andere Rollen nicht", async () => {
    as("inviteUserAction");
    const email = "neuer-inhaber@example.org";
    expect(await inviteUserAction({ email, ...rights("INHABER") }, false)).toMatchObject({ ok: false, confirm: { code: false, passkey: false } });
    expect(await inviteUserAction({ email, ...rights("INHABER") }, false, { password: "falsch" })).toMatchObject({ ok: false, confirm: {} });
    expect(await dbInternal.userInvitation.count({ where: { orgId } })).toBe(0);
    expect(await inviteUserAction({ email, ...rights("INHABER") }, false, PROOF)).toMatchObject({ ok: true });
    expect(await inviteUserAction({ email: "helfer@example.org", ...rights("MITARBEIT") }, false)).toMatchObject({ ok: true });

    as("renewInvitationAction");
    const id = async (e: string) => (await dbInternal.userInvitation.findFirstOrThrow({ where: { orgId, email: e } })).id;
    expect(await renewInvitationAction(await id(email))).toMatchObject({ ok: false, confirm: {} });
    expect(await renewInvitationAction(await id(email), PROOF)).toMatchObject({ ok: true });
    expect(await renewInvitationAction(await id("helfer@example.org"))).toMatchObject({ ok: true });
  });

  it("zum Inhaber machen und einen gesperrten Inhaber freigeben braucht den Nachweis", async () => {
    const u = await newUser("MITARBEIT");
    as("updateUserAction");
    expect(await updateUserAction(u.id, rights("INHABER"))).toMatchObject({ ok: false, confirm: {} });
    expect(await roleOf(u.id)).toBe("MITARBEIT");
    expect(await updateUserAction(u.id, { ...rights("MITARBEIT"), totpRequired: true })).toMatchObject({ ok: true });
    expect(await updateUserAction(u.id, rights("INHABER"), PROOF)).toMatchObject({ ok: true });
    expect(await roleOf(u.id)).toBe("INHABER");
    // Schon Inhaber: eine andere Einstellung aendern ist Alltag.
    expect(await updateUserAction(u.id, { ...rights("INHABER"), totpRequired: true })).toMatchObject({ ok: true });

    as("setUserBlockedAction");
    expect(await setUserBlockedAction(u.id, true)).toMatchObject({ ok: true });
    expect(await setUserBlockedAction(u.id, false)).toMatchObject({ ok: false, confirm: {} });
    expect(await setUserBlockedAction(u.id, false, PROOF)).toMatchObject({ ok: true });
  });

  it("wer kein Inhaber ist, kommt auch mit richtigem Passwort nicht weiter", async () => {
    const u = await newUser("MITARBEIT");
    req.token = await sessionTokenFor(u.id);
    as("updateUserAction");
    const r = await updateUserAction(u.id, rights("INHABER"), PROOF);
    expect(r.ok).toBe(false);
    expect(r.confirm).toBeUndefined();
    expect(await roleOf(u.id)).toBe("MITARBEIT");
  });
});

it("der Entwicklungsserver schreibt keine Angaben von Aktionen ins Protokoll", async () => {
  const config = (await import("../../next.config")).default;
  expect(config).toMatchObject({ logging: { serverFunctions: false } });
});

describe("Schluessel und Assistenten", () => {
  const body = (data: unknown) => new Request(`${ORIGIN}/api/x`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  const keys = () => dbInternal.apiKey.count({ where: { orgId } });

  it("Schluessel mit admin anlegen, erweitern und erneuern braucht den Nachweis; der Rest nicht", async () => {
    const before = await keys();
    const asked = await createKey(body({ name: "Alles", scopes: ["read", "admin"] }));
    expect(asked.status).toBe(403);
    expect(await asked.json()).toMatchObject({ confirm: { code: false, passkey: false } });
    expect(await keys()).toBe(before);
    const admin = (await (await createKey(body({ name: "Alles", scopes: ["read", "admin"], confirm: PROOF }))).json()).key;
    const plain = await createKey(body({ name: "Lesen", scopes: ["read"] }));
    expect(plain.status).toBe(201);
    const { id } = (await plain.json()).key;

    expect((await patchKey(body({ scopes: ["read", "admin"] }), ctx(id))).status).toBe(403);
    expect((await dbInternal.apiKey.findUniqueOrThrow({ where: { id } })).scopesJson).not.toContain("admin");
    expect((await patchKey(body({ name: "Umbenannt" }), ctx(id))).status).toBe(200);
    expect((await rotateKey(body({ graceHours: 0 }), ctx(admin.id))).status).toBe(403);
    expect((await dbInternal.apiKey.findUniqueOrThrow({ where: { id: admin.id } })).revokedAt).toBeNull();
    expect((await rotateKey(body({ graceHours: 0, confirm: PROOF }), ctx(admin.id))).status).toBe(201);
    expect((await rotateKey(body({ graceHours: 24 }), ctx(id))).status).toBe(201);
    expect((await patchKey(body({ scopes: ["read", "admin"], confirm: PROOF }), ctx(id))).status).toBe(200);
  });

  it("nach zu vielen falschen Passwoertern antwortet die Route mit Wartezeit", async () => {
    const wrong = () => createKey(body({ name: "Alles", scopes: ["admin"], confirm: { password: "falsch" } }));
    for (let i = 0; i < LOCK_THRESHOLD; i++) await wrong();
    const res = await createKey(body({ name: "Alles", scopes: ["admin"], confirm: PROOF }));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("nur die Verbindung mit „Unwiderrufliches“ braucht den Nachweis, und das Passwort bleibt in der Route", async () => {
    const decision = (d: object) => ({ request: {}, decision: d });
    const full = { allow: true, access: "WRITE", irreversible: true };
    expect((await connect(body(decision(full)))).status).toBe(403);
    expect(decided).not.toHaveBeenCalled();
    for (const d of [{ allow: false }, { allow: true, access: "READ", irreversible: true }, { allow: true, access: "WRITE", irreversible: false }]) expect((await connect(body(decision(d)))).status).toBe(200);
    expect((await connect(body({ ...decision(full), confirm: PROOF }))).status).toBe(200);
    expect(decided).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(decided.mock.calls as unknown[])).not.toContain(PASSWORD);
  });
});
