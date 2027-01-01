import Link from "next/link";
import type { TodoItem, TodoKey } from "@/domain/dashboard/todo";
import { dayLabel } from "@/components/accounting/accounting-ui";
import { periodLabel } from "@/components/accounting/report/report-ui";
import { NavIcon } from "@/components/shell/NavIcons";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { formatCents } from "@/lib/money";

interface TodoText {
  title: string;
  hint?: string;
  action: string;
  href: string;
  /** Rot hervorheben (Frist verpasst, Geld fehlt). */
  alert?: boolean;
}

const TEXT: Readonly<Record<Exclude<TodoKey, "VAT_RETURN" | "OSS_RETURN" | "CASH">, (n: number) => TodoText>> = {
  RECEIPTS_BOOK: (n) => ({ title: n === 1 ? "Beleg buchen" : "Belege buchen", action: "Buchen", href: "/eingang" }),
  RECEIPTS_CHECK: (n) => ({ title: n === 1 ? "Neuen Beleg prüfen" : "Neue Belege prüfen", action: "Prüfen", href: "/eingang?tab=NEW" }),
  MAILBOX: (n) => ({ title: n === 1 ? "Anlage aus dem Postfach ansehen" : "Anlagen aus dem Postfach ansehen", hint: "Übernehmen, was ein Beleg ist", action: "Ansehen", href: "/eingang/postfach" }),
  PAYMENTS: (n) => ({ title: n === 1 ? "Zahlung zuordnen" : "Zahlungen zuordnen", hint: "Bankumsätze, die noch offen sind", action: "Zuordnen", href: "/bankabgleich" }),
  PAYMENT_RETURNS: (n) => ({ title: n === 1 ? "Zurückgegebene Zahlung prüfen" : "Zurückgegebene Zahlungen prüfen", action: "Prüfen", href: "/bankabgleich?tab=RETURN", alert: true }),
  MISSING_RECEIPTS: (n) => ({ title: n === 1 ? "Beleg fehlt" : "Belege fehlen", hint: "Bezahlt, aber noch ohne Beleg", action: "Ergänzen", href: "/buchhaltung/belege-fehlen" }),
  CLARIFY: (n) => ({ title: n === 1 ? "Buchung klären" : "Buchungen klären", hint: "Hier fehlt eine Angabe von dir", action: "Klären", href: "/buchhaltung/klaeren" }),
  EXPENSE_MISSING: (n) => ({ title: "Regelmäßige Ausgabe prüfen", hint: n === 1 ? "Beleg oder Zahlung ist nicht gekommen" : "Belege oder Zahlungen sind nicht gekommen", action: "Ansehen", href: "/buchhaltung/regelmaessig" }),
  EXPENSE_REMINDER: (n) => ({ title: n === 1 ? "Kündigungsfrist prüfen" : "Kündigungsfristen prüfen", action: "Ansehen", href: "/buchhaltung/regelmaessig" }),
  INVOICES_OVERDUE: (n) => ({ title: n === 1 ? "Überfällige Rechnung" : "Überfällige Rechnungen", hint: "Zahlung prüfen oder erinnern", action: "Ansehen", href: "/rechnungen?status=overdue", alert: true }),
  INVOICE_DRAFTS: (n) => ({ title: n === 1 ? "Rechnungsentwurf" : "Rechnungsentwürfe", hint: "Fertigstellen und senden", action: "Ansehen", href: "/rechnungen?status=draft" }),
  INCOMES_CHECK: (n) => ({ title: n === 1 ? "Hochgeladene Einnahme prüfen" : "Hochgeladene Einnahmen prüfen", hint: "Angaben ansehen und buchen", action: "Prüfen", href: "/einnahmen?status=draft" }),
  INCOMES_OVERDUE: (n) => ({ title: n === 1 ? "Überfällige Einnahme" : "Überfällige Einnahmen", hint: "Zahlung zuordnen oder beim Kunden nachfragen", action: "Ansehen", href: "/einnahmen?status=overdue", alert: true }),
};

/** Text, Ziel und Knopf eines Punktes. */
export function todoText(item: TodoItem): TodoText {
  if (item.key === "VAT_RETURN") {
    const v = item.vat;
    if (!v) return { title: "Umsatzsteuer", action: "Vorbereiten", href: "/buchhaltung/umsatzsteuer" };
    const more = item.count > 1 ? `, dazu ${item.count - 1} weitere` : "";
    const hint = `${v.overdue ? `Frist war am ${dayLabel(v.due)}` : `Abgabe bis ${dayLabel(v.due)}`}${more}`;
    return v.kind === "SVZ"
      ? { title: `Sondervorauszahlung ${v.year}`, hint, action: "Ansehen", href: `/buchhaltung/auswertungen/umsatzsteuer?year=${v.year}`, alert: v.overdue }
      : { title: `Umsatzsteuer ${periodLabel(v.period)} ${v.year}`, hint, action: "Vorbereiten", href: `/buchhaltung/umsatzsteuer?year=${v.year}&period=${v.period}`, alert: v.overdue };
  }
  if (item.key === "OSS_RETURN") {
    const r = item.oss;
    if (!r) return { title: "OSS-Meldung", action: "Ansehen", href: "/buchhaltung/oss" };
    const more = item.count > 1 ? `, dazu ${item.count - 1} weitere` : "";
    return {
      title: `OSS-Meldung ${r.quarter}. Quartal ${r.year}`,
      hint: `${r.overdue ? `Frist war am ${dayLabel(r.due)}` : `Abgabe bis ${dayLabel(r.due)}`}${more}`,
      action: "Vorbereiten",
      href: `/buchhaltung/oss?year=${r.year}&quarter=${r.quarter}`,
      alert: r.overdue,
    };
  }
  if (item.key === "CASH") {
    const c = item.cash;
    if (!c) return { title: "Kasse prüfen", action: "Öffnen", href: "/buchhaltung/kasse" };
    const negative = c.balanceCents < 0;
    return {
      title: "Kasse prüfen",
      hint: negative ? `${c.name}: Bestand ${formatCents(c.balanceCents)}, eine Kasse kann nicht im Minus sein` : `${c.name}: laut Buch ${formatCents(c.balanceCents)}, letzter Eintrag ${dayLabel(c.lastEntryDay)}`,
      action: negative ? "Prüfen" : "Zählen",
      href: `/buchhaltung/kasse/${c.id}`,
      alert: negative,
    };
  }
  return TEXT[item.key](item.count);
}

/** Kasten "Als Nächstes" der Startseite: je Punkt Anzahl, Text und ein Knopf; ohne offene Punkte "Alles erledigt". */
export function TodoList({ items }: { items: readonly TodoItem[] }) {
  return (
    <Card title="Als Nächstes">
      {items.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-ink-soft" data-todo-empty>
          <NavIcon name="check" className="h-5 w-5 text-ledger" />
          Alles erledigt
        </p>
      ) : (
        <ul className="-my-1 divide-y divide-rule">
          {items.map((item, i) => {
            const t = todoText(item);
            return (
              <li key={item.key} data-todo={item.key} className="flex items-center gap-4 py-3">
                <span className={`min-w-7 shrink-0 text-[22px] font-semibold tabular-nums leading-none ${t.alert ? "text-stamp" : "text-ink"}`}>{item.count}</span>
                <div className="min-w-0 flex-1">
                  <p className="font-medium leading-snug">{t.title}</p>
                  {t.hint && <p className={`text-sm leading-snug ${t.alert && (item.key === "VAT_RETURN" || item.key === "OSS_RETURN") ? "text-stamp" : "text-ink-muted"}`}>{t.hint}</p>}
                </div>
                <Link href={t.href} aria-label={`${t.title}: ${t.action}`} className={`${buttonClass(i === 0 ? "primary" : "secondary")} min-h-11 min-w-24 shrink-0 sm:min-h-10`}>
                  {t.action}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
