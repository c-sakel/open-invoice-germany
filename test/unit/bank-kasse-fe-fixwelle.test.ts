import { describe, expect, it } from "vitest";
import { SYSTEM_CATEGORIES } from "@/domain/accounting/category/system-categories";
import { serializeClosePeriod, serializePeriod } from "@/api/serializers/accounting-incoming";
import { toPeriodRowDto } from "@/components/accounting/accounting-ui";
import type { PeriodView } from "@/domain/accounting/period";

const view: PeriodView = {
  year: 2468,
  month: 3,
  status: "OPEN",
  closedAt: null,
  closedBy: null,
  reopenedAt: null,
  reopenedBy: null,
  reopenReason: null,
  handedOverAt: null,
  handedOverBy: null,
  supplementOpen: false,
  openTasks: 0,
  blockedTasks: 0,
  unbookedDocuments: 0,
  openBankTransactions: 2,
  ignoredBankTransactions: 5,
  missingReceipts: 1,
  assetCandidates: 0,
};

describe("Perioden: ignorierte Bankumsätze", () => {
  it("Serializer (Liste und Schließen) und Oberflächen-DTO tragen ignoredBankTransactions", () => {
    expect(serializePeriod(view).ignoredBankTransactions).toBe(5);
    expect(serializeClosePeriod({ year: 2468, month: 3, unbookedDocuments: 0, openBankTransactions: 2, ignoredBankTransactions: 5, missingReceipts: 1, assetCandidates: 0 }).ignoredBankTransactions).toBe(5);
    expect(toPeriodRowDto(view).ignoredBankTransactions).toBe(5);
  });
});

describe("Systemkategorien", () => {
  it("Bankgebühren ohne Belegpflicht (der Kontoauszug ist der Beleg), Zinsaufwand bleibt belegpflichtig", () => {
    expect(SYSTEM_CATEGORIES.find((c) => c.key === "BANKGEBUEHREN")?.receiptRequired).toBe(false);
    expect(SYSTEM_CATEGORIES.find((c) => c.key === "ZINSAUFWAND")?.receiptRequired).toBe(true);
  });
});
