// src/components/shell/SlimShell.tsx
import type { ReactNode } from "react";
import type { Brand } from "@/domain/settings/brand";
import { SOURCE_URL } from "@/domain/settings/brand";
import { DEFAULT_APP_NAME } from "@/lib/brand-defaults";

const WIDTH = {
  "3xl": "max-w-3xl",
  "5xl": "max-w-5xl",
} as const;

/**
 * Schlanke Huelle ohne Sidebar/Navigation (Abschluss-Review M7): Logo-Kopfzeile und
 * AGPL-/Rechtshinweis-Fusszeile um `<main>`. Genutzt vom Root-Layout fuer die oeffentliche
 * Angebotsseite (`isPublic`, `maxWidth="3xl"`) UND den unauthentifizierten Zweig
 * (Login/Setup, `maxWidth="5xl"`, wie vor der Sidebar-Einfuehrung in Phase 11a) — vorher
 * gab es diese Huelle nur fuer die oeffentliche Seite, der unauthentifizierte Zweig hatte
 * gar keinen Header/Footer mehr (Regression, siehe Abschluss-Review Minor M7).
 *
 * Phase 12c: die Kopfzeile zeigt die Marke (`brand.appShortName`/`brand.appName`, oder das
 * hochgeladene App-Logo) statt der festen "OpenInvoice DE"-Beschriftung. Die AGPL-Zeile in
 * der Fusszeile ist davon UNBERUEHRT — sie nennt immer "OpenInvoice Germany" (§13 AGPL,
 * COMPLIANCE.md) und ist durch keine Einstellung abschaltbar.
 */
export function SlimShell({
  brand,
  children,
  maxWidth = "5xl",
  hideHeader = false,
}: {
  brand: Brand;
  children: ReactNode;
  maxWidth?: keyof typeof WIDTH;
  /** Login/Setup zeigen die Markenzeile selbst ueber der Karte (AuthForm). */
  hideHeader?: boolean;
}) {
  const width = WIDTH[maxWidth];
  return (
    <div className="flex min-h-screen flex-col">
      {!hideHeader && (
      <header className="border-b border-rule bg-sheet">
        <div className={`mx-auto flex ${width} items-center px-6 py-4`}>
          <span className="flex items-center gap-2 font-semibold tracking-tight">
            {brand.hasAppLogo ? (
              // eslint-disable-next-line @next/next/no-img-element -- kein optimierbares statisches Asset (Route liefert dynamisch aus der DB)
              <img src="/api/branding/appLogo" alt={brand.appName} className="h-7 w-auto" />
            ) : (
              <span className="grid h-7 w-7 place-items-center rounded-md bg-pen-fill text-sm font-bold text-on-accent">{brand.appShortName}</span>
            )}
            {/* Betreiber-Ruling (2026-09-09): mit hinterlegtem Logo NUR das Bild, kein
                Name daneben (loest M6/Fix-Welle 12c ab, das hier den Namen zusaetzlich
                zeigte) — der Name bleibt fuer Screenreader am `alt` des Bilds. Ohne Logo
                unveraendert Kuerzel-Kachel + Name (sonst fehlte er auf der Login-Seite
                komplett, nur noch im AuthForm-Fliesstext). */}
            {!brand.hasAppLogo && brand.appName}
          </span>
        </div>
      </header>
      )}
      <main className={`mx-auto w-full flex-1 ${width} px-6 py-10`}>{children}</main>
      <footer className={`mx-auto mt-auto w-full ${width} px-6 py-10 text-xs text-ink-muted`}>
        {/* M1 (Fix-Welle 12c): siehe AppShell.tsx — ohne eigenen Instanznamen doppelte
            Produktnennung vermeiden. Betreiber-Ruling (2026-09-09): Beratungs-Hinweis aus
            der Fusszeile entfernt (steht bereits in COMPLIANCE.md) — die AGPL-Zeile bleibt
            als Lizenzbedingung unveraendert. */}
        {brand.appName !== DEFAULT_APP_NAME && `${brand.appName} · `}powered by OpenInvoice Germany · AGPL-3.0 ·{" "}
        <a href={SOURCE_URL} className="underline hover:text-ink-soft">Quellcode</a>
      </footer>
    </div>
  );
}
