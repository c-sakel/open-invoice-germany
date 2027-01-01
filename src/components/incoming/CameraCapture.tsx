"use client";

import { AllowedLink } from "@/components/auth/AllowedLink";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { Button, buttonClass } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { fullQuad, isUsableQuad, type Quad } from "@/lib/scan/geometry";
import { detectInPhoto, encodeJpeg, loadPhoto, releaseCanvas, renderPage, type Photo } from "@/lib/scan/photo";
import type { ScanFilter } from "@/lib/scan/enhance";
import { CornerEditor } from "./scan/CornerEditor";
import { DOC_TYPE_OPTIONS, bookingHref, classifyUploadReply, docTypeText, type DocTypeValue, type UploadOutcome } from "./incoming-ui";
import { addPages, movePage, removePage, suggestDocType } from "./capture-ui";

interface Page {
  id: number;
  file: File;
  quad: Quad;
  /** Vierteldrehungen im Uhrzeigersinn. */
  turns: number;
  filter: ScanFilter;
  /** Fertige Seite, wie sie gesendet wird. */
  jpeg: Blob;
  url: string;
  width: number;
  height: number;
}

interface Draft {
  file: File;
  photo: Photo;
  quad: Quad;
  note: "FOUND" | "CUT" | "NONE" | "EDIT";
  /** Gesetzt, wenn eine vorhandene Seite neu zugeschnitten wird. */
  pageId: number | null;
}

type Step = "start" | "crop" | "pages" | "done";

const FILTERS: { value: ScanFilter; label: string }[] = [
  { value: "color", label: "Farbe verbessert" },
  { value: "bw", label: "Schwarz-Weiß" },
  { value: "original", label: "Original" },
];

const NOTE: Record<Draft["note"], string> = {
  FOUND: "Rand erkannt. Passt er nicht genau, die Ecken ziehen.",
  CUT: "Der Beleg ragt aus dem Foto. Am besten neu fotografieren, sodass alle vier Ecken zu sehen sind.",
  NONE: "Kein sicherer Rand erkannt. Es gilt das ganze Foto; zum Zuschneiden die Ecken auf den Beleg ziehen.",
  EDIT: "Die Ecken auf die Ecken des Belegs ziehen.",
};

const DECODE_ERROR = "Dieses Bild lässt sich nicht öffnen. Bitte ein Foto als JPEG oder PNG wählen.";

export function CameraIcon({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3M8 9h8M8 12h8M8 15h5" />
    </svg>
  );
}

interface Props {
  /** Buchhaltung an: Nach dem Senden geht es direkt zum Buchen. */
  booking?: boolean;
  /** Direkteinstieg ueber /eingang?scan=1 (Startbildschirm). */
  autoOpen?: boolean;
  /** Fester Belegtyp statt des Vorschlags aus dem Format (Geldeingang: Gutschrift). */
  docType?: DocTypeValue;
  /** Aussehen des Startknopfs, wo der Scanner nicht der Hauptknopf der Seite ist. */
  triggerClassName?: string;
  /** Der Beleg liegt im Archiv (neu oder schon vorhanden): Der Scanner schliesst und der Aufrufer macht weiter. */
  onReceived?: (incomingInvoiceId: string) => void;
}

/**
 * Beleg-Scanner: Foto ueber die Kamera-App des Geraets (keine Kamera-Berechtigung noetig), Rand erkennen und pruefen,
 * Seite entzerren, mehrere Seiten zu einem Beleg. Gerechnet wird auf dem Geraet; gesendet werden nur die fertigen Seiten.
 */
export function CameraCapture({ booking = false, autoOpen = false, docType: fixedType, triggerClassName, onReceived }: Props) {
  const uid = useId();
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const discard = useRef<ConfirmDialogHandle>(null);
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const nextId = useRef(1);
  /** Noch nicht zugeschnittene Fotos einer Mehrfachauswahl. */
  const queue = useRef<File[]>([]);
  /** Zuletzt geladenes Foto: Filter und Drehen rechnen darauf, ohne neu zu dekodieren. Nie mehr als eines (Speicher). */
  const loaded = useRef<{ file: File; photo: Photo } | null>(null);
  const live = useRef<Page[]>([]);
  /** Zaehlt hoch, wenn der Scanner geschlossen wird: spaete Ergebnisse werden dann verworfen. */
  const session = useRef(0);

  const [step, setStep] = useState<Step>("start");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [waiting, setWaiting] = useState(0);
  const [pages, setPages] = useState<Page[]>([]);
  const [selected, setSelected] = useState(0);
  const [filter, setFilter] = useState<ScanFilter>("color");
  const [docType, setDocType] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<UploadOutcome | null>(null);
  /** In dieser Sitzung angenommene Belege, der aelteste zuerst. */
  const [saved, setSaved] = useState<string[]>([]);

  useEffect(() => {
    live.current = pages;
  }, [pages]);

  function dropPhoto() {
    if (loaded.current) releaseCanvas(loaded.current.photo.preview);
    loaded.current = null;
  }

  useEffect(
    () => () => {
      session.current++;
      for (const p of live.current) URL.revokeObjectURL(p.url);
      dropPhoto();
    },
    [],
  );

  function open() {
    if (!dialog.current?.open) dialog.current?.showModal();
  }

  useEffect(() => {
    if (!autoOpen) return;
    open();
    // Der Parameter gilt einmal: Zurueck und Neuladen oeffnen den Scanner nicht erneut.
    window.history.replaceState(null, "", "/eingang");
  }, [autoOpen]);

  // Nach jedem Schrittwechsel den Fokus auf die Ueberschrift (Screenreader, Tastatur).
  useEffect(() => {
    if (dialog.current?.open) heading.current?.focus();
  }, [step]);

  async function photoOf(file: File): Promise<Photo> {
    if (loaded.current?.file === file) return loaded.current.photo;
    dropPhoto();
    const photo = await loadPhoto(file);
    loaded.current = { file, photo };
    return photo;
  }

  /** Laesst zuerst den Hinweis erscheinen, rechnet dann und verwirft das Ergebnis, wenn der Scanner inzwischen zu ist. */
  async function run(text: string, failure: string, job: (alive: () => boolean) => Promise<void>) {
    const mine = session.current;
    setBusy(text);
    try {
      await new Promise((r) => setTimeout(r, 20));
      await job(() => session.current === mine);
    } catch {
      if (session.current === mine) setMessage(failure);
    } finally {
      if (session.current === mine) setBusy(null);
    }
  }

  /** Naechstes Foto der Warteschlange laden und den Rand suchen. Nicht lesbare Bilder werden gemeldet und uebersprungen. */
  async function cropNext() {
    const file = queue.current.shift();
    setWaiting(queue.current.length);
    if (!file) {
      setDraft(null);
      setStep(live.current.length > 0 ? "pages" : "start");
      return;
    }
    await run("Rand wird gesucht …", DECODE_ERROR, async (alive) => {
      let photo: Photo;
      try {
        photo = await photoOf(file);
      } catch {
        if (!alive()) return;
        setMessage(`${file.name || "Foto"}: ${DECODE_ERROR}`);
        await cropNext();
        return;
      }
      if (!alive()) return;
      const found = await detectInPhoto(photo);
      if (!alive()) return;
      const { width, height } = photo.pixels;
      setDraft({ file, photo, quad: found.kind === "FOUND" ? found.quad : fullQuad(width, height), note: found.kind, pageId: null });
      setStep("crop");
    });
  }

  function pick(list: FileList | null, input: HTMLInputElement | null) {
    const files = Array.from(list ?? []);
    if (input) input.value = "";
    if (files.length === 0) return;
    // Neue Fotos kommen vor den noch wartenden an die Reihe (z. B. „Neu fotografieren“ mitten in einer Mehrfachauswahl).
    const waitingFiles = queue.current;
    const { list: fits, dropped } = addPages<unknown>([...pages, ...waitingFiles], files);
    queue.current = [...files.slice(0, fits.length - pages.length - waitingFiles.length), ...waitingFiles];
    setMessage(dropped > 0 ? "Es sind höchstens 20 Seiten je Beleg möglich." : null);
    if (step === "done") reset();
    open();
    void cropNext();
  }

  async function render(file: File, quad: Quad, turns: number, use: ScanFilter) {
    const photo = await photoOf(file);
    const image = await renderPage(photo.pixels, quad, turns, use);
    const jpeg = await encodeJpeg(image);
    return { file, quad, turns, filter: use, jpeg, width: image.width, height: image.height };
  }

  /** Setzt oder ersetzt eine Seite. `live` wird sofort nachgezogen, weil der naechste Schritt sie noch vor dem Rendern liest. */
  function put(next: Page[], select: number) {
    live.current = next;
    setPages(next);
    setSelected(select);
  }

  async function accept() {
    if (!draft) return;
    const { file, quad, pageId } = draft;
    await run("Seite wird gerade gerückt …", "Die Seite ließ sich nicht zuschneiden. Bitte die Ecken prüfen oder neu fotografieren.", async (alive) => {
      const old = pages.find((p) => p.id === pageId);
      const done = await render(file, quad, old?.turns ?? 0, old?.filter ?? filter);
      if (!alive()) return;
      const page: Page = { id: old?.id ?? nextId.current++, url: URL.createObjectURL(done.jpeg), ...done };
      if (old) {
        URL.revokeObjectURL(old.url);
        put(pages.map((p) => (p.id === old.id ? page : p)), pages.indexOf(old));
      } else {
        put([...pages, page], pages.length);
      }
      setMessage(null);
      await cropNext();
    });
  }

  async function change(patch: { turns?: number; filter?: ScanFilter }) {
    const page = pages[selected];
    if (!page) return;
    if (patch.filter) setFilter(patch.filter); // gilt auch fuer die naechsten Seiten
    await run("Seite wird neu berechnet …", "Die Seite ließ sich nicht ändern.", async (alive) => {
      const done = await render(page.file, page.quad, patch.turns ?? page.turns, patch.filter ?? page.filter);
      if (!alive()) return;
      URL.revokeObjectURL(page.url);
      put(pages.map((p) => (p.id === page.id ? { ...done, id: page.id, url: URL.createObjectURL(done.jpeg) } : p)), selected);
      setMessage(null);
    });
  }

  async function recrop() {
    const page = pages[selected];
    if (!page) return;
    await run("Foto wird geladen …", DECODE_ERROR, async (alive) => {
      const photo = await photoOf(page.file);
      if (!alive()) return;
      setDraft({ file: page.file, photo, quad: page.quad, note: "EDIT", pageId: page.id });
      setStep("crop");
    });
  }

  function drop() {
    const page = pages[selected];
    if (!page) return;
    URL.revokeObjectURL(page.url);
    const next = removePage(pages, selected);
    put(next, Math.max(0, Math.min(selected, next.length - 1)));
    if (next.length === 0) setStep("start");
  }

  /** Vergisst Seiten und Fotos; die Liste der angenommenen Belege bleibt fuer „N Belege jetzt buchen“. */
  function reset() {
    for (const p of live.current) URL.revokeObjectURL(p.url);
    dropPhoto();
    put([], 0);
    setDraft(null);
    setOutcome(null);
    setDocType(null);
  }

  function close() {
    session.current++;
    queue.current = [];
    reset();
    setSaved([]);
    setBusy(null);
    setMessage(null);
    setWaiting(0);
    setStep("start");
    dialog.current?.close();
  }

  const locked = busy !== null;
  const page = pages[selected];

  function requestClose() {
    if (step !== "done" && (pages.length > 0 || draft)) discard.current?.open();
    else close();
  }

  function onCancel(e: SyntheticEvent) {
    if (e.target !== dialog.current) return; // Escape im Rueckfrage-Dialog bzw. Abbruch der Dateiauswahl
    e.preventDefault();
    if (!locked) requestClose();
  }

  const type = docType ?? fixedType ?? suggestDocType(pages);

  async function send() {
    if (pages.length === 0 || busy) return;
    setMessage(null);
    await run("Beleg wird gesendet …", "Der Beleg konnte nicht gesendet werden. Bitte die Verbindung prüfen und noch einmal senden.", async (alive) => {
      const body = new FormData();
      for (const [i, p] of pages.entries()) body.append("page", p.jpeg, `seite-${i + 1}.jpg`);
      body.set("docType", type);
      const res = await fetch("/api/incoming-invoices/capture", { method: "POST", body });
      const result = classifyUploadReply(res.status, await res.json().catch(() => ({})));
      if (!alive()) return;
      if (result.kind === "rejected") {
        setMessage(result.text);
        return;
      }
      if (onReceived) {
        close();
        onReceived(result.id);
        return;
      }
      reset();
      setOutcome(result);
      if (result.kind === "accepted" && type !== "OTHER") setSaved((cur) => [...cur, result.id]);
      setStep("done");
      router.refresh();
    });
  }

  const cropUsable = draft !== null && isUsableQuad(draft.quad, draft.photo.pixels.width, draft.photo.pixels.height);
  const total = pages.length + 1 + waiting;

  const title: Record<Step, string> = {
    start: "Beleg scannen",
    crop: draft?.pageId === null && total > 1 ? `Zuschnitt, Seite ${pages.length + 1}${waiting > 0 ? ` von ${total}` : ""}` : "Zuschnitt prüfen",
    pages: pages.length === 1 ? "Beleg prüfen" : `Beleg prüfen (${pages.length} Seiten)`,
    done: "Beleg gespeichert",
  };

  const takePhoto = () => camera.current?.click();

  return (
    <>
      {/* Am Handy der Hauptknopf; am Rechner ist das Hochladen der uebliche Weg. */}
      <Button variant="primary" onClick={takePhoto} className={triggerClassName ?? "h-14 w-full text-base sm:h-auto sm:w-auto sm:bg-sheet sm:text-sm sm:text-ink sm:ring-1 sm:ring-rule-strong sm:ring-inset sm:hover:bg-well"}>
        <CameraIcon className="h-6 w-6 sm:h-5 sm:w-5" /> Beleg scannen
      </Button>

      <dialog
        ref={dialog}
        aria-labelledby={`${uid}-titel`}
        className="m-0 h-dvh max-h-none w-full max-w-none rounded-none bg-paper p-0 text-left text-ink sm:m-auto sm:h-[min(56rem,calc(100dvh-2rem))] sm:max-w-3xl sm:rounded-[var(--radius-dialog)]"
        onCancel={onCancel}
      >
        {/* Im Dialog, damit sie auch bei geoeffnetem Dialog nicht gesperrt (inert) sind. */}
        <input ref={camera} type="file" accept="image/jpeg,image/png" capture="environment" aria-label="Foto aufnehmen" tabIndex={-1} className="hidden" onChange={(e) => pick(e.target.files, e.target)} />
        <input ref={gallery} type="file" multiple accept="image/jpeg,image/png" aria-label="Vorhandene Fotos wählen" tabIndex={-1} className="hidden" onChange={(e) => pick(e.target.files, e.target)} />
        <div className="flex h-full flex-col">
          <header className="flex shrink-0 items-center justify-between gap-2 border-b border-rule px-4 py-2">
            <h2 id={`${uid}-titel`} ref={heading} tabIndex={-1} className="text-base font-semibold outline-none">
              {title[step]}
            </h2>
            <Button variant="quiet" className="min-h-11" disabled={busy === "Beleg wird gesendet …"} onClick={requestClose}>
              Schließen
            </Button>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {step === "start" ? (
              <div className="mx-auto flex max-w-sm flex-col items-stretch gap-4 px-4 py-10 text-center">
                <CameraIcon className="mx-auto h-16 w-16 text-pen" />
                <p className="text-ink-soft">Den Beleg flach auf einen dunklen Untergrund legen und von oben fotografieren. Alle vier Ecken sollen zu sehen sein.</p>
              </div>
            ) : null}

            {step === "crop" && draft ? (
              <>
                <p role="status" className={`px-4 pt-3 text-center text-sm ${draft.note === "CUT" || draft.note === "NONE" ? "font-medium text-seal" : "text-ink-soft"}`}>
                  {NOTE[draft.note]}
                </p>
                <CornerEditor
                  preview={draft.photo.preview}
                  width={draft.photo.pixels.width}
                  height={draft.photo.pixels.height}
                  quad={draft.quad}
                  onChange={(quad) => setDraft((cur) => (cur ? { ...cur, quad } : cur))}
                />
                {cropUsable ? null : (
                  <p role="alert" className="px-4 pb-2 text-center text-sm text-stamp">
                    Die Ecken überkreuzen sich. Bitte wieder auseinanderziehen.
                  </p>
                )}
              </>
            ) : null}

            {step === "pages" && page ? (
              <div className="space-y-3 px-4 py-3">
                {/* eslint-disable-next-line @next/next/no-img-element -- lokale Blob-Vorschau */}
                <img src={page.url} alt={`Seite ${selected + 1}`} className="mx-auto max-h-[46dvh] max-w-full border border-rule bg-white object-contain shadow-[var(--shadow-card)]" />
                <fieldset className="flex rounded-[var(--radius-control)] bg-well p-1" disabled={locked}>
                  <legend className="sr-only">Darstellung</legend>
                  {FILTERS.map((f) => (
                    <label
                      key={f.value}
                      className={`flex min-h-10 flex-1 cursor-pointer items-center justify-center rounded px-1 text-center text-[0.8125rem] leading-tight has-focus-visible:outline-2 has-focus-visible:outline-focus ${page.filter === f.value ? "bg-sheet font-medium text-ink shadow-[var(--shadow-card)]" : "text-ink-soft"}`}
                    >
                      <input type="radio" name={`${uid}-filter`} className="sr-only" checked={page.filter === f.value} onChange={() => void change({ filter: f.value })} />
                      {f.label}
                    </label>
                  ))}
                </fieldset>
                <div className="grid grid-cols-3 gap-2">
                  <Button variant="secondary" className="min-h-11" disabled={locked} onClick={() => void change({ turns: page.turns + 1 })}>
                    Drehen
                  </Button>
                  <Button variant="secondary" className="min-h-11" disabled={locked} onClick={() => void recrop()}>
                    Zuschnitt
                  </Button>
                  <Button variant="danger-quiet" className="min-h-11" disabled={locked} onClick={drop}>
                    Entfernen
                  </Button>
                </div>
                {pages.length > 1 ? (
                  <div className="space-y-2">
                    <ol aria-label="Seiten" className="flex gap-2 overflow-x-auto py-1">
                      {pages.map((p, i) => (
                        <li key={p.id} className="shrink-0">
                          <button
                            type="button"
                            aria-label={`Seite ${i + 1} ansehen`}
                            aria-current={i === selected ? "true" : undefined}
                            onClick={() => setSelected(i)}
                            className={`block rounded border-2 bg-sheet p-0.5 text-xs ${i === selected ? "border-pen font-medium" : "border-rule text-ink-muted"}`}
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element -- lokale Blob-Vorschau */}
                            <img src={p.url} alt="" className="h-16 w-14 object-contain" />
                            {i + 1}
                          </button>
                        </li>
                      ))}
                    </ol>
                    <div className="flex justify-center gap-2">
                      <Button variant="quiet" className="min-h-11" disabled={locked || selected === 0} onClick={() => put(movePage(pages, selected, selected - 1), selected - 1)}>
                        ← Seite nach vorn
                      </Button>
                      <Button variant="quiet" className="min-h-11" disabled={locked || selected === pages.length - 1} onClick={() => put(movePage(pages, selected, selected + 1), selected + 1)}>
                        Seite nach hinten →
                      </Button>
                    </div>
                  </div>
                ) : null}
                <DocTypeChoice id={`${uid}-belegtyp`} value={type} onChange={setDocType} disabled={locked} />
              </div>
            ) : null}

            {step === "done" && outcome ? <Done outcome={outcome} /> : null}
          </div>

          {message ? (
            <p role="alert" className="shrink-0 border-t border-rule px-4 py-2 text-sm text-stamp">
              {message}
            </p>
          ) : null}
          <p role="status" className={busy ? "shrink-0 px-4 py-1 text-center text-sm text-ink-soft" : "sr-only"}>
            {busy ?? ""}
          </p>

          <footer className="flex shrink-0 gap-2 border-t border-rule bg-sheet px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {step === "start" ? (
              <Actions>
                <Button variant="secondary" disabled={locked} onClick={() => gallery.current?.click()}>
                  Vorhandene Fotos
                </Button>
                <Button variant="primary" disabled={locked} onClick={takePhoto}>
                  Foto aufnehmen
                </Button>
              </Actions>
            ) : null}
            {step === "crop" && draft ? (
              <Actions>
                {draft.note === "CUT" || draft.note === "NONE" ? (
                  <Button variant="secondary" disabled={locked} onClick={takePhoto}>
                    Neu fotografieren
                  </Button>
                ) : (
                  <Button variant="secondary" disabled={locked} onClick={() => setDraft({ ...draft, quad: fullQuad(draft.photo.pixels.width, draft.photo.pixels.height) })}>
                    Ganzes Foto
                  </Button>
                )}
                <Button variant="primary" disabled={locked || !cropUsable} onClick={() => void accept()}>
                  Zuschnitt passt
                </Button>
              </Actions>
            ) : null}
            {step === "pages" ? (
              <Actions>
                <Button variant="secondary" disabled={locked} onClick={takePhoto}>
                  Weitere Seite
                </Button>
                <Button variant="primary" disabled={locked} onClick={() => void send()}>
                  Fertig, senden
                </Button>
              </Actions>
            ) : null}
            {step === "done" && outcome ? (
              <Actions>
                <Button variant="secondary" onClick={takePhoto}>
                  Nächsten Beleg scannen
                </Button>
                {booking && saved.length > 0 ? (
                  <AllowedLink hide href={saved.length > 1 ? bookingHref(saved[0]!, 1) : `/eingang/${saved[0]!}`} className={buttonClass("primary")}>
                    {saved.length > 1 ? `${saved.length} Belege jetzt buchen` : "Jetzt buchen"}
                  </AllowedLink>
                ) : "id" in outcome ? (
                  <AllowedLink hide href={`/eingang/${outcome.id}`} className={buttonClass("primary")}>
                    Beleg öffnen
                  </AllowedLink>
                ) : null}
              </Actions>
            ) : null}
          </footer>
        </div>
      </dialog>
      <ConfirmDialog ref={discard} title="Scan verwerfen?" message="Die Aufnahme ist noch nicht gesendet und geht verloren." confirmLabel="Verwerfen" cancelLabel="Weiter scannen" tone="danger" onConfirm={close} />
    </>
  );
}

/** Knopfleiste unten im Daumenbereich: rechts der Hauptknopf. */
function Actions({ children }: { children: ReactNode }) {
  return <div className="flex w-full gap-2 *:min-h-12 *:flex-1">{children}</div>;
}

function Done({ outcome }: { outcome: UploadOutcome }) {
  return (
    <div className="mx-auto max-w-sm space-y-4 px-4 py-10 text-center">
      <p aria-hidden="true" className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-ledger-tint/18 text-3xl text-ledger">
        ✓
      </p>
      <p role="status" className="text-ink">
        {outcome.kind === "already-present"
          ? "Dieser Beleg war schon vorhanden. Er wurde nicht doppelt gespeichert."
          : outcome.kind === "possible-duplicate"
            ? "Gespeichert, aber vielleicht doppelt: Es gibt schon einen ähnlichen Beleg."
            : "Der Beleg liegt jetzt sicher in der Belegliste."}
      </p>
      <p className="text-sm text-ink-muted">Der Scan ist eine Kopie. Das Papier erst wegwerfen, wenn für den Betrieb geregelt ist, dass das erlaubt ist (Verfahrensdokumentation; im Zweifel die Steuerberatung fragen).</p>
    </div>
  );
}

/** Belegtyp: sinnvoll vorbelegt und eingeklappt, damit ihn niemand waehlen muss. */
export function DocTypeChoice({ id, value, onChange, disabled, hint }: { id: string; value: string; onChange: (v: string) => void; disabled?: boolean; hint?: string }) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer py-1 text-ink-soft">
        Belegtyp: <span className="font-medium text-ink">{docTypeText(value)}</span> <span className="text-ink-muted underline">ändern</span>
      </summary>
      <label htmlFor={id} className="sr-only">
        Belegtyp
      </label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} className="mt-1 min-h-11 w-full rounded-md border border-rule-strong bg-sheet px-2 py-1.5 sm:w-auto">
        {DOC_TYPE_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {hint ? <p className="mt-1 text-xs text-ink-muted">{hint}</p> : null}
    </details>
  );
}
