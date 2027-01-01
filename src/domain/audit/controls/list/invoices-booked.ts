import { plural } from "../dates";
import { invoiceGaps } from "../invoice-gaps";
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
    const { total, missing, twice } = await invoiceGaps(orgId, accounting.start);
    if (total === 0) return { state: "OK", count: 0, text: "Noch keine Rechnung seit Beginn der Buchhaltung." };
    const count = missing.length + twice.length;
    if (count === 0) return { state: "OK", count: 0, text: `${plural(total, "Rechnung", "Rechnungen")} mit der Buchhaltung verglichen, alles stimmt.` };
    return {
      state: "ACTION",
      count,
      text: [missing.length > 0 ? `${plural(missing.length, "Rechnung fehlt", "Rechnungen fehlen")} in der Buchhaltung.` : "", twice.length > 0 ? `${plural(twice.length, "Rechnung ist", "Rechnungen sind")} doppelt gebucht.` : ""].filter(Boolean).join(" "),
      details: [
        ...(missing.length >= DETAIL_MAX ? [{ text: "Beginnt die Buchhaltung erst später? Dann zuerst den Beginn anpassen", href: "/einstellungen/buchhaltung" }] : []),
        ...[...missing, ...twice].map((i) => ({ text: `Rechnung ${i.number ?? ""}`, href: `/rechnungen/${i.id}` })),
      ].slice(0, DETAIL_MAX),
    };
  },
};
