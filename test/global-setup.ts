import { execSync } from "node:child_process";
import { rmSync } from "node:fs";
import { SQLITE_SUFFIXES, TEMPLATE_DB, TEST_WORKERS, workerDbFile } from "./test-db";

/**
 * Setzt vor dem Testlauf eine frische Vorlage (prisma/test.db) auf; jede Testdatei arbeitet auf einer Kopie
 * (test/helpers/worker-db-setup.ts): alte Dateien löschen + Migrationen anwenden (`migrate deploy` ist der
 * nicht-destruktive Production-Apply).
 *
 * DATABASE_URL wird explizit gesetzt; dotenv in prisma.config.ts überschreibt
 * bereits gesetzte Variablen NICHT, daher gewinnt der Test-Pfad. Der Pfad löst
 * relativ zum Schema-Verzeichnis auf -> prisma/test.db.
 */
export default function setup() {
  const files = [TEMPLATE_DB, ...Array.from({ length: TEST_WORKERS }, (_, i) => workerDbFile(i + 1))];
  for (const f of files) for (const suffix of SQLITE_SUFFIXES) rmSync(`prisma/${f}${suffix}`, { force: true });
  execSync("npx prisma migrate deploy", {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: `file:./${TEMPLATE_DB}` },
  });
  // Manipulationsschutz wie im Betrieb (test/helpers/db-guard-bypass.ts); TEST_DB_GUARDS=0 laesst ihn weg.
  if (process.env.TEST_DB_GUARDS !== "0") {
    execSync("npx tsx scripts/db-guards.ts ein", { stdio: "inherit", env: { ...process.env, DATABASE_URL: `file:./${TEMPLATE_DB}` } });
  }
}
