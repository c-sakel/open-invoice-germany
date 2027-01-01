/**
 * PDF der Verfahrensdokumentation (PDF/A-3b wie alle Belege): Deckblatt, Inhaltsverzeichnis mit Seitenzahlen und Sprungmarken,
 * Kapitel mit Text, Listen und Tabellen; Fassung und Seitenzahl stehen auf jeder Seite. Kennt keinen Inhalt und keine Datenbank.
 *
 * Das Verzeichnis wird zuerst mit leeren Seiten freigehalten und am Ende gefuellt, wenn die Seitenzahlen feststehen; die Zahl der
 * Seiten haengt nur von der Zahl der Eintraege ab.
 */
import { OPEN_TEXT, type DocBlock, type ProcedureDoc } from "@/lib/procedure-doc/doc-types";
import { createPdfDocument } from "./document";
import { DEFAULT_PDF_FONT_FAMILY, type PdfFontFamily } from "./font-families";
import { concatPdfChunks, drawWatermark, mm } from "./marks";
import { drawWrappedLine, wrapRuns, type WrappedLine } from "./text-wrap";

export interface ProcedurePdfOptions {
  createdAt: Date;
  primary?: string;
  fontFamily?: PdfFontFamily;
  logo?: Buffer;
  /** `false` nur fuer Tests, die den Text wieder auslesen. */
  compress?: boolean;
}

const MARGIN = { top: mm(26), bottom: mm(22), left: mm(22), right: mm(20) };
const INK = "#1d1d1f";
const SOFT = "#5b6066";
const RULE = "#cfd4d9";
const OPEN = "#9a3412";
const HEAD_FILL = "#f2f4f6";
const TEXT = 9.5;
const CELL = 8.5;
const LEAD = 3.2;
/** So eng, dass das Verzeichnis aller Kapitel auf eine Seite passt. */
const TOC_LINE = 12.7;
const REGULAR = "Helvetica";
const BOLD = "Helvetica-Bold";

interface TocEntry {
  no: string;
  title: string;
  level: 0 | 1;
  page: number;
  dest: string;
}

export function renderProcedurePdf(data: ProcedureDoc, opts: ProcedurePdfOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const primary = opts.primary ?? "#1f4e79";
    const doc = createPdfDocument({
      size: "A4",
      margins: MARGIN,
      compress: opts.compress ?? true,
      pdfa: true,
      fontFamily: opts.fontFamily ?? DEFAULT_PDF_FONT_FAMILY,
      info: { Title: `${data.title}, ${data.company}, ${data.versionLabel}`, Author: data.company, CreationDate: opts.createdAt, ModDate: opts.createdAt },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(concatPdfChunks(chunks)));
    doc.on("error", reject);

    const left = MARGIN.left;
    const right = doc.page.width - MARGIN.right;
    const width = right - left;
    const bottom = doc.page.height - MARGIN.bottom;
    let y = MARGIN.top;
    let pageNo = 1;
    const newPage = (): void => {
      doc.addPage();
      pageNo += 1;
      y = MARGIN.top;
    };
    const need = (h: number): void => {
      if (y + h > bottom) newPage();
    };
    const lineHeight = (font: string, size: number): number => doc.font(font).fontSize(size).currentLineHeight(true) + (size >= TEXT ? 1.6 : 0.8);
    const isOpen = (s: string): boolean => s.includes(OPEN_TEXT);

    /** Zeilenweise, damit lange Absaetze sauber ueber Seiten laufen; nie nur eine Zeile am Seitenende. */
    const write = (text: string, o: { size?: number; font?: string; color?: string; x?: number; w?: number; after?: number } = {}): void => {
      const size = o.size ?? TEXT;
      const font = o.font ?? REGULAR;
      const x = o.x ?? left;
      const lh = lineHeight(font, size);
      const lines = text.split("\n").flatMap((part): WrappedLine[] => wrapRuns(doc, [{ text: part, font }], o.w ?? right - x, size));
      need(Math.min(lines.length, 2) * lh);
      for (const l of lines) {
        need(lh);
        doc.fillColor(o.color ?? (isOpen(text) ? OPEN : INK));
        drawWrappedLine(doc, l, x, y, size);
        y += lh;
      }
      y += o.after ?? LEAD;
    };

    const drawTable = (columns: readonly { header: string; weight: number }[], rows: readonly (readonly string[])[], head: boolean): void => {
      const pad = 4;
      const gap = 8;
      const sum = columns.reduce((s, c) => s + c.weight, 0);
      const usable = width - gap * (columns.length - 1) - 2 * pad;
      let cx = left + pad;
      const cols = columns.map((c) => {
        const out = { x: cx, w: (usable * c.weight) / sum };
        cx += out.w + gap;
        return out;
      });
      const wrap = (cells: readonly string[], font: (i: number) => string): WrappedLine[][] => cols.map((c, i) => wrapRuns(doc, [{ text: cells[i] ?? "", font: font(i) }], c.w, CELL));
      const lh = lineHeight(REGULAR, CELL);
      const heightOf = (w: readonly WrappedLine[][]): number => Math.max(1, ...w.map((x) => x.length)) * lh + 2 * pad;
      const header = (): void => {
        const w = wrap(columns.map((c) => c.header), () => BOLD);
        const h = heightOf(w);
        doc.rect(left, y, width, h).fill(HEAD_FILL);
        doc.fillColor(INK);
        w.forEach((ls, i) => ls.forEach((l, n) => drawWrappedLine(doc, l, cols[i]!.x, y + pad + n * lh, CELL)));
        y += h;
      };
      const first = rows[0] ? heightOf(wrap(rows[0], () => REGULAR)) : 0;
      need((head ? lh + 2 * pad : 0) + first);
      if (head) header();
      rows.forEach((r) => {
        const font = (i: number): string => (!head && i === 0 ? BOLD : REGULAR);
        const w = wrap(r, font);
        const h = heightOf(w);
        if (y + h > bottom) {
          newPage();
          if (head) header();
        }
        w.forEach((ls, i) => {
          doc.fillColor(isOpen(r[i] ?? "") ? OPEN : !head && i === 0 ? SOFT : INK);
          ls.forEach((l, n) => drawWrappedLine(doc, l, cols[i]!.x, y + pad + n * lh, CELL));
        });
        y += h;
        doc.moveTo(left, y).lineTo(right, y).lineWidth(0.4).strokeColor(RULE).stroke();
      });
      y += 8;
    };

    const block = (b: DocBlock): void => {
      if (b.t === "p") write(b.text, { after: 5 });
      else if (b.t === "note") {
        const size = TEXT;
        const lh = lineHeight(REGULAR, size);
        const lines = wrapRuns(doc, [{ text: b.text, font: REGULAR }], width - 24, size);
        const h = lines.length * lh + 14;
        need(h);
        doc.rect(left, y, width, h).fill(HEAD_FILL);
        doc.rect(left, y, 3, h).fill(primary);
        doc.fillColor(INK);
        lines.forEach((l, i) => drawWrappedLine(doc, l, left + 14, y + 7 + i * lh, size));
        y += h + 8;
      } else if (b.t === "list") {
        for (const item of b.items) {
          const lh = lineHeight(REGULAR, TEXT);
          need(lh);
          // Nach einem Umbruch in `write` steht der Punkt sonst auf der alten Seite: zwei Zeilen zusammenhalten.
          const lines = wrapRuns(doc, [{ text: item, font: REGULAR }], width - 14, TEXT).length;
          need(Math.min(lines, 2) * lh);
          doc.circle(left + 4, y + lh / 2 - 1, 1.5).fill(primary);
          write(item, { x: left + 14, after: 1.5 });
        }
        y += 4;
      } else if (b.t === "kv") drawTable([{ header: "", weight: 1 }, { header: "", weight: 2.1 }], b.rows, false);
      else drawTable(b.columns, b.rows, true);
    };

    // ── Deckblatt ──
    if (opts.logo) {
      try {
        doc.image(opts.logo, left, MARGIN.top, { fit: [mm(60), mm(24)] });
      } catch {
        /* unlesbares Logo: Deckblatt ohne Logo */
      }
    }
    y = mm(92);
    write(data.title, { size: 28, font: BOLD, color: primary, after: 4 });
    write(data.company, { size: 15, font: BOLD, after: 2 });
    write(data.address, { size: 10.5, color: SOFT, after: 20 });
    doc.moveTo(left, y).lineTo(right, y).lineWidth(1.2).strokeColor(primary).stroke();
    y += 12;
    drawTable([{ header: "", weight: 1 }, { header: "", weight: 2.6 }], data.cover, false);
    write("Nach den Grundsätzen zur ordnungsmäßigen Führung und Aufbewahrung von Büchern, Aufzeichnungen und Unterlagen in elektronischer Form (GoBD), Rz. 151 bis 155.", { size: 8.5, color: SOFT });

    // ── Platz fuer das Verzeichnis ──
    const count = data.chapters.reduce((n, c) => n + 1 + c.sections.filter((s) => s.no && !c.no.match(/^[A-Z]$/)).length, 0);
    const firstTocPage = pageNo + 1;
    const perPage = Math.floor((bottom - MARGIN.top - 40) / TOC_LINE);
    const tocPages = Math.ceil(count / perPage);
    for (let i = 0; i < tocPages; i += 1) newPage();

    // ── Kapitel ──
    const toc: TocEntry[] = [];
    const mark = (no: string, title: string, level: 0 | 1): void => {
      const dest = `s${toc.length}`;
      doc.addNamedDestination(dest, "XYZ", left, y - 6, null);
      toc.push({ no, title, level, page: pageNo, dest });
    };
    for (const c of data.chapters) {
      newPage();
      mark(c.no, c.title, 0);
      const bookmark = doc.outline.addItem(c.no ? `${c.no} ${c.title}` : c.title);
      write(`${c.no ? `${/^[A-Z]$/.test(c.no) ? `Anhang ${c.no}:` : c.no}  ` : ""}${c.title}`, { size: 18, font: BOLD, color: primary, after: 10 });
      for (const s of c.sections) {
        if (s.title) {
          need(74);
          y += 5;
          if (s.no && !/^[A-Z]$/.test(c.no)) mark(s.no, s.title, 1);
          bookmark.addItem(s.no ? `${s.no} ${s.title}` : s.title);
          write(`${s.no ? `${s.no}  ` : ""}${s.title}`, { size: 11.5, font: BOLD, after: 4 });
        }
        s.blocks.forEach(block);
      }
    }

    // ── Verzeichnis ──
    for (let i = 0; i < tocPages; i += 1) {
      doc.switchToPage(firstTocPage - 1 + i);
      if (i === 0) doc.font(BOLD).fontSize(18).fillColor(primary).text("Inhalt", left, MARGIN.top, { lineBreak: false });
      toc.slice(i * perPage, (i + 1) * perPage).forEach((e, n) => {
        const ty = MARGIN.top + 36 + n * TOC_LINE;
        const font = e.level === 0 ? BOLD : REGULAR;
        const x = left + (e.level === 0 ? 0 : 18);
        doc.font(font).fontSize(e.level === 0 ? 10 : 9.5).fillColor(INK);
        const label = `${/^[A-Z]$/.test(e.no) ? `Anhang ${e.no}:  ` : e.no ? `${e.no}  ` : ""}${e.title}`;
        doc.text(label, x, ty, { lineBreak: false });
        const no = String(e.page);
        const nw = doc.widthOfString(no);
        const from = x + doc.widthOfString(label) + 6;
        doc.text(no, right - nw, ty, { lineBreak: false });
        doc.moveTo(from, ty + 8.5).lineTo(right - nw - 6, ty + 8.5).lineWidth(0.5).dash(0.8, { space: 2.4 }).strokeColor(RULE).stroke().undash();
        doc.goTo(left, ty - 1, width, TOC_LINE, e.dest);
      });
    }

    // ── Kopf und Fuss ──
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i += 1) {
      doc.switchToPage(range.start + i);
      doc.font(REGULAR);
      if (data.draft) drawWatermark(doc, "ENTWURF");
      doc.fontSize(8).fillColor(SOFT);
      if (i > 0) {
        const company = data.company.length > 60 ? `${data.company.slice(0, 59)}…` : data.company;
        doc.text(company, left, mm(14), { lineBreak: false });
        doc.text(data.title, right - doc.widthOfString(data.title), mm(14), { lineBreak: false });
        doc.moveTo(left, mm(19)).lineTo(right, mm(19)).lineWidth(0.5).strokeColor(RULE).stroke();
      }
      const fy = doc.page.height - mm(14);
      doc.fillColor(SOFT).text(data.versionLabel, left, fy, { lineBreak: false });
      const label = `Seite ${i + 1} von ${range.count}`;
      doc.text(label, right - doc.widthOfString(label), fy, { lineBreak: false });
    }
    doc.end();
  });
}
