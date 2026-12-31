/**
 * Belege ohne Betrag neu auslesen: Auswahl, Hintergrundlauf, Obergrenze, Schutz erfasster und gebuchter Belege, Mandantentrennung.
 * Belege aus dem Jahr 2024 (muss fuer das Auslesen in der Vergangenheit liegen), nie Netz.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { receiveIncomingInvoice } from "@/domain/incoming/receive";
import { getIncomingExtractions } from "@/domain/incoming/extract/read";
import { rereadState, startReread, waitForReread } from "@/domain/incoming/extract/reread";
import { makePdf } from "../helpers/belege-pdf";

const OLD = new Date("2024-01-05T10:00:00.000Z");
let orgId = "";
let otherOrg = "";
let seq = 0;

async function pdf(org: string, over: { total?: boolean } = {}): Promise<string> {
  seq++;
  const lines = ["Muster Werkzeug GmbH", "Musterstr. 1", "21335 Lüneburg", `Rechnungsnummer: R-${seq}`, "Rechnungsdatum: 2024/01/04", ...(over.total === false ? ["Vielen Dank für Ihren Einkauf bei uns im Markt"] : ["Rechnungsbetrag: 119,00 EUR"])];
  const file = await makePdf((doc) => {
    for (const l of lines) doc.text(l);
  });
  return (await receiveIncomingInvoice(org, file, { fileName: `alt-${seq}.pdf`, channel: "UPLOAD", actor: "tester", now: OLD })).id;
}
/** Zeile eines frueheren Laufs, der keinen Betrag gefunden hat. */
const oldRow = (incomingInvoiceId: string, suggestion: object | null = null) =>
  dbInternal.incomingExtraction.create({
    data: { orgId, incomingInvoiceId, source: "PDF_TEXT", status: suggestion ? "OK" : "EMPTY", suggestionJson: suggestion ? JSON.stringify(suggestion) : null, trigger: "RECEIVE", createdBy: "tester", createdAt: OLD },
  });
const gross = async (id: string) => (await getIncomingExtractions(orgId, id)).merged.fields.grossCents?.value ?? null;

beforeAll(async () => {
  const org = (legalName: string) => dbInternal.organization.create({ data: { legalName, addressLine1: "Weg 1", postalCode: "10115", city: "Berlin" } });
  orgId = (await org("Auslesen GmbH")).id;
  otherOrg = (await org("Fremd GmbH")).id;
});
beforeEach(() => resetRateLimits());
afterAll(async () => {
  await dbInternal.$disconnect();
});

describe("Belege ohne Betrag neu auslesen", () => {
  it("zaehlt und liest nur offene Belege der Firma ohne Betrag; erfasste, gebuchte und vorgeschlagene bleiben unberuehrt", async () => {
    const plain = await pdf(orgId);
    const readBefore = await pdf(orgId);
    await oldRow(readBefore);
    const nullAmount = await pdf(orgId);
    const empty = { supplierName: "Alt GmbH", supplierVatId: null, number: null, issueDate: null, dueDate: null, currency: null, grossCents: null, netCents: null, taxCents: null, taxes: [], iban: null, docType: null };
    await oldRow(nullAmount, empty);
    const suggested = await pdf(orgId);
    await oldRow(suggested, { ...empty, grossCents: 500 });
    const manual = await pdf(orgId);
    await dbInternal.incomingInvoice.update({ where: { id: manual }, data: { manualJson: JSON.stringify({ supplierName: "Hand GmbH", issueDate: "2024-01-04", grossCents: 700, currency: "EUR" }) } });
    const rejected = await pdf(orgId);
    await dbInternal.incomingInvoice.update({ where: { id: rejected }, data: { status: "REJECTED" } });
    const other = await pdf(orgId);
    await dbInternal.incomingInvoice.update({ where: { id: other }, data: { docType: "OTHER" } });
    const foreign = await pdf(otherOrg);
    const before = await dbInternal.incomingInvoice.findMany({ where: { orgId }, orderBy: { id: "asc" } });

    expect(await rereadState(orgId)).toEqual({ open: 3, unreadable: 0, running: null });

    // Kehrt vor dem Lesen zurueck; ein zweiter Klick startet nichts.
    expect(await startReread(orgId, "anna")).toEqual({ started: 3 });
    expect((await rereadState(orgId)).running?.total).toBe(3);
    expect(await startReread(orgId, "anna")).toEqual({ started: 0 });
    await waitForReread(orgId);

    for (const id of [plain, readBefore, nullAmount]) expect(await gross(id)).toBe(11900);
    expect((await getIncomingExtractions(orgId, plain)).merged.fields.issueDate?.value).toBe("2024-01-04");
    expect(await gross(suggested)).toBe(500);
    for (const id of [manual, rejected, other, foreign]) expect(await dbInternal.incomingExtraction.count({ where: { incomingInvoiceId: id } })).toBe(0);
    // Der Beleg selbst aendert sich nie, es entstehen nur Vorschlaege.
    expect(await dbInternal.incomingInvoice.findMany({ where: { orgId }, orderBy: { id: "asc" } })).toEqual(before);
    expect(await dbInternal.incomingExtraction.findFirst({ where: { incomingInvoiceId: plain }, select: { trigger: true, createdBy: true } })).toEqual({ trigger: "AUTO", createdBy: "anna" });
    expect(await rereadState(orgId)).toEqual({ open: 0, unreadable: 0, running: null });
  });

  it("begrenzt je Lauf; weitere Laeufe nehmen die uebrigen, ergebnislose kommen erst nach einem Tag wieder", async () => {
    for (let i = 0; i < 3; i++) await pdf(orgId, { total: false });
    expect((await rereadState(orgId)).open).toBe(3);
    expect(await startReread(orgId, "anna", { batch: 2 })).toEqual({ started: 2 });
    await waitForReread(orgId);
    expect(await rereadState(orgId)).toMatchObject({ open: 1, unreadable: 2 });
    await startReread(orgId, "anna", { batch: 2 });
    await waitForReread(orgId);
    expect(await rereadState(orgId)).toMatchObject({ open: 0, unreadable: 3 });
    expect(await rereadState(orgId, new Date(Date.now() + 25 * 3_600_000))).toMatchObject({ open: 3, unreadable: 0 });
    // Vor dem Start dieses Servers gelesen (aeltere Version): nach einem Update sofort wieder dran.
    await dbInternal.incomingExtraction.updateMany({ where: { orgId }, data: { createdAt: new Date(Date.now() - process.uptime() * 1000 - 60_000) } });
    expect(await rereadState(orgId)).toMatchObject({ open: 3, unreadable: 0 });
  });

  it("wird ein Beleg nach dem Klick von Hand erfasst, liest der Lauf ihn nicht mehr", async () => {
    const id = await pdf(orgId);
    const done = startReread(orgId, "anna");
    await dbInternal.incomingInvoice.update({ where: { id }, data: { manualJson: JSON.stringify({ supplierName: "Hand GmbH", issueDate: "2024-01-04", grossCents: 700, currency: "EUR" }) } });
    await done;
    await waitForReread(orgId);
    const inv = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id }, select: { manualJson: true } });
    expect(JSON.parse(inv.manualJson!).grossCents).toBe(700);
  });
});
