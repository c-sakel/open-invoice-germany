// Test-Kindprozess: prueft, was das Berechtigungsmodell zulaesst (Datei ausserhalb lesen, Prozess starten, schreiben).
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
for await (const _ of process.stdin) void _;
const tryIt = (fn) => {
  try {
    fn();
    return "ERLAUBT";
  } catch (e) {
    return e && e.code === "ERR_ACCESS_DENIED" ? "GESPERRT" : `FEHLER:${e && e.code}`;
  }
};
const line = [
  `lesen=${tryIt(() => readFileSync("/etc/hosts"))}`,
  `paket=${tryIt(() => readFileSync(new URL("../../package.json", import.meta.url)))}`,
  `prozess=${tryIt(() => execFileSync("/bin/echo", ["x"]))}`,
  `schreiben=${tryIt(() => writeFileSync(new URL("./perm-probe.tmp", import.meta.url), "x"))}`,
].join(" ").padEnd(60, ".");
process.stdout.write(JSON.stringify({ ok: true, value: { pages: [[line]], chars: line.length, truncated: false } }), () => process.exit(0));
