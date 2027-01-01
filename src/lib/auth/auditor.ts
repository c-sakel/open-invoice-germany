/**
 * Pruefzugang (Rolle "Betriebsprüfung"): was ein Pruefer lesend oeffnen darf und wie die Adresse auf die Pruefungsjahre begrenzt
 * wird. Reine Daten. Hier gilt eine Positivliste: Seiten und Downloads ohne Eintrag bleiben fuer den Pruefer gesperrt, auch neue.
 * Geschrieben wird mit dieser Rolle nie (roles.ts#allows), deshalb stehen hier nur Lesewege (GET).
 */

/** Welche Angabe der Adresse den Zeitraum bestimmt. */
export type AuditorLimit =
  /** Von und Bis als Tag; `latest`: ohne Angabe beginnt die Auswertung im letzten Pruefungsjahr. */
  | { by: "range"; from: string; to: string; latest?: boolean }
  /** Stichtag. */
  | { by: "day"; param: string }
  | { by: "year"; param: string }
  /** Ein einzelner Beleg: sein Datum entscheidet. */
  | { by: "document"; kind: AuditorDocument }
  /** Ohne Zeitraum, mit Grund. */
  | { by: "none"; why: string };

export type AuditorDocument = "INVOICE" | "QUOTE" | "DELIVERY_NOTE" | "INCOME" | "INCOMING" | "ATTACHMENT" | "DUNNING" | "DATEV";

/** Startseite des Pruefzugangs. */
export const AUDITOR_HOME = "/pruefung";

const days = { by: "range", from: "from", to: "to" } as const;
const vonBis = { by: "range", from: "von", to: "bis" } as const;
const year = { by: "year", param: "year" } as const;
const doc = (kind: AuditorDocument) => ({ by: "document", kind }) as const;
const none = (why: string) => ({ by: "none", why }) as const;

/** Muster wie in access-routes.ts. */
export const AUDITOR_PATHS: Readonly<Record<string, AuditorLimit>> = {
  [AUDITOR_HOME]: none("Startseite ohne Belege"),

  // Verkauf
  "/rechnungen": days,
  "/rechnungen/[id]": doc("INVOICE"),
  "/dokumente": days,
  "/dokumente/[id]": doc("QUOTE"),
  "/lieferscheine": days,
  "/lieferscheine/[id]": doc("DELIVERY_NOTE"),
  "/einnahmen": days,
  "/einnahmen/[id]": doc("INCOME"),
  "/api/invoices/[id]/pdf": doc("INVOICE"),
  "/api/invoices/[id]/xrechnung": doc("INVOICE"),
  "/api/invoices/[id]/zugferd": doc("INVOICE"),
  "/api/invoices/[id]/timeline": doc("INVOICE"),
  "/api/documents/[id]/pdf": doc("QUOTE"),
  "/api/documents/[id]/timeline": doc("QUOTE"),
  "/api/delivery-notes/[id]/pdf": doc("DELIVERY_NOTE"),
  "/api/delivery-notes/[id]/timeline": doc("DELIVERY_NOTE"),
  "/api/incomes/[id]/file": doc("INCOME"),
  "/api/incomes/[id]/preview": doc("INCOME"),
  "/api/attachments/[id]": doc("ATTACHMENT"),
  "/api/dunnings/[id]/pdf": doc("DUNNING"),
  "/kunden": none("Stammdaten im heutigen Stand"),
  "/produkte": none("Stammdaten im heutigen Stand"),

  // Eingangsseite und Bank
  "/eingang": vonBis,
  "/eingang/[id]": doc("INCOMING"),
  "/eingang/[id]/druck": doc("INCOMING"),
  "/api/incoming-invoices/[id]/file": doc("INCOMING"),
  "/api/incoming-invoices/[id]/preview": doc("INCOMING"),
  "/api/incoming-invoices/[id]/attachment/[n]": doc("INCOMING"),
  "/api/incoming-invoices/export": days,
  "/bankabgleich": vonBis,
  "/buchhaltung/kasse": none("Nur die Liste der Kassenbücher"),
  "/buchhaltung/kasse/[id]": year,
  "/api/cash-books/[id]/export": year,
  "/buchhaltung/fahrten": { by: "year", param: "jahr" },

  // Buchhaltung und Auswertungen
  "/buchhaltung/uebersicht": year,
  "/buchhaltung/uebersicht/csv": year,
  "/buchhaltung/umsaetze": { ...vonBis, latest: true },
  "/buchhaltung/umsaetze/csv": { ...vonBis, latest: true },
  "/buchhaltung/kostenstellen": { ...vonBis, latest: true },
  "/buchhaltung/kostenstellen/csv": { ...vonBis, latest: true },
  "/buchhaltung/offene-posten": { by: "day", param: "stichtag" },
  "/buchhaltung/offene-posten/csv": { by: "day", param: "stichtag" },
  "/buchhaltung/journal": year,
  "/buchhaltung/perioden": year,
  "/buchhaltung/datev": year,
  "/api/datev/[id]/file": doc("DATEV"),
  "/api/datev/[id]/receipts": doc("DATEV"),
  "/buchhaltung/umsatzsteuer": year,
  "/buchhaltung/oss": year,
  "/buchhaltung/oss/csv": year,
  "/buchhaltung/anlagen": none("Anlagen reichen über viele Jahre"),
  "/buchhaltung/anlagen/[id]": none("Anlagen reichen über viele Jahre"),
  "/buchhaltung/auswertungen": year,
  "/buchhaltung/auswertungen/bwa": year,
  "/buchhaltung/auswertungen/euer": year,
  "/buchhaltung/auswertungen/euer/csv": year,
  "/buchhaltung/auswertungen/guv": year,
  "/buchhaltung/auswertungen/kontenblatt": year,
  "/buchhaltung/auswertungen/kontenblatt/daten": year,
  "/buchhaltung/auswertungen/kurzauswertung": year,
  "/buchhaltung/auswertungen/kurzauswertung/csv": year,
  "/buchhaltung/auswertungen/salden": year,
  "/buchhaltung/auswertungen/salden/csv": year,
  "/buchhaltung/auswertungen/umsatzsteuer": year,
  "/buchhaltung/auswertungen/umsatzsteuer/csv": year,
  "/buchhaltung/auswertungen/zehn-tage": year,
  "/buchhaltung/auswertungen/zm": year,
  "/buchhaltung/auswertungen/zm/csv": year,
  "/buchhaltung/auswertungen/journal-export": year,
  "/buchhaltung/auswertungen/datei/[bericht]": year,

  // Pruefung: Protokoll und freigegebene Verfahrensdokumentation
  "/einstellungen/pruefung/protokoll": vonBis,
  "/api/settings/audit/log": vonBis,
  "/api/settings/procedure-doc/[version]": none("Die Verfahrensdokumentation gilt mit allen Fassungen"),

  "/api/exports/[file]": days,
  "/api/pdf-assets/[version]/[file]": none("Anzeige von PDF-Dateien, keine Geschäftsdaten"),
};

/** Jahre, die der Zugang sehen darf. */
export interface AuditorYears {
  from: number;
  to: number;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Nur ein Tag, den es gibt: die Seiten lassen ungueltige Tage fallen, dann gaelte keine Grenze mehr. */
const isDay = (v: string): boolean => DAY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);

/**
 * Adresse auf die Pruefungsjahre begrenzen. `null` = die Angaben passen schon, sonst die berichtigten. Fehlt eine Angabe, wird sie
 * gesetzt: ohne sie zeigen die Seiten alle Jahre oder das laufende. Mehrfach genannte Angaben zaehlen als ungueltig.
 */
export function clampAuditorQuery(limit: AuditorLimit, query: URLSearchParams, years: AuditorYears): URLSearchParams | null {
  const first = `${years.from}-01-01`;
  const last = `${years.to}-12-31`;
  const next = new URLSearchParams(query);
  const day = (name: string, fallback: string): string => {
    const all = query.getAll(name);
    const v = all.length === 1 && isDay(all[0]!) ? all[0]! : fallback;
    return v < first ? first : v > last ? last : v;
  };
  if (limit.by === "range") {
    const from = day(limit.from, limit.latest ? `${years.to}-01-01` : first);
    const to = day(limit.to, last);
    // Ein Beginn nach dem Ende filtert auf manchen Seiten gar nicht.
    next.set(limit.from, from > to ? first : from);
    next.set(limit.to, from > to ? last : to);
  } else if (limit.by === "day") next.set(limit.param, day(limit.param, last));
  else if (limit.by === "year") {
    const all = query.getAll(limit.param);
    const v = all.length === 1 && /^\d{4}$/.test(all[0]!) ? Number(all[0]) : years.to;
    next.set(limit.param, String(Math.min(Math.max(v, years.from), years.to)));
  } else return null;
  return next.toString() === new URLSearchParams(query).toString() ? null : next;
}
