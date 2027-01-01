"use client";

/** Checkliste zum Jahreswechsel: geprueft aus den Daten oder von Hand abgehakt, je Punkt ein Knopf zur passenden Seite. */
import { CreateYearButton } from "@/components/accounting/CreateYearButton";
import { AllowedLink } from "@/components/auth/AllowedLink";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { setYearEndCheckAction } from "@/app/actions/year-end";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button, buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { useAction } from "@/components/ui/use-action";
import type { YearEndChecklist, YearEndItem } from "@/domain/year-end/checklist";
import { formatIsoDayDe } from "@/lib/iso-day";
import { YEAR_END_SECTIONS, yearEndText } from "./year-end-text";

const MARK = {
  DONE: { sign: "✓", label: "Erledigt", cls: "bg-ledger-tint/12 text-ledger" },
  OPEN: { sign: "", label: "Offen", cls: "ring-1 ring-inset ring-rule-strong" },
  LATER: { sign: "…", label: "Kommt noch", cls: "bg-well text-ink-muted" },
} as const;

export function YearEndList({ list }: { list: YearEndChecklist }) {
  const { run, pending, note } = useAction();
  const check = (item: YearEndItem, done: boolean) => run(() => setYearEndCheckAction(list.year, item.key, done));
  return (
    <div className="space-y-5">
      <ActionNote note={note} />
      {YEAR_END_SECTIONS.map((section) => {
        const items = list.items.filter((i) => section.keys.includes(i.key));
        if (items.length === 0) return null;
        return (
          <Card key={section.title} title={section.title}>
            <ul className="divide-y divide-rule text-sm">
              {items.map((item) => {
                const t = yearEndText(item, list.year, list.accounting);
                const mark = MARK[item.state];
                return (
                  <li key={item.key} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0" data-testid={`punkt-${item.key}`} data-state={item.state}>
                    <span role="img" aria-label={mark.label} className={`flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${mark.cls}`}>
                      {mark.sign}
                    </span>
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="pt-0.5">
                        <p className={`font-medium [overflow-wrap:anywhere] ${item.state === "DONE" ? "text-ink-soft" : "text-ink"}`}>{t.title}</p>
                        {item.checkedOn === null ? <p className="text-ink-soft">{t.text}</p> : <p className="text-ink-muted">Von dir abgehakt am {formatIsoDayDe(item.checkedOn)}.</p>}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {t.createYear !== undefined ? (
                          <CreateYearButton year={t.createYear} variant="secondary" />
                        ) : (
                          <AllowedLink hide href={t.href} className={`${buttonClass(item.state === "OPEN" ? "secondary" : "quiet", "sm")} min-h-11 ${item.state === "OPEN" ? "" : "-ml-2.5"}`}>
                            {t.button}
                          </AllowedLink>
                        )}
                        <IfAllowed>
                          {item.checkedOn !== null ? (
                            <Button variant="quiet" size="sm" className="min-h-11" disabled={pending} onClick={() => check(item, false)}>
                              Rückgängig
                            </Button>
                          ) : (
                            item.state === "OPEN" && (
                              <Button variant="quiet" size="sm" className="min-h-11" disabled={pending} onClick={() => check(item, true)} aria-label={`${t.title}: abhaken`}>
                                {item.manual ? "Abhaken" : "Trotzdem abhaken"}
                              </Button>
                            )
                          )}
                        </IfAllowed>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>
        );
      })}
    </div>
  );
}
