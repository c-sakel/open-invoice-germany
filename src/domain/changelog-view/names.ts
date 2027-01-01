/** Lesbare Namen zu Kennungen im Änderungsprotokoll und der Weg von einer Belegnummer zu allem, was dazu gehört. */
import { ciContains, dbInternal } from "@/lib/db";

export interface ChangeRef {
  entity: string;
  id: string;
}

export const refKey = (entity: string, id: string): string => `${entity}:${id}`;

/** Lieferant und Nummer; ohne lesbare Datei stehen sie in den von Hand erfassten Angaben. */
function receiptName(r: { number: string | null; supplierName: string | null; manualJson: string | null }): string {
  const manual = ((): Record<string, unknown> => {
    try {
      return (JSON.parse(r.manualJson ?? "{}") ?? {}) as Record<string, unknown>;
    } catch {
      return {};
    }
  })();
  return [r.supplierName ?? manual.supplierName, r.number ?? manual.number].filter((v) => typeof v === "string" && v !== "").join(", ") || "ohne Nummer";
}

/** Nummer oder Name für die häufigsten Ziele, je Art eine Abfrage. Was es nicht mehr gibt, fehlt. */
export async function targetNames(orgId: string, refs: readonly ChangeRef[]): Promise<Map<string, string>> {
  const byEntity = new Map<string, Set<string>>();
  for (const r of refs) byEntity.set(r.entity, (byEntity.get(r.entity) ?? new Set()).add(r.id));
  const names = new Map<string, string>();
  const load = async (entity: string, find: (where: { orgId: string; id: { in: string[] } }) => Promise<{ id: string; name: string | null }[]>): Promise<void> => {
    const ids = byEntity.get(entity);
    if (ids) for (const r of await find({ orgId, id: { in: [...ids] } })) if (r.name) names.set(refKey(entity, r.id), r.name);
  };
  const numbered = (rows: Promise<{ id: string; number: string | null }[]>) => rows.then((l) => l.map((r) => ({ id: r.id, name: r.number ?? "Entwurf" })));
  const byNumber = { id: true, number: true } as const;
  const byName = { id: true, name: true } as const;
  await Promise.all([
    load("INVOICE", (where) => numbered(dbInternal.invoice.findMany({ where, select: byNumber }))),
    load("QUOTE", (where) => numbered(dbInternal.quote.findMany({ where, select: byNumber }))),
    load("DELIVERY_NOTE", (where) => numbered(dbInternal.deliveryNote.findMany({ where, select: byNumber }))),
    load("CUSTOMER", (where) => dbInternal.customer.findMany({ where, select: byName })),
    load("PRODUCT", (where) => dbInternal.product.findMany({ where, select: byName })),
    load("PROJECT", (where) => dbInternal.project.findMany({ where, select: byName })),
    load("COST_CENTER", (where) => dbInternal.costCenter.findMany({ where, select: byName })),
    load("FIXED_ASSET", (where) => dbInternal.fixedAsset.findMany({ where, select: byName })),
    load("RECURRING", async (where) => (await dbInternal.recurringInvoice.findMany({ where, select: { id: true, title: true } })).map((r) => ({ id: r.id, name: r.title || "Abo" }))),
    load("RECURRING_EXPENSE", (where) => dbInternal.recurringExpense.findMany({ where, select: byName })),
    load("CASH_BOOK", (where) => dbInternal.cashBook.findMany({ where, select: byName })),
    load("PAYMENT_ORDER", async (where) => (await dbInternal.paymentOrder.findMany({ where, select: { id: true } })).map((r) => ({ id: r.id, name: "Auftrag" }))),
    load("INCOMING_INVOICE", async (where) => (await dbInternal.incomingInvoice.findMany({ where, select: { id: true, number: true, supplierName: true, manualJson: true } })).map((r) => ({ id: r.id, name: receiptName(r) }))),
    load("DUNNING", ({ id }) => dbInternal.dunning.findMany({ where: { id, invoice: { orgId } }, select: byNumber }).then((l) => l.map((r) => ({ id: r.id, name: r.number })))),
    load("JOURNAL_ENTRY", async (where) => (await dbInternal.journalEntry.findMany({ where, select: { id: true, seq: true, fiscalYear: true } })).map((r) => ({ id: r.id, name: `${r.seq}/${r.fiscalYear}` }))),
    load("BANK_TRANSACTION", async (where) => (await dbInternal.bankTransaction.findMany({ where, select: { id: true, counterpartyName: true } })).map((r) => ({ id: r.id, name: r.counterpartyName }))),
    load("EXTERNAL_INCOME", async (where) => (await dbInternal.externalIncome.findMany({ where, select: byNumber })).map((r) => ({ id: r.id, name: r.number ?? "ohne Nummer" }))),
    // Kategorien stehen mit ihrem festen Schlüssel im Protokoll.
    load("BOOKING_CATEGORY", async ({ id }) => (await dbInternal.bookingCategory.findMany({ where: { orgId, key: id }, select: { key: true, name: true } })).map((c) => ({ id: c.key, name: c.name }))),
    // Benutzer ohne Firma stammen aus der Zeit vor der Zuordnung.
    load("USER", async ({ id }) => (await dbInternal.user.findMany({ where: { id, OR: [{ orgId }, { orgId: null }] }, select: { id: true, email: true } })).map((u) => ({ id: u.id, name: u.email }))),
  ]);
  return names;
}

const PER_KIND = 200;

/**
 * Kennungen zu einer Belegnummer oder einem Namen, samt Anhängen, E-Mails, Briefen, Mahnungen und Buchungen des Belegs.
 * Je Art höchstens 200 Treffer: wer „RE“ sucht, soll den Zeitraum eingrenzen.
 */
export async function findChangeTargets(orgId: string, term: string): Promise<string[]> {
  const text = ciContains(term);
  const pick = { select: { id: true }, take: PER_KIND, orderBy: { id: "desc" } } as const;
  const assetNo = /^\d{1,9}$/.test(term) ? Number(term) : null;
  const found = await Promise.all([
    dbInternal.invoice.findMany({ where: { orgId, number: text }, ...pick }),
    dbInternal.quote.findMany({ where: { orgId, number: text }, ...pick }),
    dbInternal.deliveryNote.findMany({ where: { orgId, number: text }, ...pick }),
    dbInternal.incomingInvoice.findMany({ where: { orgId, OR: [{ number: text }, { supplierName: text }] }, ...pick }),
    dbInternal.externalIncome.findMany({ where: { orgId, number: text }, ...pick }),
    dbInternal.dunning.findMany({ where: { invoice: { orgId }, number: text }, ...pick }),
    dbInternal.customer.findMany({ where: { orgId, OR: [{ name: text }, { customerNumber: text }] }, ...pick }),
    dbInternal.product.findMany({ where: { orgId, OR: [{ name: text }, { articleNumber: text }] }, ...pick }),
    dbInternal.project.findMany({ where: { orgId, OR: [{ name: text }, { number: text }] }, ...pick }),
    dbInternal.fixedAsset.findMany({ where: { orgId, OR: [{ name: text }, ...(assetNo === null ? [] : [{ number: assetNo }])] }, ...pick }),
  ]);
  const docs = found.flat().map((r) => r.id);
  if (docs.length === 0) return [];
  const inDocs = { in: docs };
  const related = await Promise.all([
    dbInternal.documentAttachment.findMany({ where: { orgId, docId: inDocs }, ...pick }),
    dbInternal.emailLog.findMany({ where: { orgId, docId: inDocs }, ...pick }),
    dbInternal.postalJob.findMany({ where: { orgId, docId: inDocs }, ...pick }),
    dbInternal.dunning.findMany({ where: { invoice: { orgId }, invoiceId: inDocs }, ...pick }),
    dbInternal.journalEntry.findMany({ where: { orgId, originId: inDocs }, ...pick }),
  ]);
  return [...new Set([...docs, ...related.flat().map((r) => r.id)])];
}

/** Wer etwas getan hat: Anmeldeadresse, Name des Schlüssels oder ein fester Text. */
export async function actorNames(orgId: string, actors: readonly string[]): Promise<Map<string, string>> {
  const list = [...new Set(actors)];
  const ruleIds = list.filter((a) => a.startsWith("payment-rule:")).map((a) => a.slice("payment-rule:".length));
  const [users, rules] = await Promise.all([
    dbInternal.user.findMany({ where: { id: { in: list }, OR: [{ orgId }, { orgId: null }] }, select: { id: true, email: true } }),
    ruleIds.length === 0 ? [] : dbInternal.paymentRule.findMany({ where: { orgId, id: { in: ruleIds } }, select: { id: true, name: true } }),
  ]);
  const out = new Map<string, string>(users.map((u) => [u.id, u.email]));
  for (const r of rules) out.set(`payment-rule:${r.id}`, `Automatisch, Regel „${r.name}“`);
  for (const a of list) if (!out.has(a)) out.set(a, fixedActor(a));
  return out;
}

const FIXED: Readonly<Record<string, string>> = { mcp: "KI-Assistent", onlineshop: "Onlineshop", mailbox: "Automatisch (Postfach)", "recurring-runner": "Automatisch (Abo)" };

function fixedActor(actor: string): string {
  if (Object.hasOwn(FIXED, actor)) return FIXED[actor]!;
  if (actor.startsWith("api:")) return `Schnittstelle (${actor.slice(4)})`;
  if (actor.startsWith("plugin:")) return `Erweiterung (${actor.slice(7)})`;
  if (actor.startsWith("payment-rule:")) return "Automatisch (Regel)";
  if (actor === "scheduler" || actor === "backfill" || actor.startsWith("system")) return "Automatisch";
  // Anmeldeadressen und Namen stehen teils direkt im Eintrag; eine bloße Kennung gehört zu einem gelöschten Konto.
  return /^[a-z0-9]{20,}$/.test(actor) ? "Gelöschtes Konto" : actor;
}
