/**
 * Belegtyp und erweiterte Kopfdaten (Backend): Typwechsel, Pflichtnummer je Typ, Summenprobe,
 * Ausleseergebnis im Protokoll, Listenfilter, Spalte belegtyp. Testjahr 2411.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { dbInternal } from "@/lib/db";
import { receiveIncomingInvoice } from "@/domain/incoming/receive";
import { changeIncomingStatus } from "@/domain/incoming/status";
import { updateIncomingInvoice } from "@/domain/incoming/update";
import { getIncomingInvoiceDetail, listIncomingInvoices } from "@/domain/incoming/list";
import { buildIncomingHandoverFile, removeIncomingHandoverFile } from "@/domain/incoming/handover";
import { IncomingWorkflowError } from "@/domain/incoming/errors";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHnOcQAAAAABJRU5ErkJggg==", "base64");
const fx = (n: string) => fs.readFileSync(path.resolve(__dirname, "../fixtures/incoming", n));
const actor = "tester";
const NOW = new Date("2411-05-04T10:00:00.000Z");
const IBAN = "DE02120300000000202051";
let orgA = "";
let orgB = "";
let n = 0;

const mkOrg = async (name: string): Promise<string> =>
  (await dbInternal.organization.create({ data: { legalName: `Belegtyp ${name} GmbH`, addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
const png = (): Buffer => Buffer.concat([PNG, Buffer.from(`variant-2411-${(n += 1)}`)]);
const rcv = async (org: string, docType?: "INVOICE" | "RECEIPT" | "CREDIT_NOTE" | "OWN_RECEIPT" | "OTHER"): Promise<string> =>
  (await receiveIncomingInvoice(org, png(), { fileName: "scan.png", channel: "UPLOAD", actor, now: NOW, ...(docType ? { docType } : {}) })).id;
const manual = (over: Record<string, unknown> = {}) => ({
  supplierName: "Kiosk Muster",
  issueDate: "2411-05-01",
  grossCents: 11900,
  currency: "EUR",
  ...over,
});
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "OK";
  } catch (e) {
    return e instanceof IncomingWorkflowError ? e.code : `OTHER:${String(e)}`;
  }
};
const lastLog = async (org: string, id: string): Promise<Record<string, unknown>> => {
  const row = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: org, entity: "INCOMING_INVOICE", entityId: id }, orderBy: { id: "desc" }, select: { diffJson: true } });
  return JSON.parse(String(row.diffJson)) as Record<string, unknown>;
};

beforeAll(async () => {
  orgA = await mkOrg("A");
  orgB = await mkOrg("B");
});

describe("Belegtyp aendern", () => {
  it("in NEW erlaubt, im ChangeLog als from/to; in APPROVED gesperrt", async () => {
    const id = await rcv(orgA);
    const r = await updateIncomingInvoice(orgA, id, { docType: "RECEIPT" }, actor, NOW);
    expect(r.docType).toBe("RECEIPT");
    expect((await lastLog(orgA, id)).docType).toEqual({ from: "INVOICE", to: "RECEIPT" });
    await updateIncomingInvoice(orgA, id, { manual: manual() }, actor, NOW);
    for (const action of ["CHECK", "APPROVE"] as const) await changeIncomingStatus(orgA, id, { action }, actor, NOW);
    expect(await code(updateIncomingInvoice(orgA, id, { docType: "OTHER" }, actor, NOW))).toBe("STATUS_LOCKED");
    // gleicher Wert ist kein Wechsel
    expect((await updateIncomingInvoice(orgA, id, { docType: "RECEIPT" }, actor, NOW)).docType).toBe("RECEIPT");
  });

  it("E-Rechnung: nur der aus der Datei folgende Typ", async () => {
    const id = (await receiveIncomingInvoice(orgA, fx("gen-base-ubl.xml"), { fileName: "l.xml", channel: "UPLOAD", actor, now: NOW })).id;
    expect(await code(updateIncomingInvoice(orgA, id, { docType: "RECEIPT" }, actor, NOW))).toBe("DOC_TYPE_FROM_FILE");
    expect((await updateIncomingInvoice(orgA, id, { docType: "INVOICE" }, actor, NOW)).docType).toBe("INVOICE");
  });
});

describe("Kopfdaten von Hand", () => {
  it("Quittung ohne Nummer ok, Rechnung ueber 250 EUR und Gutschrift ohne Nummer NUMBER_REQUIRED", async () => {
    const q = await rcv(orgA, "RECEIPT");
    expect(await code(updateIncomingInvoice(orgA, q, { manual: manual() }, actor, NOW))).toBe("OK");
    const eigen = await rcv(orgA, "OWN_RECEIPT");
    expect(await code(updateIncomingInvoice(orgA, eigen, { manual: manual() }, actor, NOW))).toBe("OK");
    const sonst = await rcv(orgA, "OTHER");
    expect(await code(updateIncomingInvoice(orgA, sonst, { manual: manual() }, actor, NOW))).toBe("OK");
    const inv = await rcv(orgA, "INVOICE");
    expect(await code(updateIncomingInvoice(orgA, inv, { manual: manual({ grossCents: 25001 }) }, actor, NOW))).toBe("NUMBER_REQUIRED");
    expect(await code(updateIncomingInvoice(orgA, inv, { manual: manual({ number: "R-1" }) }, actor, NOW))).toBe("OK");
    // Kleinbetragsrechnung (§ 33 UStDV): bis einschliesslich 250 EUR, in fremder Waehrung nicht
    expect(await code(updateIncomingInvoice(orgA, inv, { manual: manual({ grossCents: 100, currency: "USD" }) }, actor, NOW))).toBe("NUMBER_REQUIRED");
    expect(await code(updateIncomingInvoice(orgA, inv, { manual: manual({ grossCents: 25000 }) }, actor, NOW))).toBe("OK");
    const gu = await rcv(orgA, "CREDIT_NOTE");
    expect(await code(updateIncomingInvoice(orgA, gu, { manual: manual() }, actor, NOW))).toBe("NUMBER_REQUIRED");
  });

  it("Typwechsel auf Rechnung mit vorhandenen Kopfdaten ohne Nummer wird abgelehnt", async () => {
    const id = await rcv(orgA, "RECEIPT");
    await updateIncomingInvoice(orgA, id, { manual: manual({ grossCents: 25001 }) }, actor, NOW);
    expect(await code(updateIncomingInvoice(orgA, id, { docType: "INVOICE" }, actor, NOW))).toBe("NUMBER_REQUIRED");
  });

  it("Summenprobe: Netto + Steuer = Brutto, Zeilen summieren auf Netto/Steuer", async () => {
    const id = await rcv(orgA, "RECEIPT");
    const t = (over: Record<string, unknown>) => updateIncomingInvoice(orgA, id, { manual: manual(over) }, actor, NOW);
    expect(await code(t({ netCents: 10000, taxCents: 1800 }))).toBe("MANUAL_SUM_MISMATCH");
    expect(await code(t({ netCents: 10000, taxCents: 1900, taxes: [{ rateBasisPoints: 1900, netCents: 10000, taxCents: 1800 }] }))).toBe("MANUAL_SUM_MISMATCH");
    expect(await code(t({ netCents: 10000, taxCents: 1900, taxes: [{ rateBasisPoints: 1900, netCents: 9000, taxCents: 1900 }] }))).toBe("MANUAL_SUM_MISMATCH");
    expect(
      await code(
        t({
          netCents: 10000,
          taxCents: 1900,
          taxes: [
            { rateBasisPoints: 1900, netCents: 6000, taxCents: 1140 },
            { rateBasisPoints: 700, netCents: 4000, taxCents: 760 },
          ],
        }),
      ),
    ).toBe("OK");
    expect(await code(t({ netCents: 10000, taxCents: 1900, iban: "DE00 1234" }))).toMatch(/^OTHER/); // ungueltige IBAN: Zod
  });

  it("IBAN wird gespeichert, ibanConfirmed Standard false", async () => {
    const id = await rcv(orgA, "RECEIPT");
    await updateIncomingInvoice(orgA, id, { manual: manual({ iban: "DE02 1203 0000 0000 2020 51" }) }, actor, NOW);
    const d = await getIncomingInvoiceDetail(orgA, id, { ibanMode: "full" }, NOW);
    expect(d.manual).toMatchObject({ iban: IBAN, ibanConfirmed: false });
    expect(d.payment?.blockedBy).toBe("IBAN_UNCONFIRMED");
    expect(d.payment?.girocodes).toHaveLength(0);
    await updateIncomingInvoice(orgA, id, { manual: manual({ iban: IBAN, ibanConfirmed: true }) }, actor, NOW);
    const ok = await getIncomingInvoiceDetail(orgA, id, { ibanMode: "full" }, NOW);
    expect(ok.payment?.blockedBy).toBeNull();
    expect(ok.payment?.girocodes).toHaveLength(1);
    expect(ok.view.docType).toBe("RECEIPT");
    expect(ok.view.docTypeLabel).toBe("Quittung/Kassenbon");
    const masked = await getIncomingInvoiceDetail(orgA, id, { ibanMode: "masked" }, NOW);
    expect(masked.payment?.girocodes).toHaveLength(0);
    expect(masked.payment?.iban).not.toBe(IBAN);
  });
});

describe("Ausleseergebnis im Protokoll", () => {
  const mkExtraction = async (org: string, incomingId: string, suggestion: Record<string, unknown>): Promise<string> =>
    (
      await dbInternal.incomingExtraction.create({
        data: { orgId: org, incomingInvoiceId: incomingId, source: "PDF_TEXT", status: "OK", suggestionJson: JSON.stringify(suggestion), trigger: "MANUAL", createdBy: actor },
        select: { id: true },
      })
    ).id;
  const sug = (over: Record<string, unknown> = {}) => ({
    supplierName: "Kiosk Muster",
    supplierVatId: null,
    number: "K-77",
    issueDate: "2411-05-01",
    dueDate: null,
    currency: "EUR",
    grossCents: 11900,
    netCents: null,
    taxCents: null,
    taxes: [],
    iban: null,
    docType: "RECEIPT",
    ...over,
  });

  it("acceptedFields nennt nur Felder, deren gespeicherter Wert dem Vorschlag gleicht; Werte kommen nie aus dem Vorschlag", async () => {
    const id = await rcv(orgA, "RECEIPT");
    const ex = await mkExtraction(orgA, id, sug());
    await updateIncomingInvoice(orgA, id, { manual: manual({ number: "K-78", grossCents: 11900 }), extractionId: ex }, actor, NOW);
    const diff = await lastLog(orgA, id);
    expect(diff.suggestion).toEqual({
      extractionId: ex,
      source: "PDF_TEXT",
      acceptedFields: ["supplierName", "issueDate", "currency", "grossCents", "docType"],
    });
    const d = await getIncomingInvoiceDetail(orgA, id, { ibanMode: "full" }, NOW);
    expect(d.manual?.number).toBe("K-78");
  });

  it("acceptedFields wertet auch das neueste Ergebnis anderer Quellen aus (Vorschlag aus mehreren Ergebnissen)", async () => {
    const id = await rcv(orgA, "RECEIPT");
    const local = await mkExtraction(orgA, id, sug({ number: null, iban: null }));
    const ai = (
      await dbInternal.incomingExtraction.create({
        data: { orgId: orgA, incomingInvoiceId: id, source: "AI", status: "OK", suggestionJson: JSON.stringify(sug({ number: "K-90", iban: IBAN })), trigger: "MANUAL", createdBy: actor },
        select: { id: true },
      })
    ).id;
    await updateIncomingInvoice(orgA, id, { manual: manual({ number: "K-90", iban: IBAN }), extractionId: local }, actor, NOW);
    const diff = await lastLog(orgA, id);
    expect(diff.suggestion).toEqual({
      extractionId: local,
      source: "PDF_TEXT",
      acceptedFields: ["supplierName", "number", "issueDate", "currency", "grossCents", "iban", "docType"],
      alsoFromExtractionIds: [ai],
    });
  });

  it("fremde Rechnung oder fremde Organisation: EXTRACTION_NOT_FOUND", async () => {
    const a = await rcv(orgA, "RECEIPT");
    const other = await rcv(orgA, "RECEIPT");
    const b = await rcv(orgB, "RECEIPT");
    const exOther = await mkExtraction(orgA, other, sug());
    const exB = await mkExtraction(orgB, b, sug());
    expect(await code(updateIncomingInvoice(orgA, a, { manual: manual(), extractionId: exOther }, actor, NOW))).toBe("EXTRACTION_NOT_FOUND");
    expect(await code(updateIncomingInvoice(orgA, a, { manual: manual(), extractionId: exB }, actor, NOW))).toBe("EXTRACTION_NOT_FOUND");
    expect(await code(updateIncomingInvoice(orgA, a, { manual: manual(), extractionId: "gibts-nicht" }, actor, NOW))).toBe("EXTRACTION_NOT_FOUND");
  });
});

describe("Liste und Exporte", () => {
  it("Filter docType in der Liste", async () => {
    const org = await mkOrg("Liste");
    const r = await rcv(org, "RECEIPT");
    await rcv(org, "OTHER");
    await rcv(org);
    const all = await listIncomingInvoices(org, {}, NOW);
    expect(all.total).toBe(3);
    const only = await listIncomingInvoices(org, { docType: "RECEIPT" }, NOW);
    expect(only.rows.map((x) => x.id)).toEqual([r]);
    expect(only.rows[0]?.docType).toBe("RECEIPT");
  });

  it("Uebergabe-CSV: belegtyp ist die letzte Spalte", async () => {
    const org = await mkOrg("Uebergabe");
    const id = await rcv(org, "OWN_RECEIPT");
    await updateIncomingInvoice(org, id, { manual: manual() }, actor, NOW);
    const r = await buildIncomingHandoverFile(org, { from: "2411-05-04", to: "2411-05-04" });
    try {
      const csv = execFileSync("unzip", ["-p", r.path, "eingangsrechnungen.csv"]).toString("utf8");
      const [head, row] = csv.split("\r\n");
      expect(head?.endsWith(";belegtyp")).toBe(true);
      expect(row?.endsWith(";OWN_RECEIPT")).toBe(true);
    } finally {
      await removeIncomingHandoverFile(r.path);
    }
  });
});

describe("IBAN-Wechsel bei Hand- und KI-IBANs", () => {
  const IBAN_OTHER = "DE89370400440532013000";
  const at = (m: number) => new Date(NOW.getTime() + m * 60_000);
  async function receiveManual(org: string, minute: number, over: Record<string, unknown>): Promise<string> {
    const r = await receiveIncomingInvoice(org, png(), { fileName: "scan.png", channel: "UPLOAD", actor, now: at(minute), docType: "RECEIPT" });
    await updateIncomingInvoice(org, r.id, { manual: manual(over) }, actor, at(minute));
    return r.id;
  }
  const warning = async (org: string, id: string) => (await getIncomingInvoiceDetail(org, id, { ibanMode: "full" }, NOW)).ibanWarning;

  it("zwei Handbelege desselben Lieferanten (Name) mit verschiedener IBAN: IBAN_CHANGED mit Vorgaenger", async () => {
    const org = await mkOrg("IbanName");
    const a = await receiveManual(org, 1, { supplierName: "Wechsel Kiosk", iban: IBAN, ibanConfirmed: true });
    const b = await receiveManual(org, 2, { supplierName: "Wechsel Kiosk", iban: IBAN_OTHER, ibanConfirmed: true });
    const c = await receiveManual(org, 3, { supplierName: "Wechsel Kiosk", iban: IBAN_OTHER });
    expect((await warning(org, a))?.code).toBe("FIRST_IBAN");
    const w = await warning(org, b);
    expect(w?.code).toBe("IBAN_CHANGED");
    expect(w?.previous).toMatchObject({ id: a, iban: IBAN });
    expect(await warning(org, c)).toBeNull();
    // Anderer Lieferant: kein Vergleich.
    const other = await receiveManual(org, 4, { supplierName: "Voellig Anders", iban: IBAN_OTHER });
    expect((await warning(org, other))?.code).toBe("FIRST_IBAN");
  });

  it("unbestaetigte fruehere IBAN ist keine Referenz: die naechste abweichende IBAN gilt als erste bekannte", async () => {
    const org = await mkOrg("IbanUnbest");
    const a = await receiveManual(org, 1, { supplierName: "Fremd Kiosk", iban: IBAN });
    const b = await receiveManual(org, 2, { supplierName: "Fremd Kiosk", iban: IBAN_OTHER, ibanConfirmed: true });
    const c = await receiveManual(org, 3, { supplierName: "Fremd Kiosk", iban: IBAN });
    expect((await warning(org, a))?.code).toBe("FIRST_IBAN");
    expect((await warning(org, b))?.code).toBe("FIRST_IBAN");
    expect((await warning(org, b))?.previous).toBeNull();
    // Die bestaetigte IBAN B ist Referenz: der Wechsel zurueck auf A wird gewarnt.
    const w = await warning(org, c);
    expect(w?.code).toBe("IBAN_CHANGED");
    expect(w?.previous?.id).toBe(b);
  });

  it("Schluessel USt-IdNr. aus der Erfassung: gleiche USt-IdNr. bei anderem Namen und anderer IBAN", async () => {
    const org = await mkOrg("IbanVat");
    const a = await receiveManual(org, 1, { supplierName: "Alpha", supplierVatId: "DE123456789", iban: IBAN, ibanConfirmed: true });
    const b = await receiveManual(org, 2, { supplierName: "Beta", supplierVatId: "DE123456789", iban: IBAN_OTHER });
    expect((await warning(org, b))?.previous?.id).toBe(a);
    expect((await warning(org, b))?.code).toBe("IBAN_CHANGED");
  });
});
