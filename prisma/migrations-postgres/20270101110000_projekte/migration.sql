-- Projekte: eine neue Tabelle, je eine leere Spalte an Angebot, Rechnung, Eingangsbeleg, Fahrt, Aufgabe, Zeit und laufender Uhr, dazu Beginn und Ende an der Zeit. Bestandsdaten bleiben unberuehrt.
-- AlterTable
ALTER TABLE "Quote" ADD COLUMN     "projectId" TEXT;

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "projectId" TEXT;

-- AlterTable
ALTER TABLE "TravelEntry" ADD COLUMN     "projectId" TEXT;

-- AlterTable
ALTER TABLE "TimeEntry" ADD COLUMN     "endTime" TEXT,
ADD COLUMN     "projectId" TEXT,
ADD COLUMN     "startTime" TEXT;

-- AlterTable
ALTER TABLE "TimeTimer" ADD COLUMN     "projectId" TEXT;

-- AlterTable
ALTER TABLE "UserTask" ADD COLUMN     "projectId" TEXT;

-- AlterTable
ALTER TABLE "IncomingInvoice" ADD COLUMN     "projectId" TEXT;

-- CreateTable
CREATE TABLE "Project" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "number" TEXT,
    "name" TEXT NOT NULL,
    "customerId" TEXT,
    "color" TEXT NOT NULL DEFAULT 'blue',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "startOn" TEXT,
    "endOn" TEXT,
    "budgetMinutes" INTEGER,
    "budgetCents" INTEGER,
    "rateCents" INTEGER,
    "note" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Project_orgId_status_idx" ON "Project"("orgId", "status");

-- CreateIndex
CREATE INDEX "Project_customerId_idx" ON "Project"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "Project_orgId_number_key" ON "Project"("orgId", "number");

-- CreateIndex
CREATE INDEX "Quote_projectId_idx" ON "Quote"("projectId");

-- CreateIndex
CREATE INDEX "Invoice_projectId_idx" ON "Invoice"("projectId");

-- CreateIndex
CREATE INDEX "TravelEntry_projectId_idx" ON "TravelEntry"("projectId");

-- CreateIndex
CREATE INDEX "TimeEntry_projectId_idx" ON "TimeEntry"("projectId");

-- CreateIndex
CREATE INDEX "TimeEntry_orgId_createdBy_day_idx" ON "TimeEntry"("orgId", "createdBy", "day");

-- CreateIndex
CREATE INDEX "TimeTimer_projectId_idx" ON "TimeTimer"("projectId");

-- CreateIndex
CREATE INDEX "UserTask_projectId_idx" ON "UserTask"("projectId");

-- CreateIndex
CREATE INDEX "IncomingInvoice_projectId_idx" ON "IncomingInvoice"("projectId");

-- AddForeignKey
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelEntry" ADD CONSTRAINT "TravelEntry_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeEntry" ADD CONSTRAINT "TimeEntry_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeTimer" ADD CONSTRAINT "TimeTimer_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserTask" ADD CONSTRAINT "UserTask_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomingInvoice" ADD CONSTRAINT "IncomingInvoice_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
