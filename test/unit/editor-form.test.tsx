// @vitest-environment jsdom
/** Formular des Beleg-Editors: Abschnitte, Positionen, Leiste unten, Verhalten bei Pflichtfehlern. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
vi.mock("@/app/actions/invoices", () => ({ finalizeAction: vi.fn() }));
vi.mock("@/components/shell/ShellProvider", () => ({ useShell: () => ({ setUnsaved: vi.fn() }) }));

import { DocumentEditor } from "@/components/editor/DocumentEditor";
import { lineExtrasInfo } from "@/components/editor/blocks/LineExtras";
import { emptyDraft } from "@/lib/editor/draft";

const product = { id: "p1", name: "Wartung", description: "Prüfen\nund reinigen", articleNumber: "A-1", unit: "HUR", netPriceCents: 8500, taxRate: 19 };
const calls: { url: string; body: unknown }[] = [];

beforeEach(() => {
  calls.length = 0;
  push.mockClear();
  // Schmaler Bildschirm: keine Vorschau neben dem Formular.
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
    if (String(url).startsWith("/api/text-templates")) return Response.json({ body: null, templates: [] });
    if (url === "/api/invoices") return Response.json({ error: "Ungültige Eingabe.", issues: [{ path: ["orderNumber"], message: "Zu lang", code: "custom" }] }, { status: 400 });
    return Response.json({}, { status: 404 });
  }));
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function editor(over: Partial<Parameters<typeof DocumentEditor>[0]> = {}) {
  await act(async () => {
    render(<DocumentEditor mode="INVOICE" customers={[]} products={[product as never]} taxRates={[19, 7, 0]} layouts={[]} backHref="/rechnungen" title="Neue Rechnung" {...over} />);
  });
}
const section = (id: string) => document.querySelector<HTMLDetailsElement>(`details[data-section="${id}"]`)!;
const field = (label: string | RegExp) => screen.getAllByLabelText(label)[0] as HTMLInputElement;

describe("Beleg-Editor", () => {
  it("startet kurz: alle Abschnitte zu, Zahlungsziel vorgeschlagen, nichts ungespeichert", async () => {
    await editor();
    const all = [...document.querySelectorAll<HTMLDetailsElement>("details[data-section]")];
    expect(all.length).toBeGreaterThan(10);
    expect(all.filter((d) => d.open).map((d) => d.dataset.section)).toEqual([]);
    expect(field("Zahlungsziel in Tagen").value).toBe("14");
    expect(screen.queryByText("ungespeichert")).toBeNull();
  });

  it("Pflichtfehler: kein Speichern, Meldung oben, betroffener Abschnitt geht auf und meldet sich live ab", async () => {
    await editor();
    fireEvent.change(field(/^Skonto 1, Prozent/), { target: { value: "abc" } });
    section("skonto").open = false;
    fireEvent(section("skonto"), new Event("toggle"));
    fireEvent.click(screen.getByRole("button", { name: "Entwurf speichern" }));
    expect(calls.some((c) => c.url === "/api/invoices")).toBe(false);
    expect(section("skonto").open).toBe(true);
    expect(section("skonto").textContent).toContain("Bitte prüfen");
    expect(screen.getAllByText("Kunde ist nicht ausgewählt.").length).toBeGreaterThan(0);
    fireEvent.change(field(/^Skonto 1, Prozent/), { target: { value: "2" } });
    expect(section("skonto").textContent).not.toContain("Bitte prüfen");
  });

  it("ein Befund des Servers öffnet den passenden Abschnitt", async () => {
    const initial = emptyDraft("INVOICE", { customerId: "k1" });
    initial.lines[0] = { ...initial.lines[0]!, description: "Beratung", price: "95" };
    await editor({ initial });
    fireEvent.click(screen.getByRole("button", { name: "Entwurf speichern" }));
    await waitFor(() => expect(section("reference").open).toBe(true));
    expect(push).not.toHaveBeenCalled();
  });

  it("Enter im Preis der letzten Position legt eine neue an und springt hinein, ohne Beschreibung nicht", async () => {
    await editor();
    fireEvent.keyDown(field("Preis"), { key: "Enter" });
    expect(screen.getAllByLabelText("Beschreibung")).toHaveLength(1);
    fireEvent.change(field("Beschreibung"), { target: { value: "Beratung" } });
    fireEvent.keyDown(field("Preis"), { key: "Enter" });
    const rows = screen.getAllByLabelText("Beschreibung");
    expect(rows).toHaveLength(2);
    expect(document.activeElement).toBe(rows[1]);
  });

  it("die Leiste zeigt netto und brutto, bei Kleinunternehmern nur den Gesamtbetrag", async () => {
    await editor();
    fireEvent.change(field("Preis"), { target: { value: "100" } });
    const bar = () => document.querySelector("[data-editor-actions]")!.textContent;
    expect(bar()).toContain("Netto 100,00 €");
    expect(bar()).toContain("Brutto 119,00 €");
    cleanup();
    await editor({ defaultTaxScheme: "KLEINUNTERNEHMER" });
    fireEvent.change(field("Preis"), { target: { value: "100" } });
    expect(bar()).toContain("Gesamtbetrag 100,00 €");
    expect(bar()).not.toMatch(/Netto|Brutto/);
    expect(section("tax").open).toBe(false);
  });

  it("Hauptaktion je Beleg: Festschreiben, Lieferschein erstellen, beim Angebot nur anlegen", async () => {
    await editor();
    expect(screen.getByTitle("Speichern und festschreiben").textContent).toBe("Festschreiben");
    cleanup();
    await editor({ mode: "DELIVERY_NOTE" });
    expect(screen.getByRole("button", { name: "Lieferschein erstellen" })).toBeTruthy();
    cleanup();
    await editor({ mode: "DOCUMENT" });
    expect(screen.getByRole("button", { name: "Dokument anlegen" })).toBeTruthy();
    expect(screen.queryByText("Festschreiben")).toBeNull();
  });
});

describe("Mehr Angaben einer Position", () => {
  const line = emptyDraft("INVOICE").lines[0]!;
  it("öffnet bei Langtext, Rabatt und nicht lesbarem Rabatt; die Artikelnummer allein nicht", () => {
    expect(lineExtrasInfo(line, "INVOICE", "€")).toEqual({ value: "", changed: false });
    expect(lineExtrasInfo({ ...line, articleNumber: "A-1" }, "INVOICE", "€")).toEqual({ value: "Art.-Nr. A-1", changed: false });
    expect(lineExtrasInfo({ ...line, descriptionLong: "Prüfen" }, "INVOICE", "€")).toEqual({ value: "Langtext", changed: true });
    expect(lineExtrasInfo({ ...line, discountAmount: "5" }, "INVOICE", "€")).toEqual({ value: "Rabatt 5,00 €", changed: true });
    expect(lineExtrasInfo({ ...line, discountPercent: "x" }, "INVOICE", "€").changed).toBe(true);
    expect(lineExtrasInfo({ ...line, discountPercent: "5" }, "DELIVERY_NOTE", "€")).toEqual({ value: "", changed: false });
  });
});
