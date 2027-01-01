"use client";

/** Fahrten und Reisen eines Jahres: oben eintragen, darunter je Monat die Liste mit einem Knopf zum Buchen. */
import Link from "next/link";
import { useRef, useState } from "react";
import { bookTravelAction, deleteTravelAction, releaseTravelAction } from "@/app/actions/travel";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useAction } from "@/components/ui/use-action";
import { germanDay } from "@/domain/travel/calc";
import { mealsOf, travelPeriod, travelSteps, travelTitle } from "@/domain/travel/describe";
import type { ProjectOption } from "@/domain/project/label";
import type { TravelListRow } from "@/domain/travel/entries";
import { formatCents } from "@/lib/money";
import { fieldCls, Labeled } from "./fields";
import { centsInput, TravelForm, type TravelDraft } from "./TravelForm";
import { EmptyState } from "@/components/ui/EmptyState";

const monthName = (key: string): string => new Intl.DateTimeFormat("de-DE", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${key}-15T00:00:00.000Z`));

function draftOf(r: TravelListRow): TravelDraft {
  return {
    kind: r.kind === "TRIP" ? "TRIP" : "DRIVE", id: r.id, day: r.day, startTime: r.startTime ?? "08:00", endDay: r.endDay, endTime: r.endTime ?? "18:00",
    fromPlace: r.fromPlace ?? "", toPlace: r.toPlace, purpose: r.purpose, customerId: r.customerId, projectId: r.projectId ?? "", km: r.km === null ? "" : String(r.km), roundTrip: r.roundTrip,
    vehicle: r.vehicle === "OTHER" ? "OTHER" : "CAR", abroad: r.country !== null, country: r.country ?? "",
    fullDay: r.country === null ? "" : centsInput(r.fullDayCents), partialDay: r.country === null ? "" : centsInput(r.partialDayCents), meals: mealsOf(r),
  };
}

export function TravelBoard({ rows, last, hints, today, home, projects, projectId }: { rows: TravelListRow[]; last: TravelListRow | null; hints: string[]; today: string; home: string; projects: readonly ProjectOption[]; /** Von der Projektseite: gleich eine Fahrt für dieses Projekt eintragen. */ projectId?: string }) {
  const [toDelete, setToDelete] = useState<TravelListRow | null>(null);
  /** Monat, der abgeschlossen ist: dort nach dem Buchungstag fragen. */
  const [closed, setClosed] = useState<{ month: string; day: string } | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const dialog = useRef<ConfirmDialogHandle>(null);
  const { run, pending, note, setNote } = useAction();

  const project = projects.find((p) => p.id === projectId && p.status !== "DONE");
  const blank: TravelDraft = {
    kind: "DRIVE", day: today, startTime: "08:00", endDay: today, endTime: "18:00", fromPlace: last?.fromPlace ?? home, toPlace: "", purpose: "", customerId: project?.customerId ?? null, projectId: project?.id ?? "", km: "",
    roundTrip: true, vehicle: last?.vehicle === "OTHER" ? "OTHER" : "CAR", abroad: false, country: "", fullDay: "", partialDay: "", meals: {},
  };
  const [draft, setDraft] = useState<{ key: number; value: TravelDraft } | null>(() => (project ? { key: 1, value: blank } : null));
  function open(value: TravelDraft) {
    setNote(null);
    setDraft((d) => ({ key: (d?.key ?? 0) + 1, value }));
    requestAnimationFrame(() => formRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }

  const months = [...new Set(rows.map((r) => r.endDay.slice(0, 7)))].sort().reverse();

  function book(month: string, ids: string[], bookingDate?: string) {
    run(
      () => bookTravelAction(ids, bookingDate),
      (res) => {
        if (res.periodClosed) {
          setClosed({ month, day: today });
          return null;
        }
        if (!res.ok) return;
        setClosed(null);
        return { ok: true, text: `${res.message ?? "Gebucht."} Der Eigenbeleg liegt bei deinen Belegen.`, link: { href: `/eingang/${res.receiptId}`, label: "Beleg ansehen" } };
      },
    );
  }

  return (
    <div className="space-y-5">
      <div ref={formRef} className="scroll-mt-20 space-y-3">
        {draft ? (
          <TravelForm key={draft.key} initial={draft.value} projects={projects} run={run} pending={pending} onClose={() => setDraft(null)} />
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <Button variant="primary" className="min-h-14 text-base sm:px-8" onClick={() => open(blank)}>
              Fahrt eintragen
            </Button>
            <Button variant="secondary" className="min-h-14 text-base sm:px-8" onClick={() => open({ ...blank, kind: "TRIP" })}>
              Reise eintragen
            </Button>
            {last && (
              <Button variant="secondary" className="col-span-2 min-h-14 flex-col gap-0! sm:px-6" onClick={() => open({ ...draftOf(last), id: undefined, day: today, endDay: today, ...(projects.some((p) => p.id === last.projectId && p.status === "ACTIVE") ? {} : { projectId: "" }) })}>
                <span className="text-base">Letzte Fahrt wiederholen</span>
                <span className="max-w-full truncate text-xs font-normal text-ink-muted">{travelTitle(last)}</span>
              </Button>
            )}
          </div>
        )}
        <ActionNote note={note} />
      </div>

      {months.length === 0 && <EmptyState text="Noch nichts eingetragen." />}

      {months.map((month) => {
        const list = rows.filter((r) => r.endDay.startsWith(month));
        const ready = list.filter((r) => r.state === "OPEN" && r.endDay <= today);
        const total = ready.reduce((s, r) => s + r.amountCents, 0);
        const reversed = [...new Set(list.filter((r) => r.state === "REVERSED").map((r) => r.receiptId!))];
        return (
          <Card key={month} title={monthName(month)}>
            <ul className="divide-y divide-rule text-sm">
              {list.map((r) => (
                <li key={r.id} className="py-3 first:pt-0">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="break-words font-medium text-ink">{travelTitle(r)}</p>
                      <p className="break-words text-ink-soft">
                        {r.purpose}
                        {r.customerName && ` · ${r.customerName}`}
                        {r.projectId && (
                          <>
                            {" · "}
                            <Link href={`/projekte/${r.projectId}`} className="text-pen hover:underline">
                              {r.projectName}
                            </Link>
                          </>
                        )}
                      </p>
                      <p className="text-xs text-ink-muted">{travelPeriod(r)}</p>
                      <p className="text-xs text-ink-muted">{travelSteps(r).join(" + ").replace(/ \+ −/g, " −")}</p>
                    </div>
                    <span className="shrink-0 font-semibold text-ink tabular-nums">{formatCents(r.amountCents)}</span>
                  </div>
                  {hints.includes(r.id) && (
                    <p className="mt-2 rounded-md bg-well p-2 text-xs text-ink">
                      Du bist seit mehr als drei Monaten immer wieder hier. Am selben Einsatzort gibt es danach keine Verpflegungspauschale mehr, erst nach vier Wochen Pause wieder. Bitte prüfen.
                    </p>
                  )}
                  {r.state === "OPEN" ? (
                    <div className="mt-1 -ml-2.5 flex items-center gap-1">
                      {!r.continuesBefore && !r.continuesAfter && (
                        <Button variant="quiet" size="sm" className="min-h-9" onClick={() => open(draftOf(r))}>
                          Ändern
                        </Button>
                      )}
                      <Button
                        variant="danger-quiet"
                        size="sm"
                        className="min-h-9"
                        onClick={() => {
                          setToDelete(r);
                          dialog.current?.open();
                        }}
                      >
                        Löschen
                      </Button>
                      {r.endDay > today && <span className="text-xs text-ink-muted">Buchen ab {germanDay(r.endDay)}</span>}
                    </div>
                  ) : (
                    <p className="mt-1 text-xs text-ink-muted">
                      {r.state === "BOOKED" ? "✓ Gebucht" : "Buchung storniert"} ·{" "}
                      <Link href={`/eingang/${r.receiptId}`} className="font-medium text-pen hover:underline">
                        Beleg ansehen
                      </Link>
                    </p>
                  )}
                </li>
              ))}
            </ul>
            {closed?.month === month && (
              <div role="alert" className="mt-3 space-y-2 rounded-md bg-well p-3">
                <p className="text-sm text-ink">Dieser Monat ist schon abgeschlossen. An welchem Tag soll gebucht werden?</p>
                <Labeled label="Buchungstag" className="max-w-60">
                  <input type="date" className={fieldCls} value={closed.day} onChange={(e) => setClosed({ month, day: e.target.value })} />
                </Labeled>
              </div>
            )}
            {ready.length > 0 && (
              <Button
                variant="primary"
                className="mt-3 min-h-12 w-full text-base sm:w-auto sm:px-8"
                disabled={pending}
                onClick={() => book(month, ready.map((r) => r.id), closed?.month === month ? closed.day : undefined)}
              >
                {ready.length === 1 ? "1 Eintrag" : `${ready.length} Einträge`} buchen: {formatCents(total)}
              </Button>
            )}
            {reversed.map((receiptId) => (
              <Button key={receiptId} variant="secondary" className="mt-3 min-h-11 w-full sm:w-auto" disabled={pending} onClick={() => run(() => releaseTravelAction(receiptId))}>
                Stornierte Einträge wieder freigeben
              </Button>
            ))}
          </Card>
        );
      })}

      <ConfirmDialog
        ref={dialog}
        message={toDelete ? `„${travelTitle(toDelete)}“ am ${germanDay(toDelete.day)} löschen?` : ""}
        confirmLabel="Löschen"
        tone="danger"
        onConfirm={() => {
          if (toDelete) run(() => deleteTravelAction(toDelete.id));
        }}
      />
    </div>
  );
}
