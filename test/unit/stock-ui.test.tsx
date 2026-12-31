// @vitest-environment jsdom
/** Lager-Oberflaeche: grosse Knoepfe, Scanfeld, Lagerorte, Etikettendruck, Bestandskarte, Menuepunkt. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const actions = vi.hoisted(() => ({ bookStockAction: vi.fn(), scanAction: vi.fn(), startTrackingAction: vi.fn(), saveLocationAction: vi.fn(), createLocationSeriesAction: vi.fn(), archiveLocationAction: vi.fn() }));
vi.mock("@/app/actions/stock", () => actions);
vi.mock("@/app/actions/masterdata", () => ({ saveProduct: vi.fn() }));
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/lager", useSearchParams: () => new URLSearchParams() }));

import { BookingPanel } from "@/components/stock/BookingPanel";
import { ScanField } from "@/components/stock/ScanField";
import { StockTabs } from "@/components/stock/StockTabs";
import { StartTracking } from "@/components/stock/StartTracking";
import { ProductStock } from "@/components/stock/ProductStock";
import { ArchiveLocationForm, LocationForm, LocationSeriesForm } from "@/components/stock/LocationForms";
import { LabelPrinter, type LabelItem } from "@/components/stock/LabelPrinter";
import { ProductForm } from "@/components/forms/ProductForm";
import { Sidebar } from "@/components/shell/Sidebar";
import { ShellProvider } from "@/components/shell/ShellProvider";
import type { ProductStockView } from "@/domain/stock/views";

const LOCATIONS = [
  { id: "l1", code: "RAF-01", name: "Regal A, Fach 1" },
  { id: "l2", code: "RAF-02", name: "Regal A, Fach 2" },
];
const SCREW = { id: "p1", unit: "C62" };

beforeEach(() => {
  for (const fn of [...Object.values(actions), ...Object.values(router)]) fn.mockReset();
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("BookingPanel", () => {
  it("ohne Lagerorte: drei Knoepfe, kein Ortsfeld; Zugang bucht die getippte Menge", async () => {
    actions.bookStockAction.mockResolvedValue({ ok: true, message: "Gebucht. Bestand jetzt: 12 Stk." });
    render(<BookingPanel product={SCREW} locations={[]} />);
    expect(screen.queryByRole("button", { name: "Umlagern" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Zugang" }));
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.change(screen.getByLabelText(/Wie viel kommt dazu/), { target: { value: "2,5" } });
    fireEvent.click(screen.getByRole("button", { name: "Zugang buchen" }));
    expect((await screen.findByRole("status")).textContent).toContain("Bestand jetzt: 12 Stk");
    expect(actions.bookStockAction).toHaveBeenCalledWith(expect.objectContaining({ productId: "p1", type: "RECEIPT", quantity: "2,5", locationId: null }));
    expect(router.refresh).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Zugang buchen" })).toBeNull();
  });

  it("Umlagern: gescannter Ort steht bei „Von“, Ziel waehlbar", async () => {
    actions.bookStockAction.mockResolvedValue({ ok: true });
    render(<BookingPanel product={SCREW} locations={LOCATIONS} locationId="l1" />);
    fireEvent.click(screen.getByRole("button", { name: "Umlagern" }));
    expect((screen.getByLabelText("Von") as HTMLSelectElement).value).toBe("l1");
    fireEvent.change(screen.getByLabelText("Nach"), { target: { value: "l2" } });
    fireEvent.change(screen.getByLabelText(/Wie viel zieht um/), { target: { value: "3" } });
    fireEvent.submit(screen.getByLabelText("Nach").closest("form")!);
    await waitFor(() => expect(actions.bookStockAction).toHaveBeenCalledWith(expect.objectContaining({ type: "TRANSFER", locationId: "l1", toLocationId: "l2", quantity: "3" })));
  });

  it("Umlagern an einen leeren Ort: „Von“ ist der volle Ort, „Nach“ der gescannte", () => {
    render(<BookingPanel product={SCREW} locations={LOCATIONS} locationId="l2" places={[{ locationId: null, milli: 1000 }, { locationId: "l1", milli: 5000 }]} />);
    fireEvent.click(screen.getByRole("button", { name: "Umlagern" }));
    expect([screen.getByLabelText("Von"), screen.getByLabelText("Nach")].map((s) => (s as HTMLSelectElement).value)).toEqual(["l1", "l2"]);
  });

  it("Fehler steht sichtbar da und die Eingabe bleibt", async () => {
    actions.bookStockAction.mockResolvedValue({ ok: false, error: "Bitte eine Menge eingeben." });
    render(<BookingPanel product={SCREW} locations={[]} initialKind="COUNT" />);
    const field = screen.getByLabelText(/Wie viel liegt wirklich da/);
    fireEvent.change(field, { target: { value: "abc" } });
    fireEvent.submit(field.closest("form")!);
    expect((await screen.findByRole("alert")).textContent).toBe("Bitte eine Menge eingeben.");
    expect((screen.getByLabelText(/Wie viel liegt wirklich da/) as HTMLInputElement).value).toBe("abc");
  });

  it("Verbindung weg: der zweite Versuch sendet denselben Schluessel", async () => {
    actions.bookStockAction.mockRejectedValueOnce(new TypeError("fetch failed")).mockResolvedValue({ ok: true });
    render(<BookingPanel product={SCREW} locations={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Zugang" }));
    const field = screen.getByLabelText(/Wie viel kommt dazu/);
    const form = () => screen.getByLabelText(/Wie viel kommt dazu/).closest("form")!;
    fireEvent.change(field, { target: { value: "1" } });
    fireEvent.submit(form());
    expect((await screen.findByRole("alert")).textContent).toMatch(/nichts doppelt gebucht/);
    // Waehrend des laufenden Versuchs sperrt das Formular; erst danach zaehlt der zweite.
    await waitFor(() => expect(form().querySelector<HTMLButtonElement>("button[type=submit]")!.disabled).toBe(false));
    fireEvent.submit(form());
    await waitFor(() => expect(actions.bookStockAction).toHaveBeenCalledTimes(2));
    const keys = actions.bookStockAction.mock.calls.map(([input]) => input.requestKey);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[0].length).toBeGreaterThan(8);
  });

  it("am Lagerort ohne festen Artikel wird erst der Artikel verlangt", () => {
    render(<BookingPanel locations={LOCATIONS} locationId="l2" />);
    fireEvent.click(screen.getByRole("button", { name: "Abgang" }));
    expect(screen.getByLabelText("Artikel")).toBeTruthy();
    fireEvent.submit(screen.getByLabelText("Ort").closest("form")!);
    expect(screen.getByRole("alert").textContent).toBe("Bitte zuerst den Artikel wählen.");
    expect(actions.bookStockAction).not.toHaveBeenCalled();
  });
});

describe("ScanField", () => {
  const scan = (value: string) => {
    const field = screen.getByLabelText("Scannen oder suchen");
    fireEvent.change(field, { target: { value } });
    fireEvent.submit(field.closest("form")!);
  };
  const hit = { kind: "PRODUCT", id: "p1", title: "Schraube", subtitle: "Artikel ART-1", href: "/lager/artikel/p1" };

  it("ein Treffer oeffnet sofort die Seite, vom Lagerort aus mit vorgewaehltem Ort", async () => {
    actions.scanAction.mockResolvedValue({ hits: [hit] });
    render(<ScanField locationId="l1" />);
    scan("ART-1");
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/lager/artikel/p1?ort=l1"));
  });
  it("mehrere Treffer stehen zur Wahl, ohne Treffer sucht die Liste", async () => {
    actions.scanAction.mockResolvedValueOnce({ hits: [hit, { ...hit, kind: "LOCATION", id: "l1", title: "Regal", href: "/lager/orte/l1" }] });
    render(<ScanField />);
    scan("X");
    expect((await screen.findAllByRole("link")).map((a) => a.getAttribute("href"))).toEqual(["/lager/artikel/p1", "/lager/orte/l1"]);
    expect(router.push).not.toHaveBeenCalled();
    actions.scanAction.mockResolvedValueOnce({ hits: [] });
    scan("Schraube M8");
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/lager?q=Schraube%20M8"));
  });
  it("Etiketten-Reiter hat kein Scanfeld", () => {
    render(<StockTabs active="etiketten" />);
    expect(screen.queryByRole("search")).toBeNull();
    expect(screen.getByRole("link", { name: "Etiketten" }).getAttribute("aria-current")).toBe("page");
  });
});

describe("ProductStock und StartTracking", () => {
  const view: ProductStockView = {
    product: { id: "p1", name: "Schraube", articleNumber: "ART-1", unit: "C62", trackStock: true, minStockMilli: 5000, defaultLocationId: null },
    totalMilli: 4000,
    low: true,
    places: [{ location: LOCATIONS[0], milli: 4000 }],
    locations: LOCATIONS,
    movements: [{ id: "m1", occurredAt: new Date("2026-05-01T10:00:00Z"), reason: "SALE", quantityMilli: -2000, note: null, locationName: "Regal A, Fach 1", invoice: { id: "i1", number: "RE-1" } }],
  };
  it("zeigt Bestand, Hinweis, Ort und Bewegung mit Beleg", () => {
    render(<ProductStock view={view} />);
    expect(screen.getByText("Bald leer")).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Bestand je Ort" })).getByRole("link").getAttribute("href")).toBe("/lager/orte/l1");
    expect(screen.getByRole("link", { name: "RE-1" }).getAttribute("href")).toBe("/rechnungen/i1");
    expect(screen.getByText("Verkauf")).toBeTruthy();
  });
  it("ohne Bewegung ist Zaehlen gleich offen; ohne Lagerorte steht nichts von Orten da", () => {
    render(<ProductStock view={{ ...view, totalMilli: 0, places: [], locations: [], movements: [] }} />);
    expect(screen.getByLabelText(/Wie viel liegt wirklich da/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Ort|Umlagern|Leer/);
  });
  it("Einschalten ruft die Aktion und laedt neu", async () => {
    actions.startTrackingAction.mockResolvedValue({ ok: true });
    render(<StartTracking productId="p1" />);
    fireEvent.click(screen.getByRole("button", { name: "Lagerbestand führen" }));
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
    expect(actions.startTrackingAction).toHaveBeenCalledWith("p1");
  });
});

describe("Lagerorte", () => {
  it("schlaegt den Code vor, bis man ihn selbst aendert", () => {
    render(<LocationForm />);
    const name = screen.getByLabelText(/^Name/);
    const code = () => screen.getByLabelText(/^Code/) as HTMLInputElement;
    fireEvent.change(name, { target: { value: "Regal A, Fach 3" } });
    expect(code().value).toBe("RAF-3");
    fireEvent.change(code(), { target: { value: "MEIN-1" } });
    fireEvent.change(name, { target: { value: "Regal B, Fach 4" } });
    expect(code().value).toBe("MEIN-1");
  });
  it("Reihe zeigt vorher, was angelegt wird", async () => {
    actions.createLocationSeriesAction.mockResolvedValue({ ok: true, message: "12 Lagerorte angelegt." });
    render(<LocationSeriesForm />);
    fireEvent.change(screen.getByLabelText("Name ohne Nummer"), { target: { value: "Regal A, Fach" } });
    expect(document.body.textContent).toContain("Regal A, Fach 1 (RAF-01) bis Regal A, Fach 12 (RAF-12)");
    fireEvent.submit(screen.getByRole("button", { name: "12 Lagerorte anlegen" }).closest("form")!);
    expect((await screen.findByRole("status")).textContent).toBe("12 Lagerorte angelegt.");
  });
  it("Archivieren meldet, wenn dort noch etwas liegt", async () => {
    actions.archiveLocationAction.mockResolvedValue({ ok: false, error: "Hier liegt noch etwas: Schraube (4)." });
    render(<ArchiveLocationForm location={{ ...LOCATIONS[0], note: null, isArchived: false }} />);
    fireEvent.submit(screen.getByRole("button", { name: "Archivieren" }).closest("form")!);
    expect(await screen.findByText(/Hier liegt noch etwas/)).toBeTruthy();
  });
});

describe("LabelPrinter", () => {
  const item: LabelItem = { kind: "PRODUCT", id: "p1", title: "Schraube", subtitle: "ART-1" };
  const page = { w: 210, h: 297, marks: [{ kind: "text", text: "Schraube", x: 10, y: 20, size: 4, bold: true, width: 18 }, { kind: "area", rects: [10, 30, 0.3, 8] }] };
  function mockPreview(body: unknown = { page, pages: 1, notices: ["Der Text ist gekürzt: Schraube."] }, ok = true) {
    const fn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status: ok ? 200 : 400, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fn);
    return fn;
  }
  const lastOrder = (fn: ReturnType<typeof mockPreview>) => JSON.parse(String(fn.mock.lastCall?.[1]?.body));

  it("Vorschau, Hinweis und Auftrag im PDF-Formular stimmen ueberein; Preis ist aus", async () => {
    const fn = mockPreview();
    render(<LabelPrinter initial={[item]} locations={[]} tracked={[]} />);
    expect(await screen.findByRole("img", { name: "Vorschau der Druckseite" })).toBeTruthy();
    expect(screen.getByText("Der Text ist gekürzt: Schraube.")).toBeTruthy();
    const order = lastOrder(fn);
    expect(order).toMatchObject({ items: [{ kind: "PRODUCT", id: "p1", count: 1 }], template: "L7160", start: 0, show: { price: false, qr: true } });
    const button = screen.getByRole("button", { name: "1 Etikett als PDF öffnen" });
    expect(JSON.parse(new FormData(button.closest("form")!).get("auftrag") as string)).toEqual(order);
    expect(button.closest("form")!.getAttribute("target")).toBe("_blank");
  });

  it("erstes freies Etikett antippen aendert den Auftrag", async () => {
    const fn = mockPreview();
    render(<LabelPrinter initial={[item]} locations={[]} tracked={[]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Ab Etikett 5 drucken" }));
    await waitFor(() => expect(lastOrder(fn).start).toBe(4));
    expect((screen.getByLabelText("ab Nr.") as HTMLInputElement).value).toBe("5");
  });

  it("merkt sich Papier und Feinjustierung im Browser", async () => {
    const fn = mockPreview();
    const { unmount } = render(<LabelPrinter initial={[item]} locations={[]} tracked={[]} />);
    fireEvent.change(screen.getByLabelText(/Etikettenbogen oder Rolle/), { target: { value: "62x29" } });
    fireEvent.change(screen.getByLabelText("Nach rechts (mm)"), { target: { value: "-1,5" } });
    await waitFor(() => expect(lastOrder(fn)).toMatchObject({ template: "62x29", offsetX: -1.5 }));
    unmount();
    render(<LabelPrinter initial={[item]} locations={[]} tracked={[]} />);
    await waitFor(() => expect((screen.getByLabelText(/Etikettenbogen oder Rolle/) as HTMLSelectElement).value).toBe("62x29"));
    expect((screen.getByLabelText("Nach rechts (mm)") as HTMLInputElement).value).toBe("-1,5");
  });

  it("eigene Masse, die nicht aufs Blatt passen, sperren den Druck mit Begruendung", async () => {
    mockPreview();
    render(<LabelPrinter initial={[item]} locations={[]} tracked={[]} />);
    fireEvent.change(screen.getByLabelText(/Etikettenbogen oder Rolle/), { target: { value: "eigene" } });
    fireEvent.change(screen.getByLabelText("Etikett breit"), { target: { value: "80" } });
    expect(screen.getByText("Die Etiketten sind zusammen 240 mm breit, das Blatt nur 210 mm.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "PDF öffnen" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("alle Lagerorte auf einmal, Anzahl aendern, entfernen; Fehler des Servers ist sichtbar", async () => {
    const fn = mockPreview({ error: "Einen der gewählten Lagerorte gibt es nicht mehr." }, false);
    render(<LabelPrinter initial={[]} locations={LOCATIONS.map((l) => ({ kind: "LOCATION", id: l.id, title: l.name, subtitle: l.code }))} tracked={[]} />);
    expect(fn).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Alle Lagerorte (2)" }));
    fireEvent.change(screen.getByLabelText("Anzahl Etiketten für Regal A, Fach 1"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Regal A, Fach 2 entfernen" }));
    expect(await screen.findByText("Einen der gewählten Lagerorte gibt es nicht mehr.")).toBeTruthy();
    expect(lastOrder(fn).items).toEqual([{ kind: "LOCATION", id: "l1", count: 3 }]);
    expect((screen.getByRole("button", { name: "3 Etiketten als PDF öffnen" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Artikelformular und Menue", () => {
  it("Mindestbestand und Ort erscheinen erst nach dem Einschalten, der Ort nur mit Lagerorten", () => {
    const { rerender } = render(<ProductForm taxRates={[19]} />);
    expect(screen.queryByLabelText(/Mindestbestand/)).toBeNull();
    fireEvent.click(screen.getByLabelText(/Lagerbestand führen/));
    expect(screen.getByLabelText(/Mindestbestand/)).toBeTruthy();
    expect(screen.queryByLabelText(/^Lagerort/)).toBeNull();
    rerender(<ProductForm taxRates={[19]} locations={LOCATIONS} />);
    expect(screen.getByLabelText(/^Lagerort/)).toBeTruthy();
  });
  it("Menuepunkt „Lager“ nur, wenn das Lager genutzt wird", () => {
    const shell = (showStock: boolean) => <ShellProvider><Sidebar update={null} orgName="Muster" unreadCount={0} appVersion="1" brand={{ appName: "Muster", appShortName: "M", hasAppLogo: false }} showStock={showStock} /></ShellProvider>;
    const { rerender } = render(shell(false));
    expect(screen.queryByRole("link", { name: "Lager" })).toBeNull();
    rerender(shell(true));
    expect(screen.getByRole("link", { name: "Lager" }).getAttribute("href")).toBe("/lager");
  });
});
