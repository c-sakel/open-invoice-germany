"use client";

import { AllowedLink } from "@/components/auth/AllowedLink";
import { useRouter } from "next/navigation";
import { creditShopRefundAction, dismissShopOrderAction, dismissShopRefundAction, draftShopOrderAction, retryShopOrderAction } from "@/app/actions/shop";
import { useMayEdit } from "@/components/auth/RoleProvider";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button, buttonClass } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";
import type { ShopOrderItem, ShopProblem } from "@/domain/shop/read";
import { formatCents } from "@/lib/money";
import { shopDay } from "./shop-ui";

const WAITS = ["REVIEW", "FAILED"];

function Why({ problem }: { problem: ShopProblem | null }) {
  if (!problem) return null;
  return (
    <p className="text-sm text-ink [overflow-wrap:anywhere] whitespace-pre-line">
      {problem.text}
      {problem.link ? (
        <>
          {" "}
          <AllowedLink href={problem.link.href} className="font-medium text-pen hover:underline">
            {problem.link.label}
          </AllowedLink>
        </>
      ) : null}
    </p>
  );
}

/** Eine Bestellung, die auf den Nutzer wartet: was los ist und was er tun kann. */
export function ShopReview({ order }: { order: ShopOrderItem }) {
  const mayEdit = useMayEdit();
  const router = useRouter();
  const { run, pending, note } = useAction();
  const waits = WAITS.includes(order.state);
  const booked = order.invoice !== null || order.income !== null;
  const document = order.invoice ? { href: `/rechnungen/${order.invoice.id}`, label: "Rechnung öffnen" } : order.income ? { href: `/einnahmen/${order.income.id}`, label: "Einnahme öffnen" } : null;
  return (
    <li className="card space-y-3 p-4 sm:p-5">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 font-semibold text-ink [overflow-wrap:anywhere]">
          Bestellung {order.number}
          {order.buyerName ? <span className="font-normal text-ink-soft"> · {order.buyerName}</span> : null}
          <span className="block text-sm font-normal text-ink-muted">{shopDay(order.orderedAt)}</span>
        </p>
        <span className="tabular shrink-0 font-semibold">{formatCents(order.grossCents, order.currency)}</span>
      </div>
      {waits ? <Why problem={order.problem} /> : null}
      {mayEdit ? (
        <div className="flex flex-wrap gap-2">
          {order.canDraft ? (
            <Button
              variant="tonal"
              size="sm"
              disabled={pending}
              onClick={() =>
                run(
                  () => draftShopOrderAction(order.id),
                  (res) => {
                    if (res.ok && res.href) router.push(res.href);
                  },
                )
              }
            >
              Als Entwurf anlegen
            </Button>
          ) : null}
          {order.canRetry ? (
            <Button variant="secondary" size="sm" disabled={pending} onClick={() => run(() => retryShopOrderAction(order.id))}>
              Noch einmal versuchen
            </Button>
          ) : null}
          {document ? (
            <AllowedLink href={document.href} className={buttonClass("secondary", "sm")}>
              {document.label}
            </AllowedLink>
          ) : null}
          {waits ? (
            <Button variant="quiet" size="sm" disabled={pending} onClick={() => run(() => dismissShopOrderAction(order.id))}>
              {booked ? "Gesehen, passt so" : "Ich kümmere mich selbst"}
            </Button>
          ) : null}
        </div>
      ) : null}
      {order.refunds
        .filter((r) => WAITS.includes(r.state))
        .map((r) => (
          <div key={r.id} className="space-y-2 rounded-[var(--radius-control)] bg-well p-3">
            <p className="text-sm font-medium text-ink">
              Erstattung vom {shopDay(r.refundedAt)}
              {r.grossCents > 0 ? ` über ${formatCents(r.grossCents, order.currency)}` : ""}
            </p>
            <Why problem={r.problem} />
            {mayEdit ? (
              <div className="flex flex-wrap gap-2">
                {r.canCredit ? (
                  <Button variant="tonal" size="sm" disabled={pending} onClick={() => run(() => creditShopRefundAction(r.id))}>
                    Gutschrift schreiben
                  </Button>
                ) : null}
                <Button variant="quiet" size="sm" disabled={pending} onClick={() => run(() => dismissShopRefundAction(r.id))}>
                  Ich kümmere mich selbst
                </Button>
              </div>
            ) : null}
          </div>
        ))}
      <ActionNote note={note} />
    </li>
  );
}
