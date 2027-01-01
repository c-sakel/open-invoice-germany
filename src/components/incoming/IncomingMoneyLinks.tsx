import { IfAllowed } from "@/components/auth/RoleProvider";
import { AllowedLink } from "@/components/auth/AllowedLink";
import { buttonClass } from "@/components/ui/Button";
import { expenseForSource } from "@/domain/expense/suggest";
import { orderOfReceipt } from "@/domain/transfer/orders";
import { payablesById } from "@/domain/transfer/payables";
import { formatIsoDayDe } from "@/lib/iso-day";
import { formatCents } from "@/lib/money";

export async function loadMoneyLinks(orgId: string, id: string) {
  const [order, payables, expense] = await Promise.all([orderOfReceipt(orgId, id), payablesById(orgId, [id]), expenseForSource(orgId, { kind: "RECEIPT", id })]);
  return { order, payables, expense };
}

/** Steht vor GiroCode und IBAN, damit niemand denselben Beleg ein zweites Mal ueberweist. */
export function IncomingTransferNote({ links: { order, payables } }: { links: Awaited<ReturnType<typeof loadMoneyLinks>> }) {
  if (!order) return null;
  return (
    <p role="note" className="rounded-md bg-well px-3 py-2 text-sm text-ink">
      {payables.length > 0 ? "Überweisung vorbereitet" : "In einer Überweisungsdatei enthalten"}: {formatCents(order.amountCents)} zum {formatIsoDayDe(order.executionDay)}.{" "}
      <AllowedLink href={`/buchhaltung/ueberweisungen/${order.orderId}`} className="font-medium text-pen hover:underline">
        Datei ansehen
      </AllowedLink>
    </p>
  );
}

/** Wege vom Beleg zum Geld: Ueberweisung vorbereiten und "Kommt regelmäßig" (`recurring`: Beleg taugt dafuer). */
export function IncomingMoneyLinks({ id, links: { order, payables, expense }, recurring }: { id: string; links: Awaited<ReturnType<typeof loadMoneyLinks>>; recurring: boolean }) {
  const payable = payables.some((p) => p.blocked === null);
  if ((!payable || order) && !expense && !recurring) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {payable && !order ? (
        <IfAllowed>
          <AllowedLink hide href={`/buchhaltung/ueberweisungen?beleg=${id}`} className={buttonClass("secondary", "sm")}>
            Überweisen
          </AllowedLink>
        </IfAllowed>
      ) : null}
      {expense ? (
        <AllowedLink hide href={`/buchhaltung/regelmaessig/${expense.id}`} className={buttonClass("quiet", "sm")}>
          Regelmäßige Ausgabe: {expense.name}
        </AllowedLink>
      ) : recurring ? (
        <IfAllowed>
          <AllowedLink hide href={`/buchhaltung/regelmaessig/neu?beleg=${id}`} className={buttonClass("quiet", "sm")}>
            Kommt regelmäßig
          </AllowedLink>
        </IfAllowed>
      ) : null}
    </div>
  );
}
