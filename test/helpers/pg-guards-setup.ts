/** PostgreSQL-Tests laufen mit dem Manipulationsschutz der Datenbank, wie ihn der Programmstart einrichtet. */
import { beforeAll } from "vitest";
import { installDbGuards } from "@/lib/db-guards/install";
import { dbInternal } from "@/lib/db";

beforeAll(async () => {
  if (process.env.TEST_DB_GUARDS === "0") return;
  const { failed } = await installDbGuards(dbInternal as never, "postgres");
  if (failed.length > 0) throw new Error(`Manipulationsschutz nicht eingerichtet: ${failed.map((f) => `${f.table}: ${f.error}`).join("; ")}`);
});
