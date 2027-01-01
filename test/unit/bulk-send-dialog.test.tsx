// @vitest-environment jsdom
/** Sammelversand-Dialog: Vorauswahl, ein Doppelklick sendet einmal, ein Fehler haelt die anderen nicht auf. */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const { BulkSendDialog } = await import("@/components/invoices/BulkSendDialog");

const item = (id: string, over: Record<string, unknown> = {}) => ({ id, number: `RE-${id}`, customerName: `Kunde ${id}`, to: `${id}@example.org`, logCount: 0, sendable: true, preselected: true, note: null, ...over });
const sends: { id: string; to: string; logCount: number }[] = [];

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
});
afterEach(() => {
  cleanup();
  sends.length = 0;
  vi.unstubAllGlobals();
});

const json = (body: unknown, ok = true) => ({ ok, json: async () => body }) as unknown as Response;
function server(items: unknown[], error?: string) {
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    if (url.endsWith("/preview")) return error ? json({ error }, false) : json({ from: "wir@example.org", items, missing: [] });
    const i = (JSON.parse(init.body) as { items: typeof sends }).items[0]!;
    sends.push(i);
    await new Promise((r) => setTimeout(r, 5));
    return i.id === "b" ? json({ items: [{ id: "b", ok: false, text: "Nicht gesendet: Postfach voll" }] }) : json({ items: [{ id: i.id, ok: true, text: `Gesendet an ${i.to}` }] });
  });
}

describe("BulkSendDialog", () => {
  it("zeigt Gruende, sendet nur Angehaktes und jede Rechnung einmal", async () => {
    server([item("a"), item("b"), item("c", { preselected: false, logCount: 1, note: "Schon versendet am 1.5.2026." }), item("d", { sendable: false, preselected: false, note: "Entwurf. Erst festschreiben, dann senden." })]);
    const onDone = vi.fn();
    render(<BulkSendDialog ids={["a", "b", "c", "d"]} onDone={onDone} />);
    fireEvent.click(screen.getByRole("button", { name: "Senden" }));
    const submit = await screen.findByRole("button", { name: "2 Rechnungen senden", hidden: true });
    expect(screen.getByText(/Schon versendet/)).toBeTruthy();
    expect((screen.getByLabelText(/RE-d/) as HTMLInputElement).disabled).toBe(true);
    const form = submit.closest("form")!;
    await act(async () => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    await waitFor(() => expect(screen.getByRole("status", { hidden: true }).textContent).toBe("1 von 2 gesendet"));
    expect(sends.map((s) => s.id)).toEqual(["a", "b"]);
    expect(sends[0]).toEqual({ id: "a", to: "a@example.org", logCount: 0 });
    expect(screen.getByText(/Postfach voll/)).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Fertig", hidden: true }));
    expect(onDone).toHaveBeenCalled();
  });

  it("ohne Mail-Einstellungen: Weg zu den Einstellungen", async () => {
    server([], "MAIL_NOT_CONFIGURED");
    render(<BulkSendDialog ids={["a"]} onDone={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Senden" }));
    expect((await screen.findByText("Jetzt einrichten")).getAttribute("href")).toBe("/einstellungen/email");
  });
});
