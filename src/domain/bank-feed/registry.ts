import { fintsProvider } from "./fints-provider";
import { openBankingFeed } from "./open-banking-io";
import { paypalFeed } from "./paypal-feed";
import type { BankFeedProvider, OnlineFeed, OnlineFeedKind } from "./provider";

export function getBankFeedProvider(kind: string): BankFeedProvider {
  if (kind === "FINTS") return fintsProvider;
  throw new Error("Unbekannte Abrufart");
}

const ONLINE_FEEDS: Readonly<Record<OnlineFeedKind, () => OnlineFeed>> = { ONLINE: () => openBankingFeed(), PAYPAL: () => paypalFeed() };

let testFeeds: Partial<Record<OnlineFeedKind, OnlineFeed>> = {};

/** Nur fuer Tests: Attrappe statt des Dienstes. */
export function setOnlineFeedsForTest(feeds: Partial<Record<OnlineFeedKind, OnlineFeed>>): void {
  testFeeds = feeds;
}

export function isOnlineFeedKind(kind: string): kind is OnlineFeedKind {
  return kind === "ONLINE" || kind === "PAYPAL";
}

/** Dienst mit eigenen Zugangsdaten (kein Dialog mit PIN). */
export function getOnlineFeed(kind: string): OnlineFeed {
  if (!isOnlineFeedKind(kind)) throw new Error("Unbekannte Abrufart");
  return testFeeds[kind] ?? ONLINE_FEEDS[kind]();
}
