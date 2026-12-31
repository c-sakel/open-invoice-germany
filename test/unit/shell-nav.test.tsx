// @vitest-environment jsdom
/** Menü der App-Shell: eingeklappte Gruppen, untere Leiste, Update-Hinweis, Seitensuche der Befehlspalette. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NAV_GROUPS, type NavGroup } from "@/lib/nav";

const nav = vi.hoisted(() => ({ pathname: "/", push: vi.fn() }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname, useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: nav.push, refresh: () => undefined }) }));
vi.mock("@/app/actions/accounting", () => ({ loadClarifyCountAction: async () => ({ enabled: true, count: 3 }) }));
vi.mock("@/app/actions/accounting-cash", () => ({ loadMissingReceiptsCountAction: async () => ({ enabled: true, count: 0 }) }));

import { BottomNav } from "@/components/shell/BottomNav";
import { CommandPalette } from "@/components/shell/CommandPalette";
import { ShellProvider, useShell } from "@/components/shell/ShellProvider";
import { SidebarGroup } from "@/components/shell/SidebarGroup";
import { UpdateBadge } from "@/components/shell/UpdateBadge";

const GROUP = NAV_GROUPS.find((g) => g.key === "fortgeschritten") as NavGroup;
const KEY = "oig.nav.open.fortgeschritten";

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 5));
  });
const group = (pathname: string, collapsed = false) => <SidebarGroup group={GROUP} pathname={pathname} search="" collapsed={collapsed} unreadCount={0} />;

beforeEach(() => {
  localStorage.clear();
  nav.pathname = "/";
  nav.push.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ groups: [] })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SidebarGroup, anfangs eingeklappt", () => {
  it("zu, merkt sich das Öffnen und zeigt den Zähler der versteckten Einträge an der Überschrift", async () => {
    const view = render(group("/"));
    await settle();
    const header = screen.getByRole("button", { name: /Mehr/ });
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Journal")).toBeNull();
    expect(await screen.findByLabelText("3 zu klären", undefined, { timeout: 3_000 })).toBeTruthy(); // Abfrage entprellt (1 s)
    fireEvent.click(header);
    expect(screen.getByText("Journal")).toBeTruthy();
    expect(localStorage.getItem(KEY)).toBe("1");
    view.unmount();
    render(group("/"));
    await settle();
    expect(screen.getByText("Journal")).toBeTruthy();
  });

  it("offen, wenn die aufgerufene Seite darin steht, auch nach früherem Zuklappen", async () => {
    localStorage.setItem(KEY, "0");
    render(group("/buchhaltung/journal"));
    await settle();
    expect(screen.getByText("Journal").closest("a")?.getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByRole("button", { name: /Mehr/ }));
    expect(screen.queryByText("Journal")).toBeNull();
  });

  it("öffnet beim Wechsel auf eine Seite der Gruppe", async () => {
    const view = render(group("/"));
    await settle();
    view.rerender(group("/buchhaltung/klaeren"));
    await settle();
    expect(screen.getByText("Buchungen klären")).toBeTruthy();
  });

  it("schmale Leiste: Symbolknopf mit Namen statt aller Einträge", async () => {
    render(group("/", true));
    await settle();
    const button = screen.getByRole("button", { name: /Mehr/ });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    fireEvent.click(button);
    expect(screen.getAllByRole("link")).toHaveLength(GROUP.items.length);
  });
});

function MenuState() {
  return <output>{String(useShell().menuOpen)}</output>;
}

describe("BottomNav", () => {
  it("vier Ziele, aktive Seite markiert, Menüknopf öffnet das Menü", () => {
    nav.pathname = "/eingang/abc";
    render(
      <ShellProvider>
        <BottomNav />
        <MenuState />
      </ShellProvider>,
    );
    const bar = within(screen.getByRole("navigation", { name: "Schnellzugriff" }));
    expect(bar.getAllByRole("link").map((l) => [l.getAttribute("href"), l.getAttribute("aria-current")])).toEqual([
      ["/", null],
      ["/eingang", "page"],
      ["/bankabgleich", null],
      ["/rechnungen", null],
    ]);
    fireEvent.click(bar.getByRole("button", { name: "Menü" }));
    expect(screen.getByRole("status").textContent).toBe("true");
    expect(bar.getByRole("button", { name: "Menü" }).getAttribute("aria-expanded")).toBe("true");
  });
});

describe("UpdateBadge", () => {
  it("Release: kurzer Text, Link auf die Hinweise in neuem Tab", () => {
    render(<UpdateBadge notice={{ kind: "release", version: "9.1.0", url: "https://example.org/r" }} collapsed={false} />);
    const link = screen.getByRole("link", { name: "Neu: 9.1.0" });
    expect([link.getAttribute("href"), link.getAttribute("target"), link.getAttribute("rel")]).toEqual(["https://example.org/r", "_blank", "noopener noreferrer"]);
  });
  it("neuerer Stand auf main; schmale Leiste nennt es für Screenreader", () => {
    render(<UpdateBadge notice={{ kind: "main", url: "https://example.org/c" }} collapsed />);
    expect(screen.getByRole("link", { name: "Neuerer Stand verfügbar" })).toBeTruthy();
  });
});

function OpenSearch() {
  const { openSearch } = useShell();
  return (
    <button type="button" onClick={openSearch}>
      suchen
    </button>
  );
}

describe("Befehlspalette", () => {
  it("führt über einen früheren Namen zur Seite, ohne auf den Server zu warten", async () => {
    render(
      <ShellProvider>
        <OpenSearch />
        <CommandPalette />
      </ShellProvider>,
    );
    fireEvent.click(screen.getByText("suchen"));
    const input = screen.getByLabelText("Suchbegriff");
    expect(screen.getByText("Schnellaktionen")).toBeTruthy();
    fireEvent.change(input, { target: { value: "Bankabgleich" } });
    expect(screen.getByText("Seiten")).toBeTruthy();
    expect(screen.getByText("Zahlungen")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(nav.push).toHaveBeenCalledWith("/bankabgleich");
    await settle();
  });
});
