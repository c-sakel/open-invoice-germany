-- Kostenstellen: eine neue Tabelle und je eine leere Spalte an Rechnung, Eingangsbeleg, Einnahme und regelmaessiger Ausgabe, Bestandsdaten bleiben unberuehrt.
-- CreateTable
CREATE TABLE "CostCenter" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "number" TEXT,
    "name" TEXT NOT NULL,
    "archivedAt" DATETIME,
    "createdBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CostCenter_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN "costCenterId" TEXT REFERENCES "CostCenter" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "IncomingInvoice" ADD COLUMN "costCenterId" TEXT REFERENCES "CostCenter" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "ExternalIncome" ADD COLUMN "costCenterId" TEXT REFERENCES "CostCenter" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "RecurringExpense" ADD COLUMN "costCenterId" TEXT REFERENCES "CostCenter" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX "Invoice_costCenterId_idx" ON "Invoice"("costCenterId");

-- CreateIndex
CREATE INDEX "IncomingInvoice_costCenterId_idx" ON "IncomingInvoice"("costCenterId");

-- CreateIndex
CREATE INDEX "ExternalIncome_costCenterId_idx" ON "ExternalIncome"("costCenterId");

-- CreateIndex
CREATE INDEX "RecurringExpense_costCenterId_idx" ON "RecurringExpense"("costCenterId");

-- CreateIndex
CREATE UNIQUE INDEX "CostCenter_orgId_name_key" ON "CostCenter"("orgId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "CostCenter_orgId_number_key" ON "CostCenter"("orgId", "number");

