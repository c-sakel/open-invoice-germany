import { execSync } from "node:child_process";
import { copyFileSync, rmSync } from "node:fs";
import { TEST_WORKERS, workerDbFile } from "./test-db";

/**
 * Setzt vor dem Testlauf eine frische Test-DB (prisma/test.db) auf und kopiert sie je Testprozess:
 * alte Dateien löschen + Migrationen anwenden (`migrate deploy` ist der
 * nicht-destruktive Production-Apply).
 *
 * DATABASE_URL wird explizit gesetzt; dotenv in prisma.config.ts überschreibt
 * bereits gesetzte Variablen NICHT, daher gewinnt der Test-Pfad. Der Pfad löst
 * relativ zum Schema-Verzeichnis auf -> prisma/test.db.
 */
export default function setup() {
  const files = ["test.db", ...Array.from({ length: TEST_WORKERS }, (_, i) => workerDbFile(i + 1))];
  for (const f of files) for (const suffix of ["", "-journal", "-wal", "-shm"]) rmSync(`prisma/${f}${suffix}`, { force: true });
  execSync("npx prisma migrate deploy", {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: "file:./test.db" },
  });
  for (const f of files.slice(1)) copyFileSync("prisma/test.db", `prisma/${f}`);
}
