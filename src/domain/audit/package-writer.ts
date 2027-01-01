/**
 * Schreibt das Pruefpaket: CSV-Tabellen gepuffert in Temp-Dateien (der Speicher bleibt unabhaengig von der Belegzahl flach) und
 * alle Dateien in das ZIP. Zu jeder Datei werden Zeilen, Groesse, SHA-256 und die Summen der Betragsspalten mitgezaehlt; daraus
 * entstehen pruefsummen.csv und kontrollsummen.csv.
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, type WriteStream } from "node:fs";
import path from "node:path";
import { Transform, type Readable, type Writable } from "node:stream";
import { ZipWriter } from "@/lib/zip/writer";
import { csvHeader, csvRow, formatCentsDe, type CsvColumn, type CsvValue } from "./export-csv";
import type { TableDef } from "./tables/define";

export const CHECKSUM_TABLE: TableDef = {
  file: "pruefsummen.csv",
  name: "Pruefsummen",
  description: "Jede Datei dieses Pakets mit Groesse in Byte und SHA-256, bei Tabellen dazu die Zahl der Datensaetze ohne Kopfzeile; nur diese Datei selbst fehlt",
  key: 1,
  columns: [{ name: "datei", type: "text" }, { name: "art", type: "text" }, { name: "datensaetze", type: "int" }, { name: "groesse", type: "int" }, { name: "sha256", type: "text" }],
};

export const TOTALS_TABLE: TableDef = {
  file: "kontrollsummen.csv",
  name: "Kontrollsummen",
  description: "Summe jeder Betragsspalte je Tabelle, um den vollstaendigen Import in die Pruefsoftware zu bestaetigen",
  key: 2,
  columns: [{ name: "datei", type: "text" }, { name: "spalte", type: "text" }, { name: "summe", type: "amount" }],
  refs: [{ columns: ["datei"], file: "pruefsummen.csv" }],
};

export interface FileRecord {
  file: string;
  kind: "TABELLE" | "BELEG" | "BESCHREIBUNG";
  rows: number | null;
  bytes: number;
  sha256: string;
}

/** Betrag `-1.234,56` ohne Tausenderzeichen als Cent; die Werte stammen aus `formatCentsDe`. */
const cents = (v: CsvValue): number => (typeof v === "string" ? Number(v.replace(",", "")) : 0);

/** Eine Tabelle auf dem Weg in das Paket. */
export class CsvSink {
  private readonly stream: WriteStream;
  private pending: string;
  private failure: Error | null = null;
  readonly sums: number[];
  rows = 0;

  constructor(readonly filePath: string, private readonly columns: readonly CsvColumn[]) {
    this.stream = createWriteStream(filePath);
    this.stream.on("error", (e: Error) => {
      this.failure = e;
    });
    this.pending = csvHeader(columns);
    this.sums = columns.map(() => 0);
  }

  async add(values: CsvValue[]): Promise<void> {
    if (values.length !== this.columns.length) throw new Error(`Spaltenzahl passt nicht: ${path.basename(this.filePath)}`);
    this.rows++;
    for (let i = 0; i < values.length; i++) if (this.columns[i].type === "amount") this.sums[i] += cents(values[i]);
    this.pending += csvRow(values);
    if (this.pending.length >= 65536) await this.flush();
  }

  private async flush(): Promise<void> {
    if (this.failure) throw this.failure;
    if (this.pending === "") return;
    const chunk = this.pending;
    this.pending = "";
    if (!this.stream.write(chunk, "utf8")) {
      await new Promise<void>((resolve) => {
        const done = () => {
          this.stream.off("drain", done);
          this.stream.off("close", done);
          this.stream.off("error", done);
          resolve();
        };
        this.stream.once("drain", done);
        this.stream.once("close", done);
        this.stream.once("error", done);
      });
    }
    if (this.failure) throw this.failure;
  }

  async close(): Promise<void> {
    await this.flush();
    await new Promise<void>((resolve) => {
      this.stream.once("error", () => resolve());
      this.stream.end(() => resolve());
    });
    if (this.failure) throw this.failure;
  }

  destroy(): void {
    this.stream.destroy();
  }
}

export class PackageWriter {
  private readonly zip: ZipWriter;
  private readonly sinks = new Map<string, { def: TableDef; sink: CsvSink }>();
  readonly files: FileRecord[] = [];
  private readonly totals: [file: string, column: string, sum: number][] = [];

  constructor(out: Writable, private readonly workDir: string) {
    this.zip = new ZipWriter(out);
  }

  /** Tabelle anlegen; sie kommt auch ohne Datensaetze mit Kopfzeile ins Paket. */
  open(def: TableDef): void {
    if (!this.sinks.has(def.file)) this.sinks.set(def.file, { def, sink: new CsvSink(path.join(this.workDir, def.file), def.columns) });
  }

  rows(file: string): number {
    return this.sinks.get(file)?.sink.rows ?? 0;
  }

  add = async (file: string, values: CsvValue[]): Promise<void> => {
    const s = this.sinks.get(file);
    if (s === undefined) throw new Error(`Tabelle nicht angelegt: ${file}`);
    await s.sink.add(values);
  };

  /** Datei ins Paket legen und mit Groesse und SHA-256 festhalten. */
  async addFile(name: string, bytes: Buffer, kind: FileRecord["kind"] = "BELEG"): Promise<void> {
    await this.zip.addFile(name, bytes);
    this.files.push({ file: name, kind, rows: null, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  }

  private async addStream(name: string, input: Readable, rows: number): Promise<void> {
    const hash = createHash("sha256");
    let bytes = 0;
    const counted = input.pipe(
      new Transform({
        transform(chunk: Buffer, _enc, done) {
          hash.update(chunk);
          bytes += chunk.length;
          done(null, chunk);
        },
      }),
    );
    input.on("error", (e) => counted.destroy(e));
    await this.zip.addFile(name, counted);
    this.files.push({ file: name, kind: "TABELLE", rows, bytes, sha256: hash.digest("hex") });
  }

  /** Alle bisher gefuellten Tabellen abschliessen und ins ZIP schreiben, in der Reihenfolge des Anlegens. */
  async writeTables(): Promise<void> {
    for (const [file, { def, sink }] of this.sinks) {
      await sink.close();
      await this.addStream(file, createReadStream(sink.filePath), sink.rows);
      def.columns.forEach((c, i) => {
        if (c.type === "amount") this.totals.push([file, c.name, sink.sums[i]]);
      });
    }
    this.sinks.clear();
  }

  /** Kontrollsummen und zuletzt die Pruefsummen aller Dateien; danach ist das Paket abgeschlossen. */
  async finish(describe: () => Promise<void>): Promise<void> {
    const totals = csvHeader(TOTALS_TABLE.columns) + this.totals.map(([f, c, s]) => csvRow([f, c, formatCentsDe(s)])).join("");
    await this.addFile(TOTALS_TABLE.file, Buffer.from(totals, "utf8"), "TABELLE");
    this.files[this.files.length - 1].rows = this.totals.length;
    await describe();
    const sums = csvHeader(CHECKSUM_TABLE.columns) + this.files.map((f) => csvRow([f.file, f.kind, f.rows, f.bytes, f.sha256])).join("");
    await this.zip.addFile(CHECKSUM_TABLE.file, Buffer.from(sums, "utf8"));
    await this.zip.finish();
  }

  destroy(): void {
    for (const { sink } of this.sinks.values()) sink.destroy();
  }
}
