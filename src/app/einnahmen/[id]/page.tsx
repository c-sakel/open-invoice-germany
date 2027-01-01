import { AllowedLink } from "@/components/auth/AllowedLink";
import { IfAllowed, IfReadOnly } from "@/components/auth/RoleProvider";
import Link from "next/link";
import { notFound } from "next/navigation";
import { pageRights, withoutInternal } from "@/lib/auth/viewer-access";
import { PageHeader } from "@/components/PageHeader";
import { CostCenterPicker } from "@/components/cost-center/CostCenterPicker";
import { StatusBadge } from "@/components/StatusBadge";
import { IncomeForm } from "@/components/income/IncomeForm";
import { IncomePayments } from "@/components/income/IncomePayments";
import { ReopenIncome, RestoreIncome } from "@/components/income/IncomeActions";
import { loadIncomeFormBase } from "@/components/income/income-form-core";
import { defaultScheme, incomeTitle, STATE_BADGE } from "@/components/income/income-ui";
import { IncomingDocument } from "@/components/incoming/IncomingDocument";
import { IncomingInvoiceView } from "@/components/incoming/IncomingInvoiceView";
import { Card } from "@/components/ui/Card";
import { buttonClass } from "@/components/ui/Button";
import { ArchiveTamperedError, NotFoundError } from "@/domain/errors";
import { INCOME_HINT_TEXT } from "@/domain/income/extract";
import { bankHitsForIncome, getIncome, incomeConflicts, nextIncomeDraft, type IncomeDetail } from "@/domain/income/read";
import { incomeXmlView, matchCustomer } from "@/domain/income/receive";
import { countsAsRevenue, INCOME_KIND_LABEL, INCOME_SCHEME_LABEL, isIncomeKind, schemeHasTax, type IncomeTaxScheme } from "@/domain/income/types";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { countryNameDe } from "@/lib/countries";
import { formatCents } from "@/lib/money";
import { getActiveOrg } from "@/lib/org";
import { formatTaxRate } from "@/lib/tax-rate";

export const dynamic = "force-dynamic";

const iso = (d: Date | null): string => (d ? berlinDateKey(d) : "");
const day = (d: Date | null): string | null => (d ? iso(d).split("-").reverse().join(".") : null);
const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

/** Die Datei neben dem Formular; ist sie veraendert, wird nichts angezeigt. */
async function documentOf(orgId: string, i: IncomeDetail) {
  if (i.originalSha256 === null) return null;
  const mime = i.originalMime ?? "application/octet-stream";
  let reading;
  if (mime === "application/xml") {
    try {
      const view = await incomeXmlView(orgId, i.id);
      if (view) reading = <IncomingInvoiceView view={view} notices={false} sellerTitle="Rechnungssteller" />;
    } catch (e) {
      if (!(e instanceof ArchiveTamperedError)) throw e;
      return (
        <p role="alert" className="rounded-md bg-stamp-tint/12 px-3 py-2 text-sm text-stamp">
          Die gespeicherte Datei stimmt nicht mit ihrer Prüfsumme überein. Sie wird nicht angezeigt.
        </p>
      );
    }
  }
  return <IncomingDocument id={i.id} base={`/api/incomes/${encodeURIComponent(i.id)}`} fileName={i.originalFileName ?? "Rechnung"} mime={mime} size={i.originalSize ?? 0} reading={reading} />;
}

function Facts({ income }: { income: IncomeDetail }) {
  const scheme = income.taxScheme as IncomeTaxScheme | null;
  const taxed = scheme !== null && schemeHasTax(scheme);
  const facts: [string, React.ReactNode][] = [
    ["Art", isIncomeKind(income.kind) ? INCOME_KIND_LABEL[income.kind] : income.kind],
    ["Kunde", income.customer ? <AllowedLink href={`/kunden/${income.customer.id}`} className="text-pen hover:underline">{income.customer.name}</AllowedLink> : income.buyerName],
    ["Datum", day(income.issueDate)],
    ["Geliefert oder geleistet", income.deliveryDate ? [day(income.deliveryDate), day(income.deliveryEnd)].filter(Boolean).join(" bis ") : null],
    ["Zahlbar bis", day(income.dueDate)],
    ["Umsatzsteuer", scheme === null ? null : income.ossKind !== null ? "Steuer des Käuferlands (One-Stop-Shop)" : INCOME_SCHEME_LABEL[scheme]],
    ["Land des Käufers", income.buyerCountry === null ? null : countryNameDe(income.buyerCountry)],
    ["USt-IdNr. des Kunden", income.buyerVatId],
    ["Wofür", income.description],
    ["Korrigiert", income.corrects ? <Link href={`/einnahmen/${income.corrects.id}`} className="text-pen hover:underline">Rechnung {income.corrects.number ?? "ohne Nummer"}</Link> : null],
    ["Notiz für dich", income.note],
  ];
  return (
    <Card title="Angaben">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
        {facts.map(([label, value]) =>
          value ? (
            <div key={label} className="min-w-0">
              <dt className="text-xs text-ink-muted">{label}</dt>
              <dd className="[overflow-wrap:anywhere] text-ink">{value}</dd>
            </div>
          ) : null,
        )}
      </dl>
      <div className="tabular mt-4 space-y-1 border-t border-rule pt-3 text-sm">
        {taxed
          ? income.lines.map((l, i) => (
              <p key={i} className="flex justify-between gap-3 text-ink-soft">
                <span>
                  Netto {formatCents(l.netCents)} plus {formatTaxRate(l.taxRate)} %
                </span>
                <span>{formatCents(l.taxCents)}</span>
              </p>
            ))
          : null}
        <p className="flex justify-between gap-3 font-semibold text-ink">
          <span>{taxed ? "Brutto" : "Betrag"}</span>
          <span>{formatCents(income.kind === "CREDIT_NOTE" ? -income.grossCents : income.grossCents)}</span>
        </p>
        {income.openCents > 0 && income.openCents !== income.grossCents ? (
          <p className="flex justify-between gap-3 text-ink">
            <span>Noch offen</span>
            <span>{formatCents(income.openCents)}</span>
          </p>
        ) : null}
      </div>
    </Card>
  );
}

function PostingNote({ income, accounting }: { income: IncomeDetail; accounting: boolean }) {
  if (!accounting) return null;
  const p = income.posting;
  if (p?.status === "BLOCKED") {
    return (
      <p role="alert" className="rounded-md bg-seal-tint/12 px-3 py-2 text-sm text-ink">
        Diese Einnahme ließ sich nicht automatisch buchen.{" "}
        <Link href="/buchhaltung/klaeren" className="font-medium text-pen hover:underline">
          Buchungen klären
        </Link>
      </p>
    );
  }
  if (p?.journalEntryId) return <p className="text-sm text-ink-muted">In der Buchhaltung gebucht. <Link href="/buchhaltung/journal" className="font-medium text-pen hover:underline">Zum Journal</Link></p>;
  return null;
}

export default async function EinnahmePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const org = await getActiveOrg();
  let income: IncomeDetail;
  try {
    income = withoutInternal(await pageRights(), await getIncome(org.id, id), "note");
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const doneId = one(sp.fertig);
  const [base, file, next, done] = await Promise.all([
    loadIncomeFormBase(org, income.costCenterId),
    documentOf(org.id, income),
    nextIncomeDraft(org.id, income.id),
    doneId ? getIncome(org.id, doneId).catch(() => null) : null,
  ]);
  const header = (
    <PageHeader title={incomeTitle(income)} subtitle={<StatusBadge status={STATE_BADGE[income.state]} />} backHref="/einnahmen" backLabel="Einnahmen" />
  );
  const doneNote = done && done.status === "CONFIRMED" ? (
    <p role="status" className="rounded-md bg-pen-wash p-3 text-sm text-ink">
      {base.accounting ? "Gebucht" : "Übernommen"}: {incomeTitle(done)}.{" "}
      <Link href={`/einnahmen/${done.id}`} className="font-medium text-pen hover:underline">
        Ansehen
      </Link>
    </p>
  ) : null;

  let main: React.ReactNode;
  if (income.status === "DRAFT") {
    const kind = isIncomeKind(income.kind) ? income.kind : "OTHER";
    const s = income.suggestion;
    // Der Kunde kann seit dem Hochladen angelegt worden sein (z. B. bei der Rechnung davor).
    const matchedId = income.customerId === null && s ? await matchCustomer(org.id, s.buyer) : null;
    const [conflicts, matched] = await Promise.all([
      incomeConflicts(org.id, income.id),
      matchedId === null ? null : dbInternal.customer.findFirst({ where: { id: matchedId, orgId: org.id }, select: { id: true, name: true } }),
    ]);
    main = (
      <>
        <IfAllowed>
          {next.remaining > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] bg-pen-wash px-4 py-2 text-sm">
              <span className="font-medium text-ink">{next.remaining === 1 ? "Danach noch 1 Einnahme zu prüfen" : `Danach noch ${next.remaining} Einnahmen zu prüfen`}</span>
              <Link href={`/einnahmen/${next.id}`} className={`${buttonClass("secondary")} min-h-11`}>
                Überspringen
              </Link>
            </div>
          ) : null}
        </IfAllowed>
        {s && s.hints.length > 0 ? (
          <ul className="space-y-2 text-sm">
            {s.hints.map((h) => (
              <li key={h} className="rounded-md bg-seal-tint/12 px-3 py-2 text-ink">
                {INCOME_HINT_TEXT[h]}{" "}
                {h === "OWN_IS_BUYER" ? (
                  <Link href="/eingang" className="font-medium text-pen hover:underline">
                    Zu den Belegen
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        <IfReadOnly>
          <p className="rounded-md bg-well p-3 text-sm text-ink-soft">Diese Einnahme ist noch ein Entwurf und zählt noch nicht mit.</p>
          <Facts income={income} />
        </IfReadOnly>
        <IfAllowed>
          <IncomeForm
            key={`${income.id}|${one(sp.gelesen) ?? ""}`}
            id={income.id}
            initial={{
              kind, number: income.number ?? "", issueDate: iso(income.issueDate), deliveryDate: iso(income.deliveryDate), deliveryEnd: iso(income.deliveryEnd), dueDate: iso(income.dueDate),
              customerId: income.customerId ?? matched?.id ?? null, customerName: income.customer?.name ?? matched?.name ?? null, buyerName: income.buyerName ?? "", buyerVatId: income.buyerVatId ?? "", buyerCountry: income.buyerCountry, ossKind: income.ossKind === "GOODS" || income.ossKind === "SERVICE" ? income.ossKind : null,
              // Nicht erkannt: bei der Kleinunternehmerregelung ist der Fall klar, sonst waehlt der Bediener.
              taxScheme: (income.taxScheme as IncomeTaxScheme | null) ?? (base.smallBusiness ? defaultScheme(kind, true) : null),
              lines: income.lines, description: income.description ?? "", note: income.note ?? "", correctsId: income.correctsId, costCenterId: income.costCenterId,
            }}
            smallBusiness={base.smallBusiness}
            accounting={base.accounting}
            hasFile={income.originalSha256 !== null}
            remaining={next.remaining}
            corrections={base.corrections.filter((c) => c.id !== income.id)}
            costCenters={base.costCenters}
            newCustomer={s ? { name: s.buyer.name, addressLine1: s.buyer.street, postalCode: s.buyer.postalCode, city: s.buyer.city, countryCode: s.buyer.countryCode, email: s.buyer.email, vatId: s.buyer.vatId } : undefined}
            conflicts={conflicts}
            today={base.today}
          />
        </IfAllowed>
      </>
    );
  } else if (income.status === "DISCARDED") {
    main = (
      <>
        <p className="rounded-md bg-well p-3 text-sm text-ink-soft">Diese Einnahme ist verworfen und zählt nirgends mit. Die Datei bleibt gespeichert.</p>
        <Facts income={income} />
        <RestoreIncome id={income.id} />
      </>
    );
  } else {
    const hits = await bankHitsForIncome(org.id, income.id, income.openCents);
    const active = income.payments.some((p) => p.reversesPaymentId === null && p.reversedBy === null);
    const corrected = income.corrections.filter((c) => c.status === "CONFIRMED");
    main = (
      <>
        {one(sp.zahlung) === "offen" && income.openCents > 0 ? (
          <p role="alert" className="rounded-md bg-seal-tint/12 px-3 py-2 text-sm text-ink">
            Die Einnahme ist gespeichert, die Zahlung aber noch nicht. Trage sie unten ein.
          </p>
        ) : null}
        <PostingNote income={income} accounting={base.accounting} />
        <Facts income={income} />
        <CostCenterPicker kind="INCOME" docId={income.id} current={income.costCenterId} options={base.costCenters} />
        {income.kind !== "CREDIT_NOTE" ? (
          <IncomePayments
            id={income.id}
            openCents={income.openCents}
            today={base.today}
            skonto={countsAsRevenue(income.taxScheme)}
            payments={income.payments
              .filter((p) => p.reversesPaymentId === null)
              .map((p) => ({ id: p.id, day: day(p.paidAt) ?? "", amountCents: p.amountCents, skontoCents: p.skontoCents, method: p.method, viaBank: p.bankAssignment !== null, takenBack: p.reversedBy !== null }))}
            hits={hits.map((h) => ({ transactionId: h.transactionId, day: day(h.bookingDate) ?? "", name: h.counterpartyName, text: h.remittance.slice(0, 200), amountCents: h.amountCents, paymentCents: h.paymentCents, sure: h.sure }))}
          />
        ) : null}
        {corrected.length > 0 ? (
          <Card title="Korrekturen">
            <ul className="space-y-1 text-sm">
              {corrected.map((c) => (
                <li key={c.id} className="flex justify-between gap-3">
                  <Link href={`/einnahmen/${c.id}`} className="text-pen hover:underline">
                    {c.number ?? "ohne Nummer"}
                  </Link>
                  <span className="tabular">{formatCents(-c.grossCents)}</span>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
        <IfAllowed>
          {active || corrected.length > 0 ? (
            <p className="text-sm text-ink-muted">Etwas falsch? Nimm zuerst {active ? "die Zahlung" : "die Korrektur"} zurück. Danach kannst du die Angaben ändern.</p>
          ) : (
            <div className="flex flex-wrap items-start gap-2">
              <ReopenIncome id={income.id} accounting={base.accounting} />
              {income.openCents > 0 && countsAsRevenue(income.taxScheme) ? (
                <Link href={`/einnahmen/neu?korrektur=${income.id}`} className={buttonClass("secondary")}>
                  Korrektur erfassen
                </Link>
              ) : null}
            </div>
          )}
        </IfAllowed>
      </>
    );
  }

  return (
    <div className="space-y-4">
      {header}
      {doneNote}
      {file ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="min-w-0 lg:sticky lg:top-4 lg:h-[calc(100dvh-2rem)]">{file}</div>
          <div className="min-w-0 space-y-4">{main}</div>
        </div>
      ) : (
        <div className="max-w-3xl space-y-4">{main}</div>
      )}
    </div>
  );
}
