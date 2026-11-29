// Test-Kindprozess, der staendig ArrayBuffer-Speicher belegt (ausserhalb des V8-Heaps, beschrieben -> im RSS) und nie antwortet.
const keep = [];
setInterval(() => {
  const b = new Uint8Array(8 * 1024 * 1024);
  b.fill(1);
  keep.push(b);
}, 10);
