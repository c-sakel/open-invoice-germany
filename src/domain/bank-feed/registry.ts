import { fintsProvider } from "./fints-provider";
import type { BankFeedKind, BankFeedProvider } from "./provider";

const PROVIDERS: Readonly<Record<BankFeedKind, BankFeedProvider>> = { FINTS: fintsProvider };

export function getBankFeedProvider(kind: string): BankFeedProvider {
  if (kind === "FINTS") return PROVIDERS.FINTS;
  throw new Error("Unbekannte Abrufart");
}
