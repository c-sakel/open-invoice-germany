import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyDraft, type DraftState } from "@/lib/editor/draft";
import { buildPreviewRequest, createPreviewLoader, PREVIEW_DELAY_MS, PreviewError, type PreviewState } from "@/lib/editor/preview";
import { createInvoiceSchema } from "@/schemas";

const invoice = (over: Partial<DraftState> = {}): DraftState => ({ ...emptyDraft("INVOICE"), ...over });
type Lines = { description: string; quantityMilli: number }[];

describe("Anfrage der Live-Vorschau", () => {
  it("ein leerer Entwurf ergibt eine gültige Anfrage mit Platzhalter", () => {
    const { payload } = buildPreviewRequest(invoice());
    expect((payload.lines as Lines).map((l) => l.description)).toEqual(["Beschreibung der Position"]);
    expect(createInvoiceSchema.safeParse({ ...payload, customerId: "k1" }).success).toBe(true);
  });

  it("leere Zeilen und unfertige Angaben fallen weg, die interne Notiz bleibt im Browser", () => {
    const base = invoice();
    const line = base.lines[0]!;
    const d = invoice({
      lines: [{ ...line, description: "Beratung", price: "95", quantity: "" }, { ...line, key: "b" }],
      skonto1Percent: "2",
      internalNotes: "geheim",
    });
    const request = buildPreviewRequest(d);
    expect(request.payload.lines as Lines).toMatchObject([{ description: "Beratung", quantityMilli: 1000 }]);
    expect(request.payload.skonto1Permille).toBeUndefined();
    expect(JSON.stringify(request)).not.toContain("geheim");
  });

  it("ein gespeicherter Entwurf schickt seine Id und das Zahlungsziel mit, auch wenn es nur vorgeschlagen war", () => {
    expect(buildPreviewRequest(invoice({ dueDate: "2027-01-14" })).payload.dueDate).toBeUndefined();
    const saved = buildPreviewRequest(invoice({ id: "r1", dueDate: "2027-01-14" }));
    expect(saved.draftId).toBe("r1");
    expect(saved.payload.dueDate).toBe("2027-01-14");
  });
});

describe("Laden der Live-Vorschau", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function setup() {
    const pending = new Map<string, { resolve: (v: string) => void; reject: (e: unknown) => void; signal: AbortSignal }>();
    const load = vi.fn((body: string, signal: AbortSignal) => new Promise<string>((resolve, reject) => pending.set(body, { resolve, reject, signal })));
    const release = vi.fn();
    let state: PreviewState<string> = { value: null, loading: false, error: null };
    const loader = createPreviewLoader<string>({ load, release, onState: (s) => (state = s) });
    const settle = async (fn: () => void) => {
      fn();
      await vi.advanceTimersByTimeAsync(0);
    };
    return { pending, load, release, loader, settle, state: () => state };
  }

  it("der erste Stand kommt sofort, danach erst nach der Eingabepause und nur der letzte", async () => {
    const t = setup();
    t.loader.request("a");
    await vi.advanceTimersByTimeAsync(0);
    expect(t.load).toHaveBeenCalledTimes(1);
    await t.settle(() => t.pending.get("a")!.resolve("A"));
    t.loader.request("b");
    await vi.advanceTimersByTimeAsync(PREVIEW_DELAY_MS - 1);
    t.loader.request("c");
    await vi.advanceTimersByTimeAsync(PREVIEW_DELAY_MS - 1);
    expect(t.load).toHaveBeenCalledTimes(1);
    expect(t.state()).toEqual({ value: "A", loading: true, error: null });
    await vi.advanceTimersByTimeAsync(1);
    expect(t.load.mock.calls.map((c) => c[0])).toEqual(["a", "c"]);
    t.loader.request("c");
    await vi.advanceTimersByTimeAsync(PREVIEW_DELAY_MS);
    expect(t.load).toHaveBeenCalledTimes(2);
  });

  it("eine späte alte Antwort wird verworfen und freigegeben", async () => {
    const t = setup();
    t.loader.request("a");
    await vi.advanceTimersByTimeAsync(0);
    t.loader.request("b");
    expect(t.pending.get("a")!.signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(PREVIEW_DELAY_MS);
    await t.settle(() => t.pending.get("b")!.resolve("B"));
    await t.settle(() => t.pending.get("a")!.resolve("A"));
    expect(t.state().value).toBe("B");
    expect(t.release.mock.calls).toEqual([["A"]]);
  });

  it("nach einem Fehler bleibt die letzte Vorschau stehen, „Neu laden“ holt denselben Stand", async () => {
    const t = setup();
    t.loader.request("a");
    await vi.advanceTimersByTimeAsync(0);
    await t.settle(() => t.pending.get("a")!.resolve("A"));
    t.loader.request("b");
    await vi.advanceTimersByTimeAsync(PREVIEW_DELAY_MS);
    await t.settle(() => t.pending.get("b")!.reject(new PreviewError("Zu groß.")));
    expect(t.state()).toEqual({ value: "A", loading: false, error: "Zu groß." });
    t.loader.retry();
    await vi.advanceTimersByTimeAsync(0);
    await t.settle(() => t.pending.get("b")!.resolve("B"));
    expect(t.state()).toEqual({ value: "B", loading: false, error: null });
    expect(t.release).toHaveBeenCalledWith("A");
  });

  it("beim Beenden wird abgebrochen und alles freigegeben", async () => {
    const t = setup();
    t.loader.request("a");
    await vi.advanceTimersByTimeAsync(0);
    await t.settle(() => t.pending.get("a")!.resolve("A"));
    t.loader.request("b");
    t.loader.dispose();
    await vi.advanceTimersByTimeAsync(PREVIEW_DELAY_MS);
    expect(t.load).toHaveBeenCalledTimes(1);
    expect(t.release).toHaveBeenCalledWith("A");
  });
});
