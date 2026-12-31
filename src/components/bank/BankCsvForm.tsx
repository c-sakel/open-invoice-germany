"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import type { BankAccountChoice } from "@/domain/bank/accounts";
import type { CsvManualRole } from "@/domain/bank/csv/columns";
import type { CsvMapping, CsvTableInfo } from "@/domain/bank/csv/input";

export type CsvQuestion = CsvTableInfo & { accounts: BankAccountChoice[] };
export interface CsvAnswer {
  account?: string;
  mapping?: CsvMapping;
}

const ROLES: ReadonlyArray<{ role: CsvManualRole; label: string }> = [
  { role: "bookingDate", label: "Buchungstag" },
  { role: "amount", label: "Betrag" },
  { role: "debit", label: "Ausgang (Soll)" },
  { role: "credit", label: "Eingang (Haben)" },
  { role: "sign", label: "Kennzeichen Soll/Haben" },
  { role: "name", label: "Name" },
  { role: "remittance", label: "Verwendungszweck" },
  { role: "iban", label: "IBAN der anderen Seite" },
  { role: "valueDate", label: "Wertstellung" },
  { role: "type", label: "Buchungsart" },
  { role: "currency", label: "Währung" },
  { role: "endToEndId", label: "Ende-zu-Ende-Referenz" },
  { role: "ownIban", label: "Eigene IBAN" },
  { role: "status", label: "Status (gebucht, vorgemerkt)" },
];

const FIELD = "w-full min-w-0 rounded-md border border-rule-strong bg-sheet px-2 py-2 text-sm text-ink";
const storageKey = (signature: string): string => `oig-bank-csv:${signature}`;

interface Remembered {
  columns?: Partial<Record<CsvManualRole, number>>;
  account?: string;
}

/** Letzte Antwort zu gleich aufgebauten Dateien; nur Vorbelegung, gesendet wird erst nach einem Klick. */
function remembered(signature: string): Remembered {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(storageKey(signature)) ?? "{}");
    return typeof v === "object" && v !== null ? (v as Remembered) : {};
  } catch {
    return {};
  }
}

export function rememberCsvAnswer(signature: string, answer: CsvAnswer): void {
  try {
    const old = remembered(signature);
    window.localStorage.setItem(storageKey(signature), JSON.stringify({ ...old, ...(answer.mapping ? { columns: answer.mapping.columns } : {}), ...(answer.account ? { account: answer.account } : {}) }));
  } catch {
    // Speicher gesperrt oder voll: beim naechsten Mal wird wieder gefragt.
  }
}

/** Rueckfrage zu einer CSV-Datei: welche Spalte was ist (mit den ersten Zeilen) und zu welchem Konto sie gehoert. */
export function BankCsvForm({ question, askColumns, busy, onSubmit }: { question: CsvQuestion; askColumns: boolean; busy: boolean; onSubmit: (answer: CsvAnswer) => void }) {
  const { columns, rows, accounts } = question;
  const [initial] = useState(() => remembered(question.signature));
  const [roles, setRoles] = useState<Record<number, CsvManualRole>>(() => {
    const known = initial.columns ?? question.guess;
    return Object.fromEntries(Object.entries(known).flatMap(([role, at]) => (typeof at === "number" && at < columns.length ? [[at, role]] : []))) as Record<number, CsvManualRole>;
  });
  const known = accounts.some((a) => a.key === initial.account) ? initial.account! : accounts.length === 1 ? accounts[0]!.key : "";
  const [choice, setChoice] = useState(accounts.length === 0 ? "other" : known);
  const [iban, setIban] = useState("");

  const has = (role: CsvManualRole) => Object.values(roles).includes(role);
  const needsAccount = question.accountMissing && !(askColumns && has("ownIban"));
  const account = choice === "other" ? iban.trim() : choice;
  const missing = !askColumns ? null : !has("bookingDate") ? "Wähle noch die Spalte mit dem Buchungstag." : has("amount") || (has("debit") && has("credit")) ? null : "Wähle noch die Spalte mit dem Betrag (oder Ausgang und Eingang getrennt).";

  function assign(at: number, role: CsvManualRole | "") {
    setRoles((cur) => {
      // Jede Aufgabe gibt es einmal; Betrag schliesst Ausgang/Eingang aus.
      const next = Object.fromEntries(Object.entries(cur).filter(([i, r]) => Number(i) !== at && r !== role && !(role === "amount" && (r === "debit" || r === "credit")) && !((role === "debit" || role === "credit") && r === "amount"))) as Record<number, CsvManualRole>;
      if (role !== "") next[at] = role;
      return next;
    });
  }

  return (
    <form
      className="space-y-4 rounded-md border border-rule bg-paper p-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({
          ...(needsAccount ? { account } : {}),
          ...(askColumns
            ? { mapping: { delimiter: question.delimiter, headerRow: question.headerRow, columns: Object.fromEntries(Object.entries(roles).map(([at, role]) => [role, Number(at)])) } }
            : {}),
        });
      }}
    >
      {askColumns ? (
        <fieldset className="space-y-3">
          <legend className="font-medium text-ink">Was steht in welcher Spalte?</legend>
          <p className="text-ink-soft">Nötig sind Buchungstag und Betrag. Name und Verwendungszweck helfen beim Vorschlagen. Den Rest kannst du auslassen.</p>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {columns.map((title, at) => {
              const examples = [...new Set(rows.map((r) => r[at] ?? "").filter((v) => v !== ""))].slice(0, 3);
              const label = title || `Spalte ${at + 1}`;
              return (
                <li key={at} className="min-w-0 space-y-1.5 rounded-md border border-rule bg-sheet p-3">
                  <label className="block space-y-1.5">
                    <span className="block truncate font-medium text-ink" title={label}>
                      {label}
                    </span>
                    <select value={roles[at] ?? ""} onChange={(e) => assign(at, e.target.value as CsvManualRole | "")} className={FIELD}>
                      <option value="">Nicht übernehmen</option>
                      {ROLES.map((r) => (
                        <option key={r.role} value={r.role}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="line-clamp-2 text-xs text-ink-muted [overflow-wrap:anywhere]">{examples.length > 0 ? `z. B. ${examples.join(" | ")}` : "leer"}</p>
                </li>
              );
            })}
          </ul>
        </fieldset>
      ) : null}
      {needsAccount ? (
        <div className="max-w-md space-y-2">
          <label className="block">
            <span className="mb-1 block font-medium text-ink">Zu welchem Konto gehört die Datei?</span>
            <select value={choice} onChange={(e) => setChoice(e.target.value)} className={FIELD}>
              {accounts.length > 0 ? <option value="">Bitte wählen</option> : null}
              {accounts.map((a) => (
                <option key={a.key} value={a.key}>
                  {a.label}
                </option>
              ))}
              <option value="other">Anderes Konto (IBAN eingeben)</option>
            </select>
          </label>
          {choice === "other" ? (
            <label className="block">
              <span className="mb-1 block text-ink-soft">IBAN deines Kontos</span>
              <input value={iban} onChange={(e) => setIban(e.target.value)} maxLength={42} autoComplete="off" placeholder="DE…" className={FIELD} />
            </label>
          ) : null}
          <p className="text-xs text-ink-muted">Die Datei nennt das Konto nicht. Wähle es richtig, sonst landen die Umsätze beim falschen Konto.</p>
        </div>
      ) : null}
      {missing ? <p className="text-ink-soft">{missing}</p> : null}
      <Button variant="primary" type="submit" disabled={busy || missing !== null || (needsAccount && account === "")}>
        {busy ? "Wird gelesen …" : "Weiter zur Vorschau"}
      </Button>
    </form>
  );
}
