import os from "node:os";
import path from "node:path";
import { workerDbFile } from "../test-db";

// Eigene Datenbank und eigenes Belegarchiv je Testprozess (VITEST_POOL_ID bleibt fuer den Prozessplatz gleich).
const poolId = process.env.VITEST_POOL_ID ?? "1";
process.env.DATABASE_URL = `file:./${workerDbFile(poolId)}`;
process.env.ARCHIVE_DIR = path.join(os.tmpdir(), `oig-test-archive-${poolId}`);
