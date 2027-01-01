/**
 * Aufbewahrungspflichtiges darf kein Weg im Programm loeschen (GoBD Rz. 113-135, § 147 AO). Der Test liest den Quelltext: ein
 * neuer Loeschaufruf auf eine dieser Tabellen faellt hier auf und muss begruendet werden.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../../src");
/** Tabellen mit Buechern, Belegen, Zahlungen, Geschaeftsbriefen und deren Nachweisen. */
const KEPT = [
  "organization", "customer", "product", "invoice", "payment", "dunning", "quote", "deliveryNote", "recurringInvoice", "finalInvoiceDeduction",
  "incomingInvoice", "incomingExtraction", "incomingPayment", "externalIncome", "emailLog", "archivedDocument",
  "bankTransaction", "bankStatementImport", "bankStatementBalance", "bankAssignment", "bankMatch",
  "journalEntry", "journalLine", "journalExportItem", "postingTask", "accountingPeriod", "accountingSettings", "ledgerAccount",
  "cashBook", "cashEntry", "cashCount", "changeLog", "chainVerification",
  "controlReport", "controlReportAck", "numberGapExplanation", "retentionHold", "restoreTestEntry", "externalArchive", "externalArchiveCopy",
] as const;
/** Erlaubt und warum: nur Entwuerfe ohne Nummer. */
const ALLOWED: Readonly<Record<string, string>> = { "domain/time/bill.ts:invoice": 'status: "DRAFT", number: null' };

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === "generated" ? [] : e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));

describe("Aufbewahrung im Quelltext", () => {
  const sources = files(SRC).map((f) => ({ rel: path.relative(SRC, f).replaceAll("\\", "/"), text: readFileSync(f, "utf8") }));

  it("kein Löschaufruf auf aufbewahrungspflichtige Tabellen, auch nicht per SQL", () => {
    const call = new RegExp(`\\.(${KEPT.join("|")})\\s*\\.(delete|deleteMany)\\s*\\(([^\\n]*)`, "g");
    const found: string[] = [];
    for (const { rel, text } of sources) {
      for (const m of text.matchAll(call)) {
        const why = ALLOWED[`${rel}:${m[1]}`];
        if (!why || !m[3].includes(why)) found.push(`${rel}: ${m[1]}.${m[2]}`);
      }
      // Die Sperren der Datenbank nennen DELETE selbst; gesucht sind ausgefuehrte Befehle.
      if (/(executeRaw|queryRaw)(Unsafe)?[^;]{0,80}(DELETE\s+FROM|TRUNCATE|DROP\s+TABLE)/i.test(text)) found.push(`${rel}: SQL`);
    }
    expect(found).toEqual([]);
  });

  it("die Liste nennt nur Tabellen, die es gibt", () => {
    const schema = readFileSync(path.resolve(SRC, "../prisma/schema.prisma"), "utf8");
    const models = new Set([...schema.matchAll(/^model (\w+) \{/gm)].map((m) => m[1][0].toLowerCase() + m[1].slice(1)));
    expect(KEPT.filter((k) => !models.has(k))).toEqual([]);
  });
});
