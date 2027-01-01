"use client";

/**
 * Maske einer Einnahme (neu oder Entwurf): Art, Kunde, Daten, Steuerfall und Betraege. Fehler stehen am Feld und am
 * Knopf. Eine moegliche Dublette muss ausdruecklich bestaetigt werden, die eigene Rechnung ist nie buchbar.
 */
import { AllowedLink } from "@/components/auth/AllowedLink";
import { deniedText } from "@/lib/auth/messages";
import { useRouter } from "next/navigation";
import { useCallback, useId, useRef, useState, useTransition, type ReactNode } from "react";
import { discardIncomeAction, rereadIncomeAction, saveIncomeAction } from "@/app/actions/income";
import { NewCustomerDialog, type NewCustomerInitial } from "@/components/editor/NewCustomerDialog";
import { inputCls } from "@/components/forms/fields";
import { CostCenterSelect } from "@/components/cost-center/CostCenterSelect";
import type { CostCenterOption } from "@/domain/cost-center/manage";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { SearchSelect } from "@/components/ui/SearchSelect";
import { loadActiveCustomersByIds, loadCustomerById, searchCustomers } from "@/components/ui/customer-lookup";
import { useAction } from "@/components/ui/use-action";
import { INCOME_ERRORS } from "@/domain/income/errors";
import type { IncomeConflict } from "@/domain/income/duplicates";
import { INCOME_KIND_LABEL, INCOME_KINDS, INCOME_SCHEME_LABEL, INCOME_TAX_RATES, isIncomeKind, schemeHasTax, schemesFor, type IncomeKind, type IncomeTaxScheme } from "@/domain/income/types";
import { formatCents } from "@/lib/money";
import { fromCents } from "@/lib/editor/parse";
import { formatTaxRate } from "@/lib/tax-rate";
import { countryOptions } from "@/lib/countries";
import { EU_COUNTRY_CODES } from "@/lib/tax";
import { OSS_KIND_LABEL, OSS_KINDS, type OssKind } from "@/domain/oss/classify";
import { standardRateBasisPoints } from "@/domain/oss/standard-rates";
import { defaultScheme, editRow, emptyRow, isSale, KIND_HINT, rowOf, rowsGross, rowsToLines, type AmountRow } from "./income-ui";

export interface IncomeFormValues {
  kind: IncomeKind;
  number: string;
  issueDate: string;
  deliveryDate: string;
  deliveryEnd: string;
  dueDate: string;
  customerId: string | null;
  customerName: string | null;
  buyerName: string;
  buyerVatId: string;
  buyerCountry: string | null;
  ossKind: OssKind | null;
  taxScheme: IncomeTaxScheme | null;
  lines: { taxRate: number; netCents: number; taxCents: number }[];
  description: string;
  note: string;
  correctsId: string | null;
  costCenterId: string | null;
}

export interface CorrectionOption {
  id: string;
  label: string;
  taxScheme: string;
  ossKind: OssKind | null;
  buyerCountry: string | null;
  customerId: string | null;
  customerName: string | null;
}

interface Props {
  /** null = noch nicht gespeichert. */
  id: string | null;
  initial: IncomeFormValues;
  smallBusiness: boolean;
  /** Buchhaltung an: Knoepfe heissen „Buchen“, sonst „Übernehmen“. */
  accounting: boolean;
  hasFile: boolean;
  /** Weitere ungepruefte Einnahmen (fuer „… und nächste“). */
  remaining: number;
  corrections: CorrectionOption[];
  /** Leer = kein Feld. */
  costCenters?: readonly CostCenterOption[];
  /** Ausgelesene Kundendaten fuer „Neuen Kunden anlegen“. */
  newCustomer?: NewCustomerInitial;
  conflicts: IncomeConflict[];
  today: string;
}

/** Fehlende Pflichtangabe beim Namen nennen. */
const MISSING: Readonly<Record<string, string>> = {
  number: "die Rechnungsnummer", issueDate: "das Datum", customerId: "der Kunde", description: "von wem oder wofür das Geld ist", taxScheme: "die Auswahl bei Umsatzsteuer",
};

const EU_OPTIONS = countryOptions().filter((c) => c.id !== "DE" && EU_COUNTRY_CODES.has(c.id));

const area = "space-y-4 card p-4 sm:p-5";
const full = `${inputCls} w-full min-w-0`;

function Field({ label, error, hint, children }: { label: string; error?: string | null; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm">
      <span className="font-medium text-ink-soft">{label}</span>
      {children}
      {error ? <span className="text-xs text-stamp">{error}</span> : hint ? <span className="text-xs text-ink-muted">{hint}</span> : null}
    </label>
  );
}

export function IncomeForm({ id, initial, smallBusiness, accounting, hasFile, remaining, corrections, costCenters = [], newCustomer, conflicts: initialConflicts, today }: Props) {
  const router = useRouter();
  const uid = useId();
  const [v, setV] = useState(initial);
  const [rows, setRows] = useState<AmountRow[]>(initial.lines.length > 0 ? initial.lines.map(rowOf) : [emptyRow()]);
  const [savedId, setSavedId] = useState(id);
  const [paid, setPaid] = useState(false);
  const [paidAt, setPaidAt] = useState("");
  const [conflicts, setConflicts] = useState(initialConflicts);
  const [acknowledged, setAcknowledged] = useState(false);
  const [problem, setProblem] = useState<{ text: string; path: string | null } | null>(null);
  const [saving, start] = useTransition();
  const other = useAction();
  const alertRef = useRef<HTMLParagraphElement>(null);
  const names = useRef(new Map<string, string>(initial.customerId && initial.customerName ? [[initial.customerId, initial.customerName]] : []));

  const busy = saving || other.pending;
  const hasTax = v.taxScheme === null || schemeHasTax(v.taxScheme);
  const eu = v.taxScheme === "IG_LIEFERUNG" || v.taxScheme === "IG_LEISTUNG";
  const oss = v.ossKind !== null && v.taxScheme === "REGULAR";
  const invoiceLike = v.kind === "INVOICE" || v.kind === "CREDIT_NOTE";
  const showDelivery = isSale(v.kind) || (v.kind === "OTHER" && v.taxScheme !== null && v.taxScheme !== "NONE");
  const at = (path: string): string | null => (problem?.path === path ? problem.text : null);
  const blocked = conflicts.some((c) => c.level === "BLOCK");
  const bookLabel = accounting ? "Buchen" : "Übernehmen";

  const set = <K extends keyof IncomeFormValues>(key: K, value: IncomeFormValues[K]) => {
    setV((cur) => ({ ...cur, [key]: value }));
    // Die Bestaetigung galt fuer die alten Angaben.
    if (key === "number" || key === "issueDate" || key === "customerId" || key === "buyerName") setAcknowledged(false);
  };

  function changeScheme(scheme: IncomeTaxScheme | null) {
    const taxed = scheme === null || schemeHasTax(scheme);
    // Ohne Steuer gibt es nur einen Betrag: die Bruttosumme bleibt erhalten, in beide Richtungen.
    if (taxed !== hasTax) {
      const sum = hasTax ? rowsGross(rows) : null;
      setRows(sum !== null ? [{ ...emptyRow(0), gross: sum > 0 ? fromCents(sum) : "" }] : [editRow({ ...emptyRow(), gross: rows[0]?.gross ?? "" }, "rate", "19")]);
    }
    if (scheme !== "REGULAR") setV((cur) => ({ ...cur, ossKind: null }));
    set("taxScheme", scheme);
  }

  /** Steuer des Kaeuferlands: mit dem Land kommt sein normaler Steuersatz, er bleibt aenderbar. */
  function changeOss(on: boolean, country: string | null) {
    const rate = on && country ? (standardRateBasisPoints(country, new Date()) ?? 1900) / 100 : 19;
    setV((cur) => ({ ...cur, ossKind: on ? (cur.ossKind ?? "GOODS") : null, buyerCountry: on ? country : null }));
    if (!on || country) setRows((cur) => cur.map((r) => editRow(r, "rate", String(rate))));
  }

  function changeKind(kind: IncomeKind) {
    changeScheme(v.taxScheme !== null && schemesFor(kind).includes(v.taxScheme) && isSale(kind) === isSale(v.kind) ? v.taxScheme : defaultScheme(kind, smallBusiness));
    setV((cur) => ({ ...cur, kind, correctsId: kind === "CREDIT_NOTE" ? cur.correctsId : null }));
  }

  function pickOriginal(originalId: string) {
    const o = corrections.find((c) => c.id === originalId);
    set("correctsId", o?.id ?? null);
    if (!o) return;
    if (o.customerId !== null) {
      if (o.customerName) names.current.set(o.customerId, o.customerName);
      set("customerId", o.customerId);
    } else set("buyerName", o.customerName ?? "");
    changeScheme(o.taxScheme as IncomeTaxScheme);
    setV((cur) => ({ ...cur, ossKind: o.ossKind, buyerCountry: o.buyerCountry }));
  }

  const loadSelected = useCallback(async (cid: string) => {
    const known = names.current.get(cid);
    return known !== undefined ? { id: cid, label: known } : loadCustomerById(cid);
  }, []);

  function fail(text: string, path: string | null) {
    setProblem({ text, path });
    requestAnimationFrame(() => alertRef.current?.scrollIntoView({ block: "nearest" }));
  }

  function submit(book: boolean, next: boolean) {
    if (busy) return;
    const lines = rowsToLines(rows, hasTax);
    if (lines === null) return fail("Bitte prüfe die Beträge. Erlaubt sind Zahlen wie 1.190,00.", "lines");
    if (paid && paidAt === "") return fail("Bitte gib an, wann das Geld gekommen ist.", "paidAt");
    setProblem(null);
    start(async () => {
      let r;
      try {
        r = await saveIncomeAction(
          savedId,
          {
            kind: v.kind, number: v.number, issueDate: v.issueDate || null, deliveryDate: showDelivery ? v.deliveryDate || null : null, deliveryEnd: showDelivery ? v.deliveryEnd || null : null,
            dueDate: v.kind === "CREDIT_NOTE" ? null : v.dueDate || null, customerId: v.customerId, buyerName: v.buyerName, buyerVatId: oss ? "" : v.buyerVatId, buyerCountry: v.buyerCountry, ossKind: oss ? v.ossKind : null, taxScheme: v.taxScheme, lines,
            description: v.description, note: v.note, correctsId: v.kind === "CREDIT_NOTE" ? v.correctsId : null, ...(costCenters.length > 0 ? { costCenterId: v.costCenterId } : {}),
          },
          { book, acknowledgeDuplicate: acknowledged, paidAt: paid && v.kind !== "CREDIT_NOTE" ? paidAt : null },
        );
      } catch (e) {
        return fail(deniedText(e) ?? "Keine Verbindung. Bitte noch einmal versuchen.", null);
      }
      if (r.id) setSavedId(r.id);
      if (!r.ok) {
        if (r.conflicts) {
          setConflicts(r.conflicts);
          setAcknowledged(false);
        }
        const missing = r.error === INCOME_ERRORS.FIELD_MISSING && r.path ? MISSING[r.path] : undefined;
        return fail(missing ? `Es fehlt noch ${missing}.` : (r.error ?? "Das hat nicht geklappt."), r.path ?? null);
      }
      if (!book) {
        setConflicts(r.conflicts ?? []);
        other.setNote({ ok: true, text: r.message ?? "Gespeichert." });
      }
      if (r.paymentFailed) return router.push(`/einnahmen/${r.id}?zahlung=offen`);
      if (book && next && r.nextId) return router.push(`/einnahmen/${r.nextId}?fertig=${r.id}`);
      if (book && next) return router.push("/einnahmen");
      if (r.id && r.id !== id) return router.replace(`/einnahmen/${r.id}`);
      router.refresh();
    });
  }

  const hint = KIND_HINT[v.kind];
  const schemes = schemesFor(v.kind);
  const schemeSelect = (
    <Field label="Umsatzsteuer" error={at("taxScheme")}>
      <select className={full} value={v.taxScheme ?? ""} onChange={(e) => changeScheme((e.target.value || null) as IncomeTaxScheme | null)}>
        <option value="">Bitte wählen</option>
        {schemes.map((s) => (
          <option key={s} value={s}>
            {INCOME_SCHEME_LABEL[s]}
          </option>
        ))}
      </select>
    </Field>
  );

  return (
    <form
      // Der Kundendialog liegt in diesem Formular: seine Pflichtfelder duerfen das Absenden nicht sperren.
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit(true, remaining > 0);
      }}
    >
      {conflicts.length > 0 ? (
        <div role="alert" className="space-y-2 rounded-[var(--radius-card)] bg-stamp-tint/12 p-4 text-sm text-ink">
          <p className="font-semibold text-stamp">{blocked ? "Diese Rechnung gibt es hier schon" : "Vielleicht doppelt"}</p>
          <ul className="space-y-1">
            {conflicts.map((c) => (
              <li key={`${c.source}-${c.id}`}>
                {c.message}{" "}
                <AllowedLink href={c.href} className="font-medium text-pen hover:underline">
                  Ansehen
                </AllowedLink>
              </li>
            ))}
          </ul>
          {blocked ? (
            <p>Sie würde doppelt als Umsatz zählen. Verwirf diesen Entwurf.</p>
          ) : (
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1 h-4 w-4" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
              <span>Ich habe es geprüft. Das ist eine andere Einnahme.</span>
            </label>
          )}
        </div>
      ) : null}

      <section aria-label="Einnahme" className={area}>
        <Field label="Was ist das?">
          <select className={full} value={v.kind} onChange={(e) => isIncomeKind(e.target.value) && changeKind(e.target.value)}>
            {INCOME_KINDS.map((k) => (
              <option key={k} value={k}>
                {INCOME_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </Field>
        <p className="text-xs text-ink-muted">
          {hint.text}{" "}
          {hint.link ? (
            <AllowedLink href={hint.link.href} className="font-medium text-pen hover:underline">
              {hint.link.label}
            </AllowedLink>
          ) : null}
        </p>

        {v.kind === "CREDIT_NOTE" ? (
          <Field label="Welche Rechnung wird korrigiert?" error={at("correctsId")} hint={corrections.length === 0 ? "Es gibt keine offene Rechnung zum Korrigieren. Erfasse zuerst die Rechnung." : "Nur offene Rechnungen ohne Zahlung."}>
            <select className={full} value={v.correctsId ?? ""} onChange={(e) => pickOriginal(e.target.value)}>
              <option value="">Bitte wählen</option>
              {corrections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </Field>
        ) : null}

        {invoiceLike ? (
          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">Kunde</span>
            <SearchSelect
              label="Kunde"
              value={v.customerId}
              onChange={(cid, option) => {
                if (cid !== null && option) names.current.set(cid, option.label);
                set("customerId", cid);
              }}
              search={searchCustomers}
              loadByIds={loadActiveCustomersByIds}
              loadSelected={loadSelected}
              recentKey="customer"
              emptyOptionLabel="Kein Kunde"
              placeholder="Kunden suchen"
            />
            {at("customerId") ? <span className="text-xs text-stamp">Bitte wähle den Kunden oder lege ihn an.</span> : null}
            {v.customerId === null && newCustomer?.name ? <span className="text-xs text-ink-muted">Auf der Rechnung steht: {newCustomer.name}</span> : null}
            <span>
              <NewCustomerDialog
                initial={newCustomer}
                onCreated={(c) => {
                  names.current.set(c.id, c.name);
                  set("customerId", c.id);
                }}
              />
            </span>
          </div>
        ) : (
          <Field label={v.kind === "MARKETPLACE" ? "Marktplatz" : "Von wem?"} hint={v.kind === "MARKETPLACE" ? "Zum Beispiel der Name der Verkaufsplattform" : undefined}>
            <input className={full} maxLength={200} value={v.buyerName} onChange={(e) => set("buyerName", e.target.value)} />
          </Field>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={v.kind === "MARKETPLACE" ? "Nummer der Abrechnung (optional)" : invoiceLike ? "Rechnungsnummer" : "Belegnummer (optional)"} error={at("number")}>
            <input className={full} maxLength={100} value={v.number} onChange={(e) => set("number", e.target.value)} />
          </Field>
          <Field label={invoiceLike ? "Rechnungsdatum" : "Datum"} error={at("issueDate")}>
            <input type="date" className={full} value={v.issueDate} onChange={(e) => set("issueDate", e.target.value)} />
          </Field>
          {showDelivery ? (
            <>
              <Field label="Geliefert oder geleistet am" hint="Leer lassen, wenn es das Rechnungsdatum ist.">
                <input type="date" className={full} value={v.deliveryDate} onChange={(e) => set("deliveryDate", e.target.value)} />
              </Field>
              <Field label="Bis (nur bei einem Zeitraum)" error={at("deliveryEnd")}>
                <input type="date" className={full} value={v.deliveryEnd} onChange={(e) => set("deliveryEnd", e.target.value)} />
              </Field>
            </>
          ) : null}
          {v.kind !== "CREDIT_NOTE" ? (
            <Field label="Zahlbar bis (optional)" error={at("dueDate")}>
              <input type="date" className={full} value={v.dueDate} onChange={(e) => set("dueDate", e.target.value)} />
            </Field>
          ) : null}
        </div>
        <Field label={invoiceLike ? "Wofür? (optional)" : "Wofür?"} error={at("description") ? "Trage ein, von wem oder wofür das Geld ist." : null}>
          <input className={full} maxLength={500} value={v.description} onChange={(e) => set("description", e.target.value)} />
        </Field>
        {costCenters.length > 0 ? (
          <Field label="Kostenstelle (optional)" error={at("costCenterId")}>
            <CostCenterSelect value={v.costCenterId ?? ""} onChange={(c) => set("costCenterId", c || null)} options={costCenters} />
          </Field>
        ) : null}
      </section>

      <section aria-label="Betrag" className={area}>
        {v.kind === "INTEREST" ? null : smallBusiness && v.taxScheme === "KLEINUNTERNEHMER" ? (
          <details className="text-sm">
            <summary className="min-h-10 cursor-pointer py-2 text-ink-muted">Rechnung aus der Zeit mit Umsatzsteuer?</summary>
            {schemeSelect}
          </details>
        ) : (
          schemeSelect
        )}
        {v.taxScheme === "REGULAR" && isSale(v.kind) ? (
          <div className="space-y-3 text-sm">
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1 h-4 w-4" checked={oss} onChange={(e) => changeOss(e.target.checked, v.buyerCountry)} />
              <span>
                <span className="font-medium text-ink-soft">Mit der Steuer eines anderen EU-Lands</span>
                <span className="block text-xs text-ink-muted">Nur bei Verkäufen an Privatleute, wenn du den One-Stop-Shop (OSS) nutzt.</span>
              </span>
            </label>
            {oss ? (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="Land des Käufers" error={at("buyerCountry")}>
                  <select className={full} value={v.buyerCountry ?? ""} onChange={(e) => changeOss(true, e.target.value || null)}>
                    <option value="">Bitte wählen</option>
                    {EU_OPTIONS.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Was hast du verkauft?">
                  <select className={full} value={v.ossKind ?? "GOODS"} onChange={(e) => set("ossKind", e.target.value === "SERVICE" ? "SERVICE" : "GOODS")}>
                    {OSS_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {OSS_KIND_LABEL[k]}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
            ) : null}
          </div>
        ) : null}
        {eu ? (
          <Field label="USt-IdNr. des Kunden" error={at("buyerVatId")} hint="Leer lassen, wenn sie beim Kunden gespeichert ist.">
            <input className={full} maxLength={30} value={v.buyerVatId} onChange={(e) => set("buyerVatId", e.target.value)} />
          </Field>
        ) : null}

        {hasTax ? (
          <div className="space-y-4">
            {rows.map((r, i) => {
              const rates = INCOME_TAX_RATES.some((x) => x === r.rate) ? [...INCOME_TAX_RATES] : [...INCOME_TAX_RATES, r.rate];
              const change = (field: "gross" | "net" | "tax" | "rate", value: string) => setRows((cur) => cur.map((x, j) => (j === i ? editRow(x, field, value) : x)));
              const suffix = rows.length > 1 ? `, Zeile ${i + 1}` : "";
              return (
                <fieldset key={i} className="space-y-2">
                  <legend className="sr-only">Beträge{suffix}</legend>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <Field label="Steuersatz">
                      {oss ? (
                        <input type="number" min={0} max={100} step="0.1" className={`${full} text-right`} value={r.rate} onChange={(e) => change("rate", e.target.value)} />
                      ) : (
                      <select className={full} value={r.rate} onChange={(e) => change("rate", e.target.value)}>
                        {rates.map((x) => (
                          <option key={x} value={x}>
                            {formatTaxRate(x)} %
                          </option>
                        ))}
                      </select>
                      )}
                    </Field>
                    <Field label="Brutto">
                      <input className={`${full} text-right`} inputMode="decimal" value={r.gross} placeholder="0,00" onChange={(e) => change("gross", e.target.value)} />
                    </Field>
                    <Field label="Netto">
                      <input className={`${full} text-right`} inputMode="decimal" value={r.net} placeholder="0,00" onChange={(e) => change("net", e.target.value)} />
                    </Field>
                    <Field label="Steuer">
                      <input className={`${full} text-right`} inputMode="decimal" value={r.tax} placeholder="0,00" onChange={(e) => change("tax", e.target.value)} />
                    </Field>
                  </div>
                  {rows.length > 1 ? (
                    <Button variant="danger-quiet" size="sm" onClick={() => setRows((cur) => cur.filter((_, j) => j !== i))}>
                      Zeile entfernen
                    </Button>
                  ) : null}
                </fieldset>
              );
            })}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button variant="quiet" size="sm" disabled={rows.length >= 5} onClick={() => setRows((cur) => [...cur, emptyRow(cur.some((r) => r.rate === 7) ? 19 : 7)])}>
                Weiterer Steuersatz
              </Button>
              {rows.length > 1 ? <span className="tabular text-sm font-medium text-ink">Zusammen {formatCents(rowsGross(rows))}</span> : null}
            </div>
          </div>
        ) : (
          <Field label="Betrag">
            <input className={`${full} text-right sm:max-w-56`} inputMode="decimal" placeholder="0,00" value={rows[0]?.gross ?? ""} onChange={(e) => setRows([{ ...emptyRow(0), gross: e.target.value }])} />
          </Field>
        )}
        {at("lines") ? <p className="text-xs text-stamp">{at("lines")}</p> : null}

        {v.kind !== "CREDIT_NOTE" ? (
          <div className="space-y-2 border-t border-rule pt-4 text-sm">
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1 h-4 w-4"
                checked={paid}
                onChange={(e) => {
                  setPaid(e.target.checked);
                  if (e.target.checked && paidAt === "") setPaidAt(v.dueDate !== "" && v.dueDate <= today ? v.dueDate : v.issueDate !== "" && v.issueDate <= today ? v.issueDate : today);
                }}
              />
              <span>
                <span className="font-medium text-ink-soft">Das Geld ist schon da</span>
                <span className="block text-xs text-ink-muted">Nicht ankreuzen, wenn die Zahlung noch über den Bankabgleich kommt. Dort wird sie vorgeschlagen.</span>
              </span>
            </label>
            {paid ? (
              <Field label="Geld bekommen am" error={at("paidAt")}>
                <input type="date" max={today} className={`${full} sm:max-w-56`} value={paidAt} onChange={(e) => setPaidAt(e.target.value)} />
              </Field>
            ) : null}
          </div>
        ) : null}
      </section>

      <details className={`${area} text-sm`}>
        <summary className="cursor-pointer font-medium text-ink-soft">Notiz für dich</summary>
        <label className="mt-3 flex flex-col gap-1" htmlFor={`${uid}-note`}>
          <span className="text-xs text-ink-muted">Steht nur hier, nicht im Prüferexport.</span>
          <textarea id={`${uid}-note`} rows={3} maxLength={2000} className={full} value={v.note} onChange={(e) => set("note", e.target.value)} />
        </label>
      </details>

      {problem ? (
        <p ref={alertRef} role="alert" className="scroll-my-24 rounded-md bg-stamp-tint/12 p-3 text-sm text-stamp">
          {problem.text}
        </p>
      ) : null}
      <ActionNote note={other.note} />

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <Button variant="primary" type="submit" disabled={busy || blocked} className="min-h-12 sm:min-h-0">
          {saving ? "Wird gespeichert…" : remaining > 0 ? `${bookLabel} und nächste` : bookLabel}
        </Button>
        {remaining > 0 ? (
          <Button variant="secondary" disabled={busy || blocked} onClick={() => submit(true, false)} className="min-h-12 sm:min-h-0">
            Nur {accounting ? "buchen" : "übernehmen"}
          </Button>
        ) : null}
        <Button variant="secondary" disabled={busy} onClick={() => submit(false, false)} className="min-h-12 sm:min-h-0">
          Später weitermachen
        </Button>
        {id !== null && hasFile ? (
          <Button variant="quiet" disabled={busy} onClick={() => other.run(() => rereadIncomeAction(id), (r) => {
                if (r.ok) router.replace(`/einnahmen/${id}?gelesen=${Date.now()}`);
              })} className="min-h-12 sm:min-h-0">
            Datei neu lesen
          </Button>
        ) : null}
        {id !== null ? (
          <Button variant="danger-quiet" disabled={busy} onClick={() => other.run(() => discardIncomeAction(id, true))} className="min-h-12 sm:min-h-0">
            Verwerfen
          </Button>
        ) : null}
      </div>
    </form>
  );
}
