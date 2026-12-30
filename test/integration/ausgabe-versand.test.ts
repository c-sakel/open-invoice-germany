/**
 * Versand per E-Mail: Anhaenge aller Rechnungsarten, automatisches Festschreiben, Leitweg-ID am Beleg,
 * Sperre fuer Mahnungen zu bezahlten/stornierten Rechnungen.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createDraftInvoice } from "@/domain/invoice/create";
import { createBusinessDocument } from "@/domain/document/create";
import { createDownpaymentInvoice } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { recordPayment } from "@/domain/invoice/payment";
import { createDunning, DunningError } from "@/domain/dunning/create";
import { sendDunning } from "@/domain/dunning/send";
import { loadPostalDocument } from "@/domain/postal/document";
import { saveDocumentSettings } from "@/domain/document/settings";
import { saveMailSettings } from "@/domain/email/settings";
import { sendDocumentEmail } from "@/domain/email/send";
import { carryOverMailText, prefillEmail } from "@/domain/email/compose";
import { buildStandardAttachments, pickStandardAttachments, StandardAttachmentSelectionError } from "@/domain/email/attachments";
import { updateNumberRange } from "@/domain/numbering/ranges";
import { createMemoryProvider } from "@/lib/mail/memory";
import { recordPaymentSchema, type CreateInvoiceInput } from "@/schemas";
import type { SendEmailRawInput } from "@/schemas/email";

const NOW = new Date("2056-03-10T10:00:00.000Z");
let orgId: string;
let customerId: string;

beforeAll(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  const org = await dbInternal.organization.create({
    data: { legalName: "Versandtest GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin", vatId: "DE111222333", taxNumber: "1", iban: "DE89370400440532013000" },
  });
  orgId = org.id;
  await ensureOrgMasterdata(dbInternal, orgId);
  await updateNumberRange(orgId, "INVOICE", { pattern: "{PREFIX}{SEQ:5}", prefix: "AVT-", seqPadding: 5, yearlyReset: false, nextValue: 1 }, "system");
  await updateNumberRange(orgId, "CREDIT_NOTE", { pattern: "{PREFIX}{SEQ:5}", prefix: "AVTG-", seqPadding: 5, yearlyReset: false, nextValue: 1 }, "system");
  await updateNumberRange(orgId, "DUNNING", { pattern: "{PREFIX}{SEQ:5}", prefix: "AVTM-", seqPadding: 5, yearlyReset: false, nextValue: 1 }, "system");
  await saveMailSettings(orgId, { host: "localhost", port: 2525, security: "NONE", fromName: "Versandtest GmbH", fromEmail: "rechnung@example.org", defaultCc: "", defaultBcc: "", copyToSelf: false });
  const c = await dbInternal.customer.create({
    data: { orgId, name: "Kunde GmbH", addressLine1: "Marktplatz 1", postalCode: "20095", city: "Hamburg", type: "BUSINESS", email: "kunde@example.org" },
  });
  customerId = c.id;
});

const draft = (extra: Partial<CreateInvoiceInput> = {}) =>
  createDraftInvoice(orgId, {
    customerId, type: "INVOICE", taxScheme: "REGULAR", currency: "EUR", issueDate: NOW, deliveryDate: NOW, dueDate: NOW,
    lines: [{ description: "Beratung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
    ...extra,
  } as CreateInvoiceInput);

/** Entwurf einer Schlussrechnung aus Angebot mit einem festgeschriebenen Abschlag. */
async function finalDraft() {
  const quote = await createBusinessDocument(orgId, {
    kind: "ANGEBOT", customerId, taxScheme: "REGULAR", currency: "EUR",
    lines: [{ lineType: "ITEM", description: "Projekt", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 100000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
  }, { now: NOW });
  const dp = await createDownpaymentInvoice(orgId, { sourceType: "QUOTE", sourceId: quote.id, mode: "PERCENT", permille: 300 }, { now: NOW });
  await finalizeInvoice(dp.id, { now: NOW });
  return createFinalInvoice(orgId, { sourceType: "QUOTE", sourceId: quote.id }, { now: NOW });
}

async function mailInput(docId: string, extra: Partial<SendEmailRawInput> = {}): Promise<SendEmailRawInput> {
  const pre = await prefillEmail(orgId, { docType: "INVOICE", docId });
  return {
    docType: "INVOICE", docId, to: "kunde@example.org", cc: "", bcc: "", subject: pre.subject, body: pre.body, signature: pre.signature,
    standardAttachments: pre.defaultStandardAttachments, templateId: pre.templateId, ...extra,
  };
}

describe("P1: Standardanhaenge aller Rechnungsarten", () => {
  it.each(["PARTIAL", "DOWNPAYMENT", "CORRECTION", "FINAL"])("%s wird mit PDF vorbelegt und verschickt", async (type) => {
    const d = type === "FINAL" ? await finalDraft() : await draft();
    if (type !== "FINAL") await dbInternal.invoice.update({ where: { id: d.id }, data: { type } });
    const inv = await finalizeInvoice(d.id, { now: NOW });
    const provider = createMemoryProvider();
    const input = await mailInput(inv.id);
    expect(input.standardAttachments).toEqual([`${inv.number}.pdf`]);
    await sendDocumentEmail(orgId, "tester", input, [], provider);
    expect(provider.sent[0].attachments?.map((a) => a.filename)).toEqual([`${inv.number}.pdf`]);
    expect(provider.sent[0].attachments?.[0].content.subarray(0, 5).toString()).toBe("%PDF-");
  });
});

describe("P6: Leitweg-ID nur am Beleg", () => {
  it("bietet das XRechnung-XML an", async () => {
    const inv = await finalizeInvoice((await draft({ buyerReference: "04011000-1234512345-06" })).id, { now: NOW });
    const files = await buildStandardAttachments(orgId, "INVOICE", inv.id);
    expect(files.map((f) => f.filename)).toEqual([`${inv.number}.pdf`, `${inv.number}-xrechnung.xml`]);
    expect(files[1].content.toString("utf8")).toContain("04011000-1234512345-06");
  });
  it("ohne Leitweg-ID bleibt es beim PDF", async () => {
    const inv = await finalizeInvoice((await draft()).id, { now: NOW });
    expect(await buildStandardAttachments(orgId, "INVOICE", inv.id, { render: false })).toHaveLength(1);
  });
});

describe("V1: automatisches Festschreiben beim Senden", () => {
  beforeAll(() => saveDocumentSettings(orgId, { autoFinalizeOnSend: true }));

  it("schickt das festgeschriebene PDF und nennt die Nummer in Betreff und Text", async () => {
    const d = await draft();
    const input = await mailInput(d.id);
    expect(input.standardAttachments).toEqual(["Entwurf-ENTWURF.pdf"]);
    const provider = createMemoryProvider();
    const res = await sendDocumentEmail(orgId, "tester", input, [], provider);
    expect(res.status).toBe("SENT");
    const inv = await dbInternal.invoice.findUniqueOrThrow({ where: { id: d.id } });
    const mail = provider.sent[0];
    expect(mail.attachments?.map((a) => a.filename)).toEqual([`${inv.number}.pdf`]);
    expect(mail.subject).toContain(inv.number);
    expect(mail.text).toContain(inv.number);
    const log = await dbInternal.emailLog.findUniqueOrThrow({ where: { id: res.logId } });
    expect(log.subject).toContain(inv.number);
    // Genau der Text, den ein Versand der fertigen Rechnung vorbelegt haette.
    expect((await prefillEmail(orgId, { docType: "INVOICE", docId: d.id })).subject).toBe(mail.subject);
  });

  it("laesst eigenen Text des Nutzers stehen und zieht nur unveraenderte Vorlagenzeilen nach", async () => {
    const d = await draft();
    const base = await mailInput(d.id);
    const provider = createMemoryProvider();
    await sendDocumentEmail(orgId, "tester", { ...base, subject: "Mein Betreff", body: `${base.body}\nPS: Danke!` }, [], provider);
    const inv = await dbInternal.invoice.findUniqueOrThrow({ where: { id: d.id } });
    expect(provider.sent[0].subject).toBe("Mein Betreff");
    expect(provider.sent[0].text).toContain("PS: Danke!");
    expect(provider.sent[0].text).toContain(inv.number);
  });

  it("unbekannter Anhang: Abbruch vor dem Festschreiben, nichts gesendet", async () => {
    const d = await draft();
    const provider = createMemoryProvider();
    await expect(sendDocumentEmail(orgId, "tester", await mailInput(d.id, { standardAttachments: ["gibt-es-nicht.pdf"] }), [], provider)).rejects.toBeInstanceOf(StandardAttachmentSelectionError);
    expect(provider.sent).toHaveLength(0);
    expect((await dbInternal.invoice.findUniqueOrThrow({ where: { id: d.id } })).status).toBe("DRAFT");
    expect(await dbInternal.emailLog.count({ where: { orgId, docId: d.id } })).toBe(0);
  });

  it("gescheiterter Versand liefert den nachgezogenen Text fuer den zweiten Versuch", async () => {
    const d = await draft();
    const provider = createMemoryProvider();
    provider.failNext("abgelehnt", "NOT_SENT");
    const input = await mailInput(d.id);
    const first = await sendDocumentEmail(orgId, "tester", input, [], provider);
    const inv = await dbInternal.invoice.findUniqueOrThrow({ where: { id: d.id } });
    expect(first.finalizedText?.subject).toContain(inv.number);
    // Zweiter Klick im selben Dialog: Anhangsname noch vom Entwurf.
    await sendDocumentEmail(orgId, "tester", { ...input, ...first.finalizedText }, [], provider);
    expect(provider.sent[0].attachments?.map((a) => a.filename)).toEqual([`${inv.number}.pdf`]);
  });

  it("festgeschriebene Rechnung: fehlender Anhang bricht ab statt still zu senden", () => {
    const files = [{ filename: "R1.pdf", contentType: "application/pdf" }, { filename: "R1-xrechnung.xml", contentType: "application/xml" }];
    expect(pickStandardAttachments(files, ["Entwurf-ENTWURF.pdf"])).toEqual([files[0]]);
    expect(pickStandardAttachments(files, [])).toEqual([]);
    expect(() => pickStandardAttachments(files, ["R1.pdf", "R2.pdf"])).toThrow(StandardAttachmentSelectionError);
  });
});

describe("carryOverMailText", () => {
  it("ersetzt keine Leerzeilen und keine mehrdeutigen Zeilen", () => {
    expect(carryOverMailText("eigen\n\nNr. ", "\nNr. ", "x\nNr. 7")).toBe("eigen\n\nNr. 7");
    expect(carryOverMailText("eigen\na", "a\na", "1\n2")).toBe("eigen\na");
    expect(carryOverMailText("a\r\nb ", "a\nb ", "a\nb 7")).toBe("a\nb 7");
  });
});

describe("Z6/V3: Mahnung nur, solange etwas offen ist", () => {
  async function dunned() {
    const inv = await finalizeInvoice((await draft()).id, { now: NOW });
    const { dunning } = await createDunning(inv.id, { now: new Date("2056-04-20T10:00:00.000Z"), force: true });
    return { inv, dunning };
  }
  it.each(["bezahlt", "storniert"])("Rechnung inzwischen %s: E-Mail und Post gesperrt, kein Protokoll", async (what) => {
    const { inv, dunning } = await dunned();
    const pre = await prefillEmail(orgId, { docType: "DUNNING", docId: dunning.id });
    if (what === "bezahlt") await recordPayment(inv.id, recordPaymentSchema.parse({ amountCents: inv.grossTotalCents }));
    else await cancelInvoice(inv.id, { orgId, reason: "Test", now: NOW });
    const provider = createMemoryProvider();
    await expect(sendDunning(orgId, dunning.id, { actor: "tester", provider })).rejects.toBeInstanceOf(DunningError);
    await expect(
      sendDocumentEmail(orgId, "tester", { docType: "DUNNING", docId: dunning.id, to: "kunde@example.org", cc: "", bcc: "", subject: pre.subject, body: pre.body, standardAttachments: [] }, [], provider),
    ).rejects.toThrow(what === "bezahlt" ? /vollständig bezahlt/ : /storniert/);
    expect(provider.sent).toHaveLength(0);
    expect(await dbInternal.emailLog.count({ where: { orgId, docId: dunning.id } })).toBe(0);
    expect((await loadPostalDocument(orgId, "DUNNING", dunning.id)).statusProblems).toHaveLength(1);
  });
  it("offene Rechnung: Mahnung geht raus", async () => {
    const { dunning } = await dunned();
    const provider = createMemoryProvider();
    expect((await sendDunning(orgId, dunning.id, { actor: "tester", provider })).status).toBe("SENT");
    expect(provider.sent[0].attachments).toHaveLength(2);
  });
});
