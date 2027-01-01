import { AllowedLink } from "@/components/auth/AllowedLink";
import type { TodoItem, TodoKey } from "@/domain/dashboard/todo";
import { dayLabel } from "@/components/accounting/accounting-ui";
import { periodLabel } from "@/components/accounting/report/report-ui";
import { NavIcon } from "@/components/shell/NavIcons";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { formatCents } from "@/lib/money";
import type { NavIconName } from "@/lib/nav";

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
  RECEIPTS_CHECK: (n) => ({ title: n === 1 ? "neuen Beleg prüfen" : "neue Belege prüfen", action: "Prüfen", href: "/eingang?tab=NEW" }),
  MAILBOX: (n) => ({ title: n === 1 ? "Anlage aus dem Postfach ansehen" : "Anlagen aus dem Postfach ansehen", hint: "Übernehmen, was ein Beleg ist", action: "Ansehen", href: "/eingang/postfach" }),
  PAYMENTS: (n) => ({ title: n === 1 ? "Zahlung zuordnen" : "Zahlungen zuordnen", hint: "Bankumsätze, die noch offen sind", action: "Zuordnen", href: "/bankabgleich" }),
  PAYMENT_RETURNS: (n) => ({ title: n === 1 ? "zurückgegebene Zahlung prüfen" : "zurückgegebene Zahlungen prüfen", action: "Prüfen", href: "/bankabgleich?tab=RETURN", alert: true }),
  MISSING_RECEIPTS: (n) => ({ title: n === 1 ? "Beleg fehlt" : "Belege fehlen", hint: "Bezahlt, aber noch ohne Beleg", action: "Ergänzen", href: "/buchhaltung/belege-fehlen" }),
  CLARIFY: (n) => ({ title: n === 1 ? "Buchung klären" : "Buchungen klären", hint: "Hier fehlt eine Angabe von dir", action: "Klären", href: "/buchhaltung/klaeren" }),
  AUDIT: (n) => ({ title: n === 1 ? "Punkt für die Prüfung klären" : "Punkte für die Prüfung klären", hint: "Damit deine Bücher für das Finanzamt stimmen", action: "Ansehen", href: "/einstellungen/pruefung", alert: true }),
  EXPENSE_MISSING: (n) => ({ title: n === 1 ? "regelmäßige Ausgabe prüfen" : "regelmäßige Ausgaben prüfen", hint: n === 1 ? "Beleg oder Zahlung ist nicht gekommen" : "Belege oder Zahlungen sind nicht gekommen", action: "Ansehen", href: "/buchhaltung/regelmaessig" }),
  EXPENSE_REMINDER: (n) => ({ title: n === 1 ? "Kündigungsfrist prüfen" : "Kündigungsfristen prüfen", action: "Ansehen", href: "/buchhaltung/regelmaessig" }),
  INVOICES_OVERDUE: (n) => ({ title: n === 1 ? "überfällige Rechnung" : "überfällige Rechnungen", hint: "Zahlung prüfen oder erinnern", action: "Ansehen", href: "/rechnungen?status=overdue", alert: true }),
  INVOICE_DRAFTS: (n) => ({ title: n === 1 ? "Rechnungsentwurf" : "Rechnungsentwürfe", hint: "Fertigstellen und senden", action: "Ansehen", href: "/rechnungen?status=draft" }),
  INCOMES_CHECK: (n) => ({ title: n === 1 ? "hochgeladene Einnahme prüfen" : "hochgeladene Einnahmen prüfen", hint: "Angaben ansehen und buchen", action: "Prüfen", href: "/einnahmen?status=draft" }),
  INCOMES_OVERDUE: (n) => ({ title: n === 1 ? "überfällige Einnahme" : "überfällige Einnahmen", hint: "Zahlung zuordnen oder beim Kunden nachfragen", action: "Ansehen", href: "/einnahmen?status=overdue", alert: true }),
};

/** Punkte, deren Titel schon für sich steht; weitere nennt der Hinweis darunter. */
const NO_COUNT: ReadonlySet<TodoKey> = new Set(["VAT_RETURN", "OSS_RETURN", "CASH"]);

const BLUE = "bg-pen-wash text-pen";
const ORANGE = "bg-seal-tint/12 text-seal";
const TEAL = "bg-teal/12 text-teal";
const VIOLET = "bg-vio/12 text-vio";
const TILE: Readonly<Record<TodoKey, { icon: NavIconName; color: string }>> = {
  VAT_RETURN: { icon: "chart", color: VIOLET },
  CASH: { icon: "cash", color: TEAL },
  OSS_RETURN: { icon: "chart", color: VIOLET },
  RECEIPTS_BOOK: { icon: "mail", color: ORANGE },
  RECEIPTS_CHECK: { icon: "mail", color: ORANGE },
  MAILBOX: { icon: "mail", color: ORANGE },
  PAYMENTS: { icon: "credit", color: TEAL },
  PAYMENT_RETURNS: { icon: "credit", color: TEAL },
  MISSING_RECEIPTS: { icon: "documents", color: ORANGE },
  CLARIFY: { icon: "check", color: BLUE },
  AUDIT: { icon: "check", color: BLUE },
  EXPENSE_MISSING: { icon: "recurring", color: TEAL },
  EXPENSE_REMINDER: { icon: "bell", color: TEAL },
  INVOICES_OVERDUE: { icon: "invoice", color: BLUE },
  INVOICE_DRAFTS: { icon: "invoice", color: BLUE },
  INCOMES_CHECK: { icon: "cash", color: BLUE },
  INCOMES_OVERDUE: { icon: "cash", color: BLUE },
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

/** Kasten "Das steht an" der Startseite: je Punkt Symbol, Anzahl, Text und ein Knopf; ohne offene Punkte "Alles erledigt". */
export function TodoList({ items }: { items: readonly TodoItem[] }) {
  return (
    <Card title="Das steht an">
      {items.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-ink-soft" data-todo-empty>
          <NavIcon name="check" className="h-5 w-5 text-ledger" />
          Alles erledigt
        </p>
      ) : (
        <ul className="-my-1.5">
          {items.map((item, i) => {
            const t = todoText(item);
            return (
              <li key={item.key} data-todo={item.key} className="flex items-center gap-3.5 py-2.5">
                <span aria-hidden="true" className={`grid size-11 shrink-0 place-items-center rounded-[var(--radius-control)] ${t.alert ? "bg-stamp-tint/12 text-stamp" : TILE[item.key].color}`}>
                  <NavIcon name={TILE[item.key].icon} className="h-5 w-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold leading-snug">
                    {NO_COUNT.has(item.key) ? null : <span className="tabular-nums">{item.count} </span>}
                    {t.title}
                  </p>
                  {t.hint && <p className={`text-sm leading-snug ${t.alert && (item.key === "VAT_RETURN" || item.key === "OSS_RETURN") ? "text-stamp" : "text-ink-muted"}`}>{t.hint}</p>}
                </div>
                <AllowedLink hide href={t.href} aria-label={`${t.title}: ${t.action}`} className={`${buttonClass(i === 0 ? "primary" : "tonal")} shrink-0 max-sm:px-3 sm:min-w-26`}>
                  {t.action}
                </AllowedLink>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
