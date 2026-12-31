-- Planung: geplante Einnahmen und Ausgaben je Jahr, Kategoriegruppe und Monat. Nur eine neue Tabelle.
-- CreateTable
CREATE TABLE "FinancePlanLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "groupKey" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "monthsJson" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "FinancePlanLine_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "FinancePlanLine_orgId_year_groupKey_key" ON "FinancePlanLine"("orgId", "year", "groupKey");
