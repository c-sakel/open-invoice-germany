/**
 * Angebotslink und Gueltigkeit: der letzte Gueltigkeitstag zaehlt ganz (Berliner Kalendertag), abgelaufene
 * Angebote bekommen keinen neuen Link, das Kundenportal zeigt den Betrag des Belegs inklusive Rundung.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createBusinessDocument } from "@/domain/document/create";
import { effectiveQuoteStatus } from "@/domain/document/status";
import { listQuotes } from "@/domain/document/list";
import { saveMailSettings } from "@/domain/email/settings";
import { saveDocumentSettings } from "@/domain/document/settings";
import { prefillEmail } from "@/domain/email/compose";
import { createShareLink, resolveShareToken, ShareLinkError } from "@/domain/quote-share/link";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { updateNumberRange } from "@/domain/numbering/ranges";
import { createPortalLink, resolvePortalToken } from "@/domain/portal/link";
import { savePortalSettings } from "@/domain/portal/settings";
import { loadPortalView } from "@/domain/portal/view";
import type { CreateInvoiceInput } from "@/schemas";

const ISSUED = new Date("2057-07-01T10:00:00.000Z");
const VALID_UNTIL = new Date("2057-07-10T00:00:00.000Z");
const LAST_DAY = new Date("2057-07-10T21:30:00.000Z"); // 23:30 Uhr in Berlin (Sommerzeit)
const NEXT_DAY = new Date("2057-07-10T22:30:00.000Z"); // 00:30 Uhr am 11.07. in Berlin
const line = { description: "Beratung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 10000, taxRate: 19 as const, taxCategory: "S" as const, discountPermille: 0 };
let orgId: string;
let customerId: string;
const originalBaseUrl = process.env.APP_BASE_URL;

const quote = (validUntil: Date, now = ISSUED) =>
  createBusinessDocument(orgId, { kind: "ANGEBOT", customerId, taxScheme: "REGULAR", currency: "EUR", validUntil, lines: [line] }, { now });

beforeAll(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  process.env.APP_BASE_URL = "https://instanz.example.org";
  const org = await dbInternal.organization.create({
    data: { legalName: "Fristtest GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin", vatId: "DE111222333", taxNumber: "1", email: "org@example.org" },
  });
  orgId = org.id;
  await ensureOrgMasterdata(dbInternal, orgId);
  for (const [type, prefix] of [["INVOICE", "AAL-"], ["DUNNING", "AALM-"]] as const) {
    await updateNumberRange(orgId, type, { pattern: "{PREFIX}{SEQ:5}", prefix, seqPadding: 5, yearlyReset: false, nextValue: 1 }, "system");
  }
  await saveMailSettings(orgId, { host: "localhost", port: 2525, security: "NONE", fromName: "Fristtest GmbH", fromEmail: "rechnung@example.org", defaultCc: "", defaultBcc: "", copyToSelf: false });
  await saveDocumentSettings(orgId, { shareLinkDefaultOn: true });
  const c = await dbInternal.customer.create({
    data: { orgId, name: "Kunde GmbH", addressLine1: "Marktplatz 1", postalCode: "20095", city: "Hamburg", type: "BUSINESS", email: "kunde@example.org" },
  });
  customerId = c.id;
});

afterAll(() => {
  if (originalBaseUrl === undefined) delete process.env.APP_BASE_URL;
  else process.env.APP_BASE_URL = originalBaseUrl;
});

describe("letzter Gueltigkeitstag", () => {
  it("Status, Liste und Link gelten bis 24 Uhr Berliner Zeit und enden danach gemeinsam", async () => {
    const q = await quote(VALID_UNTIL);
    const { token } = await createShareLink(orgId, q.id, {}, { now: ISSUED });
    const ids = async (status: "DRAFT" | "EXPIRED", now: Date) => (await listQuotes(orgId, { status }, now)).rows.map((r) => r.id);

    expect(effectiveQuoteStatus(q, LAST_DAY)).toBe("DRAFT");
    expect(await ids("DRAFT", LAST_DAY)).toContain(q.id);
    expect(await ids("EXPIRED", LAST_DAY)).not.toContain(q.id);
    expect(await resolveShareToken(token, LAST_DAY)).not.toBeNull();

    expect(effectiveQuoteStatus(q, NEXT_DAY)).toBe("EXPIRED");
    expect(await ids("DRAFT", NEXT_DAY)).not.toContain(q.id);
    expect(await ids("EXPIRED", NEXT_DAY)).toContain(q.id);
    expect(await resolveShareToken(token, NEXT_DAY)).toBeNull();
  });

  it("schon verschickte Links mit altem Ablauf (00:00 UTC des letzten Tages) gelten ebenfalls bis Tagesende", async () => {
    const q = await quote(VALID_UNTIL);
    const { link, token } = await createShareLink(orgId, q.id, {}, { now: ISSUED });
    await dbInternal.quoteShareLink.update({ where: { id: link.id }, data: { expiresAt: VALID_UNTIL } });
    expect(await resolveShareToken(token, LAST_DAY)).not.toBeNull();
    expect(await resolveShareToken(token, NEXT_DAY)).toBeNull();
  });
});

describe("abgelaufenes Angebot", () => {
  it("Vorbelegung legt keinen Link an, auch nicht bei Wiederholung; von Hand kommt eine klare Meldung", async () => {
    const q = await quote(new Date("2020-02-10T00:00:00.000Z"), new Date("2020-02-01T10:00:00.000Z"));
    for (let i = 0; i < 2; i++) {
      const pre = await prefillEmail(orgId, { docType: "ANGEBOT", docId: q.id });
      expect(pre.body).not.toContain("/angebot/");
    }
    expect(await dbInternal.quoteShareLink.count({ where: { quoteId: q.id } })).toBe(0);
    await expect(createShareLink(orgId, q.id, {})).rejects.toThrow(ShareLinkError);
    await expect(createShareLink(orgId, q.id, {})).rejects.toThrow(/Gültig bis/);
  });

  it("gueltiges Angebot: mehrfache Vorbelegung verwendet denselben Link", async () => {
    const q = await quote(new Date("2199-01-10T00:00:00.000Z"));
    const first = await prefillEmail(orgId, { docType: "ANGEBOT", docId: q.id });
    const second = await prefillEmail(orgId, { docType: "ANGEBOT", docId: q.id });
    expect(first.body).toContain("/angebot/");
    expect(second.body).toBe(first.body);
    expect(await dbInternal.quoteShareLink.count({ where: { quoteId: q.id } })).toBe(1);
  });
});

describe("Kundenportal", () => {
  it("zeigt den Bruttobetrag des Belegs inklusive Rundungsbetrag", async () => {
    const draft = await createDraftInvoice(orgId, {
      customerId, type: "INVOICE", taxScheme: "REGULAR", currency: "EUR", issueDate: ISSUED, deliveryDate: ISSUED, dueDate: ISSUED, lines: [{ ...line, discountCents: 0 }],
    } as CreateInvoiceInput);
    const inv = await finalizeInvoice(draft.id, { now: ISSUED });
    await dbInternal.invoice.update({ where: { id: inv.id }, data: { roundingCents: -1 } });
    await savePortalSettings(orgId, { enabled: true }, "system");
    const { url } = await createPortalLink(orgId, customerId, {}, { actor: "system", now: ISSUED, baseUrl: "https://instanz.example.org" });
    const link = await resolvePortalToken(url.split("/portal/")[1]!, ISSUED);
    const view = await loadPortalView(link!, ISSUED);
    expect(view.documents.find((d) => d.id === inv.id)?.grossCents).toBe(11899);
  });
});
