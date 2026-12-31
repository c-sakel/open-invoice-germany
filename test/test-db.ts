import os from "node:os";

/** Parallele Testprozesse; jeder hat eine eigene Test-DB. `TEST_WORKERS` uebersteuert die Kernzahl. */
export const TEST_WORKERS = Math.max(1, Number(process.env.TEST_WORKERS) || os.availableParallelism());

/** Leere, migrierte Vorlage (relativ zu prisma/); jede Testdatei beginnt mit einer Kopie davon. */
export const TEMPLATE_DB = "test.db";

export const SQLITE_SUFFIXES = ["", "-journal", "-wal", "-shm"] as const;

/** Dateiname der Test-DB eines Prozesses (relativ zu prisma/), `poolId` = VITEST_POOL_ID (1..TEST_WORKERS). */
export const workerDbFile = (poolId: string | number): string => `test-${poolId}.db`;
