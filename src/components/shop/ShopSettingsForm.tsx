"use client";

import { useRouter } from "next/navigation";
import { Suspense, use, useState, type ReactNode } from "react";
import { saveShopAction } from "@/app/actions/shop";
import { inputCls } from "@/components/forms/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { useAction } from "@/components/ui/use-action";
import type { PreviewKey, ShopPreview, ShopView } from "@/domain/shop/read";
import { formatCents } from "@/lib/money";
import { shopDay } from "./shop-ui";

function Choice({ name, checked, onPick, title, hint }: { name: string; checked: boolean; onPick: () => void; title: string; hint: string }) {
  return (
    <label className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-[var(--radius-control)] border p-3 ${checked ? "border-pen bg-pen-wash" : "border-rule-strong"}`}>
      <input type="radio" name={name} className="mt-1" checked={checked} onChange={onPick} />
      <span>
        <span className="font-medium text-ink">{title}</span>
        <span className="block text-ink-soft">{hint}</span>
      </span>
    </label>
  );
}

function Check({ checked, onChange, title, hint }: { checked: boolean; onChange: (v: boolean) => void; title: string; hint?: string }) {
  return (
    <label className="flex min-h-10 cursor-pointer items-start gap-3">
      <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="text-ink">{title}</span>
        {hint ? <span className="block text-xs text-ink-muted">{hint}</span> : null}
      </span>
    </label>
  );
}

function Question({ legend, children }: { legend: string; children: ReactNode }) {
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 font-semibold text-ink">{legend}</legend>
      {children}
    </fieldset>
  );
}

/** Die letzten fuenf Bestellungen und was mit der gerade gewaehlten Einstellung daraus wird. Es wird nichts gespeichert. */
function Preview({ promise, settings }: { promise: Promise<ShopPreview>; settings: { mode: "INVOICE" | "INCOME"; goodsKind: "GOODS" | "SERVICE" } }) {
  const p = use(promise);
  if (!p.ok) return <p role="alert" className="rounded-md bg-stamp-tint/12 p-3 text-sm text-stamp">{p.error}</p>;
  if (p.rows.length === 0) return <p className="text-sm text-ink-muted">In deinem Shop gibt es noch keine Bestellungen.</p>;
  const key: PreviewKey = `${settings.mode}:${settings.goodsKind}`;
  return (
    <ul className="divide-y divide-rule text-sm">
      {p.rows.map((r) => {
        const problem = r.problems[key];
        return (
          <li key={`${r.number}-${r.orderedAt}`} className="py-2.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">
                {r.number}
                {r.buyerName ? <span className="font-normal text-ink-soft"> · {r.buyerName}</span> : null}
              </span>
              <span className="tabular shrink-0 font-medium">{formatCents(r.grossCents, r.currency)}</span>
            </div>
            <p className="text-ink-soft">
              {shopDay(r.orderedAt)}
              {": "}
              {r.cancelled ? "im Shop abgebrochen, wird nicht übernommen" : r.waiting ? "wartet im Shop noch auf die Zahlung" : problem === null ? (settings.mode === "INVOICE" ? "wird eine Rechnung" : "wird eine Einnahme") : <span className="text-seal">Bitte prüfen. {problem}</span>}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

/** Den Bericht von Amazon gibt es erst nach Monatsende, deshalb beginnt der Vorschlag mit dem Vormonat. */
function firstOfLastMonth(today: string): string {
  const [year, month] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  return month === 1 ? `${year - 1}-12-01` : `${year}-${String(month - 1).padStart(2, "0")}-01`;
}

export function ShopSettingsForm({ shop, today, accounting, preview }: { shop: ShopView; today: string; accounting: boolean; preview: Promise<ShopPreview> | null }) {
  const router = useRouter();
  const { run, pending, note } = useAction();
  const amazon = shop.provider === "AMAZON";
  const fresh = shop.status === "SETUP";
  const [v, setV] = useState({
    name: shop.name, mode: amazon ? ("INCOME" as const) : shop.mode, invoiceAction: shop.invoiceAction, sendMail: shop.sendMail, incomeGrouping: shop.incomeGrouping, autoBook: shop.autoBook, recordPayments: shop.recordPayments, goodsKind: shop.goodsKind,
    syncProducts: shop.syncProducts, deductStock: shop.deductStock, importFrom: shop.importFrom ?? (amazon ? firstOfLastMonth(today) : today),
  });
  const set = (patch: Partial<typeof v>) => setV((cur) => ({ ...cur, ...patch }));

  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () => saveShopAction(shop.id, v, fresh),
          (res) => {
            if (res.ok && fresh) router.push(`/shops/${shop.id}`);
          },
        );
      }}
    >
      <Card title="Was soll aus einer Bestellung werden?">
        <div className="space-y-6 text-sm">
          {amazon ? null : (
            <Question legend="Wer schreibt die Rechnung an den Käufer?">
              <div className="grid gap-2 sm:grid-cols-2">
                <Choice name="mode" checked={v.mode === "INVOICE"} onPick={() => set({ mode: "INVOICE" })} title="Ich schreibe sie hier" hint="Mit deinem Briefpapier und deinen Rechnungsnummern." />
                <Choice name="mode" checked={v.mode === "INCOME"} onPick={() => set({ mode: "INCOME" })} title="Der Shop schreibt sie" hint="Der Käufer bekommt schon eine Rechnung vom Shop. Hier landet nur der Umsatz." />
              </div>
            </Question>
          )}
          {v.mode === "INVOICE" ? (
            <Question legend="Was passiert mit einer neuen Bestellung?">
              <div className="grid gap-2 sm:grid-cols-2">
                <Choice name="invoiceAction" checked={v.invoiceAction === "DRAFT"} onPick={() => set({ invoiceAction: "DRAFT", sendMail: false })} title="Erst ein Entwurf" hint="Du schaust jede Rechnung an und machst sie selbst fertig. Gut für den Anfang." />
                <Choice name="invoiceAction" checked={v.invoiceAction === "FINAL"} onPick={() => set({ invoiceAction: "FINAL" })} title="Gleich eine fertige Rechnung" hint="Sie bekommt sofort eine Nummer. Ändern geht dann nur noch mit einer Korrektur." />
              </div>
              {v.invoiceAction === "FINAL" ? <Check checked={v.sendMail} onChange={(sendMail) => set({ sendMail })} title="Die Rechnung gleich per E-Mail an den Käufer schicken" hint="Ohne Häkchen wird nichts verschickt." /> : null}
            </Question>
          ) : null}
          {v.mode === "INCOME" ? (
            <Question legend="Wie möchtest du die Verkäufe sehen?">
              <div className="grid gap-2 sm:grid-cols-2">
                <Choice name="incomeGrouping" checked={v.incomeGrouping === "SINGLE"} onPick={() => set({ incomeGrouping: "SINGLE" })} title="Jede Bestellung einzeln" hint="Gut bei wenigen Verkäufen." />
                <Choice name="incomeGrouping" checked={v.incomeGrouping === "DAILY"} onPick={() => set({ incomeGrouping: "DAILY" })} title="Ein Betrag je Tag" hint="Getrennt nach Steuersatz und Land. Gut bei vielen Verkäufen." />
              </div>
              <Check checked={v.autoBook} onChange={(autoBook) => set({ autoBook })} title={accounting ? "Gleich buchen" : "Gleich übernehmen"} hint="Ohne Häkchen bleibt jede Einnahme ein Entwurf, den du bestätigst." />
            </Question>
          ) : null}
          {v.mode !== null ? (
            <>
              <label className="flex max-w-xs flex-col gap-1">
                <span className="font-semibold text-ink">Ab welchem Tag?</span>
                <input type="date" className={inputCls} value={v.importFrom} max={today} required onChange={(e) => set({ importFrom: e.target.value })} />
                <span className="text-xs text-ink-muted">Ältere Bestellungen bleiben weg. Nimm einen Tag, ab dem du noch nichts erfasst hast, sonst zählt der Umsatz doppelt.{shop.provider === "SHOPIFY" ? " Shopify gibt höchstens 60 Tage zurück heraus." : ""}</span>
              </label>
              <Check
                checked={v.recordPayments}
                onChange={(recordPayments) => set({ recordPayments })}
                title="Bezahlte Bestellungen als bezahlt eintragen"
                hint={amazon ? "Das Geld liegt erst bei Amazon und kommt gesammelt auf dein Konto." : "Gilt für PayPal, Karte und ähnliche. Hast du PayPal hier als Konto verbunden, erkennt die Bank dieselbe Zahlung und zählt sie nur einmal. Vorkasse findet der Bankabgleich."}
              />
              <details className="rounded-[var(--radius-control)] border border-rule p-3">
                <summary className="min-h-8 cursor-pointer font-medium text-ink">Artikel, Lager und mehr</summary>
                <div className="mt-3 space-y-4">
                  {amazon ? null : <Check checked={v.syncProducts} onChange={(syncProducts) => set({ syncProducts })} title="Artikel aus dem Shop übernehmen" hint="Fehlende Artikel kommen einmal am Tag dazu. Sie brauchen im Shop eine Artikelnummer. Was du hier schon hast, bleibt, wie es ist." />}
                  <Check checked={v.deductStock} onChange={(deductStock) => set({ deductStock })} title="Verkaufte Ware hier vom Lager abbuchen" hint="Für Artikel mit gleicher Artikelnummer und Lagerbestand. Im Shop ändert sich nichts." />
                  <Question legend="Was verkaufst du in diesem Shop?">
                    <label className="flex min-h-9 items-center gap-3">
                      <input type="radio" name="goodsKind" checked={v.goodsKind === "GOODS"} onChange={() => set({ goodsKind: "GOODS" })} /> Waren, die du verschickst
                    </label>
                    <label className="flex min-h-9 items-center gap-3">
                      <input type="radio" name="goodsKind" checked={v.goodsKind === "SERVICE"} onChange={() => set({ goodsKind: "SERVICE" })} /> Downloads, Software oder Online-Kurse
                    </label>
                  </Question>
                  <label className="flex max-w-sm flex-col gap-1">
                    <span className="font-medium text-ink-soft">Name des Shops hier im Programm</span>
                    <input className={inputCls} value={v.name} maxLength={80} required onChange={(e) => set({ name: e.target.value })} />
                  </label>
                </div>
              </details>
            </>
          ) : null}
        </div>
      </Card>
      {preview !== null ? (
        <Card title="Deine letzten Bestellungen">
          <p className="mb-2 text-sm text-ink-soft">{fresh ? "So sähe es mit deiner Auswahl aus. Es ist noch nichts gespeichert." : "So behandelt das Programm deine letzten Bestellungen."}</p>
          <Suspense fallback={<p className="py-3 text-sm text-ink-muted">Bestellungen werden geholt…</p>}>
            <Preview promise={preview} settings={{ mode: v.mode ?? "INVOICE", goodsKind: v.goodsKind }} />
          </Suspense>
        </Card>
      ) : null}
      <ActionNote note={note} />
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" type="submit" disabled={pending || v.mode === null}>
          {fresh ? (pending ? "Wird eingeschaltet…" : amazon ? "Fertig, weiter zur Datei" : "Einschalten") : pending ? "Wird gespeichert…" : "Speichern"}
        </Button>
        {v.mode === null ? <span className="text-sm text-ink-muted">Wähle zuerst, wer die Rechnung schreibt.</span> : null}
      </div>
    </form>
  );
}
