/**
 * Sammler fuer die SEPA-Ueberweisungsdatei: vorbereiten, ansehen, herunterladen, zuruecknehmen. Das Programm schickt nichts an
 * eine Bank und bucht nichts; ein Beleg gilt erst durch die Bankzahlung als bezahlt.
 *
 * Schutz vor doppelter Zahlung: `activeKey` (Unique auf der Beleg-Id) laesst je Beleg nur eine gueltige Ueberweisung zu, der
 * Anfrageschluessel nur einen Sammler je Absenden. Die Datei wird gespeichert und bei jedem Herunterladen gleich ausgegeben
 * (gleiche MsgId, die Bank kann eine zweite Einreichung erkennen); nach der Ruecknahme gibt es sie nicht mehr.
 */
import { createHash, randomBytes } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { lockOrganization } from "@/lib/db-lock";
import { isValidIban, maskIban, normalizeIban } from "@/lib/iban";
import { addIsoDays, formatIsoDayDe, isoDayDate, isoDayOf } from "@/lib/iso-day";
import { formatCents } from "@/lib/money";
import { resolvePayeeName } from "@/lib/payee-name";
import { buildCreditTransferXml, MAX_NAME, MAX_REMITTANCE, SepaFileError, sepaText } from "@/lib/sepa-credit-transfer";
import { appendChangeLog } from "@/domain/audit";
import { InvalidOperationError, NotFoundError, ValidationError } from "@/domain/errors";
import { listOpenIncoming } from "@/domain/accounting/bank/suggest-debit";
import { prepareTransferSchema, skontoFor } from "@/schemas/transfer";
import { payablesById } from "./payables";

const ENTITY = "PAYMENT_ORDER";
const NOT_FOUND = "Überweisungsdatei nicht gefunden.";
/** Weiter im Voraus nehmen viele Banken keine Termin-Ueberweisung an. */
export const MAX_DAYS_AHEAD = 90;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export interface Debtor {
  name: string;
  iban: string | null;
  bic: string | null;
}

/** Eigenes Konto aus den Stammdaten; `iban` null = fehlt oder ungueltig. */
export async function debtorOf(orgId: string): Promise<Debtor> {
  const org = await dbInternal.organization.findUniqueOrThrow({ where: { id: orgId }, select: { legalName: true, accountHolder: true, iban: true, bic: true } });
  const iban = org.iban ? normalizeIban(org.iban) : null;
  const bic = org.bic?.replace(/\s/g, "").toUpperCase() || null;
  return { name: resolvePayeeName(org.accountHolder, org.legalName), iban: iban !== null && isValidIban(iban) ? iban : null, bic };
}

const isUnique = (e: unknown, field: string) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && JSON.stringify(e.meta ?? {}).includes(field);

export async function prepareOrder(orgId: string, raw: unknown, actor: string, now: Date = new Date()): Promise<{ id: string; created: boolean }> {
  const input = prepareTransferSchema.parse(raw);
  const existing = async () => {
    const row = await dbInternal.paymentOrder.findUnique({ where: { orgId_requestKey: { orgId, requestKey: input.requestKey } }, select: { id: true, status: true, items: { select: { incomingInvoiceId: true } } } });
    if (row === null) return null;
    const wanted = new Set(input.items.map((i) => i.incomingInvoiceId));
    if (row.status !== "PREPARED" || row.items.length !== wanted.size || row.items.some((i) => !wanted.has(i.incomingInvoiceId))) throw new ValidationError("Aus dieser Seite wurde schon eine andere Datei erstellt. Bitte die Seite neu laden.");
    return row;
  };
  const done = await existing();
  if (done) return { id: done.id, created: false };

  const today = berlinDateKey(now);
  if (input.executionDay < today) throw new ValidationError("Der Ausführungstag liegt in der Vergangenheit.");
  if (input.executionDay > addIsoDays(today, MAX_DAYS_AHEAD)) throw new ValidationError(`Der Ausführungstag darf höchstens ${MAX_DAYS_AHEAD} Tage voraus liegen.`);
  if (new Set(input.items.map((i) => i.incomingInvoiceId)).size !== input.items.length) throw new ValidationError("Ein Beleg ist doppelt ausgewählt.");
  const debtor = await debtorOf(orgId);
  if (debtor.iban === null) throw new ValidationError("In den Stammdaten fehlt eine gültige IBAN für das eigene Konto.");

  const payables = new Map((await payablesById(orgId, input.items.map((i) => i.incomingInvoiceId), now)).map((p) => [p.id, p]));
  const stamp = `OI${today.replaceAll("-", "")}-${randomBytes(6).toString("hex").toUpperCase()}`;
  const items = input.items.map((wanted, index) => {
    const p = payables.get(wanted.incomingInvoiceId);
    if (!p) throw new ValidationError("Ein ausgewählter Beleg ist nicht mehr offen. Bitte die Seite neu laden.");
    const label = `${p.supplier}${p.number ? ` ${p.number}` : ""}`;
    if (p.preparedOrderId !== null) throw new ValidationError(`${label}: Die Überweisung ist schon vorbereitet.`);
    if (p.blocked !== null || p.iban === null) throw new ValidationError(`${label}: ${p.blocked ?? "Die IBAN fehlt."}`);
    if (p.ibanChanged && !wanted.ibanConfirmed) throw new ValidationError(`${label}: Die Bankverbindung hat sich geändert. Bitte erst beim Lieferanten nachfragen und bestätigen.`);
    const step = wanted.skonto ? skontoFor(p.skonto, input.executionDay) : null;
    if (wanted.skonto && step === null) throw new ValidationError(`${label}: Die Skontofrist ist am Ausführungstag abgelaufen.`);
    const skontoCents = step?.discountCents ?? 0;
    return {
      orgId,
      incomingInvoiceId: p.id,
      activeKey: p.id,
      position: index + 1,
      creditorName: sepaText(p.recipient, MAX_NAME),
      creditorIban: p.iban,
      remittance: sepaText(p.remittance, MAX_REMITTANCE),
      endToEndId: `${stamp}-${String(index + 1).padStart(3, "0")}`,
      amountCents: p.amountCents - skontoCents,
      skontoCents,
      ibanConfirmed: p.ibanChanged !== null,
    };
  });
  const totalCents = items.reduce((sum, i) => sum + i.amountCents, 0);
  if (totalCents !== input.expectedTotalCents) throw new ValidationError(`Die Summe hat sich geändert (jetzt ${formatCents(totalCents)}). Bitte die Seite neu laden und noch einmal prüfen.`);

  let fileXml: string;
  try {
    fileXml = buildCreditTransferXml({
      messageId: stamp,
      createdAt: now,
      executionDate: input.executionDay,
      debtor: { ...debtor, iban: debtor.iban },
      transfers: items.map((i) => ({ endToEndId: i.endToEndId, amountCents: i.amountCents, name: i.creditorName, iban: i.creditorIban, remittance: i.remittance })),
    });
  } catch (e) {
    if (e instanceof SepaFileError) throw new ValidationError(e.message);
    throw e;
  }
  const fileSha256 = sha256(fileXml);
  try {
    const id = await withChangeLogRetry(() =>
      dbInternal.$transaction(async (tx) => {
        await lockOrganization(tx, orgId);
        const order = await tx.paymentOrder.create({
          data: {
            orgId,
            requestKey: input.requestKey,
            messageId: stamp,
            executionDate: isoDayDate(input.executionDay),
            debtorName: sepaText(debtor.name, MAX_NAME),
            debtorIban: debtor.iban!,
            debtorBic: debtor.bic,
            itemCount: items.length,
            totalCents,
            fileName: `Ueberweisungen-${input.executionDay}-${stamp.slice(-6)}.xml`,
            fileXml,
            fileSha256,
            createdBy: actor,
            createdAt: now,
          },
          select: { id: true },
        });
        await tx.paymentOrderItem.createMany({ data: items.map((i) => ({ ...i, orderId: order.id })) });
        await appendChangeLog(tx, {
          orgId,
          entity: ENTITY,
          entityId: order.id,
          action: "CREATE",
          actor,
          at: now,
          diff: {
            executionDay: input.executionDay,
            totalCents,
            fileSha256,
            items: items.map((i) => ({ incomingInvoiceId: i.incomingInvoiceId, amountCents: i.amountCents, skontoCents: i.skontoCents, iban: maskIban(i.creditorIban), ibanConfirmed: i.ibanConfirmed })),
          },
        });
        return order.id;
      }),
    );
    return { id, created: true };
  } catch (e) {
    // Zweites Absenden derselben Seite: der erste Sammler gilt.
    if (isUnique(e, "requestKey") || isUnique(e, "activeKey")) {
      const same = await existing();
      if (same) return { id: same.id, created: false };
    }
    if (isUnique(e, "activeKey")) throw new ValidationError("Für einen der Belege wurde gerade schon eine Überweisung vorbereitet. Bitte die Seite neu laden.");
    throw e;
  }
}

export interface OrderItemView {
  id: string;
  incomingInvoiceId: string;
  creditorName: string;
  creditorIban: string;
  remittance: string;
  amountCents: number;
  skontoCents: number;
  state: "PREPARED" | "PAID" | "RELEASED";
}

export interface OrderView {
  id: string;
  status: "PREPARED" | "REVERTED";
  executionDay: string;
  debtorName: string;
  debtorIban: string;
  itemCount: number;
  totalCents: number;
  fileName: string;
  createdAt: Date;
  revertedAt: Date | null;
  items: OrderItemView[];
}

const ORDER_SELECT = {
  id: true, status: true, executionDate: true, debtorName: true, debtorIban: true, itemCount: true, totalCents: true, fileName: true, createdAt: true, revertedAt: true,
  items: { orderBy: { position: "asc" }, select: { id: true, incomingInvoiceId: true, creditorName: true, creditorIban: true, remittance: true, amountCents: true, skontoCents: true, activeKey: true, incomingInvoice: { select: { status: true, bookedEntryId: true } } } },
} as const satisfies Prisma.PaymentOrderSelect;

async function viewsOf(orgId: string, rows: Prisma.PaymentOrderGetPayload<{ select: typeof ORDER_SELECT }>[]): Promise<OrderView[]> {
  const ids = [...new Set(rows.flatMap((r) => r.items.filter((i) => i.activeKey !== null).map((i) => i.incomingInvoiceId)))];
  const open = ids.length === 0 ? new Set<string>() : new Set((await listOpenIncoming(orgId, ids.length === 1 ? ids[0] : undefined)).map((o) => o.id));
  return rows.map(({ executionDate, items, status, ...r }) => ({
    ...r,
    status: status as OrderView["status"],
    executionDay: isoDayOf(executionDate),
    items: items.map(({ activeKey, incomingInvoice, ...i }) => ({ ...i, state: activeKey === null ? "RELEASED" : incomingInvoice.status === "PAID" || (incomingInvoice.bookedEntryId !== null && !open.has(i.incomingInvoiceId)) ? "PAID" : "PREPARED" })),
  }));
}

export async function listOrders(orgId: string, take = 20): Promise<OrderView[]> {
  return viewsOf(orgId, await dbInternal.paymentOrder.findMany({ where: { orgId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take, select: ORDER_SELECT }));
}

export async function getOrder(orgId: string, id: string): Promise<OrderView> {
  const row = await dbInternal.paymentOrder.findFirst({ where: { id, orgId }, select: ORDER_SELECT });
  if (!row) throw new NotFoundError(NOT_FOUND);
  return (await viewsOf(orgId, [row]))[0]!;
}

/** Vorbereitete Ueberweisung eines Belegs (Anzeige am Beleg). */
export async function orderOfReceipt(orgId: string, incomingInvoiceId: string): Promise<{ orderId: string; createdAt: Date; executionDay: string; amountCents: number } | null> {
  const item = await dbInternal.paymentOrderItem.findFirst({ where: { orgId, activeKey: incomingInvoiceId }, select: { orderId: true, amountCents: true, order: { select: { createdAt: true, executionDate: true } } } });
  return item && { orderId: item.orderId, amountCents: item.amountCents, createdAt: item.order.createdAt, executionDay: isoDayOf(item.order.executionDate) };
}

/** Die gespeicherte Datei, unveraendert und mit geprueftem Hash. Nach einer Ruecknahme gesperrt. */
export async function orderFile(orgId: string, id: string): Promise<{ fileName: string; mime: string; bytes: Buffer }> {
  const row = await dbInternal.paymentOrder.findFirst({ where: { id, orgId }, select: { status: true, fileName: true, fileXml: true, fileSha256: true, items: { where: { activeKey: null }, select: { id: true }, take: 1 } } });
  if (!row) throw new NotFoundError(NOT_FOUND);
  if (row.status !== "PREPARED" || row.items.length > 0) throw new InvalidOperationError("Diese Datei wurde zurückgenommen und lässt sich nicht mehr herunterladen.");
  if (sha256(row.fileXml) !== row.fileSha256) throw new Error("Überweisungsdatei: Prüfsumme stimmt nicht");
  return { fileName: row.fileName, mime: "application/xml", bytes: Buffer.from(row.fileXml, "utf8") };
}

/** Nimmt den Sammler oder eine einzelne Ueberweisung daraus zurueck; die Belege lassen sich danach neu vorbereiten. */
export async function revertOrder(orgId: string, id: string, itemId: string | null, actor: string, now: Date = new Date()): Promise<void> {
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const order = await tx.paymentOrder.findFirst({ where: { id, orgId }, select: { id: true, status: true, items: { select: { id: true, activeKey: true, incomingInvoiceId: true } } } });
      if (!order) throw new NotFoundError(NOT_FOUND);
      const active = order.items.filter((i) => i.activeKey !== null);
      if (itemId !== null && !order.items.some((i) => i.id === itemId)) throw new NotFoundError("Überweisung nicht gefunden.");
      const release = active.filter((i) => itemId === null || i.id === itemId);
      if (release.length === 0) return;
      await tx.paymentOrderItem.updateMany({ where: { orgId, id: { in: release.map((i) => i.id) } }, data: { activeKey: null, releasedBy: actor, releasedAt: now } });
      const all = release.length === active.length;
      if (all) await tx.paymentOrder.update({ where: { id: order.id }, data: { status: "REVERTED", revertedBy: actor, revertedAt: now }, select: { id: true } });
      await appendChangeLog(tx, { orgId, entity: ENTITY, entityId: order.id, action: all ? "REVERT" : "RELEASE_ITEM", actor, at: now, diff: { incomingInvoiceIds: release.map((i) => i.incomingInvoiceId) } });
    }),
  );
}

export const orderTitle = (o: Pick<OrderView, "itemCount" | "executionDay">): string => `${o.itemCount === 1 ? "1 Überweisung" : `${o.itemCount} Überweisungen`} zum ${formatIsoDayDe(o.executionDay)}`;
