/**
 * Etikettenbogen und Rollen mit Massen in Millimetern. Die Bogen sind nach der Bestellnummer benannt, zu der sie passen
 * ("passend für Avery Zweckform L7160"); mit dem Hersteller besteht keine Verbindung.
 *
 * Quellen der Masse: Groesse und Anzahl je Bogen aus dem Etikettenkatalog 2015 von Avery Zweckform; Raender und
 * Abstaende (stehen dort nicht) aus den Vorlagenseiten von labelplanet.co.uk mit gleichem Raster und aus den freien
 * gLabels-Vorlagen (avery-iso-templates.xml, zweckform-iso-templates.xml). Beide weichen hoechstens um 1 mm voneinander
 * ab; dafuer gibt es in der Oberflaeche Testdruck und Feinjustierung. Bogen ohne uebereinstimmende Angaben fehlen
 * bewusst (z. B. 4780).
 */
export interface LabelTemplate {
  key: string;
  name: string;
  /** Rolle: je Etikett eine Seite in Etikettengroesse. */
  roll: boolean;
  pageW: number;
  pageH: number;
  /** Breite und Hoehe eines Etiketts. */
  w: number;
  h: number;
  cols: number;
  rows: number;
  /** Abstand des ersten Etiketts vom linken und oberen Blattrand. */
  left: number;
  top: number;
  /** Abstand von Etikettenkante zu Etikettenkante, also Groesse plus Luecke. */
  pitchX: number;
  pitchY: number;
}

const sheet = (key: string, w: number, h: number, cols: number, rows: number, left: number, top: number, pitchX: number, pitchY: number): LabelTemplate => ({
  key,
  name: `passend für Avery Zweckform ${key} · ${de(w)} × ${de(h)} mm · ${cols * rows} je Blatt`,
  roll: false,
  pageW: 210,
  pageH: 297,
  w,
  h,
  cols,
  rows,
  left,
  top,
  pitchX,
  pitchY,
});
const roll = (key: string, name: string, w: number, h: number): LabelTemplate => ({ key, name, roll: true, pageW: w, pageH: h, w, h, cols: 1, rows: 1, left: 0, top: 0, pitchX: w, pitchY: h });
const de = (n: number) => String(n).replace(".", ",");

export const LABEL_TEMPLATES: readonly LabelTemplate[] = [
  sheet("L7160", 63.5, 38.1, 3, 7, 7.25, 15.15, 66, 38.1),
  sheet("L7163", 99.1, 38.1, 2, 7, 4.65, 15.15, 101.6, 38.1),
  sheet("L4776", 99.1, 42.3, 2, 6, 4.65, 21.6, 101.6, 42.3),
  sheet("L4736", 45.7, 21.2, 4, 12, 9.85, 21.3, 48.2, 21.2),
  sheet("L4732", 35.6, 16.9, 5, 16, 11, 13, 38.1, 16.9),
  sheet("L4731", 25.4, 10, 7, 27, 8.6, 13.5, 27.9, 10),
  sheet("3474", 70, 37, 3, 8, 0, 0, 70, 37.12),
  sheet("3475", 70, 36, 3, 8, 0, 4.5, 70, 36),
  // Rollen: Masse laut Hersteller (Brother DK-11209 und DK-11202, Dymo 99012), die beiden letzten sind gaengige Freigroessen.
  roll("62x29", "Rolle 62 × 29 mm (Brother DK, 62 mm breit)", 62, 29),
  roll("62x100", "Rolle 62 × 100 mm (Brother DK, 62 mm breit)", 62, 100),
  roll("89x36", "Rolle 89 × 36 mm (Dymo, großes Adressetikett)", 89, 36),
  roll("100x50", "Rolle 100 × 50 mm", 100, 50),
  roll("100x150", "Rolle 100 × 150 mm", 100, 150),
];

export const CUSTOM_TEMPLATE_KEY = "eigene";
export const labelTemplate = (key: string): LabelTemplate | undefined => LABEL_TEMPLATES.find((t) => t.key === key);

/** Grund, warum die Masse nicht aufgehen (Etiketten ueberlappen oder liegen neben dem Blatt), sonst `null`. */
export function templateProblem(t: LabelTemplate): string | null {
  // Halber Millimeter Spielraum: gerundete Herstellerangaben (24 x 37 mm Hoehe auf 297 mm).
  const slack = 0.5;
  if (t.cols > 1 && t.pitchX < t.w - 0.01) return "Die Etiketten überlappen sich nebeneinander.";
  if (t.rows > 1 && t.pitchY < t.h - 0.01) return "Die Etiketten überlappen sich untereinander.";
  const right = t.left + (t.cols - 1) * t.pitchX + t.w;
  const bottom = t.top + (t.rows - 1) * t.pitchY + t.h;
  if (right > t.pageW + slack) return `Die Etiketten sind zusammen ${de(Math.round(right * 10) / 10)} mm breit, das Blatt nur ${de(t.pageW)} mm.`;
  if (bottom > t.pageH + slack) return `Die Etiketten sind zusammen ${de(Math.round(bottom * 10) / 10)} mm hoch, das Blatt nur ${de(t.pageH)} mm.`;
  return null;
}

/** Linke obere Ecke des Feldes `index` (zeilenweise von links oben) auf seinem Blatt. */
export function slotPosition(t: LabelTemplate, index: number): { x: number; y: number } {
  return { x: t.left + (index % t.cols) * t.pitchX, y: t.top + Math.floor(index / t.cols) * t.pitchY };
}
