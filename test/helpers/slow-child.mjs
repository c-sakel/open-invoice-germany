// Test-Kindprozess: meldet Start- und Endzeit (Serialitaets-Test), braucht etwa 300 ms.
const start = Date.now();
for await (const _ of process.stdin) void _;
await new Promise((r) => setTimeout(r, 300));
const line = `RUN ${start} ${Date.now()}`.padEnd(60, ".");
process.stdout.write(JSON.stringify({ ok: true, value: { pages: [[line]], chars: line.length, truncated: false } }), () => process.exit(0));
