/**
 * Browser-Seite des Beleg-Scanners: Foto laden (gedreht laut EXIF, auf 9 Megapixel begrenzt), Rand suchen, Seite rechnen
 * und als JPEG kodieren. Alles bleibt auf dem Geraet; gesendet wird erst das fertige JPEG.
 */
import { CAPTURE_JPEG_QUALITY, captureMaxEdge, fitWithin } from "@/components/incoming/capture-ui";
import { DETECT_EDGE, detectPaper, type Detection } from "./detect";
import { filterRows, inSlices, measureShading, toDetectImage, warpRows, type Pixels, type ScanFilter } from "./enhance";
import { scaleQuad, targetSize, unitSquareTo, type Quad } from "./geometry";

/**
 * Obergrenze des Arbeitsbildes. 9 Megapixel (36 MB) reichen fuer A4 mit 300 dpi samt Rand und bleiben weit unter der
 * Canvas-Grenze von iOS (16,7 Megapixel); Fotos mit 12 bis 48 Megapixeln verkleinert der Browser beim Zeichnen.
 */
export const MAX_WORK_PIXELS = 9_000_000;
const PREVIEW_EDGE = 1_600;

/** Gibt den Browser zwischen zwei Rechenschritten frei, damit Anzeige und Bedienung nicht einfrieren. */
const breathe = (): Promise<void> => new Promise((r) => setTimeout(r));

export interface Photo {
  pixels: Pixels;
  /** Verkleinerte Fassung fuer Anzeige und Lupe. */
  preview: HTMLCanvasElement;
}

/** Groesse mit hoechstens `max` Pixeln, Seitenverhaeltnis bleibt; nie groesser als das Original. */
export function limitPixels(width: number, height: number, max = MAX_WORK_PIXELS): { width: number; height: number } {
  const scale = Math.min(1, Math.sqrt(max / (width * height)));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

function canvasOf(source: CanvasImageSource, width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("canvas");
  // Durchsichtige PNG-Bereiche werden weiss, nicht schwarz.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, width, height);
  return { canvas, ctx };
}

/** Gibt den Speicher der Zeichenflaeche sofort frei (iOS wartet sonst auf die Speicherbereinigung). */
export function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Dekodiert neben der Oberflaeche und gleich verkleinert, wo der Browser das kann; sonst `null` (dann zeichnet das Bildelement).
 * Nur die Breite ist vorgegeben: Ob ein Browser vor oder nach dem Drehen laut EXIF verkleinert, aendert so nie das Seitenverhaeltnis.
 */
async function decodeSmall(file: Blob, width: number, height: number): Promise<ImageBitmap | null> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image", resizeWidth: width, resizeQuality: "high" });
    const fits = bitmap.width * bitmap.height <= MAX_WORK_PIXELS * 1.1 && Math.abs(bitmap.width / bitmap.height / (width / height) - 1) < 0.02;
    if (fits) return bitmap;
    bitmap.close();
  } catch {
    // aeltere Browser ohne Optionen
  }
  return null;
}

/** Laedt das Foto. Das Bildelement liefert ueberall die Groesse mit beachteter EXIF-Ausrichtung, ohne das Bild ganz zu dekodieren. */
export async function loadPhoto(file: Blob): Promise<Photo> {
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("decode"));
      image.src = url;
    });
    if (image.naturalWidth === 0 || image.naturalHeight === 0) throw new Error("decode");
    const limit = limitPixels(image.naturalWidth, image.naturalHeight);
    const bitmap = await decodeSmall(file, limit.width, limit.height);
    const { width, height } = bitmap ?? limit;
    const { canvas, ctx } = canvasOf(bitmap ?? image, width, height);
    bitmap?.close();
    await breathe();
    const small = fitWithin(width, height, PREVIEW_EDGE);
    const preview = canvasOf(canvas, small.width, small.height).canvas;
    await breathe();
    const pixels = ctx.getImageData(0, 0, width, height);
    releaseCanvas(canvas);
    return { pixels, preview };
  } finally {
    image.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}

/** Sucht den Rand; Ecken in Pixeln des Arbeitsbildes. */
export async function detectInPhoto(photo: Photo): Promise<Detection> {
  const { preview, pixels } = photo;
  const half = fitWithin(preview.width, preview.height, DETECT_EDGE * 2);
  const { canvas, ctx } = canvasOf(preview, half.width, half.height);
  const search = toDetectImage(ctx.getImageData(0, 0, half.width, half.height), DETECT_EDGE);
  releaseCanvas(canvas);
  await breathe();
  const found = detectPaper(search);
  return found.kind === "FOUND" ? { ...found, quad: scaleQuad(found.quad, pixels.width / search.width, pixels.height / search.height) } : found;
}

/** Dreht die fertige Seite in Schritten von 90 Grad im Uhrzeigersinn: Die Ausgabe beginnt an einer anderen Ecke. */
export function rotateQuad(quad: Quad, quarterTurns: number): Quad {
  const k = (4 - (((quarterTurns % 4) + 4) % 4)) % 4;
  return [quad[k]!, quad[(k + 1) % 4]!, quad[(k + 2) % 4]!, quad[(k + 3) % 4]!];
}

/** Rechnet die Seite in Abschnitten: entzerren, drehen, Filter. */
export async function renderPage(pixels: Pixels, quad: Quad, quarterTurns: number, filter: ScanFilter): Promise<ImageData> {
  const rotated = rotateQuad(quad, quarterTurns);
  const m = unitSquareTo(rotated);
  if (!m) throw new Error("quad");
  const full = targetSize(rotated);
  const size = fitWithin(full.width, full.height, captureMaxEdge(full.width, full.height));
  const out = new ImageData(size.width, size.height);
  await inSlices(size.height, (from, to) => warpRows(pixels, m, out, from, to));
  if (filter !== "original") {
    const shading = measureShading(out);
    await inSlices(size.height, (from, to) => filterRows(out, shading, filter, from, to));
  }
  return out;
}

/** Kodiert als JPEG; das Neukodieren enthaelt weder EXIF noch GPS. */
export async function encodeJpeg(image: ImageData): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas");
    ctx.putImageData(image, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("jpeg"))), "image/jpeg", CAPTURE_JPEG_QUALITY);
    });
  } finally {
    releaseCanvas(canvas);
  }
}
