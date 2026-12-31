/**
 * Benutzerverwaltung: Einladung (einmalig, befristet, nur als Pruefsumme gespeichert), Rolle, Sperre, letzter Inhaber (auch bei
 * gleichzeitigen Anfragen), Mandantentrennung, Protokoll und Anmeldung.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { createSessionToken } from "@/lib/auth/session";
import { viewerFromToken } from "@/lib/auth/server";
import { attemptLogin } from "@/domain/auth/login";
import { acceptInvitation, hashInvitationToken, inspectInvitation, inviteUser, listInvitations, renewInvitation, revokeInvitation, sendInvitationMail } from "@/domain/auth/invitations";
import { confirmPasswordReset, hashResetToken, inspectResetToken } from "@/domain/auth/password-reset";
import { verifySecondFactor } from "@/domain/auth/two-factor";
import { LAST_OWNER_MESSAGE, accessEndFrom, accessUntilOf, listUsers, removeUser, setUserBlocked, updateUser } from "@/domain/auth/users";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { saveMailSettings } from "@/domain/email/settings";
import type { OutgoingMail } from "@/lib/mail/provider";

process.env.AUTH_SECRET ??= "test-secret-benutzerverwaltung-000001";
const PW = "ein-gutes-passwort";
const PW_HASH = hashPassword(PW);
const base = { addressLine1: "Weg 1", postalCode: "10115", city: "Berlin" };
let orgId: string;
let otherOrgId: string;
let owner: string;
let ip = 0;

const user = (email: string, role: string, data: Record<string, unknown> = {}) =>
  dbInternal.user.create({ data: { email, passwordHash: PW_HASH, role, orgId, ...data }, select: { id: true } }).then((u) => u.id);
const accept = (token: string, now?: Date) => acceptInvitation({ token, newPassword: PW, newPasswordRepeat: PW }, { ip: `10.0.0.${++ip}`, now });
const login = (email: string, now?: Date) => attemptLogin({ email, password: PW }, { ip: `10.1.0.${++ip}`, now });
const activeOwners = () => dbInternal.user.count({ where: { orgId, role: "INHABER", blockedAt: null } });
const log = () => dbInternal.changeLog.findMany({ where: { orgId, entity: { in: ["USER", "USER_INVITATION"] } }, orderBy: { id: "asc" }, select: { entity: true, action: true, actor: true, entityId: true, diffJson: true } });

beforeEach(async () => {
  // Frische Unternehmen je Fall; das aelteste gilt als eingerichtet.
  await dbInternal.userInvitation.deleteMany({});
  await dbInternal.user.deleteMany({});
  const created = await dbInternal.organization.findFirst({ orderBy: { createdAt: "asc" }, select: { createdAt: true } });
  const before = new Date((created?.createdAt ?? new Date("2020-01-01")).getTime() - 86_400_000);
  orgId = (await dbInternal.organization.create({ data: { legalName: "Muster GmbH", createdAt: before, ...base } })).id;
  otherOrgId = (await dbInternal.organization.create({ data: { legalName: "Zweite Muster GmbH", ...base } })).id;
  owner = await user("chefin@example.com", "INHABER");
});

describe("Einladung", () => {
  it("Annahme legt das Konto mit Rolle, Ablauf und 2FA-Pflicht an; Token nur als Pruefsumme", async () => {
    const inv = await inviteUser(orgId, { email: " Kanzlei@Example.com ", role: "STEUERBUERO", totpRequired: true, accessUntil: "2099-12-31" }, owner);
    expect(inv.email).toBe("kanzlei@example.com");
    const row = await dbInternal.userInvitation.findUniqueOrThrow({ where: { id: inv.id } });
    expect(row.tokenHash).toBe(hashInvitationToken(inv.token));
    expect(JSON.stringify(row)).not.toContain(inv.token);
    expect(await inspectInvitation(inv.token)).toEqual({ email: "kanzlei@example.com", role: "STEUERBUERO", totpRequired: true });

    expect(await accept(inv.token)).toEqual({ status: "ok" });
    const u = await dbInternal.user.findUniqueOrThrow({ where: { email: "kanzlei@example.com" } });
    expect([u.role, u.orgId, u.totpRequired, accessUntilOf(u.accessExpiresAt)]).toEqual(["STEUERBUERO", orgId, true, "2099-12-31"]);
    expect(await login("kanzlei@example.com")).toEqual({ status: "ok", userId: u.id });
    expect(await listInvitations(orgId)).toEqual([]);

    const entries = await log();
    expect(entries.map((e) => `${e.entity} ${e.action}`)).toEqual(["USER_INVITATION CREATE", "USER CREATE"]);
    expect(JSON.stringify(entries)).not.toContain(inv.token);
    expect(JSON.stringify(entries)).not.toContain(PW);
    expect((await verifyOrgChain(orgId, "CLI")).valid).toBe(true);
  });

  it("benutzt, abgelaufen, zurueckgezogen, ersetzt oder erfunden: ungueltig", async () => {
    const used = await inviteUser(orgId, { email: "a@example.com", role: "MITARBEIT" }, owner);
    await accept(used.token);
    expect(await accept(used.token)).toEqual({ status: "invalid_token" });
    expect(await inspectInvitation(used.token)).toBeNull();

    const late = await inviteUser(orgId, { email: "b@example.com", role: "MITARBEIT" }, owner);
    expect(await accept(late.token, late.expiresAt)).toEqual({ status: "invalid_token" });
    expect(await inspectInvitation(late.token, late.expiresAt)).toBeNull();
    expect(await inspectInvitation(late.token, new Date(late.expiresAt.getTime() - 1))).not.toBeNull();

    const fresh = await renewInvitation(orgId, late.id, owner);
    expect(await accept(late.token)).toEqual({ status: "invalid_token" });
    await revokeInvitation(orgId, late.id, owner);
    expect(await accept(fresh.token)).toEqual({ status: "invalid_token" });
    await expect(renewInvitation(orgId, late.id, owner)).rejects.toThrow("gibt es nicht mehr");

    const first = await inviteUser(orgId, { email: "c@example.com", role: "MITARBEIT" }, owner);
    await inviteUser(orgId, { email: "c@example.com", role: "STEUERBUERO" }, owner);
    expect(await accept(first.token)).toEqual({ status: "invalid_token" });
    expect(await accept("x".repeat(43))).toEqual({ status: "invalid_token" });
    expect(await dbInternal.user.count({ where: { orgId } })).toBe(2);
  });

  it("gleichzeitige Annahme legt genau ein Konto an", async () => {
    const inv = await inviteUser(orgId, { email: "a@example.com", role: "MITARBEIT" }, owner);
    const res = await Promise.allSettled([accept(inv.token), accept(inv.token), accept(inv.token)]);
    expect(res.filter((r) => r.status === "fulfilled" && r.value.status === "ok")).toHaveLength(1);
    expect(await dbInternal.user.count({ where: { email: "a@example.com" } })).toBe(1);
  });

  it("vergebene Adresse, schwaches Passwort und falsche Angaben werden abgelehnt", async () => {
    await expect(inviteUser(orgId, { email: "chefin@example.com", role: "MITARBEIT" }, owner)).rejects.toThrow("schon ein Konto");
    await expect(inviteUser(orgId, { email: "x@example.com", role: "ADMIN" as never }, owner)).rejects.toThrow();
    await expect(inviteUser(orgId, { email: "x@example.com", role: "INHABER", accessUntil: "2099-01-01" }, owner)).rejects.toThrow("nicht befristen");
    await expect(inviteUser(orgId, { email: "x@example.com", role: "STEUERBUERO", accessUntil: "2020-01-01" }, owner)).rejects.toThrow("heute oder später");
    const inv = await inviteUser(orgId, { email: "x@example.com", role: "MITARBEIT" }, owner);
    await expect(acceptInvitation({ token: inv.token, newPassword: "kurz", newPasswordRepeat: "kurz" }, { ip: "10.9.0.1" })).rejects.toThrow();
    // Adresse inzwischen vergeben: die Einladung ist nicht verbraucht.
    await user("x@example.com", "MITARBEIT");
    expect(await accept(inv.token)).toEqual({ status: "email_taken" });
    expect((await dbInternal.userInvitation.findUniqueOrThrow({ where: { id: inv.id } })).usedAt).toBeNull();
  });

  it("Versand ueber das eingerichtete Postfach, ohne Einrichtung ein klarer Hinweis", async () => {
    await expect(sendInvitationMail(orgId, { email: "a@example.com", role: "MITARBEIT", link: "https://rechnung.example.org/login/einladung/t" })).rejects.toThrow("nicht eingerichtet");
    await saveMailSettings(orgId, { host: "smtp.example.org", port: 587, security: "STARTTLS", username: "u", password: "p", fromName: "Muster GmbH", fromEmail: "rechnung@example.org" } as never);
    const sent: OutgoingMail[] = [];
    await sendInvitationMail(orgId, { email: "a@example.com", role: "MITARBEIT", link: "https://rechnung.example.org/login/einladung/t" }, { send: async (m: OutgoingMail) => (sent.push(m), { messageId: "1" }) } as never);
    expect(sent[0]!.to).toEqual(["a@example.com"]);
    expect(sent[0]!.text).toContain("https://rechnung.example.org/login/einladung/t");
    expect(await dbInternal.emailLog.count({ where: { orgId } })).toBe(0);
  });
});

describe("letzter Inhaber", () => {
  it("laesst sich nicht sperren, herabstufen oder entfernen, auch nicht von einem abgelaufenen Mitinhaber gedeckt", async () => {
    await user("gesperrt@example.com", "INHABER", { blockedAt: new Date() });
    await expect(setUserBlocked(orgId, owner, true, owner)).rejects.toThrow(LAST_OWNER_MESSAGE);
    await expect(updateUser(orgId, owner, { role: "MITARBEIT" }, owner)).rejects.toThrow(LAST_OWNER_MESSAGE);
    await expect(removeUser(orgId, owner, owner)).rejects.toThrow(LAST_OWNER_MESSAGE);
    expect(await activeOwners()).toBe(1);
    expect(await log()).toEqual([]);
  });

  it("zwei Inhaber nehmen sich gleichzeitig gegenseitig die Rechte: einer bleibt", async () => {
    for (let round = 0; round < 5; round++) {
      const a = await user(`a${round}@example.com`, "INHABER");
      const b = await user(`b${round}@example.com`, "INHABER");
      await dbInternal.user.deleteMany({ where: { orgId, id: { notIn: [a, b] } } });
      const ops = [
        [() => setUserBlocked(orgId, b, true, a), () => setUserBlocked(orgId, a, true, b)],
        [() => updateUser(orgId, b, { role: "MITARBEIT" }, a), () => updateUser(orgId, a, { role: "STEUERBUERO" }, b)],
        [() => removeUser(orgId, b, a), () => removeUser(orgId, a, b)],
        [() => removeUser(orgId, b, a), () => setUserBlocked(orgId, a, true, b)],
        [() => updateUser(orgId, b, { role: "MITARBEIT" }, a), () => removeUser(orgId, a, b)],
      ][round]!;
      const res = await Promise.allSettled(ops.map((f) => f()));
      expect(res.filter((r) => r.status === "fulfilled").length, `Runde ${round}`).toBeLessThanOrEqual(1);
      expect(await activeOwners(), `Runde ${round}`).toBeGreaterThanOrEqual(1);
    }
  });

  it("das eigene Konto schuetzt man vor sich selbst, die eigene 2FA-Pflicht darf man setzen", async () => {
    await user("zweite@example.com", "INHABER");
    await expect(setUserBlocked(orgId, owner, true, owner)).rejects.toThrow("eigene Konto");
    await expect(updateUser(orgId, owner, { role: "MITARBEIT" }, owner)).rejects.toThrow("eigene Konto");
    await updateUser(orgId, owner, { role: "INHABER", totpRequired: true }, owner);
    expect((await listUsers(orgId)).find((u) => u.id === owner)!.totpRequired).toBe(true);
  });
});

describe("Aenderungen", () => {
  it("Rollenwechsel und Sperre beenden Sitzungen sofort und stehen im Protokoll", async () => {
    const id = await user("m@example.com", "MITARBEIT");
    const t0 = await createSessionToken(id, null, 0);
    expect(await viewerFromToken(t0)).toMatchObject({ role: "MITARBEIT" });
    await updateUser(orgId, id, { role: "STEUERBUERO" }, owner);
    expect(await viewerFromToken(t0)).toBeNull();
    const t1 = await createSessionToken(id, null, 1);
    expect(await viewerFromToken(t1)).toMatchObject({ role: "STEUERBUERO" });
    await setUserBlocked(orgId, id, true, owner);
    expect(await viewerFromToken(t1)).toBeNull();
    await setUserBlocked(orgId, id, false, owner);
    expect(await viewerFromToken(t1)).toBeNull();
    // Ohne Aenderung kein Eintrag.
    await setUserBlocked(orgId, id, false, owner);
    await removeUser(orgId, id, owner);
    const entries = await log();
    expect(entries.map((e) => e.action)).toEqual(["UPDATE_ROLE", "BLOCK", "UNBLOCK", "DELETE"]);
    expect(entries.every((e) => e.actor === owner && e.entityId === id && e.diffJson.includes("m@example.com"))).toBe(true);
    expect(JSON.parse(entries[0]!.diffJson)).toMatchObject({ role: { from: "MITARBEIT", to: "STEUERBUERO" } });
  });

  it("nur ein aktiver Inhaber desselben Unternehmens darf verwalten", async () => {
    const m = await user("m@example.com", "MITARBEIT");
    const blocked = await user("alt@example.com", "INHABER", { blockedAt: new Date() });
    const foreign = await user("fremd@example.com", "INHABER", { orgId: otherOrgId });
    for (const actor of [m, blocked, foreign, "system"]) {
      await expect(inviteUser(orgId, { email: "x@example.com", role: "MITARBEIT" }, actor), actor).rejects.toThrow("Nur der Inhaber");
      await expect(updateUser(orgId, m, { role: "INHABER" }, actor), actor).rejects.toThrow("Nur der Inhaber");
    }
  });

  it("Mandantentrennung: fremde Konten und Einladungen sind unsichtbar und unveraenderlich", async () => {
    const foreignOwner = await user("fremd@example.com", "INHABER", { orgId: otherOrgId });
    const foreign = await user("fremd2@example.com", "MITARBEIT", { orgId: otherOrgId });
    const inv = await inviteUser(otherOrgId, { email: "neu@example.com", role: "MITARBEIT" }, foreignOwner);
    expect((await listUsers(orgId)).map((u) => u.email)).toEqual(["chefin@example.com"]);
    expect((await listUsers(otherOrgId)).map((u) => u.email)).toEqual(["fremd@example.com", "fremd2@example.com"]);
    expect(await listInvitations(orgId)).toEqual([]);
    for (const run of [() => setUserBlocked(orgId, foreign, true, owner), () => updateUser(orgId, foreign, { role: "INHABER" }, owner), () => removeUser(orgId, foreign, owner)]) await expect(run()).rejects.toThrow("nicht gefunden");
    await expect(revokeInvitation(orgId, inv.id, owner)).rejects.toThrow("gibt es nicht mehr");
    await expect(renewInvitation(orgId, inv.id, owner)).rejects.toThrow("gibt es nicht mehr");
    // Einladung in ein Unternehmen, das hier nicht eingerichtet ist, laesst sich nicht annehmen.
    expect(await accept(inv.token)).toEqual({ status: "invalid_token" });
  });

  it("wer als Inhaber gehen muss, hinterlaesst keine offenen Einladungen", async () => {
    const second = await user("zweite@example.com", "INHABER");
    const inv = await inviteUser(orgId, { email: "hintertuer@example.com", role: "INHABER" }, second);
    const keep = await inviteUser(orgId, { email: "bleibt@example.com", role: "MITARBEIT" }, owner);
    await updateUser(orgId, second, { role: "MITARBEIT" }, owner);
    expect(await accept(inv.token)).toEqual({ status: "invalid_token" });
    expect(await accept(keep.token)).toEqual({ status: "ok" });
  });
});

describe("Anmeldung", () => {
  it("gesperrt oder abgelaufen: auch mit richtigem Passwort keine Anmeldung, falsches Passwort verraet nichts", async () => {
    const end = accessEndFrom("2027-03-31")!;
    expect(end.toISOString()).toBe("2027-03-31T22:00:00.000Z");
    expect(accessUntilOf(end)).toBe("2027-03-31");
    await user("frist@example.com", "STEUERBUERO", { accessExpiresAt: end });
    expect((await login("frist@example.com", new Date(end.getTime() - 1))).status).toBe("ok");
    expect((await login("frist@example.com", end)).status).toBe("access_ended");
    await user("zu@example.com", "MITARBEIT", { blockedAt: new Date() });
    expect((await login("zu@example.com")).status).toBe("access_ended");
    expect((await attemptLogin({ email: "zu@example.com", password: "falsch" }, { ip: "10.2.0.1" })).status).toBe("invalid");
  });

  it("Sperre zwischen Passwort und 2FA-Code sowie alte Reset-Links helfen nicht", async () => {
    const id = await user("m@example.com", "MITARBEIT", { totpEnabledAt: new Date() });
    const token = "r".repeat(43);
    await dbInternal.passwordResetToken.create({ data: { userId: id, tokenHash: hashResetToken(token), expiresAt: new Date(Date.now() + 60_000) } });
    expect((await inspectResetToken(token)).valid).toBe(true);
    await dbInternal.user.update({ where: { id }, data: { blockedAt: new Date() } });
    expect((await verifySecondFactor({ uid: id, pwc: null }, { code: "123456" }, { ip: "10.2.0.2" })).status).toBe("expired");
    expect((await inspectResetToken(token)).valid).toBe(false);
    expect((await confirmPasswordReset({ token, newPassword: PW, newPasswordRepeat: PW }, { ip: "10.2.0.3" })).status).toBe("invalid_token");
  });
});
