/**
 * Bankregeln (Schreibpfad): anlegen, ändern, archivieren und die Autobuchung je Regel schalten. Eine Regel ist ein
 * Vorschlag (Bedingungen -> Kategorie + Steuerschlüssel); gebucht wird nur über die Bankzuordnung.
 *
 * - Gegenkonto-IBAN nur als HMAC (`bankIbanHash`), nie im Klartext; ohne Schlüssel (AUTH_SECRET) wird die Bedingung abgelehnt.
 * - Kategorie nutzbar und passend zur Richtung der Regel (ohne Richtung: zu mindestens einer), Steuerschlüssel passend
 *   (Kategorie-Kern `assertCategoryUsableForFlow`); unpassender Steuerschlüssel -> `RULE_INVALID`.
 * - Archivieren statt Löschen; archivierte Regeln treffen nie und lassen sich nicht mehr ändern.
 * - Änderungen wirken nur künftig: bestehende Treffer und Zuordnungen bleiben unverändert; ist die Autobuchung an, beginnt
 *   sie nach einer inhaltlichen Änderung neu (`autoBookEnabledAt = now`, nur danach importierte Umsätze).
 * - Autobuchung (`setRuleAutoBook`, nur Oberfläche): Standard AUS; nur für Kategorien ohne Belegpflicht
 *   (`AUTOBOOK_NOT_ALLOWED`), mit Obergrenze ≤ `AUTO_BOOK_HARD_MAX_CENTS`; Einschalten setzt `autoBookEnabledAt = now`.
 *
 * Alle Schreibvorgänge: Buchhaltung eingeschaltet, Org-Sperre, ChangeLog `BANK_RULE` (CREATE, UPDATE, ARCHIVE, AUTOBOOK_ON,
 * AUTOBOOK_OFF) ohne IBAN und ohne Regeltext (nur Länge). Schreiben nur über den Transaktions-Client von `dbInternal`.
 */
import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { maskIban } from "@/lib/iban";
import { appendChangeLog } from "@/domain/audit";
import { canonicalize } from "@/domain/changelog";
import { NotFoundError } from "@/domain/errors";
import { bankIbanHash } from "@/domain/bank/suggest";
import { bankRuleAutoBookSchema, bankRuleSchema, bankRuleUpdateSchema, RULE_CONDITION_MESSAGE, RULE_SPAN_MESSAGE, type BankRuleInput, type BankRuleUpdateInput } from "@/schemas/bank-accounting";
import { AccountingError } from "../errors";
import { assertCategoryUsableForFlow } from "../posting/manual";
import { flowOfDirection, type BankDirection } from "../posting/bank";
import { cleanActor, parseOrValidation, resolveNow, type WriteOptions } from "../incoming/allocation";
import { assertAccountingEnabledWithinTx } from "../cash/book";
import { loadCategoryContext, type BankCategoryRef } from "./targets/category";
import { changesOf } from "@/domain/audit/record";

type Tx = Prisma.TransactionClient;

export const BANK_RULE_ENTITY = "BANK_RULE";
const RULE_NOT_FOUND = "Regel nicht gefunden.";

const RULE_SELECT = {
  id: true,
  name: true,
  priority: true,
  active: true,
  archived: true,
  direction: true,
  accountIban: true,
  counterpartyIbanHash: true,
  textContains: true,
  amountMinCents: true,
  amountMaxCents: true,
  categoryKey: true,
  taxCode: true,
  autoBook: true,
  autoBookMaxCents: true,
  autoBookEnabledAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.BankRuleSelect;

type RuleRow = Prisma.BankRuleGetPayload<{ select: typeof RULE_SELECT }>;

/** Sicht einer Regel: eigene IBAN maskiert, Gegenkonto nur als Merker (der HMAC verlässt den Dienst nie). */
export interface BankRuleView {
  id: string;
  name: string;
  priority: number;
  enabled: boolean;
  archived: boolean;
  direction: string | null;
  accountIbanMasked: string | null;
  hasCounterpartyIban: boolean;
  textContains: string | null;
  amountMinCents: number | null;
  amountMaxCents: number | null;
  categoryKey: string;
  taxCode: string | null;
  autoBook: boolean;
  autoBookMaxCents: number | null;
  autoBookEnabledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface BankRuleWriteResult {
  rule: BankRuleView;
  /** false: nichts geändert (gleicher Inhalt bzw. schon im gewünschten Zustand), kein ChangeLog. */
  changed: boolean;
  /** true: gleicher Idempotenz-Schlüssel mit gleichem Inhalt schon verarbeitet, nichts neu geschrieben. */
  replayed: boolean;
}

export type CreateBankRuleResult = BankRuleView & { replayed: boolean };

/**
 * Id aus Firma, Vorgang und Idempotenz-Schlüssel: SHA-256 über `bank-rule:<vorgang>:<orgId>:<key>`, erste 128 Bit im
 * UUID-Format (Muster `assignmentIdFor`). Anlegen: Regel-Id; Ändern: Kennung im ChangeLog-Eintrag.
 */
export function bankRuleIdFor(orgId: string, operation: "create" | "update", idempotencyKey: string): string {
  const h = createHash("sha256").update(`bank-rule:${operation}:${orgId}:${idempotencyKey}`, "utf8").digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** Prüfsumme des Auftrags (Felder nach Normalisierung, Gegenkonto als HMAC); nur sie steht im ChangeLog, nie IBAN/Text. */
function requestSha256(value: unknown): string {
  return createHash("sha256").update(canonicalize(value), "utf8").digest("hex");
}

/** Prüfsumme eines früheren Auftrags aus dem ChangeLog-Eintrag (null: unlesbar). */
function loggedSha(diffJson: string): string | null {
  try {
    const parsed: unknown = JSON.parse(diffJson);
    if (typeof parsed === "object" && parsed !== null && "requestSha256" in parsed && typeof parsed.requestSha256 === "string") return parsed.requestSha256;
  } catch {
    return null;
  }
  return null;
}

function toView(r: RuleRow): BankRuleView {
  return {
    id: r.id,
    name: r.name,
    priority: r.priority,
    enabled: r.active,
    archived: r.archived,
    direction: r.direction,
    accountIbanMasked: r.accountIban === null ? null : maskIban(r.accountIban),
    hasCounterpartyIban: r.counterpartyIbanHash !== null,
    textContains: r.textContains,
    amountMinCents: r.amountMinCents,
    amountMaxCents: r.amountMaxCents,
    categoryKey: r.categoryKey,
    taxCode: r.taxCode,
    autoBook: r.autoBook,
    autoBookMaxCents: r.autoBookMaxCents,
    autoBookEnabledAt: r.autoBookEnabledAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function checkedRuleId(id: string): string {
  if (typeof id !== "string" || id.length === 0 || id.length > 64) throw new NotFoundError(RULE_NOT_FOUND);
  return id;
}

async function loadRuleWithinTx(tx: Tx, orgId: string, id: string): Promise<RuleRow> {
  const row = await tx.bankRule.findFirst({ where: { id, orgId }, select: RULE_SELECT });
  if (!row) throw new NotFoundError(RULE_NOT_FOUND);
  return row;
}

/**
 * Kategorie der Regel: nutzbar für die Richtung der Regel (ohne Richtung: für mindestens eine), Steuerschlüssel passend.
 * Fehlercodes des Kategorie-Kerns (`CATEGORY_UNUSABLE`, `BANK_DIRECTION_MISMATCH`); ein unpassender Steuerschlüssel
 * (Kern: `VALIDATION`) heißt hier `RULE_INVALID`.
 */
async function assertRuleCategoryWithinTx(tx: Tx, orgId: string, input: { direction: BankDirection | null; categoryKey: string; taxCode: string | null }): Promise<BankCategoryRef> {
  const { categories, accounts, smallBusiness } = await loadCategoryContext(tx, orgId);
  const category = categories.find((c) => c.key === input.categoryKey);
  const directions: BankDirection[] = input.direction !== null ? [input.direction] : ["DBIT", "CRDT"];
  let failure: AccountingError | null = null;
  for (const d of directions) {
    try {
      assertCategoryUsableForFlow(category, accounts, flowOfDirection(d), input.taxCode, smallBusiness);
      if (category) return category;
    } catch (e) {
      if (!(e instanceof AccountingError)) throw e;
      const mapped = e.code === "VALIDATION" ? new AccountingError("RULE_INVALID") : e;
      // Der aussagekräftigere Grund gewinnt: Richtung passt nur, wenn keine andere Ablehnung vorliegt.
      if (failure === null || failure.code === "BANK_DIRECTION_MISMATCH") failure = mapped;
    }
  }
  throw failure ?? new AccountingError("CATEGORY_UNUSABLE");
}

interface RuleFields {
  name: string;
  priority: number;
  active: boolean;
  direction: BankDirection | null;
  accountIban: string | null;
  counterpartyIbanHash: string | null;
  textContains: string | null;
  amountMinCents: number | null;
  amountMaxCents: number | null;
  categoryKey: string;
  taxCode: string | null;
}

function counterpartyHash(iban: string): string {
  const hash = bankIbanHash(iban);
  // Ohne Schlüssel lässt sich die Bedingung nicht speichern (nie Klartext).
  if (hash === null) throw new AccountingError("RULE_INVALID");
  return hash;
}

function fieldsOf(input: BankRuleInput): RuleFields {
  return {
    name: input.name,
    priority: input.priority,
    active: input.enabled,
    direction: input.direction ?? null,
    accountIban: input.accountIban ?? null,
    counterpartyIbanHash: input.counterpartyIban !== undefined ? counterpartyHash(input.counterpartyIban) : null,
    textContains: input.textContains ?? null,
    amountMinCents: input.amountMinCents ?? null,
    amountMaxCents: input.amountMaxCents ?? null,
    categoryKey: input.categoryKey,
    taxCode: input.taxCode ?? null,
  };
}

function directionOf(v: string | null): BankDirection | null {
  return v === "DBIT" || v === "CRDT" ? v : null;
}

/** PATCH: fehlendes Feld = bisheriger Wert, `null` = entfernen; danach Bedingung und Spanne wie beim Anlegen. */
function mergeFields(before: RuleRow, input: BankRuleUpdateInput): RuleFields {
  const pick = <T>(v: T | null | undefined, old: T | null): T | null => (v === undefined ? old : v);
  const merged: RuleFields = {
    name: input.name ?? before.name,
    priority: input.priority ?? before.priority,
    active: input.enabled ?? before.active,
    direction: pick(input.direction, directionOf(before.direction)),
    accountIban: pick(input.accountIban, before.accountIban),
    counterpartyIbanHash: input.counterpartyIban === undefined ? before.counterpartyIbanHash : input.counterpartyIban === null ? null : counterpartyHash(input.counterpartyIban),
    textContains: pick(input.textContains, before.textContains),
    amountMinCents: pick(input.amountMinCents, before.amountMinCents),
    amountMaxCents: pick(input.amountMaxCents, before.amountMaxCents),
    categoryKey: input.categoryKey ?? before.categoryKey,
    taxCode: pick(input.taxCode, before.taxCode),
  };
  const hasCondition =
    merged.direction !== null ||
    merged.accountIban !== null ||
    merged.counterpartyIbanHash !== null ||
    merged.textContains !== null ||
    merged.amountMinCents !== null ||
    merged.amountMaxCents !== null;
  if (!hasCondition) throw new AccountingError("VALIDATION", [RULE_CONDITION_MESSAGE]);
  if (merged.amountMinCents !== null && merged.amountMaxCents !== null && merged.amountMinCents > merged.amountMaxCents) {
    throw new AccountingError("VALIDATION", [RULE_SPAN_MESSAGE]);
  }
  return merged;
}

/** Protokollsicht der Regelfelder: keine IBAN, kein HMAC, kein Regeltext (nur Merker bzw. Länge). */
/** Auch für eine gelesene Zeile: dort ist die Richtung ein freier Text. */
type LoggedRule = Omit<RuleFields, "direction"> & { direction: string | null };

const hiddenRuleFields = (f: LoggedRule): Record<string, unknown> => ({ textContains: f.textContains, accountIban: f.accountIban, counterpartyIban: f.counterpartyIbanHash });

function logFields(f: LoggedRule): Record<string, unknown> {
  return {
    name: f.name,
    priority: f.priority,
    enabled: f.active,
    direction: f.direction,
    hasAccountIban: f.accountIban !== null,
    hasCounterpartyIban: f.counterpartyIbanHash !== null,
    textLength: f.textContains?.length ?? 0,
    amountMinCents: f.amountMinCents,
    amountMaxCents: f.amountMaxCents,
    categoryKey: f.categoryKey,
    taxCode: f.taxCode,
  };
}

const FIELD_KEYS = [
  "name",
  "priority",
  "active",
  "direction",
  "accountIban",
  "counterpartyIbanHash",
  "textContains",
  "amountMinCents",
  "amountMaxCents",
  "categoryKey",
  "taxCode",
] as const satisfies readonly (keyof RuleFields)[];

/** Geänderte Felder; Gegenkonto/eigene IBAN/Text nur als Feldname (Inhalt nie im Protokoll). */
function changedKeys(before: RuleRow, after: RuleFields): string[] {
  return FIELD_KEYS.filter((k) => {
    const old = k === "active" ? before.active : before[k];
    return old !== after[k];
  });
}

export async function createBankRule(orgId: string, raw: unknown, actor: string, options: WriteOptions = {}): Promise<CreateBankRuleResult> {
  const input = parseOrValidation(() => bankRuleSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(options);
  const fields = fieldsOf(input);
  const sha = requestSha256(fields);
  const id = input.idempotencyKey !== undefined ? bankRuleIdFor(orgId, "create", input.idempotencyKey) : undefined;
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertAccountingEnabledWithinTx(tx, orgId);
      if (id !== undefined) {
        const existing = await tx.bankRule.findUnique({ where: { id }, select: { ...RULE_SELECT, orgId: true } });
        if (existing) {
          const log = await tx.changeLog.findFirst({ where: { orgId, entity: BANK_RULE_ENTITY, entityId: id, action: "CREATE" }, select: { diffJson: true } });
          if (existing.orgId !== orgId || log === null || loggedSha(log.diffJson) !== sha) throw new AccountingError("IDEMPOTENCY_CONFLICT");
          return { ...toView(existing), replayed: true };
        }
      }
      await assertRuleCategoryWithinTx(tx, orgId, fields);
      const created = await tx.bankRule.create({ data: { ...(id !== undefined ? { id } : {}), orgId, ...fields, createdBy: who, updatedBy: who }, select: RULE_SELECT });
      await appendChangeLog(tx, {
        orgId,
        entity: BANK_RULE_ENTITY,
        entityId: created.id,
        action: "CREATE",
        actor: who,
        at: now,
        diff: { ...logFields(fields), requestSha256: sha },
      });
      return { ...toView(created), replayed: false };
    }),
  );
}

export async function updateBankRule(orgId: string, ruleId: string, raw: unknown, actor: string, options: WriteOptions = {}): Promise<BankRuleWriteResult> {
  const id = checkedRuleId(ruleId);
  const input = parseOrValidation(() => bankRuleUpdateSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(options);
  const { idempotencyKey, ...patch } = input;
  const idempotencyId = idempotencyKey !== undefined ? bankRuleIdFor(orgId, "update", idempotencyKey) : undefined;
  // Prüfsumme des Auftrags: Regel + Änderung, Gegenkonto nur als HMAC.
  const sha = requestSha256({
    ruleId: id,
    ...patch,
    ...(patch.counterpartyIban !== undefined ? { counterpartyIban: patch.counterpartyIban === null ? null : counterpartyHash(patch.counterpartyIban) } : {}),
  });
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertAccountingEnabledWithinTx(tx, orgId);
      if (idempotencyId !== undefined) {
        const earlier = await tx.changeLog.findFirst({
          where: { orgId, entity: BANK_RULE_ENTITY, action: "UPDATE", diffJson: { contains: idempotencyId } },
          select: { entityId: true, diffJson: true },
        });
        if (earlier) {
          if (earlier.entityId !== id || loggedSha(earlier.diffJson) !== sha) throw new AccountingError("IDEMPOTENCY_CONFLICT");
          return { rule: toView(await loadRuleWithinTx(tx, orgId, id)), changed: true, replayed: true };
        }
      }
      const before = await loadRuleWithinTx(tx, orgId, id);
      if (before.archived) throw new AccountingError("RULE_INVALID");
      const fields = mergeFields(before, patch);
      const category = await assertRuleCategoryWithinTx(tx, orgId, fields);
      const changed = changedKeys(before, fields);
      if (changed.length === 0) return { rule: toView(before), changed: false, replayed: false };
      // Autobuchung nie auf eine Kategorie mit Belegpflicht; erst ausschalten, dann umstellen.
      if (before.autoBook && category.receiptRequired) throw new AccountingError("AUTOBOOK_NOT_ALLOWED");
      // Änderungen wirken nur künftig: nach einer Änderung von Bedingung, Kategorie, Steuerschlüssel oder Aktiv-Schalter
      // erfasst die Autobuchung nur noch danach importierte Umsätze (Name und Priorität ändern nichts am Treffer).
      const restarts = before.autoBook && changed.some((k) => k !== "name" && k !== "priority");
      const restart = restarts ? { autoBookEnabledAt: now } : {};
      const updated = await tx.bankRule.update({ where: { id }, data: { ...fields, ...restart, updatedBy: who }, select: RULE_SELECT });
      await appendChangeLog(tx, {
        orgId,
        entity: BANK_RULE_ENTITY,
        entityId: id,
        action: "UPDATE",
        actor: who,
        at: now,
        diff: {
          changed,
          ...logFields(fields),
          // Suchtext und Konten nur als „geändert“, wie in logFields.
          changes: changesOf({ values: logFields(before), hidden: hiddenRuleFields(before) }, { values: logFields(fields), hidden: hiddenRuleFields(fields) }),
          ...(restarts ? { autoBookRestartedAt: now.toISOString() } : {}),
          ...(idempotencyId !== undefined ? { idempotencyId, requestSha256: sha } : {}),
        },
      });
      return { rule: toView(updated), changed: true, replayed: false };
    }),
  );
}

export async function archiveBankRule(orgId: string, ruleId: string, actor: string, options: WriteOptions = {}): Promise<BankRuleWriteResult> {
  const id = checkedRuleId(ruleId);
  const who = cleanActor(actor);
  const now = resolveNow(options);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertAccountingEnabledWithinTx(tx, orgId);
      const before = await loadRuleWithinTx(tx, orgId, id);
      if (before.archived) return { rule: toView(before), changed: false, replayed: false };
      // Archiviert = aus: trifft nie wieder, Autobuchung ausgeschaltet.
      const updated = await tx.bankRule.update({
        where: { id },
        data: { archived: true, active: false, autoBook: false, autoBookEnabledAt: null, updatedBy: who },
        select: RULE_SELECT,
      });
      await appendChangeLog(tx, {
        orgId,
        entity: BANK_RULE_ENTITY,
        entityId: id,
        action: "ARCHIVE",
        actor: who,
        at: now,
        diff: { name: before.name, categoryKey: before.categoryKey, autoBookWasOn: before.autoBook },
      });
      return { rule: toView(updated), changed: true, replayed: false };
    }),
  );
}

/**
 * Autobuchung der Regel ein- oder ausschalten (nur Oberfläche, D9; Bestätigung Pflicht). Einschalten: Regel aktiv und nicht
 * archiviert, Kategorie nutzbar und ohne Belegpflicht (sonst `AUTOBOOK_NOT_ALLOWED`), Obergrenze Pflicht; setzt
 * `autoBookEnabledAt = now` (auch beim erneuten Einschalten mit neuer Grenze: wirkt nur künftig). Ausschalten: setzt
 * `autoBookEnabledAt` zurück; schon aus -> unverändert.
 */
export async function setRuleAutoBook(orgId: string, ruleId: string, raw: unknown, actor: string, options: WriteOptions = {}): Promise<BankRuleWriteResult> {
  const id = checkedRuleId(ruleId);
  const input = parseOrValidation(() => bankRuleAutoBookSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(options);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertAccountingEnabledWithinTx(tx, orgId);
      const before = await loadRuleWithinTx(tx, orgId, id);
      if (!input.enabled) {
        if (!before.autoBook) return { rule: toView(before), changed: false, replayed: false };
        const updated = await tx.bankRule.update({ where: { id }, data: { autoBook: false, autoBookEnabledAt: null, updatedBy: who }, select: RULE_SELECT });
        await appendChangeLog(tx, { orgId, entity: BANK_RULE_ENTITY, entityId: id, action: "AUTOBOOK_OFF", actor: who, at: now, diff: { categoryKey: before.categoryKey } });
        return { rule: toView(updated), changed: true, replayed: false };
      }
      if (before.archived || !before.active) throw new AccountingError("AUTOBOOK_NOT_ALLOWED");
      let category: BankCategoryRef;
      try {
        category = await assertRuleCategoryWithinTx(tx, orgId, {
          direction: directionOf(before.direction),
          categoryKey: before.categoryKey,
          taxCode: before.taxCode,
        });
      } catch (e) {
        if (e instanceof AccountingError) throw new AccountingError("AUTOBOOK_NOT_ALLOWED");
        throw e;
      }
      if (category.receiptRequired) throw new AccountingError("AUTOBOOK_NOT_ALLOWED");
      const maxCents = input.maxCents;
      if (maxCents === undefined) throw new AccountingError("VALIDATION");
      const updated = await tx.bankRule.update({
        where: { id },
        data: { autoBook: true, autoBookMaxCents: maxCents, autoBookEnabledAt: now, updatedBy: who },
        select: RULE_SELECT,
      });
      await appendChangeLog(tx, {
        orgId,
        entity: BANK_RULE_ENTITY,
        entityId: id,
        action: "AUTOBOOK_ON",
        actor: who,
        at: now,
        diff: { categoryKey: before.categoryKey, taxCode: before.taxCode, maxCents, enabledAt: now.toISOString(), wasOn: before.autoBook },
      });
      return { rule: toView(updated), changed: true, replayed: false };
    }),
  );
}

/** Regeln der Firma, nach Priorität und Anlage; archivierte nur auf Wunsch. */
export async function listBankRules(orgId: string, options: { includeArchived?: boolean } = {}): Promise<BankRuleView[]> {
  const rows = await dbInternal.bankRule.findMany({
    where: { orgId, ...(options.includeArchived === true ? {} : { archived: false }) },
    orderBy: [{ priority: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    take: 1000,
    select: RULE_SELECT,
  });
  return rows.map(toView);
}

export interface BankRuleHitView {
  id: string;
  ruleId: string;
  transactionId: string;
  outcome: string;
  reasonCode: string | null;
  assignmentId: string | null;
  createdAt: Date;
}

/** Trefferprotokoll der Firma (neueste zuerst, höchstens 200), optional je Regel bzw. Umsatz. */
export async function listBankRuleHits(orgId: string, filter: { ruleId?: string; transactionId?: string; limit?: number } = {}): Promise<BankRuleHitView[]> {
  const limit = Math.min(Math.max(Math.trunc(filter.limit ?? 100), 1), 200);
  return dbInternal.bankRuleHit.findMany({
    where: { orgId, ...(filter.ruleId !== undefined ? { ruleId: filter.ruleId } : {}), ...(filter.transactionId !== undefined ? { transactionId: filter.transactionId } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
    select: { id: true, ruleId: true, transactionId: true, outcome: true, reasonCode: true, assignmentId: true, createdAt: true },
  });
}
