/**
 * Live-Vorschau des Beleg-Editors, der Teil ohne React: Anfrage aus dem Entwurf bauen (mit Platzhaltern fuer das, was
 * noch fehlt) und Anfragen entprellen. Die Route `POST /api/pdf/preview` speichert nichts.
 */
import { toDeliveryNotePayload, toDocumentPayload, toInvoicePayload, type DraftLine, type DraftState } from "./draft";
import { milliOrZero, permilleOrZero } from "./parse";
import type { LayoutId } from "@/lib/pdf/layouts/ids";

export const PREVIEW_URL = "/api/pdf/preview";
/** Pause nach der letzten Eingabe, bevor neu gezeichnet wird. */
export const PREVIEW_DELAY_MS = 600;

const PLACEHOLDER: Record<DraftLine["lineType"], string> = {
  ITEM: "Beschreibung der Position",
  HEADING: "Überschrift",
  TEXT: "Text",
  SUBTOTAL: "Zwischensumme",
};

const isBlank = (l: DraftLine) =>
  l.lineType === "ITEM" && !l.description.trim() && !l.descriptionLong.trim() && !l.articleNumber.trim() && (l.price.trim() === "" || l.price.trim() === "0");

/** Zeilen fuer die Vorschau: leere Zeilen am Rand fallen weg, Fehlendes bekommt einen Platzhalter. */
function previewLines(d: DraftState): DraftLine[] {
  const usable = d.mode === "DELIVERY_NOTE" ? d.lines.filter((l) => l.lineType === "ITEM") : d.lines;
  const filled = usable.filter((l) => !isBlank(l));
  const lines = filled.length > 0 ? filled : usable.slice(0, 1);
  return lines.map((l) => {
    const quantity = milliOrZero(l.quantity);
    const badQuantity = l.lineType === "ITEM" && (quantity === 0 || (d.mode === "DELIVERY_NOTE" && quantity < 0));
    const periodOk = Boolean(l.servicePeriodStart && l.servicePeriodEnd && l.servicePeriodStart <= l.servicePeriodEnd);
    return {
      ...l,
      description: l.description.trim() ? l.description : PLACEHOLDER[l.lineType],
      quantity: badQuantity ? "1" : l.quantity,
      servicePeriodStart: periodOk ? l.servicePeriodStart : undefined,
      servicePeriodEnd: periodOk ? l.servicePeriodEnd : undefined,
    };
  });
}

/** Unfertige Skonto-Angaben zeigt die Vorschau noch nicht (beim Speichern werden sie gemeldet). */
function previewSkonto(d: DraftState): Pick<DraftState, "skonto1Percent" | "skonto1Days" | "skonto2Percent" | "skonto2Days"> {
  const days = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s) : 0);
  const ok1 = permilleOrZero(d.skonto1Percent) > 0 && days(d.skonto1Days) > 0;
  const ok2 =
    ok1 &&
    permilleOrZero(d.skonto2Percent) > 0 &&
    days(d.skonto2Days) > days(d.skonto1Days) &&
    permilleOrZero(d.skonto2Percent) < permilleOrZero(d.skonto1Percent);
  return {
    skonto1Percent: ok1 ? d.skonto1Percent : "",
    skonto1Days: ok1 ? d.skonto1Days : "",
    skonto2Percent: ok2 ? d.skonto2Percent : "",
    skonto2Days: ok2 ? d.skonto2Days : "",
  };
}

export interface PreviewRequest {
  kind: DraftState["mode"];
  payload: Record<string, unknown>;
  layoutId?: LayoutId;
  draftId?: string;
}

/**
 * Anfrage der Vorschau. Immer in der Form der Neuanlage (leer = nicht gesendet); `draftId` sagt dem Server, dass ein
 * bestehender Entwurf bearbeitet wird und leere Felder leer bleiben. Die interne Notiz verlaesst den Browser dafuer nie.
 */
export function buildPreviewRequest(d: DraftState, layoutId?: LayoutId): PreviewRequest {
  const fxOk = /^\d{1,4}([.,]\d{1,6})?$/.test(d.fxOverride.trim());
  // Bestehender Entwurf: das vorgeschlagene Zahlungsziel ist gespeichert und gehoert mit in die Anfrage.
  const dueDateTouched = d.dueDateTouched || Boolean(d.id);
  const shown: DraftState = { ...d, ...previewSkonto(d), dueDateTouched, fxOverride: fxOk && d.currency ? d.fxOverride : "", lines: previewLines(d) };
  if (shown.lines.length === 0) {
    return buildPreviewRequest({ ...d, lines: [{ key: "leer", lineType: "ITEM", description: "", descriptionLong: "", articleNumber: "", quantity: "1", unit: "C62", price: "0", taxRate: 0, discountPercent: "", discountAmount: "" }] }, layoutId);
  }
  const { internalNotes: _internal, ...payload } =
    d.mode === "INVOICE" ? toInvoicePayload(shown, false) : d.mode === "DOCUMENT" ? toDocumentPayload(shown, false) : toDeliveryNotePayload(shown);
  void _internal;
  return { kind: d.mode, payload, layoutId, draftId: d.id };
}

export interface PreviewState<T> {
  /** Letztes fertiges Ergebnis; bleibt stehen, waehrend neu gerechnet wird und nach einem Fehler. */
  value: T | null;
  loading: boolean;
  error: string | null;
}

export interface PreviewLoader {
  /** Neuen Stand anfordern; derselbe Stand loest keine zweite Anfrage aus. */
  request(body: string): void;
  /** Letzten Stand sofort noch einmal laden. */
  retry(): void;
  /** Laufendes abbrechen (Vorschau nicht sichtbar); das letzte Ergebnis bleibt. */
  pause(): void;
  dispose(): void;
}

/**
 * Entprellt Anfragen und laesst nur die neueste gelten: Eine neue Eingabe bricht die laufende Anfrage ab, eine spaete
 * Antwort auf einen alten Stand wird verworfen. `release` gibt ein ersetztes oder verworfenes Ergebnis frei.
 */
export function createPreviewLoader<T>(opts: {
  load: (body: string, signal: AbortSignal) => Promise<T>;
  onState: (state: PreviewState<T>) => void;
  release?: (value: T) => void;
  delayMs?: number;
}): PreviewLoader {
  const delay = opts.delayMs ?? PREVIEW_DELAY_MS;
  let state: PreviewState<T> = { value: null, loading: false, error: null };
  let wanted: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: AbortController | null = null;
  let disposed = false;

  const set = (patch: Partial<PreviewState<T>>) => {
    state = { ...state, ...patch };
    if (!disposed) opts.onState(state);
  };
  const stop = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    running?.abort();
    running = null;
  };
  async function run(body: string) {
    timer = null;
    const controller = new AbortController();
    running = controller;
    try {
      const value = await opts.load(body, controller.signal);
      if (running !== controller) {
        opts.release?.(value);
        return;
      }
      running = null;
      const old = state.value;
      set({ value, loading: false, error: null });
      if (old !== null) opts.release?.(old);
    } catch (e) {
      if (running !== controller) return;
      running = null;
      set({ loading: false, error: e instanceof PreviewError ? e.message : "Die Vorschau konnte nicht geladen werden." });
    }
  }
  function schedule(body: string, ms: number) {
    stop();
    wanted = body;
    set({ loading: true });
    timer = setTimeout(() => void run(body), ms);
  }

  return {
    request(body) {
      if (disposed || body === wanted) return;
      // Der erste Stand kommt ohne Wartezeit.
      schedule(body, wanted === null ? 0 : delay);
    },
    retry() {
      if (!disposed && wanted !== null) schedule(wanted, 0);
    },
    pause() {
      if (timer === null && running === null) return;
      stop();
      wanted = null;
      set({ loading: false });
    },
    dispose() {
      disposed = true;
      stop();
      if (state.value !== null) opts.release?.(state.value);
      state = { value: null, loading: false, error: null };
    },
  };
}

/** Fehler mit einem Text, der so in der Vorschau stehen darf. */
export class PreviewError extends Error {}
