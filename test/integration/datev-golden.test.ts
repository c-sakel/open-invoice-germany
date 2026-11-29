/**
 * DATEV-Golden: haelt die Exportdateien des Buchungsstapels byte-genau fest (SHA-256 je Datei, Fehlerliste,
 * Protokollzeilen), je Organisation und je Einstellungsvariante (Generalumkehr x Debitorenmodus x Zahlungsexport).
 * Charakterisierung des heutigen Verhaltens VOR dem Umbau des Buchungskerns: jede Abweichung faellt auf.
 * Neu schreiben nur bewusst mit UPDATE_DATEV_GOLDEN=1. Nummernkennung 2421, Belegdaten 2097 (Format: nur 20xx).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { buildDatevRun, mergeIssues, type DatevPlan } from "@/domain/export/datev/plan";
import { confirmDatevMapping, saveDatevSettings } from "@/domain/export/datev/settings";
import { datevExportRequestSchema } from "@/schemas/datev";
import { have, unzipBuffer } from "../helpers/datev-fixtures";
import { buildCashGoldenOrg, buildIssueGoldenOrg, buildMainGoldenOrg, type GoldenOrg } from "../helpers/datev-golden-fixtures";

const NOW = new Date("2097-06-10T10:00:00.000Z");
const FIXTURE = path.join(__dirname, "..", "fixtures", "datev-golden.json");
const UPDATE = process.env.UPDATE_DATEV_GOLDEN === "1";

interface RunRecord {
  files: { name: string; kind: string; lineCount: number; sha256: string }[];
  /** SHA-256 des Protokolls nach Ersatz der Zufallsschluessel durch stabile Bezeichnungen. */
  protocolSha256: string | null;
  protocol: string[];
  issues: { code: string; message: string; key: string | null; documents: string[] }[];
  counts: { lines: number; manual: number; debtors: number; newDebtors: number };
}
type Golden = Record<string, RunRecord>;

const VARIANTS = [
  { reversal: true, mode: "PERSONAL" },
  { reversal: true, mode: "COLLECTIVE" },
  { reversal: false, mode: "PERSONAL" },
  { reversal: false, mode: "COLLECTIVE" },
] as const;

let tmpDir: string;
let prevArchive: string | undefined;
const orgs: GoldenOrg[] = [];
const results: Golden = {};

const sha = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");

/** `doc:`/`pay:`/`debtor:`-Schluessel mit Zufallsid durch die stabile Bezeichnung des Falls ersetzen; Unbekanntes bricht ab. */
function normalize(text: string, names: Map<string, string>): string {
  return text.replace(/(doc|pay|debtor):([a-z0-9]{20,})/g, (_m, _kind: string, id: string) => {
    const name = names.get(id);
    if (!name) throw new Error(`Unbekannte Id im Protokoll: ${id}`);
    return name;
  });
}

async function runVariant(o: GoldenOrg, v: (typeof VARIANTS)[number], exportPayments: boolean): Promise<RunRecord> {
  await saveDatevSettings(o.orgId, { useGeneralReversal: v.reversal, debtorMode: v.mode, collectiveDebtorAccount: 19999, exportPayments }, "test", NOW);
  await confirmDatevMapping(o.orgId, "mit dem Steuerberater abgestimmt", "test");
  const req = datevExportRequestSchema.parse({ from: "2097-03", to: "2097-04", mode: "PERIOD" });
  class Rollback extends Error {
    constructor(public readonly plan: DatevPlan, public readonly zip: Buffer | null) {
      super("rollback");
    }
  }
  const caught = await dbInternal
    .$transaction(
      async (tx) => {
        await lockOrganization(tx, o.orgId);
        const built = await buildDatevRun(tx, o.orgId, req, NOW);
        throw new Rollback(built.plan, built.zip);
      },
      { timeout: 120_000, maxWait: 10_000 },
    )
    .then(() => null, (e: unknown) => e);
  if (!(caught instanceof Rollback)) throw caught;
  const { plan, zip } = caught;
  let protocol: string[] = [];
  let protocolSha: string | null = null;
  if (zip) {
    const z = unzipBuffer(zip);
    try {
      const raw = z.read("protokoll.csv").toString("utf8");
      const text = normalize(raw, o.names);
      protocol = text.split("\r\n").filter((l) => l !== "");
      protocolSha = sha(text);
    } finally {
      z.cleanup();
    }
  }
  return {
    files: plan.files.map((f) => ({ name: f.name, kind: f.kind, lineCount: f.lineCount, sha256: f.kind === "PROTOCOL" ? (protocolSha ?? f.sha256) : f.sha256 })),
    protocolSha256: protocolSha,
    protocol,
    issues: mergeIssues(plan.issues).map((i) => ({ code: i.code, message: normalize(i.message, o.names), key: i.key ?? null, documents: i.documents ?? [] })),
    counts: { lines: plan.lineCount, manual: plan.manualCount, debtors: plan.debtorCount, newDebtors: plan.newDebtors },
  };
}

async function collect(): Promise<void> {
  for (const o of orgs) {
    for (const v of VARIANTS) {
      for (const exportPayments of [false, true]) {
        results[`${o.label}/${v.reversal ? "umkehr" : "ohne-umkehr"}/${v.mode === "PERSONAL" ? "personenkonten" : "sammeldebitor"}/${exportPayments ? "mit-zahlungen" : "ohne-zahlungen"}`] = await runVariant(o, v, exportPayments);
      }
    }
  }
}

beforeAll(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oig-datev-golden-"));
  prevArchive = process.env.ARCHIVE_DIR;
  process.env.ARCHIVE_DIR = tmpDir;
  orgs.push(await buildMainGoldenOrg(), await buildIssueGoldenOrg(), await buildCashGoldenOrg());
  if (have("unzip", "-v")) await collect();
}, 600_000);

afterAll(async () => {
  if (prevArchive === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = prevArchive;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe.skipIf(!have("unzip", "-v"))("DATEV-Golden", () => {
  it("jede Ergebnisart kommt vor (EXPORTED, MANUAL, EMPTY, Fehler)", () => {
    const all = Object.values(results);
    const statusCount = (s: string): number => all.reduce((n, r) => n + r.protocol.filter((l) => l.split(";")[3] === s).length, 0);
    expect(statusCount("EXPORTED")).toBeGreaterThan(0);
    expect(statusCount("MANUAL")).toBeGreaterThan(0);
    expect(statusCount("EMPTY")).toBeGreaterThan(0);
    expect(all.filter((r) => r.issues.length > 0).length).toBeGreaterThan(0);
    for (const code of ["MISSING_MAPPING", "MISSING_TRANSIT"]) {
      expect(all.some((r) => r.issues.some((i) => i.code === code))).toBe(true);
    }
  });

  it("alle Faelle des Plans sind im Referenzlauf mit dem erwarteten Ergebnis vertreten", () => {
    const run = results["A/umkehr/personenkonten/mit-zahlungen"];
    const status = new Map<string, string>();
    for (const l of run.protocol.slice(1)) {
      const cells = l.split(";");
      status.set(cells[1], cells[3]);
    }
    const expected: Record<string, string> = {
      "doc:rechnung-19": "EXPORTED", "doc:rechnung-19-7": "EXPORTED", "doc:storno": "EXPORTED", "doc:teilgutschrift": "EXPORTED",
      "doc:eur-abschlag": "EXPORTED", "doc:eur-schluss": "EXPORTED", "doc:usd": "EXPORTED", "doc:usd-schluss": "MANUAL",
      "doc:korrektur": "MANUAL", "doc:ig-mit-ustid": "EXPORTED", "doc:ig-ohne-ustid": "EXPORTED", "doc:ig-ustid-zu-lang": "MANUAL",
      "doc:kleinunternehmer": "EXPORTED", "doc:differenz": "MANUAL", "doc:formelzeichen": "EXPORTED", "doc:leer": "EMPTY",
      "pay:bank": "EXPORTED", "pay:mollie-teil": "EXPORTED", "pay:bar": "EXPORTED", "pay:skonto-gross": "EXPORTED", "pay:skonto-klein": "EXPORTED",
      "pay:gegenbuchung": "EXPORTED", "pay:skonto-gegenbuchung-umkehr": "EXPORTED", "pay:gegenbuchung-ohne-original": "MANUAL",
      "pay:negative-zahlung": "MANUAL", "pay:fremdwaehrung": "MANUAL", "pay:formelreferenz": "EXPORTED",
    };
    for (const [key, st] of Object.entries(expected)) expect(status.get(key), key).toBe(st);
    // Barzahlung ohne Kassenkonto: MANUAL.
    const cash = results["C/umkehr/personenkonten/mit-zahlungen"].protocol.find((l) => l.includes("pay:bar-ohne-kasse"));
    expect(cash).toContain(";MANUAL;");
  });

  it("entspricht dem Golden (Dateien, Fehler, Protokoll)", async () => {
    if (UPDATE) {
      await fs.writeFile(FIXTURE, `${JSON.stringify(results, null, 2)}\n`, "utf8");
      return;
    }
    const golden = JSON.parse(await fs.readFile(FIXTURE, "utf8")) as Golden;
    expect(Object.keys(results).sort()).toEqual(Object.keys(golden).sort());
    for (const key of Object.keys(golden)) expect(results[key], key).toEqual(golden[key]);
  });
});
