/** Protokoll des Pruefzugangs in Worten: aus der gespeicherten Adresse wird "Rechnung RE-2026-0012" oder "Journal, 2026". */
import { dbInternal } from "@/lib/db";
import { auditorLimit } from "@/lib/auth/access-routes";
import { AUDITOR_HOME, type AuditorDocument } from "@/lib/auth/auditor";
import { formatIsoDayDe, isIsoDay } from "@/lib/iso-day";
import { NAV_GROUPS, SETTINGS_ITEMS } from "@/lib/nav";
import { documentId } from "./auditor-period";

const KIND: Record<AuditorDocument, string> = {
  INVOICE: "Rechnung", QUOTE: "Angebot", DELIVERY_NOTE: "Lieferschein", INCOME: "Einnahme", INCOMING: "Beleg", ATTACHMENT: "Anhang", DUNNING: "Mahnung", DATEV: "DATEV-Stapel",
};

const PAGES = [
  { href: AUDITOR_HOME, label: "Startseite der Prüfung" },
  ...NAV_GROUPS.flatMap((g) => g.items),
  ...SETTINGS_ITEMS,
  { href: "/einstellungen/pruefung/protokoll", label: "Änderungsprotokoll" },
  { href: "/api/settings/audit/log", label: "Änderungsprotokoll als Tabelle" },
  { href: "/api/settings/procedure-doc", label: "Verfahrensdokumentation" },
  { href: "/api/cash-books", label: "Kassenbuch als Tabelle" },
  { href: "/api/incoming-invoices/export", label: "Belege als Paket" },
  { href: "/api/exports", label: "Liste als Tabelle" },
  { href: "/dokumente", label: "Angebote" },
  { href: "/lieferscheine", label: "Lieferscheine" },
]
  .filter((p) => !p.href.includes("?") && p.href !== "/")
  .sort((a, b) => b.href.length - a.href.length);

/** Zeitraum aus den Angaben der Adresse. */
function period(q: URLSearchParams): string {
  const year = q.get("year") ?? q.get("jahr");
  if (year) return `, ${year}`;
  const day = q.get("stichtag");
  if (day && isIsoDay(day)) return `, Stand ${formatIsoDayDe(day)}`;
  const [from, to] = [q.get("from") ?? q.get("von"), q.get("to") ?? q.get("bis")];
  if (!from || !to || !isIsoDay(from) || !isIsoDay(to)) return "";
  if (from.endsWith("-01-01") && to.endsWith("-12-31")) return from.slice(0, 4) === to.slice(0, 4) ? `, ${from.slice(0, 4)}` : `, ${from.slice(0, 4)} bis ${to.slice(0, 4)}`;
  return `, ${formatIsoDayDe(from)} bis ${formatIsoDayDe(to)}`;
}

async function numbers(orgId: string, kind: AuditorDocument, ids: string[]): Promise<Map<string, string>> {
  const where = { orgId, id: { in: ids } };
  const rows: { id: string; number: string | null }[] =
    kind === "INVOICE" ? await dbInternal.invoice.findMany({ where, select: { id: true, number: true } })
    : kind === "QUOTE" ? await dbInternal.quote.findMany({ where, select: { id: true, number: true } })
    : kind === "DELIVERY_NOTE" ? await dbInternal.deliveryNote.findMany({ where, select: { id: true, number: true } })
    : kind === "INCOMING" ? await dbInternal.incomingInvoice.findMany({ where, select: { id: true, number: true } })
    : [];
  return new Map(rows.flatMap((r) => (r.number ? [[r.id, r.number] as const] : [])));
}

/** Beschriftung je Adresse, in derselben Reihenfolge. */
export async function auditorViewLabels(orgId: string, paths: readonly string[]): Promise<string[]> {
  const parsed = paths.map((p) => {
    const [pathname = "", query = ""] = p.split("?");
    const limit = auditorLimit("GET", pathname);
    return { pathname, query: new URLSearchParams(query), kind: limit?.by === "document" ? limit.kind : null };
  });
  const known = new Map<string, string>();
  for (const kind of new Set(parsed.flatMap((p) => (p.kind ? [p.kind] : [])))) {
    const ids = [...new Set(parsed.filter((p) => p.kind === kind).map((p) => documentId(p.pathname)))];
    for (const [id, number] of await numbers(orgId, kind, ids)) known.set(`${kind}:${id}`, number);
  }
  return parsed.map(({ pathname, query, kind }, i) => {
    if (kind) {
      const number = known.get(`${kind}:${documentId(pathname)}`);
      return `${KIND[kind]}${number ? ` ${number}` : ""}${pathname.startsWith("/api/") ? " (Datei)" : ""}`;
    }
    const page = PAGES.find((p) => pathname === p.href || pathname.startsWith(`${p.href}/`));
    if (!page) return paths[i]!;
    return `${page.label}${pathname.endsWith("/csv") ? " als Tabelle" : ""}${period(query)}`;
  });
}
