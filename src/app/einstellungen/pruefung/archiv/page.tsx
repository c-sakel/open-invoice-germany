import { ArchiveConnectionActions, ArchiveRestoreButton, ArchiveRetryButton, ArchiveRunButton } from "@/components/archive/ArchiveActions";
import { ArchiveForm } from "@/components/archive/ArchiveForm";
import { LOCK_TEXT, PROVIDER_SETUP } from "@/components/archive/setup-texts";
import { AuditTabs } from "@/components/settings/AuditTabs";
import { SettingsTabs } from "@/components/SettingsTabs";
import { TonePill } from "@/components/StatusBadge";
import { Card } from "@/components/ui/Card";
import { archiveView, type ArchiveView } from "@/domain/external-archive/status";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const dateTime = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" });
const num = (n: number): string => n.toLocaleString("de-DE");
const files = (n: number): string => (n === 1 ? "1 Datei" : `${num(n)} Dateien`);

const POINTS = [
  { title: "Ein zweiter Ort", text: "Fällt der Server aus oder wird er angegriffen, liegen deine Belege noch woanders." },
  { title: "Nicht löschbar", text: "Jede Datei ist bis zum Ende ihrer Aufbewahrungsfrist gesperrt, auch für dich." },
  { title: "Mit Nachweis", text: "Das Änderungsprotokoll und das Buchungsjournal gehen jeden Tag mit." },
] as const;

const CONTENTS = ["Rechnungen und Mahnungen, so wie sie verschickt wurden", "Belege aus dem Eingang, Einnahmen und Kontoauszüge", "Anhänge ausgestellter Belege", "Änderungsprotokoll, Buchungsjournal und Kontrollberichte", "Verfahrensdokumentation und Übergaben an DATEV"] as const;

function state(v: ArchiveView): { sign: string; cls: string; title: string; text: string } {
  const red = "bg-stamp-tint/12 text-stamp";
  if (v.trouble > 0) return { sign: "!", cls: red, title: `${files(v.trouble)} ${v.trouble === 1 ? "braucht" : "brauchen"} dich`, text: "Darunter steht, was nicht stimmt." };
  if (v.paused) return { sign: "i", cls: "bg-seal-tint/12 text-seal", title: "Angehalten", text: "Neue Belege werden gerade nicht kopiert." };
  if (v.error) return { sign: "!", cls: red, title: "Der Speicher macht Probleme", text: `${v.error} Das Programm versucht es von selbst weiter.` };
  if (v.stored === 0 && v.pending === 0) return { sign: "✓", cls: "bg-ledger-tint/12 text-ledger", title: "Verbunden", text: "Das Kopieren beginnt in wenigen Minuten von selbst." };
  if (v.pending > 0) return { sign: "✓", cls: "bg-ledger-tint/12 text-ledger", title: `${num(v.stored)} von ${files(v.stored + v.pending)} kopiert`, text: "Der Rest folgt von selbst im Hintergrund." };
  return { sign: "✓", cls: "bg-ledger-tint/12 text-ledger", title: `${files(v.stored)}, alles kopiert`, text: "Neue Belege kommen von selbst dazu." };
}

function Overview({ view }: { view: ArchiveView }) {
  const s = state(view);
  const all = view.stored + view.pending + view.trouble;
  return (
    <>
      <Card>
        <div className="flex items-start gap-4" data-testid="archiv-stand">
          <span aria-hidden="true" className={`grid size-14 shrink-0 place-items-center rounded-full text-2xl font-bold ${s.cls}`}>
            {s.sign}
          </span>
          <div className="min-w-0 flex-1 space-y-3">
            <div>
              <p className="text-xl font-bold leading-snug tracking-tight">{s.title}</p>
              <p className="mt-0.5 text-sm text-ink-soft">{s.text}</p>
              {view.lastSuccessAt && <p className="text-sm text-ink-soft">Zuletzt abgeglichen: {dateTime.format(view.lastSuccessAt)}</p>}
            </div>
            {view.pending > 0 && (
              <div role="progressbar" aria-label="Kopiert" aria-valuemin={0} aria-valuemax={all} aria-valuenow={view.stored} className="h-1.5 overflow-hidden rounded-full bg-well">
                <div className="h-full rounded-full bg-ledger" style={{ width: `${Math.floor((view.stored / all) * 100)}%` }} />
              </div>
            )}
            <ArchiveRunButton paused={view.paused} />
          </div>
        </div>
      </Card>

      {view.problems.length > 0 && (
        <Card title="Das stimmt nicht">
          <ul className="mb-4 divide-y divide-rule">
            {view.problems.map((p) => (
              <li key={p.id} className="py-3 first:pt-0">
                <p className="font-semibold">{p.label}</p>
                <p className="text-sm text-stamp">{p.text}</p>
                <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{p.path}</p>
              </li>
            ))}
          </ul>
          {view.trouble > view.problems.length && <p className="mb-3 text-sm text-ink-soft">Und {num(view.trouble - view.problems.length)} weitere.</p>}
          <ArchiveRetryButton />
        </Card>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card title="Was schon dort liegt">
          {view.sources.length === 0 ? (
            <p className="text-sm text-ink-soft">Noch nichts.</p>
          ) : (
            <ul className="divide-y divide-rule text-sm">
              {view.sources.map((r) => (
                <li key={r.key} className="flex items-center justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
                  <span>{r.label}</span>
                  <span className="tabular whitespace-nowrap font-medium">{r.stored === r.total ? num(r.stored) : `${num(r.stored)} von ${num(r.total)}`}</span>
                </li>
              ))}
            </ul>
          )}
          {view.unlocked > 0 && view.lockMode !== "NONE" && <p className="mt-3 text-xs text-ink-muted">{files(view.unlocked)} ohne Sperre, weil die Aufbewahrungsfrist schon vorbei ist oder der Schutz damals ausgeschaltet war.</p>}
        </Card>

        <div className="space-y-6">
          <Card title="Verbindung" action={<TonePill tone={view.lockMode === "NONE" ? "seal" : "ledger"}>{LOCK_TEXT[view.lockMode].short}</TonePill>}>
            <dl className="mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt className="text-ink-soft">Anbieter</dt>
              <dd className="[overflow-wrap:anywhere]">{PROVIDER_SETUP[view.provider].name}</dd>
              <dt className="text-ink-soft">Adresse</dt>
              <dd className="[overflow-wrap:anywhere]">{view.endpoint}</dd>
              <dt className="text-ink-soft">Bucket</dt>
              <dd className="[overflow-wrap:anywhere]">{view.folder === "" ? view.bucket : `${view.bucket}, Ordner ${view.folder}`}</dd>
              {view.testedAt && (
                <>
                  <dt className="text-ink-soft">Geprüft</dt>
                  <dd>{dateTime.format(view.testedAt)}</dd>
                </>
              )}
            </dl>
            <ArchiveConnectionActions paused={view.paused} />
          </Card>

          <Card title="Datei auf dem Server verloren?">
            <p className="mb-3 text-sm text-ink-soft">Das Programm sucht alle Belege, die auf dem Server fehlen, und holt sie unverändert aus dem zweiten Archiv zurück. Vorhandene Dateien bleiben, wie sie sind.</p>
            <ArchiveRestoreButton />
          </Card>
        </div>
      </div>

      <Card>
        <details>
          <summary className="inline-flex min-h-8 cursor-pointer items-center font-semibold">Zugang oder Schutz ändern</summary>
          <div className="mt-4">
            <ArchiveForm key={`${view.id}-${view.testedAt?.getTime() ?? 0}`} existing={{ provider: view.provider, endpoint: view.endpoint, region: view.region, bucket: view.bucket, folder: view.folder, lockMode: view.lockMode }} />
          </div>
        </details>
      </Card>
    </>
  );
}

function Start() {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        {POINTS.map((p) => (
          <div key={p.title} className="card p-4">
            <p className="font-semibold">{p.title}</p>
            <p className="text-sm text-ink-soft">{p.text}</p>
          </div>
        ))}
      </div>
      <Card title="Speicher verbinden">
        <ArchiveForm />
      </Card>
      <Card title="Was kopiert wird">
        <ul className="list-disc space-y-1 pl-5 text-sm text-ink-soft">
          {CONTENTS.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <p className="mt-3 max-w-3xl text-sm text-ink-soft">Auch alles, was schon da ist, wandert nach und nach mit. Entwürfe, Anmeldungen und Zugriffe auf die Schnittstelle bleiben draußen, weil sie nicht aufbewahrt werden müssen und sich später nicht mehr löschen ließen.</p>
      </Card>
    </>
  );
}

/** Zweites Archiv in einem S3-Speicher mit Loeschschutz. */
export default async function ExternalArchivePage() {
  const org = await getActiveOrg();
  const view = await archiveView(org.id);
  return (
    <div className="space-y-6">
      <SettingsTabs active="pruefung" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Prüfung</h1>
      <AuditTabs active="uebersicht" />
      <div className="max-w-3xl space-y-1">
        <h2 className="text-xl font-bold tracking-tight">Zweites Archiv</h2>
        <p className="text-sm text-ink-soft">Deine Belege liegen auf diesem Server. Hier verbindest du einen zweiten Speicher, in den jeder Beleg von selbst kopiert wird. Vorgeschrieben ist das nicht, es macht dein Archiv aber deutlich sicherer.</p>
      </div>
      {view === null ? <Start /> : <Overview view={view} />}
    </div>
  );
}
