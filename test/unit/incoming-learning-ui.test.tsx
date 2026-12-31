// @vitest-environment jsdom
/** „Immer so vorschlagen“ und „Gelerntes vergessen“: Karte am Beleg und Übersicht der Einstellungen (Aktionen gemockt). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { LearnedSupplier, SupplierLearningView } from "@/domain/accounting/incoming/supplier-rule";

const calls = vi.hoisted(() => ({ pin: [] as unknown[], forget: [] as unknown[], result: { ok: true, data: null } as unknown }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/app/actions/incoming-learning", () => ({
  pinSupplierAction: async (v: unknown) => (calls.pin.push(v), calls.result),
  forgetSupplierAction: async (v: unknown) => (calls.forget.push(v), calls.result),
}));
const { IncomingLearning } = await import("@/components/incoming/IncomingLearning");
const { LearnedSuppliers } = await import("@/components/accounting/bank/LearnedSuppliers");

afterEach(() => {
  cleanup();
  calls.pin.length = calls.forget.length = 0;
  calls.result = { ok: true, data: null };
  refresh.mockClear();
});

const software = { categoryKey: "SOFTWARE", categoryName: "Software und Lizenzen", taxCode: "VST19" };
const state = (over: Partial<SupplierLearningView> = {}): SupplierLearningView => ({ kind: "VAT", pinned: null, bookings: 3, pinnable: software, pinHint: null, ...over });
const show = (over: Partial<SupplierLearningView> = {}) => render(<IncomingLearning id="inc1" learning={state(over)} />);

describe("Karte am Beleg", () => {
  it("zeigt Grundlage und speichert die Vorgabe", async () => {
    show();
    expect(screen.getByText(/Gelernt aus den letzten 3 Buchungen/).textContent).toContain("(erkannt an: USt-IdNr.) Gebucht wird nie von selbst.");
    fireEvent.click(screen.getByRole("button", { name: /Immer so vorschlagen: Software und Lizenzen/ }));
    await screen.findByText("Vorgabe gespeichert.");
    expect(calls.pin).toEqual(["inc1"]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("vergessen erst nach Rückfrage; Fehler wird angezeigt", async () => {
    show({ pinned: software });
    expect(screen.queryByRole("button", { name: /Immer so/ })).toBeNull(); // gilt schon
    fireEvent.click(screen.getByRole("button", { name: "Gelerntes vergessen" }));
    expect(calls.forget).toEqual([]);
    calls.result = { ok: false, error: "Die Buchhaltung ist nicht eingeschaltet." };
    fireEvent.click(screen.getByRole("button", { name: "Ja, vergessen" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Die Buchhaltung ist nicht eingeschaltet.");
    calls.result = { ok: true, data: null };
    // Solange der erste Versuch laeuft, ist der Knopf gesperrt.
    await waitFor(() => expect((screen.getByRole("button", { name: "Ja, vergessen" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Ja, vergessen" }));
    await screen.findByText(/Die Buchungen selbst sind unverändert/);
    expect(calls.forget).toEqual([{ incomingInvoiceId: "inc1" }, { incomingInvoiceId: "inc1" }]);
  });

  it("ohne Lieferant, ohne Kontierung und bei bloßem Namen", () => {
    show({ kind: null, bookings: 0 });
    expect(screen.getByText(/Der Lieferant ist nicht erkennbar/)).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
    cleanup();
    show({ bookings: 0, pinnable: null, pinHint: "Bitte zuerst die Kontierung speichern." });
    expect(screen.getByText(/Noch nichts gelernt/)).toBeTruthy();
    expect(screen.getByText(/Bitte zuerst die Kontierung speichern/)).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
    cleanup();
    show({ kind: "NAME" });
    expect(screen.getByRole("button", { name: "Immer so vorschlagen: Software und Lizenzen, Steuer aus dem Beleg" })).toBeTruthy();
  });
});

describe("Übersicht", () => {
  const row = (over: Partial<LearnedSupplier> = {}): LearnedSupplier => ({ ...software, label: "Nordlicht Muster", kind: "VAT", pinned: false, count: 2, total: 3, incomingInvoiceId: "inc1", ruleId: null, ...over });

  it("zeigt Vorschlag und Grundlage; vergessen je Zeile nach Rückfrage", async () => {
    render(<LearnedSuppliers enabled rows={[row(), row({ label: "Zeder Muster", kind: "NAME", pinned: true, taxCode: null, incomingInvoiceId: null, ruleId: "r1" })]} />);
    expect(screen.getByText("2 von 3 letzten Buchungen")).toBeTruthy();
    expect(screen.getByText("immer so (feste Vorgabe)")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Nordlicht Muster" }).getAttribute("href")).toBe("/eingang/inc1");
    fireEvent.click(screen.getByRole("button", { name: "Gelerntes zu Zeder Muster vergessen" }));
    fireEvent.click(screen.getByRole("button", { name: "Gelerntes zu Zeder Muster wirklich vergessen" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(calls.forget).toEqual([{ incomingInvoiceId: null, ruleId: "r1" }]);
  });

  it("leer und Buchhaltung aus", () => {
    render(<LearnedSuppliers enabled rows={[]} />);
    expect(screen.getByText(/Noch nichts gelernt/)).toBeTruthy();
    cleanup();
    render(<LearnedSuppliers enabled={false} rows={[row()]} />);
    expect((screen.getByRole("button", { name: /vergessen/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
