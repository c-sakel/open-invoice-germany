import { isAccountingEnabled } from "@/domain/accounting/incoming/read";
import { loadBankFetchSettings } from "@/domain/bank-fetch/settings";
import { dbInternal } from "@/lib/db";
import type { ConnectState } from "./ConnectBankWizard";

/** Was der Assistent „Konto verbinden“ ueber die Firma wissen muss (keine Zugangsdaten). */
export async function loadConnectState(orgId: string): Promise<ConnectState> {
  const [accountingEnabled, settings, feeds] = await Promise.all([
    isAccountingEnabled(dbInternal, orgId),
    loadBankFetchSettings(orgId),
    dbInternal.bankConnection.findMany({ where: { orgId, archivedAt: null, kind: { in: ["ONLINE", "PAYPAL"] } }, select: { kind: true } }),
  ]);
  return {
    accountingEnabled,
    fintsReady: settings.productIdConfigured,
    onlineConnected: feeds.some((f) => f.kind === "ONLINE"),
    paypalConnected: feeds.some((f) => f.kind === "PAYPAL"),
  };
}
