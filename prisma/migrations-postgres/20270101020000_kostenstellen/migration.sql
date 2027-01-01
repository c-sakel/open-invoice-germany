-- Kostenstellen: eine neue Tabelle und je eine leere Spalte an Rechnung, Eingangsbeleg, Einnahme und regelmaessiger Ausgabe, Bestandsdaten bleiben unberuehrt.
-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "costCenterId" TEXT;

-- AlterTable
ALTER TABLE "IncomingInvoice" ADD COLUMN     "costCenterId" TEXT;

-- AlterTable
ALTER TABLE "ExternalIncome" ADD COLUMN     "costCenterId" TEXT;

-- AlterTable
ALTER TABLE "RecurringExpense" ADD COLUMN     "costCenterId" TEXT;

-- CreateTable
CREATE TABLE "CostCenter" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "number" TEXT,
    "name" TEXT NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CostCenter_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CostCenter_orgId_name_key" ON "CostCenter"("orgId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "CostCenter_orgId_number_key" ON "CostCenter"("orgId", "number");

-- CreateIndex
CREATE INDEX "Invoice_costCenterId_idx" ON "Invoice"("costCenterId");

-- CreateIndex
CREATE INDEX "IncomingInvoice_costCenterId_idx" ON "IncomingInvoice"("costCenterId");

-- CreateIndex
CREATE INDEX "ExternalIncome_costCenterId_idx" ON "ExternalIncome"("costCenterId");

-- CreateIndex
CREATE INDEX "RecurringExpense_costCenterId_idx" ON "RecurringExpense"("costCenterId");

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomingInvoice" ADD CONSTRAINT "IncomingInvoice_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CostCenter" ADD CONSTRAINT "CostCenter_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalIncome" ADD CONSTRAINT "ExternalIncome_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecurringExpense" ADD CONSTRAINT "RecurringExpense_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

