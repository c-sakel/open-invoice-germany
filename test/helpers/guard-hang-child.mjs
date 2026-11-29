// Test-Kindprozess: startet den Selbstwaechter mit den Grenzen aus argv[2] und haengt dann (Frist-Test).
import { startGuard } from "../../src/workers/child-guard.mjs";
const p = JSON.parse(process.argv[2]);
await startGuard(p.guardMaxRssMb, p.guardDeadlineMs);
setInterval(() => undefined, 1000);
