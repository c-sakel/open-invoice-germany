/**
 * Strukturell vollstaendiges Test-JPEG (SOI, optionale APP/COM-Segmente, SOF0, SOS, Entropiedaten, EOI, optional
 * angehaengte Fremddaten). Kein dekodierbares Bild; reicht fuer die strukturelle Pruefung ohne Dekodieren.
 */
export interface CraftOptions {
  components?: number;
  width?: number;
  height?: number;
  precision?: number;
  tag?: string;
  exif?: boolean;
  comment?: string;
  trailer?: Buffer;
  /** Entropiedaten mit Stuffing (FF00) und RST0. */
  entropy?: Buffer;
}

const seg = (marker: number, body: Buffer): Buffer => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
};

export function craftJpeg(o: CraftOptions = {}): Buffer {
  const comps = o.components ?? 3;
  const sof = Buffer.alloc(6 + 3 * comps);
  sof[0] = o.precision ?? 8;
  sof.writeUInt16BE(o.height ?? 16, 1);
  sof.writeUInt16BE(o.width ?? 16, 3);
  sof[5] = comps;
  for (let i = 0; i < comps; i++) sof.set([i + 1, 0x11, 0], 6 + 3 * i);
  const sos = Buffer.alloc(1 + 2 * comps + 3);
  sos[0] = comps;
  for (let i = 0; i < comps; i++) sos.set([i + 1, 0], 1 + 2 * i);
  sos.set([0, 63, 0], 1 + 2 * comps);
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1"))];
  if (o.exif) parts.push(seg(0xe1, Buffer.from("Exif\0\0GPSLatitude=52.5;GPSLongitude=13.4", "latin1")));
  if (o.comment !== undefined) parts.push(seg(0xfe, Buffer.from(o.comment, "latin1")));
  parts.push(seg(0xc0, sof), seg(0xda, sos));
  parts.push(o.entropy ?? Buffer.concat([Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]), Buffer.from(o.tag ?? "")]));
  parts.push(Buffer.from([0xff, 0xd9]));
  if (o.trailer) parts.push(o.trailer);
  return Buffer.concat(parts);
}
