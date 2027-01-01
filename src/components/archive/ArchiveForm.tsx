"use client";

import { useState } from "react";
import { saveExternalArchiveAction } from "@/app/actions/external-archive";
import { inputCls } from "@/components/forms/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";
import type { ArchiveLockMode } from "@/domain/external-archive/types";
import { ARCHIVE_PROVIDERS, type ArchiveProvider } from "@/schemas/external-archive";
import { LOCK_TEXT, PROVIDER_SETUP } from "./setup-texts";

export interface ArchiveFormValues {
  provider: ArchiveProvider;
  endpoint: string;
  region: string;
  bucket: string;
  folder: string;
  lockMode: ArchiveLockMode;
}

const LOCKS: readonly ArchiveLockMode[] = ["COMPLIANCE", "GOVERNANCE", "NONE"];

function Field({ label, hint, ...input }: { label: string; hint?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="flex flex-col gap-1">
      <span className="font-medium text-ink-soft">{label}</span>
      <input className={inputCls} autoCapitalize="none" spellCheck={false} {...input} />
      {hint && <span className="text-xs text-ink-muted">{hint}</span>}
    </label>
  );
}

/** Speicher eintragen; gespeichert wird erst, wenn Ablegen, Zuruecklesen und der Loeschschutz geklappt haben. `existing` = aendern. */
export function ArchiveForm({ existing }: { existing?: ArchiveFormValues }) {
  const { run, pending, note } = useAction();
  const [v, setV] = useState<ArchiveFormValues>(existing ?? { provider: "HETZNER", endpoint: PROVIDER_SETUP.HETZNER.endpoint, region: PROVIDER_SETUP.HETZNER.region, bucket: "", folder: "", lockMode: "COMPLIANCE" });
  const [accessKey, setAccessKey] = useState("");
  const [secretKey, setSecretKey] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const setup = PROVIDER_SETUP[v.provider];
  const set = (patch: Partial<ArchiveFormValues>): void => setV((cur) => ({ ...cur, ...patch }));
  const moves = existing !== undefined && (v.endpoint.trim().replace(/\/+$/, "") !== existing.endpoint || v.bucket.trim() !== existing.bucket || v.folder.trim().replace(/^\/+|\/+$/g, "") !== existing.folder);

  const stricter = existing !== undefined && LOCKS.indexOf(v.lockMode) < LOCKS.indexOf(existing.lockMode);

  return (
    <form
      className="space-y-6 text-sm"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () => saveExternalArchiveAction({ ...v, accessKey, secretKey, confirmed }),
          (res) => {
            if (!res.ok) return;
            setSecretKey("");
            setAccessKey("");
          },
        );
      }}
    >
      <fieldset className="space-y-3">
        <legend className="mb-2 font-semibold text-ink">1. Wo soll das Archiv liegen?</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {ARCHIVE_PROVIDERS.map((p) => (
            <label key={p} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] px-3.5 ring-1 ring-inset ring-rule hover:bg-well has-checked:bg-pen-wash has-checked:ring-pen">
              <input type="radio" name="archiveProvider" checked={v.provider === p} onChange={() => set({ provider: p, endpoint: PROVIDER_SETUP[p].endpoint, region: PROVIDER_SETUP[p].region })} />
              <span className="font-medium">{PROVIDER_SETUP[p].name}</span>
            </label>
          ))}
        </div>
        <ol className="list-decimal space-y-1 pl-5 text-ink-soft">
          {setup.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="mb-2 font-semibold text-ink">2. Zugang eintragen</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Adresse" value={v.endpoint} onChange={(e) => set({ endpoint: e.target.value })} required maxLength={300} placeholder="https://s3.example.com" inputMode="url" hint={setup.endpointHint} />
          <Field label="Region" value={v.region} onChange={(e) => set({ region: e.target.value })} required maxLength={40} placeholder="eu-central-1" />
          <Field label="Name des Buckets" value={v.bucket} onChange={(e) => set({ bucket: e.target.value })} required maxLength={63} placeholder="meine-firma-archiv" />
          <Field label="Ordner (freiwillig)" value={v.folder} onChange={(e) => set({ folder: e.target.value })} maxLength={100} placeholder="rechnungen" hint="Nur nötig, wenn im Bucket noch anderes liegt." />
          <Field label="Zugangsschlüssel (Access Key)" value={accessKey} onChange={(e) => setAccessKey(e.target.value)} required maxLength={300} autoComplete="off" />
          <Field label="Geheimnis (Secret Key)" type="password" value={secretKey} onChange={(e) => setSecretKey(e.target.value)} required maxLength={300} autoComplete="new-password" />
        </div>
        <p className="text-xs text-ink-muted">Der Zugang wird verschlüsselt gespeichert und nie wieder angezeigt.</p>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="mb-2 font-semibold text-ink">3. Wie fest soll der Schutz sein?</legend>
        {LOCKS.map((m) => (
          <label key={m} className="flex min-h-10 cursor-pointer items-start gap-2.5">
            <input type="radio" name="archiveLock" className="mt-1" checked={v.lockMode === m} onChange={() => set({ lockMode: m })} />
            <span>
              <span className="font-medium">{LOCK_TEXT[m].label}</span>
              <span className="block text-ink-soft">{LOCK_TEXT[m].hint}</span>
            </span>
          </label>
        ))}
        {v.lockMode === "COMPLIANCE" && (
          <label className="flex cursor-pointer items-start gap-2.5 rounded-md bg-well p-3">
            <input type="checkbox" className="mt-1" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} required />
            <span>Mir ist klar: Die Dateien bleiben 6 bis 10 Jahre im Speicher und kosten so lange Speicherplatz. Vorher löschen kann sie niemand.</span>
          </label>
        )}
      </fieldset>

      {stricter && !moves && <p className="rounded-md bg-well p-3">Strengerer Schutz: Alle Dateien werden noch einmal abgelegt, dieses Mal so gesperrt.</p>}
      {moves && <p className="rounded-md bg-well p-3">Anderer Ort: Alle Dateien werden dorthin neu kopiert. Was am alten Ort liegt, bleibt dort bis zum Ende der Frist.</p>}
      <ActionNote note={note} />
      <div className="space-y-2">
        <Button variant="primary" type="submit" disabled={pending}>
          {pending ? "Wird geprüft …" : existing ? "Prüfen und speichern" : "Prüfen und verbinden"}
        </Button>
        <p className="text-xs text-ink-muted">Beim Prüfen legt das Programm eine kleine Testdatei ab, liest sie zurück und versucht, sie zu löschen. Erst wenn der Speicher das Löschen ablehnt, gilt der Schutz.</p>
      </div>
    </form>
  );
}
