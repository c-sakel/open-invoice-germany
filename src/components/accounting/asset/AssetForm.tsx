"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createAssetAction } from "@/app/actions/accounting-asset";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";
import type { AssetCandidate } from "@/domain/accounting/asset/read";
import type { AssetGroup, AssetMethod, AssetSource } from "@/schemas/accounting-report";
import { ASSET_GROUPS } from "@/schemas/accounting-report";
import { dayLabel, entryNumber } from "../accounting-ui";
import {
  ACCOUNTING_DISCLAIMER,
  GROUP_LABEL,
  METHOD_LABEL,
  METHOD_LIMITS_TEXT,
  SOURCE_LABEL,
  buildAssetInput,
  maxRemainingMonths,
  parseEuroInput,
  suggestMethod,
  type AssetFormState,
} from "./asset-ui";

interface Props {
  accounts: readonly { id: string; number: number; name: string }[];
  candidates: readonly AssetCandidate[];
  /** Vorbelegte Buchungszeile (aus der Kandidatenliste). */
  presetLineId: string | null;
  /** Berliner Tag `JJJJ-MM-TT` als Obergrenze des Anschaffungstags. */
  today: string;
  /** Buchfuehrungsbeginn `JJJJ-MM-TT` (Vorgabe des Uebernahmemonats). */
  bookkeepingStart: string;
  /** Idempotenz-Id dieses Formularaufrufs (UUID); nach dem Anlegen erzeugt das Formular eine neue. */
  initialKey: string;
  enabled: boolean;
}

const SOURCES: readonly AssetSource[] = ["LINE", "MANUAL", "OPENING"];

/** Anlagegut anlegen: aus einer Buchungszeile, von Hand oder als Altbestand (echtes Kaufdatum, echte AK, Restbuchwert, Uebernahmemonat, Restmonate). */
export function AssetForm({ accounts, candidates, presetLineId, today, bookkeepingStart, initialKey, enabled }: Props) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [key, setKey] = useState(initialKey);
  const preset = presetLineId !== null && candidates.some((c) => c.lineId === presetLineId) ? presetLineId : "";
  const [s, setS] = useState<AssetFormState>({
    source: preset !== "" ? "LINE" : "MANUAL",
    name: "",
    group: "OFFICE",
    method: "LINEAR",
    usefulLife: "",
    accountId: accounts[0]?.id ?? "",
    acquisitionDate: "",
    cost: "",
    lineId: preset,
    takeoverMonth: "",
    openingBookValue: "",
    openingRemainingMonths: "",
  });
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const set = <K extends keyof AssetFormState>(k: K, v: AssetFormState[K]) => setS((p) => ({ ...p, [k]: v }));

  const line = candidates.find((c) => c.lineId === s.lineId);
  const costCents = s.source === "LINE" ? (line?.amountCents ?? null) : s.source === "MANUAL" ? parseEuroInput(s.cost) : null;
  const suggestion = costCents !== null && costCents >= 1 ? suggestMethod(costCents) : null;
  const allowed: readonly AssetMethod[] = s.source === "OPENING" ? ["LINEAR"] : (suggestion?.allowed ?? ["LINEAR", "GWG", "POOL"]);
  const method: AssetMethod = allowed.includes(s.method) ? s.method : (suggestion?.method ?? "LINEAR");
  const life = Number(s.usefulLife);
  const takeover = s.takeoverMonth !== "" ? s.takeoverMonth : bookkeepingStart.slice(0, 7);
  const maxRemaining = s.source === "OPENING" && s.acquisitionDate !== "" && Number.isInteger(life) && life > 0 ? maxRemainingMonths(s.acquisitionDate, takeover, life) : null;

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(null);
    const built = buildAssetInput({ ...s, method }, key, bookkeepingStart);
    if (!built.ok) return setError(built.error);
    start(async () => {
      let r;
      try {
        r = await createAssetAction(built.input);
      } catch {
        // Unklar, ob geschrieben wurde: gleicher Schluessel, der Server erkennt die Wiederholung.
        return setError("Die Anfrage ist fehlgeschlagen. Bitte erneut absenden.");
      }
      if (!r.ok) return setError(r.error);
      setDone(r.data.replayed ? `Dieses Anlagegut war schon angelegt: Nr. ${r.data.number}.` : `Anlagegut Nr. ${r.data.number} angelegt.`);
      setS((p) => ({ ...p, name: "", cost: "", lineId: "", openingBookValue: "", openingRemainingMonths: "" }));
      setKey(newUuid());
      router.refresh();
    });
  }

  const off = busy || !enabled;

  return (
    <form id="neu" onSubmit={submit} className="space-y-3" aria-label="Anlagegut anlegen">
      <input type="hidden" name="idempotencyKey" value={key} />
      <p className="text-xs text-ink-muted">{ACCOUNTING_DISCLAIMER}</p>
      <div role="radiogroup" aria-label="Quelle" className="flex flex-wrap gap-4 text-sm">
        {SOURCES.map((src) => (
          <label key={src} className="flex items-center gap-2">
            <input type="radio" name="source" checked={s.source === src} onChange={() => set("source", src)} />
            <span>{SOURCE_LABEL[src]}</span>
          </label>
        ))}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm sm:col-span-2">
          <span className="text-xs text-ink-muted">Bezeichnung</span>
          <input value={s.name} required maxLength={120} onChange={(e) => set("name", e.target.value)} className={inputCls} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">Gruppe</span>
          <select value={s.group} onChange={(e) => set("group", ASSET_GROUPS.find((g) => g === e.target.value) ?? "OFFICE")} className={inputCls}>
            {ASSET_GROUPS.map((g: AssetGroup) => (
              <option key={g} value={g}>
                {GROUP_LABEL[g]}
              </option>
            ))}
          </select>
        </label>

        <fieldset hidden={s.source !== "LINE"} disabled={s.source !== "LINE"} className={s.source === "LINE" ? "contents" : "hidden"}>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">Buchungszeile (Anschaffungskosten = Zeilenbetrag)</span>
            <select value={s.lineId} onChange={(e) => set("lineId", e.target.value)} className={inputCls}>
              <option value="">Bitte wählen</option>
              {candidates.map((c) => (
                <option key={c.lineId} value={c.lineId}>
                  {`${entryNumber(c.seq, c.fiscalYear)} · ${c.text} · ${formatCents(c.amountCents)}`}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">Anschaffungstag (optional, Vorgabe: Belegdatum{line ? ` ${dayLabel(line.documentDate)}` : ""})</span>
            <input type="date" value={s.acquisitionDate} max={today} onChange={(e) => set("acquisitionDate", e.target.value)} className={inputCls} />
          </label>
        </fieldset>

        <fieldset hidden={s.source !== "MANUAL"} disabled={s.source !== "MANUAL"} className={s.source === "MANUAL" ? "contents" : "hidden"}>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">Anschaffungstag</span>
            <input type="date" value={s.acquisitionDate} max={today} onChange={(e) => set("acquisitionDate", e.target.value)} className={inputCls} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">Anschaffungskosten netto</span>
            <input inputMode="decimal" value={s.cost} onChange={(e) => set("cost", e.target.value)} placeholder="0,00" className={`${inputCls} text-right`} />
          </label>
        </fieldset>

        <fieldset hidden={s.source !== "OPENING"} disabled={s.source !== "OPENING"} className={s.source === "OPENING" ? "contents" : "hidden"}>
          <p className="text-xs text-ink-muted sm:col-span-2">
            Altbestand: das echte Kaufdatum und die echten Anschaffungskosten eintragen. Abgeschrieben wird der Restbuchwert zum Übernahmetag über die Restmonate; die Eröffnungsbuchung entsteht am Übernahmetag.
          </p>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">Kaufdatum (echtes Anschaffungsdatum)</span>
            <input type="date" value={s.acquisitionDate} max={today} onChange={(e) => set("acquisitionDate", e.target.value)} className={inputCls} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">Echte Anschaffungskosten netto</span>
            <input inputMode="decimal" value={s.cost} onChange={(e) => set("cost", e.target.value)} placeholder="0,00" className={`${inputCls} text-right`} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">Restbuchwert zum Übernahmetag</span>
            <input inputMode="decimal" value={s.openingBookValue} onChange={(e) => set("openingBookValue", e.target.value)} placeholder="0,00" className={`${inputCls} text-right`} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">{`Übernahmemonat (Vorgabe: Buchführungsbeginn ${bookkeepingStart.slice(0, 7)})`}</span>
            <input type="month" value={s.takeoverMonth} onChange={(e) => set("takeoverMonth", e.target.value)} className={inputCls} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">{`Restmonate ab dem Übernahmemonat${maxRemaining !== null ? ` (höchstens ${Math.max(0, maxRemaining)})` : ""}`}</span>
            <input inputMode="numeric" value={s.openingRemainingMonths} onChange={(e) => set("openingRemainingMonths", e.target.value)} className={`${inputCls} text-right`} />
          </label>
        </fieldset>

        {s.source !== "LINE" && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">Anlagekonto</span>
            <select value={s.accountId} onChange={(e) => set("accountId", e.target.value)} className={inputCls}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {`${a.number} ${a.name}`}
                </option>
              ))}
            </select>
          </label>
        )}

        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">Abschreibungsmethode</span>
          <select value={method} onChange={(e) => set("method", allowed.find((m) => m === e.target.value) ?? "LINEAR")} className={inputCls}>
            {allowed.map((m) => (
              <option key={m} value={m}>
                {METHOD_LABEL[m]}
              </option>
            ))}
          </select>
        </label>
        {method === "LINEAR" && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">Nutzungsdauer in Monaten (laut AfA-Tabelle, nie geraten)</span>
            <input inputMode="numeric" value={s.usefulLife} onChange={(e) => set("usefulLife", e.target.value)} className={`${inputCls} text-right`} />
          </label>
        )}
      </div>
      <p className="text-xs text-ink-muted">{suggestion ? `Vorschlag: ${METHOD_LABEL[suggestion.method]}. ${suggestion.hint}` : null}</p>
      <p className="text-xs text-ink-muted">{METHOD_LIMITS_TEXT}</p>
      <ErrorBanner message={error ?? undefined} />
      {done && (
        <p role="status" className="text-sm text-seal">
          {done}
        </p>
      )}
      <Button type="submit" variant="primary" disabled={off || s.name.trim() === ""}>
        {busy ? "Legt an…" : "Anlagegut anlegen"}
      </Button>
    </form>
  );
}
