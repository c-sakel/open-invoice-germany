/** Texte und CSV der Finanzübersicht (rein, ohne Server-Abhängigkeit). */
import { col, csvTable } from "@/domain/export/csv-writer";
import { FINANCE_NOTE, type FinanceBasis, type FinanceMonth, type FinanceOverview, type FinanceTaskKey } from "@/domain/reporting/finance-overview";
import { MONTH_NAMES } from "@/components/accounting/report/report-ui";

export const BASIS_LABEL: Readonly<Record<FinanceBasis, string>> = {
  IST: "Ist-Versteuerung (nach Zahlungseingang)",
  SOLL: "Soll-Versteuerung (nach Rechnungsdatum)",
};

export const monthName = (month: number): string => MONTH_NAMES[month - 1] ?? String(month);

interface TaskText {
  title: string;
  /** Was zu tun ist und warum es für den Abschluss zählt. */
  hint: string;
  /** Zielseite; Belege mit Beispielen verlinken zusätzlich direkt. */
  href: string;
}

export const TASK_TEXT: Readonly<Record<FinanceTaskKey, TaskText>> = {
  RECEIPTS_WITHOUT_DATA: { title: "Belege ohne Datum oder Betrag", hint: "Sie fehlen in dieser Übersicht. Kopfdaten am Beleg ergänzen.", href: "/eingang" },
  RECEIPTS_UNCHECKED: { title: "Belege noch nicht geprüft", hint: "Prüfen, ob der Beleg geschäftlich ist und an die Firma adressiert wurde.", href: "/eingang?tab=NEW" },
  RECEIPTS_DUPLICATE: { title: "Mögliche Dubletten", hint: "Sie zählen hier nicht mit. Doppelte Belege ablehnen.", href: "/eingang" },
  RECEIPTS_WITHOUT_TAX: { title: "Belege ohne Steuerangabe", hint: "Sie zählen brutto und ohne Vorsteuer. Netto oder Steuer am Beleg ergänzen.", href: "/eingang" },
  RECEIPTS_FOREIGN_CURRENCY: { title: "Belege in Fremdwährung ohne Kurs", hint: "Sie zählen hier nicht mit. Der Kurs lässt sich am Beleg bestätigen.", href: "/eingang" },
  RECEIPTS_UNPAID: { title: "Freigegebene, noch nicht bezahlte Belege", hint: "In der EÜR zählt eine Ausgabe erst, wenn sie bezahlt ist.", href: "/eingang?tab=APPROVED" },
  RECEIPTS_UNBOOKED: { title: "Belege noch nicht gebucht", hint: "Ohne Buchung fehlen sie in der Anlage EÜR und in der Voranmeldung.", href: "/eingang" },
  INVOICE_DRAFTS: { title: "Rechnungsentwürfe", hint: "Festschreiben und senden oder löschen.", href: "/rechnungen?status=draft" },
  INVOICES_OPEN: { title: "Rechnungen noch nicht bezahlt", hint: "In der EÜR zählt eine Einnahme erst mit dem Zahlungseingang. Prüfen, ob Zahlungen fehlen.", href: "/rechnungen?status=open" },
  INCOMES_UNCHECKED: { title: "Hochgeladene Rechnungen und Einnahmen noch zu prüfen", hint: "Erst nach dem Buchen zählen sie mit.", href: "/einnahmen?status=draft" },
  INCOMES_OPEN: { title: "Weitere Einnahmen noch nicht bezahlt", hint: "Zahlung zuordnen oder von Hand eintragen.", href: "/einnahmen?status=open" },
  PAYMENTS_WITHOUT_RATE: { title: "Zahlungen in Fremdwährung ohne Kurs", hint: "Sie zählen hier nicht mit.", href: "/einstellungen/kurse" },
  POSTINGS_OPEN: { title: "Offene Buchungsaufgaben", hint: "Vor dem Abschluss klären, sonst fehlen sie in der Anlage EÜR.", href: "/buchhaltung/klaeren" },
};

/** Punkte, die kein Programm aus Belegen erkennen kann; feste Liste für die EÜR. */
export const YEAR_END_REMINDERS: readonly string[] = [
  "Anschaffungen über 800 € netto werden über die Nutzungsdauer abgeschrieben und zählen nicht sofort voll.",
  "Private Nutzung von Fahrzeug, Telefon und Internet abziehen.",
  "Gebühren von Bank und Zahlungsanbietern erfassen; sie werden oft ohne Rechnung einbehalten.",
  "Regelmäßige Zahlungen zwischen dem 22.12. und dem 10.01. gehören in das Jahr, zu dem sie wirtschaftlich gehören, wenn sie auch in dieser Zeit fällig waren.",
  "Gezahlte und erstattete Umsatzsteuer sind in der EÜR eigene Ausgaben und Einnahmen.",
  "Verpflegungspauschalen und Fahrten mit dem Privatwagen erfassen.",
];

type CsvRow = Omit<FinanceMonth, "month"> & { label: string };

/** Monatstabelle als CSV; erste Zeile nach dem Kopf ist der feste Hinweis. */
export function financeCsv(o: FinanceOverview): string {
  const rows: CsvRow[] = [...o.months.map((m) => ({ ...m, label: `${monthName(m.month)} ${o.year}` })), { ...o.totals, label: `Summe ${o.year}` }];
  const table = csvTable<CsvRow>(
    [
      col("Monat", "text", (r) => r.label),
      col("Einnahmen netto", "cents", (r) => r.incomeNetCents),
      col("Ausgaben netto", "cents", (r) => r.expenseNetCents),
      col("Ergebnis", "cents", (r) => r.resultCents),
      col("Umsatzsteuer", "cents", (r) => r.outputVatCents),
      col("Vorsteuer", "cents", (r) => r.inputVatCents),
      col("Belege", "int", (r) => r.receiptCount),
    ],
    rows,
  );
  return `${table}\r\n${csvTable<string>([col(FINANCE_NOTE, "text", (r) => r)], [BASIS_LABEL[o.basis]])}`;
}
