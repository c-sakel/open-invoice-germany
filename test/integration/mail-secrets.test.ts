/** Geheimnisse rund um E-Mails: Angebotslinks stehen in keinem Protokoll, das SMTP-Passwort bleibt bei seinem Server. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createBusinessDocument } from "@/domain/document/create";
import { saveDocumentSettings } from "@/domain/document/settings";
import { loadMailSettings, saveMailSettings } from "@/domain/email/settings";
import { prefillEmail } from "@/domain/email/compose";
import { sendDocumentEmail } from "@/domain/email/send";
import { createWebhookEndpoint } from "@/domain/webhook/endpoints";
import { serializeEmailLog } from "@/api/serializers/email-log";
import { createMemoryProvider } from "@/lib/mail/memory";

const TOKEN = /\/angebot\/[A-Za-z0-9_-]{43}/;
const base = { host: "mail.example.org", port: 587, security: "STARTTLS" as const, username: "post", fromName: "Geheim GmbH", fromEmail: "post@example.org", defaultCc: "", defaultBcc: "", copyToSelf: false };
const before = process.env.APP_BASE_URL;
let orgId: string;
let customerId: string;

beforeAll(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  process.env.APP_BASE_URL = "https://instanz.example.org";
  orgId = (await dbInternal.organization.create({ data: { legalName: "Geheim GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin", email: "post@example.org" } })).id;
  await ensureOrgMasterdata(dbInternal, orgId);
  await saveMailSettings(orgId, { ...base, password: "geheim-123" });
  await saveDocumentSettings(orgId, { shareLinkDefaultOn: true });
  customerId = (await dbInternal.customer.create({ data: { orgId, name: "Kunde", addressLine1: "Weg 2", postalCode: "10115", city: "Berlin", type: "BUSINESS", email: "kunde@example.org" } })).id;
});
afterAll(() => {
  if (before === undefined) delete process.env.APP_BASE_URL;
  else process.env.APP_BASE_URL = before;
});

describe("Angebotslink", () => {
  it("steht in der Mail, aber weder im Protokoll noch in API und Webhook; der Wiederversand setzt ihn wieder ein", async () => {
    await createWebhookEndpoint(orgId, { url: "https://93.184.216.34/hook", events: ["email.sent"] });
    const quote = await createBusinessDocument(
      orgId,
      { kind: "ANGEBOT", customerId, taxScheme: "REGULAR", currency: "EUR", lines: [{ description: "Beratung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S", discountPermille: 0 }] },
      { now: new Date() },
    );
    const pre = await prefillEmail(orgId, { docType: "ANGEBOT", docId: quote.id });
    const link = TOKEN.exec(pre.body)![0];
    const provider = createMemoryProvider();
    await sendDocumentEmail(orgId, "system", { docType: "ANGEBOT", docId: quote.id, to: "kunde@example.org", cc: "", bcc: "", subject: pre.subject, body: pre.body }, [], provider);
    expect(JSON.stringify(provider.sent)).toContain(link);

    const log = await dbInternal.emailLog.findFirstOrThrow({ where: { orgId, docId: quote.id } });
    expect(log.bodySnapshot).toContain("[Angebotslink]");
    expect(log.bodySnapshot).not.toMatch(TOKEN);
    const hooks = await dbInternal.webhookDelivery.findMany({ where: { orgId, event: "email.sent" } });
    expect(hooks).toHaveLength(1);
    expect(hooks[0]!.dataJson).not.toMatch(TOKEN);

    expect((await prefillEmail(orgId, { logId: log.id })).body).toContain(link);
    const old = await dbInternal.emailLog.update({ where: { id: log.id }, data: { bodySnapshot: pre.body } });
    expect(JSON.stringify(serializeEmailLog(old))).not.toMatch(TOKEN);
  });
});

describe("SMTP-Passwort", () => {
  it("bleibt bei gleichem Ziel erhalten und entfaellt bei anderem Server, Port, Benutzer oder anderer Sicherheit", async () => {
    await saveMailSettings(orgId, { ...base, fromName: "Neuer Name" });
    expect((await loadMailSettings(orgId))!.password).toBe("geheim-123");
    for (const other of [{ host: "fremd.example.net" }, { port: 2525 }, { username: "anders" }, { security: "NONE" as const }]) {
      await saveMailSettings(orgId, { ...base, password: "geheim-123" });
      await saveMailSettings(orgId, { ...base, ...other });
      expect((await loadMailSettings(orgId))!.password, JSON.stringify(other)).toBeFalsy();
    }
  });
});
