// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BrandingForm } from "@/components/settings/BrandingForm";
import { DEFAULT_BRANDING_SETTINGS } from "@/domain/settings/branding";
import { DEFAULT_PRINT_SETTINGS } from "@/domain/settings/print";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stubFetch(printGetOk = true) {
  const calls: { url: string; method: string; body: Record<string, unknown> | null }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url === "/api/settings/print") return new Response(JSON.stringify({ settings: { ...DEFAULT_PRINT_SETTINGS, foldMarks: true } }), { status: method === "GET" && !printGetOk ? 500 : 200 });
    return new Response(JSON.stringify({ settings: DEFAULT_BRANDING_SETTINGS }), { status: 200 });
  });
  return calls;
}

const show = () => render(<BrandingForm initial={DEFAULT_BRANDING_SETTINGS} initialPrint={{ showSenderLine: true, showFooter: true }} />);
const save = () => fireEvent.click(screen.getByText("Einstellungen speichern"));

describe("BrandingForm: Absender- und Fusszeile abschalten", () => {
  it("speichert beide Schalter und laesst die uebrigen Druckoptionen stehen", async () => {
    const calls = stubFetch();
    show();
    fireEvent.click(screen.getByLabelText("Keine Absenderzeile erzeugen"));
    fireEvent.click(screen.getByLabelText(/Keine Fußzeile erzeugen/));
    expect((screen.getByPlaceholderText(/leer = automatisch/) as HTMLInputElement).disabled).toBe(true);
    save();
    await waitFor(() => expect(screen.getByText("Einstellungen gespeichert.")).toBeTruthy());
    const put = calls.find((c) => c.url === "/api/settings/print" && c.method === "PUT");
    expect(put?.body).toMatchObject({ showSenderLine: false, showFooter: false, foldMarks: true });
  });

  it("ohne Aenderung bleiben die Druckoptionen unberuehrt", async () => {
    const calls = stubFetch();
    show();
    save();
    await waitFor(() => expect(screen.getByText("Einstellungen gespeichert.")).toBeTruthy());
    expect(calls.some((c) => c.url === "/api/settings/print")).toBe(false);
  });

  it("meldet einen Fehler, statt Druckoptionen auf Standard zu setzen", async () => {
    const calls = stubFetch(false);
    show();
    fireEvent.click(screen.getByLabelText("Keine Absenderzeile erzeugen"));
    save();
    await waitFor(() => expect(screen.getByText(/konnten nicht gespeichert werden/)).toBeTruthy());
    expect(calls.some((c) => c.method === "PUT" && c.url === "/api/settings/print")).toBe(false);
  });
});
