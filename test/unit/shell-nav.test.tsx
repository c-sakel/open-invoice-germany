// @vitest-environment jsdom
/** Menü der App-Shell: Bereiche, Rollen, Anzeige-Schalter, untere Leiste, Update-Hinweis, Seitensuche der Befehlspalette. */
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

import { BottomNav, mobileItemsFor } from "@/components/shell/BottomNav";
import { CommandPalette } from "@/components/shell/CommandPalette";
import { ShellProvider, useShell } from "@/components/shell/ShellProvider";
import { navGroupsFor } from "@/components/shell/Sidebar";
import { SidebarGroup } from "@/components/shell/SidebarGroup";
import { UpdateBadge } from "@/components/shell/UpdateBadge";
import { PrivacyToggle, ThemeToggle } from "@/components/shell/ViewToggles";
import { canAccess } from "@/lib/auth/access-routes";
import { rightsOf } from "@/lib/auth/areas";
import { ROLES } from "@/lib/auth/roles";
import { parseTheme } from "@/lib/view-prefs";

const GROUP = NAV_GROUPS.find((g) => g.key === "auswertungen") as NavGroup;

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 5));
  });
const group = (pathname: string, collapsed = false) => <SidebarGroup group={GROUP} pathname={pathname} search="" collapsed={collapsed} unreadCount={0} />;

beforeEach(() => {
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

describe("eigene Rechte im Menü", () => {
  const hrefs = (rights: Parameters<typeof rightsOf>[1]) => mobileItemsFor({ role: "INDIVIDUELL", rights: rightsOf("NONE", rights) }).map((i) => i.href);

  it("die untere Leiste füllt sich mit dem, was die Person bearbeiten darf", () => {
    expect(mobileItemsFor("ZEITEN").map((i) => i.href)).toEqual(["/", "/zeiten", "/projekte"]);
    expect(hrefs({ PROJEKTE: "WRITE", KUNDEN: "READ" })).toEqual(["/", "/zeiten", "/projekte", "/kunden"]);
    expect(mobileItemsFor("MITARBEIT")).toEqual(mobileItemsFor("INHABER"));
    // Ganz ohne Freigabe stuerzt die Leiste nicht ab.
    expect(hrefs({})).toEqual([]);
  });

  it("gesperrte Bereiche fehlen im Menü, Einstellungen führen dann zum eigenen Konto", () => {
    const groups = navGroupsFor("ZEITEN", true);
    expect(groups.flatMap((g) => g.items.map((i) => i.href)).filter((h) => /rechnungen|kunden|eingang|bank|buchhaltung/.test(h))).toEqual([]);
    expect(groups.find((g) => g.key === "einstellungen")?.href).toBe("/einstellungen/konto");
  });
});

describe("SidebarGroup", () => {
  it("fremder Bereich: nur der Link auf die Hauptseite, mit dem Zähler der versteckten Einträge", async () => {
    render(group("/"));
    await settle();
    expect(screen.getAllByRole("link").map((l) => l.getAttribute("href"))).toEqual(["/buchhaltung/auswertungen"]);
    expect(await screen.findByLabelText("3 zu klären", undefined, { timeout: 3_000 })).toBeTruthy(); // Abfrage entprellt (1 s)
  });

  it("eigener Bereich: Unterseiten sichtbar, genau eine als aktuelle Seite markiert", async () => {
    render(group("/buchhaltung/journal"));
    await settle();
    expect(screen.getAllByRole("link")).toHaveLength(GROUP.items.filter((i) => !i.hidden).length);
    expect(document.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    expect(screen.getByText("Journal").closest("a")?.getAttribute("aria-current")).toBe("page");
  });

  it("seltene Seite: steht nur in der Leiste, solange sie offen ist", async () => {
    render(group("/buchhaltung/journal"));
    await settle();
    expect(screen.queryByText("Planung")).toBeNull();
    cleanup();
    render(group("/buchhaltung/planung"));
    await settle();
    expect(screen.getByText("Planung").closest("a")?.getAttribute("aria-current")).toBe("page");
    expect(document.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
  });

  it("schmale Leiste: ein Symbol mit Namen, auch im eigenen Bereich", async () => {
    render(group("/buchhaltung/journal", true));
    await settle();
    expect(screen.getAllByRole("link").map((l) => l.getAttribute("aria-label"))).toEqual(["Auswertungen"]);
  });
});

describe("navGroupsFor", () => {
  it("ohne Lager kein Lager, sonst alles für Inhaber", () => {
    const hrefs = (stock: boolean) => navGroupsFor("INHABER", stock).flatMap((g) => g.items.map((i) => i.href));
    expect(hrefs(true)).toContain("/lager");
    expect(hrefs(false)).not.toContain("/lager");
    expect(navGroupsFor("INHABER", true).map((g) => g.key)).toEqual(NAV_GROUPS.map((g) => g.key));
  });
  it("jeder Link jeder Rolle ist für sie erlaubt", () => {
    for (const role of ROLES) for (const g of navGroupsFor(role, true)) for (const href of [g.href, ...(g.key === "einstellungen" ? [] : g.items.map((i) => i.href))]) expect(canAccess(role, href), `${role} ${href}`).toBe(true);
  });
});

describe("Anzeige-Schalter", () => {
  it("Beträge verbergen: Attribut am html-Element, Cookie, Knopftext", async () => {
    render(<PrivacyToggle withText />);
    fireEvent.click(screen.getByRole("button", { name: "Beträge verbergen" }));
    expect(document.documentElement.dataset.private).toBe("");
    expect(document.cookie).toContain("oig-private=1");
    fireEvent.click(await screen.findByRole("button", { name: "Beträge zeigen" }));
    expect(document.documentElement.dataset.private).toBeUndefined();
  });
  it("Darstellung: Gerät, hell, dunkel, wieder Gerät", () => {
    render(<ThemeToggle />);
    const seen: (string | undefined)[] = [];
    for (let i = 0; i < 3; i++) {
      fireEvent.click(screen.getByRole("button"));
      seen.push(document.documentElement.dataset.theme);
    }
    expect(seen).toEqual(["light", "dark", undefined]);
    expect([parseTheme("dark"), parseTheme("quatsch"), parseTheme(undefined)]).toEqual(["dark", "system", "system"]);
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
    expect(screen.getByRole("button", { name: /^Bank/ })).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(nav.push).toHaveBeenCalledWith("/bankabgleich");
    await settle();
  });
});
