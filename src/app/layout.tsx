import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import "@fontsource-variable/figtree";
import "@fontsource/ibm-plex-mono/500.css";
import "./globals.css";
import { getAccessViewer, rightsFor } from "@/lib/auth/viewer-access";
import { notificationWhere } from "@/domain/user-access/visible";
import { ReadOnlyHint } from "@/components/auth/ReadOnlyHint";
import { PageRoleProvider } from "@/components/auth/RoleProvider";
import { AppShell } from "@/components/shell/AppShell";
import type { ShellTimer } from "@/components/time/RunningTimer";
import { SlimShell } from "@/components/shell/SlimShell";
import { getUpdateNotice } from "@/domain/system/update-check";
import { unreadCount } from "@/domain/notifications/create";
import { stockInUse } from "@/domain/stock/levels";
import { runningTimer } from "@/domain/time/entries";
import { PUBLIC_NO_NAV_HEADER, PATHNAME_HEADER } from "@/proxy";
import { dbInternal } from "@/lib/db";
import { parseTheme, PRIVATE_COOKIE, THEME_COOKIE, viewAttributes } from "@/lib/view-prefs";
import { DEFAULT_APP_NAME, DEFAULT_BRAND, getOrgAndBrand, safeBrand } from "@/domain/settings/brand";
// `resolveJsonModule` ist in tsconfig.json aktiv — der JSON-Import wird beim Build inline
// gebundelt (kein Laufzeit-Dateizugriff im Docker-Runner noetig). `layout.tsx` ist eine
// Server-Komponente; die Version wird als Prop an die Client-Komponente `Sidebar` gereicht
// statt dort erneut importiert zu werden (Abschluss-Review M6).
import pkg from "@/../package.json";

// M7 (Fix-Welle 12c): `getOrgAndBrand`/`safeBrand` lebten vorher hier und wurden von
// `login/page.tsx` als Nicht-Next-Export aus einem Layout-Modul importiert (zerbrechlicher
// Kopplungspunkt, zog `package.json` + die halbe Huellenkette in die Login-Seite). Jetzt in
// `src/domain/settings/brand.ts` (dort steht bereits `loadBrand`); hier nur re-importiert,
// damit `generateMetadata`/`RootLayout` unveraendert bleiben.

/** `cover`: nur damit liefert iOS die Raender fuer `env(safe-area-inset-*)` (untere Leiste, Kopfleiste, globals.css). */
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" };

export async function generateMetadata(): Promise<Metadata> {
  // Phase 12c: der Produktname ist ueberschreibbar (Einstellungen -> Marke). Ohne
  // Organisation (Setup-Zustand) gelten die Produktvorgaben — generateMetadata darf die
  // Seite nie reissen.
  let brand = DEFAULT_BRAND;
  let iconUrl = "/api/branding/icon";
  // iOS nimmt fuer den Startbildschirm nur dieses Symbol, nicht die aus dem Manifest.
  let appleIcon = "/icons/app-180.png";
  const result = await getOrgAndBrand();
  if (result) {
    brand = result.brand;
    try {
      // Cache-Busting fuers Favicon: die Route selbst cacht 5 Minuten (Task 2); ein neuer
      // Upload soll trotzdem sofort sichtbar sein. `updatedAt` ist billig (indizierter
      // Unique-Key, eine Spalte) und steht nicht auf `Brand` (siehe test/unit/brand-schemas.test.ts).
      const row = await dbInternal.brandingSettings.findUnique({ where: { orgId: result.org.id }, select: { updatedAt: true, faviconPath: true } });
      if (row) iconUrl = `/api/branding/icon?v=${row.updatedAt.getTime()}`;
      if (row?.faviconPath) appleIcon = iconUrl;
    } catch {
      // Icon-Cache-Busting ist best effort — ohne Treffer bleibt die ungebustete URL.
    }
  }
  const isDefault = brand.appName === DEFAULT_APP_NAME;
  return {
    title: isDefault ? `${DEFAULT_APP_NAME} — kostenlose, rechtssichere Rechnungssoftware` : brand.appName,
    applicationName: brand.appName,
    description:
      "Kostenlose, self-hostbare Open-Source-Rechnungssoftware für Deutschland: E-Rechnung (XRechnung/ZUGFeRD), GoBD, § 14 UStG, Kleinunternehmer § 19.",
    icons: { icon: iconUrl, apple: appleIcon },
  };
}

/** Laufende Uhr für die Kopfleiste; die Dauer statt der Uhrzeit, weil die Uhr des Geräts falsch gehen kann. */
async function shellTimer(orgId: string, userId: string): Promise<ShellTimer | null> {
  const t = await runningTimer(orgId, userId);
  return t && { label: t.projectName ?? t.customerName, activity: t.activity, color: t.projectColor, elapsedMs: Date.now() - t.startedAt.getTime() };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Öffentliche Seiten ohne Login (Angebotsannahme, Phase 3b): der Proxy markiert die
  // Anfrage per Request-Header, das Root-Layout rendert dann nur eine schlanke Hülle
  // ohne Navigation/Logout — kein Route-Group-Umbau nötig (Task-3-Addendum).
  const isPublic = (await headers()).get(PUBLIC_NO_NAV_HEADER) === "1";

  if (isPublic) {
    const brand = await safeBrand();
    // Das Kundenportal braucht eine breitere Belegtabelle als die Angebotsseite.
    const pathname = (await headers()).get(PATHNAME_HEADER) ?? "";
    const wide = pathname.startsWith("/portal/");
    return (
      <html lang="de">
        <body className="min-h-screen bg-paper text-ink font-sans antialiased">
          <SlimShell brand={brand} maxWidth={wide ? "5xl" : "3xl"}>{children}</SlimShell>
        </body>
      </html>
    );
  }

  const viewer = await getAccessViewer();

  if (!viewer) {
    // Task 9 (R12), praezisiert in Fix-Welle 4 (must 2): `src/proxy.ts` verwirft eine
    // Sitzung mit entwertetem `pwc` (Passwortwechsel auf einem ANDEREN Geraet/Browser)
    // inzwischen bereits selbst (`userIdFromToken`, derselbe Helfer wie hier) und leitet
    // fuer jeden nicht-oeffentlichen Pfad um — dieser Zweig laeuft fuer einen SOLCHEN Pfad
    // also praktisch nie noch mehr. Er bleibt trotzdem als zweite Verteidigungslinie
    // stehen UND ist fuer die drei PUBLIC-Pfade weiterhin die einzige Pruefung: "/",
    // "/login" und "/setup" rendern bewusst AUCH ohne gueltige Sitzung (siehe deren
    // jeweilige page.tsx) und werden vom Proxy deshalb nie umgeleitet — nur hier
    // entscheidet `viewer`, ob z. B. "/" das Dashboard oder die Marketing-Seite zeigt.
    // Phase 17d: auch die Unterseiten von "/login" (zweiter Faktor, Passwort-Reset) sind
    // ohne Sitzung erreichbar. Umgeleitet wird trotzdem NICHT auf "/", "/login" oder "/setup" selbst — sonst
    // Redirect-Schleife bzw. kaputte Marketing-/Setup-Seite.
    const pathname = (await headers()).get(PATHNAME_HEADER) ?? "";
    if (pathname && pathname !== "/" && pathname !== "/setup" && pathname !== "/login" && !pathname.startsWith("/login/")) {
      redirect(`/login?from=${encodeURIComponent(pathname)}`);
    }

    // Login/Setup: schlanke Huelle ohne Sidebar (Abschluss-Review M7: Header/Footer wieder
    // wie vor der Sidebar-Einfuehrung — dieselbe SlimShell wie die oeffentliche Huelle oben).
    const brand = await safeBrand();
    return (
      <html lang="de">
        <body className="min-h-screen bg-paper text-ink font-sans antialiased">
          <SlimShell brand={brand} hideHeader>{children}</SlimShell>
        </body>
      </html>
    );
  }

  // Org-Name + Ungelesen-Zaehler + Marke fuer die Sidebar; alle Aufrufe duerfen nicht die
  // Seite reissen (Setup-Zustand ohne Organisation): still auf Defaults. Der Org-Name
  // (nicht der Produktname) traegt die Sidebar-Zeile — ein leerer Wert blendet sie aus.
  let orgName = "";
  let unread = 0;
  let showStock = false;
  let timer: ShellTimer | null = null;
  let brand = DEFAULT_BRAND;
  const result = await getOrgAndBrand();
  if (result) {
    orgName = result.org.legalName;
    brand = result.brand;
    try {
      const may = rightsFor(viewer);
      const [count, stock, running] = await Promise.all([
        notificationWhere(result.org.id, may).then((visible) => unreadCount(result.org.id, visible)),
        stockInUse(result.org.id),
        may.write("PROJEKTE") ? shellTimer(result.org.id, viewer.id) : null,
      ]);
      [unread, showStock] = [count, stock];
      timer = running;
    } catch {
      // Benachrichtigungszaehler ist best effort — Shell trotzdem rendern
    }
  }

  const jar = await cookies();
  return (
    <html lang="de" {...viewAttributes(parseTheme(jar.get(THEME_COOKIE)?.value), jar.get(PRIVATE_COOKIE)?.value === "1")} suppressHydrationWarning>
      <body className="min-h-screen bg-paper text-ink font-sans antialiased">
        <PageRoleProvider role={viewer.role} rights={viewer.rights}>
        <AppShell orgName={orgName} unreadCount={unread} appVersion={pkg.version} update={getUpdateNotice(pkg.version)} brand={brand} showStock={showStock} timer={timer}>
          <ReadOnlyHint />
          {children}
        </AppShell>
        </PageRoleProvider>
      </body>
    </html>
  );
}
