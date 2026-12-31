import type { rereadState } from "@/domain/incoming/extract/reread";
import { REREAD_BATCH } from "@/domain/incoming/limits";
import { AutoRefresh } from "./AutoRefresh";
import { RereadButton } from "./RereadButton";

/** Knopf „N Belege ohne Betrag neu auslesen“; ohne solche Belege erscheint nichts. */
export function RereadIncoming({ state: { open, unreadable, running } }: { state: Awaited<ReturnType<typeof rereadState>> }) {
  if (running) {
    return (
      <p role="status" className="text-sm text-ink-soft">
        Belege werden gelesen: {running.done} von {running.total}. Du kannst weiterarbeiten.
        <AutoRefresh key={running.done} active />
      </p>
    );
  }
  if (open > 0) return <RereadButton count={open} batch={REREAD_BATCH} />;
  if (unreadable === 0) return null;
  return (
    <p className="text-sm text-ink-muted">
      {unreadable === 1 ? "Bei 1 Beleg" : `Bei ${unreadable} Belegen`} war kein Betrag zu finden. Öffne den Beleg und trag ihn selbst ein.
    </p>
  );
}
