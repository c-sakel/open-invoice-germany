/**
 * Schutz vor doppeltem Umsatz: Gibt es die Einnahme schon, als weitere Einnahme oder als eigene Rechnung?
 * BLOCK = dieselbe eigene Rechnung (Nummer und Betrag gleich), nicht buchbar. WARN = wahrscheinlich doppelt, der
 * Bediener muss es ausdruecklich bestaetigen.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { formatCents } from "@/lib/money";
import { berlinDateKey } from "@/lib/berlin-time";
import { normalizeName } from "@/domain/incoming/receive";
import { numberKeyOf } from "./types";

type Db = Prisma.TransactionClient | PrismaClient;
const DAY_MS = 86_400_000;
/** Abstand der Rechnungsdaten, bis zu dem gleiche Betraege auffallen. */
export const DUPLICATE_DAYS = 45;

export interface IncomeConflict {
  level: "BLOCK" | "WARN";
  source: "OWN_INVOICE" | "INCOME";
  id: string;
  href: string;
  message: string;
}

export interface ConflictCandidate {
  id: string | null;
  kind: string;
  number: string | null;
  issueDate: Date | null;
  customerId: string | null;
  buyerName: string | null;
  description: string | null;
  grossCents: number;
}

const dayDe = (d: Date): string => berlinDateKey(d).split("-").reverse().join(".");

export async function findIncomeConflicts(db: Db, orgId: string, c: ConflictCandidate): Promise<IncomeConflict[]> {
  const out: IncomeConflict[] = [];
  const key = numberKeyOf(c.number);
  const credit = c.kind === "CREDIT_NOTE";
  const near = c.issueDate === null ? null : { gte: new Date(c.issueDate.getTime() - DUPLICATE_DAYS * DAY_MS), lte: new Date(c.issueDate.getTime() + DUPLICATE_DAYS * DAY_MS) };
  const name = normalizeName(c.buyerName);
  const samePartner = (customerId: string | null, other: string | null): boolean => {
    if (c.customerId !== null && customerId !== null) return c.customerId === customerId;
    const o = normalizeName(other);
    return name !== null && o !== null && (name === o || name.includes(o) || o.includes(name));
  };
  const text = `${c.number ?? ""} ${c.description ?? ""}`.toUpperCase();

  // Eigene Rechnungen: gleiche Nummer, gleicher Betrag in zeitlicher Naehe, oder Nummer im Text der Einnahme genannt.
  const number = c.number?.trim() ?? "";
  const invoices = await db.invoice.findMany({
    where: {
      orgId,
      status: { not: "DRAFT" },
      number: { not: null },
      OR: [
        ...(number !== "" ? [{ number }, { number: number.toUpperCase() }] : []),
        ...(near !== null && c.grossCents > 0 ? [{ grossTotalCents: { in: [c.grossCents, -c.grossCents] }, issueDate: near }, { payableCents: c.grossCents, issueDate: near }] : []),
      ],
    },
    select: { id: true, number: true, type: true, issueDate: true, grossTotalCents: true, payableCents: true, customerId: true, customer: { select: { name: true } } },
    orderBy: [{ issueDate: "desc" }, { id: "asc" }],
    take: 50,
  });
  for (const i of invoices) {
    if ((i.type === "CREDIT_NOTE") !== credit) continue;
    const sameNumber = key !== null && numberKeyOf(i.number) === key;
    const sameAmount = Math.abs(i.payableCents ?? i.grossTotalCents) === c.grossCents || Math.abs(i.grossTotalCents) === c.grossCents;
    const mentioned = i.number !== null && i.number.length >= 4 && text.includes(i.number.toUpperCase());
    const partnerKnown = c.customerId !== null || name !== null;
    if (!sameNumber && !(sameAmount && (mentioned || !partnerKnown || samePartner(i.customerId, i.customer.name)))) continue;
    const block = sameNumber && sameAmount;
    out.push({
      level: block ? "BLOCK" : "WARN",
      source: "OWN_INVOICE",
      id: i.id,
      href: `/rechnungen/${i.id}`,
      message: `${block ? "Das ist" : sameNumber ? "Dieselbe Nummer trägt" : "Gleicher Betrag wie"} deine eigene Rechnung ${i.number} vom ${dayDe(i.issueDate)} über ${formatCents(Math.abs(i.grossTotalCents))} an ${i.customer.name}.`,
    });
  }

  const incomes = await db.externalIncome.findMany({
    where: {
      orgId,
      status: { not: "DISCARDED" },
      ...(c.id !== null ? { id: { not: c.id } } : {}),
      OR: [...(key !== null ? [{ numberKey: key }] : []), ...(near !== null && c.grossCents > 0 ? [{ grossCents: c.grossCents, issueDate: near }] : [])],
    },
    select: { id: true, kind: true, status: true, number: true, numberKey: true, issueDate: true, grossCents: true, customerId: true, buyerName: true },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: 50,
  });
  for (const i of incomes) {
    if ((i.kind === "CREDIT_NOTE") !== credit) continue;
    const sameNumber = key !== null && i.numberKey === key;
    // Verschiedene Nummern sind verschiedene Rechnungen, auch bei gleichem Betrag und Kunden (z. B. Monatsrechnungen).
    if (!sameNumber && key !== null && i.numberKey !== null) continue;
    if (!sameNumber && !(c.issueDate !== null && i.issueDate !== null && c.issueDate.getTime() === i.issueDate.getTime() && (i.kind === c.kind || samePartner(i.customerId, i.buyerName)))) continue;
    out.push({
      level: "WARN",
      source: "INCOME",
      id: i.id,
      href: `/einnahmen/${i.id}`,
      message: `Es gibt schon eine Einnahme${i.number ? ` mit der Nummer ${i.number}` : ""} über ${formatCents(i.grossCents)}${i.issueDate ? ` vom ${dayDe(i.issueDate)}` : ""}${i.status === "DRAFT" ? " (noch nicht geprüft)" : ""}.`,
    });
  }
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === "BLOCK" ? -1 : 1)).slice(0, 5);
}
