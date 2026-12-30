/** Packt den mitgelieferten Quelltext der Browser-Erweiterung; der Ordner im ZIP heisst wie das Plugin. */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Writable } from "node:stream";
import { ZipWriter } from "@/lib/zip/writer";
import type { ReceiptPushPlugin } from "@/lib/plugin/types";

export async function buildExtensionZip(plugin: ReceiptPushPlugin, now: Date = new Date()): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  const zip = new ZipWriter(
    new Writable({
      write(chunk: Buffer, _enc, cb) {
        chunks.push(chunk);
        cb();
      },
    }),
    now,
  );
  for (const name of plugin.extension.files) await zip.addFile(`${plugin.id}/${name}`, await readFile(path.join(process.cwd(), "public", "erweiterung", plugin.extension.dir, name)));
  await zip.finish();
  return Buffer.concat(chunks);
}
