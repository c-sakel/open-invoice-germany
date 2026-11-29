/**
 * Warteschlange fuer Worker-Auftraege der Belegauslesung: einer nach dem anderen je Schluessel, hoechstens
 * `MAX_PDF_QUEUE` wartende. Der Zustand haengt an `globalThis` (Symbol.for): Next.js bundelt REST,
 * Upload-Route und MCP getrennt, sonst haette jedes Bundle eine eigene Kette.
 */
import { MAX_PDF_QUEUE } from "../limits";

interface QueueState {
  tail: Promise<unknown>;
  waiting: number;
}
type WithQueues = { [key: symbol]: QueueState | undefined };

function stateFor(key: symbol): QueueState {
  const g = globalThis as WithQueues;
  g[key] ??= { tail: Promise.resolve(), waiting: 0 };
  return g[key];
}

/** Fuehrt `fn` seriell aus; `null` wenn die Warteschlange voll ist (BUSY). */
export async function runQueued<T>(key: symbol, fn: () => Promise<T>): Promise<T | null> {
  const st = stateFor(key);
  if (st.waiting >= MAX_PDF_QUEUE) return null;
  st.waiting++;
  try {
    const next = st.tail.then(fn, fn);
    st.tail = next.catch(() => undefined);
    return await next;
  } finally {
    st.waiting--;
  }
}
