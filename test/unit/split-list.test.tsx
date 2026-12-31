// @vitest-environment jsdom
/** Liste mit Vorschau: Auswahl ueber Klick, Pfeiltasten und Adresse, Schliessen merken, schmal zur Detailseite. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ push: [] as string[] }));
// Wie in Next: `replaceState` aendert `useSearchParams` sofort.
vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  const listeners = new Set<() => void>();
  const original = window.history.replaceState.bind(window.history);
  window.history.replaceState = (...args: Parameters<History["replaceState"]>) => {
    original(...args);
    for (const l of listeners) l();
  };
  const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
  return {
    useRouter: () => ({ push: (href: string) => nav.push.push(href), refresh: () => {} }),
    useSearchParams: () => new URLSearchParams(useSyncExternalStore(subscribe, () => window.location.search)),
  };
});
const { PreviewHead, SplitList, SplitRow, stepId } = await import("@/components/list/SplitList");
const { openTotals } = await import("@/components/invoices/BulkPayDialog");
const { StatusTabs } = await import("@/components/list/StatusTabs");

let wide = true;
beforeEach(() => {
  wide = true;
  nav.push.length = 0;
  window.matchMedia = (() => ({ matches: wide, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView = () => {};
  window.history.replaceState(null, "", "/liste?q=muster");
  document.cookie = "oig-preview=; max-age=0";
});
afterEach(cleanup);

function show(initialOpen = true) {
  render(
    <SplitList items={["a", "b", "c"].map((id) => ({ id, href: `/detail/${id}` }))} label="Vorschau" initialOpen={initialOpen} preview={(id) => <PreviewHead title={`Vorschau ${id}`} />}>
      <table>
        <tbody>
          {["a", "b", "c"].map((id) => (
            <SplitRow key={id} id={id} as="tr" className="x">
              <td>Zeile {id}</td>
              <td>
                <button type="button">Knopf {id}</button>
              </td>
            </SplitRow>
          ))}
        </tbody>
      </table>
    </SplitList>,
  );
}
const current = () => screen.queryByRole("heading")?.textContent ?? null;
const sel = () => new URLSearchParams(window.location.search).get("sel");

describe("stepId", () => {
  it("geht eine Zeile weiter und bleibt am Rand stehen", () => {
    expect(stepId(["a", "b"], "a", 1)).toBe("b");
    expect(stepId(["a", "b"], "b", 1)).toBe("b");
    expect(stepId(["a", "b"], "a", -1)).toBe("a");
    expect(stepId(["a", "b"], null, 1)).toBe("a");
    expect(stepId([], "a", 1)).toBeNull();
  });
});

describe("SplitList", () => {
  it("zeigt zuerst die erste Zeile; Klick und Pfeiltasten wählen, die Adresse behält die Filter", () => {
    show();
    expect(current()).toBe("Vorschau a");
    fireEvent.click(screen.getByText("Zeile b"));
    expect([current(), window.location.search]).toEqual(["Vorschau b", "?q=muster&sel=b"]);
    expect(screen.getByText("Zeile b").closest("tr")!.getAttribute("aria-current")).toBe("true");
    fireEvent.keyDown(document.body, { key: "ArrowDown" });
    expect([current(), sel()]).toEqual(["Vorschau c", "c"]);
    fireEvent.keyDown(document.body, { key: "ArrowUp" });
    expect(sel()).toBe("b");
    expect(nav.push).toEqual([]);
  });

  it("öffnet mit der Zeile aus der Adresse; eine unbekannte fällt auf die erste zurück", () => {
    window.history.replaceState(null, "", "/liste?sel=c");
    show();
    expect(current()).toBe("Vorschau c");
    cleanup();
    window.history.replaceState(null, "", "/liste?sel=fremd");
    show();
    expect(current()).toBe("Vorschau a");
  });

  it("ein Knopf in der Zeile wählt sie nicht", () => {
    show();
    fireEvent.click(screen.getByText("Knopf b"));
    expect(sel()).toBeNull();
  });

  it("Schließen merkt sich die Wahl, danach öffnet der Klick die Detailseite", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Vorschau schließen" }));
    expect(current()).toBeNull();
    expect(document.cookie).toMatch(/=0/);
    fireEvent.click(screen.getByText("Zeile b"));
    expect(nav.push).toEqual(["/detail/b"]);
    fireEvent.click(screen.getByRole("button", { name: "Vorschau anzeigen" }));
    expect(current()).toBe("Vorschau a");
  });

  it("schmales Fenster: keine Vorschau, Klick öffnet die Detailseite, Pfeiltasten bleiben frei", () => {
    wide = false;
    show();
    expect(current()).toBeNull();
    fireEvent.keyDown(document.body, { key: "ArrowDown" });
    expect(sel()).toBeNull();
    fireEvent.click(screen.getByText("Zeile b"));
    expect(nav.push).toEqual(["/detail/b"]);
  });
});

describe("Hilfen der Listen", () => {
  it("zählt Währungen nicht zusammen", () => {
    const inv = (openCents: number, currency: string) => ({ id: String(openCents), label: "", openCents, currency });
    expect(openTotals([inv(100, "EUR"), inv(250, "EUR"), inv(300, "USD")]).replace(/\s/g, " ")).toBe("3,50 € und 3,00 $");
  });

  it("Reiter mit eigenem Parameter: Filter bleiben, die Seite fällt weg", () => {
    render(<StatusTabs basePath="/eingang" param="tab" allValue="ALL" active="NEW" searchParams={{ q: "x", page: "3", tab: "NEW" }} tabs={[{ value: "ALL", label: "Alle", count: 2 }, { value: "PAID", label: "Bezahlt", count: 1 }]} />);
    expect(screen.getAllByRole("link").map((l) => l.getAttribute("href"))).toEqual(["/eingang?q=x", "/eingang?q=x&tab=PAID"]);
  });
});
