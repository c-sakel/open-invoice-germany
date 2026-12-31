// @vitest-environment jsdom
/** Belegbild: am Rechner der Betrachter des Browsers, am Handy Seiten als Bild; Antippen vergrößert; Rückfall mit Hinweis. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const pdf = vi.hoisted(() => ({ run: null as null | ((onPage: (b: Blob) => void, signal: AbortSignal) => Promise<number>) }));
vi.mock("@/components/incoming/pdf-pages", async (original) => ({
  ...(await original<typeof import("@/components/incoming/pdf-pages")>()),
  renderPdfPages: (_url: string, signal: AbortSignal, onPage: (b: Blob) => void) => pdf.run!(onPage, signal),
}));
const { IncomingDocument } = await import("@/components/incoming/IncomingDocument");
const { pageScale } = await import("@/components/incoming/pdf-pages");
const { GET } = await import("@/app/api/pdf-assets/[version]/[file]/route");

const media = (phone: boolean) => {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
};
const revoked: string[] = [];
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  Element.prototype.scrollTo = () => {};
  let n = 0;
  URL.createObjectURL = () => `blob:seite-${(n += 1)}`;
  URL.revokeObjectURL = (u) => void revoked.push(u);
});
beforeEach(() => void (revoked.length = 0));
afterEach(cleanup);

const show = async (mime: string) => {
  await act(async () => {
    render(<IncomingDocument id="i1" fileName="beleg.pdf" mime={mime} size={1000} />);
  });
};
const page = new Blob(["x"], { type: "image/jpeg" });

describe("Belegbild", () => {
  it("am Rechner zeigt der Browser das PDF selbst", async () => {
    media(false);
    await show("application/pdf");
    expect(screen.getByTitle("Beleg beleg.pdf").getAttribute("src")).toContain("/api/incoming-invoices/i1/preview#");
  });

  it("am Handy: Seiten als Bild, Antippen öffnet die große Ansicht, beim Verlassen wird aufgeräumt", async () => {
    media(true);
    pdf.run = async (onPage) => (onPage(page), onPage(page), 12);
    await show("application/pdf");
    expect(screen.queryByTitle("Beleg beleg.pdf")).toBeNull();
    expect(screen.getAllByRole("img", { name: /^Beleg beleg\.pdf, Seite \d$/ })).toHaveLength(2);
    expect(screen.getByText(/ersten 10 von 12 Seiten/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Beleg beleg.pdf, Seite 1 vergrößern" }));
    const dialog = screen.getByRole("dialog", { name: "Beleg beleg.pdf, Seite 1" });
    const big = dialog.querySelector("img")!;
    expect(big.style.width).toBe("100%");
    fireEvent.click(screen.getByRole("button", { name: "Größer" }));
    expect(big.style.width).toBe("200%");
    fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
    expect((dialog as HTMLDialogElement).open).toBe(false);
    cleanup();
    expect(revoked).toHaveLength(2);
  });

  it("nicht darstellbar (z. B. Kennwort): Hinweis mit Weg zum Original statt leerer Fläche", async () => {
    media(true);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    pdf.run = async () => {
      throw new Error("PasswordException");
    };
    await show("application/pdf");
    expect(screen.getByText("Das PDF lässt sich hier nicht anzeigen.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "In neuem Tab öffnen" }).getAttribute("href")).toBe("/api/incoming-invoices/i1/preview");
  });

  it("Fotos stehen direkt da und lassen sich vergrößern; ein kaputtes Bild nennt den Download", async () => {
    media(true);
    await show("image/jpeg");
    const img = screen.getByRole("img", { name: "Foto des Belegs beleg.pdf" });
    expect(screen.getByRole("button", { name: "Foto des Belegs beleg.pdf vergrößern" })).toBeTruthy();
    fireEvent.error(img);
    expect(screen.getByText("Das Bild kann nicht angezeigt werden.")).toBeTruthy();
  });

  it("Bildgröße: übliche Breite, sehr lange Bons begrenzt", () => {
    expect(Math.round(pageScale(595, 842) * 595)).toBe(1600);
    const s = pageScale(200, 20_000);
    expect(s * 200 * s * 20_000).toBeLessThanOrEqual(8_000_001);
  });

  it("Bibliotheksteile: nur die feste Liste, Worker ohne Netzzugriff", async () => {
    const get = (file: string) => GET(new Request("http://localhost/x"), { params: Promise.resolve({ version: "1", file }) });
    for (const f of ["pdf.worker.min.mjs", "jbig2_nowasm_fallback.js", "openjpeg_nowasm_fallback.js"]) {
      const r = await get(f);
      expect([r.status, r.headers.get("content-type"), r.headers.get("content-security-policy")]).toEqual([200, "text/javascript; charset=utf-8", "default-src 'none'; script-src 'self'"]);
    }
    expect((await get("../package.json")).status).toBe(404);
  });
});
