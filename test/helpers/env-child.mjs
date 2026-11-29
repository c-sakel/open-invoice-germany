// Test-Kindprozess: meldet Umgebungsschluessel und Node-Flags als "Textzeile" (Format wie das PDF-Text-Skript).
for await (const _ of process.stdin) void _;
const line = `ENV=${Object.keys(process.env).join(",")};FLAGS=${process.execArgv.join(" ")};`.padEnd(60, ".");
process.stdout.write(JSON.stringify({ ok: true, value: { pages: [[line]], chars: line.length, truncated: false } }), () => process.exit(0));
