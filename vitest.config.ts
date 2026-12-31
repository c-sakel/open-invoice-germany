import { configDefaults, defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { TEST_WORKERS } from "./test/test-db";

// --max-old-space-size gilt prozessweit und hebelt die Heap-Grenze der Worker-Threads aus (src/lib/worker/isolated.ts);
// steht die Option in der Umgebung, liefe der Test der Speichergrenze in die Zeitgrenze. CI setzt sie nicht.
if (process.env.NODE_OPTIONS) {
  process.env.NODE_OPTIONS = process.env.NODE_OPTIONS.replace(/--max[-_]old[-_]space[-_]size=\S+/g, "").trim();
}

export default defineConfig({
  test: {
    // CI-Runner sind deutlich langsamer als lokale Laeufe (Timeouts bei 5 s in
    // api-log-retention und scheduler-routes) — 20 s je Test, 30 s je Hook.
    testTimeout: 20_000,
    hookTimeout: 30_000,
    environment: "node",
    globalSetup: ["./test/global-setup.ts"],
    // worker-db-setup zuerst: eigene Datenbank je Prozess, bevor ein Modul den Client anlegt.
    // Phase 17c: Transaktions-Guard (globaler Client in $transaction -> Fehler).
    setupFiles: ["./test/helpers/worker-db-setup.ts", "./test/helpers/tx-guard-setup.ts"],
    env: {
      // Vorlage (prisma/test.db); worker-db-setup legt je Testdatei eine frische Kopie an.
      DATABASE_URL: "file:./test.db",
      // Phase 16a: Belegarchiv der Tests nie unter ./data/archive ablegen.
      // Phase 16b: Wechselkurs-Abruf (EZB) nie aus der Testsuite heraus ins Netz.
      FX_AUTO_FETCH: "0",
      // Regel-Laeufe nach Zahlungseingang fuehren Tests explizit aus, nie automatisch nach dem Commit.
      PAYMENT_RULES_AFTER_COMMIT: "0",
      // Update-Pruefung (GitHub) nie nebenbei aus Scheduler-Tests; der eigene Test uebergibt seine Umgebung.
      UPDATE_CHECK: "off",
      // Anbieter-APIs fuer Online-Zahlung nie aus der Testsuite heraus ins Netz (Transport ist injizierbar).
      PAYMENT_NETWORK: "0",
      // Eingangsrechnungen: keine automatische Pruefung nach der Annahme (Tests rufen sie explizit auf).
      INCOMING_VALIDATION_AFTER_RECEIVE: "0",
      // Auslesen nach der Annahme nur in den Tests, die es ausdruecklich pruefen.
      INCOMING_EXTRACTION_AFTER_RECEIVE: "0",
      // Texterkennung nur in den Tests, die sie ausdruecklich einschalten (sonst haengt das Ergebnis am installierten Programm).
      RECEIPT_OCR: "off",
      ARCHIVE_DIR: path.join(os.tmpdir(), "oig-test-archive"),
    },
    // SQLite verträgt keine parallelen Writer: jeder Prozess hat seine eigene Datei, die Testdateien
    // eines Prozesses laufen nacheinander. TEST_WORKERS=1 stellt den seriellen Lauf her.
    maxWorkers: TEST_WORKERS,
    // Agent-Worktrees im lokalen Werkzeugordner sind vollstaendige Repo-Kopien — nie mitlaufen lassen.
    exclude: [...configDefaults.exclude, ".claude/**"],
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
