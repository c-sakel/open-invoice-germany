/**
 * Vorgaben je Lieferant für die lernenden Buchungsvorschläge: „immer so vorschlagen“ (Kategorie und, wenn eindeutig,
 * Steuerschlüssel der gespeicherten Kontierung eines Belegs) und „Gelerntes vergessen“ (Stichtag: frühere Buchungen zählen
 * nicht mehr, die Vorgabe entfällt). Buchungen und Belege bleiben unberührt, gebucht wird nie.
 *
 * Gespeichert wird am stärksten Merkmal des Belegs (Kontakt, USt-IdNr., IBAN nur als HMAC, Name). Bei einem bloßen Namen gilt
 * die Vorgabe nur für die Kategorie. ChangeLog `INCOMING_SUPPLIER_RULE` (PIN, FORGET) ohne Namen und ohne Schlüsselwert.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { NotFoundError } from "@/domain/errors";
import { AccountingError } from "@/domain/accounting/errors";
import { SUPPLIER_KEY_KINDS, SUPPLIER_KEY_SELECT, supplierKeysOf, type SupplierKeyKind, type SupplierKeys } from "@/domain/incoming/supplier-keys";
import { INCOMING_CATEGORY_DIRECTIONS } from "@/domain/accounting/posting/incoming";
import { cleanActor, resolveNow, type WriteOptions } from "./allocation";
import { LEARN_BOOKINGS, learnPostings, mergedLines, type LearnBooking } from "./learn";
import { isForgotten, learnableWhere, loadMoneyAccounts, loadSupplierLearning, loadSupplierRules, pinOfOther, UNKNOWN_SUPPLIER, type SupplierRuleRow } from "./learn-read";
import { isAccountingEnabled } from "./read";

export const SUPPLIER_RULE_ENTITY = "INCOMING_SUPPLIER_RULE";

export const NO_SUPPLIER_TEXT = "Der Lieferant ist nicht erkennbar. Bitte zuerst einen Kontakt zuordnen oder die Kopfdaten erfassen.";
export const NO_ALLOCATION_TEXT = "Bitte zuerst die Kontierung speichern.";
export const SPLIT_ALLOCATION_TEXT = "Die Kontierung verteilt sich auf mehrere Kategorien. „Immer so“ geht nur mit einer Kategorie.";

const NOT_FOUND = "Eingangsrechnung nicht gefunden.";
const RULE_NOT_FOUND = "Vorgabe nicht gefunden.";
/** So viele der letzten Buchungen gehen in die Übersicht ein. */
const OVERVIEW_BOOKINGS = 1000;

interface PostingRef {
  categoryKey: string;
  /** Null: Steuerschlüssel richtet sich nach dem Beleg. */
  taxCode: string | null;
}

/** Kontierung mit genau einer Kategorie (Bewirtung 70/30 zählt als eine) als Vorgabe; sonst fester Hinweis. */
function pinnable(lines: LearnBooking["lines"]): PostingRef | string {
  const merged = mergedLines(lines);
  const [categoryKey, ...others] = new Set(merged.map((l) => l.categoryKey));
  if (categoryKey === undefined) return NO_ALLOCATION_TEXT;
  if (others.length > 0) return SPLIT_ALLOCATION_TEXT;
  const codes = new Set(merged.map((l) => l.taxCode));
  return { categoryKey, taxCode: codes.size === 1 ? merged[0]!.taxCode : null };
}

async function usableCategories(orgId: string): Promise<{ usable: Set<string>; names: Map<string, string> }> {
  const rows = await dbInternal.bookingCategory.findMany({ where: { orgId }, select: { key: true, name: true, direction: true, archived: true } });
  return {
    usable: new Set(rows.filter((c) => !c.archived && INCOMING_CATEGORY_DIRECTIONS.has(c.direction)).map((c) => c.key)),
    names: new Map(rows.map((c) => [c.key, c.name])),
  };
}

const LINE_SELECT = { categoryKey: true, taxCode: true, netCents: true, text: true } as const satisfies Prisma.IncomingAllocationSelect;

export interface NamedPosting extends PostingRef {
  categoryName: string;
}

export interface SupplierLearningView {
  /** Merkmal, an dem der Lieferant erkannt wird; null = nicht erkennbar. */
  kind: SupplierKeyKind | null;
  /** Geltende Vorgabe „immer so“. */
  pinned: NamedPosting | null;
  /** Anzahl der Buchungen (höchstens fünf), aus denen gelernt wird. */
  bookings: number;
  /** Gespeicherte Kontierung dieses Belegs, die als Vorgabe taugt; sonst null und `pinHint`. */
  pinnable: NamedPosting | null;
  pinHint: string | null;
}

/** Stand des Lernens zum Lieferanten eines Belegs (fremde Firma/unbekannt -> NotFoundError). */
export async function getSupplierLearning(orgId: string, id: string): Promise<SupplierLearningView> {
  const [{ usable, names }, accounts, lines] = await Promise.all([usableCategories(orgId), loadMoneyAccounts(orgId), dbInternal.incomingAllocation.findMany({ where: { orgId, incomingInvoiceId: id }, orderBy: { lineNo: "asc" }, select: LINE_SELECT })]);
  const learning = await loadSupplierLearning(orgId, id, usable, accounts);
  if (learning === null) throw new NotFoundError(NOT_FOUND);
  const named = (p: PostingRef): NamedPosting => ({ ...p, categoryName: names.get(p.categoryKey) ?? p.categoryKey });
  const own = pinnable(lines);
  const pin = learning.pinned;
  return {
    kind: learning.strongest,
    pinned: pin?.categoryKey ? named({ categoryKey: pin.categoryKey, taxCode: pin.kind === "NAME" ? null : pin.taxCode }) : null,
    bookings: learning.bookings.length,
    pinnable: typeof own === "string" ? null : named(own),
    pinHint: typeof own === "string" ? own : null,
  };
}

interface RuleRef {
  kind: string;
  key: string;
  label: string;
}

interface RuleWrite {
  ref: RuleRef;
  change: { categoryKey: string; taxCode: string | null } | { forgetBefore: Date; categoryKey: null; taxCode: null };
}

/** Vorgabe am Merkmal anlegen oder ändern (eine Zeile je Merkmal), mit ChangeLog. */
async function writeRuleWithinTx(tx: Prisma.TransactionClient, orgId: string, { ref, change }: RuleWrite, actor: string, now: Date): Promise<void> {
  const row = await tx.incomingSupplierRule.upsert({
    where: { orgId_kind_key: { orgId, kind: ref.kind, key: ref.key } },
    create: { orgId, ...ref, ...change, createdBy: actor, updatedBy: actor },
    update: { ...change, label: ref.label, updatedBy: actor },
    select: { id: true },
  });
  const forget = "forgetBefore" in change;
  await appendChangeLog(tx, {
    orgId,
    entity: SUPPLIER_RULE_ENTITY,
    entityId: row.id,
    action: forget ? "FORGET" : "PIN",
    actor,
    at: now,
    diff: { kind: ref.kind, ...(forget ? { forgetBefore: change.forgetBefore.toISOString() } : { categoryKey: change.categoryKey, taxCode: change.taxCode }) },
  });
}

async function write(orgId: string, plan: (tx: Prisma.TransactionClient) => Promise<RuleWrite[]>, actor: string, now: Date): Promise<void> {
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      if (!(await isAccountingEnabled(tx, orgId))) throw new AccountingError("NOT_ENABLED");
      for (const w of await plan(tx)) await writeRuleWithinTx(tx, orgId, w, actor, now);
    }),
  );
}

/** Merkmale eines eigenen Belegs (stärkstes zuerst) mit Anzeigename (Kontaktname vor Rechnungsname). */
async function supplierRefs(tx: Prisma.TransactionClient, orgId: string, id: string): Promise<{ refs: [RuleRef, ...RuleRef[]]; name: string | null }> {
  const row = id.length > 0 && id.length <= 64 ? await tx.incomingInvoice.findFirst({ where: { id, orgId }, select: SUPPLIER_KEY_SELECT }) : null;
  if (!row) throw new NotFoundError(NOT_FOUND);
  const { keys, name } = supplierKeysOf(row);
  const contact = keys.CONTACT === undefined ? null : await tx.customer.findFirst({ where: { id: keys.CONTACT, orgId }, select: { name: true } });
  const label = (contact?.name ?? name ?? UNKNOWN_SUPPLIER).slice(0, 200);
  const [strongest, ...others] = SUPPLIER_KEY_KINDS.flatMap((kind) => (keys[kind] === undefined ? [] : [{ kind, key: keys[kind], label }]));
  if (strongest === undefined) throw new AccountingError("VALIDATION", [NO_SUPPLIER_TEXT]);
  return { refs: [strongest, ...others], name };
}

/** „Immer so vorschlagen“: gespeicherte Kontierung dieses Belegs als Vorgabe für den Lieferanten. */
export async function pinSupplierPosting(orgId: string, id: string, actor: string, opts: WriteOptions = {}): Promise<void> {
  const plan = async (tx: Prisma.TransactionClient): Promise<RuleWrite[]> => {
    const { refs: [ref] } = await supplierRefs(tx, orgId, id);
    const own = pinnable(await tx.incomingAllocation.findMany({ where: { orgId, incomingInvoiceId: id }, orderBy: { lineNo: "asc" }, select: LINE_SELECT }));
    if (typeof own === "string") throw new AccountingError("VALIDATION", [own]);
    const category = await tx.bookingCategory.findFirst({ where: { orgId, key: own.categoryKey }, select: { archived: true, direction: true } });
    if (category === null || category.archived || !INCOMING_CATEGORY_DIRECTIONS.has(category.direction)) throw new AccountingError("CATEGORY_UNUSABLE");
    return [{ ref, change: { categoryKey: own.categoryKey, taxCode: ref.kind === "NAME" ? null : own.taxCode } }];
  };
  await write(orgId, plan, cleanActor(actor), resolveNow(opts));
}

/**
 * „Gelerntes vergessen“ zum Lieferanten eines Belegs: Buchungen bis jetzt zählen nicht mehr (Stichtag am stärksten Merkmal),
 * jede Vorgabe entfällt, die für diesen Beleg gelten könnte (auch an seinen schwächeren Merkmalen).
 */
export async function forgetSupplier(orgId: string, id: string, actor: string, opts: WriteOptions = {}): Promise<void> {
  const now = resolveNow(opts);
  const change = { forgetBefore: now, categoryKey: null, taxCode: null };
  const plan = async (tx: Prisma.TransactionClient): Promise<RuleWrite[]> => {
    const { refs: [ref, ...others], name } = await supplierRefs(tx, orgId, id);
    const pinned = await tx.incomingSupplierRule.findMany({
      where: { orgId, categoryKey: { not: null }, OR: [ref, ...others].map(({ kind, key }) => ({ kind, key })) },
      select: { kind: true, key: true, label: true },
    });
    return [{ ref, change }, ...pinned.filter((p) => p.kind !== ref.kind && !pinOfOther(p, name)).map((p) => ({ ref: p, change }))];
  };
  await write(orgId, plan, cleanActor(actor), now);
}

/** Dasselbe für eine Vorgabe der Übersicht. */
export async function forgetSupplierRule(orgId: string, ruleId: string, actor: string, opts: WriteOptions = {}): Promise<void> {
  const now = resolveNow(opts);
  const plan = async (tx: Prisma.TransactionClient): Promise<RuleWrite[]> => {
    const ref = ruleId.length > 0 && ruleId.length <= 64 ? await tx.incomingSupplierRule.findFirst({ where: { id: ruleId, orgId }, select: { kind: true, key: true, label: true } }) : null;
    if (!ref) throw new NotFoundError(RULE_NOT_FOUND);
    return [{ ref, change: { forgetBefore: now, categoryKey: null, taxCode: null } }];
  };
  await write(orgId, plan, cleanActor(actor), now);
}

export interface LearnedSupplier extends NamedPosting {
  label: string;
  kind: SupplierKeyKind;
  pinned: boolean;
  /** Buchungen mit dieser Kontierung unter den letzten `total` (höchstens fünf). */
  count: number;
  total: number;
  /** Bezüge für „vergessen“: letzter Beleg und geltende Vorgabe (mindestens eines ist gesetzt). */
  incomingInvoiceId: string | null;
  ruleId: string | null;
}

/** Übersicht: was je Lieferant vorgeschlagen wird (letzte 1000 Buchungen und alle Vorgaben), nach Name. */
export async function listLearnedSuppliers(orgId: string): Promise<LearnedSupplier[]> {
  const [{ usable, names }, rules, rows] = await Promise.all([
    usableCategories(orgId),
    loadSupplierRules(orgId),
    dbInternal.incomingInvoice.findMany({
      where: learnableWhere(orgId),
      orderBy: [{ bookedAt: "desc" }, { id: "desc" }],
      take: OVERVIEW_BOOKINGS,
      select: { ...SUPPLIER_KEY_SELECT, bookedAt: true, allocations: { orderBy: { lineNo: "asc" }, select: LINE_SELECT } },
    }),
  ]);
  const withKeys = rows.map((r) => ({ ...r, ...supplierKeysOf(r) }));
  // Dieselbe USt-IdNr. mal mit, mal ohne zugeordneten Kontakt: ein Lieferant.
  const contactOfVat = new Map(withKeys.flatMap(({ keys: k }) => (k.CONTACT !== undefined && k.VAT !== undefined ? [[k.VAT, k.CONTACT] as const] : [])));
  const groups = new Map<string, { kind: SupplierKeyKind; keys: SupplierKeys; label: string; id: string; bookings: LearnBooking[] }>();
  for (const r of withKeys) {
    const contact = r.keys.CONTACT ?? (r.keys.VAT === undefined ? undefined : contactOfVat.get(r.keys.VAT));
    const keys: SupplierKeys = { ...r.keys, ...(contact !== undefined ? { CONTACT: contact } : {}) };
    const kind = SUPPLIER_KEY_KINDS.find((k) => keys[k] !== undefined);
    if (kind === undefined || isForgotten(rules, keys, r.bookedAt, kind)) continue;
    const id = `${kind}|${keys[kind]}`;
    const g = groups.get(id) ?? { kind, keys, label: r.name ?? "", id: r.id, bookings: [] };
    if (g.bookings.length < LEARN_BOOKINGS) g.bookings.push({ lines: r.allocations, payment: null });
    groups.set(id, g);
  }
  const contactIds = [...groups.values()].flatMap((g) => (g.kind === "CONTACT" ? [g.keys.CONTACT!] : []));
  const contacts = new Map((await dbInternal.customer.findMany({ where: { orgId, id: { in: contactIds } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));

  const pins = rules.filter((r): r is SupplierRuleRow & { kind: SupplierKeyKind; categoryKey: string } => r.categoryKey !== null && usable.has(r.categoryKey) && (SUPPLIER_KEY_KINDS as readonly string[]).includes(r.kind));
  const shown = new Set<string>();
  const out: LearnedSupplier[] = [];
  for (const g of groups.values()) {
    const main = learnPostings(g.bookings, usable, false).main;
    const pin = SUPPLIER_KEY_KINDS.flatMap((k) => pins.filter((p) => p.kind === k && p.key === g.keys[k])).find((p) => p.kind === g.kind || p.kind === "CONTACT" || p.kind === "VAT");
    if (pin) shown.add(pin.id);
    const posting = pin ?? main;
    if (posting === null) continue;
    out.push({
      label: (g.keys.CONTACT !== undefined ? contacts.get(g.keys.CONTACT) : undefined) ?? (g.label || (pin?.label ?? UNKNOWN_SUPPLIER)),
      kind: g.kind,
      categoryKey: posting.categoryKey,
      categoryName: names.get(posting.categoryKey) ?? posting.categoryKey,
      taxCode: posting.taxCode,
      pinned: pin !== undefined,
      count: main?.count ?? 0,
      total: main?.total ?? 0,
      incomingInvoiceId: g.id,
      ruleId: pin?.id ?? null,
    });
  }
  for (const p of pins) {
    if (shown.has(p.id)) continue;
    out.push({ label: p.label, kind: p.kind, categoryKey: p.categoryKey, categoryName: names.get(p.categoryKey) ?? p.categoryKey, taxCode: p.taxCode, pinned: true, count: 0, total: 0, incomingInvoiceId: null, ruleId: p.id });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label, "de") || a.kind.localeCompare(b.kind));
}
