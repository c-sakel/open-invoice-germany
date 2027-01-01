import { dbInternal } from "@/lib/db";
import { parseManual } from "@/domain/incoming/update";
import { plural } from "../dates";
import { DETAIL_MAX, type ControlDef, type ControlResult } from "../types";

export interface ReceiptKeyRow {
  id: string;
  number: string | null;
  supplierContactId: string | null;
  supplierVatId: string | null;
  supplierName: string | null;
  booked: boolean;
  /** Vom Programm schon als Doppel markiert. */
  flagged: boolean;
}

const clean = (s: string | null): string => (s ?? "").toUpperCase().replace(/[^A-Z0-9ÄÖÜ]/g, "");

/** Gleicher Lieferant und gleiche Nummer mehrfach (rein). Dieselbe Datei nimmt die Annahme gar nicht erst zweimal an. */
export function duplicateReceipts(rows: readonly ReceiptKeyRow[]): { open: ReceiptKeyRow[]; booked: ReceiptKeyRow[] } {
  const groups = new Map<string, ReceiptKeyRow[]>();
  // Ein Lieferant kann mal mit, mal ohne Kontakt oder USt-IdNr. erfasst sein: jedes Merkmal verbindet.
  const alias = new Map<string, string>();
  for (const r of rows) {
    const number = clean(r.number);
    const marks = [r.supplierContactId, clean(r.supplierVatId), clean(r.supplierName)].filter((m): m is string => Boolean(m));
    if (number === "" || marks.length === 0) continue;
    const key = marks.map((m) => alias.get(`${m}|${number}`)).find((k) => k !== undefined) ?? `${marks[0]}|${number}`;
    for (const m of marks) alias.set(`${m}|${number}`, key);
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const open: ReceiptKeyRow[] = [];
  const booked: ReceiptKeyRow[] = [];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    // Gezeigt wird der juengere Beleg, er ist der wahrscheinliche Doppelgaenger.
    const last = g[g.length - 1];
    if (g.filter((r) => r.booked).length > 1) booked.push(last);
    // Schon als Doppel erkannt und nicht gebucht: erledigt.
    else if (g.filter((r) => !r.flagged).length > 1) open.push(last);
  }
  return { open, booked };
}

export function duplicateReceiptResult(rows: readonly ReceiptKeyRow[]): ControlResult | null {
  if (rows.length === 0) return null;
  const { open, booked } = duplicateReceipts(rows);
  const count = open.length + booked.length;
  if (count === 0) return { state: "OK", count: 0, text: `${plural(rows.length, "Beleg", "Belege")} verglichen, keiner doppelt.` };
  return {
    state: booked.length > 0 ? "ACTION" : "HINT",
    count,
    text: booked.length > 0 ? `${plural(booked.length, "Beleg ist", "Belege sind")} doppelt gebucht.` : `${plural(open.length, "Beleg ist", "Belege sind")} vielleicht doppelt: gleicher Lieferant, gleiche Nummer.`,
    details: [...booked, ...open].slice(0, DETAIL_MAX).map((r) => ({ text: `Belegnummer ${r.number ?? ""}`, href: `/eingang/${r.id}` })),
  };
}

export const receiptsDuplicate: ControlDef = {
  key: "RECEIPTS_DUPLICATE",
  group: "BELEGE",
  title: "Kein Beleg ist doppelt erfasst",
  why: "Ein doppelter Beleg zieht Kosten und Vorsteuer zweimal ab. Geprüft werden Lieferant und Belegnummer. Dieselbe Datei nimmt das Programm nie zweimal an.",
  rz: "GoBD Rz. 36 bis 44",
  href: "/eingang",
  action: "Vergleichen",
  run: async ({ orgId }) => {
    const rows = await dbInternal.incomingInvoice.findMany({
      where: { orgId, status: { not: "REJECTED" }, docType: { not: "OTHER" } },
      select: { id: true, number: true, supplierContactId: true, supplierVatId: true, supplierName: true, manualJson: true, bookedEntryId: true, duplicateOfId: true },
      orderBy: { receivedAt: "asc" },
    });
    return duplicateReceiptResult(
      rows.map((r) => {
        const manual = r.manualJson === null ? null : parseManual(r.manualJson);
        return {
          id: r.id,
          number: r.number ?? manual?.number ?? null,
          supplierContactId: r.supplierContactId,
          supplierVatId: r.supplierVatId ?? manual?.supplierVatId ?? null,
          supplierName: r.supplierName ?? manual?.supplierName ?? null,
          booked: r.bookedEntryId !== null,
          flagged: r.duplicateOfId !== null,
        };
      }),
    );
  },
};
