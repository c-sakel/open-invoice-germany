-- Einnahmen ohne eigene Rechnung (fremde Rechnungen, sonstige Einnahmen): drei neue Tabellen und zwei leere Spalten an der Bankzuordnung, Bestandsdaten bleiben unberuehrt.
-- AlterTable
ALTER TABLE "BankAssignment" ADD COLUMN     "incomeId" TEXT,
ADD COLUMN     "incomePaymentId" TEXT;

-- CreateTable
CREATE TABLE "ExternalIncome" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "number" TEXT,
    "numberKey" TEXT,
    "issueDate" TIMESTAMP(3),
    "deliveryDate" TIMESTAMP(3),
    "deliveryEnd" TIMESTAMP(3),
    "dueDate" TIMESTAMP(3),
    "customerId" TEXT,
    "buyerName" TEXT,
    "buyerVatId" TEXT,
    "taxScheme" TEXT,
    "netCents" INTEGER NOT NULL DEFAULT 0,
    "taxCents" INTEGER NOT NULL DEFAULT 0,
    "grossCents" INTEGER NOT NULL DEFAULT 0,
    "description" TEXT,
    "note" TEXT,
    "correctsId" TEXT,
    "channel" TEXT NOT NULL,
    "originalFileName" TEXT,
    "originalMime" TEXT,
    "originalSize" INTEGER,
    "originalSha256" TEXT,
    "originalPath" TEXT,
    "suggestionJson" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "confirmedBy" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExternalIncome_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExternalIncomeLine" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "incomeId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "taxCategory" TEXT NOT NULL,
    "taxRate" DOUBLE PRECISION NOT NULL,
    "netCents" INTEGER NOT NULL,
    "taxCents" INTEGER NOT NULL,

    CONSTRAINT "ExternalIncomeLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExternalIncomePayment" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "incomeId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "skontoCents" INTEGER NOT NULL DEFAULT 0,
    "paidAt" TIMESTAMP(3) NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'TRANSFER',
    "note" TEXT,
    "reversesPaymentId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExternalIncomePayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ExternalIncome_orgId_status_issueDate_idx" ON "ExternalIncome"("orgId", "status", "issueDate");

-- CreateIndex
CREATE INDEX "ExternalIncome_orgId_numberKey_idx" ON "ExternalIncome"("orgId", "numberKey");

-- CreateIndex
CREATE INDEX "ExternalIncome_customerId_idx" ON "ExternalIncome"("customerId");

-- CreateIndex
CREATE INDEX "ExternalIncome_correctsId_idx" ON "ExternalIncome"("correctsId");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalIncome_orgId_originalSha256_key" ON "ExternalIncome"("orgId", "originalSha256");

-- CreateIndex
CREATE INDEX "ExternalIncomeLine_orgId_incomeId_idx" ON "ExternalIncomeLine"("orgId", "incomeId");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalIncomeLine_incomeId_position_key" ON "ExternalIncomeLine"("incomeId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalIncomePayment_reversesPaymentId_key" ON "ExternalIncomePayment"("reversesPaymentId");

-- CreateIndex
CREATE INDEX "ExternalIncomePayment_orgId_incomeId_idx" ON "ExternalIncomePayment"("orgId", "incomeId");

-- CreateIndex
CREATE INDEX "ExternalIncomePayment_orgId_paidAt_idx" ON "ExternalIncomePayment"("orgId", "paidAt");

-- CreateIndex
CREATE UNIQUE INDEX "BankAssignment_incomePaymentId_key" ON "BankAssignment"("incomePaymentId");

-- CreateIndex
CREATE INDEX "BankAssignment_orgId_incomeId_idx" ON "BankAssignment"("orgId", "incomeId");

-- AddForeignKey
ALTER TABLE "BankAssignment" ADD CONSTRAINT "BankAssignment_incomeId_fkey" FOREIGN KEY ("incomeId") REFERENCES "ExternalIncome"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankAssignment" ADD CONSTRAINT "BankAssignment_incomePaymentId_fkey" FOREIGN KEY ("incomePaymentId") REFERENCES "ExternalIncomePayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalIncome" ADD CONSTRAINT "ExternalIncome_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalIncome" ADD CONSTRAINT "ExternalIncome_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalIncome" ADD CONSTRAINT "ExternalIncome_correctsId_fkey" FOREIGN KEY ("correctsId") REFERENCES "ExternalIncome"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalIncomeLine" ADD CONSTRAINT "ExternalIncomeLine_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalIncomeLine" ADD CONSTRAINT "ExternalIncomeLine_incomeId_fkey" FOREIGN KEY ("incomeId") REFERENCES "ExternalIncome"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalIncomePayment" ADD CONSTRAINT "ExternalIncomePayment_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalIncomePayment" ADD CONSTRAINT "ExternalIncomePayment_incomeId_fkey" FOREIGN KEY ("incomeId") REFERENCES "ExternalIncome"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalIncomePayment" ADD CONSTRAINT "ExternalIncomePayment_reversesPaymentId_fkey" FOREIGN KEY ("reversesPaymentId") REFERENCES "ExternalIncomePayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
