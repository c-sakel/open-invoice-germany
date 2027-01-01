/**
 * Inhalt der Auswertungen für PDF und CSV: je Bericht ein reiner Umbau der fertigen Berichtsdaten in Tabellen. Hier wird
 * nichts gerechnet; jede Zahl steht so auch auf der Seite.
 */
import { formatCents } from "@/lib/money";
import { col, csvTable } from "@/domain/export/csv-writer";
import { isoDayDate } from "@/lib/iso-day";
import { berlinDateKey } from "@/lib/berlin-time";
import { AGE_LABEL, type OpenItemsReport } from "@/domain/reporting/open-items";
import type { ReportPdfRow, ReportPdfSection } from "@/lib/pdf/report-pdf";
import type { AccountSheet } from "../account-sheet";
import type { BalanceReport } from "../balances";
import { visibleBwaRows, type BwaReport } from "../bwa/bwa";
import { visibleGuvRows, type GuvReport } from "../bwa/guv";
import { resultPeriodLabel } from "../bwa/period";
import { isoDayDe, ZM_NOTICE_TEXT } from "../csv";
import type { EuerReport } from "../euer/report";
import type { VatReturnReport } from "../vat/report";
import type { ZmReport } from "../zm/report";

/** Bericht ohne Firmenangaben (die ergänzt `build.ts`). */
export interface ReportDocument {
  title: string;
  subtitle: string;
  banner: string[];
  intro: string[];
  sections: ReportPdfSection[];
  notes: string[];
}

const NUMBER = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Betrag ohne Währungszeichen (Tabellen tragen „in Euro“ im Kopf). */
export const plain = (cents: number | null): string => (cents === null ? "" : NUMBER.format(cents / 100 + 0));
/** Zehntel Prozent → `12,5 %`. */
export const percent = (tenths: number | null): string => (tenths === null ? "" : `${new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(tenths / 10)} %`);
const debitCredit = (cents: number): string => (cents === 0 ? plain(0) : `${plain(Math.abs(cents))} ${cents > 0 ? "S" : "H"}`);

const banner = (h: { disclaimer: string; partialWarning: string | null }, ...more: string[]): string[] => [...more, h.disclaimer, ...(h.partialWarning === null ? [] : [h.partialWarning])];

// ---------------------------------------------------------------- BWA und GuV


export function bwaDocument(r: BwaReport): ReportDocument {
  const before = resultPeriodLabel(r.period, r.year - 1);
  const withPrevious = r.comparable.period;
  const wholeYear = r.period === "YEAR";
  const rows = visibleBwaRows(r).map((x): ReportPdfRow => ({
    cells: [
      x.label,
      plain(x.period.cents),
      percent(x.period.shareTenths),
      ...(withPrevious ? [plain(x.period.previousCents), plain(x.period.deviationCents)] : []),
      ...(wholeYear ? [] : [plain(x.cumulative.cents), percent(x.cumulative.shareTenths)]),
    ],
    ...(x.key === "ergebnis" ? { style: "total" as const } : x.type === "SUM" ? { style: "sum" as const } : {}),
  }));
  return {
    title: "BWA",
    subtitle: `Betriebswirtschaftliche Auswertung, ${r.periodLabel}`,
    banner: banner(r.header),
    intro: r.sentences,
    sections: [
      {
        columns: [
          { header: "Beträge in Euro", weight: 30 },
          { header: r.periodLabel, weight: 14, align: "right" },
          { header: "Anteil", weight: 9, align: "right" },
          ...(withPrevious ? [{ header: before, weight: 14, align: "right" as const }, { header: "Abweichung", weight: 13, align: "right" as const }] : []),
          ...(wholeYear ? [] : [{ header: "Seit Januar", weight: 14, align: "right" as const }, { header: "Anteil", weight: 9, align: "right" as const }]),
        ],
        rows,
      },
    ],
    notes: [`Anteil: Prozent der Gesamtleistung. Kontenrahmen ${r.chart}.`, ...r.notes.map((n) => n.text)],
  };
}

export function bwaCsv(r: BwaReport): string {
  interface Row { art: string; label: string; account: number | null; cents: number; share: number | null; prev: number | null; dev: number | null; cum: number; cumShare: number | null; cumPrev: number | null }
  const rows = visibleBwaRows(r).flatMap((x): Row[] => [
    { art: x.type === "SUM" ? "Summe" : "Zeile", label: x.label, account: null, cents: x.period.cents, share: x.period.shareTenths, prev: x.period.previousCents, dev: x.period.deviationCents, cum: x.cumulative.cents, cumShare: x.cumulative.shareTenths, cumPrev: x.cumulative.previousCents },
    ...x.accounts.map((a): Row => ({ art: "Konto", label: a.name, account: a.accountNumber, cents: a.periodCents, share: null, prev: a.previousCents, dev: a.previousCents === null ? null : a.periodCents - a.previousCents, cum: a.cumulativeCents, cumShare: null, cumPrev: a.cumulativePreviousCents })),
  ]);
  return csvTable<Row>(
    [
      col("Art", "text", (x) => x.art),
      col("Bezeichnung", "text", (x) => x.label),
      col("Konto", "int", (x) => x.account),
      col(r.periodLabel, "cents", (x) => x.cents),
      col("Prozent der Gesamtleistung", "tenths", (x) => x.share),
      col(resultPeriodLabel(r.period, r.year - 1), "cents", (x) => x.prev),
      col("Abweichung", "cents", (x) => x.dev),
      col(`Januar bis Ende ${r.periodLabel}`, "cents", (x) => x.cum),
      col("Prozent der Gesamtleistung aufgelaufen", "tenths", (x) => x.cumShare),
      col("Vorjahr aufgelaufen", "cents", (x) => x.cumPrev),
    ],
    rows,
  );
}

export function guvDocument(r: GuvReport): ReportDocument {
  const withPrevious = r.previousResultCents !== null;
  return {
    title: "Gewinn- und Verlustrechnung",
    subtitle: `Gesamtkostenverfahren nach § 275 Abs. 2 HGB, ${r.periodLabel}`,
    banner: banner(r.header, r.header.draftNote),
    intro: [],
    sections: [
      {
        columns: [
          { header: "Nr.", weight: 5 },
          { header: "Posten, Beträge in Euro", weight: 50 },
          { header: r.periodLabel, weight: 17, align: "right" },
          ...(withPrevious ? [{ header: resultPeriodLabel(r.period, r.year - 1), weight: 17, align: "right" as const }] : []),
        ],
        rows: visibleGuvRows(r).map((x) => ({
          cells: [x.level === 1 ? "" : x.mark, x.level === 1 ? `${x.mark} ${x.label}` : x.label, x.type === "GROUP" ? "" : plain(x.cents), ...(withPrevious ? [x.type === "GROUP" ? "" : plain(x.previousCents)] : [])],
          ...(x.key === "17" ? { style: "total" as const } : x.type === "SUM" ? { style: "sum" as const } : x.type === "GROUP" ? { style: "group" as const } : {}),
        })),
      },
    ],
    notes: [r.header.scopeNote, "Erträge stehen mit Plus, Aufwendungen mit Minus. Posten ohne Betrag fehlen.", ...r.notes.map((n) => n.text)],
  };
}

export function guvCsv(r: GuvReport): string {
  interface Row { art: string; mark: string; label: string; account: number | null; cents: number; prev: number | null }
  const rows = visibleGuvRows(r).flatMap((x): Row[] => [
    { art: x.type === "LINE" ? "Posten" : x.type === "GROUP" ? "Gruppe" : "Summe", mark: x.mark, label: x.label, account: null, cents: x.cents, prev: x.previousCents },
    ...x.accounts.map((a): Row => ({ art: "Konto", mark: "", label: a.name, account: a.accountNumber, cents: a.cents, prev: a.previousCents })),
  ]);
  return csvTable<Row>(
    [
      col("Art", "text", (x) => x.art),
      col("Nummer", "text", (x) => x.mark),
      col("Bezeichnung", "text", (x) => x.label),
      col("Konto", "int", (x) => x.account),
      col(r.periodLabel, "cents", (x) => x.cents),
      col(resultPeriodLabel(r.period, r.year - 1), "cents", (x) => x.prev),
    ],
    rows,
  );
}

// ---------------------------------------------------------------- Steuerberichte

export function euerDocument(r: EuerReport): ReportDocument {
  const line = (l: EuerReport["lines"][number]): ReportPdfRow => ({
    cells: [l.line === null ? "" : String(l.line), `${l.text ?? l.euerKey ?? l.lineKey}${l.column === "NICHT_ABZ" ? " (nicht abziehbar)" : ""}`, plain(l.formCents ?? l.amountCents)],
  });
  const columns = [{ header: "Zeile", weight: 7 }, { header: "Bezeichnung, Beträge in Euro", weight: 65 }, { header: String(r.year), weight: 16, align: "right" as const }];
  const income = r.lines.filter((l) => l.section === "BE");
  const expenses = r.lines.filter((l) => l.section !== "BE" && l.kind === "LINE" && l.section !== "ENTNAHME_EINLAGE");
  const surplus = r.totals.surplusCents;
  return {
    title: "Einnahmenüberschussrechnung",
    subtitle: `Werte für die Anlage EÜR ${r.year}, Vordruck ${r.formYear}`,
    banner: banner(r.header, ...(r.complete ? [] : ["Unvollständig: Es gibt offene Klärposten."])),
    intro: surplus === null ? [] : [surplus >= 0 ? `Der Überschuss ${r.year} beträgt ${formatCents(surplus)}.` : `Der Verlust ${r.year} beträgt ${formatCents(-surplus)}.`],
    sections: [
      { heading: "Betriebseinnahmen", columns, rows: income.length === 0 ? [] : [...income.map(line), { cells: ["", "Summe Betriebseinnahmen", plain(r.totals.incomeCents)], style: "sum" }], emptyText: "Keine Betriebseinnahmen." },
      { heading: "Betriebsausgaben", columns, rows: expenses.length === 0 ? [] : [...expenses.map(line), { cells: ["", "Summe abziehbare Betriebsausgaben", plain(r.totals.expensesCents)], style: "sum" }], emptyText: "Keine Betriebsausgaben." },
      {
        heading: "Ergebnis",
        columns,
        rows: [
          { cells: ["", "Überschuss (vorläufig)", plain(surplus)], style: "total" },
          ...(r.totals.notDeductibleCents === 0 ? [] : [{ cells: ["", "Nicht abziehbare Betriebsausgaben (nicht im Überschuss)", plain(r.totals.notDeductibleCents)] }]),
          { cells: ["", "Entnahmen", plain(r.totals.withdrawalsCents)] },
          { cells: ["", "Einlagen", plain(r.totals.depositsCents)] },
        ],
      },
      ...(r.clarifications.length === 0
        ? []
        : [{ heading: "Noch zu klären", columns: [{ header: "Grund", weight: 70 }, { header: "Betrag", weight: 18, align: "right" as const }], rows: r.clarifications.map((c) => ({ cells: [c.text, plain(c.amountCents)] })) }]),
    ],
    notes: [...r.notices.map((n) => n.text), "Es zählt der Tag der Zahlung (§ 11 EStG)."],
  };
}

export function vatDocument(r: VatReturnReport): ReportDocument {
  const used = r.lines.filter((l) => !l.notReported && ((l.baseCents ?? 0) !== 0 || (l.taxCents ?? 0) !== 0) && l.kz !== 83);
  const pay = r.kz83Cents;
  const euro = (v: number | null): string => (v === null ? "" : new Intl.NumberFormat("de-DE").format(v));
  return {
    title: "Umsatzsteuer-Voranmeldung, Werte",
    subtitle: `${isoDayDe(r.from)} bis ${isoDayDe(r.to)}, ${r.taxation === "IST" ? "Ist-Versteuerung" : "Soll-Versteuerung"}`,
    banner: banner(r.header, ...(r.complete ? [] : ["Unvollständig: Es gibt offene Klärposten."])),
    intro: [
      ...(pay === null ? [] : [pay >= 0 ? `Zu zahlen: ${formatCents(pay)}.` : `Du bekommst zurück: ${formatCents(-pay)}.`]),
      `Abgabe und Zahlung bis ${isoDayDe(r.due)}. ${r.dueNote}`,
    ],
    sections: [
      {
        columns: [
          { header: "Zeile", weight: 7 },
          { header: "Kz", weight: 6 },
          { header: "Bezeichnung", weight: 45 },
          { header: "Bemessungsgrundlage (volle Euro)", weight: 17, align: "right" },
          { header: "Steuer in Euro", weight: 14, align: "right" },
        ],
        rows: [
          ...used.map((l) => ({ cells: [String(l.line), [l.kz, l.taxKz].filter((k) => k !== null).join("/"), l.heading === null ? l.text : `${l.heading}: ${l.text}`, euro(l.baseEuro), plain(l.taxCents)] })),
          ...(pay === null ? [] : [{ cells: ["", "83", pay >= 0 ? "Verbleibende Umsatzsteuer-Vorauszahlung" : "Verbleibender Überschuss", "", plain(pay)], style: "total" as const }]),
        ],
        emptyText: "Keine Werte in diesem Zeitraum.",
      },
    ],
    notes: [...r.notices.map((n) => n.text), ...r.clarifications.map((c) => `Noch zu klären: ${c.text}`), "Abgegeben wird die Voranmeldung im Portal des Finanzamts (ELSTER), nicht mit diesem Blatt."],
  };
}

const ZM_KIND: Readonly<Record<ZmReport["rows"][number]["kind"], string>> = { L: "Lieferung", S: "Sonstige Leistung" };

export function zmDocument(r: ZmReport): ReportDocument {
  const euro = (v: number): string => new Intl.NumberFormat("de-DE").format(v);
  return {
    title: "Zusammenfassende Meldung",
    subtitle: `${r.period.startsWith("Q") ? `${r.period.slice(1)}. Quartal ${r.year}` : resultPeriodLabel(r.period, r.year)}, fällig am ${isoDayDe(berlinDateKey(r.due))}`,
    banner: r.complete ? [] : ["Der Zeitraum läuft noch. Die Werte können sich ändern."],
    intro: [],
    sections: [
      {
        columns: [{ header: "USt-IdNr. des Kunden", weight: 34 }, { header: "Art", weight: 30 }, { header: "Volle Euro", weight: 20, align: "right" }],
        rows: r.rows.length === 0 ? [] : [...r.rows.map((x) => ({ cells: [x.vatId, ZM_KIND[x.kind], euro(x.euro)] })), { cells: ["Summe", "", euro(r.rows.reduce((s, x) => s + x.euro, 0))], style: "total" as const }],
        emptyText: r.smallBusiness ? "Kleinunternehmer geben keine Zusammenfassende Meldung ab." : "Nichts zu melden in diesem Zeitraum.",
      },
      ...(r.clarify.length === 0
        ? []
        : [
            {
              heading: "Noch zu klären",
              columns: [{ header: "Rechnung", weight: 20 }, { header: "Grund", weight: 45 }, { header: "Betrag in Euro", weight: 18, align: "right" as const }],
              rows: r.clarify.map((c) => ({ cells: [c.invoiceNumber ?? "", c.reason === "MISSING" ? "USt-IdNr. des Kunden fehlt" : c.reason === "INVALID" ? "USt-IdNr. des Kunden ungültig" : "Rechnung zur Buchung nicht gefunden", plain(c.cents)] })),
            },
          ]),
    ],
    notes: [...new Set(r.notices.map((n) => ZM_NOTICE_TEXT[n.code]))],
  };
}

// ---------------------------------------------------------------- Listen

export function balancesDocument(r: BalanceReport): ReportDocument {
  return {
    title: "Summen und Salden",
    subtitle: `Geschäftsjahr ${r.year}`,
    banner: banner(r.header),
    intro: [],
    sections: [
      {
        columns: [
          { header: "Konto", weight: 9 },
          { header: "Bezeichnung, Beträge in Euro", weight: 34 },
          { header: "Vortrag", weight: 15, align: "right" },
          { header: "Soll", weight: 14, align: "right" },
          { header: "Haben", weight: 14, align: "right" },
          { header: "Saldo", weight: 15, align: "right" },
        ],
        rows: r.rows.length === 0 ? [] : [...r.rows.map((x) => ({ cells: [String(x.accountNumber), x.name, x.openingCents === 0 ? "" : debitCredit(x.openingCents), plain(x.debitCents), plain(x.creditCents), debitCredit(x.balanceCents)] })), { cells: ["", "Summe", "", plain(r.totals.debitCents), plain(r.totals.creditCents), ""], style: "total" as const }],
        emptyText: "Noch keine Buchungen in diesem Jahr.",
      },
    ],
    notes: ["S = Soll, H = Haben. Vortrag nur bei Bestandskonten."],
  };
}

export function accountSheetDocument(s: AccountSheet): ReportDocument {
  return {
    title: `Kontenblatt ${s.account.number}`,
    subtitle: `${s.account.name}, ${s.periodLabel}`,
    banner: banner(s.header),
    intro: [],
    sections: [
      {
        columns: [
          { header: "Tag", weight: 11 },
          { header: "Buchung", weight: 12 },
          { header: "Text", weight: 34 },
          { header: "Gegenkonto", weight: 12 },
          { header: "Soll", weight: 12, align: "right" },
          { header: "Haben", weight: 12, align: "right" },
          { header: "Saldo", weight: 14, align: "right" },
        ],
        rows: [
          { cells: ["", "", "Anfangsstand", "", "", "", debitCredit(s.openingCents)], style: "group" },
          ...s.rows.map((r) => ({ cells: [isoDayDe(r.bookingDate) ?? "", r.entryNumber, r.document === null ? r.text : `${r.text} (${r.document.label})`, r.counterAccounts.slice(0, 3).join(", "), r.debitCents === 0 ? "" : plain(r.debitCents), r.creditCents === 0 ? "" : plain(r.creditCents), debitCredit(r.balanceCents)] })),
          { cells: ["", "", "Endstand", "", plain(s.debitCents), plain(s.creditCents), debitCredit(s.closingCents)], style: "total" },
        ],
      },
    ],
    notes: ["Beträge in Euro. S = Soll, H = Haben."],
  };
}

export function accountSheetCsv(s: AccountSheet): string {
  type Row = AccountSheet["rows"][number];
  return csvTable<Row>(
    [
      col("Konto", "int", () => s.account.number),
      col("Tag", "date", (r) => isoDayDate(r.bookingDate)),
      col("Buchung", "text", (r) => r.entryNumber),
      col("Text", "text", (r) => r.text),
      col("Beleg", "text", (r) => r.document?.label ?? null),
      col("Gegenkonten", "text", (r) => r.counterAccounts.join(", ")),
      col("Soll", "cents", (r) => r.debitCents),
      col("Haben", "cents", (r) => r.creditCents),
      col("Saldo (Soll positiv)", "cents", (r) => r.balanceCents),
    ],
    s.rows,
  );
}

export function openItemsDocument(receivable: OpenItemsReport, payable: OpenItemsReport): ReportDocument {
  const section = (r: OpenItemsReport, heading: string, who: string, empty: string): ReportPdfSection => ({
    heading,
    columns: [
      { header: who, weight: 30 },
      { header: "Nummer", weight: 15 },
      { header: "Datum", weight: 11 },
      { header: "Fällig am", weight: 11 },
      { header: "Überfällig", weight: 11 },
      { header: "Offen", weight: 15, align: "right" },
    ],
    rows: [
      ...r.groups.flatMap((g): ReportPdfRow[] => g.items.map((i) => ({ cells: [g.name, i.number ?? "", isoDayDe(i.issueDay) ?? "", isoDayDe(i.dueDay) ?? "", i.overdueDays === 0 ? "" : i.overdueDays === 1 ? "1 Tag" : `${i.overdueDays} Tage`, formatCents(i.openCents, i.currency)] }))),
      ...(r.groups.length === 0 ? [] : r.totals.map((t) => ({ cells: [`Summe ${t.currency}`, "", "", "", t.overdueCents === 0 ? "" : `davon ${formatCents(t.overdueCents, t.currency)}`, formatCents(t.openCents, t.currency)], style: "total" as const }))),
    ],
    emptyText: empty,
  });
  const credits = [...receivable.credits, ...payable.credits].length > 0;
  return {
    title: "Offene Posten",
    subtitle: `Stichtag ${isoDayDe(receivable.asOf)}`,
    banner: [],
    intro: [],
    sections: [
      section(receivable, "Kunden schulden dir", "Kunde", "Keine offenen Rechnungen."),
      section(payable, "Du schuldest Lieferanten", "Lieferant", "Keine offenen Belege."),
    ],
    notes: credits ? ["Nicht verrechnete Gutschriften sind nicht abgezogen. Sie stehen in der CSV-Datei."] : [],
  };
}

export function openItemsBothCsv(receivable: OpenItemsReport, payable: OpenItemsReport): string {
  interface Row { side: string; name: string; kind: string; number: string | null; issue: string | null; due: string | null; days: number | null; age: string | null; currency: string; total: number | null; open: number | null; credit: number | null }
  const rowsOf = (r: OpenItemsReport, side: string): Row[] =>
    r.groups.flatMap((g) => [
      ...g.items.map((i): Row => ({ side, name: g.name, kind: "Rechnung", number: i.number, issue: i.issueDay, due: i.dueDay, days: i.overdueDays, age: AGE_LABEL[i.bucket], currency: i.currency, total: i.totalCents, open: i.openCents, credit: null })),
      ...g.creditItems.map((c): Row => ({ side, name: g.name, kind: "Gutschrift", number: c.number, issue: c.issueDay, due: null, days: null, age: null, currency: c.currency, total: null, open: null, credit: c.cents })),
    ]);
  const day = (d: string | null): Date | null => (d === null ? null : isoDayDate(d));
  return csvTable<Row>(
    [
      col("Seite", "text", (x) => x.side),
      col("Name", "text", (x) => x.name),
      col("Art", "text", (x) => x.kind),
      col("Nummer", "text", (x) => x.number),
      col("Datum", "date", (x) => day(x.issue)),
      col("Fällig am", "date", (x) => day(x.due)),
      col("Tage überfällig", "int", (x) => x.days),
      col("Alter", "text", (x) => x.age),
      col("Währung", "text", (x) => x.currency),
      col("Betrag", "cents", (x) => x.total),
      col("Offen", "cents", (x) => x.open),
      col("Guthaben", "cents", (x) => x.credit),
      col("Stichtag", "date", () => day(receivable.asOf)),
    ],
    [...rowsOf(receivable, "Kunde"), ...rowsOf(payable, "Lieferant")],
  );
}
