/**
 * Lese-Transaktion der Auswertungen: alle Zahlen eines Berichts stammen aus demselben Stand.
 *
 * Unter SQLite laufen sie nacheinander. Viele zugleich wartende Transaktionen belegen dort alle Datenbank-Threads, die
 * laufende kommt dann selbst nicht mehr zum Zug und jede scheitert nach fuenf Sekunden (P1008). Nacheinander dauern
 * zwoelf Berichte zusammen Millisekunden. PostgreSQL braucht das nicht.
 */
import { dbInternal, isPostgresUrl } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";

// Eine Schlange je Prozess: Next buendelt dieses Modul mehrfach.
const shared = globalThis as unknown as { __oigReadQueue?: Promise<unknown> };

export function readTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>, options: { timeout?: number; maxWait?: number } = {}): Promise<T> {
  const run = () => dbInternal.$transaction(work, options);
  if (isPostgresUrl(process.env.DATABASE_URL)) return run();
  const next = (shared.__oigReadQueue ?? Promise.resolve()).then(run);
  shared.__oigReadQueue = next.catch(() => undefined);
  return next;
}
