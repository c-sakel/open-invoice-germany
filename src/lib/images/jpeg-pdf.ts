/**
 * Minimaler PDF-Schreiber fuer Fotoseiten: je Seite ein Bild-XObject mit den unveraenderten JPEG-Bytes
 * (`/DCTDecode`, keine Dekodierung, keine Bildbibliothek). Die Seite ist A4 (Hoch- oder Querformat nach
 * dem Bild), das Bild wird unter Beibehaltung des Seitenverhaeltnisses eingepasst und zentriert.
 * Deterministisch: kein Erstellungsdatum, keine Zufallswerte; gleiche Eingabe gibt gleiche Bytes.
 */
import { CaptureError } from "@/domain/incoming/errors";
import { jpegSanitize } from "./jpeg-info";

const A4_LONG = 842;
const A4_SHORT = 595;

function num(n: number): string {
  return n.toFixed(2).replace(/\.?0+$/, "");
}

/** Baut ein PDF aus JPEG-Seiten (Reihenfolge = Seitenfolge). Graustufen und YCbCr/RGB; CMYK wird abgelehnt. */
export function jpegsToPdf(pages: Buffer[]): Buffer {
  if (pages.length === 0) throw new CaptureError("NOT_JPEG");
  // Bereinigte Bytes (ohne EXIF/XMP/Kommentar, ohne Daten nach EOI) kommen ins PDF, nicht die Rohdatei.
  const clean = pages.map((jpeg) => {
    const res = jpegSanitize(jpeg);
    if (res === null) throw new CaptureError("NOT_JPEG");
    if (res.info.components !== 1 && res.info.components !== 3) throw new CaptureError("UNSUPPORTED_COLOR");
    return res;
  });
  const infos = clean.map((c) => c.info);

  // Objektnummern: 1 Katalog, 2 Seitenbaum, 3 Info, danach je Seite Page, Contents, Image.
  const pageObj = (i: number) => 4 + i * 3;
  const objects: Buffer[][] = [];
  const text = (s: string) => Buffer.from(s, "latin1");

  objects.push([text("<< /Type /Catalog /Pages 2 0 R >>")]);
  const kids = pages.map((_, i) => `${pageObj(i)} 0 R`).join(" ");
  objects.push([text(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`)]);
  objects.push([text("<< /Producer (OpenInvoice Germany) >>")]);

  clean.forEach(({ bytes: jpeg }, i) => {
    const info = infos[i]!;
    const landscape = info.width > info.height;
    const pw = landscape ? A4_LONG : A4_SHORT;
    const ph = landscape ? A4_SHORT : A4_LONG;
    const scale = Math.min(pw / info.width, ph / info.height);
    const w = info.width * scale;
    const h = info.height * scale;
    const x = (pw - w) / 2;
    const y = (ph - h) / 2;
    const content = `q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(y)} cm /Im0 Do Q`;
    const space = info.components === 1 ? "/DeviceGray" : "/DeviceRGB";
    objects.push([
      text(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${pageObj(i) + 2} 0 R >> >> /Contents ${pageObj(i) + 1} 0 R >>`),
    ]);
    objects.push([text(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)]);
    objects.push([
      text(`<< /Type /XObject /Subtype /Image /Width ${info.width} /Height ${info.height} /ColorSpace ${space} /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`),
      jpeg,
      text("\nendstream"),
    ]);
  });

  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  let size = parts[0]!.length;
  const offsets: number[] = [];
  objects.forEach((chunks, idx) => {
    offsets.push(size);
    const head = text(`${idx + 1} 0 obj\n`);
    const tail = text("\nendobj\n");
    for (const c of [head, ...chunks, tail]) {
      parts.push(c);
      size += c.length;
    }
  });

  const xrefStart = size;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) xref += `${String(o).padStart(10, "0")} 00000 n \n`;
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  parts.push(text(xref));
  return Buffer.concat(parts);
}
