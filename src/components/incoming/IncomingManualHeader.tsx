"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { updateIncomingAction } from "@/app/eingang/actions";
import { Button } from "@/components/ui/Button";
import { inputCls } from "@/components/forms/fields";
import type { MergedSuggestion } from "@/domain/incoming/extract/merge";
import { extractionHintText, formatIncomingMoney, formatIsoDay, numberRequiredFor } from "./incoming-ui";
import {
  IBAN_UNCONFIRMED_NOTE,
  MAX_MASK_TAX_ROWS,
  ORIGIN_MARK,
  activeMarks,
  ibanConfirmedAfterEdit,
  initialMask,
  maskToManual,
  type MaskField,
  type MaskManual,
  type MaskState,
} from "./manual-mask";

const OPTIONAL_FIELDS: readonly MaskField[] = ["dueDate", "supplierVatId", "net", "tax", "taxes", "iban"];

export type ManualView = MaskManual;

interface Props {
  id: string;
  manual: ManualView | null;
  /** Nur in Neu und Geprüft änderbar. */
  editable: boolean;
  /** Belegtyp; bei Rechnung und Gutschrift ist die Belegnummer Pflicht. */
  docType?: string;
  /** Zusammengeführte Ausleseergebnisse (Vorschläge). */
  merged?: MergedSuggestion | null;
  /** Vorschläge in leere Felder eintragen (nur für Belege ohne E-Rechnung). */
  prefill?: boolean;
}

/**
 * Kopfdaten von Hand für Belege ohne lesbare Nummer und Betrag (PDF/Bild). Vorschläge aus dem Auslesen füllen nur leere Felder und
 * tragen ihre Herkunft; eine Übernahme gibt es erst mit „Angaben speichern“. Alle Werte sind als „von Hand“ gekennzeichnet.
 */
export function IncomingManualHeader({ id, manual, editable, docType = "INVOICE", merged = null, prefill = false }: Props) {
  const router = useRouter();
  const uid = useId();
  const initial = useMemo(() => initialMask(manual, merged, prefill), [manual, merged, prefill]);
  const [s, setS] = useState<MaskState>(initial.state);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const marks = activeMarks(s, initial);
  const set = <K extends keyof MaskState>(k: K, v: MaskState[K]) => setS((cur) => ({ ...cur, [k]: v }));
  const markId = (f: MaskField) => `${uid}-${f}-mark`;
  const describedBy = (f: MaskField) => (marks[f] ? markId(f) : undefined);
  const mark = (field: MaskField): ReactNode => {
    const origin = marks[field];
    if (!origin) return null;
    const text = field === "iban" && merged?.ibanUnconfirmed ? `${ORIGIN_MARK[origin]} (unbestätigt)` : ORIGIN_MARK[origin];
    return (
      <span id={markId(field)} className="w-fit rounded bg-pen/10 px-1.5 py-0.5 text-xs font-normal text-ink-soft">
        {text}
      </span>
    );
  };

  async function send(value: unknown, extractionId?: string) {
    setBusy(true);
    setError(null);
    try {
      const r = await updateIncomingAction(id, { manual: value, ...(extractionId ? { extractionId } : {}) });
      if (!r.ok) setError(r.error);
      else {
        // Der Block klappt nach dem Speichern zu: Der Fokus geht auf die Zusammenfassung des Belegs.
        document.getElementById("beleg-kurz")?.focus();
        router.refresh();
      }
    } catch {
      setError("Die Angaben konnten nicht gespeichert werden.");
    } finally {
      setBusy(false);
    }
  }

  function save() {
    const r = maskToManual(s);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    void send(r.manual, initial.extractionId ?? undefined);
  }

  const hints = prefill && merged ? merged.hints : [];
  const unplausible = prefill && merged !== null && !merged.plausible && !hints.includes("SUM_MISMATCH");
  const optionalOpen = OPTIONAL_FIELDS.some((f) => initial.origins[f] !== undefined) || (initial.state.iban !== "" && !initial.state.ibanConfirmed);
  const ibanOpen = s.iban.trim() !== "" && !s.ibanConfirmed;
  const addRow = () => setS((cur) => (cur.taxes.length >= MAX_MASK_TAX_ROWS ? cur : { ...cur, taxes: [...cur.taxes, { rate: "", net: "", tax: "" }] }));

  return (
    <section aria-label="Angaben zum Beleg" className="space-y-3 rounded-md border border-rule bg-paper p-4 text-sm">
      <h2 className="text-base font-medium text-ink">Angaben zum Beleg</h2>
      <p className="text-xs text-ink-muted">Diese Angaben stehen nicht lesbar in der Datei. Sie werden als von Hand eingetragen gekennzeichnet, die Originaldatei bleibt unverändert.</p>
      {!editable ? (
        <div className="space-y-1 text-ink-soft">
          <p className="text-xs text-ink-muted">Gesperrt — zuerst zurücksetzen.</p>
          {manual ? (
            <p className="break-words">
              {manual.supplierName} · {manual.number ? `Nr. ${manual.number} · ` : ""}{formatIsoDay(manual.issueDate)} · {formatIncomingMoney(manual.grossCents, manual.currency)}
              {manual.dueDate ? ` · fällig ${formatIsoDay(manual.dueDate)}` : ""} <span className="text-ink-muted">(von Hand)</span>
            </p>
          ) : (
            <p>Keine Angaben erfasst.</p>
          )}
        </div>
      ) : (
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          {Object.keys(initial.origins).length > 0 ? (
            <p role="note" className="rounded-md border border-seal/30 bg-seal/10 px-3 py-2 text-ink sm:col-span-2">
              Die markierten Felder sind Vorschläge aus dem Auslesen und noch nicht übernommen. Bitte mit dem Beleg abgleichen; erst „Angaben speichern“ übernimmt sie.
            </p>
          ) : null}
          {hints.length > 0 || unplausible ? (
            <ul aria-label="Hinweise zum Auslesen" className="list-disc space-y-1 rounded-md border border-red-300 bg-red-50 py-2 pr-3 pl-7 text-red-900 sm:col-span-2">
              {hints.map((h) => (
                <li key={h}>{extractionHintText(h)}</li>
              ))}
              {unplausible ? <li>Das Ergebnis ist nicht ganz stimmig. Bitte die Angaben am Beleg prüfen.</li> : null}
            </ul>
          ) : null}

          <label className="flex flex-col gap-1 sm:col-span-2">
            <span className="font-medium text-ink-soft">Lieferant</span>
            <input className={inputCls} required maxLength={200} value={s.supplierName} aria-describedby={describedBy("supplierName")} onChange={(e) => set("supplierName", e.target.value)} />
            {mark("supplierName")}
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium text-ink-soft">{numberRequiredFor(docType) ? "Belegnummer" : "Belegnummer (optional)"}</span>
            <input className={inputCls} required={numberRequiredFor(docType)} maxLength={100} value={s.number} aria-describedby={describedBy("number")} onChange={(e) => set("number", e.target.value)} />
            {mark("number")}
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium text-ink-soft">Belegdatum</span>
            <input type="date" className={inputCls} required value={s.issueDate} aria-describedby={describedBy("issueDate")} onChange={(e) => set("issueDate", e.target.value)} />
            {mark("issueDate")}
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium text-ink-soft">Bruttobetrag</span>
            <input className={inputCls} required inputMode="decimal" value={s.gross} aria-describedby={describedBy("gross")} onChange={(e) => set("gross", e.target.value)} />
            {mark("gross")}
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium text-ink-soft">Währung</span>
            <input className={inputCls} required maxLength={3} value={s.currency} aria-describedby={describedBy("currency")} onChange={(e) => set("currency", e.target.value.toUpperCase())} />
            {mark("currency")}
          </label>

          {/* Offen, sobald darin ein Vorschlag oder eine unbestaetigte IBAN steht: Nichts wird ungesehen gespeichert. */}
          <details open={optionalOpen} className="sm:col-span-2">
            <summary className="w-fit cursor-pointer font-medium text-ink-soft hover:text-ink">Weitere Angaben (optional)</summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1">
                <span className="font-medium text-ink-soft">Fällig am (optional)</span>
                <input type="date" className={inputCls} value={s.dueDate} aria-describedby={describedBy("dueDate")} onChange={(e) => set("dueDate", e.target.value)} />
                {mark("dueDate")}
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-medium text-ink-soft">USt-IdNr. des Lieferanten (optional)</span>
                <input className={inputCls} maxLength={20} value={s.supplierVatId} aria-describedby={describedBy("supplierVatId")} onChange={(e) => set("supplierVatId", e.target.value)} />
                {mark("supplierVatId")}
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-medium text-ink-soft">Netto (optional)</span>
                <input className={inputCls} inputMode="decimal" value={s.net} aria-describedby={describedBy("net")} onChange={(e) => set("net", e.target.value)} />
                {mark("net")}
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-medium text-ink-soft">Steuer (optional)</span>
                <input className={inputCls} inputMode="decimal" value={s.tax} aria-describedby={describedBy("tax")} onChange={(e) => set("tax", e.target.value)} />
                {mark("tax")}
              </label>
              <fieldset className="min-w-0 space-y-2 sm:col-span-2" aria-describedby={describedBy("taxes")}>
                <legend className="font-medium text-ink-soft">Steuer je Satz (optional, höchstens {MAX_MASK_TAX_ROWS})</legend>
                {mark("taxes")}
                {s.taxes.map((t, i) => (
                  <div key={i} className="grid grid-cols-3 items-end gap-2 [&_input]:min-w-0">
                    <label className="flex flex-col gap-1">
                      <span className="text-xs text-ink-muted">Satz in %</span>
                      <input className={inputCls} inputMode="decimal" value={t.rate} onChange={(e) => setS((c) => ({ ...c, taxes: c.taxes.map((x, j) => (j === i ? { ...x, rate: e.target.value } : x)) }))} />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-xs text-ink-muted">Netto</span>
                      <input className={inputCls} inputMode="decimal" value={t.net} onChange={(e) => setS((c) => ({ ...c, taxes: c.taxes.map((x, j) => (j === i ? { ...x, net: e.target.value } : x)) }))} />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-xs text-ink-muted">Steuer</span>
                      <input className={inputCls} inputMode="decimal" value={t.tax} onChange={(e) => setS((c) => ({ ...c, taxes: c.taxes.map((x, j) => (j === i ? { ...x, tax: e.target.value } : x)) }))} />
                    </label>
                    <Button variant="quiet" size="sm" className="col-span-3 justify-self-end" aria-label={`Steuersatz ${i + 1} entfernen`} onClick={() => setS((c) => ({ ...c, taxes: c.taxes.filter((_, j) => j !== i) }))}>
                      Entfernen
                    </Button>
                  </div>
                ))}
                {s.taxes.length < MAX_MASK_TAX_ROWS ? (
                  <Button variant="quiet" onClick={addRow}>
                    Steuersatz hinzufügen
                  </Button>
                ) : null}
              </fieldset>

              <div className="flex flex-col gap-1 sm:col-span-2">
                <label className="flex flex-col gap-1">
                  <span className="font-medium text-ink-soft">IBAN des Lieferanten (optional)</span>
                  <input
                    className={inputCls}
                    maxLength={42}
                    autoComplete="off"
                    value={s.iban}
                    aria-describedby={[describedBy("iban"), ibanOpen ? `${uid}-iban-note` : undefined].filter(Boolean).join(" ") || undefined}
                    onChange={(e) => setS((cur) => ({ ...cur, iban: e.target.value, ibanConfirmed: ibanConfirmedAfterEdit(e.target.value, initial) }))}
                  />
                  {mark("iban")}
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={s.ibanConfirmed} disabled={s.iban.trim() === ""} onChange={(e) => set("ibanConfirmed", e.target.checked)} />
                  <span>IBAN mit dem Beleg abgeglichen</span>
                </label>
                {ibanOpen ? (
                  <p id={`${uid}-iban-note`} role="note" className="text-xs text-ink-muted">
                    {IBAN_UNCONFIRMED_NOTE}
                  </p>
                ) : null}
              </div>
            </div>
          </details>

          <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
            <Button variant="primary" type="submit" disabled={busy}>
              Angaben speichern
            </Button>
            {manual ? (
              <Button variant="quiet" disabled={busy} onClick={() => void send(null)}>
                Angaben zurücknehmen
              </Button>
            ) : null}
          </div>
        </form>
      )}
      <p role="alert" className={error ? "rounded-md border border-red-300 bg-red-50 px-3 py-2 text-red-900" : "sr-only"}>
        {error}
      </p>
    </section>
  );
}
