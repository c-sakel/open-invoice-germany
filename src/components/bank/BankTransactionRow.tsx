"use client";

import { useMayEdit } from "@/components/auth/RoleProvider";
import Link from "next/link";
import { useRef, useState } from "react";
import { confirmMatchAction, ignoreAction, reopenAction, returnAction, undoAction } from "@/app/bankabgleich/actions";
import { acceptProposalsAction, createRuleFromLearnedAction } from "@/app/bankabgleich/accounting-actions";
import { Button, buttonClass } from "@/components/ui/Button";
import type { ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { formatCents } from "@/lib/money";
import type { BankCatalogDto } from "./bank-accounting-core";
import { BankAssignDialog } from "./BankAssignDialog";
import { BankAssignmentList } from "./BankAssignmentList";
import { BankIgnoreDialog } from "./BankIgnoreDialog";
import { BankMatchDialog } from "./BankMatchDialog";
import { BankReasonDialog } from "./BankReasonDialog";
import { PROPOSAL_NOTE_LABELS, RETURN_REASON_LABELS, describeReturnResult, isOpenRow, originBadge, proposalReason, proposalText, restCents, type BankActionResult, type BankRowView } from "./bank-view";

const dayFmt = new Intl.DateTimeFormat("de-DE", { timeZone: "UTC", day: "2-digit", month: "2-digit", year: "numeric" });
const LINK = "text-sm font-medium text-pen underline hover:text-pen-strong";
const TAG = "rounded px-1.5 py-0.5 text-xs font-medium";

/** Fuehrt eine Aktion aus und meldet ueber der Liste; `null` = erfolgreich, sonst der Fehlertext fuer den Dialog. */
export type Exec = <T>(p: Promise<BankActionResult<T>>, ok: (data: T) => string) => Promise<string | null>;

interface Props {
  row: BankRowView;
  exec: Exec;
  /** `null` = Buchhaltung aus. */
  catalog: BankCatalogDto | null;
  /** Auswahl fuer „Ausgewählte übernehmen“; ohne = nicht waehlbar. */
  selection?: { checked: boolean; onChange: (checked: boolean) => void };
}

/** Ein Umsatz: wer, wofuer, wie viel, darunter der Vorschlag im Klartext mit „Übernehmen“ und „Anders zuordnen“. */
export function BankTransactionRow({ row, exec, catalog, selection }: Props) {
  const mayEdit = useMayEdit();
  const [paymentId, setPaymentId] = useState(row.returnSuggestions[0]?.paymentId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matchRef = useRef<ConfirmDialogHandle>(null);
  const open = isOpenRow(row);
  // Rueckgabe einer eigenen Zahlung (OWN_RETURN) ist nie einer Kundenrechnung zuordenbar.
  const openForMatch = open && row.direction === "CRDT" && row.kind !== "OWN_RETURN";
  const proposal = open ? (row.proposal ?? null) : null;
  const isReturn = row.status === "RETURN" || row.status === "RETURN_DONE";
  const undoable = row.matches.filter((m) => m.kind === "PAYMENT" && m.paymentId && !m.undone);
  const name = row.counterpartyName ?? "Unbekannt";
  const onMatch = (allocations: Parameters<Parameters<typeof BankMatchDialog>[0]["onConfirm"]>[0]) =>
    exec(confirmMatchAction(row.id, { allocations, expectedAllocatedCents: row.allocatedCents }), (d) => `${d.payments} Zahlung(en) gebucht.`);
  const report = (message: string) => void exec(Promise.resolve({ ok: true as const, data: message }), (d) => d);

  async function accept() {
    if (proposal === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      const one = acceptProposalsAction({ items: [{ transactionId: row.id, fingerprint: proposal.fingerprint }] }).then((r): BankActionResult<null> => {
        if (!r.ok) return r;
        const result = r.data[0];
        return result?.ok ? { ok: true, data: null } : { ok: false, error: result?.error ?? "Die Zahlung wurde nicht gebucht." };
      });
      const missing = proposal.notes.includes("RECEIPT_MISSING") ? " Der Beleg fehlt noch und steht unter „Belege fehlen“." : "";
      setError(await exec(one, () => `${name}, ${formatCents(row.amountCents, row.currency)}: gebucht als ${proposalText(proposal, row.currency)}.${missing}`));
    } catch {
      setError("Keine Antwort vom Server. Bitte die Seite neu laden und nachsehen, ob die Zahlung gebucht wurde.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="space-y-3 rounded-[var(--radius-card)] border border-rule bg-surface p-3 text-sm sm:p-4">
      <div className="flex items-start gap-3">
        {selection ? (
          <input
            type="checkbox"
            checked={selection.checked}
            onChange={(e) => selection.onChange(e.target.checked)}
            aria-label={`${name}, ${formatCents(row.amountCents, row.currency)} auswählen`}
            className="mt-0.5 size-5 shrink-0 accent-pen"
          />
        ) : null}
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-start justify-between gap-3">
            <p className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{name}</p>
            <p className={`shrink-0 font-medium tabular-nums ${row.direction === "DBIT" ? "text-ink" : "text-ledger"}`}>
              {row.direction === "DBIT" ? "−" : "+"}
              {formatCents(row.amountCents, row.currency)}
            </p>
          </div>
          <p className="text-ink-soft [overflow-wrap:anywhere]">
            {dayFmt.format(new Date(row.bookingDate))}
            {row.remittance ? ` · ${row.remittance}` : ""}
          </p>
          {row.counterpartyIban || originBadge(row.origin) || row.status === "PARTIAL" ? (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
              {row.status === "PARTIAL" ? <span className={`${TAG} bg-seal/10 text-seal`}>Noch offen: {formatCents(restCents(row), row.currency)}</span> : null}
              {row.counterpartyIban ? <span>{row.counterpartyIban}</span> : null}
              {originBadge(row.origin) ? <span>{originBadge(row.origin)}</span> : null}
            </p>
          ) : null}
          {isReturn && (
            <p className="text-xs">
              {row.status === "RETURN" ? (
                <span className={`${TAG} bg-stamp/10 text-stamp`}>Rückbuchung – prüfen</span>
              ) : (
                <span className={`${TAG} bg-ledger/10 text-ledger`}>{row.ignoredReason ? `Rückbuchung erledigt: ${row.ignoredReason}` : "Rückbuchung gegengebucht"}</span>
              )}
              {row.returnReason && <span className="ml-2 text-ink-muted">Code {row.returnReason}</span>}
            </p>
          )}
          {row.payoutHint && <p className="text-xs text-ink-muted">{row.payoutHint}</p>}
          {row.status === "IGNORED" && <p className="text-xs text-ink-muted">Ignoriert{row.ignoredReason ? `: ${row.ignoredReason}` : ""}</p>}
          {row.kind === "OWN_RETURN" && (
            <p className="text-xs">
              <span className={`${TAG} bg-well text-ink-soft`}>Rückgabe einer eigenen Zahlung</span>
              <span className="ml-2 text-ink-muted">Wird nie einer Kundenrechnung zugeordnet, nur als Umbuchung.</span>
            </p>
          )}
          {row.status === "RETURN" && row.returnSuggestions.length > 0 && (
            <p className="text-xs text-ink-muted">
              Betroffene Zahlung: {row.returnSuggestions.map((s) => `${s.number} (${formatCents(s.amountCents, row.currency)}, ${RETURN_REASON_LABELS[s.reason]})`).join("; ")}
            </p>
          )}
          {catalog && <BankAssignmentList row={row} onDone={report} />}
          {row.matches.length > 0 && (
            <ul className="text-xs text-ink-muted">
              {row.matches.map((m) => (
                <li key={m.id} className={m.undone ? "line-through" : undefined}>
                  {m.kind === "REVERSAL" ? "Gegenbuchung" : m.kind === "UNDO" ? "Rücknahme" : m.kind === "SKONTO" ? "Skonto" : "Zahlung"} {m.invoiceNumber ?? ""} · {formatCents(m.amountCents, row.currency)}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {proposal ? (
        <div className="space-y-1 rounded-md bg-pen-wash px-3 py-2">
          <p className="font-medium text-ink [overflow-wrap:anywhere]">
            <span className="font-normal text-ink-soft">Vorschlag: </span>
            {proposalText(proposal, row.currency)}
          </p>
          <p className="text-xs text-ink-soft [overflow-wrap:anywhere]">
            {proposalReason(proposal)}
            {proposal.level === "CHECK" ? ". Bitte genau prüfen." : "."}
          </p>
          {proposal.notes.length > 0 ? (
            <p className="flex flex-wrap gap-2">
              {proposal.notes.map((n) => (
                <span key={n} className={`${TAG} bg-seal/10 text-seal`}>
                  {PROPOSAL_NOTE_LABELS[n]}
                </span>
              ))}
            </p>
          ) : null}
          {mayEdit && catalog && proposal.kind === "CATEGORY" && proposal.source === "LEARNED" ? (
            <button
              type="button"
              onClick={() => void exec(createRuleFromLearnedAction(row.id), () => "Regel angelegt. Sie schlägt nur vor; ändern lässt sie sich unter Bankregeln.").then(setError)}
              className="text-xs font-medium text-pen underline hover:text-pen-strong"
            >
              Regel daraus anlegen
            </button>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-stamp">
          {error}
        </p>
      ) : null}

      <div className={mayEdit ? "flex flex-wrap items-center gap-2 empty:hidden" : "hidden"}>
        {proposal?.acceptable ? (
          <Button variant="primary" size="sm" disabled={busy} onClick={() => void accept()}>
            {busy ? "Wird gebucht …" : "Übernehmen"}
          </Button>
        ) : proposal?.kind === "RECEIPT" ? (
          <Link href={`/eingang/${encodeURIComponent(proposal.incomingInvoiceId)}?zahlung=${encodeURIComponent(row.id)}`} className={buttonClass("primary", "sm")}>
            Beleg prüfen
          </Link>
        ) : null}
        {catalog && open ? (
          <BankAssignDialog
            row={row}
            catalog={catalog}
            triggerLabel={row.kind === "OWN_RETURN" ? "Rückgabe zuordnen" : proposal ? "Anders zuordnen" : "Zuordnen"}
            {...(openForMatch ? { onMatchInvoice: () => matchRef.current?.open() } : {})}
            onDone={report}
          />
        ) : null}
        {openForMatch ? <BankMatchDialog row={row} dialogRef={matchRef} triggerLabel={catalog ? null : proposal ? "Anders zuordnen" : "Zuordnen"} onConfirm={onMatch} /> : null}
        {catalog && open ? <BankIgnoreDialog onIgnore={(input) => exec(ignoreAction(row.id, input), () => "Umsatz ignoriert.")} /> : null}
        {!catalog && open ? (
          <BankReasonDialog
            triggerLabel="Ignorieren"
            quiet
            title="Umsatz ignorieren"
            message="Der Umsatz wird nicht zugeordnet und aus der Liste „Offen“ genommen. Er kann wieder geöffnet werden."
            fieldLabel="Grund"
            confirmLabel="Ignorieren"
            minLength={3}
            onSubmit={(reason) => exec(ignoreAction(row.id, { reason }), () => "Umsatz ignoriert.")}
          />
        ) : null}
        {undoable.map((m) => (
          <BankReasonDialog
            key={m.id}
            triggerLabel={`Zurücknehmen ${m.invoiceNumber ?? ""}`.trim()}
            title="Zuordnung zurücknehmen"
            tone="danger"
            message={`Die Zahlung ${formatCents(m.amountCents, row.currency)} auf ${m.invoiceNumber ?? "die Rechnung"} wird per Gegenbuchung storniert. Die ursprüngliche Buchung bleibt erhalten.`}
            fieldLabel="Grund"
            confirmLabel="Gegenbuchen"
            minLength={3}
            onSubmit={(reason) => exec(undoAction(row.id, { matchId: m.id, reason }), () => "Zuordnung zurückgenommen.")}
          />
        ))}
        {(row.status === "IGNORED" || (row.status === "RETURN_DONE" && row.ignoredReason)) && (
          <button type="button" onClick={() => void exec(reopenAction(row.id), () => "Umsatz wieder geöffnet.").then(setError)} className={LINK}>
            Wieder öffnen
          </button>
        )}
        {row.status === "RETURN" && row.direction === "DBIT" && (
          <BankReasonDialog
            triggerLabel="Gegenbuchen"
            title="Rücklastschrift gegenbuchen"
            tone="danger"
            canSubmit={paymentId !== ""}
            message={
              row.returnSuggestions.length > 0
                ? "Die gewählte Zahlung wird per Gegenbuchung storniert. Eine Rückgabegebühr der Bank wird nicht gebucht."
                : "Es wurde keine passende Zahlung gefunden. Bitte den Umsatz stattdessen mit Grund erledigen."
            }
            extra={
              row.returnSuggestions.length > 0 ? (
                <label className="block text-sm">
                  <span className="mb-1 block font-medium text-ink-soft">Zahlung</span>
                  <select value={paymentId} onChange={(e) => setPaymentId(e.target.value)} className="w-full rounded-md border border-rule-strong bg-paper px-2 py-1 text-sm">
                    {row.returnSuggestions.map((s) => (
                      <option key={s.paymentId} value={s.paymentId}>
                        {s.number} · {formatCents(s.amountCents, row.currency)}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null
            }
            fieldLabel="Bemerkung"
            confirmLabel="Gegenbuchen"
            minLength={0}
            onSubmit={(reason) => exec(returnAction(row.id, { paymentId, ...(reason ? { reason } : {}) }), (d) => describeReturnResult(d, row.currency, formatCents).join(" "))}
          />
        )}
        {row.status === "RETURN" && (
          <BankReasonDialog
            triggerLabel="Erledigen mit Grund"
            title="Rückbuchung erledigen"
            message="Die Rückbuchung wird ohne Gegenbuchung als erledigt markiert. Es wird nichts gebucht."
            fieldLabel="Grund"
            confirmLabel="Erledigen"
            minLength={3}
            onSubmit={(reason) => exec(ignoreAction(row.id, { reason }), () => "Rückbuchung erledigt.")}
          />
        )}
        {row.direction === "DBIT" && row.kind === "REGULAR" && !isReturn ? (
          <Link prefetch={false} href={`/buchhaltung/regelmaessig/neu?zahlung=${encodeURIComponent(row.id)}`} aria-label={`${name}: kommt regelmäßig`} className={buttonClass("quiet", "sm")}>
            Kommt regelmäßig
          </Link>
        ) : null}
      </div>
    </li>
  );
}
