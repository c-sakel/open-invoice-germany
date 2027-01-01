import { TonePill, type StatusTone } from "@/components/StatusBadge";
import { SHOP_STATE_LABEL, type ShopOrderState } from "@/domain/shop/texts";

const TONE: Readonly<Record<ShopOrderState, StatusTone>> = { WAITING: "neutral", OPEN: "pen", REVIEW: "seal", DONE: "ledger", IGNORED: "neutral", FAILED: "stamp" };

export function ShopStateBadge({ state }: { state: ShopOrderState }) {
  return <TonePill tone={TONE[state]}>{SHOP_STATE_LABEL[state]}</TonePill>;
}
