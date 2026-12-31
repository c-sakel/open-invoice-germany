"use client";

/** Lagerorte anlegen (einzeln oder als Reihe), aendern und archivieren. */
import { useActionState, useState } from "react";
import { archiveLocationAction, createLocationSeriesAction, saveLocationAction } from "@/app/actions/stock";
import type { ActionResult } from "@/app/actions/result";
import { ActionForm } from "@/components/forms/ActionForm";
import { ErrorBanner, inputCls, SubmitButton, TextField } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { locationSeries, suggestLocationCode } from "@/lib/label/location-code";

const START: ActionResult = { ok: false };

function Done({ state }: { state: ActionResult }) {
  return state.ok && state.message ? (
    <p role="status" className="rounded-md bg-pen-wash p-3 text-sm text-ink">
      {state.message}
    </p>
  ) : (
    <ErrorBanner message={state.error} />
  );
}

export interface LocationData {
  id: string;
  name: string;
  code: string;
  note: string | null;
  isArchived: boolean;
}

/** Name und Code; der Code wird aus dem Namen vorgeschlagen, bis jemand ihn selbst aendert. */
export function LocationForm({ location }: { location?: LocationData }) {
  const [state, action] = useActionState(saveLocationAction, START);
  const [suggested, setSuggested] = useState("");
  const [ownCode, setOwnCode] = useState(location !== undefined);
  return (
    <ActionForm
      action={action}
      state={state}
      className="space-y-4"
      onReset={() => {
        setSuggested("");
        setOwnCode(location !== undefined);
      }}
    >
      <Done state={state} />
      {location && <input type="hidden" name="id" value={location.id} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Name" name="name" required maxLength={80} defaultValue={location?.name} placeholder="Regal A, Fach 1" onChange={(e) => !ownCode && setSuggested(suggestLocationCode(e.target.value))} />
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-ink-soft">Code</span>
          {/* key: ein neuer Vorschlag ersetzt den alten; nach einer eigenen Eingabe kommt keiner mehr. */}
          <input key={suggested} className={`${inputCls} uppercase`} name="code" maxLength={20} required autoCapitalize="characters" autoComplete="off" defaultValue={location?.code ?? suggested} onChange={() => setOwnCode(true)} placeholder="RAF-1" />
          <span className="text-xs text-ink-muted">Steht auf dem Etikett und im Strichcode.</span>
        </label>
        <TextField label="Notiz" name="note" maxLength={200} defaultValue={location?.note} className="sm:col-span-2" />
      </div>
      <SubmitButton>{location ? "Speichern" : "Lagerort anlegen"}</SubmitButton>
    </ActionForm>
  );
}

/** Mehrere Orte auf einmal, mit Vorschau der ersten und letzten Bezeichnung. */
export function LocationSeriesForm() {
  const [state, action] = useActionState(createLocationSeriesAction, START);
  const [v, setV] = useState({ name: "", codePrefix: "", from: "1", to: "12" });
  const field = (key: keyof typeof v, label: string, extra: React.ComponentProps<"input"> = {}) => (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium text-ink-soft">{label}</span>
      <input className={inputCls} name={key} autoComplete="off" value={v[key]} onChange={(e) => setV({ ...v, [key]: e.target.value })} {...extra} />
    </label>
  );
  const from = Number(v.from);
  const to = Number(v.to);
  const ok = v.name.trim() !== "" && Number.isInteger(from) && Number.isInteger(to) && v.from !== "" && v.to !== "" && to >= from;
  const [first] = ok ? locationSeries({ name: v.name.trim(), codePrefix: v.codePrefix, from, to: from }) : [];
  const last = ok ? locationSeries({ name: v.name.trim(), codePrefix: v.codePrefix, from: to, to })[0] : undefined;
  return (
    <ActionForm action={action} state={state} className="space-y-4" onReset={() => setV((now) => ({ ...now, name: "", codePrefix: "" }))}>
      <Done state={state} />
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <div className="col-span-2">{field("name", "Name ohne Nummer", { placeholder: "Regal A, Fach", required: true, maxLength: 70 })}</div>
        {field("from", "Von", { inputMode: "numeric", maxLength: 4, required: true })}
        {field("to", "Bis", { inputMode: "numeric", maxLength: 4, required: true })}
        <div className="col-span-2">{field("codePrefix", "Code davor (freiwillig)", { placeholder: first?.code.replace(/-\d+$/, "") ?? "RAF", maxLength: 14 })}</div>
      </div>
      {first && last && (
        <p className="text-sm text-ink-soft">
          Angelegt wird: <span className="font-medium text-ink">{first.name}</span> ({first.code}){from !== to && <> bis <span className="font-medium text-ink">{last.name}</span> ({last.code})</>}
        </p>
      )}
      <SubmitButton>{ok ? `${to - from + 1} Lagerorte anlegen` : "Lagerorte anlegen"}</SubmitButton>
    </ActionForm>
  );
}

export function ArchiveLocationForm({ location }: { location: LocationData }) {
  const [state, action, pending] = useActionState(archiveLocationAction, START);
  return (
    <ActionForm action={action} state={state} className="space-y-3">
      <ErrorBanner message={state.error} />
      <input type="hidden" name="id" value={location.id} />
      <input type="hidden" name="archived" value={location.isArchived ? "0" : "1"} />
      <Button type="submit" variant="secondary" size="sm" disabled={pending}>
        {location.isArchived ? "Wieder benutzen" : "Archivieren"}
      </Button>
    </ActionForm>
  );
}
