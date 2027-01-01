"use client";

import { useMayEdit } from "@/components/auth/RoleProvider";
import { AllowedLink } from "@/components/auth/AllowedLink";
import { useRef, useState, type ReactNode } from "react";
import { confirmMatchAction, ignoreAction, reopenAction, returnAction, undoAction } from "@/app/bankabgleich/actions";
import { createRuleFromLearnedAction } from "@/app/bankabgleich/accounting-actions";
import { Button, buttonClass } from "@/components/ui/Button";
import type { ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { Avatar } from "@/components/ui/Avatar";
import { formatCents } from "@/lib/money";
import { AmountText } from "./AmountText";
import type { BankCatalogDto } from "./bank-accounting-core";
import { BankAssignDialog } from "./BankAssignDialog";
import { BankAssignmentList } from "./BankAssignmentList";
import { BankIgnoreDialog } from "./BankIgnoreDialog";
import { BankMatchDialog } from "./BankMatchDialog";
import { BankReasonDialog } from "./BankReasonDialog";
import { BankRowMenu, type RowMenuItem } from "./BankRowMenu";
import { PROPOSAL_NOTE_LABELS, counterpartyLabel, RETURN_REASON_LABELS, describeReturnResult, isOpenRow, originBadge, proposalReason, proposalText, restCents, type BankActionResult, type BankRowView } from "./bank-view";

const dayFmt = new Intl.DateTimeFormat("de-DE", { timeZone: "UTC", day: "2-digit", month: "2-digit", year: "numeric" });
const TAG = "inline-block rounded px-1.5 py-0.5 text-xs font-medium";
/** Am Handy groessere Knoepfe nebeneinander, am grossen Bildschirm kompakt. */
const ACTION = "max-lg:min-h-10 max-lg:flex-1";

/** Fuehrt eine Aktion aus und meldet unten auf dem Bildschirm; `null` = erfolgreich, sonst der Fehlertext fuer den Dialog. */
export type Exec = <T>(p: Promise<BankActionResult<T>>, ok: (data: T) => string, booked?: boolean) => Promise<string | null>;

interface Props {
  row: BankRowView;
  exec: Exec;
  /** Vorschlag annehmen; `null` = gebucht, sonst der Fehlertext fuer die Zeile. */
  onAccept: (row: BankRowView) => Promise<string | null>;
  /** `null` = Buchhaltung aus. */
  catalog: BankCatalogDto | null;
}

/** Ein Umsatz: links wer, wofuer, wie viel, in der Mitte der Vorschlag bzw. die Zuordnung, rechts „Annehmen“ und „Ändern“. */
export function BankTransactionRow({ row, exec, onAccept, catalog }: Props) {
  const mayEdit = useMayEdit();
  const [paymentId, setPaymentId] = useState(row.returnSuggestions[0]?.paymentId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matchRef = useRef<ConfirmDialogHandle>(null);
  const ignoreRef = useRef<ConfirmDialogHandle>(null);
  const open = isOpenRow(row);
  // Rueckgabe einer eigenen Zahlung (OWN_RETURN) und schon eingetragene Zahlungen sind keiner Kundenrechnung zuordenbar.
  const openForMatch = open && row.direction === "CRDT" && row.kind !== "OWN_RETURN" && !row.recorded;
  const proposal = open ? (row.proposal ?? null) : null;
  const isReturn = row.status === "RETURN" || row.status === "RETURN_DONE";
  const undoable = row.matches.filter((m) => m.kind === "PAYMENT" && m.paymentId && !m.undone);
  const name = counterpartyLabel(row);
  const origin = originBadge(row.origin);
  const onMatch = (allocations: Parameters<Parameters<typeof BankMatchDialog>[0]["onConfirm"]>[0]) =>
    exec(confirmMatchAction(row.id, { allocations, expectedAllocatedCents: row.allocatedCents }), (d) => (d.payments === 1 ? "Gebucht." : `${d.payments} Zahlungen gebucht.`), true);
  const report = (booked: boolean) => (message: string) => void exec(Promise.resolve({ ok: true as const, data: message }), (d) => d, booked);
  const changeLabel = row.kind === "OWN_RETURN" ? "Rückgabe zuordnen" : proposal ? "Ändern" : "Zuordnen";

  async function accept() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setError(await onAccept(row));
    } catch {
      setError("Keine Antwort vom Server. Bitte die Seite neu laden und nachsehen, ob die Zahlung gebucht wurde.");
    } finally {
      setBusy(false);
    }
  }

  const menu: RowMenuItem[] = [
    ...(open ? [{ label: "Ignorieren", onSelect: () => ignoreRef.current?.open() }] : []),
    ...(row.direction === "DBIT" && row.kind === "REGULAR" && !isReturn ? [{ label: "Kommt regelmäßig", href: `/buchhaltung/regelmaessig/neu?zahlung=${encodeURIComponent(row.id)}` }] : []),
    ...(catalog && proposal?.kind === "CATEGORY" && proposal.source === "LEARNED"
      ? [{ label: "Regel daraus anlegen", onSelect: () => void exec(createRuleFromLearnedAction(row.id), () => "Regel angelegt. Sie schlägt nur vor; ändern lässt sie sich unter Bankregeln.").then(setError) }]
      : []),
  ];

  let middle: ReactNode = null;
  if (proposal) {
    middle = (
      <div className="rounded-[var(--radius-control)] bg-well px-4 py-3">
        <p className="font-medium text-ink [overflow-wrap:anywhere]">
          <span className="sr-only">Vorschlag: </span>
          <AmountText text={proposalText(proposal, row.currency)} />
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-soft">
          {proposal.level === "CHECK" ? <span className={`${TAG} bg-seal-tint/12 text-seal`}>Bitte prüfen</span> : null}
          {proposal.notes.map((n) => (
            <span key={n} className={`${TAG} bg-seal-tint/12 text-seal`}>
              {PROPOSAL_NOTE_LABELS[n]}
            </span>
          ))}
          <span className="min-w-0 [overflow-wrap:anywhere]">{proposalReason(proposal)}</span>
        </p>
      </div>
    );
  } else if (open && row.recorded) {
    middle = (
      <div className="rounded-[var(--radius-control)] bg-well px-4 py-3">
        <p className="font-medium text-ink [overflow-wrap:anywhere]">Schon eingetragen: {row.recorded.label}</p>
        <p className="mt-0.5 text-xs text-ink-soft">{row.recorded.text ?? "Sie wird gleich von selbst verbunden. Du musst nichts tun."}</p>
      </div>
    );
  } else if (open && row.matches.length === 0 && (row.assignments ?? []).length === 0) {
    middle = <p className="text-ink-muted lg:px-3">Kein Vorschlag. Ordne die Zahlung bitte selbst zu.</p>;
  }

  return (
    <li className="card space-y-3 px-4 py-4 text-sm sm:px-5 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_14.5rem] lg:items-center lg:gap-x-5 lg:gap-y-2 lg:space-y-0">
      <div className="flex min-w-0 items-start gap-3.5">
        <Avatar name={name} className="size-10" />
        <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <p className="min-w-0 text-base font-semibold text-ink [overflow-wrap:anywhere]">{name}</p>
          <p className={`tabular shrink-0 text-[1.0625rem] font-bold tabular-nums ${row.direction === "DBIT" ? "text-ink" : "text-ledger"}`}>
            {row.direction === "DBIT" ? "−" : "+"}
            {formatCents(row.amountCents, row.currency)}
          </p>
        </div>
        <p className="text-ink-soft [overflow-wrap:anywhere] lg:line-clamp-2" title={row.remittance || undefined}>
          {dayFmt.format(new Date(row.bookingDate))}
          {row.remittance ? ` · ${row.remittance}` : ""}
        </p>
        {row.counterpartyIban || origin || row.status === "PARTIAL" ? (
          <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
            {row.status === "PARTIAL" ? (
              <span className={`${TAG} bg-seal-tint/12 text-seal`}>
                Noch offen: <span className="tabular">{formatCents(restCents(row), row.currency)}</span>
              </span>
            ) : null}
            {row.counterpartyIban ? <span>{row.counterpartyIban}</span> : null}
            {origin ? <span>{origin}</span> : null}
          </p>
        ) : null}
        </div>
      </div>

      <div className="min-w-0 space-y-1 empty:hidden lg:empty:block">
        {middle}
        {isReturn ? (
          <p className="text-xs">
            {row.status === "RETURN" ? (
              <span className={`${TAG} bg-stamp-tint/12 text-stamp`}>Rückbuchung prüfen</span>
            ) : (
              <span className={`${TAG} bg-ledger-tint/12 text-ledger`}>{row.ignoredReason ? `Rückbuchung erledigt: ${row.ignoredReason}` : "Rückbuchung gegengebucht"}</span>
            )}
            {row.returnReason ? <span className="ml-2 text-ink-muted">Code {row.returnReason}</span> : null}
          </p>
        ) : null}
        {row.payoutHint ? <p className="text-xs text-ink-muted">{row.payoutHint}</p> : null}
        {row.status === "IGNORED" ? <p className="text-xs text-ink-muted">Ignoriert{row.ignoredReason ? `: ${row.ignoredReason}` : ""}</p> : null}
        {row.kind === "OWN_RETURN" ? (
          <p className="text-xs">
            <span className={`${TAG} bg-well text-ink-soft`}>Rückgabe einer eigenen Zahlung</span>
            <span className="ml-2 text-ink-muted">Nur als Umbuchung zuordenbar, nie einer Kundenrechnung.</span>
          </p>
        ) : null}
        {row.status === "RETURN" && row.returnSuggestions.length > 0 ? (
          <p className="text-xs text-ink-muted">
            Betroffene Zahlung: <AmountText text={row.returnSuggestions.map((s) => `${s.number} (${formatCents(s.amountCents, row.currency)}, ${RETURN_REASON_LABELS[s.reason]})`).join("; ")} />
          </p>
        ) : null}
        <BankAssignmentList row={row} onDone={report(false)} />
        {row.matches.length > 0 ? (
          <ul className="text-xs text-ink-muted">
            {row.matches.map((m) => (
              <li key={m.id} className={m.undone ? "line-through" : undefined}>
                {m.kind === "REVERSAL" ? "Gegenbuchung" : m.kind === "UNDO" ? "Rücknahme" : m.kind === "SKONTO" ? "Skonto" : "Zahlung"} {m.invoiceNumber ?? ""} · <span className="tabular">{formatCents(m.amountCents, row.currency)}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className={mayEdit ? "flex flex-wrap items-center gap-2 lg:justify-end" : "hidden"}>
        {proposal?.acceptable ? (
          <Button variant={proposal.level === "SURE" ? "primary" : "secondary"} size="sm" className={ACTION} disabled={busy} onClick={() => void accept()}>
            {busy ? "Wird gebucht …" : "Annehmen"}
          </Button>
        ) : proposal?.kind === "RECEIPT" ? (
          <AllowedLink hide href={`/eingang/${encodeURIComponent(proposal.incomingInvoiceId)}?zahlung=${encodeURIComponent(row.id)}`} className={`${buttonClass("primary", "sm")} ${ACTION}`}>
            Beleg prüfen
          </AllowedLink>
        ) : null}
        {catalog && open ? (
          <BankAssignDialog row={row} catalog={catalog} triggerLabel={changeLabel} {...(openForMatch ? { onMatchInvoice: () => matchRef.current?.open() } : {})} onDone={report(true)} />
        ) : null}
        {openForMatch ? <BankMatchDialog row={row} dialogRef={matchRef} triggerLabel={catalog ? null : changeLabel} onConfirm={onMatch} /> : null}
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
        {row.status === "IGNORED" || (row.status === "RETURN_DONE" && row.ignoredReason) ? (
          <Button variant="secondary" size="sm" className="max-lg:min-h-10" onClick={() => void exec(reopenAction(row.id), () => "Umsatz wieder geöffnet.").then(setError)}>
            Wieder öffnen
          </Button>
        ) : null}
        {row.status === "RETURN" && row.direction === "DBIT" ? (
          <BankReasonDialog
            triggerLabel="Gegenbuchen"
            button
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
        ) : null}
        {row.status === "RETURN" ? (
          <BankReasonDialog
            triggerLabel="Erledigen mit Grund"
            button
            title="Rückbuchung erledigen"
            message="Die Rückbuchung wird ohne Gegenbuchung als erledigt markiert. Es wird nichts gebucht."
            fieldLabel="Grund"
            confirmLabel="Erledigen"
            minLength={3}
            onSubmit={(reason) => exec(ignoreAction(row.id, { reason }), () => "Rückbuchung erledigt.")}
          />
        ) : null}
        <BankRowMenu label={`Mehr zu ${name}`} items={menu} />
      </div>

      {error ? (
        <p role="alert" className="text-stamp lg:col-span-3">
          {error}
        </p>
      ) : null}
      {open ? (
        catalog ? (
          <BankIgnoreDialog dialogRef={ignoreRef} onIgnore={(input) => exec(ignoreAction(row.id, input), () => "Umsatz ignoriert.")} />
        ) : (
          <BankReasonDialog
            triggerLabel={null}
            dialogRef={ignoreRef}
            title="Umsatz ignorieren"
            message="Der Umsatz wird nicht zugeordnet und aus der Liste „Offen“ genommen. Er kann wieder geöffnet werden."
            fieldLabel="Grund"
            confirmLabel="Ignorieren"
            minLength={3}
            onSubmit={(reason) => exec(ignoreAction(row.id, { reason }), () => "Umsatz ignoriert.")}
          />
        )
      ) : null}
    </li>
  );
}
