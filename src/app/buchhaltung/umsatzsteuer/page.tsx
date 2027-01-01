import { AllowedLink } from "@/components/auth/AllowedLink";
import type { ReactNode } from "react";
import { getActiveOrg } from "@/lib/org";
import { berlinDateKey } from "@/lib/berlin-time";
import { formatCents } from "@/lib/money";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { getFiscalYearVat } from "@/domain/accounting/fiscal-year";
import { periodRange, vatReturnDue } from "@/domain/accounting/report/deadlines";
import { ustvaForms } from "@/domain/accounting/report/forms";
import type { SnapshotBlockReason } from "@/domain/accounting/report/snapshot";
import { listVatElsewhere } from "@/domain/accounting/report/vat/elsewhere";
import { loadOssConfig } from "@/domain/oss/config";
import { openVatReturns } from "@/domain/accounting/report/vat/open-returns";
import { vatPreparation, type VatPreparation } from "@/domain/accounting/report/vat/prepare";
import { getVatReturn, type VatReturnReport } from "@/domain/accounting/report/vat/report";
import { dayLabel } from "@/components/accounting/accounting-ui";
import { ClosePeriodsPanel } from "@/components/accounting/report/ClosePeriodsPanel";
import { DeviationTable } from "@/components/accounting/report/DeviationTable";
import { ReportError } from "@/components/accounting/report/GateNotice";
import { YearNav } from "@/components/accounting/report/ReportHeader";
import { SnapshotPanel } from "@/components/accounting/report/SnapshotPanel";
import { VatElsewhereCard } from "@/components/accounting/report/VatElsewhereCard";
import { VatStepNav } from "@/components/accounting/report/VatStepNav";
import { blockTextFor, firstParam, loadReportContext, loadSnapshotPanelData, reportErrorText, type SnapshotPanelData } from "@/components/accounting/report/report-page";
import { defaultPeriod, euroWhole, isPeriodOf, periodLabel, periodsOf } from "@/components/accounting/report/report-ui";
import { VAT_STEPS, entryLabel, monthLabel, parseVatStep, vatEntryLines, vatStepStates, vatSummary } from "@/components/accounting/report/vat-prepare-ui";

export const dynamic = "force-dynamic";

const BASE = "/buchhaltung/umsatzsteuer";
const DETAIL = "/buchhaltung/auswertungen/umsatzsteuer";
const BIG = "min-h-11 w-full sm:w-auto";

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="space-y-6">
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Umsatzsteuer vorbereiten</h1>
      <Card>
        <div className="space-y-3 text-sm">{children}</div>
      </Card>
    </div>
  );
}

/** Ergebnis einer Prüfung: Zahl offener Punkte oder „Alles erledigt“. */
function Check({ count, open, done }: { count: number; open: string; done: string }) {
  return count > 0 ? (
    <p className="flex items-center gap-3">
      <span className="tabular grid h-10 min-w-10 place-items-center rounded-full bg-stamp-fill px-2 text-lg font-semibold text-on-accent">{count}</span>
      <span className="font-medium">{open}</span>
    </p>
  ) : (
    <p className="font-medium text-ledger">✓ {done}</p>
  );
}

export default async function VatPreparePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const org = await getActiveOrg();
  const sp = await searchParams;
  const ctx = await loadReportContext(org.id, sp);

  if (!ctx.enabled) {
    return (
      <Notice>
        <p>Dafür muss die Buchhaltung eingeschaltet sein. Dann führt dich diese Seite Schritt für Schritt zur Umsatzsteuer-Voranmeldung.</p>
        <AllowedLink hide href="/einstellungen/buchhaltung" className={`${buttonClass("primary")} ${BIG}`}>
          {ctx.setUp ? "Buchhaltung einschalten" : "Buchhaltung einrichten"}
        </AllowedLink>
        <p>
          Eine Schätzung ohne Buchhaltung steht in der{" "}
          <AllowedLink href="/buchhaltung/uebersicht" className="font-medium text-pen hover:underline">
            Finanzübersicht
          </AllowedLink>
          .
        </p>
      </Notice>
    );
  }

  // Ohne Angabe: die Voranmeldung mit der ältesten offenen Frist.
  const [openReturns, elsewhere, oss] = await Promise.all([openVatReturns(org.id, ctx.now), listVatElsewhere(org.id), loadOssConfig(org.id)]);
  const next = firstParam(sp, "year") === undefined ? openReturns.find((r) => r.kind === "USTVA") : undefined;
  const year = next?.year ?? ctx.year;
  let vat: Awaited<ReturnType<typeof getFiscalYearVat>>;
  try {
    vat = await getFiscalYearVat(org.id, year);
  } catch (e) {
    return (
      <Notice>
        <ReportError text={reportErrorText(e)} year={year} />
      </Notice>
    );
  }
  if (vat.vatPeriod === "NONE") {
    return (
      <Notice>
        <YearNav base={BASE} years={ctx.years} year={year} />
        <p>Für {year} ist keine Umsatzsteuer-Voranmeldung eingestellt. Gibst du eine ab, stelle unter „Buchhaltung“ ein, ob monatlich oder vierteljährlich.</p>
        <AllowedLink hide href="/einstellungen/buchhaltung" className={`${buttonClass("secondary")} ${BIG}`}>
          Zu den Einstellungen
        </AllowedLink>
      </Notice>
    );
  }

  const unit = vat.vatPeriod;
  const raw = next?.period ?? firstParam(sp, "period");
  const period = raw !== undefined && isPeriodOf(unit, raw) ? raw : defaultPeriod(unit, year, ctx.today);
  const step = parseVatStep(firstParam(sp, "schritt"));
  const href = (s: number, p = period): string => `${BASE}?${new URLSearchParams({ year: String(year), period: p, schritt: String(s) }).toString()}`;

  const prep = await vatPreparation(org.id, { year, period, now: ctx.now });
  const formYear = ustvaForms(year) !== null ? year : null;
  const snapshot = await loadSnapshotPanelData(org.id, "USTVA", year, period, formYear, ctx.now);
  const doneElsewhere = elsewhere.find((e) => e.kind === "USTVA" && e.year === year && e.period === period);
  const submitted = snapshot.snapshots.length > 0 || doneElsewhere !== undefined;
  const states = vatStepStates(prep, submitted);

  let report: VatReturnReport | null = null;
  let error: string | null = null;
  if (step === 4 || step === 5) {
    try {
      report = await getVatReturn(org.id, { year, period, now: ctx.now });
    } catch (e) {
      error = reportErrorText(e);
    }
  }

  const due = berlinDateKey(vatReturnDue(year, period, vat.permanentExtension));
  const title = `${periodLabel(period)} ${year}`;
  const current = VAT_STEPS[step - 1] ?? VAT_STEPS[0];

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <header className="space-y-1">
        <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Umsatzsteuer vorbereiten</h1>
        <p className="text-ink-soft">
          <span className="font-medium text-ink">{title}</span> · {doneElsewhere ? <span className="font-medium text-ledger">Schon woanders abgegeben</span> : !submitted && due < berlinDateKey(ctx.now) ? <span className="font-medium text-stamp">Frist war am {dayLabel(due)}</span> : `Abgabe bis ${dayLabel(due)}`}
        </p>
        <details className="text-sm">
          <summary className="min-h-8 cursor-pointer py-1 font-medium text-pen">Anderen Zeitraum wählen</summary>
          <div className="space-y-2 pb-1 pt-1">
            <YearNav base={BASE} years={ctx.years} year={year} />
            <nav aria-label="Zeitraum" className="flex flex-wrap gap-2">
              {periodsOf(unit).map((p) => (
                <AllowedLink hide key={p} href={href(1, p)} aria-current={p === period ? "page" : undefined} className={buttonClass(p === period ? "primary" : "secondary", "sm")}>
                  {periodLabel(p)}
                </AllowedLink>
              ))}
            </nav>
          </div>
        </details>
      </header>

      {!prep.ended && (
        <p role="status" className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">
          Dieser Zeitraum läuft noch bis {dayLabel(berlinDateKey(new Date(periodRange(year, period).to.getTime() - 1)))}. Vorbereiten geht schon, abgeben erst danach.
        </p>
      )}

      <VatStepNav current={step} states={states} hrefFor={(s) => href(s)} />

      <Card>
        <p className="text-sm text-ink-muted">
          Schritt {step} von {VAT_STEPS.length}
        </p>
        <h2 className="mb-4 text-lg font-semibold">{current.title}</h2>
        <div className="space-y-4" data-step={current.key}>
          {current.key === "belege" && <ReceiptsStep prep={prep} next={href(2)} />}
          {current.key === "zahlungen" && (
            <>
              <Check count={prep.openBankTransactions} open={prep.openBankTransactions === 1 ? "Zahlung ist noch nicht zugeordnet" : "Zahlungen sind noch nicht zugeordnet"} done="Alle Zahlungen sind zugeordnet." />
              {prep.ignoredBankTransactions > 0 && <p className="text-sm text-ink-muted">{prep.ignoredBankTransactions === 1 ? "1 Umsatz hast du ignoriert, er ist nicht gebucht." : `${prep.ignoredBankTransactions} Umsätze hast du ignoriert, sie sind nicht gebucht.`}</p>}
              <StepButtons open={prep.openBankTransactions > 0} action={{ label: "Zahlungen zuordnen", href: "/bankabgleich" }} next={href(3)} />
            </>
          )}
          {current.key === "vollstaendig" && (
            <>
              <Check count={prep.missingReceipts} open={prep.missingReceipts === 1 ? "Zahlung hat noch keinen Beleg" : "Zahlungen haben noch keinen Beleg"} done="Zu jeder Zahlung, die einen Beleg braucht, ist er da." />
              <p className="text-sm text-ink-muted">Ohne Rechnung bekommst du die Vorsteuer nicht zurück.</p>
              <StepButtons open={prep.missingReceipts > 0} action={{ label: "Belege ergänzen", href: "/buchhaltung/belege-fehlen" }} next={href(4)} />
            </>
          )}
          {error !== null && <ReportError text={error} year={ctx.year} />}
          {current.key === "zahlen" && report !== null && <NumbersStep report={report} detail={`${DETAIL}?year=${year}&period=${period}`} next={href(5)} />}
          {current.key === "abgeben" && report !== null && (
            <SubmitStep report={report} detail={`${DETAIL}?year=${year}&period=${period}`} csv={`${DETAIL}/csv?year=${year}&period=${period}`} snapshot={snapshot} submitted={submitted} formYear={formYear} next={href(6)} />
          )}
          {current.key === "abschliessen" && prep.months.length === 0 && <p>Dieser Zeitraum liegt vor dem Beginn deiner Buchhaltung. Hier gibt es nichts abzuschließen.</p>}
          {current.key === "abschliessen" && prep.months.length > 0 && (
            <ClosePeriodsPanel
              key={`${year}-${period}`}
              months={prep.months.map((m) => ({ year: m.year, month: m.month, closed: m.status === "CLOSED" }))}
              blockText={closeBlockText(prep)}
              openHints={closeHints(prep, submitted)}
            />
          )}
          {current.key === "abschliessen" && prep.earlierOpen !== null && (
            <AllowedLink
              href={`${BASE}?year=${prep.earlierOpen.year}&period=${unit === "MONTH" ? String(prep.earlierOpen.month).padStart(2, "0") : `Q${Math.ceil(prep.earlierOpen.month / 3)}`}&schritt=6`}
              className="block text-sm font-medium text-pen hover:underline"
            >
              Zu {monthLabel(prep.earlierOpen)}
            </AllowedLink>
          )}
        </div>
      </Card>

      {oss.since !== null && (
        <Card title="Privatkunden in der EU">
          <p className="text-sm text-ink-soft">Die Steuer anderer EU-Länder gehört nicht in diese Voranmeldung. Du meldest sie mit der OSS-Meldung, einmal je Quartal.</p>
          <AllowedLink hide href="/buchhaltung/oss" className={`${buttonClass("secondary", "sm")} mt-3`}>
            Zur OSS-Meldung
          </AllowedLink>
        </Card>
      )}

      <VatElsewhereCard open={openReturns} elsewhere={elsewhere} />

      {step > 1 && (
        <AllowedLink href={href(step - 1)} className="inline-flex min-h-11 items-center text-sm font-medium text-pen hover:underline">
          ← Zurück zu „{VAT_STEPS[step - 2]?.title}“
        </AllowedLink>
      )}
    </div>
  );
}

/** Genau ein Hauptknopf: offen → erledigen, sonst weiter. */
function StepButtons({ open, action, next }: { open: boolean; action: { label: string; href: string }; next: string }) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      {open && (
        <AllowedLink hide href={action.href} className={`${buttonClass("primary")} ${BIG}`}>
          {action.label}
        </AllowedLink>
      )}
      <AllowedLink hide href={next} className={`${buttonClass(open ? "secondary" : "primary")} ${BIG}`}>
        {open ? "Trotzdem weiter" : "Weiter"}
      </AllowedLink>
    </div>
  );
}

function ReceiptsStep({ prep, next }: { prep: VatPreparation; next: string }) {
  const { unbookedDocuments: docs, blockedTasks: blocked, waitingTasks: waiting } = prep;
  const open = docs + blocked > 0;
  return (
    <>
      {(docs > 0 || (!open && waiting === 0)) && <Check count={docs} open={docs === 1 ? "Rechnung oder Beleg ist noch nicht gebucht" : "Rechnungen und Belege sind noch nicht gebucht"} done="Alle Rechnungen und Belege sind gebucht." />}
      {blocked > 0 && <Check count={blocked} open={blocked === 1 ? "Buchung braucht noch eine Angabe von dir" : "Buchungen brauchen noch eine Angabe von dir"} done="" />}
      {waiting > 0 && <p className="text-sm text-ink-muted">{waiting === 1 ? "1 Buchung läuft" : `${waiting} Buchungen laufen`} gerade automatisch. Lade die Seite in ein paar Minuten neu.</p>}
      {docs > 0 && blocked > 0 && (
        <AllowedLink href="/buchhaltung/klaeren" className="block text-sm font-medium text-pen hover:underline">
          Buchungen klären
        </AllowedLink>
      )}
      <StepButtons open={open} action={docs > 0 ? { label: "Belege buchen", href: "/eingang" } : { label: "Buchungen klären", href: "/buchhaltung/klaeren" }} next={next} />
    </>
  );
}

function ReportWarnings({ report, detail }: { report: VatReturnReport; detail: string }) {
  const notices = report.notices.filter((n) => n.code !== "PERIOD_NOT_ENDED");
  return (
    <>
      {report.header.partialWarning !== null && (
        <p role="alert" className="rounded-md border border-stamp px-3 py-2 text-sm font-semibold text-stamp">
          {report.header.partialWarning}
          <span className="block font-normal">Deine Buchhaltung hat erst im Lauf des Jahres begonnen, oder ihre Vollständigkeit ist nicht bestätigt.</span>
        </p>
      )}
      {!report.complete && (
        <p role="alert" className="rounded-md border border-stamp px-3 py-2 text-sm text-stamp">
          Einige Buchungen passen nicht zum Formular. Bitte zuerst klären, die Zahlen stimmen so nicht.{" "}
          <AllowedLink href={detail} className="font-medium underline">
            Anzeigen
          </AllowedLink>
        </p>
      )}
      {notices.length > 0 && (
        <details className="text-sm">
          <summary className="min-h-8 cursor-pointer py-1 font-medium text-pen">
            {notices.length} {notices.length === 1 ? "Hinweis" : "Hinweise"} zu den Zahlen
          </summary>
          <ul className="space-y-1 pt-1">
            {notices.map((n, i) => (
              <li key={`${n.code}-${i}`} className="rounded bg-well px-3 py-1.5" data-notice={n.code}>
                {n.invoiceNumber !== undefined ? `Rechnung ${n.invoiceNumber}: ` : ""}
                {n.text}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function NumbersStep({ report, detail, next }: { report: VatReturnReport; detail: string; next: string }) {
  const s = vatSummary(report);
  return (
    <>
      {s === null ? (
        <p className="text-sm">Für {report.formYear} liegt noch kein amtliches Formular vor. Die Werte je Kennzahl stehen in der ausführlichen Ansicht.</p>
      ) : (
        <>
          <div>
            <p className="text-sm text-ink-muted">{s.totalCents < 0 ? "Du bekommst voraussichtlich zurück" : "Du zahlst voraussichtlich"}</p>
            <p className="tabular text-3xl font-bold" data-vat-total={s.totalCents}>
              {formatCents(Math.abs(s.totalCents))}
            </p>
          </div>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-sm">
            {s.rows.map((r) => (
              <div key={r.key} className="contents">
                <dt>{r.label}</dt>
                <dd className="tabular text-right">{formatCents(r.cents)}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      <ReportWarnings report={report} detail={detail} />
      <AllowedLink hide href={next} className={`${buttonClass("primary")} ${BIG}`}>
        {report.header.partialWarning === null && report.complete ? "Zahlen stimmen, weiter" : "Weiter"}
      </AllowedLink>
      <p className="text-sm">
        <AllowedLink href={detail} className="font-medium text-pen hover:underline">
          Ausführliche Ansicht mit allen Zeilen
        </AllowedLink>
      </p>
      <p className="text-xs text-ink-muted">{report.header.disclaimer}</p>
    </>
  );
}

function SubmitStep({ report, detail, csv, snapshot, submitted, formYear, next }: { report: VatReturnReport; detail: string; csv: string; snapshot: SnapshotPanelData; submitted: boolean; formYear: number | null; next: string }) {
  const lines = vatEntryLines(report);
  const reason: SnapshotBlockReason | null = report.notices.some((n) => n.code === "PERIOD_NOT_ENDED") ? "PERIOD_NOT_ENDED" : report.complete ? null : "CLARIFY";
  return (
    <>
      <p className="rounded-md bg-well px-3 py-2 text-sm">
        <strong>Dieses Programm sendet nichts an das Finanzamt.</strong> Trage die Werte in „Mein ELSTER“ bei der Umsatzsteuer-Voranmeldung ein oder gib sie deiner Steuerkanzlei.
      </p>
      {lines.length > 0 && (
        <ul className="divide-y divide-rule text-sm" aria-label="Werte für ELSTER">
          {lines.map((l) => (
            <li key={l.line} className="flex items-start gap-3 py-2" data-line={l.line}>
              <span className="tabular w-14 shrink-0 font-semibold">{l.kz === null ? "" : `Kz ${l.kz}`}</span>
              <span className="min-w-0 flex-1 text-ink-soft">
                {entryLabel(l)}
                {l.taxKz !== null && l.taxCents !== null && <span className="block">Steuer: Kz {l.taxKz}</span>}
              </span>
              <span className="tabular shrink-0 text-right">
                {l.baseEuro !== null && <span className="block font-medium">{euroWhole(l.baseEuro)}</span>}
                {l.taxCents !== null && <span className={l.baseEuro !== null ? "block text-ink-muted" : "block font-medium"}>{l.baseEuro !== null && l.taxKz === null ? "Steuer " : ""}{formatCents(l.taxCents)}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      <ReportWarnings report={report} detail={detail} />
      <p className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
        <a href={csv} className="font-medium text-pen hover:underline">
          Als CSV-Datei herunterladen
        </a>
        <AllowedLink href={detail} className="font-medium text-pen hover:underline">
          Ausführliche Ansicht
        </AllowedLink>
      </p>
      <SnapshotPanel
        kind="USTVA"
        year={report.year}
        period={report.period}
        formYear={formYear}
        valuesSha256={report.valuesSha256}
        blockText={blockTextFor(reason)}
        enabled
        correctionNeeded={snapshot.deviation?.correctionNeeded ?? false}
        snapshots={snapshot.snapshots}
      >
        {snapshot.deviation !== null && <DeviationTable deviation={snapshot.deviation} />}
      </SnapshotPanel>
      <AllowedLink hide href={next} className={`${buttonClass("secondary")} ${BIG}`}>
        {submitted ? "Weiter" : "Später abgeben, weiter"}
      </AllowedLink>
    </>
  );
}

function closeBlockText(p: VatPreparation): string | null {
  if (!p.ended) return "Der Zeitraum läuft noch. Abschließen geht erst danach.";
  if (p.earlierOpen !== null) return `Monate werden der Reihe nach abgeschlossen. Zuerst ist ${monthLabel(p.earlierOpen)} dran.`;
  const tasks = p.waitingTasks + p.blockedTasks;
  if (tasks > 0) return tasks === 1 ? "Eine Buchung ist noch offen (Schritt 1)." : `${tasks} Buchungen sind noch offen (Schritt 1).`;
  return null;
}

function closeHints(p: VatPreparation, submitted: boolean): string[] {
  const n = (count: number, one: string, many: string): string[] => (count > 0 ? [`${count} ${count === 1 ? one : many}`] : []);
  return [
    ...n(p.unbookedDocuments, "Beleg ist nicht gebucht", "Belege sind nicht gebucht"),
    ...n(p.openBankTransactions, "Zahlung ist nicht zugeordnet", "Zahlungen sind nicht zugeordnet"),
    ...n(p.missingReceipts, "Beleg fehlt", "Belege fehlen"),
    ...(submitted ? [] : ["Die Voranmeldung ist noch nicht als übermittelt markiert"]),
  ];
}
