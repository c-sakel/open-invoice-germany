export const previewLinkCls = "rounded-md bg-sheet shadow-card ring-1 ring-inset ring-rule px-2.5 py-1 text-xs font-medium text-ink-soft hover:bg-paper";

/**
 * Phase 13c (Ruling "Kein PDF.js"): Seitenzahl, Blaettern, Zoom, Suche und Drucken liefert
 * die Werkzeugleiste des eingebauten Browser-Betrachters — hier steht nur, was sie NICHT
 * kann: "in neuem Tab", "herunterladen".
 *
 * Fix-Welle 1 (S3): der fruehere Breit/Schmal-Umschalter aenderte in Wahrheit nie die
 * Breite (die Vorschau-Spalte ist in `DocumentDetailLayout` bereits `minmax(0,1fr)` und
 * damit in JEDEM Zustand so breit wie moeglich) — nur die Hoehe. Ihn "wahr" zu machen
 * (Vorschau-Spalte waechst, die 24rem-Statuskartenspalte bleibt gleich breit) haette
 * bedeutet, aus dem geteilten `max-w-[1600px]`-Rahmen von `AppShell` auszubrechen, der auf
 * jeder Seite der App gilt — kein schlanker Fix in dieser Komponente, sondern ein Eingriff
 * in gemeinsam genutzte Shell-Infrastruktur. Koordinator-Ruling: dann lieber entfernen als
 * eine Attrappe behalten. Fest auf das bisherige A4-Seitenverhaeltnis (Standardzustand).
 *
 * `downloadHref`: eigene Adresse zum Herunterladen (Belege: nur der Download-Weg liefert den Anhang). `fill`: der
 * Rahmen fuellt die Hoehe des Elternelements statt des A4-Verhaeltnisses.
 */
export function PdfViewToolbar({ src, title, downloadHref = src, fill = false }: { src: string; title: string; downloadHref?: string; fill?: boolean }) {
  return (
    <div className={fill ? "flex h-full min-h-0 flex-col gap-2" : "space-y-2"}>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <a href={src} target="_blank" rel="noreferrer" className={previewLinkCls}>
          In neuem Tab öffnen
        </a>
        <a href={downloadHref} download className={previewLinkCls}>
          Herunterladen
        </a>
      </div>
      <div className={`overflow-hidden rounded-lg border border-rule bg-well shadow-sm${fill ? " min-h-0 flex-1" : ""}`}>
        <iframe
          // Neben der Arbeit ist wenig Platz: Seitenleiste des Betrachters zu (die Werkzeugleiste bleibt).
          src={`${src}#${fill ? "navpanes=0&" : ""}view=FitH`}
          title={title}
          className={`block w-full bg-white${fill ? " h-full" : ""}`}
          style={fill ? { colorScheme: "light" } : { aspectRatio: "1 / 1.4142", colorScheme: "light" }}
        />
      </div>
    </div>
  );
}
