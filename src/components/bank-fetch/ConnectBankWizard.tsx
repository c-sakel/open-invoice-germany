"use client";

/**
 * „Konto verbinden“: Bank suchen, Weg waehlen, Schritt fuer Schritt anschliessen. Der Assistent steht gross auf der leeren
 * Bankseite und als eigene Seite. Zugangsdaten bleiben nur bis zum Absenden im Speicher dieser Seite.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { connectFeedAction, searchBanksAction } from "@/app/bankabgleich/verbinden/actions";
import { useGrant } from "@/components/auth/RoleProvider";
import { BankUploadForm } from "@/components/bank/BankUploadForm";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button, buttonClass } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";
import { fileGuideFor } from "@/domain/bank-directory/groups";
import type { BankHit } from "@/domain/bank-directory/search";
import { canAccess } from "@/lib/auth/access-routes";
import { formatCents } from "@/lib/money";
import type { BankConnectionClientView } from "./bank-fetch-core";
import { FINTS_ORG_URL, formatDay } from "./bank-fetch-ui";
import { BankConnectionForm } from "./BankConnectionForm";
import { BankSetupWizard } from "./BankSetupWizard";
import type { FeedConnectedUi } from "./feed-core";
import { ProductIdForm } from "./ProductIdForm";

export type ConnectWay = "online" | "paypal" | "fints" | "file";

export const ONLINE_SERVICE_URL = "https://open-banking.io";
const PAYPAL_APPS_URL = "https://developer.paypal.com/dashboard/applications/live";

const POPULAR = ["Sparkasse", "Volksbank", "Commerzbank", "Deutsche Bank", "ING", "DKB", "Postbank", "N26", "Qonto", "PayPal"];

export interface ConnectState {
  accountingEnabled: boolean;
  /** Produkt-ID fuer den direkten Abruf ist hinterlegt. */
  fintsReady: boolean;
  onlineConnected: boolean;
  paypalConnected: boolean;
}

const other = (name: string): BankHit => ({ name, city: "", bankCode: null, bic: null, fintsUrl: null, group: "OTHER" });

/** Reihenfolge der Wege fuer diese Bank: der erste wird empfohlen. Die Datei geht immer. */
export function waysFor(bank: Pick<BankHit, "group" | "fintsUrl">, state: Pick<ConnectState, "fintsReady">): ConnectWay[] {
  if (bank.group === "PAYPAL") return ["paypal", "file"];
  if (bank.fintsUrl === null) return ["online", "file"];
  return state.fintsReady ? ["fints", "file", "online"] : ["online", "file", "fints"];
}

const WAYS: Record<ConnectWay, { title: string; text: string; tags: string[] }> = {
  online: {
    title: "Automatisch über open-banking.io",
    text: "Du meldest dich einmal bei deiner Bank an. Danach kommen die Umsätze jeden Tag von selbst.",
    tags: ["Einrichten in etwa 10 Minuten", "ab 3 € im Monat an den Dienst"],
  },
  paypal: { title: "PayPal verbinden", text: "Zahlungen, Gebühren, Erstattungen und Abhebungen kommen jeden Tag von selbst.", tags: ["Einrichten in etwa 10 Minuten", "kostenlos"] },
  fints: { title: "Direkt bei der Bank abrufen", text: "Ohne fremden Dienst, mit PIN und TAN deiner Bank. Dafür brauchst du einmal eine kostenlose Nummer.", tags: ["Einmal 2 bis 3 Wochen warten", "kostenlos"] },
  file: { title: "Datei hochladen", text: "Du lädst die Umsätze im Online-Banking herunter und legst sie hier ab. Das geht sofort, bei jeder Bank.", tags: ["Sofort", "kostenlos", "jedes Mal von Hand"] },
};

function Step({ n, title, children }: { n: number; title: string; children?: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-pen-wash text-sm font-semibold text-pen tabular-nums">
        {n}
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <h3 className="pt-0.5 font-medium text-ink">{title}</h3>
        {children}
      </div>
    </li>
  );
}

function ExternalButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary")}>
      {children} <span aria-hidden="true">↗</span>
      <span className="sr-only"> (öffnet eine neue Seite)</span>
    </a>
  );
}

function Connected({ result }: { result: FeedConnectedUi }) {
  return (
    <div role="status" className="space-y-4">
      <p className="rounded-md bg-ledger-tint/12 px-3 py-2 font-medium text-ledger">
        Verbunden. {result.fetch ? result.fetch.text : ""} Ab jetzt holen wir die Umsätze jeden Tag.
      </p>
      {result.fetchError ?? result.fetch?.problems[0] ? <p className="rounded-md bg-seal-tint/12 px-3 py-2 text-seal">{result.fetchError ?? result.fetch?.problems[0]}</p> : null}
      <ul className="divide-y divide-rule">
        {result.connection.accounts.map((a) => (
          <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
            <span className="min-w-0">
              <span className="font-medium text-ink">{a.name}</span> {a.ibanMasked ? <span className="text-ink-muted">{a.ibanMasked}</span> : null}
              {a.consentUntil ? <span className="block text-ink-muted">Freigabe gilt bis {formatDay(a.consentUntil)}. Wir erinnern dich vorher.</span> : null}
            </span>
            {a.balanceCents !== null ? <span className="tabular font-semibold text-ink">{formatCents(a.balanceCents)}</span> : null}
          </li>
        ))}
      </ul>
      <Link href="/bankabgleich" className={buttonClass("primary")}>
        Zu den Umsätzen
      </Link>
    </div>
  );
}

/** Zugangsdatei des Kontodienstes auswaehlen und sofort pruefen. */
export function OnlineConnectSteps({ onDone }: { onDone: (r: FeedConnectedUi) => void }) {
  const { run, pending, note, setNote } = useAction();
  const input = useRef<HTMLInputElement>(null);
  const fieldId = useId();

  function choose(file: File | null) {
    if (!file) return;
    setNote(null);
    run(
      async () => connectFeedAction("ONLINE", { keyFile: file.size > 20_000 ? "" : await file.text() }),
      (r) => {
        if (input.current) input.current.value = "";
        if (r.ok) onDone(r.data);
      },
    );
  }

  return (
    <ol className="space-y-6">
      <Step n={1} title="Leg dort ein Konto an">
        <p className="text-ink-soft">
          open-banking.io ist ein Dienst aus Dänemark und gehört nicht zu diesem Programm. Er kostet 3 € im Monat für das erste Bankkonto und 1 € für jedes weitere (Stand Januar 2027). Die Seite ist auf Englisch.
        </p>
        <ExternalButton href={ONLINE_SERVICE_URL}>open-banking.io öffnen</ExternalButton>
      </Step>
      <Step n={2} title="Verbinde dort deine Bank">
        <p className="text-ink-soft">Such deine Bank, melde dich an und gib den Zugriff in deiner Banking-App frei. Freigegeben wird nur das Lesen, keine Überweisungen.</p>
      </Step>
      <Step n={3} title="Lade die Zugangsdatei herunter">
        <p className="text-ink-soft">
          Öffne dort „Settings“, dann „Credentials“. Speichere die Datei <span className="whitespace-nowrap">„credentials.json“</span>.
        </p>
      </Step>
      <Step n={4} title="Wähle die Datei hier aus">
        <label htmlFor={fieldId} className="sr-only">
          Zugangsdatei credentials.json
        </label>
        <input id={fieldId} ref={input} type="file" accept=".json,application/json" className="sr-only" tabIndex={-1} onChange={(e) => choose(e.target.files?.[0] ?? null)} />
        <Button variant="primary" disabled={pending} onClick={() => input.current?.click()}>
          {pending ? "Wird geprüft …" : "Datei auswählen und prüfen"}
        </Button>
        <p className="text-ink-muted">Die Datei wird verschlüsselt gespeichert und nie angezeigt.</p>
        <ErrorBanner message={note && !note.ok ? note.text : undefined} />
      </Step>
    </ol>
  );
}

export function PayPalConnectSteps({ onDone }: { onDone: (r: FeedConnectedUi) => void }) {
  const { run, pending, note } = useAction();
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  return (
    <ol className="space-y-6">
      <Step n={1} title="Öffne die PayPal-Seite für Apps">
        <p className="text-ink-soft">Melde dich mit deinem PayPal-Geschäftskonto an. Oben muss „Live“ gewählt sein, nicht „Sandbox“.</p>
        <ExternalButton href={PAYPAL_APPS_URL}>PayPal öffnen</ExternalButton>
      </Step>
      <Step n={2} title="Leg eine App an">
        <p className="text-ink-soft">Klicke auf „Create App“ und gib ihr einen Namen, zum Beispiel „Buchhaltung“.</p>
      </Step>
      <Step n={3} title="Erlaube das Lesen der Umsätze">
        <p className="text-ink-soft">Setz in der App bei den Funktionen den Haken „Transaction Search“ und speichere. Bis PayPal das freischaltet, können neun Stunden vergehen.</p>
      </Step>
      <Step n={4} title="Kopiere die beiden Schlüssel hierher">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => connectFeedAction("PAYPAL", { clientId, clientSecret }),
              (r) => {
                if (r.ok) onDone(r.data);
              },
            );
          }}
        >
          <label className="flex min-w-0 flex-col gap-1">
            <span className="font-medium text-ink-soft">Client ID</span>
            <input className={`${inputCls} w-full min-w-0`} value={clientId} maxLength={200} autoComplete="off" spellCheck={false} onChange={(e) => setClientId(e.target.value)} />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span className="font-medium text-ink-soft">Secret</span>
            <input className={`${inputCls} w-full min-w-0`} type="password" value={clientSecret} maxLength={200} autoComplete="off" spellCheck={false} onChange={(e) => setClientSecret(e.target.value)} />
            <span className="text-ink-muted">Wird verschlüsselt gespeichert und nie angezeigt.</span>
          </label>
          <ErrorBanner message={note && !note.ok ? note.text : undefined} />
          <Button type="submit" variant="primary" disabled={pending || clientId.trim() === "" || clientSecret.trim() === ""}>
            {pending ? "Wird geprüft …" : "Prüfen und verbinden"}
          </Button>
        </form>
      </Step>
    </ol>
  );
}

function FintsSteps({ bank, ready }: { bank: BankHit; ready: boolean }) {
  const router = useRouter();
  const [created, setCreated] = useState<BankConnectionClientView | null>(null);
  if (created) return <BankSetupWizard connection={created} onClose={() => router.push("/bankabgleich")} />;
  return (
    <ol className="space-y-6">
      {ready ? null : (
        <>
          <Step n={1} title="Beantrage einmal die Produkt-ID">
            <p className="text-ink-soft">
              Die Banken verlangen für den direkten Abruf eine Nummer. Lade das Formular herunter, füll es aus (Art des Produkts: Web-Server) und schick es an registrierung@hbci-zka.de. Die Nummer kommt per E-Mail, meist nach 10 bis 15 Werktagen.
            </p>
            <ExternalButton href={FINTS_ORG_URL}>Formular öffnen</ExternalButton>
          </Step>
          <Step n={2} title="Trag die Nummer hier ein">
            <ProductIdForm configured={false} plain />
          </Step>
        </>
      )}
      <Step n={ready ? 1 : 3} title={`Melde dich bei deiner Bank an${bank.bankCode ? "" : " (Daten von Hand)"}`}>
        {ready ? (
          <BankConnectionForm preset={{ label: bank.name.slice(0, 60), bankCode: bank.bankCode ?? "", url: bank.fintsUrl ?? "" }} onSaved={(c) => (c ? setCreated(c) : undefined)} />
        ) : (
          <p className="text-ink-soft">Sobald die Nummer da ist: Bankleitzahl und Adresse deiner Bank kennen wir schon. Du brauchst nur Anmeldename und PIN.</p>
        )}
      </Step>
    </ol>
  );
}

function FileSteps({ bank, accountingEnabled, empty }: { bank: BankHit; accountingEnabled: boolean; empty: boolean }) {
  const guide = fileGuideFor(bank.group);
  return (
    <ol className="space-y-6">
      <Step n={1} title="Hol die Datei aus dem Online-Banking">
        <ol className="list-decimal space-y-1 pl-5 text-ink-soft">
          {guide.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <p className="text-ink-muted">Die Knöpfe können bei deiner Bank etwas anders heißen.</p>
      </Step>
      <Step n={2} title="Leg sie hier ab">
        <BankUploadForm first={empty} accountingEnabled={accountingEnabled} />
      </Step>
      <Step n={3} title="Nimm die Vorschläge an">
        <p className="text-ink-soft">Zu jeder Zahlung suchen wir die passende Rechnung{accountingEnabled ? ", den Beleg oder die Kategorie" : ""}. Vorher wird nichts gebucht.</p>
        {empty ? null : (
          <Link href="/bankabgleich" className={buttonClass("secondary")}>
            Zu den Umsätzen
          </Link>
        )}
      </Step>
    </ol>
  );
}

function WayCard({ way, lead, connected, blocked, onPick }: { way: ConnectWay; lead: boolean; connected: boolean; blocked: boolean; onPick: () => void }) {
  const w = WAYS[way];
  return (
    <li className={`flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-card)] p-4 sm:flex-nowrap ${lead ? "bg-pen-wash ring-2 ring-pen" : "bg-sheet ring-1 ring-inset ring-rule"}`}>
      <div className="min-w-0 space-y-1.5">
        {lead ? <p className="text-xs font-semibold text-pen">Am wenigsten Arbeit</p> : null}
        <h3 className="text-base font-semibold text-ink">{w.title}</h3>
        <p className="text-ink-soft">{w.text}</p>
        <p className="text-xs text-ink-muted">{w.tags.join(" · ")}</p>
        {connected ? <p className="text-xs text-ledger">Schon verbunden. Eine weitere Bank fügst du beim Dienst hinzu, sie erscheint beim nächsten Abruf.</p> : null}
        {blocked ? <p className="text-xs text-seal">Das richtet der Inhaber ein.</p> : null}
      </div>
      {blocked ? null : (
        <Button variant={lead ? "primary" : "secondary"} className="w-full shrink-0 sm:w-auto" onClick={onPick} aria-label={`${w.title} wählen`}>
          Auswählen
        </Button>
      )}
    </li>
  );
}

export function ConnectBankWizard({ state, empty = false, initialWay }: { state: ConnectState; /** Noch kein Umsatz da. */ empty?: boolean; initialWay?: ConnectWay }) {
  const grant = useGrant();
  const mayConnect = canAccess(grant, "/einstellungen/kontoabruf");
  const blocked = (w: ConnectWay): boolean => !mayConnect && w !== "file";
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<{ q: string; list: BankHit[] } | null>(null);
  const start = initialWay === "paypal" ? { ...other("PayPal"), group: "PAYPAL" as const } : initialWay === "file" ? other("Deine Bank") : null;
  const [bank, setBank] = useState<BankHit | null>(start);
  const [way, setWay] = useState<ConnectWay | null>(initialWay === "paypal" && !mayConnect ? null : start ? (initialWay ?? null) : null);
  const [done, setDone] = useState<FeedConnectedUi | null>(null);
  const inputId = useId();
  const latest = useRef(0);
  const q = query.trim();

  useEffect(() => {
    if (q.length < 2) return;
    const id = ++latest.current;
    const timer = setTimeout(() => {
      searchBanksAction(q).then(
        (list) => {
          if (id === latest.current) setHits({ q, list });
        },
        () => {
          if (id === latest.current) setHits({ q, list: [] });
        },
      );
    }, 200);
    return () => clearTimeout(timer);
  }, [q]);

  function restart() {
    setBank(null);
    setWay(null);
    setDone(null);
    setQuery("");
    setHits(null);
  }

  const shown = q.length >= 2 ? hits : null;
  return (
    <section aria-label="Konto verbinden" className="max-w-3xl space-y-5 card p-4 text-sm sm:p-6">
      {bank === null ? (
        <>
          <div className="space-y-1">
            <h2 className="text-xl font-semibold text-ink">Bei welcher Bank bist du?</h2>
            <p className="text-ink-soft">Dann zeigen wir dir, wie deine Umsätze am einfachsten hierher kommen.</p>
          </div>
          <div className="space-y-3">
            <label htmlFor={inputId} className="sr-only">
              Name der Bank, Bankleitzahl oder IBAN
            </label>
            <input
              id={inputId}
              type="search"
              className={`${inputCls} w-full min-w-0 text-base`}
              value={query}
              maxLength={100}
              autoComplete="off"
              spellCheck={false}
              placeholder="Name der Bank, Bankleitzahl oder IBAN"
              onChange={(e) => setQuery(e.target.value)}
            />
            {q.length < 2 ? (
              <ul aria-label="Häufige Banken" className="flex flex-wrap gap-2">
                {POPULAR.map((name) => (
                  <li key={name}>
                    <button type="button" className="inline-flex min-h-10 items-center rounded-full bg-well px-4 font-semibold text-ink-soft hover:bg-pen-wash hover:text-pen" onClick={() => setQuery(name)}>
                      {name}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <div aria-live="polite">
              {shown ? (
                <ul aria-label="Gefundene Banken" className="divide-y divide-rule overflow-hidden rounded-[var(--radius-control)] ring-1 ring-inset ring-rule">
                  {shown.list.map((b) => (
                    <li key={`${b.bankCode ?? ""}${b.name}${b.city}`}>
                      <button type="button" className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-well" onClick={() => setBank(b)}>
                        <span className="min-w-0">
                          <span className="font-medium text-ink">{b.name}</span>
                          {b.city ? <span className="text-ink-muted"> {b.city}</span> : null}
                        </span>
                        <span className="shrink-0 text-xs text-ink-muted tabular-nums">{b.bankCode ?? ""}</span>
                      </button>
                    </li>
                  ))}
                  <li>
                    <button type="button" className="min-h-11 w-full px-3 py-2 text-left text-pen hover:bg-well" onClick={() => setBank(other("Deine Bank"))}>
                      {shown.list.length === 0 ? "Nichts gefunden. Trotzdem weiter" : "Meine Bank ist nicht dabei"}
                    </button>
                  </li>
                </ul>
              ) : q.length >= 2 ? (
                <p className="text-ink-muted">Suche läuft …</p>
              ) : null}
            </div>
          </div>
          <p className="border-t border-rule pt-4 text-xs text-ink-muted">Wir lesen nur deine Umsätze. Überweisungen sind damit nicht möglich. Gebucht wird nur, was du annimmst.</p>
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-xl font-semibold text-ink [overflow-wrap:anywhere]">{bank.name}</h2>
              {bank.city || bank.bankCode ? <p className="text-ink-muted">{[bank.city, bank.bankCode ? `BLZ ${bank.bankCode}` : ""].filter(Boolean).join(" · ")}</p> : null}
            </div>
            <div className="flex flex-wrap gap-2">
              {way !== null && done === null ? (
                <Button variant="quiet" size="sm" onClick={() => setWay(null)}>
                  Anderer Weg
                </Button>
              ) : null}
              <Button variant="quiet" size="sm" onClick={restart}>
                Andere Bank
              </Button>
            </div>
          </div>
          {done ? (
            <Connected result={done} />
          ) : way === null ? (
            <ul aria-label="So kommen die Umsätze hierher" className="space-y-3">
              {[...waysFor(bank, state)].sort((a, b) => Number(blocked(a)) - Number(blocked(b))).map((w, i) => (
                <WayCard
                  key={w}
                  way={w}
                  lead={i === 0}
                  connected={w === "online" ? state.onlineConnected : w === "paypal" && state.paypalConnected}
                  blocked={blocked(w)}
                  onPick={() => setWay(w)}
                />
              ))}
            </ul>
          ) : way === "online" ? (
            <OnlineConnectSteps onDone={setDone} />
          ) : way === "paypal" ? (
            <PayPalConnectSteps onDone={setDone} />
          ) : way === "fints" ? (
            <FintsSteps bank={bank} ready={state.fintsReady} />
          ) : (
            <FileSteps bank={bank} accountingEnabled={state.accountingEnabled} empty={empty} />
          )}
        </>
      )}
    </section>
  );
}
