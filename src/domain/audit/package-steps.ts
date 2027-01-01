/** Schritte beim Erstellen eines Pruefpakets, in ihrer Reihenfolge; die Fortschrittsanzeige nutzt dieselbe Liste. */
export const PACKAGE_STEPS = ["Vorbereitung", "Rechnungen", "Eingangsbelege", "Anhänge und Auszüge", "Buchungen", "Weitere Tabellen", "Änderungsprotokoll", "Paket abschließen"] as const;
export type PackageStep = (typeof PACKAGE_STEPS)[number];

/** Anteil in Prozent: fertige Schritte und der Anteil im laufenden. Hundert erst, wenn das Paket fertig ist. */
export function packagePercent(step: string | null, done: number, total: number): number {
  const at = Math.max(PACKAGE_STEPS.findIndex((s) => s === step), 0);
  const part = total > 0 ? Math.min(Math.max(done / total, 0), 1) : 0;
  return Math.min(Math.floor(((at + part) / PACKAGE_STEPS.length) * 100), 99);
}
