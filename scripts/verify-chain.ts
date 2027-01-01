/**
 * CLI: Hash-Kette des Aenderungsprotokolls pruefen (Phase 16a).
 *   npx tsx scripts/verify-chain.ts [--org <id>] [--ruecksicherung]
 * Verglichen wird auch mit den Pruefstaenden im Belegarchiv (ARCHIVE_DIR). Ein neuer Pruefstand entsteht nur, wenn ARCHIVE_DIR
 * gesetzt ist. `--ruecksicherung` prueft eine Sicherung zur Probe: kein neuer Pruefstand, und eine Datenbank, die aelter als der
 * letzte Pruefstand ist, gilt als Hinweis und nicht als Fehler.
 * Ausgabe je Organisation `OK <orgId> <entries>` bzw. `FEHLER <orgId> broken=<id>`; Exit 1 bei Bruch.
 */
import { dbInternal } from "../src/lib/db";
import { verifyOrgChain } from "../src/domain/audit/verify-chain";

async function main() {
  const idx = process.argv.indexOf("--org");
  const restoreTest = process.argv.includes("--ruecksicherung");
  const only = idx >= 0 ? process.argv[idx + 1] : undefined;
  if (idx >= 0 && !only) {
    console.error("--org erwartet eine Organisations-ID");
    process.exitCode = 2;
    return;
  }
  const orgs = await dbInternal.organization.findMany({
    where: only ? { id: only } : undefined,
    select: { id: true },
    orderBy: { id: "asc" },
  });
  if (only && orgs.length === 0) {
    console.error(`FEHLER ${only} unbekannte Organisation`);
    process.exitCode = 2;
    return;
  }
  for (const org of orgs) {
    const r = await verifyOrgChain(org.id, "CLI", dbInternal, { writeAnchor: !restoreTest && Boolean(process.env.ARCHIVE_DIR), notify: !restoreTest });
    if (r.valid) console.log(`OK ${org.id} ${r.entries}`);
    else if (restoreTest && r.reason === "DATABASE_OLDER") {
      console.log(`OK ${org.id} ${r.entries}`);
      console.log(`HINWEIS ${org.id} Die Sicherung ist aelter als der letzte Pruefstand im Belegarchiv (${r.anchor?.at.toISOString()}).`);
    }
    else {
      console.log(`FEHLER ${org.id} broken=${r.brokenEntryId}`);
      if (r.message) console.log(r.message);
      process.exitCode = 1;
    }
  }
}

main()
  .catch((e) => {
    console.error("Kettenpruefung fehlgeschlagen:", e);
    process.exitCode = 1;
  })
  .finally(() => dbInternal.$disconnect());
