-- Buchhaltung Eingang: Perioden, Kontierung, Eingangszahlungen; Buchungsverweis an Eingangsrechnungen; Aufgabenklaerung. Nur additiv.

-- AlterTable
ALTER TABLE "IncomingInvoice" ADD COLUMN     "bookedAt" TIMESTAMP(3),
ADD COLUMN     "bookedBy" TEXT,
ADD COLUMN     "bookedEntryId" TEXT,
ADD COLUMN     "bookingMode" TEXT;

-- AlterTable
ALTER TABLE "PostingTask" ADD COLUMN     "bookingDateOverride" TIMESTAMP(3),
ADD COLUMN     "resolution" TEXT,
ADD COLUMN     "resolutionNote" TEXT,
ADD COLUMN     "retryAfter" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "AccountingPeriod" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "closedAt" TIMESTAMP(3),
    "closedBy" TEXT,
    "reopenedAt" TIMESTAMP(3),
    "reopenedBy" TEXT,
    "reopenReason" TEXT,
    "handedOverAt" TIMESTAMP(3),
    "handedOverBy" TEXT,
    "supplementOpen" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountingPeriod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IncomingAllocation" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "incomingInvoiceId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "categoryKey" TEXT NOT NULL,
    "netCents" INTEGER NOT NULL,
    "taxCode" TEXT NOT NULL,
    "taxCents" INTEGER NOT NULL,
    "text" TEXT,
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IncomingAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IncomingPayment" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "incomingInvoiceId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "skontoCents" INTEGER NOT NULL DEFAULT 0,
    "paidAt" TIMESTAMP(3) NOT NULL,
    "moneyAccountNumber" INTEGER NOT NULL,
    "reversesPaymentId" TEXT,
    "journalEntryId" TEXT NOT NULL,
    "note" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IncomingPayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AccountingPeriod_orgId_year_month_key" ON "AccountingPeriod"("orgId", "year", "month");

-- CreateIndex
CREATE INDEX "IncomingAllocation_orgId_categoryKey_idx" ON "IncomingAllocation"("orgId", "categoryKey");

-- CreateIndex
CREATE UNIQUE INDEX "IncomingAllocation_incomingInvoiceId_lineNo_key" ON "IncomingAllocation"("incomingInvoiceId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "IncomingPayment_reversesPaymentId_key" ON "IncomingPayment"("reversesPaymentId");

-- CreateIndex
CREATE UNIQUE INDEX "IncomingPayment_journalEntryId_key" ON "IncomingPayment"("journalEntryId");

-- CreateIndex
CREATE INDEX "IncomingPayment_orgId_incomingInvoiceId_idx" ON "IncomingPayment"("orgId", "incomingInvoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "IncomingInvoice_bookedEntryId_key" ON "IncomingInvoice"("bookedEntryId");

-- AddForeignKey
ALTER TABLE "IncomingInvoice" ADD CONSTRAINT "IncomingInvoice_bookedEntryId_fkey" FOREIGN KEY ("bookedEntryId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountingPeriod" ADD CONSTRAINT "AccountingPeriod_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomingAllocation" ADD CONSTRAINT "IncomingAllocation_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomingAllocation" ADD CONSTRAINT "IncomingAllocation_incomingInvoiceId_fkey" FOREIGN KEY ("incomingInvoiceId") REFERENCES "IncomingInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomingPayment" ADD CONSTRAINT "IncomingPayment_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomingPayment" ADD CONSTRAINT "IncomingPayment_incomingInvoiceId_fkey" FOREIGN KEY ("incomingInvoiceId") REFERENCES "IncomingInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomingPayment" ADD CONSTRAINT "IncomingPayment_reversesPaymentId_fkey" FOREIGN KEY ("reversesPaymentId") REFERENCES "IncomingPayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomingPayment" ADD CONSTRAINT "IncomingPayment_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

