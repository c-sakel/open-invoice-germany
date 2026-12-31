import { copyFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { TEMPLATE_DB, SQLITE_SUFFIXES, workerDbFile } from "../test-db";

// Eigene Datenbank und eigenes Belegarchiv je Testprozess (VITEST_POOL_ID bleibt fuer den Prozessplatz gleich).
const poolId = process.env.VITEST_POOL_ID ?? "1";
const file = workerDbFile(poolId);
// Jede Testdatei beginnt mit der leeren, migrierten Vorlage: Laeufe ueber alle Organisationen (Scheduler, Waechter)
// sehen nur die eigenen Daten und werden nicht mit jeder vorher gelaufenen Datei langsamer.
for (const suffix of SQLITE_SUFFIXES) rmSync(`prisma/${file}${suffix}`, { force: true });
copyFileSync(`prisma/${TEMPLATE_DB}`, `prisma/${file}`);
process.env.DATABASE_URL = `file:./${file}`;
process.env.ARCHIVE_DIR = path.join(os.tmpdir(), `oig-test-archive-${poolId}`);
