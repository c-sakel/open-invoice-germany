"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { extendChartAction, setFiscalYearVatAction, setZmPeriodAction } from "@/app/actions/accounting-asset";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";
import { FISCAL_VAT_PERIODS, ZM_PERIODS, type ZmPeriod } from "@/schemas/accounting-report";
import type { ReportSettingsDto, VatYearDto } from "./asset/asset-core";
import { parseEuroInput } from "./accounting-ui";
import { VAT_PERIOD_LABEL } from "./accounting-ui";

const ZM_LABEL: Readonly<Record<ZmPeriod, string>> = { MONTH: "Monatlich", QUARTER: "Vierteljährlich" };

export const LOCKED_TEXT =
  "Nach der ersten als übermittelt markierten Meldung des Jahres sind Zeitraum und Dauerfrist gesperrt. Die festgesetzte Sondervorauszahlung bleibt mit Begründung änderbar.";

function centsToInput(cents: number | null): string {
  if (cents === null) return "";
  const neg = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${neg}${Math.floor(abs / 100)},${String(abs % 100).padStart(2, "0")}`;
}

interface Props {
  initial: ReportSettingsDto;
  enabled: boolean;
  /** Idempotenz-Id fuer „Kontenplan ergaenzen“ (UUID, serverseitig erzeugt). */
  initialKey: string;
}

/** Meldeeinstellungen: Umsatzsteuer je Jahr (Zeitraum, Dauerfrist, Sondervorauszahlung), ZM-Zeitraum, Kontenplan ergaenzen. */
export function ReportSettingsPanel({ initial, enabled, initialKey }: Props) {
  return (
    <div className="space-y-4">
      <Card title="Umsatzsteuer je Jahr">
        <p className="mb-3 text-xs text-ink-muted">Voranmeldungszeitraum und Dauerfristverlängerung gelten je Jahr. Die Sondervorauszahlung gibt es nur bei monatlicher Voranmeldung mit Dauerfristverlängerung.</p>
        {!enabled && <p className="mb-3 text-sm text-ink-muted">Änderungen sind erst bei eingeschalteter Buchhaltung möglich.</p>}
        {initial.years.length === 0 ? <p className="text-sm text-ink-muted">Kein Geschäftsjahr angelegt.</p> : (
          <ul className="divide-y divide-rule">
            {initial.years.map((y) => (
              <YearVatForm key={y.year} initial={y} enabled={enabled} />
            ))}
          </ul>
        )}
      </Card>
      <ZmPeriodCard initial={initial.zmPeriod} enabled={enabled} />
      <ChartExtendCard enabled={enabled} initialKey={initialKey} />
    </div>
  );
}

function YearVatForm({ initial, enabled }: { initial: VatYearDto; enabled: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [saved, setSaved] = useState(initial);
  const [vatPeriod, setVatPeriod] = useState(initial.vatPeriod);
  const [ext, setExt] = useState(initial.permanentExtension);
  const [svz, setSvz] = useState(centsToInput(initial.specialPrepaymentCents));
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const withPrepayment = vatPeriod === "MONTH" && ext;
  const svzCents = svz.trim() === "" ? null : parseEuroInput(svz);

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(null);
    if (withPrepayment && svz.trim() !== "" && svzCents === null) return setError("Sondervorauszahlung: Betrag in vollen Euro angeben, z. B. 1.234.");
    if (withPrepayment && svzCents !== null && svzCents % 100 !== 0) return setError("Sondervorauszahlung: nur volle Euro (Kennzahl 38 hat keine Cent-Spalte).");
    const changedSvz = withPrepayment && svzCents !== saved.specialPrepaymentCents;
    if (saved.locked && changedSvz && reason.trim().length < 10) return setError("Begründung: 10 bis 500 Zeichen (abweichende Festsetzung).");
    const payload = {
      year: saved.year,
      vatPeriod,
      permanentExtension: vatPeriod === "NONE" ? false : ext,
      ...(withPrepayment && svzCents !== null ? { specialPrepaymentCents: svzCents } : {}),
      ...(saved.locked && reason.trim() !== "" ? { reason: reason.trim() } : {}),
    };
    start(async () => {
      let r;
      try {
        r = await setFiscalYearVatAction(payload);
      } catch {
        return setError("Die Anfrage ist fehlgeschlagen. Bitte erneut absenden.");
      }
      if (!r.ok) return setError(r.error);
      setSaved(r.data);
      setReason("");
      setDone(`Einstellungen ${r.data.year} gespeichert.`);
      router.refresh();
    });
  }

  return (
    <li className="py-3">
      <form onSubmit={submit} className="space-y-3 text-sm" aria-label={`Umsatzsteuer ${saved.year}`}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="font-semibold">{saved.year}</span>
          {saved.fromSettings.vatPeriod && <span className="text-xs text-ink-muted">Zeitraum aus den Firmeneinstellungen</span>}
        </div>
        {saved.locked && <p className="text-xs text-ink-muted">{LOCKED_TEXT}</p>}
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-ink-muted">Voranmeldungszeitraum</span>
            <select value={vatPeriod} disabled={saved.locked || busy || !enabled} onChange={(e) => setVatPeriod(FISCAL_VAT_PERIODS.find((p) => p === e.target.value) ?? "MONTH")} className={inputCls}>
              {FISCAL_VAT_PERIODS.map((p) => (
                <option key={p} value={p}>
                  {VAT_PERIOD_LABEL[p]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 self-end pb-2">
            <input type="checkbox" className="h-4 w-4" checked={vatPeriod !== "NONE" && ext} disabled={saved.locked || busy || !enabled || vatPeriod === "NONE"} onChange={(e) => setExt(e.target.checked)} />
            <span>Dauerfristverlängerung</span>
          </label>
          {withPrepayment && (
            <label className="flex flex-col gap-1">
              <span className="text-xs text-ink-muted">Festgesetzte Sondervorauszahlung (volle Euro)</span>
              <input inputMode="decimal" value={svz} disabled={busy || !enabled} onChange={(e) => setSvz(e.target.value)} placeholder="0" className={`${inputCls} text-right`} />
            </label>
          )}
        </div>
        {withPrepayment && (
          <div className="space-y-1 text-xs text-ink-muted">
            {saved.suggestion ? (
              <p>
                {`Vorschlag aus dem Vorjahr: ${formatCents(saved.suggestion.cents)} (ein Elftel von ${formatCents(saved.suggestion.line8Cents)}). `}
                <button type="button" className="font-medium text-pen hover:underline" disabled={busy || !enabled} onClick={() => setSvz(centsToInput(saved.suggestion?.cents ?? null))}>
                  Vorschlag übernehmen
                </button>
              </p>
            ) : (
              <p>{saved.suggestionMissing ? `Kein Vorschlag möglich: ${saved.suggestionMissing}. Bitte den festgesetzten Betrag eintragen.` : "Bitte den festgesetzten Betrag eintragen."}</p>
            )}
            {saved.roundingNote && <p>{saved.roundingNote}</p>}
          </div>
        )}
        {saved.locked && withPrepayment && (
          <label className="flex flex-col gap-1">
            <span className="text-xs text-ink-muted">Begründung bei Änderung der Sondervorauszahlung (abweichende Festsetzung, 10 bis 500 Zeichen)</span>
            <input value={reason} maxLength={500} disabled={busy || !enabled} onChange={(e) => setReason(e.target.value)} className={inputCls} />
          </label>
        )}
        <ErrorBanner message={error ?? undefined} />
        {done && (
          <p role="status" className="text-sm text-seal">
            {done}
          </p>
        )}
        <Button type="submit" variant="secondary" disabled={busy || !enabled}>
          {busy ? "Speichert…" : "Speichern"}
        </Button>
      </form>
    </li>
  );
}

function ZmPeriodCard({ initial, enabled }: { initial: ZmPeriod | null; enabled: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [value, setValue] = useState<ZmPeriod | "">(initial ?? "");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(null);
    if (value === "") return setError("Bitte den Meldezeitraum wählen.");
    start(async () => {
      let r;
      try {
        r = await setZmPeriodAction({ zmPeriod: value });
      } catch {
        return setError("Die Anfrage ist fehlgeschlagen. Bitte erneut absenden.");
      }
      if (!r.ok) return setError(r.error);
      setDone("Meldezeitraum gespeichert.");
      router.refresh();
    });
  }

  return (
    <Card title="Zusammenfassende Meldung">
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3 text-sm" aria-label="Meldezeitraum">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-ink-muted">Meldezeitraum</span>
          <select value={value} disabled={busy || !enabled} onChange={(e) => setValue(ZM_PERIODS.find((p) => p === e.target.value) ?? "")} className={inputCls}>
            <option value="" disabled>
              Nicht festgelegt
            </option>
            {ZM_PERIODS.map((p) => (
              <option key={p} value={p}>
                {ZM_LABEL[p]}
              </option>
            ))}
          </select>
        </label>
        <Button type="submit" variant="secondary" disabled={busy || !enabled}>
          {busy ? "Speichert…" : "Speichern"}
        </Button>
      </form>
      <ErrorBanner message={error ?? undefined} />
      {done && (
        <p role="status" className="mt-2 text-sm text-seal">
          {done}
        </p>
      )}
    </Card>
  );
}

function ChartExtendCard({ enabled, initialKey }: { enabled: boolean; initialKey: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [key, setKey] = useState(initialKey);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  function run() {
    setError(null);
    setDone(null);
    start(async () => {
      let r;
      try {
        r = await extendChartAction({ idempotencyKey: key });
      } catch {
        return setError("Die Anfrage ist fehlgeschlagen. Bitte erneut absenden.");
      }
      if (!r.ok) return setError(r.error);
      setDone(r.data.accountsCreated + r.data.categoriesCreated === 0 ? "Der Kontenplan war bereits vollständig." : `Angelegt: ${r.data.accountsCreated} Konten, ${r.data.categoriesCreated} Kategorien.`);
      setKey(newUuid());
      router.refresh();
    });
  }

  return (
    <Card title="Kontenplan">
      <p className="mb-3 text-sm text-ink-soft">Legt die seit der Einrichtung hinzugekommenen Standardkonten und Kategorien (Anlagen, AfA, Wertabgaben) an. Vorhandene Konten und Kategorien bleiben unverändert.</p>
      <Button variant="secondary" disabled={busy || !enabled} onClick={run}>
        {busy ? "Übernimmt…" : "Neue Standardkonten übernehmen"}
      </Button>
      <ErrorBanner message={error ?? undefined} />
      {done && (
        <p role="status" className="mt-2 text-sm text-seal">
          {done}
        </p>
      )}
    </Card>
  );
}
