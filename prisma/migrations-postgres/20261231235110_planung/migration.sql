-- Planung: geplante Einnahmen und Ausgaben je Jahr, Kategoriegruppe und Monat. Nur eine neue Tabelle.
-- CreateTable
CREATE TABLE "FinancePlanLine" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "groupKey" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "monthsJson" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinancePlanLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FinancePlanLine_orgId_year_groupKey_key" ON "FinancePlanLine"("orgId", "year", "groupKey");

-- AddForeignKey
ALTER TABLE "FinancePlanLine" ADD CONSTRAINT "FinancePlanLine_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
