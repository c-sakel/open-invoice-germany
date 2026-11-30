/**
 * UUID v4 fuer Idempotenz-Schluessel in Formularen. `crypto.randomUUID()` gibt es im Browser nur im Secure Context
 * (HTTPS oder localhost); selbst gehostete Instanzen per HTTP im LAN liefern dort `undefined`. Dann wird eine
 * RFC-4122-v4-UUID aus `crypto.getRandomValues` gebaut (nie `Math.random()`).
 */
export function newUuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
