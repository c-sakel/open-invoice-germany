/**
 * Strichcode als Breitenfolge in Modulen: abwechselnd Strich und Luecke, beginnt und endet mit einem Strich.
 * `quiet` ist die Ruhezone links und rechts in Modulen. Rein; Schwarz auf Weiss zeichnet `label-pdf.ts` als Vektor.
 */
export interface Bars {
  widths: number[];
  quiet: number;
}

export const barModules = (b: Bars): number => b.widths.reduce((s, w) => s + w, 0);

/** Module als "1"/"0"-Folge (fuer EAN, dessen Tabellen so notiert sind) in Breiten. */
export function widthsOf(modules: string): number[] {
  return (modules.match(/1+|0+/g) ?? []).map((run) => run.length);
}
