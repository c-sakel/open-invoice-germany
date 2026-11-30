-- Buchhaltung Eingang: Perioden, Kontierung, Eingangszahlungen; Buchungsverweis an Eingangsrechnungen; Aufgabenklaerung. Nur additiv.

-- AlterTable
ALTER TABLE "PostingTask" ADD COLUMN "bookingDateOverride" DATETIME;
ALTER TABLE "PostingTask" ADD COLUMN "resolution" TEXT;
ALTER TABLE "PostingTask" ADD COLUMN "resolutionNote" TEXT;
ALTER TABLE "PostingTask" ADD COLUMN "retryAfter" DATETIME;

-- CreateTable
CREATE TABLE "AccountingPeriod" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "closedAt" DATETIME,
    "closedBy" TEXT,
    "reopenedAt" DATETIME,
    "reopenedBy" TEXT,
    "reopenReason" TEXT,
    "handedOverAt" DATETIME,
    "handedOverBy" TEXT,
    "supplementOpen" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AccountingPeriod_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "IncomingAllocation" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "IncomingAllocation_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "IncomingAllocation_incomingInvoiceId_fkey" FOREIGN KEY ("incomingInvoiceId") REFERENCES "IncomingInvoice" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "IncomingPayment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "incomingInvoiceId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "skontoCents" INTEGER NOT NULL DEFAULT 0,
    "paidAt" DATETIME NOT NULL,
    "moneyAccountNumber" INTEGER NOT NULL,
    "reversesPaymentId" TEXT,
    "journalEntryId" TEXT NOT NULL,
    "note" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "IncomingPayment_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "IncomingPayment_incomingInvoiceId_fkey" FOREIGN KEY ("incomingInvoiceId") REFERENCES "IncomingInvoice" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "IncomingPayment_reversesPaymentId_fkey" FOREIGN KEY ("reversesPaymentId") REFERENCES "IncomingPayment" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "IncomingPayment_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- AlterTable (Eingangsrechnung: Buchungsverweis; ADD COLUMN statt Tabellenneubau, Bestand bleibt unveraendert)
ALTER TABLE "IncomingInvoice" ADD COLUMN "bookedEntryId" TEXT CONSTRAINT "IncomingInvoice_bookedEntryId_fkey" REFERENCES "JournalEntry" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "IncomingInvoice" ADD COLUMN "bookedAt" DATETIME;
ALTER TABLE "IncomingInvoice" ADD COLUMN "bookedBy" TEXT;
ALTER TABLE "IncomingInvoice" ADD COLUMN "bookingMode" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "IncomingInvoice_bookedEntryId_key" ON "IncomingInvoice"("bookedEntryId");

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

