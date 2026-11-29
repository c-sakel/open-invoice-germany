/**
 * Entfernt aus einem PNG alle Metadaten-Chunks (tEXt/iTXt/zTXt/eXIf/tIME/iCCP u. a.) ohne Dekodierung. Behalten werden nur
 * die Chunks, die das Bild selbst tragen: IHDR, PLTE, tRNS, IDAT, IEND. Daten nach IEND entfallen. Die Chunk-Pruefsummen
 * bleiben unveraendert gueltig, da Chunks als Ganzes uebernommen werden. `null` bei jedem Strukturfehler.
 */
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const KEEP = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]);

export function pngStripMetadata(buf: Buffer): Buffer | null {
  if (buf.length < 8 + 12 || !buf.subarray(0, 8).equals(SIGNATURE)) return null;
  const out: Buffer[] = [SIGNATURE];
  let offset = 8;
  let first = true;
  let idat = false;
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (length > 0x7fffffff || end > buf.length) return null;
    const type = buf.toString("latin1", offset + 4, offset + 8);
    if (first && (type !== "IHDR" || length !== 13)) return null;
    first = false;
    if (type === "IDAT") idat = true;
    if (KEEP.has(type)) out.push(buf.subarray(offset, end));
    offset = end;
    if (type === "IEND") return idat ? Buffer.concat(out) : null;
  }
  return null;
}
