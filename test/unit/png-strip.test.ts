import { crc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import { pngStripMetadata } from "@/lib/images/png-strip";
import { tinyPng } from "../helpers/belege-pdf";

function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
  return Buffer.concat([head, body, crc]);
}

describe("pngStripMetadata", () => {
  const base = tinyPng();
  it("entfernt tEXt/iTXt/zTXt/eXIf/tIME und Daten nach IEND, behaelt das Bild", () => {
    const extra = Buffer.concat(["tEXt", "iTXt", "zTXt", "eXIf", "tIME"].map((t) => chunk(t, Buffer.from(`GEHEIM-${t}`))));
    const dirty = Buffer.concat([base.subarray(0, 33), extra, base.subarray(33), Buffer.from("ANHANG")]);
    const clean = pngStripMetadata(dirty);
    expect(clean).not.toBeNull();
    expect(clean?.equals(base)).toBe(true);
    expect(dirty.toString("latin1")).toContain("GEHEIM");
  });
  it("lehnt Strukturfehler ab", () => {
    expect(pngStripMetadata(Buffer.from("kein png"))).toBeNull();
    expect(pngStripMetadata(base.subarray(0, base.length - 5))).toBeNull();
    const noIdat = Buffer.concat([base.subarray(0, 33), chunk("IEND", Buffer.alloc(0))]);
    expect(pngStripMetadata(noIdat)).toBeNull();
  });
});
