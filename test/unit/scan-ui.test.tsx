// @vitest-environment jsdom
/** Beleg-Scanner und Ablage: Ablauf vom Foto bis „Jetzt buchen“, mehrere Seiten, unsicherer Rand, Fehler, Ecken per Tastatur und Finger. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import type { Detection } from "@/lib/scan/detect";
import type { Quad } from "@/lib/scan/geometry";

const refresh = vi.hoisted(() => vi.fn());
const scan = vi.hoisted(() => ({ found: null as unknown, rendered: [] as unknown[][], broken: new Set<string>() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/scan/photo", () => ({
  loadPhoto: async (f: File) => {
    if (scan.broken.has(f.name)) throw new Error("decode");
    const preview = document.createElement("canvas");
    preview.width = 150;
    preview.height = 200;
    return { pixels: { width: 300, height: 400, data: new Uint8ClampedArray(0) }, preview };
  },
  detectInPhoto: async () => scan.found,
  renderPage: async (...a: unknown[]) => (scan.rendered.push(a), { width: 210, height: 297 }),
  encodeJpeg: async () => new Blob(["jpeg"], { type: "image/jpeg" }),
  releaseCanvas: () => {},
}));

const { CameraCapture } = await import("@/components/incoming/CameraCapture");
const { ReceiptUpload } = await import("@/components/bank/ReceiptUpload");
const { IncomingDropzone } = await import("@/components/incoming/IncomingDropzone");
const { CornerEditor } = await import("@/components/incoming/scan/CornerEditor");

const QUAD: Quad = [{ x: 30, y: 40 }, { x: 270, y: 50 }, { x: 260, y: 350 }, { x: 20, y: 360 }];
const FOUND: Detection = { kind: "FOUND", quad: QUAD, confidence: 0.9 };
const jpg = (name: string) => new File(["x"], name, { type: "image/jpeg" });
const reply = (status: number, body: unknown) => ({ status, json: async () => body });
const accepted = (id: string) => reply(201, { result: { id, number: null, supplierName: null, duplicateOfId: null, validationStatus: "NOT_APPLICABLE" } });
const fetchMock = vi.fn();

beforeEach(() => {
  scan.found = FOUND;
  scan.rendered.length = 0;
  scan.broken.clear();
  refresh.mockClear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close() { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); };
});
afterEach(cleanup);

const shoot = (...names: string[]) => fireEvent.change(screen.getByLabelText(names.length > 1 ? "Vorhandene Fotos wählen" : "Foto aufnehmen"), { target: { files: names.map(jpg) } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const ready = (name: string | RegExp) => waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(false));

describe("Scanner", () => {
  it("nutzt die Kamera-App (kein getUserMedia, keine Berechtigung)", () => {
    render(<CameraCapture />);
    const input = screen.getByLabelText("Foto aufnehmen");
    expect(input.getAttribute("capture")).toBe("environment");
    expect(input.getAttribute("accept")).toBe("image/jpeg,image/png");
    const click = vi.spyOn(HTMLInputElement.prototype, "click");
    press("Beleg scannen");
    expect(click).toHaveBeenCalledTimes(1);
    click.mockRestore();
  });

  it("Foto, erkannter Rand, senden, dann „Jetzt buchen“ oder den naechsten scannen", async () => {
    fetchMock.mockResolvedValueOnce(accepted("b1")).mockResolvedValueOnce(accepted("b2"));
    render(<CameraCapture booking />);
    shoot("a.jpg");
    await screen.findByText(/Rand erkannt/);
    await ready("Zuschnitt passt");
    press("Zuschnitt passt");
    await ready("Fertig, senden");
    expect(scan.rendered[0]!.slice(1)).toEqual([QUAD, 0, "color"]);
    // A4-Format: als Rechnung vorbelegt, Auswahl eingeklappt.
    expect(screen.getByLabelText<HTMLSelectElement>("Belegtyp").value).toBe("INVOICE");
    expect(screen.getByLabelText("Belegtyp").closest("details")!.open).toBe(false);
    press("Fertig, senden");
    const go = await screen.findByRole("link", { name: "Jetzt buchen" });
    expect(go.getAttribute("href")).toBe("/eingang/b1");
    expect(screen.getByText(/Der Scan ist eine Kopie/)).toBeTruthy();
    expect(refresh).toHaveBeenCalledTimes(1);
    const body = fetchMock.mock.calls[0]![1].body as FormData;
    expect(body.getAll("page").length).toBe(1);
    expect(body.get("docType")).toBe("INVOICE");

    // Zweiter Beleg in derselben Sitzung: beide der Reihe nach buchen, der aelteste zuerst.
    shoot("b.jpg");
    await ready("Zuschnitt passt");
    press("Zuschnitt passt");
    await ready("Fertig, senden");
    press("Fertig, senden");
    expect((await screen.findByRole("link", { name: "2 Belege jetzt buchen" })).getAttribute("href")).toBe("/eingang/b1?reihe=1");
  });

  it("ohne Buchhaltung: „Beleg öffnen“ statt Buchen", async () => {
    fetchMock.mockResolvedValueOnce(accepted("b1"));
    render(<CameraCapture />);
    shoot("a.jpg");
    await ready("Zuschnitt passt");
    press("Zuschnitt passt");
    await ready("Fertig, senden");
    press("Fertig, senden");
    expect((await screen.findByRole("link", { name: "Beleg öffnen" })).getAttribute("href")).toBe("/eingang/b1");
  });

  it.each<[Detection, RegExp]>([
    [{ kind: "NONE" }, /Kein sicherer Rand erkannt. Es gilt das ganze Foto/],
    [{ kind: "CUT" }, /ragt aus dem Foto/],
  ])("unsicher (%o): ganzes Foto als Vorgabe, und das steht da", async (found, text) => {
    scan.found = found;
    render(<CameraCapture />);
    shoot("a.jpg");
    await screen.findByText(text);
    expect(screen.getByRole("button", { name: "Neu fotografieren" })).toBeTruthy();
    await ready("Zuschnitt passt");
    press("Zuschnitt passt");
    await ready("Fertig, senden");
    expect(scan.rendered[0]![1]).toEqual([{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 400 }, { x: 0, y: 400 }]);
  });

  it("mehrere Fotos nacheinander, nicht lesbares wird gemeldet, Reihenfolge, Filter und Drehen", async () => {
    scan.broken.add("kaputt.heic");
    fetchMock.mockResolvedValueOnce(accepted("b1"));
    render(<CameraCapture />);
    shoot("1.jpg", "kaputt.heic", "2.jpg");
    await screen.findByRole("heading", { name: "Zuschnitt, Seite 1 von 3" });
    await ready("Zuschnitt passt");
    press("Zuschnitt passt");
    await screen.findByText(/kaputt.heic: Dieses Bild lässt sich nicht öffnen/);
    await screen.findByRole("heading", { name: "Zuschnitt, Seite 2" });
    await ready("Zuschnitt passt");
    press("Zuschnitt passt");
    await screen.findByRole("heading", { name: "Beleg prüfen (2 Seiten)" });
    await ready("Drehen");
    press("Drehen");
    await waitFor(() => expect(scan.rendered.at(-1)!.slice(2)).toEqual([1, "color"]));
    await ready("Drehen");
    fireEvent.click(screen.getByLabelText("Schwarz-Weiß"));
    await waitFor(() => expect(scan.rendered.at(-1)!.slice(2)).toEqual([1, "bw"]));
    await ready("← Seite nach vorn");
    press("← Seite nach vorn");
    expect(screen.getByRole("button", { name: "Seite 1 ansehen" }).getAttribute("aria-current")).toBe("true");
    press("Entfernen");
    await screen.findByRole("heading", { name: "Beleg prüfen" });
    press("Fertig, senden");
    await screen.findByRole("link", { name: "Beleg öffnen" });
    expect((fetchMock.mock.calls[0]![1].body as FormData).getAll("page").length).toBe(1);
  });

  it("Ablehnung und Netzfehler: Seiten bleiben, erneutes Senden moeglich", async () => {
    fetchMock.mockResolvedValueOnce(reply(413, { error: "Aufnahme zu groß (höchstens 15 MB)." })).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(reply(409, { code: "ALREADY_RECEIVED", incomingInvoiceId: "alt" }));
    render(<CameraCapture booking />);
    shoot("a.jpg");
    await ready("Zuschnitt passt");
    press("Zuschnitt passt");
    await ready("Fertig, senden");
    press("Fertig, senden");
    await screen.findByText(/Aufnahme zu groß/);
    await ready("Fertig, senden");
    press("Fertig, senden");
    await screen.findByText(/konnte nicht gesendet werden/);
    await ready("Fertig, senden");
    press("Fertig, senden");
    await screen.findByText(/schon vorhanden/);
    expect(screen.getByRole("link", { name: "Beleg öffnen" }).getAttribute("href")).toBe("/eingang/alt");
    expect(screen.queryByRole("link", { name: /buchen/ })).toBeNull();
  });

  it("Schliessen fragt nach, solange etwas nicht gesendet ist, und verwirft dann alles", async () => {
    const { container } = render(<CameraCapture />);
    shoot("a.jpg");
    await ready("Zuschnitt passt");
    press("Schließen");
    expect(container.querySelector("dialog")!.open).toBe(true);
    const ask = screen.getByText("Scan verwerfen?").closest("dialog")!;
    fireEvent.click(within(ask).getByRole("button", { name: "Verwerfen" }));
    expect(container.querySelector("dialog")!.open).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("/eingang?scan=1 oeffnet den Scanner einmal und raeumt die Adresse auf", () => {
    window.history.replaceState(null, "", "/eingang?scan=1");
    const { container } = render(<CameraCapture autoOpen />);
    expect(container.querySelector("dialog")!.open).toBe(true);
    expect(screen.getByRole("button", { name: "Foto aufnehmen" })).toBeTruthy();
    expect(window.location.search).toBe("");
  });
});

describe("Scanner an der Zahlung", () => {
  it("scannen, senden, schliessen und den Beleg an die Zahlung melden; Geldeingang als Gutschrift", async () => {
    fetchMock.mockResolvedValueOnce(accepted("b1")).mockResolvedValueOnce(reply(409, { code: "ALREADY_RECEIVED", incomingInvoiceId: "alt" }));
    const seen = vi.fn();
    const { container } = render(<ReceiptUpload creditNote onUploaded={seen} />);
    // Nur am Handy; am Rechner bleibt das Hochladen.
    expect(screen.getByRole("button", { name: "Beleg scannen" }).className).toContain("sm:hidden");
    for (const id of ["b1", "alt"]) {
      shoot("a.jpg");
      await ready("Zuschnitt passt");
      press("Zuschnitt passt");
      await ready("Fertig, senden");
      press("Fertig, senden");
      await waitFor(() => expect(seen).toHaveBeenLastCalledWith(id));
      await waitFor(() => expect(screen.getByRole("button", { name: "Beleg scannen" })).toBeTruthy());
      expect(container.querySelector("dialog")!.open).toBe(false);
    }
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/incoming-invoices/capture");
    expect((fetchMock.mock.calls[0]![1].body as FormData).get("docType")).toBe("CREDIT_NOTE");
  });

  it("scheitert das Verknüpfen, steht es da und der Beleg gilt als gespeichert", async () => {
    fetchMock.mockResolvedValueOnce(accepted("b1"));
    render(<ReceiptUpload onUploaded={() => Promise.reject(new Error("offline"))} />);
    shoot("a.jpg");
    await ready("Zuschnitt passt");
    press("Zuschnitt passt");
    await ready("Fertig, senden");
    press("Fertig, senden");
    await screen.findByText(/gespeichert, aber noch nicht verknüpft/);
  });
});

describe("Ecken ziehen", () => {
  function Harness({ onChange }: { onChange: (q: Quad) => void }) {
    const [quad, setQuad] = useState(QUAD);
    const [preview] = useState(() => document.createElement("canvas"));
    return <CornerEditor preview={preview} width={300} height={400} quad={quad} onChange={(q) => { setQuad(q); onChange(q); }} />;
  }

  it("Pfeiltasten verschieben, Umschalttaste in groesseren Schritten, nie ueber den Bildrand", () => {
    const seen = vi.fn();
    render(<Harness onChange={seen} />);
    const corner = screen.getByRole("button", { name: "Ecke oben links" });
    fireEvent.keyDown(corner, { key: "ArrowRight" });
    expect(seen.mock.lastCall![0][0]).toEqual({ x: 31, y: 40 });
    fireEvent.keyDown(corner, { key: "ArrowUp", shiftKey: true });
    expect(seen.mock.lastCall![0][0]).toEqual({ x: 31, y: 32 });
    for (let i = 0; i < 10; i++) fireEvent.keyDown(corner, { key: "ArrowUp", shiftKey: true });
    expect(seen.mock.lastCall![0][0]).toEqual({ x: 31, y: 0 });
    expect(seen.mock.lastCall![0].slice(1)).toEqual(QUAD.slice(1));
  });

  it("mit dem Finger: Griff behaelt seinen Abstand, Lupe nur waehrend des Ziehens", () => {
    const seen = vi.fn();
    render(<Harness onChange={seen} />);
    const corner = screen.getByRole("button", { name: "Ecke unten rechts" });
    corner.parentElement!.getBoundingClientRect = () => ({ left: 0, top: 0, width: 150, height: 200 }) as DOMRect;
    corner.setPointerCapture = () => {};
    corner.hasPointerCapture = () => true;
    fireEvent.pointerDown(corner, { button: 0, pointerId: 1, clientX: 134, clientY: 180 });
    expect(screen.getByTestId("lupe")).toBeTruthy();
    fireEvent.pointerMove(corner, { pointerId: 1, clientX: 139, clientY: 170 });
    expect(seen.mock.lastCall![0][2]).toEqual({ x: 270, y: 330 });
    fireEvent.pointerUp(corner, { pointerId: 1 });
    expect(screen.queryByTestId("lupe")).toBeNull();
  });
});

describe("Ablage", () => {
  const drop = (...names: string[]) => fireEvent.change(screen.getByLabelText("Dateien auswählen"), { target: { files: names.map((n) => new File(["x"], n)) } });

  it("mehrere Dateien: „N Belege jetzt buchen“ beginnt beim ersten angenommenen; Dubletten und Abgelehnte zaehlen nicht", async () => {
    fetchMock
      .mockResolvedValueOnce(reply(422, { error: "ZIP wird nicht angenommen." }))
      .mockResolvedValueOnce(accepted("x1"))
      .mockResolvedValueOnce(reply(201, { result: { id: "x2", duplicateOfId: "x0" } }))
      .mockResolvedValueOnce(accepted("x3"));
    render(<IncomingDropzone booking />);
    drop("a.zip", "b.pdf", "c.pdf", "d.pdf");
    expect((await screen.findByRole("link", { name: "2 Belege jetzt buchen" })).getAttribute("href")).toBe("/eingang/x1?reihe=1");
    expect(screen.getByText(/ZIP wird nicht angenommen/)).toBeTruthy();
  });

  it("ohne Buchhaltung kein Buchen-Knopf", async () => {
    fetchMock.mockResolvedValueOnce(accepted("x1"));
    render(<IncomingDropzone />);
    drop("b.pdf");
    await screen.findByRole("link", { name: "Öffnen" });
    expect(screen.queryByRole("link", { name: /buchen/ })).toBeNull();
  });
});
