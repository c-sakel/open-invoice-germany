"use client";

/** Paket für die Datenüberlassung: Jahre wählen, erstellen, Fortschritt sehen, laden. Die Arbeit läuft auf dem Server weiter, auch wenn die Seite zu ist. */
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { removeAuditPackageAction, startAuditPackageAction } from "@/app/actions/audit-package";
import { inputCls } from "@/components/forms/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button, buttonClass } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";
import { PACKAGE_STEPS, packagePercent } from "@/domain/audit/package-steps";
import type { AuditPackage } from "@/domain/audit/packages";
import { dateTime } from "@/components/users/user-ui";
import { formatIsoDayDe } from "@/lib/iso-day";

const POLL_MS = 2_000;
/** Ein Paket fasst höchstens drei Jahre (src/schemas/audit.ts). */
const MAX_YEARS = 3;
const number = new Intl.NumberFormat("de-DE");

/** "2026", "2024 bis 2026" oder die Tage, wenn es keine ganzen Jahre sind. */
export function periodLabel(from: string, to: string, today = ""): string {
  const whole = from.endsWith("-01-01") && (to.endsWith("-12-31") || to === today);
  if (!whole) return `${formatIsoDayDe(from)} bis ${formatIsoDayDe(to)}`;
  return from.slice(0, 4) === to.slice(0, 4) ? from.slice(0, 4) : `${from.slice(0, 4)} bis ${to.slice(0, 4)}`;
}

export const packageSize = (kb: number): string => (kb < 1024 ? `${number.format(kb)} KB` : kb < 1024 * 1024 ? `${number.format(Math.round(kb / 1024))} MB` : `${new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 }).format(kb / 1024 / 1024)} GB`);

export function AuditPackagePanel({ packages, years, initialYear, today }: { packages: AuditPackage[]; years: number[]; initialYear: number; today: string }) {
  const router = useRouter();
  const { run, pending, note } = useAction();
  const [from, setFrom] = useState(initialYear);
  const [to, setTo] = useState(initialYear);
  const [days, setDays] = useState<{ from: string; to: string } | null>(null);
  // Zwischenstand seit dem letzten Laden der Seite; danach gilt wieder, was die Seite liefert.
  const [live, setLive] = useState<{ base: AuditPackage[]; list: AuditPackage[] } | null>(null);
  const list = live?.base === packages ? live.list : packages;
  const running = list.find((p) => p.status === "RUNNING");
  const busy = running !== undefined;

  useEffect(() => {
    if (!busy) return;
    let gone = false;
    const timer = setInterval(async () => {
      try {
        const res = await fetch("/api/settings/audit/packages", { cache: "no-store" });
        if (!res.ok) return;
        const next = ((await res.json()) as { packages: AuditPackage[] }).packages;
        if (gone) return;
        if (next.some((p) => p.status === "RUNNING")) setLive({ base: packages, list: next });
        else router.refresh();
      } catch {
        // Netzfehler: beim nächsten Mal wieder.
      }
    }, POLL_MS);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [busy, packages, router]);

  const range = days ?? { from: `${from}-01-01`, to: `${to}-12-31` < today ? `${to}-12-31` : today };
  const tooLong = days === null && to - from >= MAX_YEARS;

  return (
    <div className="space-y-5">
      <ActionNote note={note} />
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => startAuditPackageAction(range));
        }}
      >
        {days ? (
          <div className="grid max-w-md gap-4 sm:grid-cols-2">
            {([["from", "Von"], ["to", "Bis"]] as const).map(([key, label]) => (
              <label key={key} className="flex flex-col gap-1 text-sm">
                <span className="font-medium text-ink-soft">{label}</span>
                <input type="date" required className={inputCls} value={days[key]} onChange={(e) => setDays({ ...days, [key]: e.target.value })} />
              </label>
            ))}
          </div>
        ) : (
          <div className="grid max-w-md grid-cols-2 gap-4">
            <YearSelect label="Erstes Jahr" years={years} value={from} onChange={(y) => { setFrom(y); if (to < y) setTo(y); }} />
            <YearSelect label="Letztes Jahr" years={years} value={to} onChange={(y) => { setTo(y); if (from > y) setFrom(y); }} />
          </div>
        )}
        {tooLong && <p className="text-sm text-seal">Ein Paket fasst höchstens drei Jahre. Erstelle für die übrigen Jahre ein zweites Paket.</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="primary" disabled={pending || busy || tooLong}>
            {busy ? "Paket wird erstellt…" : "Paket erstellen"}
          </Button>
          <Button variant="quiet" onClick={() => setDays(days ? null : range)}>
            {days ? "Ganze Jahre wählen" : "Nur einen Teil des Jahres"}
          </Button>
        </div>
      </form>

      {running && <Progress pack={running} />}

      <div>
        <h3 className="text-sm font-semibold text-ink">Erstellte Pakete</h3>
        {list.every((p) => p.status === "RUNNING") ? (
          <p className="mt-2 text-sm text-ink-muted">Noch keins.</p>
        ) : (
          <ul className="mt-1 divide-y divide-rule">
            {list.filter((p) => p.status !== "RUNNING").map((p) => (
              <li key={p.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
                <div className="min-w-0 flex-1 basis-64">
                  <p className="font-medium text-ink">{periodLabel(p.from, p.to)}</p>
                  {p.status === "READY" ? (
                    <>
                      <p className="text-ink-muted">
                        Erstellt am {dateTime(p.createdAt)}, {number.format(p.invoices ?? 0)} {p.invoices === 1 ? "Rechnung" : "Rechnungen"}, {packageSize(p.sizeKb ?? 0)}
                      </p>
                      <p className="text-ink-muted">{p.availableUntil ? `Liegt bereit bis ${formatIsoDayDe(p.availableUntil.slice(0, 10))}.` : "Die Datei ist entfernt. Du kannst das Paket neu erstellen."}</p>
                      <details className="text-ink-muted">
                        <summary className="inline-flex min-h-8 cursor-pointer items-center hover:text-ink">Prüfsumme</summary>
                        <p className="break-all font-mono text-xs">SHA-256: {p.sha256}</p>
                        <p className="mt-1">Damit lässt sich zeigen, dass die Datei seit dem Erstellen unverändert ist.</p>
                      </details>
                    </>
                  ) : (
                    <p className="text-stamp">{p.error ?? "Das hat nicht geklappt."}</p>
                  )}
                </div>
                {p.availableUntil && (
                  <div className="flex flex-wrap gap-1">
                    <a href={`/api/settings/audit/packages/${p.id}/file`} download className={buttonClass("secondary", "sm")}>
                      Herunterladen
                    </a>
                    <Button variant="quiet" size="sm" disabled={pending} onClick={() => run(() => removeAuditPackageAction(p.id))}>
                      Datei entfernen
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function YearSelect({ label, years, value, onChange }: { label: string; years: number[]; value: number; onChange: (year: number) => void }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium text-ink-soft">{label}</span>
      <select className={inputCls} value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {years.map((y) => (
          <option key={y} value={y}>
            {y}
          </option>
        ))}
      </select>
    </label>
  );
}

function Progress({ pack }: { pack: AuditPackage }) {
  const percent = packagePercent(pack.step, pack.done, pack.total);
  return (
    <div className="rounded-md bg-well p-4 text-sm">
      <p role="status" className="font-medium text-ink">
        Paket {periodLabel(pack.from, pack.to)}: {pack.step ?? PACKAGE_STEPS[0]}
        {pack.total > 0 && <span className="font-normal text-ink-muted">, {number.format(pack.done)} von {number.format(pack.total)}</span>}
      </p>
      <div role="progressbar" aria-label="Fortschritt" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mt-2 h-2 overflow-hidden rounded-full bg-sheet">
        <div className="h-full rounded-full bg-pen-fill transition-[width] duration-500" style={{ width: `${percent}%` }} />
      </div>
      <p className="mt-2 text-ink-muted">Du kannst die Seite schließen. Das Paket entsteht weiter und liegt danach hier bereit.</p>
    </div>
  );
}
