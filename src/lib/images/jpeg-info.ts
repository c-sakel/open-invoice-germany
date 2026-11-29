/**
 * Liest den SOFn-Marker eines JPEG und liefert die Komponentenzahl (Task 7, Spec R11).
 * Bewusst KEINE Bildbibliothek — Muster `src/lib/images/png-size.ts`. 3 Komponenten =
 * Graustufen/YCbCr (RGB-JPEG), 4 Komponenten = CMYK/YCCK. Ein CMYK-JPEG erzeugt in
 * pdfkit `DeviceCMYK` ohne passenden OutputIntent und bricht PDF/A — der Upload lehnt
 * es deshalb ab (siehe `src/app/api/settings/branding/upload/route.ts`).
 */

/** SOF-Marker (0xC0-0xCF), OHNE DHT (0xC4), JPG (0xC8) und DAC (0xCC) — das sind keine
 *  echten "Start of Frame"-Marker, sondern Huffman-Tabelle/Arithmetik-Definitionen. */
function isStartOfFrameMarker(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

export interface JpegInfo {
  width: number;
  height: number;
  components: number;
  /** SOF2 (progressiv); SOF0/SOF1 sind Baseline bzw. erweitert sequenziell. */
  progressive: boolean;
}

/**
 * Liest den ersten SOF0/SOF1/SOF2-Marker (Huffman, 8/12 Bit): Abmessungen, Komponentenzahl, Progressiv.
 * `null` bei fehlendem SOI-Header, fehlendem oder anderem SOF-Marker (Arithmetik, verlustfrei) oder
 * strukturell defekter Datei.
 */
export function jpegInfo(buf: Buffer): JpegInfo | null {
  const sof = findFrame(buf);
  if (sof === null) return null;
  if (sof.marker > 0xc2) return null;
  return { width: sof.width, height: sof.height, components: sof.components, progressive: sof.marker === 0xc2 };
}

/**
 * Liefert die Anzahl Farbkomponenten (typischerweise 1, 3 oder 4) aus dem ersten
 * SOFn-Marker, `null` bei fehlendem SOI-Header, fehlendem SOF-Marker oder einer
 * strukturell defekten Datei.
 */
export function jpegComponents(buf: Buffer): number | null {
  return findFrame(buf)?.components ?? null;
}

interface Frame {
  marker: number;
  width: number;
  height: number;
  components: number;
}

function findFrame(buf: Buffer): Frame | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null; // kein JPEG (SOI fehlt)

  let offset = 2;
  while (offset + 1 < buf.length) {
    if (buf[offset] !== 0xff) return null; // erwarteter Marker-Header fehlt — defekt

    let marker = buf[offset + 1];
    offset += 2;
    // Fuellbytes (0xFF vor dem eigentlichen Marker) ueberspringen.
    while (marker === 0xff && offset < buf.length) {
      marker = buf[offset];
      offset += 1;
    }

    // TEM (0x01) und RST0-RST7 (0xD0-0xD7) tragen keine Laenge.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9) return null; // EOI ohne SOF davor — kein Bildrahmen gefunden

    if (offset + 2 > buf.length) return null;
    const segmentLength = buf.readUInt16BE(offset);
    if (segmentLength < 2) return null;

    if (isStartOfFrameMarker(marker)) {
      // Segmentaufbau: Laenge(2) Praezision(1) Hoehe(2) Breite(2) Komponentenzahl(1) ...
      const componentsOffset = offset + 7;
      if (componentsOffset >= buf.length) return null;
      return { marker, height: buf.readUInt16BE(offset + 3), width: buf.readUInt16BE(offset + 5), components: buf[componentsOffset] };
    }

    offset += segmentLength;
  }
  return null;
}

/** Ergebnis von `jpegSanitize`: bereinigte Bytes und die Kopfdaten des Bildrahmens. */
export interface SanitizedJpeg {
  bytes: Buffer;
  info: JpegInfo;
}

/** Marker, die unveraendert bleiben: Quantisierung, Huffman, Restart-Intervall, JFIF (APP0) und Adobe (APP14, Farbumrechnung). */
function isKeptMarker(m: number): boolean {
  return m === 0xdb || m === 0xc4 || m === 0xdd || m === 0xe0 || m === 0xee;
}

/** Marker, die ohne Dekodieren entfernt werden: EXIF/XMP/ICC u. a. (APP1-APP13, APP15) und Kommentar (COM). */
function isDroppedMarker(m: number): boolean {
  return (m >= 0xe1 && m <= 0xed && m !== 0xee) || m === 0xef || m === 0xfe;
}

/**
 * Prueft ein JPEG strukturell ohne Dekodierung und liefert eine bereinigte Kopie: alle Segmente bis zum
 * letzten SOS mit konsistenten Laengen, nur bekannte Marker, Praezision 8, Entropiedaten bis zum ersten echten
 * EOI. Bytes nach dem EOI werden abgeschnitten; APPn (ausser JFIF/Adobe) und COM werden weggelassen.
 * `null` bei jedem Strukturfehler, fehlendem EOI, Arithmetik/verlustfrei/hierarchisch oder Praezision != 8.
 */
export function jpegSanitize(buf: Buffer): SanitizedJpeg | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  const out: Buffer[] = [buf.subarray(0, 2)];
  let info: JpegInfo | null = null;
  let scans = 0;
  let offset = 2;
  while (offset < buf.length) {
    if (buf[offset] !== 0xff) return null;
    let marker = buf[offset + 1];
    offset += 2;
    while (marker === 0xff && offset < buf.length) marker = buf[offset++];
    if (marker === undefined) return null;
    if (marker === 0xd9) {
      if (info === null || scans === 0) return null;
      out.push(Buffer.from([0xff, 0xd9]));
      return { bytes: Buffer.concat(out), info };
    }
    if (offset + 2 > buf.length) return null;
    const length = buf.readUInt16BE(offset);
    const end = offset + length;
    if (length < 2 || end > buf.length) return null;
    const segment = buf.subarray(offset - 2, end);
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (info !== null || length < 8) return null;
      const components = buf[offset + 7];
      if (buf[offset + 2] !== 8 || components < 1 || length !== 8 + 3 * components) return null;
      const width = buf.readUInt16BE(offset + 5);
      const height = buf.readUInt16BE(offset + 3);
      if (width < 1 || height < 1) return null;
      info = { width, height, components, progressive: marker === 0xc2 };
      out.push(segment);
      offset = end;
    } else if (marker === 0xda) {
      if (info === null) return null;
      out.push(segment);
      offset = end;
      // Entropiedaten: bis zu einem Marker, der weder Stuffing (FF00), RSTn noch Fuellbyte (FFFF) ist.
      const start = offset;
      while (offset < buf.length) {
        if (buf[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        const next = buf[offset + 1];
        if (next === undefined) return null;
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) offset += 2;
        else if (next === 0xff) offset += 1;
        else break;
      }
      if (offset >= buf.length) return null;
      out.push(buf.subarray(start, offset));
      scans += 1;
    } else if (isKeptMarker(marker)) {
      out.push(segment);
      offset = end;
    } else if (isDroppedMarker(marker)) {
      offset = end;
    } else {
      return null; // unbekannt, Arithmetik (SOF9+, DAC), verlustfrei, DNL, DHP, EXP, TEM, RSTn ausserhalb der Daten
    }
  }
  return null;
}
