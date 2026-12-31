/**
 * Zufaellige Folgen aus Angebot, AB, Teil-, Abschlags- und Schlussrechnung, Lieferschein, Gutschrift und Storno (fester
 * Seed): je Steuersatz ist nie mehr berechnet als die Leistung und nie mehr erstattet als berechnet, und am Ende laesst
 * sich jeder Beleg ganz zuruecknehmen; danach ist die Leistung wieder voll berechenbar. Abgelehnte Schritte sind erlaubt,
 * solange die Ablehnung eine fachliche ist. Lieferscheine stammen auch aus Rechnungen (spaeter storniert), und
 * widerspruechliche Entwuerfe liegen nebeneinander und werden in beliebiger Reihenfolge festgeschrieben.
 *
 * Mehr Laeufe: ABRECHNUNG_FOLGEN=500 ABRECHNUNG_SEED=1 npx vitest run test/integration/abrechnung-folgen.test.ts
 * Eigenes Jahr 2287 (Invoice.number global eindeutig).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createBusinessDocument } from "@/domain/document/create";
import { updateDraftDocument } from "@/domain/document/update";
import { convertDocument } from "@/domain/document/convert";
import { updateDraftInvoice } from "@/domain/invoice/update";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { getCancelPreview } from "@/domain/invoice/cancel-preview";
import { creditAmountCents, payableBaseCents } from "@/domain/invoice/amounts";
import { createPartialCreditNote } from "@/domain/invoice/credit";
import { createPartialInvoice } from "@/domain/invoice/partial";
import { createDownpaymentInvoice } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import { loadCreditedService } from "@/domain/invoice/credit-rest";
import { rateKey } from "@/lib/pricing/credit";
import { quoteTotals } from "@/domain/invoice/quote-billing";
import type { TaxBreakdownEntry } from "@/lib/tax";

const FIX = new Date("2287-05-01T10:00:00.000Z");
const opts = { now: FIX };
const RUNS = Number(process.env.ABRECHNUNG_FOLGEN ?? 30);
const START = Number(process.env.ABRECHNUNG_SEED ?? 20_260);
const DOMAIN_ERRORS = ["ConvertError", "PartialInvoiceError", "DownpaymentInvoiceError", "FinalInvoiceError", "FinalizeError", "CancelError", "CreditError", "OverDeliveryError", "InvoiceUpdateError", "StatusTransitionError"];

let orgId: string;

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Folgen Test GmbH", addressLine1: "Musterweg 1", postalCode: "20095", city: "Hamburg", vatId: "DE123456789", taxNumber: "33/123/45678" },
  });
  orgId = org.id;
  await ensureOrgMasterdata(dbInternal, orgId);
});

/** mulberry32: kleiner Zufallsgenerator mit Seed. */
function random(seed: number) {
  let a = seed;
  const next = (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  return { int, pick: <T>(list: readonly T[]): T => list[int(0, list.length - 1)] };
}

const NAMES = ["Montage", "Anfahrt", "Kabel", "Planung"];
const net = (json: string): Map<number, number> => {
  const map = new Map<number, number>();
  for (const e of JSON.parse(json) as TaxBreakdownEntry[]) map.set(e.taxRate, (map.get(e.taxRate) ?? 0) + e.netCents);
  return map;
};

/** Alle festgeschriebenen Belege dieses Laufs: berechnet minus erstattet, je Steuersatz und als Zahlbetrag. */
async function balance(customerId: string) {
  const invoices = await dbInternal.invoice.findMany({ where: { orgId, customerId, status: { not: "DRAFT" } }, include: { finalDeductions: true } });
  const nets = new Map<number, number>();
  let payable = 0;
  for (const i of invoices) {
    for (const [rate, cents] of net(i.taxBreakdownJson)) nets.set(rate, (nets.get(rate) ?? 0) + cents);
    for (const d of i.finalDeductions) nets.set(d.taxRate, (nets.get(d.taxRate) ?? 0) - d.netCents);
    payable += i.type === "CREDIT_NOTE" ? -creditAmountCents(i) : payableBaseCents(i);
  }
  return { nets, payable, count: invoices.length };
}

async function run(seed: number): Promise<string[]> {
  const rnd = random(seed);
  const log: string[] = [];
  const { id: customerId } = await dbInternal.customer.create({
    data: { orgId, name: `Muster Kunde ${seed} AG`, addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" },
  });
  const lines = NAMES.slice(0, rnd.int(1, 4)).map((description) => ({
    lineType: "ITEM" as const, description, quantityMilli: rnd.pick([1000, 3000, 7500, 10_000]), unit: rnd.pick(["HUR", "C62"]),
    unitNetPriceCents: rnd.pick([799, 1001, 3333, 10_000]), taxRate: rnd.pick([19, 7]), taxCategory: "S" as const, discountPermille: rnd.pick([0, 0, 100]), discountCents: 0,
  }));
  const quote = await createBusinessDocument(orgId, { kind: "ANGEBOT", customerId, taxScheme: "REGULAR", lines, documentDiscountPermille: rnd.pick([0, 0, 100, 33]), documentDiscountCents: rnd.pick([0, 0, 0, 77]) }, opts);
  const totals = quoteTotals(quote);
  const service = new Map(totals.breakdown.map((b) => [b.taxRate, b.netCents]));
  log.push(`Angebot ${JSON.stringify(lines.map((l) => [l.quantityMilli, l.unitNetPriceCents, l.taxRate, l.discountPermille]))} Rabatt ${quote.documentDiscountPermille} + ${quote.documentDiscountCents}`);
  const docs = [quote.id];
  const notes: string[] = [];
  const drafts: string[] = [];
  const issued: string[] = [];

  const convert = (args: Parameters<typeof convertDocument>[1]) => convertDocument(orgId, args, opts);
  const quantities = (ls: { id: string; quantityMilli: number }[]) => ls.slice(0, rnd.int(1, ls.length)).map((l) => ({ sourceLineId: l.id, quantityMilli: Math.max(1, Math.round((l.quantityMilli * rnd.pick([250, 333, 500, 1000])) / 1000)) }));
  const quoteLines = (quoteId: string) => dbInternal.quoteLine.findMany({ where: { quoteId, lineType: "ITEM" }, orderBy: { position: "asc" } });
  const partialOf = async (sourceType: string, sourceId: string, ls: { id: string; quantityMilli: number }[]) =>
    drafts.push((await createPartialInvoice(orgId, rnd.pick([
      { sourceType, sourceId, mode: "PERCENT", permille: rnd.pick([100, 333, 500, 1000]) },
      { sourceType, sourceId, mode: "NET_AMOUNT", amountCents: rnd.int(1, 20_000) },
      { sourceType, sourceId, mode: "GROSS_AMOUNT", amountCents: rnd.int(1, 20_000) },
      { sourceType, sourceId, mode: "POSITIONS", lineIds: [rnd.pick(ls).id] },
      { sourceType, sourceId, mode: "QUANTITIES", quantities: quantities(ls) },
    ]), opts)).id);

  const steps: Record<string, () => Promise<unknown>> = {
    ab: async () => docs.length < 3 && docs.push((await convert({ fromType: "QUOTE", fromId: quote.id, toKind: "AUFTRAGSBESTAETIGUNG" })).id),
    umwandeln: async () => drafts.push((await convert({ fromType: "QUOTE", fromId: rnd.pick(docs), toKind: "INVOICE" })).id),
    teil: async () => { const id = rnd.pick(docs); await partialOf("QUOTE", id, await quoteLines(id)); },
    abschlag: async () => drafts.push((await createDownpaymentInvoice(orgId, { sourceType: "QUOTE", sourceId: rnd.pick(docs), ...rnd.pick([{ mode: "PERCENT", permille: rnd.pick([300, 333, 900, 1000]) }, { mode: "AMOUNT", amountCents: rnd.int(1, 20_000), amountIsGross: rnd.int(0, 1) === 1 }]) }, opts)).id),
    schluss: async () => drafts.push((await createFinalInvoice(orgId, { sourceType: "QUOTE", sourceId: rnd.pick(docs) }, opts)).id),
    liefern: async () => {
      const invoiceIds = [...drafts, ...issued];
      const inv = invoiceIds.length > 0 && rnd.int(0, 1) === 1
        ? await dbInternal.invoice.findUniqueOrThrow({ where: { id: rnd.pick(invoiceIds) }, include: { lines: { orderBy: { position: "asc" } } } })
        : null;
      if (inv) return notes.push((await convert({ fromType: "INVOICE", fromId: inv.id, toKind: "DELIVERY_NOTE", quantities: quantities(inv.lines) })).id);
      const id = rnd.pick(docs);
      return notes.push((await convert({ fromType: "QUOTE", fromId: id, toKind: "DELIVERY_NOTE", quantities: quantities(await quoteLines(id)) })).id);
    },
    teilLieferung: async () => {
      if (notes.length === 0) return;
      const id = rnd.pick(notes);
      await partialOf("DELIVERY_NOTE", id, await dbInternal.deliveryNoteLine.findMany({ where: { deliveryNoteId: id } }));
    },
    // Entwuerfe aus der Zeit vor den Sperren: der neue entsteht, als gaebe es die uebrigen nicht.
    nebeneinander: async () => {
      const where = { id: { in: [...drafts] } };
      await dbInternal.invoice.updateMany({ where, data: { status: "CANCELLED" } });
      try {
        await steps[rnd.pick(["umwandeln", "teil", "abschlag", "schluss", "teilLieferung", "teilLieferung"])]();
      } finally {
        await dbInternal.invoice.updateMany({ where, data: { status: "DRAFT" } });
      }
    },
    bearbeiten: async () => {
      if (drafts.length === 0) return;
      const inv = await dbInternal.invoice.findUniqueOrThrow({ where: { id: rnd.pick(drafts) }, include: { lines: { orderBy: { position: "asc" } } } });
      const turned = rnd.int(0, 1) === 1 ? [...inv.lines].reverse() : inv.lines;
      const change = rnd.int(0, turned.length - 1);
      const over = rnd.pick([{ description: "Geaendert" }, { unit: "MTR" }, {}]);
      await updateDraftInvoice(orgId, inv.id, { lines: turned.map((l, i) => ({
        lineType: "ITEM", description: l.description, quantityMilli: l.quantityMilli, unit: l.unit, unitNetPriceCents: l.unitNetPriceCents, unitNetPriceMilliCents: l.unitNetPriceMilliCents ?? undefined,
        taxRate: l.taxRate, taxCategory: l.taxCategory, discountPermille: l.discountPermille, discountCents: l.discountCents, ...(i === change ? over : {}),
      })) }, "test");
    },
    angebotSpeichern: async () => {
      const id = rnd.pick(docs);
      await updateDraftDocument(orgId, id, { lines: (await quoteLines(id)).reverse().map((l) => ({
        lineType: "ITEM", description: l.description, quantityMilli: l.quantityMilli, unit: l.unit, unitNetPriceCents: l.unitNetPriceCents, taxRate: l.taxRate, taxCategory: l.taxCategory, discountPermille: l.discountPermille, discountCents: l.discountCents,
      })) }, "test");
    },
    festschreiben: async () => {
      if (drafts.length === 0) return;
      const id = rnd.pick(drafts);
      await finalizeInvoice(id, opts);
      drafts.splice(drafts.indexOf(id), 1);
      issued.push(id);
    },
    gutschrift: async () => {
      if (issued.length === 0) return;
      const inv = await dbInternal.invoice.findUniqueOrThrow({ where: { id: rnd.pick(issued) }, include: { lines: true } });
      const l = rnd.pick(inv.lines);
      await createPartialCreditNote(inv.id, { lines: [{ description: l.description, quantityMilli: Math.max(1, Math.round((l.quantityMilli * rnd.pick([250, 333, 500, 1000])) / 1000)), unitNetPriceCents: l.unitNetPriceCents, taxRate: l.taxRate, discountPermille: l.discountPermille }] }, { orgId, now: FIX });
    },
    // Ein Steuersatz ganz oder zur Haelfte.
    gutschriftSatz: async () => {
      if (issued.length === 0) return;
      const inv = await dbInternal.invoice.findUniqueOrThrow({ where: { id: rnd.pick(issued) } });
      const e = rnd.pick(JSON.parse(inv.taxBreakdownJson) as TaxBreakdownEntry[]);
      await createPartialCreditNote(inv.id, { lines: [{ description: "Nachlass", quantityMilli: rnd.pick([500, 1000]), unitNetPriceCents: e.netCents, taxRate: e.taxRate }] }, { orgId, now: FIX });
    },
    storno: async () => issued.length > 0 && cancelInvoice(rnd.pick(issued), { orgId, now: FIX }),
  };
  const names = [...Object.keys(steps), "festschreiben", "festschreiben", "festschreiben", "teil", "abschlag", "schluss", "gutschrift", "teilLieferung", "nebeneinander", "nebeneinander", "storno"];

  // Zuletzt alle offenen Entwuerfe in beliebiger Reihenfolge festschreiben.
  for (let i = 0; i < 16 || (i < 40 && drafts.length > 0); i++) {
    const name = i < 16 ? rnd.pick(names) : "festschreiben";
    try {
      await steps[name]();
      log.push(name);
    } catch (e) {
      const err = e as Error;
      if (!DOMAIN_ERRORS.includes(err.name) && err.name !== "InvoiceNotDraftError") throw new Error(`Lauf ${seed}, ${name}: ${err.name} ${err.message}\n${log.join("\n")}`);
      log.push(`${name}: abgelehnt (${err.message})`);
    }
    const b = await balance(customerId);
    for (const [rate, cents] of b.nets) {
      const limit = service.get(rate) ?? 0;
      if (cents > limit + b.count) throw new Error(`Lauf ${seed}: ${rate} % ${cents} statt hoechstens ${limit} Cent\n${log.join("\n")}`);
      if (cents < -b.count) throw new Error(`Lauf ${seed}: ${rate} % ${cents} Cent erstattet, aber nicht berechnet\n${log.join("\n")}`);
    }
    if (b.payable < 0) throw new Error(`Lauf ${seed}: ${b.payable} Cent zu viel erstattet\n${log.join("\n")}`);
  }

  // Alles zuruecknehmen, Schlussrechnungen zuerst. Voll gutgeschriebene Belege brauchen kein Storno mehr; haben
  // Gutschriften einen Steuersatz der Schlussrechnung ueber ihren Zahlbetrag hinaus erstattet, geht der Rest als Gutschrift.
  const byCredit: string[] = [];
  const rest = await dbInternal.invoice.findMany({ where: { id: { in: issued }, status: { not: "CANCELLED" } }, orderBy: { createdAt: "asc" } });
  for (const inv of [...rest.filter((i) => i.type === "FINAL"), ...rest.filter((i) => i.type !== "FINAL")]) {
    const preview = await getCancelPreview(inv.id, orgId);
    try {
      const { creditNote } = await cancelInvoice(inv.id, { orgId, now: FIX });
      log.push(`Ruecknahme ${inv.type}: ${creditAmountCents(creditNote)} (Vorschau ${preview.stornoCents})`);
      if (preview.stornoCents !== creditAmountCents(creditNote)) throw new Error(`Lauf ${seed}: Vorschau weicht vom Storno ab\n${log.join("\n")}`);
    } catch (e) {
      log.push(`Ruecknahme ${inv.type}: ${(e as Error).message}`);
      if (/Den Rest von \d+ Cent bitte als Teilgutschrift|als Gutschrift zur Schlussrechnung/.test((e as Error).message)) byCredit.push(inv.id);
      else if (!/vollst.*ndig gutgeschrieben/.test((e as Error).message)) throw new Error(`Lauf ${seed}: ${(e as Error).message}\n${log.join("\n")}`);
    }
  }
  for (const id of byCredit) {
    const inv = await dbInternal.invoice.findUniqueOrThrow({ where: { id } });
    // Der Belegrabatt der Rechnung mindert auch die Gutschrift: es bleibt ein immer kleinerer Rest.
    for (let round = 0; round < 8; round++) {
      const credited = await loadCreditedService(dbInternal, inv);
      if (credited.amountCents >= inv.grossTotalCents) break;
      const open = (JSON.parse(inv.taxBreakdownJson) as TaxBreakdownEntry[]).map((e) => ({ taxRate: e.taxRate, cents: e.netCents - (credited.netByKey[rateKey(e)] ?? 0) })).filter((o) => o.cents > 0);
      if (open.length === 0) break;
      await createPartialCreditNote(id, { lines: open.map((o) => ({ description: "Rest", quantityMilli: 1000, unitNetPriceCents: o.cents, taxRate: o.taxRate })) }, { orgId, now: FIX })
        .catch((e: Error) => { throw new Error(`Lauf ${seed}, Rest als Gutschrift: ${e.message}\n${log.join("\n")}`); });
      log.push("Rest als Gutschrift");
    }
  }
  const end = await balance(customerId);
  if (end.payable !== 0 || [...end.nets.values()].some((c) => Math.abs(c) > end.count)) {
    throw new Error(`Lauf ${seed}: nach der Ruecknahme bleiben ${end.payable} Cent, netto ${JSON.stringify([...end.nets])}\n${log.join("\n")}`);
  }

  // Ist alles storniert, laesst sich die ganze Leistung wieder berechnen.
  await dbInternal.invoice.updateMany({ where: { id: { in: drafts } }, data: { status: "CANCELLED" } });
  if (issued.length > 0 && (await dbInternal.invoice.count({ where: { id: { in: issued }, status: { not: "CANCELLED" } } })) === 0) {
    const again = await convert({ fromType: "QUOTE", fromId: quote.id, toKind: "INVOICE" }).then((r) => finalizeInvoice(r.id, opts))
      .catch((e: Error) => { throw new Error(`Lauf ${seed}, erneute Berechnung: ${e.message}\n${log.join("\n")}`); });
    expect(again.netTotalCents).toBe(totals.netTotalCents);
    log.push("wieder berechnet");
  }
  return log;
}

describe("Abrechnungsfolgen", () => {
  it(`${RUNS} zufaellige Folgen: nie mehr als die Leistung, alles ruecknehmbar`, async () => {
    const logs: string[] = [];
    const failures: string[] = [];
    for (let i = 0; i < RUNS; i++) await run(START + i).then((l) => logs.push(...l), (e: Error) => failures.push(e.message));
    expect(failures.length, failures.slice(0, 6).join("\n\n")).toBe(0);
    // Die Folgen muessen wirklich etwas tun: jeder Schritt gelingt mehrfach.
    for (const step of ["ab", "umwandeln", "teil", "abschlag", "schluss", "liefern", "teilLieferung", "nebeneinander", "festschreiben", "gutschrift", "gutschriftSatz", "storno", "wieder berechnet"]) {
      expect(logs.filter((l) => l === step).length, step).toBeGreaterThan(1);
    }
  }, 60_000 + RUNS * 3000);
});
