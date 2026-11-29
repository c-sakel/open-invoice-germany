import type { AccountingChart } from "@/schemas/accounting";
import { SKR03_ROWS } from "./skr03";
import { SKR04_ROWS } from "./skr04";
import type { SystemKey } from "./system-keys";
import { SYSTEM_CATEGORIES, type SystemCategory } from "../category/system-categories";
import type { ChartRow } from "./types";

export type { ChartRow } from "./types";

export function chartRows(chart: AccountingChart): readonly ChartRow[] {
  return chart === "SKR03" ? SKR03_ROWS : SKR04_ROWS;
}

/** Kontonummer des Systemkontos im Rahmen; null = nicht belegt (Assistent verlangt sie bei Bedarf). */
export function systemAccountNumber(chart: AccountingChart, key: SystemKey): number | null {
  return chartRows(chart).find((r) => r.systemKey === key)?.number ?? null;
}

export interface ChartCategoryRow extends Omit<SystemCategory, "account"> {
  accountNumber: number | null;
}

/** Systemkategorien mit der Kontonummer des gewählten Rahmens. */
export function categoryRows(chart: AccountingChart): ChartCategoryRow[] {
  return SYSTEM_CATEGORIES.map(({ account, ...rest }) => ({
    ...rest,
    accountNumber: chart === "SKR03" ? account.skr03 : account.skr04,
  }));
}
