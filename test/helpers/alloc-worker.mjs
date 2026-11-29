// Test-Worker, der staendig grosse ArrayBuffer anlegt (ausserhalb des V8-Heaps) und nie antwortet.
const keep = [];
setInterval(() => {
  const b = new Uint8Array(32 * 1024 * 1024);
  b.fill(1);
  keep.push(b);
}, 5);
