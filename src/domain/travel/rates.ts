/**
 * Pauschalen fuer Fahrten und Reisen des Unternehmers, je Jahr von Hand gepflegt. Ein Jahr ohne Eintrag wird abgelehnt,
 * nie aus dem Vorjahr geraten. Neues Jahr: Quellen pruefen, dann eine Zeile ergaenzen.
 *
 * Quellen (abgerufen 30.12.2026):
 * - Verpflegung Inland 28 EUR (24 Stunden) und 14 EUR (An-/Abreisetag, mehr als 8 Stunden): § 9 Abs. 4a Satz 3 EStG,
 *   fuer Betriebsausgaben ueber § 4 Abs. 5 Satz 1 Nr. 5 EStG. https://www.gesetze-im-internet.de/estg/__9.html
 *   Anleitung zur Anlage EUER 2026, Zeile 65, nennt dieselben Betraege.
 *   https://www.elster.de/eportal/helpGlobal?themaGlobal=help_euer_ufa_77_2026
 * - Kilometer 0,30 EUR (Kraftwagen) und 0,20 EUR (andere motorbetriebene Fahrzeuge): § 9 Abs. 1 Satz 3 Nr. 4a Satz 2 EStG
 *   mit § 5 BRKG. https://www.gesetze-im-internet.de/brkg_2005/__5.html ; Anleitung Zeile 72: „0,30 EUR je vollem km“.
 * - 2027: am 30.12.2026 galt fuer 2027 dieselbe Gesetzesfassung, eine Aenderung war nicht verkuendet.
 * - Ausland: Tabelle des BMF je Land und Jahr; wird nicht mitgeliefert, die Saetze traegt man selbst ein.
 */
export interface TravelRates {
  /** Cent je gefahrenem vollem Kilometer. */
  carCents: number;
  otherVehicleCents: number;
  /** Verpflegung Inland je Kalendertag, Cent. */
  fullDayCents: number;
  partialDayCents: number;
  sourceNote: string;
}

const LAW = "§ 9 Abs. 1 Satz 3 Nr. 4a und Abs. 4a EStG, § 5 BRKG";

export const TRAVEL_RATES: Readonly<Record<number, TravelRates>> = {
  2026: { carCents: 30, otherVehicleCents: 20, fullDayCents: 2800, partialDayCents: 1400, sourceNote: LAW },
  2027: { carCents: 30, otherVehicleCents: 20, fullDayCents: 2800, partialDayCents: 1400, sourceNote: `${LAW}, Stand 30.12.2026` },
};

export function travelRates(year: number): TravelRates | null {
  return TRAVEL_RATES[year] ?? null;
}

/** Uebersicht der Auslandssaetze beim BMF, Suchbegriff statt Dateiname: die Datei wechselt jedes Jahr. */
export const FOREIGN_RATES_HINT = "Die Sätze je Land veröffentlicht das Bundesfinanzministerium jedes Jahr („Steuerliche Behandlung von Reisekosten bei Auslandsreisen“).";
