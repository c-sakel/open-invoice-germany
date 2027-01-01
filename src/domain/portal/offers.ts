/**
 * Angebote und Auftragsbestaetigungen im Kundenportal. Sichtbar ist nur, was der Betreiber als verschickt fuehrt
 * (nie Entwuerfe, Storniertes oder Archiviertes). Entschieden wird ausschliesslich ueber die vorhandene
 * Angebotsannahme (`decideOffer`): das Portal nutzt dafuer den bestehenden oder einen neuen Annahme-Link, dessen
 * Adresse das Portal nie verlaesst.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { effectiveQuoteStatus } from "@/domain/document/status";
import { createShareLink, isLinkCurrentlyValid, loadQuoteForShare, revealShareLinkToken, ShareLinkError, type ResolvedQuote } from "@/domain/quote-share/link";
import { AlreadyDecidedError, decideOffer, InvalidShareLinkError, type DecideOfferResult } from "@/domain/quote-share/decide";
import { decideOfferInputSchema } from "@/schemas/quote-share";
import type { MailProvider } from "@/lib/mail/provider";
import type { ResolvedPortalLink } from "@/domain/portal/link";

/** OPEN = wartet auf die Entscheidung des Kunden, CONFIRMED = Auftragsbestaetigung. */
export type PortalOfferStatus = "OPEN" | "ACCEPTED" | "REJECTED" | "EXPIRED" | "CONFIRMED";

export interface PortalOffer {
  id: string;
  number: string;
  kind: "QUOTE" | "ORDER_CONFIRMATION";
  issueDate: Date;
  validUntil: Date | null;
  currency: string;
  grossCents: number;
  status: PortalOfferStatus;
}

type OfferRow = { kind: string; status: string; validUntil: Date | null };

/** Eine Regel fuer Liste, Ansicht, Download und Entscheidung. */
function visibleWhere(link: ResolvedPortalLink): Prisma.QuoteWhereInput | null {
  if (!link.showQuotes) return null;
  return {
    orgId: link.orgId,
    customerId: link.customerId,
    kind: { in: ["ANGEBOT", "AUFTRAGSBESTAETIGUNG"] },
    status: { notIn: ["DRAFT", "CANCELLED"] },
    number: { not: null },
    archivedAt: null,
  };
}

export function portalOfferStatus(q: OfferRow, now: Date): PortalOfferStatus {
  if (q.kind === "AUFTRAGSBESTAETIGUNG") return "CONFIRMED";
  const s = effectiveQuoteStatus({ status: q.status, validUntil: q.validUntil }, now);
  return s === "ACCEPTED" || s === "REJECTED" || s === "EXPIRED" ? s : "OPEN";
}

export async function listPortalOffers(link: ResolvedPortalLink, now: Date = new Date()): Promise<PortalOffer[]> {
  const where = visibleWhere(link);
  if (!where) return [];
  const rows = await dbInternal.quote.findMany({
    where,
    orderBy: [{ issueDate: "desc" }, { number: "desc" }],
    select: { id: true, number: true, kind: true, status: true, issueDate: true, validUntil: true, currency: true, grossTotalCents: true },
  });
  const offers = rows.map((q): PortalOffer => ({
    id: q.id,
    number: q.number!,
    kind: q.kind === "AUFTRAGSBESTAETIGUNG" ? "ORDER_CONFIRMATION" : "QUOTE",
    issueDate: q.issueDate,
    validUntil: q.kind === "ANGEBOT" ? q.validUntil : null,
    currency: q.currency,
    grossCents: q.grossTotalCents,
    status: portalOfferStatus(q, now),
  }));
  // Was auf eine Antwort wartet, steht oben (sonst neueste zuerst).
  return [...offers.filter((o) => o.status === "OPEN"), ...offers.filter((o) => o.status !== "OPEN")];
}

/** Sichtbares Angebot oder sichtbare Auftragsbestaetigung; null fuer jeden anderen Fall. */
export async function loadPortalOffer(link: ResolvedPortalLink, quoteId: string, now: Date = new Date()): Promise<{ quote: ResolvedQuote; status: PortalOfferStatus } | null> {
  const where = visibleWhere(link);
  if (!where) return null;
  const visible = await dbInternal.quote.findFirst({ where: { AND: [where, { id: quoteId }] }, select: { id: true } });
  const quote = visible && (await loadQuoteForShare(visible.id));
  return quote ? { quote, status: portalOfferStatus(quote, now) } : null;
}

/** Annahme-Link fuer diese Entscheidung: ein noch gueltiger, sonst ein neuer. */
async function shareTokenFor(quote: ResolvedQuote, now: Date): Promise<string> {
  const links = await dbInternal.quoteShareLink.findMany({
    where: { orgId: quote.orgId, quoteId: quote.id, revokedAt: null, decidedAt: null, tokenEnc: { not: null } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 5,
  });
  for (const l of links) {
    const token = isLinkCurrentlyValid(l, quote, now) ? await revealShareLinkToken(quote.orgId, l.id) : null;
    if (token) return token;
  }
  return (await createShareLink(quote.orgId, quote.id, {}, { actor: "Kundenportal", now })).token;
}

export async function decidePortalOffer(
  link: ResolvedPortalLink,
  quoteId: string,
  raw: unknown,
  ctx: { ip?: string; seen: string; now?: Date; provider?: MailProvider },
): Promise<DecideOfferResult> {
  // Erst die Eingabe pruefen: eine unvollstaendige Antwort erzeugt keinen Annahme-Link.
  decideOfferInputSchema.parse(raw);
  const now = ctx.now ?? new Date();
  const offer = await loadPortalOffer(link, quoteId, now);
  if (!offer || offer.quote.kind !== "ANGEBOT") throw new InvalidShareLinkError();
  if (offer.status === "ACCEPTED" || offer.status === "REJECTED") throw new AlreadyDecidedError();
  if (offer.status !== "OPEN") throw new InvalidShareLinkError();
  let token: string;
  try {
    token = await shareTokenFor(offer.quote, now);
  } catch (e) {
    if (e instanceof ShareLinkError) throw new InvalidShareLinkError();
    throw e;
  }
  return decideOffer(token, raw, ctx);
}
