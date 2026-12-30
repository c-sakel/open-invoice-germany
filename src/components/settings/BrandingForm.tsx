"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { BrandingSettingsInput, PrintSettingsInput } from "@/schemas";
import { parseClampedNumberInput } from "@/lib/forms/clamped-number-input";

type PrintLines = Pick<PrintSettingsInput, "showSenderLine" | "showFooter">;

/** Aendert nur diese zwei Druckoptionen; die uebrigen kommen frisch vom Server, damit nichts ueberschrieben wird. */
async function savePrintLines(lines: PrintLines): Promise<boolean> {
  const current = await fetch("/api/settings/print", { cache: "no-store" });
  const { settings } = (await current.json().catch(() => ({}))) as { settings?: PrintSettingsInput };
  if (!current.ok || !settings) return false;
  const res = await fetch("/api/settings/print", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...settings, ...lines }),
  });
  return res.ok;
}

/** Briefpapier-Einstellungen (§35): Logo-/Hintergrund-Upload, Farbe, Ränder, Fußzeilen.
 *  Die Live-Vorschau (vormals eine feste PDF-Vorschau hier im Formular) lebt seit Phase 11b,
 *  Task 7 im Reiter "Layouts" (Galerie mit iframe-Vorschau je Belegtyp) — kein doppelter
 *  Vorschau-Mechanismus mehr. */
export function BrandingForm({
  initial,
  initialPrint,
  cmykWarning,
}: {
  initial: BrandingSettingsInput;
  /** Absender- und Fußzeile lassen sich hier wie im Reiter "Druckoptionen" abschalten (dieselben Schalter). */
  initialPrint: PrintLines;
  cmykWarning?: { logo: boolean; background: boolean };
}) {
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [print, setPrint] = useState<PrintLines>({ showSenderLine: initialPrint.showSenderLine, showFooter: initialPrint.showFooter });
  const [savedPrint, setSavedPrint] = useState(print);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState<"logo" | "background" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const bgInputRef = useRef<HTMLInputElement>(null);
  // Fix-Welle 12a, Fix 2: Rohtext waehrend des Tippens, getrennt von `values.logoWidthMm`
  // (siehe clamped-number-input.ts). `null` = kein aktiver Draft, Feld + Regler zeigen
  // den committeten Wert.
  const [logoWidthDraft, setLogoWidthDraft] = useState<string | null>(null);

  function setField<K extends keyof BrandingSettingsInput>(key: K, value: BrandingSettingsInput[K]) {
    setValues((v) => ({ ...v, [key]: value }));
  }

  async function save() {
    setSaving(true);
    setError(null);
    setSaved(false);
    // Fix-Welle 12a, Fix 2: vor dem Speichern einen noch nicht per onBlur committeten
    // Draft nachziehen (z. B. wenn der Button ohne vorherigen Fokuswechsel ausgeloest wird).
    const payload: BrandingSettingsInput =
      logoWidthDraft !== null ? { ...values, logoWidthMm: parseClampedNumberInput(logoWidthDraft, 10, 140, values.logoWidthMm) } : values;
    if (logoWidthDraft !== null) {
      setValues(payload);
      setLogoWidthDraft(null);
    }
    // Fix-Welle (Abschluss-Review, Block 4 "Minor"): try/catch + `finally` — ein
    // Netzwerkfehler (nicht nur ein Nicht-200-Status) liess den Button vorher bis zum
    // Neuladen auf "Speichern…" haengen, weil `setSaving(false)` nie erreicht wurde
    // (siehe dasselbe Muster in LayoutGallery.tsx#save).
    try {
      const res = await fetch("/api/settings/branding", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const j = (await res.json().catch(() => ({}))) as { settings?: BrandingSettingsInput; error?: string };
      if (!res.ok || !j.settings) {
        setError(j.error ?? "Speichern fehlgeschlagen.");
        return;
      }
      setValues(j.settings);
      if (print.showSenderLine !== savedPrint.showSenderLine || print.showFooter !== savedPrint.showFooter) {
        if (!(await savePrintLines(print))) {
          setError("Absender- und Fußzeile konnten nicht gespeichert werden. Bitte erneut versuchen.");
          return;
        }
        setSavedPrint(print);
      }
      setSaved(true);
      router.refresh();
    } catch {
      setError("Netzwerkfehler beim Speichern. Bitte erneut versuchen.");
    } finally {
      setSaving(false);
    }
  }

  async function upload(kind: "logo" | "background", file: File) {
    setUploading(kind);
    setError(null);
    const fd = new FormData();
    fd.set("file", file);
    const res = await fetch(`/api/settings/branding/upload?kind=${kind}`, { method: "POST", body: fd });
    const j = (await res.json().catch(() => ({}))) as { settings?: BrandingSettingsInput; error?: string };
    if (!res.ok || !j.settings) {
      setError(j.error ?? "Hochladen fehlgeschlagen.");
      setUploading(null);
      return;
    }
    setValues(j.settings);
    setUploading(null);
    router.refresh();
  }

  async function removeFile(kind: "logo" | "background") {
    setError(null);
    const res = await fetch(`/api/settings/branding/upload?kind=${kind}`, { method: "DELETE" });
    const j = (await res.json().catch(() => ({}))) as { settings?: BrandingSettingsInput; error?: string };
    if (!res.ok || !j.settings) {
      setError(j.error ?? "Entfernen fehlgeschlagen.");
      return;
    }
    setValues(j.settings);
    router.refresh();
  }

  return (
    <div className="space-y-6">
      {error && <div className="rounded-md border border-stamp/30 bg-stamp/10 p-3 text-sm text-stamp">{error}</div>}
      {saved && <p className="text-sm text-ledger">Einstellungen gespeichert.</p>}

      <section className="space-y-4 rounded-[var(--radius-card)] border border-rule bg-sheet p-5">
        <h2 className="font-semibold text-ink">Logo &amp; Hintergrund</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium text-ink-soft">Logo (PNG/JPEG, max. 2 MB)</span>
            <input
              ref={logoInputRef}
              type="file"
              accept="image/png,image/jpeg"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) upload("logo", f);
              }}
              className="text-sm"
            />
            {values.logoPath && (
              <div className="flex items-center gap-2 text-xs text-ink-muted">
                <span>Aktuell: {values.logoPath.split("/").pop()}</span>
                <button type="button" onClick={() => removeFile("logo")} className="text-stamp hover:underline">
                  entfernen
                </button>
              </div>
            )}
            {cmykWarning?.logo && (
              <p className="rounded-md border border-seal/30 bg-seal/10 p-2 text-xs text-seal">
                Dieses Logo ist ein CMYK-JPEG — es wird weiterhin gedruckt, verhindert aber die PDF/A-3b-Konformität
                (ISO 19005) aller Belege mit diesem Logo. Bitte durch ein RGB-JPEG oder PNG ersetzen.
              </p>
            )}
            {uploading === "logo" && <span className="text-xs text-ink-muted">wird hochgeladen…</span>}
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-ink-soft">Breite im PDF (mm)</span>
              <div className="flex items-center gap-3">
                <input
                  type="range"
                  min={10}
                  max={140}
                  step={1}
                  value={values.logoWidthMm}
                  onChange={(e) => {
                    // Regler liefert immer einen gueltigen Wert (kein Draft noetig) —
                    // ein evtl. noch offener Draft im Zahlenfeld wird verworfen, damit
                    // beide Steuerelemente synchron bleiben.
                    setField("logoWidthMm", Number(e.target.value));
                    setLogoWidthDraft(null);
                  }}
                  className="w-56"
                  aria-label="Logobreite in Millimeter"
                />
                <input
                  type="number"
                  min={10}
                  max={140}
                  value={logoWidthDraft ?? String(values.logoWidthMm)}
                  onChange={(e) => setLogoWidthDraft(e.target.value)}
                  onBlur={() => {
                    setValues((v) => ({ ...v, logoWidthMm: parseClampedNumberInput(logoWidthDraft ?? String(v.logoWidthMm), 10, 140, v.logoWidthMm) }));
                    setLogoWidthDraft(null);
                  }}
                  className="w-24 rounded border border-rule-strong px-2 py-1"
                />
              </div>
              <span className="text-xs text-ink-muted">10–140 mm; die Höhe wird auf 35 mm begrenzt, damit hohe Logos nicht in den Adressblock laufen.</span>
            </label>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium text-ink-soft">Hintergrundbild (PNG/JPEG, max. 5 MB)</span>
            <input
              ref={bgInputRef}
              type="file"
              accept="image/png,image/jpeg"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) upload("background", f);
              }}
              className="text-sm"
            />
            {values.backgroundPath && (
              <div className="flex items-center gap-2 text-xs text-ink-muted">
                <span>Aktuell: {values.backgroundPath.split("/").pop()}</span>
                <button type="button" onClick={() => removeFile("background")} className="text-stamp hover:underline">
                  entfernen
                </button>
              </div>
            )}
            {cmykWarning?.background && (
              <p className="rounded-md border border-seal/30 bg-seal/10 p-2 text-xs text-seal">
                Dieses Hintergrundbild ist ein CMYK-JPEG — es wird weiterhin gedruckt, verhindert aber die
                PDF/A-3b-Konformität (ISO 19005) aller Belege mit diesem Hintergrund. Bitte durch ein RGB-JPEG oder
                PNG ersetzen.
              </p>
            )}
            {uploading === "background" && <span className="text-xs text-ink-muted">wird hochgeladen…</span>}
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={values.showBackground} onChange={(e) => setField("showBackground", e.target.checked)} className="h-4 w-4 rounded-[var(--radius-control)] border-rule-strong" />
              <span className="text-ink-soft">Hintergrundbild auf Belegen anzeigen</span>
            </label>
          </div>
        </div>
      </section>

      <section className="space-y-4 rounded-[var(--radius-card)] border border-rule bg-sheet p-5">
        <h2 className="font-semibold text-ink">Farbe &amp; Schrift</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-ink-soft">Primärfarbe</span>
            <input type="color" value={values.primaryColor} onChange={(e) => setField("primaryColor", e.target.value)} className="h-10 w-20 rounded-[var(--radius-control)] border border-rule-strong" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-ink-soft">Schriftgröße (pt)</span>
            <input type="number" value={values.fontSizePt} onChange={(e) => setField("fontSizePt", Number(e.target.value))} className="w-24 rounded-[var(--radius-control)] border border-rule-strong px-2 py-1" />
          </label>
        </div>
      </section>

      <section className="space-y-4 rounded-[var(--radius-card)] border border-rule bg-sheet p-5">
        <h2 className="font-semibold text-ink">Ränder (mm)</h2>
        <div className="grid gap-4 sm:grid-cols-4">
          {(["marginTopMm", "marginRightMm", "marginBottomMm", "marginLeftMm"] as const).map((k) => (
            <label key={k} className="flex flex-col gap-1 text-sm">
              <span className="text-ink-soft">{{ marginTopMm: "Oben", marginRightMm: "Rechts", marginBottomMm: "Unten", marginLeftMm: "Links" }[k]}</span>
              <input type="number" value={values[k]} onChange={(e) => setField(k, Number(e.target.value))} className="w-20 rounded-[var(--radius-control)] border border-rule-strong px-2 py-1" />
            </label>
          ))}
        </div>
      </section>

      <section className="space-y-4 rounded-[var(--radius-card)] border border-rule bg-sheet p-5">
        <h2 className="font-semibold text-ink">Absenderzeile &amp; Fußzeile</h2>
        <p className="text-xs text-ink-muted">Steht beides schon auf dem Hintergrundbild, hier abschalten.</p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={!print.showSenderLine} onChange={(e) => setPrint((p) => ({ ...p, showSenderLine: !e.target.checked }))} className="h-4 w-4 rounded border-rule-strong" />
          <span className="text-ink-soft">Keine Absenderzeile erzeugen</span>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-ink-soft">Absenderzeile</span>
          <input
            value={values.senderLine ?? ""}
            onChange={(e) => setField("senderLine", e.target.value || null)}
            disabled={!print.showSenderLine}
            className="rounded border border-rule-strong px-2 py-1 disabled:bg-paper disabled:text-ink-muted"
            placeholder="leer = automatisch: Firma · Straße · PLZ Ort"
          />
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={!print.showFooter} onChange={(e) => setPrint((p) => ({ ...p, showFooter: !e.target.checked }))} className="mt-0.5 h-4 w-4 rounded border-rule-strong" />
          <span className="text-ink-soft">
            Keine Fußzeile erzeugen
            <span className="block text-xs text-ink-muted">Steuernummer und USt-IdNr. stehen dann oben bei den Belegdaten, weil sie auf jeder Rechnung Pflicht sind.</span>
          </span>
        </label>
        <fieldset className="flex flex-col gap-2 text-sm disabled:opacity-60" disabled={!print.showFooter}>
          <legend className="font-medium text-ink-soft">Fußzeile</legend>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="footerMode"
              checked={values.footerMode === "AUTO"}
              onChange={() => setField("footerMode", "AUTO")}
              className="h-4 w-4 border-rule-strong"
            />
            <span className="text-ink-soft">automatisch aus den Stammdaten (vierspaltig)</span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="footerMode"
              checked={values.footerMode === "CUSTOM"}
              onChange={() => setField("footerMode", "CUSTOM")}
              className="h-4 w-4 border-rule-strong"
            />
            <span className="text-ink-soft">eigene Texte (drei Spalten)</span>
          </label>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-3">
          {(["footerLeft", "footerCenter", "footerRight"] as const).map((k) => (
            <label key={k} className="flex flex-col gap-1 text-sm">
              <span className="text-ink-soft">{{ footerLeft: "Fußzeile links", footerCenter: "Fußzeile Mitte", footerRight: "Fußzeile rechts" }[k]}</span>
              <textarea
                value={values[k] ?? ""}
                onChange={(e) => setField(k, e.target.value || null)}
                rows={2}
                disabled={!print.showFooter || values.footerMode !== "CUSTOM"}
                className="rounded border border-rule-strong px-2 py-1 disabled:bg-paper disabled:text-ink-muted"
              />
            </label>
          ))}
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={save} disabled={saving} className="rounded-md bg-pen px-5 py-2.5 text-sm font-medium text-on-accent hover:bg-pen-strong disabled:opacity-60">
          {saving ? "Speichern…" : "Einstellungen speichern"}
        </button>

        <Link
          href="/einstellungen/briefpapier?tab=layouts"
          className="rounded-md border border-rule-strong px-4 py-2 text-sm font-medium text-ink-soft hover:bg-paper"
        >
          Layout &amp; Live-Vorschau →
        </Link>
      </div>
      <p className="text-xs text-ink-muted">
        Layout-Auswahl je Belegtyp und eine Live-Vorschau finden Sie im Reiter „Layouts“.
      </p>
    </div>
  );
}
