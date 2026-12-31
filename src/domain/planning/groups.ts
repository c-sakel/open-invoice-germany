/** Gruppen der Planung (rein): wenige Töpfe in Alltagssprache; Kategorien und Konten werden hier hineinsortiert. */
import { categoryHelp, type CategoryGroup } from "@/domain/accounting/category/category-help";
import type { ActualLine } from "@/domain/reporting/actuals";

export type PlanDirection = "INCOME" | "EXPENSE";

export interface PlanGroup {
  key: string;
  direction: PlanDirection;
  label: string;
}

/** Feste Schlüssel (stehen in gespeicherten Plänen): nie umbenennen. */
export const PLAN_GROUPS = [
  { key: "SALES", direction: "INCOME", label: "Verkäufe" },
  { key: "OTHER_INCOME", direction: "INCOME", label: "Sonstige Einnahmen" },
  { key: "GOODS", direction: "EXPENSE", label: "Waren und Leistungen" },
  { key: "WAGES", direction: "EXPENSE", label: "Löhne und Gehälter" },
  { key: "ROOMS", direction: "EXPENSE", label: "Räume" },
  { key: "OFFICE", direction: "EXPENSE", label: "Büro und IT" },
  { key: "VEHICLE", direction: "EXPENSE", label: "Fahrzeug" },
  { key: "TRAVEL", direction: "EXPENSE", label: "Reisen und Bewirtung" },
  { key: "MARKETING", direction: "EXPENSE", label: "Werbung und Vertrieb" },
  { key: "ADVICE", direction: "EXPENSE", label: "Beratung, Versicherung, Beiträge" },
  { key: "BANK", direction: "EXPENSE", label: "Bank und Zinsen" },
  { key: "DEPRECIATION", direction: "EXPENSE", label: "Abschreibungen" },
  { key: "OTHER", direction: "EXPENSE", label: "Sonstiges" },
  { key: "UNSORTED", direction: "EXPENSE", label: "Noch ohne Kategorie" },
] as const satisfies readonly PlanGroup[];
export type PlanGroupKey = (typeof PLAN_GROUPS)[number]["key"];
export const PLAN_GROUP_KEYS = PLAN_GROUPS.map((g) => g.key) as [PlanGroupKey, ...PlanGroupKey[]];

const BY_CATEGORY_GROUP: Partial<Record<CategoryGroup, PlanGroupKey>> = {
  "Büro und IT": "OFFICE",
  "Waren und Leistungen": "GOODS",
  "Räume": "ROOMS",
  "Fahrzeug": "VEHICLE",
  "Reisen und Bewirtung": "TRAVEL",
  "Werbung und Vertrieb": "MARKETING",
  "Beratung, Versicherung, Beiträge": "ADVICE",
  "Bank und Zinsen": "BANK",
};
const OTHER_INCOME: ReadonlySet<string> = new Set(["ZINSERTRAG", "SONSTIGE_ERTRAEGE", "ANLAGENVERKAUF_19"]);

/** Personalkosten: SKR03 4100 bis 4199, SKR04 6000 bis 6199 (nur auf Aufwandskonten geprüft, die Bereiche überschneiden sich dort nicht). */
const isWageAccount = (n: number): boolean => (n >= 4100 && n <= 4199) || (n >= 6000 && n <= 6199);

export function incomeGroup(line: Pick<ActualLine, "categoryKey" | "account">): PlanGroupKey {
  if (line.categoryKey !== null) return OTHER_INCOME.has(line.categoryKey) ? "OTHER_INCOME" : "SALES";
  return line.account === null || line.account.euerKey?.startsWith("BE_UMSATZ") ? "SALES" : "OTHER_INCOME";
}

export function expenseGroup(line: Pick<ActualLine, "categoryKey" | "account">): PlanGroupKey {
  if (line.account?.euerKey?.startsWith("BA_AFA")) return "DEPRECIATION";
  if (line.account !== null && isWageAccount(line.account.number)) return "WAGES";
  if (line.categoryKey === null) return line.account === null ? "UNSORTED" : "OTHER";
  const help = categoryHelp(line.categoryKey);
  return (help && BY_CATEGORY_GROUP[help.group]) ?? "OTHER";
}
