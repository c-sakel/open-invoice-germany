/**
 * Pruefer-Export: Journal und Journalzeilen mit den Angaben, die jeder Geschaeftsvorfall nach den GoBD (Rz. 94) tragen muss,
 * dazu Summen und Salden je Konto und die Kontenblaetter. Alles seitenweise, der Speicher bleibt flach.
 *
 * Eine Buchung ist mit dem Erfassen unveraenderlich (append-only), deshalb ist der Zeitpunkt der Festschreibung der der Erfassung.
 */
import { dbInternal } from "@/lib/db";
import { berlinParts } from "@/lib/berlin-time";
import { formatRate } from "@/domain/fx/decimal";
import { taxCodeByValue } from "@/domain/accounting/tax-code/codes";
import { getAccountBalances, CARRIED_KINDS } from "@/domain/accounting/report/balances";
import { formatCentsDe, formatDateTimeDe, type CsvColumn, type CsvValue } from "./export-csv";
import { d, entryRef, formatBerlinDayDe, type Window } from "./export-format";
import { entryDocuments, type PackageFiles } from "./entry-documents";
import type { TableDef } from "./tables/define";

const t = (name: string): CsvColumn => ({ name, type: "text" });
const int = (name: string): CsvColumn => ({ name, type: "int" });
const amount = (name: string): CsvColumn => ({ name, type: "amount" });
const date = (name: string): CsvColumn => ({ name, type: "date" });
const dt = (name: string): CsvColumn => ({ name, type: "datetime" });
const rate = (name: string): CsvColumn => ({ name, type: "rate" });

const PAGE = 300;

/** Buchhaltungswaehrung: das Journal wird immer in Euro gefuehrt. */
const BOOK_CURRENCY = "EUR";

export const JOURNAL_ENTRY_TABLES: readonly TableDef[] = [
  {
    file: "journal.csv",
    name: "Journal",
    description:
      "Journalbuchungen mit Buchungsdatum im Zeitraum (lueckenlos je Geschaeftsjahr nummeriert, unveraenderlich); Stornobuchungen verweisen auf die stornierte Buchung; grund = Pflichtbegruendung bei Handbuchung, Storno und Klaerung von Hand; belegnummer = Nummer des Ursprungsbelegs; festgeschrieben_am = Erfassung, denn Buchungen sind ab dann unveraenderlich",
    key: 2,
    columns: [
      int("nr"), int("jahr"), date("belegdatum"), date("buchungsdatum"), t("text"), t("herkunft"), t("herkunfts_id"), t("storno_von"), t("grund"), t("sha256"), t("akteur"), dt("erfasst_am"),
      // Pflichtangaben nach Rz. 94: Endspalten, Bestandsspalten unveraendert.
      t("buchung"), t("belegnummer"), t("belegart"), t("belegdatei"), t("geschaeftsvorfall"), t("periode"), dt("festgeschrieben_am"), t("waehrung"), amount("betrag"), t("belegwaehrung"), amount("belegbetrag"), t("kurs_je_eur"), date("kursdatum"), t("storniert_durch"),
    ],
  },
  {
    file: "journalzeilen.csv",
    name: "Journalzeilen",
    description:
      "Soll-/Habenzeilen der Journalbuchungen (Betrag positiv, Seite D Soll oder C Haben; Summe Soll = Summe Haben je Buchung); gegenkonto ist gefuellt, wenn es genau eines gibt, gegenkonten nennt alle; steuerbetrag steht an der Zeile des Steuerkontos",
    key: 3,
    columns: [
      int("jahr"), int("nr"), int("zeile"), int("konto"), t("seite"), amount("betrag"), t("steuerschluessel"), t("kennzahl"), amount("bemessungsgrundlage"), t("kategorie"), t("euer_schluessel"),
      int("abzug_basispunkte"), t("ausgleich_von"), t("kunde_id"), t("text"),
      t("kontobezeichnung"), int("gegenkonto"), t("gegenkonten"), rate("steuersatz"), amount("steuerbetrag"), t("periode"), t("belegnummer"), date("belegdatum"), date("buchungsdatum"), amount("soll"), amount("haben"), t("waehrung"), dt("festgeschrieben_am"),
    ],
    refs: [{ columns: ["jahr", "nr"], file: "journal.csv", to: ["jahr", "nr"] }, { columns: ["konto"], file: "konten.csv" }, { columns: ["steuerschluessel"], file: "steuerschluessel.csv" }, { columns: ["kategorie"], file: "kategorien.csv" }, { columns: ["kunde_id"], file: "kundenstamm.csv" }],
  },
  {
    file: "summen_salden.csv",
    name: "Summen und Salden",
    description: "Summen- und Saldenliste je beruehrtem Geschaeftsjahr (immer das ganze Jahr): Vortrag, Soll, Haben und Saldo je Konto (Soll positiv, Haben negativ); Erfolgs- und Privatkonten haben keinen Vortrag",
    key: 2,
    columns: [int("jahr"), int("konto"), t("bezeichnung"), t("art"), amount("vortrag"), amount("soll"), amount("haben"), amount("saldo")],
    refs: [{ columns: ["konto"], file: "konten.csv" }],
  },
  {
    file: "kontenblaetter.csv",
    name: "Kontenblaetter",
    description: "Kontenblatt je Jahr und Konto mit laufendem Saldo; zeile 0 ist der Stand zu Beginn (Vortrag der Vorjahre und Monate vor dem Zeitraum), danach die Buchungen des Zeitraums nach Buchungstag",
    key: 3,
    columns: [int("jahr"), int("konto"), int("zeile"), t("bezeichnung"), date("buchungsdatum"), int("buchung_nr"), t("belegnummer"), t("text"), t("gegenkonten"), amount("soll"), amount("haben"), amount("saldo")],
    refs: [{ columns: ["konto"], file: "konten.csv" }, { columns: ["jahr", "buchung_nr"], file: "journal.csv", to: ["jahr", "nr"] }],
  },
];

type Add = (file: string, values: CsvValue[]) => Promise<void>;

const period = (v: Date): string => {
  const p = berlinParts(v);
  return `${p.year}-${String(p.month).padStart(2, "0")}`;
};

/** Steuersatz in Prozent aus Basispunkten (1900 -> `19`, 2550 -> `25,5`). */
const percent = (bp: number): string => String(bp / 100).replace(".", ",");

/** Schreibt Journal und Journalzeilen; liefert je Buchung die Belegnummer fuer die Kontenblaetter. */
export async function writeJournalEntries(orgId: string, window: Window, files: PackageFiles, add: Add, progress: (rows: number) => Promise<void>): Promise<Map<string, string>> {
  const numberOf = new Map<string, string>();
  const accounts = new Map((await dbInternal.ledgerAccount.findMany({ where: { orgId }, select: { number: true, name: true, kind: true } })).map((a) => [a.number, a]));
  let cursor: string | undefined;
  for (;;) {
    const page = await dbInternal.journalEntry.findMany({
      where: { orgId, bookingDate: window },
      orderBy: [{ fiscalYear: "asc" }, { seq: "asc" }],
      take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true, fiscalYear: true, seq: true, documentDate: true, bookingDate: true, text: true, origin: true, originId: true, reason: true, contentSha256: true, actor: true, createdAt: true,
        reversesEntry: { select: { id: true, fiscalYear: true, seq: true, origin: true, originId: true } },
        reversedBy: { select: { fiscalYear: true, seq: true } },
        lines: {
          orderBy: { lineNo: "asc" },
          select: {
            lineNo: true, accountNumber: true, side: true, amountCents: true, taxCode: true, vatKz: true, vatBaseCents: true, categoryKey: true, euerKey: true,
            deductibleBasisPoints: true, customerId: true, text: true, settlesEntry: { select: { fiscalYear: true, seq: true } },
          },
        },
      },
    });
    if (page.length === 0) break;
    cursor = page[page.length - 1].id;
    // Eine Stornobuchung gehoert zum Beleg der stornierten Buchung.
    const docs = await entryDocuments(orgId, page.flatMap((e) => (e.reversesEntry ? [e, e.reversesEntry] : [e])), files);
    for (const e of page) {
      const doc = docs.get(e.reversesEntry ? e.reversesEntry.id : e.id)!;
      const foreign = doc.currency !== null && doc.currency !== BOOK_CURRENCY;
      const total = e.lines.reduce((s, l) => s + (l.side === "D" ? l.amountCents : 0), 0);
      const fixed = formatDateTimeDe(e.createdAt);
      const month = period(e.bookingDate);
      numberOf.set(e.id, doc.number);
      await add("journal.csv", [
        e.seq, e.fiscalYear, formatBerlinDayDe(e.documentDate), formatBerlinDayDe(e.bookingDate), e.text, e.origin, e.originId, entryRef(e.reversesEntry), e.reason, e.contentSha256, e.actor, fixed,
        entryRef(e), doc.number, doc.kind, doc.file, doc.process, month, fixed, BOOK_CURRENCY, formatCentsDe(total), doc.currency, doc.amountCents === null ? null : formatCentsDe(doc.amountCents),
        foreign && doc.rateMicros !== null ? formatRate(doc.rateMicros, "de-DE") : null, foreign ? d(doc.rateDate) : null, entryRef(e.reversedBy),
      ]);
      for (const l of e.lines) {
        const counter = [...new Set(e.lines.filter((o) => o.side !== l.side).map((o) => o.accountNumber))].sort((a, b) => a - b);
        const code = l.taxCode === null ? undefined : taxCodeByValue(l.taxCode);
        const account = accounts.get(l.accountNumber);
        const taxLine = l.taxCode !== null && account?.kind === "TAX";
        await add("journalzeilen.csv", [
          e.fiscalYear, e.seq, l.lineNo, l.accountNumber, l.side, formatCentsDe(l.amountCents), l.taxCode, l.vatKz,
          l.vatBaseCents === null ? null : formatCentsDe(l.vatBaseCents), l.categoryKey, l.euerKey, l.deductibleBasisPoints, entryRef(l.settlesEntry), l.customerId, l.text,
          account?.name ?? null, counter.length === 1 ? counter[0] : null, counter.join(","), code && !code.directAmount ? percent(code.rateBasisPoints) : null, taxLine ? formatCentsDe(l.amountCents) : null,
          month, doc.number, formatBerlinDayDe(e.documentDate), formatBerlinDayDe(e.bookingDate), l.side === "D" ? formatCentsDe(l.amountCents) : null, l.side === "D" ? null : formatCentsDe(l.amountCents), BOOK_CURRENCY, fixed,
        ]);
      }
    }
    await progress(page.length);
    if (page.length < PAGE) break;
  }
  return numberOf;
}

/** Summen und Salden je Geschaeftsjahr; liefert die Summen fuer die Abstimmung. */
export async function writeBalances(orgId: string, years: readonly number[], add: Add): Promise<{ year: number; debitCents: number; creditCents: number }[]> {
  const out: { year: number; debitCents: number; creditCents: number }[] = [];
  const known = await dbInternal.fiscalYear.findMany({ where: { orgId, year: { in: [...years] } }, orderBy: { year: "asc" }, select: { year: true } });
  for (const { year } of known) {
    const r = await getAccountBalances(orgId, year);
    for (const a of r.rows) await add("summen_salden.csv", [year, a.accountNumber, a.name, a.kind, formatCentsDe(a.openingCents), formatCentsDe(a.debitCents), formatCentsDe(a.creditCents), formatCentsDe(a.balanceCents)]);
    out.push({ year, ...r.totals });
  }
  return out;
}

/** Kontenblaetter: je Jahr und Konto Anfangsstand und alle Zeilen des Zeitraums mit laufendem Saldo. */
export async function writeAccountSheets(orgId: string, window: Window, years: readonly number[], numberOf: ReadonlyMap<string, string>, add: Add): Promise<void> {
  const accounts = await dbInternal.ledgerAccount.findMany({ where: { orgId, lines: { some: {} } }, orderBy: { number: "asc" }, select: { id: true, number: true, name: true, kind: true } });
  for (const year of years) {
    for (const a of accounts) {
      const before = [{ fiscalYear: year, bookingDate: { lt: window.gte } }, ...(CARRIED_KINDS.has(a.kind) ? [{ fiscalYear: { lt: year } }] : [])];
      let balance = 0;
      for (const g of await dbInternal.journalLine.groupBy({ by: ["side", "amountCents"], where: { orgId, ledgerAccountId: a.id, entry: { OR: before } }, _count: { _all: true } })) {
        balance += (g.side === "D" ? 1 : -1) * g.amountCents * g._count._all;
      }
      let row = 0;
      let cursor: string | undefined;
      const start = async () => add("kontenblaetter.csv", [year, a.number, 0, a.name, null, null, null, "Stand zu Beginn", null, null, null, formatCentsDe(balance)]);
      if (balance !== 0) await start();
      for (;;) {
        const page = await dbInternal.journalLine.findMany({
          where: { orgId, ledgerAccountId: a.id, entry: { fiscalYear: year, bookingDate: window } },
          orderBy: [{ entry: { bookingDate: "asc" } }, { entry: { seq: "asc" } }, { lineNo: "asc" }, { id: "asc" }],
          take: 500,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          select: { id: true, side: true, amountCents: true, entry: { select: { id: true, seq: true, bookingDate: true, text: true, lines: { select: { side: true, accountNumber: true } } } } },
        });
        if (page.length === 0) break;
        if (row === 0 && balance === 0) await start();
        cursor = page[page.length - 1].id;
        for (const l of page) {
          row++;
          balance += l.side === "D" ? l.amountCents : -l.amountCents;
          const counter = [...new Set(l.entry.lines.filter((o) => o.side !== l.side).map((o) => o.accountNumber))].sort((x, y) => x - y).join(",");
          await add("kontenblaetter.csv", [
            year, a.number, row, a.name, formatBerlinDayDe(l.entry.bookingDate), l.entry.seq, numberOf.get(l.entry.id) ?? null, l.entry.text, counter,
            l.side === "D" ? formatCentsDe(l.amountCents) : null, l.side === "D" ? null : formatCentsDe(l.amountCents), formatCentsDe(balance),
          ]);
        }
        if (page.length < 500) break;
      }
    }
  }
}
