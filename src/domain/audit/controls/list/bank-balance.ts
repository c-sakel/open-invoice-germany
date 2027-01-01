import { getBalanceCheck, type AccountBalanceCheck } from "@/domain/accounting/bank/balance-check";
import { formatCents } from "@/lib/money";
import { plural } from "../dates";
import type { ControlDef, ControlResult } from "../types";

export function bankBalanceResult(accounts: readonly AccountBalanceCheck[]): ControlResult | null {
  const checked = accounts.filter((a) => a.status !== "NO_STATEMENT");
  if (checked.length === 0) return null;
  const off = checked.filter((a) => a.status === "DEVIATION");
  if (off.length === 0) return { state: "OK", count: 0, text: `${plural(checked.length, "Konto stimmt", "Konten stimmen")} auf den Cent.` };
  // Offene Umsaetze oder Umbuchungen erklaeren die Abweichung, bis sie zugeordnet sind.
  const unexplained = off.filter((a) => a.openTransactions.count === 0 && a.openTransit.count === 0);
  return {
    state: unexplained.length > 0 ? "ACTION" : "HINT",
    count: off.length,
    text: `${plural(off.length, "Konto weicht", "Konten weichen")} ab.${unexplained.length === 0 ? " Es gibt noch offene Umsätze, die das erklären können." : ""}`,
    details: off.map((a) => ({ text: `${a.accountName} (${a.ibanMasked}): ${formatCents(Math.abs(a.differenceCents))} ${a.differenceCents > 0 ? "mehr" : "weniger"} im Buch als auf dem Auszug` })),
  };
}

export const bankBalance: ControlDef = {
  key: "BANK_BALANCE",
  group: "GELD",
  title: "Der Kontostand im Buch stimmt mit dem Kontoauszug überein",
  why: "Der einfachste Beweis für vollständige Bücher: Was die Bank sagt, steht auch bei dir. Jede Abweichung ist eine vergessene oder doppelte Buchung.",
  rz: "GoBD Rz. 36 bis 44, 100",
  href: "/bankabgleich",
  action: "Ansehen",
  run: async ({ orgId, now, accounting }) => (accounting.on ? bankBalanceResult((await getBalanceCheck(orgId, { now })).accounts) : null),
};
