/**
 * Alle Bankkonten der Firma auf einen Blick (Kontenleiste der Bankseite): verbundene Konten und Konten aus hochgeladenen
 * Dateien. Nur lesend; die IBAN verlaesst den Dienst nur maskiert, `key` ist ein kurzer
 * Hash fuer die Adresse der Seite.
 */
import { createHash } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { maskIban, normalizeIban } from "@/lib/iban";
import { PAYPAL_ACCOUNT_ID } from "@/domain/bank/csv/paypal";
import { CONSENT_WARN_DAYS, MAX_FETCH_ACCOUNTS } from "./limits";
import { scaRenewBy } from "./window";

export type AccountHealth = "OK" | "RENEW_SOON" | "EXPIRED" | "ERROR" | "MANUAL";

export interface BankAccountOverview {
  key: string;
  name: string;
  /** null bei PayPal (dort gibt es keine IBAN). */
  ibanMasked: string | null;
  balanceCents: number | null;
  balanceAt: Date | null;
  /** Wie die Umsaetze hereinkommen; FILE = Datei von Hand. */
  source: "FINTS" | "ONLINE" | "PAYPAL" | "FILE";
  connectionId: string | null;
  autoEnabled: boolean;
  /** Letzter erfolgreicher Abruf bzw. letzter Datei-Import. */
  lastAt: Date | null;
  consentUntil: Date | null;
  health: AccountHealth;
  /** Noch nicht zugeordnete Umsaetze. */
  openCount: number;
}

export interface BankOverview {
  accounts: BankAccountOverview[];
  /** Klartext-IBAN je `key`, nur fuer Abfragen auf dem Server. */
  ibanByKey: ReadonlyMap<string, string>;
}

const keyOf = (iban: string): string => createHash("sha256").update(iban).digest("hex").slice(0, 12);

export async function loadBankOverview(orgId: string, now: Date = new Date()): Promise<BankOverview> {
  const [linked, ledger, counted, imports, balances] = await Promise.all([
    dbInternal.bankConnectionAccount.findMany({
      where: { orgId, selected: true, connection: { archivedAt: null } },
      select: {
        iban: true, productName: true, bankName: true, consentUntil: true, balanceCents: true, balanceAt: true, lastFetchedTo: true,
        connection: { select: { id: true, kind: true, label: true, state: true, autoEnabled: true, lastSuccessAt: true, lastScaAt: true } },
      },
      orderBy: [{ createdAt: "asc" }, { iban: "asc" }],
      take: MAX_FETCH_ACCOUNTS * 2,
    }),
    dbInternal.ledgerAccount.findMany({ where: { orgId, iban: { not: null }, archived: false }, select: { iban: true, name: true, systemKey: true }, orderBy: { number: "asc" } }),
    dbInternal.bankTransaction.groupBy({ by: ["accountIban", "status"], where: { orgId }, _count: { _all: true }, _max: { createdAt: true } }),
    dbInternal.bankStatementImport.groupBy({ by: ["accountIban"], where: { orgId, accountIban: { not: null } }, _max: { createdAt: true } }),
    dbInternal.bankStatementBalance.findMany({
      where: { orgId, currency: "EUR", code: { in: ["CLBD", "ITBD"] } },
      select: { accountIban: true, amountCents: true, balanceDate: true },
      distinct: ["accountIban"],
      orderBy: [{ balanceDate: "desc" }, { createdAt: "desc" }],
    }),
  ]);
  const open = new Map<string, number>();
  const latest = new Map<string, Date>();
  for (const g of counted) {
    const iban = normalizeIban(g.accountIban);
    open.set(iban, (open.get(iban) ?? 0) + (["MATCHED", "IGNORED", "RETURN_DONE"].includes(g.status) ? 0 : g._count._all));
    const at = g._max.createdAt;
    if (at !== null && at > (latest.get(iban) ?? new Date(0))) latest.set(iban, at);
  }
  const imported = new Map(imports.flatMap((i) => (i.accountIban === null ? [] : [[normalizeIban(i.accountIban), i._max.createdAt] as const])));
  const stated = new Map(balances.map((b) => [normalizeIban(b.accountIban), b] as const));
  const nameByIban = new Map(ledger.map((l) => [normalizeIban(l.iban!), l.systemKey === "BANK" ? null : l.name] as const));
  const ibans = [...new Set([...linked.map((l) => normalizeIban(l.iban)), ...open.keys()])].filter((i) => i !== "");

  const ibanByKey = new Map<string, string>();
  const warnBefore = now.getTime() + CONSENT_WARN_DAYS * 86_400_000;
  const accounts = ibans.map((iban): BankAccountOverview => {
    const key = keyOf(iban);
    ibanByKey.set(key, iban);
    // Ist ein Konto ueber zwei Wege verbunden, zaehlt die zuletzt erfolgreiche Verbindung.
    const link = linked.filter((l) => normalizeIban(l.iban) === iban).sort((a, b) => (b.connection.lastSuccessAt?.getTime() ?? 0) - (a.connection.lastSuccessAt?.getTime() ?? 0))[0];
    const statement = stated.get(iban);
    const fromLink = link?.balanceCents != null && (statement === undefined || (link.balanceAt?.getTime() ?? 0) >= statement.balanceDate.getTime());
    const kind = link?.connection.kind;
    const source = kind === "FINTS" || kind === "ONLINE" || kind === "PAYPAL" ? kind : "FILE";
    const until = source === "FINTS" ? scaRenewBy(link?.connection.lastScaAt ?? null) : (link?.consentUntil ?? null);
    const health: AccountHealth =
      link === undefined
        ? "MANUAL"
        : until !== null && until.getTime() <= now.getTime()
          ? "EXPIRED"
          : link.connection.state === "SCA_REQUIRED" && source === "FINTS"
            ? "EXPIRED"
            : ["ERROR", "PIN_REJECTED", "AUTH_UNCLEAR"].includes(link.connection.state)
              ? "ERROR"
              : until !== null && until.getTime() <= warnBefore
                ? "RENEW_SOON"
                : "OK";
    return {
      key,
      name: iban === PAYPAL_ACCOUNT_ID ? "PayPal" : (link?.bankName ?? nameByIban.get(iban) ?? link?.connection.label ?? "Bankkonto"),
      ibanMasked: iban === PAYPAL_ACCOUNT_ID ? null : maskIban(iban),
      balanceCents: fromLink ? link!.balanceCents : (statement?.amountCents ?? null),
      balanceAt: fromLink ? link!.balanceAt : (statement?.balanceDate ?? null),
      source,
      connectionId: link?.connection.id ?? null,
      autoEnabled: link?.connection.autoEnabled ?? false,
      // Abgelaufene Freigabe: die Verbindung holt andere Konten weiter, dieses steht beim letzten eigenen Abruf.
      lastAt: link ? (link.lastFetchedTo === null ? null : health === "EXPIRED" ? link.lastFetchedTo : link.connection.lastSuccessAt) : (imported.get(iban) ?? latest.get(iban) ?? null),
      consentUntil: until,
      health,
      openCount: open.get(iban) ?? 0,
    };
  });
  return { accounts, ibanByKey };
}
