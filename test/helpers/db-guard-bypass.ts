/**
 * Manipulationsschutz der Datenbank in Tests (`TEST_DB_GUARDS`, Standard an): Die Testvorlage traegt dieselben Trigger wie
 * der Betrieb. Schreibt Programmcode an einer Sperre vorbei, scheitert der Test.
 *
 * Testdaten duerfen mehr: Tests legen fertige Belege direkt an, raeumen Tabellen und stellen Manipulationen nach. Ein Schreibzugriff,
 * den eine Datei unter `test/` selbst ausfuehrt, schaltet deshalb genau die Sperre ab, an der er haengen bliebe, und danach
 * wieder ein. Massgeblich ist der erste Aufrufer ausserhalb von node_modules; laeuft der Aufruf ueber `src/`, gilt die Sperre.
 * Tests des Schutzes selbst stellen das mit `strictDbGuards(true)` ab.
 */
import { GUARD_ERROR_MARKER } from "../../src/lib/db-guards/sql";

interface RawClient {
  $queryRawUnsafe<T>(sql: string): Promise<T>;
  $executeRawUnsafe(sql: string): Promise<number>;
}

let strict = false;
/** Sperren gelten auch fuer Schreibzugriffe aus Testdateien. */
export function strictDbGuards(on: boolean): void {
  strict = on;
}

const WRITES = new Set(["create", "createMany", "createManyAndReturn", "update", "updateMany", "updateManyAndReturn", "upsert", "delete", "deleteMany", "$executeRaw", "$executeRawUnsafe"]);

/** Ruft eine Testdatei direkt auf (nicht Programmcode, den der Test nur anstoesst)? */
export function calledFromTest(op: string): boolean {
  if (strict || !WRITES.has(op)) return false;
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 40;
  const lines = (new Error().stack ?? "").split("\n").slice(1);
  Error.stackTraceLimit = limit;
  const caller = lines.find((l) => /[\\/](src|test|scripts|prisma)[\\/]/.test(l) && !l.includes("node_modules") && !/test[\\/]helpers[\\/](tx-guard|db-guard-bypass)/.test(l) && !/generated[\\/]prisma/.test(l));
  return caller !== undefined && /[\\/]test[\\/]/.test(caller);
}

/**
 * Kann der Fehler von einer Sperre stammen? Prisma meldet `RAISE(ABORT)` typisierter Aufrufe als P2003 ohne den Text des Triggers,
 * nicht zu unterscheiden von einem Fremdschluesselfehler; nur Rohbefehle (P2010, Code 1811) tragen die Meldung.
 */
function maybeBlocked(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  return (e as { code?: unknown }).code === "P2003" || e.message.includes(GUARD_ERROR_MARKER);
}

function blockedTable(e: unknown): string | null {
  const model = (e as { meta?: { modelName?: unknown } }).meta?.modelName;
  return typeof model === "string" ? model : (new RegExp(`${GUARD_ERROR_MARKER} \\[oig_guard_([A-Za-z]+)_`).exec((e as Error).message)?.[1] ?? null);
}

/**
 * Erst nur die Sperren der genannten Tabelle aus, dann die ihrer Untertabellen (`Invoice` -> `InvoiceLine`: beim Anlegen mit
 * Positionen nennt der Fehler nur die Haupttabelle), hilft das nicht (Kaskade), alle; danach wieder ein. Alle Sperren ab- und
 * anzuschalten dauert je Schreibzugriff fast eine Sekunde, deshalb erst zuletzt.
 */
async function retryWithout<T>(raw: RawClient, run: () => PromiseLike<T>, first: unknown): Promise<T> {
  const suspended: string[] = [];
  try {
    const table = blockedTable(first);
    for (const where of [...(table === null ? [] : [` AND tbl_name = '${table}'`, ` AND tbl_name GLOB '${table}*'`]), ""]) {
      const rows = await raw.$queryRawUnsafe<{ name: string; sql: string }[]>(
        `SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'oig_guard_%'${where}`,
      );
      for (const r of rows) {
        suspended.push(r.sql);
        await raw.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${r.name}"`);
      }
      try {
        return await run();
      } catch (e) {
        if (!maybeBlocked(e)) throw e;
      }
    }
    throw first;
  } finally {
    for (const sql of suspended) await raw.$executeRawUnsafe(sql.replace(/^CREATE TRIGGER /, "CREATE TRIGGER IF NOT EXISTS ")).catch(() => 0);
  }
}

/** Haengt den zweiten Versuch an das PrismaPromise; es bleibt ein PrismaPromise (fuer `$transaction([...])`). */
export function withBypass(raw: RawClient, run: () => unknown): unknown {
  const promise = run() as PromiseLike<unknown> & Record<string, unknown>;
  if (typeof promise?.then !== "function") return promise;
  const again = (): PromiseLike<unknown> => run() as PromiseLike<unknown>;
  let settled: Promise<unknown> | null = null;
  const settle = (): Promise<unknown> => (settled ??= Promise.resolve(promise).catch((e: unknown) => (maybeBlocked(e) ? retryWithout(raw, again, e) : Promise.reject(e))));
  return new Proxy(promise, {
    get(target, prop) {
      if (prop === "then") return (ok?: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => settle().then(ok, bad);
      if (prop === "catch") return (bad?: (e: unknown) => unknown) => settle().catch(bad);
      if (prop === "finally") return (done?: () => void) => settle().finally(done);
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}
