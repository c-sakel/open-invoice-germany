/**
 * Aufteilung eines Etiketts: aus Name, Nummer, Preis, QR und Strichcode werden Zeichenelemente in Millimetern. PDF
 * (`label-pdf.ts`) und Vorschau (`LabelSheetPreview`) zeichnen dieselben Elemente, die Vorschau zeigt also genau den Druck.
 * Was nicht lesbar auf das Etikett passt, faellt weg und steht in `dropped`.
 */
import { barModules, type Bars } from "./bars";

/** Rechteckfolge [x, y, Breite, Hoehe, ...] in mm, schwarz gefuellt. */
export interface AreaMark {
  kind: "area";
  rects: number[];
}
export interface TextMark {
  kind: "text";
  text: string;
  x: number;
  /** Grundlinie. */
  y: number;
  /** Schriftgroesse in mm. */
  size: number;
  bold: boolean;
  /** Gemessene Breite; die Vorschau haelt sie ein, auch wenn der Browser eine andere Schrift nimmt. */
  width: number;
}
export interface FrameMark {
  kind: "frame";
  x: number;
  y: number;
  w: number;
  h: number;
}
export type LabelMark = AreaMark | TextMark | FrameMark;

export interface QrMatrix {
  size: number;
  isDark: (row: number, col: number) => boolean;
}

export interface LabelContent {
  title?: string;
  /** Artikelnummer bzw. Code des Lagerorts. */
  number?: string;
  /** Lagerort: der Code steht gross und zuerst. */
  numberFirst?: boolean;
  price?: string;
  /** Standard-Lagerort des Artikels. */
  place?: string;
  qr?: QrMatrix;
  barcode?: { bars: Bars; text: string; minModuleMm: number };
}

export type Measure = (text: string, sizeMm: number, bold: boolean) => number;
export type LabelPart = "qr" | "barcode" | "text";

/** Kleinstes QR-Quadrat, das eine Handykamera sicher liest. */
const QR_MIN_MODULE_MM = 0.25;
const BAR_MAX_MODULE_MM = 0.5;
const TEXT_MIN_MM = 1.7;
const LINE = 1.18;
const ASCENT = 0.91;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (v: number) => Math.round(v * 1000) / 1000;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function qrMark(qr: QrMatrix, x: number, y: number, size: number): AreaMark {
  const m = size / qr.size;
  const rects: number[] = [];
  for (let row = 0; row < qr.size; row++) {
    for (let col = 0; col < qr.size; col++) {
      if (!qr.isDark(row, col)) continue;
      let end = col;
      while (end + 1 < qr.size && qr.isDark(row, end + 1)) end++;
      // Hauch Ueberlappung nach unten: sonst zeigen manche Anzeigen Haarlinien zwischen den Zeilen.
      rects.push(round(x + col * m), round(y + row * m), round((end - col + 1) * m), round(m + 0.01));
      col = end;
    }
  }
  return { kind: "area", rects };
}

const barModule = (code: NonNullable<LabelContent["barcode"]>, width: number) => Math.min(BAR_MAX_MODULE_MM, width / (barModules(code.bars) + 2 * code.bars.quiet));

function barcodeMarks(code: NonNullable<LabelContent["barcode"]>, box: Box, measure: Measure): LabelMark[] {
  const m = barModule(code, box.w);
  const total = barModules(code.bars) * m;
  const textSize = clamp(box.h * 0.24, TEXT_MIN_MM, 3.6);
  const barH = box.h - textSize * 1.1;
  let x = box.x + (box.w - total) / 2;
  const rects: number[] = [];
  code.bars.widths.forEach((w, i) => {
    if (i % 2 === 0) rects.push(round(x), round(box.y), round(w * m), round(barH));
    x += w * m;
  });
  const fit = Math.min(textSize, (textSize * box.w) / measure(code.text, textSize, false));
  const width = measure(code.text, fit, false);
  return [
    { kind: "area", rects },
    { kind: "text", text: code.text, x: round(box.x + (box.w - width) / 2), y: round(box.y + barH + textSize * 1.02), size: fit, bold: false, width: round(width) },
  ];
}

/** Woerter zum Umbrechen; eine kurze Nummer am Ende bleibt beim Wort davor ("Fach 12" statt "12" allein). */
const words = (text: string): string[] =>
  text
    .trim()
    .replace(/\s+/g, " ")
    .replace(/(^| )(\S{1,8}) (\S{1,3})$/, "$1$2\u00a0$3")
    .split(" ")
    .filter(Boolean);

/** Zeilenumbruch nach Woertern; ein zu langes Wort wird getrennt. */
function wrap(text: string, size: number, bold: boolean, width: number, measure: Measure): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of words(text)) {
    const joined = line ? `${line} ${word}` : word;
    if (measure(joined, size, bold) <= width) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    line = "";
    for (const ch of word) {
      if (line && measure(line + ch, size, bold) > width) {
        lines.push(line);
        line = ch;
      } else line += ch;
    }
  }
  if (line) lines.push(line);
  return lines.map((l) => l.replaceAll("\u00a0", " "));
}

function textMarks(c: LabelContent, box: Box, showNumber: boolean, centered: boolean, measure: Measure): { marks: TextMark[]; cut: boolean } {
  type Row = { text: string; scale: number; bold: boolean; maxLines: number };
  const number: Row[] = c.number && showNumber ? [{ text: c.number, scale: c.numberFirst ? 1.7 : 0.8, bold: c.numberFirst === true, maxLines: 1 }] : [];
  const title: Row[] = c.title ? [{ text: c.title, scale: 1, bold: !c.numberFirst, maxLines: 4 }] : [];
  const rows: Row[] = [
    ...(c.numberFirst ? [...number, ...title] : [...title, ...number]),
    ...(c.price ? [{ text: c.price, scale: 1.25, bold: true, maxLines: 1 }] : []),
    ...(c.place ? [{ text: c.place, scale: 0.75, bold: false, maxLines: 1 }] : []),
  ];
  if (rows.length === 0) return { marks: [], cut: false };

  const layout = (size: number) => rows.map((r) => ({ ...r, size: Math.max(TEXT_MIN_MM * 0.9, size * r.scale), lines: wrap(r.text, Math.max(TEXT_MIN_MM * 0.9, size * r.scale), r.bold, box.w, measure) }));
  const height = (l: ReturnType<typeof layout>) => l.reduce((s, r) => s + r.lines.length * r.size * LINE, 0);
  // Kein Wort trennen, solange eine kleinere Schrift es ganz laesst.
  const wordsFit = (l: ReturnType<typeof layout>) => l.every((r) => r.lines.length <= r.maxLines && words(r.text).every((w) => measure(w, r.size, r.bold) <= box.w));

  let size = clamp(Math.min(box.h * 0.42, box.w * 0.16), TEXT_MIN_MM, 9);
  let fitted = layout(size);
  while (size > TEXT_MIN_MM && (height(fitted) > box.h || !wordsFit(fitted))) {
    size = Math.max(TEXT_MIN_MM, size * 0.95);
    fitted = layout(size);
  }
  // Kleinste lesbare Schrift reicht nicht: den Namen sichtbar kuerzen, dann Zeilen von unten weglassen.
  let cut = false;
  const shorten = (r: (typeof fitted)[number], lines: number) => {
    cut = true;
    r.lines = r.lines.slice(0, lines);
    let last = r.lines[lines - 1];
    while (last.length > 1 && measure(`${last}…`, r.size, r.bold) > box.w) last = last.slice(0, -1);
    r.lines[lines - 1] = `${last.trimEnd()}…`;
  };
  for (const r of fitted) if (r.lines.length > r.maxLines) shorten(r, r.maxLines);
  while (height(fitted) > box.h) {
    const longest = fitted.reduce((a, b) => (b.lines.length > a.lines.length ? b : a));
    if (longest.lines.length > 1) shorten(longest, longest.lines.length - 1);
    else if (fitted.length > 1) {
      fitted.pop();
      cut = true;
    } else break;
  }

  const marks: TextMark[] = [];
  let y = box.y + (box.h - height(fitted)) / 2;
  for (const r of fitted) {
    for (const text of r.lines) {
      const width = measure(text, r.size, r.bold);
      marks.push({ kind: "text", text, x: round(centered ? box.x + (box.w - width) / 2 : box.x), y: round(y + r.size * ASCENT), size: round(r.size), bold: r.bold, width: round(width) });
      y += r.size * LINE;
    }
  }
  return { marks, cut };
}

/** Elemente eines Etiketts, linke obere Ecke bei (0, 0). */
export function layoutLabel(c: LabelContent, w: number, h: number, measure: Measure): { marks: LabelMark[]; dropped: LabelPart[] } {
  const pad = clamp(Math.min(w, h) * 0.06, 1, 4);
  const gap = clamp(Math.min(w, h) * 0.06, 1.2, 4);
  const inner: Box = { x: pad, y: pad, w: w - 2 * pad, h: h - 2 * pad };
  const marks: LabelMark[] = [];
  const dropped: LabelPart[] = [];
  const wide = w >= h * 1.2;
  const hasText = Boolean(c.title || c.price || c.place || (c.number && !c.barcode));

  const qrFits = (size: number) => c.qr !== undefined && size / c.qr.size >= QR_MIN_MODULE_MM;
  const barFits = (width: number) => c.barcode !== undefined && barModule(c.barcode, width) >= c.barcode.minModuleMm;

  let rest = inner;
  let bar: Box | null = null;
  let qr: { x: number; y: number; size: number } | null = null;

  if (wide) {
    const barH = clamp(inner.h * 0.34, 4.5, 18);
    const alone = !hasText && !c.barcode;
    let size = Math.min(inner.h, alone ? inner.w : inner.w * 0.42, 45);
    let hasQr = qrFits(size);
    if (c.qr && !hasQr) dropped.push("qr");
    const besideW = inner.w - (hasQr ? size + gap : 0);
    if (c.barcode) {
      if (barFits(besideW)) bar = { x: inner.x + inner.w - besideW, y: inner.y + inner.h - barH, w: besideW, h: barH };
      else if (barFits(inner.w) && (!hasQr || qrFits(inner.h - barH - gap))) {
        bar = { x: inner.x, y: inner.y + inner.h - barH, w: inner.w, h: barH };
        size = Math.min(size, inner.h - barH - gap);
      } else if (hasQr && barFits(inner.w) && !hasText) {
        // Beides geht nicht: der Strichcode bleibt, weil Handscanner oft keinen QR-Code lesen.
        hasQr = false;
        dropped.push("qr");
        bar = { x: inner.x, y: inner.y, w: inner.w, h: inner.h };
      } else dropped.push("barcode");
    }
    if (bar && !hasText && !hasQr) bar = { ...bar, y: inner.y, h: inner.h };
    const usedBelow = bar && bar.w === inner.w ? bar.h + gap : 0;
    if (hasQr) qr = { x: alone ? inner.x + (inner.w - size) / 2 : inner.x, y: inner.y + Math.max(0, inner.h - usedBelow - size) / 2, size };
    const x = inner.x + (hasQr ? size + gap : 0);
    rest = { x, y: inner.y, w: inner.x + inner.w - x, h: inner.h - (bar ? bar.h + Math.min(gap, 1.5) : 0) };
  } else {
    const barH = clamp(inner.h * 0.16, 7, 26);
    if (c.barcode) {
      if (barFits(inner.w)) bar = { x: inner.x, y: inner.y + inner.h - barH, w: inner.w, h: barH };
      else dropped.push("barcode");
    }
    const free = inner.h - (bar ? barH + gap : 0);
    const size = Math.min(inner.w * (hasText ? 0.7 : 1), free * (hasText ? 0.55 : 1), 80);
    const hasQr = qrFits(size);
    if (c.qr && !hasQr) dropped.push("qr");
    if (hasQr) qr = { x: inner.x + (inner.w - size) / 2, y: inner.y + free - size, size };
    rest = { ...inner, h: free - (hasQr ? size + gap : 0) };
  }

  if (c.qr && qr) marks.push(qrMark(c.qr, qr.x, qr.y, qr.size));
  if (c.barcode && bar) marks.push(...barcodeMarks(c.barcode, bar, measure));
  // Unter dem Strichcode steht die Nummer schon; beim Lagerort bleibt sie trotzdem gross stehen.
  const numberShown = bar !== null && c.barcode?.text === c.number && !c.numberFirst;
  const text = textMarks(c, rest, !numberShown, !wide, measure);
  if (text.cut) dropped.push("text");
  return { marks: [...marks, ...text.marks], dropped };
}

/** Verschiebt Elemente auf ihren Platz im Blatt. */
export function moveMarks(marks: readonly LabelMark[], dx: number, dy: number): LabelMark[] {
  return marks.map((m) => (m.kind === "area" ? { ...m, rects: m.rects.map((v, i) => (i % 4 === 0 ? round(v + dx) : i % 4 === 1 ? round(v + dy) : v)) } : { ...m, x: round(m.x + dx), y: round(m.y + dy) }));
}
