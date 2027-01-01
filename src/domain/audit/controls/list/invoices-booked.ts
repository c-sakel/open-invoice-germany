import { dbInternal } from "@/lib/db";
import { plural } from "../dates";
import { DETAIL_MAX, type ControlDef } from "../types";

/**
 * Jede festgeschriebene Rechnung ab Buchfuehrungsbeginn steht genau einmal im Journal. Offene Aufgaben (gerade unterwegs
 * oder zu klaeren) zaehlen bei „rechtzeitig gebucht“; bewusst uebergangene Aufgaben haben dort ihren Grund.
 */
export const invoicesBooked: ControlDef = {
  key: "INVOICES_BOOKED",
  group: "NUMMERN",
  title: "Jede Rechnung ist genau einmal gebucht",
  why: "Rechnungen und Buchhaltung müssen zusammenpassen. Eine vergessene oder doppelte Buchung macht Umsatz und Umsatzsteuer falsch.",
  rz: "GoBD Rz. 36 bis 44, 100",
  href: "/einstellungen/buchhaltung",
  action: "Nachbuchen",
  run: async ({ orgId, accounting }) => {
    if (!accounting.on) return null;
    const [invoices, entries, tasks] = await Promise.all([
      dbInternal.invoice.findMany({ where: { orgId, status: { not: "DRAFT" }, number: { not: null }, ...(accounting.start ? { issueDate: { gte: accounting.start } } : {}) }, select: { id: true, number: true } }),
      dbInternal.journalEntry.findMany({ where: { orgId, origin: "INVOICE", reversesEntryId: null, reversedBy: { is: null } }, select: { originId: true } }),
      dbInternal.postingTask.findMany({ where: { orgId, origin: "INVOICE" }, select: { originId: true, status: true, journalEntryId: true, resolution: true } }),
    ]);
    if (invoices.length === 0) return { state: "OK", count: 0, text: "Noch keine Rechnung seit Beginn der Buchhaltung." };
    const active = new Map<string, number>();
    for (const e of entries) if (e.originId) active.set(e.originId, (active.get(e.originId) ?? 0) + 1);
    const task = new Map(tasks.map((t) => [t.originId, t]));
    // Von Hand gebucht oder als erledigt bestaetigt: zaehlt, solange diese Buchung nicht zurueckgenommen ist.
    const byHand = tasks.filter((t) => t.status === "POSTED" && !active.has(t.originId) && t.journalEntryId !== null).map((t) => t.journalEntryId as string);
    const reversed = new Set<string>();
    for (let i = 0; i < byHand.length; i += 500) {
      for (const r of await dbInternal.journalEntry.findMany({ where: { orgId, reversesEntryId: { in: byHand.slice(i, i + 500) } }, select: { reversesEntryId: true } })) if (r.reversesEntryId) reversed.add(r.reversesEntryId);
    }
    const missing = invoices.filter((i) => {
      if (active.has(i.id)) return false;
      const t = task.get(i.id);
      if (t === undefined) return true;
      return t.status === "POSTED" && t.journalEntryId !== null && reversed.has(t.journalEntryId);
    });
    const twice = invoices.filter((i) => (active.get(i.id) ?? 0) > 1);
    const count = missing.length + twice.length;
    if (count === 0) return { state: "OK", count: 0, text: `${plural(invoices.length, "Rechnung", "Rechnungen")} mit der Buchhaltung verglichen, alles stimmt.` };
    return {
      state: "ACTION",
      count,
      text: [missing.length > 0 ? `${plural(missing.length, "Rechnung fehlt", "Rechnungen fehlen")} in der Buchhaltung.` : "", twice.length > 0 ? `${plural(twice.length, "Rechnung ist", "Rechnungen sind")} doppelt gebucht.` : ""].filter(Boolean).join(" "),
      details: [...missing, ...twice].slice(0, DETAIL_MAX).map((i) => ({ text: `Rechnung ${i.number ?? ""}`, href: `/rechnungen/${i.id}` })),
    };
  },
};
