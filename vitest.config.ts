import { configDefaults, defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";

export default defineConfig({
  test: {
    // CI-Runner sind deutlich langsamer als lokale Laeufe (Timeouts bei 5 s in
    // api-log-retention und scheduler-routes) — 20 s je Test, 30 s je Hook.
    testTimeout: 20_000,
    hookTimeout: 30_000,
    environment: "node",
    globalSetup: ["./test/global-setup.ts"],
    // Phase 17c: Transaktions-Guard (globaler Client in $transaction -> Fehler).
    setupFiles: ["./test/helpers/tx-guard-setup.ts"],
    env: {
      // Separate Test-DB (löst relativ zum Schema-Verzeichnis auf -> prisma/test.db)
      DATABASE_URL: "file:./test.db",
      // Phase 16a: Belegarchiv der Tests nie unter ./data/archive ablegen.
      // Phase 16b: Wechselkurs-Abruf (EZB) nie aus der Testsuite heraus ins Netz.
      FX_AUTO_FETCH: "0",
      // Regel-Laeufe nach Zahlungseingang fuehren Tests explizit aus, nie automatisch nach dem Commit.
      PAYMENT_RULES_AFTER_COMMIT: "0",
      // Anbieter-APIs fuer Online-Zahlung nie aus der Testsuite heraus ins Netz (Transport ist injizierbar).
      PAYMENT_NETWORK: "0",
      // Eingangsrechnungen: keine automatische Pruefung nach der Annahme (Tests rufen sie explizit auf).
      INCOMING_VALIDATION_AFTER_RECEIVE: "0",
      // Auslesen nach der Annahme nur in den Tests, die es ausdruecklich pruefen.
      INCOMING_EXTRACTION_AFTER_RECEIVE: "0",
      ARCHIVE_DIR: path.join(os.tmpdir(), "oig-test-archive"),
    },
    // SQLite verträgt keine parallelen Writer -> Test-Files seriell
    fileParallelism: false,
    // Agent-Worktrees im lokalen Werkzeugordner sind vollstaendige Repo-Kopien — nie mitlaufen lassen.
    exclude: [...configDefaults.exclude, ".claude/**"],
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
