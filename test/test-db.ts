import os from "node:os";

/** Parallele Testprozesse; jeder bekommt eine eigene Kopie der Test-DB. `TEST_WORKERS` uebersteuert die Kernzahl. */
export const TEST_WORKERS = Math.max(1, Number(process.env.TEST_WORKERS) || os.availableParallelism());

/** Dateiname der Test-DB eines Prozesses (relativ zu prisma/), `poolId` = VITEST_POOL_ID (1..TEST_WORKERS). */
export const workerDbFile = (poolId: string | number): string => `test-${poolId}.db`;
