/**
 * Lernende Buchungsvorschläge, Datenseite (nur lesend): erkennt den Lieferanten eines Belegs, sucht dessen letzte Buchungen
 * und die gespeicherte Vorgabe (`IncomingSupplierRule`). Die Auswahl trifft `learn.ts`, den Vorschlag `suggest-rules.ts`.
 *
 * Merkmale vom stärksten zum schwächsten: zugeordneter Kontakt, USt-IdNr., IBAN (nur als HMAC verglichen; aus der Datei oder
 * von Hand bestätigt), Name ohne Rechtsform. Das erste Merkmal mit Buchungen zählt. Schützen vor Verwechslung:
 * - Bei IBAN und Name scheiden Buchungen mit anderem Kontakt oder anderer USt-IdNr. aus.
 * - Eine IBAN, die zu mehreren Lieferanten gehört (Zahlungsdienst, Factoring), zählt nicht; dafür genügt, dass eine frühere
 *   Buchung einen anderen Namen nennt als der Beleg. Dasselbe gilt für eine an der IBAN gespeicherte Vorgabe.
 * Stornierte Buchungen zählen nicht (`bookedEntryId` ist dann leer), ebenso Belege ohne Kontierung (an eine Bank- oder
 * Kassenbuchung gehängte Quittungen) und alles vor dem Stichtag „vergessen“.
 */
import type { Prisma } from "@/generated/prisma/client";
import { ciContains, dbInternal } from "@/lib/db";
import { describeError } from "@/lib/safe-error";
import { hasInvoiceXml, readParsedIncoming } from "@/domain/incoming/list";
import { firstNameToken } from "@/domain/incoming/supplier";
import { parseManual } from "@/domain/incoming/update";
import { contradictingName, contradictingSupplier, SUPPLIER_KEY_KINDS, SUPPLIER_KEY_SELECT, supplierKeysOf, type SupplierKeyKind, type SupplierKeys } from "@/domain/incoming/supplier-keys";
import { keywordsOf, LEARN_BOOKINGS, mergedLines, type KeywordBooking, type LearnBooking, type LearnedPayment } from "./learn";

/** Bezeichnung einer Vorgabe ohne bekannten Namen. */
export const UNKNOWN_SUPPLIER = "Unbekannter Lieferant";
const PAGE = 200;
const MAX_PAGES = 5;
/** So viele E-Rechnungen werden höchstens für Stichwörter gelesen (nur bei unbekanntem Lieferanten). */
const KEYWORD_FILES = 30;

const BOOKED_ORDER: Prisma.IncomingInvoiceOrderByWithRelationInput[] = [{ bookedAt: "desc" }, { id: "desc" }];

/** Gebuchte Belege der Firma mit Kontierung. */
export const learnableWhere = (orgId: string): Prisma.IncomingInvoiceWhereInput => ({ orgId, bookedEntryId: { not: null }, allocations: { some: {} } });

export interface SupplierRuleRow {
  id: string;
  kind: string;
  key: string;
  label: string;
  categoryKey: string | null;
  taxCode: string | null;
  forgetBefore: Date | null;
}

export async function loadSupplierRules(orgId: string): Promise<SupplierRuleRow[]> {
  return dbInternal.incomingSupplierRule.findMany({
    where: { orgId },
    orderBy: [{ label: "asc" }, { id: "asc" }],
    select: { id: true, kind: true, key: true, label: true, categoryKey: true, taxCode: true, forgetBefore: true },
  });
}

/**
 * Vergessen? Der Stichtag gilt über jedes starke Merkmal (Kontakt, USt-IdNr.); über IBAN oder Name nur für Treffer, die selbst
 * nicht stärker sind. So löscht „vergessen“ bei einem bloßen Namen nicht das Gelernte eines eindeutig erkannten Lieferanten.
 */
export function isForgotten(rules: readonly SupplierRuleRow[], keys: SupplierKeys, bookedAt: Date | null, foundBy: SupplierKeyKind): boolean {
  const upTo = Math.max(SUPPLIER_KEY_KINDS.indexOf("VAT"), SUPPLIER_KEY_KINDS.indexOf(foundBy));
  return SUPPLIER_KEY_KINDS.slice(0, upTo + 1).some((kind) =>
    rules.some((r) => r.kind === kind && r.key === keys[kind] && r.forgetBefore !== null && (bookedAt === null || bookedAt.getTime() <= r.forgetBefore.getTime())),
  );
}

/** Vorfilter der Datenbank; genau verglichen wird danach mit `supplierKeysOf`. */
function prefilter(kind: SupplierKeyKind, key: string, name: string | null): Prisma.IncomingInvoiceWhereInput | null {
  if (kind === "CONTACT") return { supplierContactId: key };
  if (kind === "VAT") return { OR: [{ supplierVatId: ciContains(key.slice(-2)) }, { supplierVatId: null, manualJson: { not: null } }] };
  if (kind === "IBAN") return { OR: [{ paymentJson: { not: null } }, { manualJson: { not: null } }] };
  const token = firstNameToken(name);
  return token === null ? null : { OR: [{ supplierName: ciContains(token) }, { manualJson: ciContains(token) }] };
}

/** Gehört die IBAN zu mehreren Lieferanten (verschiedene USt-IdNrn. oder, ohne gemeinsame USt-IdNr., verschiedene Namen)? */
function sharedIban(hits: readonly SupplierKeys[]): boolean {
  const vats = new Set(hits.map((h) => h.VAT).filter((v) => v !== undefined));
  if (vats.size > 1) return true;
  if (vats.size === 1 && hits.every((h) => h.VAT !== undefined)) return false;
  return new Set(hits.map((h) => h.NAME)).size > 1;
}

/** Vorgabe an der IBAN eines anders benannten Lieferanten? */
export const pinOfOther = (rule: Pick<SupplierRuleRow, "kind" | "label">, name: string | null): boolean =>
  rule.kind === "IBAN" && rule.label !== UNKNOWN_SUPPLIER && contradictingName(name, rule.label);

/** Ids der letzten Buchungen desselben Lieferanten über genau ein Merkmal (neueste zuerst). */
async function bookingsBy(orgId: string, id: string, { keys: mine, name }: ReturnType<typeof supplierKeysOf>, kind: SupplierKeyKind, rules: readonly SupplierRuleRow[]): Promise<string[]> {
  const key = mine[kind];
  const filter = key === undefined ? null : prefilter(kind, key, name);
  if (filter === null) return [];
  const hits: { id: string; keys: SupplierKeys; name: string | null }[] = [];
  const wanted = kind === "IBAN" ? 4 * LEARN_BOOKINGS : LEARN_BOOKINGS;
  for (let page = 0, cursor: string | undefined; page < MAX_PAGES; page++) {
    const rows = await dbInternal.incomingInvoice.findMany({
      where: { AND: [learnableWhere(orgId), { id: { not: id } }, filter] },
      orderBy: BOOKED_ORDER,
      take: PAGE,
      ...(cursor !== undefined ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { ...SUPPLIER_KEY_SELECT, bookedAt: true },
    });
    for (const r of rows) {
      const { keys: theirs, name: theirName } = supplierKeysOf(r);
      if (theirs[kind] !== key || ((kind === "IBAN" || kind === "NAME") && contradictingSupplier(mine, theirs))) continue;
      if (isForgotten(rules, theirs, r.bookedAt, kind) || isForgotten(rules, mine, r.bookedAt, kind)) continue;
      hits.push({ id: r.id, keys: theirs, name: theirName });
    }
    cursor = rows.at(-1)?.id;
    if (hits.length >= wanted || rows.length < PAGE) break;
  }
  if (kind === "IBAN" && (hits.some((h) => contradictingName(name, h.name)) || sharedIban(hits.map((h) => h.keys)))) return [];
  return hits.slice(0, LEARN_BOOKINGS).map((h) => h.id);
}

export interface MoneyAccountInfo {
  number: number;
  systemKey: string | null;
  archived: boolean;
  /** Direkt am Beleg buchbar: kein Konto mit IBAN (läuft über den Bankumsatz), keine Kasse mit Kassenbuch. */
  direct: boolean;
  cash: boolean;
}

export async function loadMoneyAccounts(orgId: string): Promise<Map<number, MoneyAccountInfo>> {
  const rows = await dbInternal.ledgerAccount.findMany({
    where: { orgId, OR: [{ kind: "MONEY" }, { systemKey: { in: ["BANK", "CASH", "PRIVATE_DEPOSIT"] } }] },
    select: { number: true, systemKey: true, archived: true, iban: true, cashBook: { select: { id: true } } },
  });
  return new Map(
    rows.map((r) => [r.number, { number: r.number, systemKey: r.systemKey, archived: r.archived, direct: !r.archived && r.iban === null && r.cashBook === null, cash: r.systemKey === "CASH" || r.cashBook !== null }]),
  );
}

function paymentOf(mode: string | null, accountNumbers: readonly number[], accounts: ReadonlyMap<number, MoneyAccountInfo>): LearnedPayment | null {
  if (mode === "OPEN") return { method: "OPEN", accountNumber: null };
  const account = accountNumbers.map((n) => accounts.get(n)).findLast((a) => a !== undefined);
  if (account === undefined) return null;
  return { method: account.systemKey === "PRIVATE_DEPOSIT" ? "PRIVATE" : account.cash ? "CASH" : "BANK", accountNumber: account.number };
}

export interface LoadedBooking extends LearnBooking {
  credit: boolean;
  /** Brutto des Belegs (Datei, sonst Erfassung von Hand). */
  grossCents: number | null;
}

/** Kontierung und Zahlweg gebuchter Belege in der Reihenfolge der Ids. */
export async function loadBookings(orgId: string, ids: readonly string[], accounts: ReadonlyMap<number, MoneyAccountInfo>): Promise<LoadedBooking[]> {
  const rows = await dbInternal.incomingInvoice.findMany({
    where: { orgId, id: { in: [...ids] } },
    select: {
      id: true,
      docType: true,
      grossCents: true,
      manualJson: true,
      bookingMode: true,
      allocations: { orderBy: { lineNo: "asc" }, select: { categoryKey: true, taxCode: true, netCents: true, text: true } },
      bookedEntry: { select: { lines: { orderBy: { lineNo: "asc" }, select: { accountNumber: true } } } },
    },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => {
    const r = byId.get(id);
    return r === undefined
      ? []
      : [{ lines: r.allocations, credit: r.docType === "CREDIT_NOTE", grossCents: r.grossCents ?? parseManual(r.manualJson)?.grossCents ?? null, payment: paymentOf(r.bookingMode, (r.bookedEntry?.lines ?? []).map((l) => l.accountNumber), accounts) }];
  });
}

export interface SupplierLearning {
  /** Stärkstes Merkmal des Belegs; null = Lieferant nicht erkennbar. */
  strongest: SupplierKeyKind | null;
  pinned: (SupplierRuleRow & { kind: SupplierKeyKind }) | null;
  /** Merkmal, über das `bookings` gefunden wurden. */
  foundBy: SupplierKeyKind | null;
  bookings: LoadedBooking[];
  rules: SupplierRuleRow[];
}

/** Lieferant, Vorgabe (nur mit nutzbarer Kategorie) und letzte Buchungen eines Belegs; unbekannter Beleg: null. `assumeManualJson`: noch nicht gespeicherte Angaben. */
export async function loadSupplierLearning(orgId: string, id: string, usable: ReadonlySet<string>, accounts: ReadonlyMap<number, MoneyAccountInfo>, assumeManualJson?: string): Promise<SupplierLearning | null> {
  const stored = await dbInternal.incomingInvoice.findFirst({ where: { id, orgId }, select: SUPPLIER_KEY_SELECT });
  if (stored === null) return null;
  const row = assumeManualJson === undefined ? stored : { ...stored, manualJson: assumeManualJson };
  const rules = await loadSupplierRules(orgId);
  const supplier = supplierKeysOf(row);
  const { keys } = supplier;
  const pinOf = (kind: SupplierKeyKind): SupplierLearning["pinned"] => {
    const r = rules.find((x) => x.kind === kind && x.key === keys[kind] && x.categoryKey !== null && usable.has(x.categoryKey) && !pinOfOther(x, supplier.name));
    return r === undefined ? null : { ...r, kind };
  };
  // Eine Vorgabe über ein starkes Merkmal gilt vor jeder Historie, über IBAN oder Name erst nach der stärkeren Historie.
  let pinned = pinOf("CONTACT") ?? pinOf("VAT");
  let foundBy: SupplierKeyKind | null = null;
  let ids: string[] = [];
  for (const kind of SUPPLIER_KEY_KINDS) {
    pinned ??= pinOf(kind);
    ids = await bookingsBy(orgId, id, supplier, kind, rules);
    if (ids.length > 0) {
      foundBy = kind;
      break;
    }
    if (pinned !== null && kind !== "CONTACT") break;
  }
  return {
    strongest: SUPPLIER_KEY_KINDS.find((k) => keys[k] !== undefined) ?? null,
    pinned,
    foundBy,
    bookings: ids.length === 0 ? [] : await loadBookings(orgId, ids, accounts),
    rules,
  };
}

/**
 * Eigene Buchungen mit genau einer Kategorie und ihren Wörtern: Buchungstexte und Positionen der letzten E-Rechnungen.
 * Vergessenes zählt nicht.
 */
export async function loadKeywordBookings(orgId: string, excludeId: string, rules: readonly SupplierRuleRow[]): Promise<KeywordBooking[]> {
  const rows = await dbInternal.incomingInvoice.findMany({
    where: { AND: [learnableWhere(orgId), { id: { not: excludeId } }] },
    orderBy: BOOKED_ORDER,
    take: PAGE,
    select: { ...SUPPLIER_KEY_SELECT, kind: true, originalMime: true, xmlPath: true, bookedAt: true, allocations: { orderBy: { lineNo: "asc" }, select: { categoryKey: true, taxCode: true, netCents: true, text: true } } },
  });
  const out: KeywordBooking[] = [];
  let files = 0;
  for (const r of rows) {
    if (isForgotten(rules, supplierKeysOf(r).keys, r.bookedAt, "NAME")) continue;
    const categories = new Set(mergedLines(r.allocations).map((l) => l.categoryKey));
    const [categoryKey] = categories;
    if (categories.size !== 1 || categoryKey === undefined) continue;
    const texts: (string | null)[] = r.allocations.map((l) => l.text);
    if (hasInvoiceXml(r) && files < KEYWORD_FILES) {
      files += 1;
      try {
        texts.push(...((await readParsedIncoming(orgId, r.id))?.lines ?? []).flatMap((l) => [l.name, l.description]));
      } catch (e) {
        // Nur eine Hilfe: eine nicht lesbare Datei meldet die Integritätsprüfung selbst.
        console.error("Buchungsvorschlag: E-Rechnung für Stichwörter nicht lesbar", describeError(e));
      }
    }
    const words = keywordsOf(texts);
    if (words.size > 0) out.push({ categoryKey, words });
  }
  return out;
}
