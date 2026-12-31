/**
 * Phase 11c, Task 2 — POST /api/pdf/preview: Live-Vorschau eines UNGESPEICHERTEN
 * Editor-Entwurfs (Rechnung/Geschaeftsdokument/Lieferschein), OHNE DB-Schreibzugriff.
 * Nummer "ENTWURF", Wasserzeichen "VORSCHAU" auf jeder Seite; `internalNotes` duerfen NIE
 * im gerenderten PDF landen. `?compress=0` (nur bei NODE_ENV=test) liefert ein
 * unkomprimiertes PDF, das `pdf-parse` (alte pdf.js-Version) zuverlaessig parst.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
vi.mock("@/lib/org", () => ({
  getActiveOrg: async () => {
    if (!orgStore.id) throw new Error("no org");
    return {
      id: orgStore.id,
      legalName: "Preview Test GmbH",
      addressLine1: "A 1",
      addressLine2: null,
      postalCode: "1",
      city: "B",
      country: "DE",
      vatId: "DE123456789",
      taxNumber: null,
      email: null,
      phone: null,
      electronicAddress: null,
      iban: "DE02120300000000202051",
      bic: null,
      bankName: null,
      website: null,
      ownerName: null,
    };
  },
}));

import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { saveDocumentSettings } from "@/domain/document/settings";
import { POST as previewPost } from "@/app/api/pdf/preview/route";
import { resolveBuyerSnapshot } from "@/domain/document/snapshot-input";
import { Prisma } from "@/generated/prisma/client";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { createBusinessDocument } from "@/domain/document/create";
import { createInvoiceSchema } from "@/schemas";
import { loadEInvoiceData } from "@/lib/einvoice/load";
import { loadPdfTheme } from "@/domain/settings/theme";
import { renderInvoicePdf } from "@/lib/pdf/invoice-pdf";
import { parsePdf } from "../helpers/pdf-theme";

let orgId: string;
let customerId: string;

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Preview Test GmbH", addressLine1: "A 1", postalCode: "1", city: "B", vatId: "DE123456789", taxNumber: "74/1", iban: "DE02120300000000202051" },
  });
  orgId = org.id;
  orgStore.id = orgId;
  await ensureOrgMasterdata(dbInternal, orgId);
  const c = await dbInternal.customer.create({
    data: { orgId, name: "Vorschau Kunde AG", addressLine1: "K 1", postalCode: "2", city: "C", type: "BUSINESS", customerNumber: "K-74" },
  });
  customerId = c.id;
});

// `compress=0` NUR unter NODE_ENV=test wirksam (siehe Route) — macht das PDF fuer
// `pdf-parse` (buendelt eine sehr alte pdf.js-Version) zuverlaessig parsbar, unabhaengig
// davon, ob dieser Test-Prozess bereits andere PDFs geparst hat.
function req(body: unknown) {
  return new Request("http://localhost/api/pdf/preview?compress=0", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const line = { lineType: "ITEM", description: "Beratung", quantityMilli: 2000, unit: "HUR", unitNetPriceCents: 9500, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 };

describe("POST /api/pdf/preview", () => {
  it("rendert eine Rechnungsvorschau ohne DB-Schreibzugriff, mit ENTWURF und Wasserzeichen", async () => {
    const before = await dbInternal.invoice.count();
    const res = await previewPost(
      req({
        kind: "INVOICE",
        layoutId: "schlicht",
        payload: {
          customerId,
          type: "INVOICE",
          taxScheme: "REGULAR",
          currency: "EUR",
          subject: "Test",
          paymentTerms: "Zahlbar in 14 Tagen, {{customer.name}} dankt.",
          internalNotes: "GEHEIM-NOTIZ",
          lines: [line],
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { text, numpages } = await parsePdf(Buffer.from(await res.arrayBuffer()));
    expect(text).toContain("ENTWURF");
    expect(text).toContain("Vorschau Kunde AG");
    expect(text).toContain("Beratung");
    expect(text).toContain("Zahlbar in 14 Tagen, Vorschau Kunde AG dankt.");
    expect((text.match(/VORSCHAU/g) ?? []).length).toBeGreaterThanOrEqual(numpages);
    expect(text).not.toContain("GEHEIM");
    expect(await dbInternal.invoice.count()).toBe(before);
  });

  it("Angebot und Lieferschein rendern; 400 bei Zod-Fehler; 404 bei fremdem Kunden", async () => {
    const doc = await previewPost(req({ kind: "DOCUMENT", payload: { kind: "ANGEBOT", customerId, currency: "EUR", lines: [line] } }));
    expect(doc.status).toBe(200);
    const docParsed = await parsePdf(Buffer.from(await doc.arrayBuffer()));
    expect(docParsed.text).toContain("ENTWURF");
    expect((docParsed.text.match(/VORSCHAU/g) ?? []).length).toBeGreaterThanOrEqual(docParsed.numpages);

    const dn = await previewPost(req({ kind: "DELIVERY_NOTE", payload: { customerId, lines: [{ description: "Ware", quantityMilli: 3000, unit: "C62" }] } }));
    expect(dn.status).toBe(200);
    const dnParsed = await parsePdf(Buffer.from(await dn.arrayBuffer()));
    expect(dnParsed.text).toContain("ENTWURF");
    expect((dnParsed.text.match(/VORSCHAU/g) ?? []).length).toBeGreaterThanOrEqual(dnParsed.numpages);

    const bad = await previewPost(req({ kind: "INVOICE", payload: { customerId, lines: [] } }));
    expect(bad.status).toBe(400);
    const foreign = await previewPost(req({ kind: "INVOICE", payload: { customerId: "gibtsnicht", type: "INVOICE", currency: "EUR", lines: [line] } }));
    expect(foreign.status).toBe(404);
  });

  describe("Platzhalter in Kopf- und Fusstext (Phase 18a)", () => {
    let contactId: string;
    let otherContactId: string;
    beforeAll(async () => {
      contactId = (await dbInternal.contactPerson.create({ data: { orgId, customerId, firstName: "Erika", lastName: "Beispiel" } })).id;
      const other = await dbInternal.customer.create({
        data: { orgId, name: "Anderer Kunde GmbH", addressLine1: "X 1", postalCode: "3", city: "D", type: "BUSINESS" },
      });
      otherContactId = (await dbInternal.contactPerson.create({ data: { orgId, customerId: other.id, firstName: "Fremdname", lastName: "Fremd" } })).id;
    });

    it("Rechnung: Ansprechpartner, Nummer und Betrag werden aufgeloest, internalNotes nie", async () => {
      const res = await previewPost(
        req({
          kind: "INVOICE",
          payload: {
            customerId, type: "INVOICE", taxScheme: "REGULAR", currency: "EUR", contactPersonId: contactId,
            headerText: "Hallo {{contact.firstName}}, {{document.number}} über {{document.total}}",
            footerText: "{{gibt.esnicht}}Ende",
            internalNotes: "GEHEIM-18A",
            lines: [line],
          },
        }),
      );
      expect(res.status).toBe(200);
      const { text } = await parsePdf(Buffer.from(await res.arrayBuffer()));
      expect(text).toContain("Hallo Erika, ENTWURF über");
      expect(text).toMatch(/226,10/);
      expect(text).toContain("Ende");
      expect(text).not.toContain("{{");
      expect(text).not.toContain("GEHEIM-18A");
    });

    it("fremder Ansprechpartner: Platzhalter leer, kein Fremdname", async () => {
      const res = await previewPost(
        req({ kind: "INVOICE", payload: { customerId, type: "INVOICE", currency: "EUR", contactPersonId: otherContactId, headerText: "Hallo [{{contact.firstName}}|{{contact.name}}|{{customer.firstName}}|{{customer.lastName}}]", lines: [line] } }),
      );
      expect(res.status).toBe(200);
      const { text } = await parsePdf(Buffer.from(await res.arrayBuffer()));
      expect(text).toContain("Hallo [|||]");
      expect(text).not.toContain("Fremd");
    });

    it("ohne contactPersonId greift der Standard-Ansprechpartner des Kunden wie beim echten Beleg", async () => {
      const c = await dbInternal.customer.create({
        data: { orgId, name: "Standard Kunde AG", addressLine1: "S 1", postalCode: "4", city: "E", type: "BUSINESS" },
      });
      await dbInternal.contactPerson.create({ data: { orgId, customerId: c.id, firstName: "Standardina", lastName: "Muster", isDefault: true } });
      const res = await previewPost(
        req({ kind: "INVOICE", payload: { customerId: c.id, type: "INVOICE", currency: "EUR", headerText: "Hallo {{contact.firstName}}", lines: [line] } }),
      );
      expect(res.status).toBe(200);
      const { text } = await parsePdf(Buffer.from(await res.arrayBuffer()));
      expect(text).toContain("Hallo Standardina");
    });

    it("resolveBuyerSnapshot: fremde contactPersonId setzt keinen Namen im Snapshot", async () => {
      const customer = await dbInternal.customer.findFirstOrThrow({ where: { id: customerId, orgId } });
      const buyer = await resolveBuyerSnapshot(dbInternal, orgId, customer, otherContactId, null);
      expect(JSON.stringify(buyer)).not.toContain("Fremd");
      expect(buyer.contactName ?? null).toBe(customer.contactName);
    });

    it("Angebot (validUntil) und Lieferschein (customer.name)", async () => {
      const doc = await previewPost(
        req({ kind: "DOCUMENT", payload: { kind: "ANGEBOT", customerId, currency: "EUR", validUntil: "2031-03-15", headerText: "Gültig bis {{document.dueDate}}", lines: [line] } }),
      );
      const d = await parsePdf(Buffer.from(await doc.arrayBuffer()));
      expect(d.text).toContain("Gültig bis 15.03.2031");
      const dn = await previewPost(
        req({ kind: "DELIVERY_NOTE", payload: { customerId, headerText: "Für {{customer.name}}", lines: [{ description: "Ware", quantityMilli: 1000, unit: "C62" }] } }),
      );
      const n = await parsePdf(Buffer.from(await dn.arrayBuffer()));
      expect(n.text).toContain("Für Vorschau Kunde AG");
      expect(n.text).not.toContain("{{");
    });
  });

  describe("Live-Vorschau beim Schreiben", () => {
    /** Zeilenzahl aller Tabellen: die Vorschau darf nirgends etwas anlegen oder loeschen. */
    async function tableCounts(): Promise<Record<string, number>> {
      const client = dbInternal as unknown as Record<string, { count: () => Promise<number> }>;
      const out: Record<string, number> = {};
      for (const model of Object.keys(Prisma.ModelName)) {
        out[model] = await client[model.charAt(0).toLowerCase() + model.slice(1)]!.count();
      }
      return out;
    }
    const text = async (res: Response) => (await parsePdf(Buffer.from(await res.arrayBuffer()))).text;
    const invoicePayload = { customerId: "", type: "INVOICE", taxScheme: "REGULAR", currency: "EUR", lines: [line] };

    it("legt in keiner Tabelle etwas an, vergibt keine Nummer und ruft keinen fremden Dienst", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      const before = await tableCounts();
      const ranges = await dbInternal.numberRange.findMany({ where: { orgId }, orderBy: { id: "asc" } });
      const customer = await dbInternal.customer.findUniqueOrThrow({ where: { id: customerId } });
      const draftRow = await createDraftInvoice(orgId, createInvoiceSchema.parse({ ...invoicePayload, customerId }));
      const created = await tableCounts();
      for (const body of [
        { kind: "INVOICE", payload: { ...invoicePayload, customerId } },
        { kind: "INVOICE", payload: { ...invoicePayload, customerId, currency: "USD" } },
        { kind: "INVOICE", draftId: draftRow.id, payload: { ...invoicePayload, customerId, subject: "Nur Vorschau" } },
        { kind: "INVOICE", payload: invoicePayload },
        { kind: "DOCUMENT", payload: { kind: "ANGEBOT", customerId, lines: [line] } },
        { kind: "DELIVERY_NOTE", payload: { customerId, draft: true, lines: [{ description: "Ware", quantityMilli: 1000, unit: "C62" }] } },
      ]) {
        expect((await previewPost(req(body))).status).toBe(200);
      }
      expect(await tableCounts()).toEqual(created);
      expect(created.Invoice).toBe(before.Invoice! + 1);
      expect(await dbInternal.numberRange.findMany({ where: { orgId }, orderBy: { id: "asc" } })).toEqual(ranges);
      expect(await dbInternal.customer.findUniqueOrThrow({ where: { id: customerId } })).toEqual(customer);
      expect((await dbInternal.invoice.findUniqueOrThrow({ where: { id: draftRow.id } })).updatedAt).toEqual(draftRow.updatedAt);
      expect(fetchSpy).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });

    it("zeigt dasselbe wie die festgeschriebene Rechnung (Datum, Zahlungsziel, Skonto, Rabatt, Adresse, Texte)", async () => {
      const c = await dbInternal.customer.create({
        data: {
          orgId, name: "Gleich GmbH", addressLine1: "Hauptweg 1", postalCode: "10115", city: "Berlin", type: "BUSINESS",
          defaultPaymentTermsDays: 21, defaultDiscountPermille: 100, orderReference: "BEST-77",
        },
      });
      await dbInternal.customerAddress.create({
        data: { orgId, customerId: c.id, type: "BILLING", isDefault: true, label: "Rechnung", addressLine1: "Postfach 99", postalCode: "20095", city: "Hamburg", countryCode: "DE" },
      });
      const payload = {
        ...invoicePayload, customerId: c.id, issueDate: "2026-03-10", deliveryStart: "2026-02-01", deliveryEnd: "2026-02-28",
        skonto1Permille: 20, skonto1Days: 7, headerText: "Guten Tag {{customer.name}}",
      };
      const saved = await createDraftInvoice(orgId, createInvoiceSchema.parse(payload));
      const issued = await finalizeInvoice(saved.id, { now: new Date("2026-03-10T10:00:00Z") });
      const theme = await loadPdfTheme(orgId, null, "INVOICE");
      theme.compress = false;
      theme.watermark = "VORSCHAU";
      const real = (await loadEInvoiceData(saved.id, orgId))!.data;
      const expected = (await parsePdf(await renderInvoicePdf(real, theme))).text.replaceAll(issued.number!, "ENTWURF");
      const shown = await text(await previewPost(req({ kind: "INVOICE", payload })));
      expect(shown).toBe(expected);
      for (const part of ["10.03.2026", "31.03.2026", "Postfach 99", "BEST-77", "17.03.2026", "Guten Tag Gleich GmbH", "203,49"]) expect(shown).toContain(part);
      expect(shown).not.toContain("Hauptweg 1");
    });

    it("Entwurf bearbeiten: leere Felder bleiben leer, statt Vorgaben des Kunden zu zeigen", async () => {
      const c = await dbInternal.customer.create({
        data: { orgId, name: "Vorgabe GmbH", addressLine1: "V 1", postalCode: "5", city: "F", type: "BUSINESS", orderReference: "VORGABE-1", paymentTermsText: "Vorgabetext" },
      });
      const payload = { ...invoicePayload, customerId: c.id };
      const saved = await createDraftInvoice(orgId, createInvoiceSchema.parse(payload));
      const fresh = await text(await previewPost(req({ kind: "INVOICE", payload })));
      expect(fresh).toContain("VORGABE-1");
      const editing = await text(await previewPost(req({ kind: "INVOICE", draftId: saved.id, payload })));
      expect(editing).not.toContain("VORGABE-1");
      expect(editing).not.toContain("Vorgabetext");
    });

    it("ohne Kunden steht ein Platzhalter statt eines Fehlers", async () => {
      for (const body of [
        { kind: "INVOICE", payload: invoicePayload },
        { kind: "DOCUMENT", payload: { kind: "ANGEBOT", customerId: "", lines: [line] } },
        { kind: "DELIVERY_NOTE", payload: { lines: [{ description: "Ware", quantityMilli: 1000, unit: "C62" }] } },
      ]) {
        const res = await previewPost(req(body));
        expect(res.status).toBe(200);
        expect(await text(res)).toContain("Kunde noch nicht ausgewählt");
      }
    });

    it("Kleinunternehmer: Vorschau ohne Umsatzsteuer", async () => {
      const shown = await text(await previewPost(req({
        kind: "INVOICE",
        payload: { ...invoicePayload, customerId, taxScheme: "KLEINUNTERNEHMER", notes: "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.", lines: [{ ...line, taxRate: 0, taxCategory: "E" }] },
      })));
      expect(shown).toContain("190,00");
      expect(shown).not.toContain("226,10");
      expect(shown).not.toContain("19 %");
    });

    it("Mandantentrennung: fremder Kunde, Entwurf, Dokument, Lieferschein und Zahlungsweg ergeben 404", async () => {
      const other = await dbInternal.organization.create({ data: { legalName: "Fremde Firma GmbH", addressLine1: "F 1", postalCode: "9", city: "Z", taxNumber: "99/1" } });
      await ensureOrgMasterdata(dbInternal, other.id);
      const foreignCustomer = await dbInternal.customer.create({ data: { orgId: other.id, name: "Geheimkunde AG", addressLine1: "G 1", postalCode: "9", city: "Z", type: "BUSINESS" } });
      const foreignInvoice = await createDraftInvoice(other.id, createInvoiceSchema.parse({ ...invoicePayload, customerId: foreignCustomer.id }));
      const foreignDoc = await createBusinessDocument(other.id, { kind: "ANGEBOT", customerId: foreignCustomer.id, lines: [line] });
      const foreignMethod = await dbInternal.paymentMethod.findFirstOrThrow({ where: { orgId: other.id } });
      const dnLines = [{ description: "Ware", quantityMilli: 1000, unit: "C62" }];
      for (const body of [
        { kind: "INVOICE", payload: { ...invoicePayload, customerId: foreignCustomer.id } },
        { kind: "INVOICE", draftId: foreignInvoice.id, payload: { ...invoicePayload, customerId } },
        { kind: "INVOICE", payload: { ...invoicePayload, customerId, paymentMethodId: foreignMethod.id } },
        { kind: "DOCUMENT", payload: { kind: "ANGEBOT", customerId: foreignCustomer.id, lines: [line] } },
        { kind: "DOCUMENT", draftId: foreignDoc.id, payload: { kind: "ANGEBOT", customerId, lines: [line] } },
        { kind: "DELIVERY_NOTE", payload: { customerId: foreignCustomer.id, lines: dnLines } },
        { kind: "DELIVERY_NOTE", draftId: "gibtsnicht", payload: { customerId, lines: dnLines } },
      ]) {
        const res = await previewPost(req(body));
        expect(res.status).toBe(404);
        expect(await res.text()).not.toContain("Geheimkunde");
      }
    });

    it("lehnt ungueltige und zu grosse Eingaben ab", async () => {
      const raw = (body: string, type = "application/json") =>
        previewPost(new Request("http://localhost/api/pdf/preview", { method: "POST", headers: { "content-type": type }, body }));
      expect((await raw("{kaputt")).status).toBe(400);
      expect((await raw("")).status).toBe(400);
      expect((await raw("{}", "text/plain")).status).toBe(415);
      expect((await previewPost(req({ kind: "MAHNUNG", payload: {} }))).status).toBe(400);
      expect((await previewPost(req({ kind: "INVOICE", payload: { ...invoicePayload, currency: "XXX1" } }))).status).toBe(400);
      expect((await previewPost(req({ kind: "INVOICE", payload: { ...invoicePayload, lines: Array(501).fill(line) } }))).status).toBe(400);
      const huge = await previewPost(req({ kind: "INVOICE", payload: { ...invoicePayload, notes: "x".repeat(1024 * 1024) } }));
      expect(huge.status).toBe(413);
      expect(((await huge.json()) as { error: string }).error).toContain("zu groß");
    });
  });

  // Fix Round 1, Wichtig — die Lieferschein-Vorschau muss dieselben Anzeige-Defaults wie
  // die echte Anlage (`createDeliveryNoteWithinTx`) verwenden: ohne Payload-Flag greift
  // `DocumentSettings.dnShowPrices`, nicht ein hart codiertes `true`. Bewusst als LETZTER
  // Test dieser Datei (mutiert die Org-weiten DocumentSettings dauerhaft).
  it("Lieferschein-Vorschau: dnShowPrices=false unterdrueckt die Netto-Spalte, ein explizites showPrices:true gewinnt trotzdem", async () => {
    await saveDocumentSettings(orgId, { dnShowPrices: false });
    const dnLine = { description: "Ware", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 500 };

    const withoutFlag = await previewPost(req({ kind: "DELIVERY_NOTE", payload: { customerId, lines: [dnLine] } }));
    expect(withoutFlag.status).toBe(200);
    const { text: textWithoutFlag } = await parsePdf(Buffer.from(await withoutFlag.arrayBuffer()));
    expect(textWithoutFlag).not.toContain("Netto");

    const withFlag = await previewPost(req({ kind: "DELIVERY_NOTE", payload: { customerId, showPrices: true, lines: [dnLine] } }));
    expect(withFlag.status).toBe(200);
    const { text: textWithFlag } = await parsePdf(Buffer.from(await withFlag.arrayBuffer()));
    expect(textWithFlag).toContain("Netto");
  });
});
