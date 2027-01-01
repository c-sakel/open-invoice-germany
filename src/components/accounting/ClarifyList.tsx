"use client";

import { AllowedLink } from "@/components/auth/AllowedLink";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  addMissingAccountAction,
  bookNextOpenMonthAction,
  confirmIstCreditAction,
  dismissTaskAction,
  previewIstCreditAction,
  resolveTaskManuallyAction,
  retryClarifyAction,
  runPostingNowAction,
} from "@/app/actions/accounting";
import { formatCents } from "@/lib/money";
import { useRole } from "@/components/auth/RoleProvider";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button, buttonClass } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { CLARIFY_ACTION_LABEL, clarifyGuide, type ClarifyAction } from "@/domain/accounting/clarify-texts";
import { POSTING_REASON } from "@/domain/accounting/constants";
import { LEDGER_KINDS, type LedgerKind } from "@/schemas/accounting";
import type { IstCreditPreviewResult } from "./accounting-actions-core";
import { OssDecideButtons } from "@/components/oss/OssDecide";
import { ManualLinesEditor, EMPTY_LINE } from "./ManualLinesEditor";
import { ACCOUNTING_DISCLAIMER, LEDGER_KIND_LABEL, buildResolveLines, dayLabel, originLabel, systemGapsForReason, type ClarifyRowDto, type ManualLineRow } from "./accounting-ui";
import { chipClass } from "@/components/ui/chip";

interface Props {
  rows: readonly ClarifyRowDto[];
  counts: { total: number; pending: number; byReason: Readonly<Record<string, number>> };
  /** Gewählter Grund (Filter) oder null. */
  reason: string | null;
  accounts: readonly { number: number; name: string; systemKey?: string | null; kind?: string | null }[];
  /** Fehlende Systemkonten des Kontenrahmens (Steuer-, Skonto-, Geldkonten ohne Nummer). */
  systemGaps?: readonly { systemKey: string; name: string; kind: LedgerKind }[];
  /** Buchhaltung eingerichtet und eingeschaltet. */
  enabled: boolean;
}

const BLOCKED_REASONS: readonly string[] = POSTING_REASON.BLOCKED;

/** Liste "Buchungen klären": Filter je Grund, Zeilen mit Grundtext, Quelle, Alter und den erlaubten Aktionen. */
export function ClarifyList({ rows, counts, reason, accounts, systemGaps = [], enabled }: Props) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const blockedIds = rows.filter((r) => r.status === "BLOCKED").map((r) => r.id);

  function retryAll() {
    setError(null);
    setInfo(null);
    start(async () => {
      const r = reason !== null && BLOCKED_REASONS.includes(reason) ? await retryClarifyAction({ reason }) : await retryClarifyAction({ ids: blockedIds.slice(0, 200) });
      if (r.ok) setInfo(`${r.data.reset} Aufgabe(n) zurückgesetzt${r.data.capped ? " (Höchstzahl je Aktion erreicht, bitte erneut ausführen)" : ""}. „Jetzt buchen“ versucht sie sofort.`);
      else setError(r.error);
      router.refresh();
    });
  }

  function runNow() {
    setError(null);
    setInfo(null);
    start(async () => {
      const r = await runPostingNowAction({});
      if (r.ok) setInfo(`Lauf beendet: ${r.data.posted} gebucht, ${r.data.blocked} blockiert, ${r.data.skipped} übergangen${r.data.remaining > 0 ? `, ${r.data.remaining} noch offen` : ""}.`);
      else setError(r.error);
      router.refresh();
    });
  }

  return (
    <div className="space-y-4">
      <p className="max-w-3xl text-sm text-ink-soft">{ACCOUNTING_DISCLAIMER}</p>
      {!enabled && <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">Die Buchhaltung ist nicht eingeschaltet. Aktionen sind erst nach Einrichtung und Einschalten möglich.</p>}

      <nav aria-label="Filter nach Grund" className="flex flex-wrap gap-2 text-sm">
        <AllowedLink href="/buchhaltung/klaeren" aria-current={reason === null ? "page" : undefined} className={chipClass(reason === null)}>
          {`Alle (${counts.total})`}
        </AllowedLink>
        {Object.entries(counts.byReason).map(([code, n]) => (
          <AllowedLink key={code} href={`/buchhaltung/klaeren?reason=${encodeURIComponent(code)}`} aria-current={reason === code ? "page" : undefined} className={chipClass(reason === code)}>
            {`${clarifyGuide(code).text} (${n})`}
          </AllowedLink>
        ))}
      </nav>

      <div className="flex flex-wrap items-center gap-2">
        {blockedIds.length > 0 && (
          <Button variant="secondary" size="sm" disabled={busy || !enabled} onClick={retryAll}>
            Alle erneut versuchen
          </Button>
        )}
        <Button variant="secondary" size="sm" disabled={busy || !enabled} onClick={runNow}>
          Jetzt buchen
        </Button>
      </div>
      <ErrorBanner message={error ?? undefined} />
      {info && (
        <p role="status" className="text-sm text-ink-soft">
          {info}
        </p>
      )}

      {rows.length === 0 ? (
        <EmptyState text="Nichts zu klären. Alle Buchungsaufgaben sind erledigt." />
      ) : (
        <ul className="divide-y divide-rule card" aria-label="Zu klärende Buchungen">
          {rows.map((r) => (
            <ClarifyRow key={r.id} row={r} accounts={accounts} systemGaps={systemGaps} enabled={enabled} />
          ))}
        </ul>
      )}
    </div>
  );
}

type Mode = null | "ADD_ACCOUNT" | "RESOLVE_MANUALLY" | "DISMISS" | "PREVIEW";

function sourceLabel(s: NonNullable<ClarifyRowDto["source"]>): string {
  return s.kind === "INVOICE" ? `Rechnung ${s.number ?? "ohne Nummer"}` : `Zahlung zu ${s.number ?? "Rechnung"}`;
}

function ClarifyRow({ row, accounts, systemGaps, enabled }: { row: ClarifyRowDto; accounts: Props["accounts"]; systemGaps: NonNullable<Props["systemGaps"]>; enabled: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [mode, setMode] = useState<Mode>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [reasonText, setReasonText] = useState("");
  const [accNumber, setAccNumber] = useState("");
  const [accName, setAccName] = useState("");
  const [accKind, setAccKind] = useState<LedgerKind>("EXPENSE");
  // Fehlendes Systemkonto: Pflicht bei Steuer-/Jahresgründen (sonst blockiert die Aufgabe erneut), bei unbekanntem Konto wahlweise freie Kontoart.
  // Bei unbekanntem Konto nie ein Systemkonto vorwählen oder anbieten (sonst würde eine Aufwandsnummer als Steuerkonto angelegt): freie Kontoart.
  const freeKindAllowed = row.reasonCode === "UNKNOWN_ACCOUNT";
  const gaps = systemGapsForReason(row.reasonCode, systemGaps);
  const [accSys, setAccSys] = useState<string>(gaps[0]?.systemKey ?? "");
  const [lines, setLines] = useState<ManualLineRow[]>([EMPTY_LINE, { ...EMPTY_LINE, side: "C" }]);
  const [date, setDate] = useState("");
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<IstCreditPreviewResult | null>(null);

  function run(fn: () => Promise<{ ok: true; info: string } | { ok: false; error: string }>) {
    setError(null);
    setInfo(null);
    start(async () => {
      const r = await fn();
      if (r.ok) {
        setInfo(r.info);
        setMode(null);
        setReasonText("");
      } else setError(r.error);
      router.refresh();
    });
  }

  function has(a: ClarifyAction): boolean {
    return row.actions.includes(a);
  }
  const off = busy || !enabled;
  // Kontenrahmen, Zuordnung und One-Stop-Shop stellt nur der Inhaber ein.
  const owner = useRole() === "INHABER";
  const taskId = row.id;

  const retry = () => run(async () => {
    const r = await retryClarifyAction({ ids: [taskId] });
    return r.ok ? { ok: true, info: "Zurückgesetzt, der nächste Lauf versucht es erneut." } : r;
  });
  const nextMonth = () => run(async () => {
    const r = await bookNextOpenMonthAction({ taskId });
    return r.ok ? { ok: true, info: `Wird im Monat ab ${dayLabel(r.data.bookingDay)} gebucht.` } : r;
  });
  const addAccount = () => run(async () => {
    const number = /^\d{1,8}$/.test(accNumber.trim()) ? Number(accNumber.trim()) : 0;
    const r = await addMissingAccountAction(accSys !== "" ? { number, name: accName, systemKey: accSys } : { number, name: accName, kind: accKind });
    return r.ok ? { ok: true, info: `Konto ${r.data.number} angelegt, ${r.data.released} Aufgabe(n) wieder offen.` } : r;
  });
  const resolve = () => run(async () => {
    const built = buildResolveLines(lines, accounts);
    if (!built.ok) return built;
    const r = await resolveTaskManuallyAction({ taskId, reason: reasonText, lines: built.lines, ...(date !== "" ? { date } : {}), ...(text.trim() !== "" ? { text } : {}) });
    return r.ok ? { ok: true, info: `Gebucht als ${r.data.seq}/${r.data.fiscalYear}.` } : r;
  });
  const dismiss = () => run(async () => {
    const r = await dismissTaskAction({ taskId, reason: reasonText });
    return r.ok ? { ok: true, info: "Ohne Buchung erledigt." } : r;
  });
  const showPreview = () => {
    setError(null);
    setInfo(null);
    start(async () => {
      const r = await previewIstCreditAction({ taskId });
      if (r.ok) {
        setPreview(r.data);
        setMode("PREVIEW");
      } else setError(r.error);
    });
  };
  const confirmCredit = (digest: string) => run(async () => {
    const r = await confirmIstCreditAction({ taskId, digest });
    return r.ok ? { ok: true, info: `Gebucht als ${r.data.seq}/${r.data.fiscalYear}.` } : r;
  });

  const toggle = (m: Exclude<Mode, null>) => setMode((cur) => (cur === m ? null : m));

  return (
    <li className="space-y-2 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-medium">{originLabel(row.origin)}</span>
        {row.source && (
          <span className="text-ink-soft">
            {`${sourceLabel(row.source)}, ${dayLabel(row.source.day)}, ${formatCents(row.source.amountCents)}`}
          </span>
        )}
        <span className="text-xs text-ink-muted">{row.ageDays === 1 ? "1 Tag alt" : `${row.ageDays} Tage alt`}</span>
        {row.attempts > 0 && <span className="text-xs text-ink-muted">{`${row.attempts} Versuch(e)`}</span>}
      </div>
      {row.status === "BLOCKED" ? (
        <>
          <p className="font-medium text-stamp">{row.reasonText ?? "Buchung nicht möglich"}</p>
          {row.hint && <p className="max-w-3xl text-ink-soft">{row.hint}</p>}
          {row.retryAfter && <p className="text-xs text-ink-muted">{`Nächster automatischer Versuch frühestens am ${dayLabel(row.retryAfter)}.`}</p>}
        </>
      ) : (
        <p className="text-ink-soft">Wartet auf den nächsten Buchungslauf.</p>
      )}

      {has("DECIDE_OSS") && row.ossInvoiceId !== undefined && <OssDecideButtons invoiceIds={[row.ossInvoiceId]} />}
      {row.actions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {owner && has("ADD_ACCOUNT") && row.reasonCode === "MISSING_MAPPING" && (
            <AllowedLink hide href="/einstellungen/datev" className={buttonClass("secondary", "sm")}>
              Kontenzuordnung öffnen
            </AllowedLink>
          )}
          {owner && has("ADD_ACCOUNT") && row.reasonCode !== "MISSING_MAPPING" && <Button variant="secondary" size="sm" disabled={off} onClick={() => toggle("ADD_ACCOUNT")}>{CLARIFY_ACTION_LABEL.ADD_ACCOUNT}</Button>}
          {owner && has("SET_OSS") && (
            <AllowedLink hide href="/einstellungen/buchhaltung#oss" className={buttonClass("primary", "sm")}>
              {CLARIFY_ACTION_LABEL.SET_OSS}
            </AllowedLink>
          )}
          {has("BOOK_NEXT_OPEN_MONTH") && <Button variant="secondary" size="sm" disabled={off} onClick={nextMonth}>{CLARIFY_ACTION_LABEL.BOOK_NEXT_OPEN_MONTH}</Button>}
          {has("PREVIEW_IST_CREDIT") && <Button variant="secondary" size="sm" disabled={off} onClick={showPreview}>{CLARIFY_ACTION_LABEL.PREVIEW_IST_CREDIT}</Button>}
          {has("RESOLVE_MANUALLY") && <Button variant="secondary" size="sm" disabled={off} onClick={() => toggle("RESOLVE_MANUALLY")}>{CLARIFY_ACTION_LABEL.RESOLVE_MANUALLY}</Button>}
          {has("DISMISS") && <Button variant="secondary" size="sm" disabled={off} onClick={() => toggle("DISMISS")}>{CLARIFY_ACTION_LABEL.DISMISS}</Button>}
          {has("RETRY") && <Button variant="quiet" size="sm" disabled={off} onClick={retry}>{CLARIFY_ACTION_LABEL.RETRY}</Button>}
        </div>
      )}

      {!owner && (has("ADD_ACCOUNT") || has("SET_OSS")) && <p className="text-ink-muted">Das richtet der Inhaber ein. Danach läuft die Buchung weiter.</p>}

      {mode === "ADD_ACCOUNT" && (
        <div className="max-w-3xl space-y-2 rounded-md bg-well p-3">
          {gaps.length === 0 && !freeKindAllowed ? (
            <p className="text-sm text-ink-soft">
              Es fehlt kein Systemkonto im Kontenrahmen. Bitte die{" "}
              <AllowedLink href="/einstellungen/datev" className="font-medium text-pen hover:underline">
                Kontenzuordnung
              </AllowedLink>{" "}
              prüfen und danach erneut versuchen.
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-[1fr_8rem_1fr_auto] sm:items-end">
              <label className="flex flex-col gap-1 text-xs text-ink-muted">
                Fehlendes Konto
                <select
                  value={accSys}
                  onChange={(e) => {
                    setAccSys(e.target.value);
                    const g = gaps.find((x) => x.systemKey === e.target.value);
                    if (g && accName.trim() === "") setAccName(g.name);
                  }}
                  className={inputCls}
                >
                  {gaps.map((g) => (
                    <option key={g.systemKey} value={g.systemKey}>
                      {g.name}
                    </option>
                  ))}
                  {freeKindAllowed && <option value="">Anderes Konto (Kontoart wählen)</option>}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs text-ink-muted">
                Kontonummer
                <input inputMode="numeric" value={accNumber} onChange={(e) => setAccNumber(e.target.value)} className={inputCls} />
              </label>
              <label className="flex flex-col gap-1 text-xs text-ink-muted">
                Bezeichnung
                <input value={accName} maxLength={60} onChange={(e) => setAccName(e.target.value)} className={inputCls} />
              </label>
              <Button variant="primary" size="sm" disabled={off || accNumber.trim() === "" || accName.trim() === "" || (accSys === "" && !freeKindAllowed)} onClick={addAccount}>
                Konto anlegen
              </Button>
              {accSys === "" && freeKindAllowed && (
                <label className="flex flex-col gap-1 text-xs text-ink-muted sm:col-span-4">
                  Kontoart
                  <select value={accKind} onChange={(e) => setAccKind(LEDGER_KINDS.find((k) => k === e.target.value) ?? "EXPENSE")} className={inputCls}>
                    {LEDGER_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {LEDGER_KIND_LABEL[k]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}
        </div>
      )}

      {mode === "RESOLVE_MANUALLY" && (
        <div className="space-y-3 rounded-md bg-well p-3">
          <ManualLinesEditor rows={lines} onChange={setLines} accounts={accounts} settleOptions={row.settleOptions} disabled={off} />
          <div className="grid gap-2 sm:grid-cols-[10rem_1fr]">
            <label className="flex flex-col gap-1 text-xs text-ink-muted">
              Buchungsdatum (optional)
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink-muted">
              Buchungstext (optional)
              <input value={text} maxLength={200} onChange={(e) => setText(e.target.value)} className={inputCls} />
            </label>
          </div>
          <label className="flex flex-col gap-1 text-xs text-ink-muted">
            Begründung (10 bis 500 Zeichen)
            <textarea value={reasonText} rows={2} maxLength={500} onChange={(e) => setReasonText(e.target.value)} className={inputCls} />
          </label>
          <Button variant="primary" size="sm" disabled={off || reasonText.trim().length < 10} onClick={resolve}>
            Buchen
          </Button>
        </div>
      )}

      {mode === "DISMISS" && (
        <div className="space-y-2 rounded-md bg-well p-3">
          <label className="flex flex-col gap-1 text-xs text-ink-muted">
            Begründung (10 bis 500 Zeichen)
            <textarea value={reasonText} rows={2} maxLength={500} onChange={(e) => setReasonText(e.target.value)} className={inputCls} />
          </label>
          <Button variant="primary" size="sm" disabled={off || reasonText.trim().length < 10} onClick={dismiss}>
            Ohne Buchung erledigen
          </Button>
        </div>
      )}

      {mode === "PREVIEW" && preview && (
        <div className="space-y-2 rounded-md bg-well p-3">
          {preview.kind === "BLOCKED" ? (
            <p className="text-stamp">{preview.reasonText}</p>
          ) : (
            <>
              <p className="text-xs text-ink-muted">{`Vorgeschlagene Buchung vom ${dayLabel(preview.bookingDay)}: ${preview.text}`}</p>
              <div className="overflow-x-auto">
                <table className="w-full max-w-xl text-left">
                  <caption className="sr-only">Vorgeschlagene Buchungszeilen</caption>
                  <tbody>
                    {preview.lines.map((l, i) => (
                      <tr key={i} className="border-t border-rule">
                        <td className="py-1 pr-3">{l.accountNumber}</td>
                        <td className="py-1 pr-3">{l.side === "D" ? "Soll" : "Haben"}</td>
                        <td className="py-1 pr-3 text-right tabular-nums">{formatCents(l.amountCents)}</td>
                        <td className="py-1 text-xs text-ink-muted">{l.taxCode ?? ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {has("CONFIRM_IST_CREDIT") && (
                <Button variant="primary" size="sm" disabled={off} onClick={() => confirmCredit(preview.digest)}>
                  {CLARIFY_ACTION_LABEL.CONFIRM_IST_CREDIT}
                </Button>
              )}
            </>
          )}
        </div>
      )}

      <ErrorBanner message={error ?? undefined} />
      {info && (
        <p role="status" className="text-xs text-ink-soft">
          {info}
        </p>
      )}
    </li>
  );
}
