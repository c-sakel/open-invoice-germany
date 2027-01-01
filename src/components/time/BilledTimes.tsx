"use client";

/** Zeiten auf Rechnungen, je Rechnung eine Zeile: Entwurf verwerfen, nach einem Storno wieder freigeben. */
import Link from "next/link";
import { discardTimeDraftAction, releaseTimesAction } from "@/app/actions/time";
import { useGrant, useMayEdit } from "@/components/auth/RoleProvider";
import { Button, buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { durationLabel } from "@/domain/time/calc";
import type { TimeRow } from "@/domain/time/entries";
import { canAccess } from "@/lib/auth/access-routes";
import { formatCents } from "@/lib/money";
import { useTimes } from "./TimesProvider";

export function BilledTimes({ rows, limitReached }: { rows: TimeRow[]; limitReached: boolean }) {
  const { run, pending, ask } = useTimes();
  const mayEdit = useMayEdit("PROJEKTE", "RECHNUNGEN");
  const mayOpen = canAccess(useGrant(), "/rechnungen");
  const groups = new Map<string, TimeRow[]>();
  for (const r of rows) if (r.invoiceId !== null) groups.set(r.invoiceId, [...(groups.get(r.invoiceId) ?? []), r]);
  if (groups.size === 0) return null;
  return (
    <Card title="Auf Rechnungen">
      <ul className="divide-y divide-rule text-sm">
        {[...groups].map(([id, list]) => {
          const first = list[0]!;
          return (
            <li key={id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 first:pt-0 last:pb-0">
              <div className="min-w-0 flex-1 basis-52">
                {mayOpen ? (
                  <Link href={`/rechnungen/${id}`} className="font-medium text-pen hover:underline">
                    {first.invoiceNumber ?? "Entwurf"}
                  </Link>
                ) : (
                  <span className="font-medium text-ink">{first.invoiceNumber ?? "Entwurf"}</span>
                )}
                <p className="break-words text-ink-soft">
                  {first.customerName} · {durationLabel(list.reduce((s, r) => s + r.minutes, 0))}
                  {first.state === "CANCELLED" && <span className="font-medium text-stamp"> · storniert</span>}
                </p>
              </div>
              <span className="text-ink tabular-nums">{formatCents(list.reduce((s, r) => s + r.amountCents, 0))}</span>
              <span className="flex flex-wrap gap-1 max-sm:-ml-3 max-sm:w-full">
                <a href={`/zeiten/nachweis?rechnung=${id}`} className={buttonClass("quiet", "sm")}>
                  Nachweis (PDF)
                </a>
                {mayEdit && first.state === "DRAFT" && (
                  <Button variant="danger-quiet" size="sm" onClick={() => ask("Den ganzen Entwurf löschen, auch Positionen, die du selbst ergänzt hast? Die Zeiten sind danach wieder offen.", "Entwurf verwerfen", () => run(() => discardTimeDraftAction(id)))}>
                    Entwurf verwerfen
                  </Button>
                )}
                {mayEdit && first.state === "CANCELLED" && (
                  <Button variant="secondary" size="sm" disabled={pending} onClick={() => run(() => releaseTimesAction(id))}>
                    Zeiten wieder freigeben
                  </Button>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {limitReached && <p className="mt-3 text-xs text-ink-muted">Hier stehen nur die neuesten Einträge.</p>}
    </Card>
  );
}
