-- Auswertung: Anlagen, Meldungs-Snapshots, EÜR-Jahreszuordnung (10-Tage-Regel); Voranmeldungszeitraum je Jahr, ZM-Zeitraum. Nur additiv.

-- AlterTable
ALTER TABLE "AccountingSettings" ADD COLUMN     "zmPeriod" TEXT;

-- AlterTable
ALTER TABLE "FiscalYear" ADD COLUMN     "permanentExtension" BOOLEAN,
ADD COLUMN     "specialPrepaymentCents" INTEGER,
ADD COLUMN     "vatPeriod" TEXT;

-- CreateTable
CREATE TABLE "FixedAsset" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "inventoryNo" TEXT,
    "note" TEXT,
    "group" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "acquisitionDate" TIMESTAMP(3) NOT NULL,
    "costCents" INTEGER NOT NULL,
    "usefulLifeMonths" INTEGER,
    "ledgerAccountId" TEXT NOT NULL,
    "acquisitionLineId" TEXT,
    "source" TEXT NOT NULL,
    "openingBookValueCents" INTEGER,
    "openingRemainingMonths" INTEGER,
    "openingEntryId" TEXT,
    "poolYear" INTEGER,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FixedAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssetEvent" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "year" INTEGER,
    "eventDate" TIMESTAMP(3) NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "months" INTEGER,
    "disposalKind" TEXT,
    "journalEntryId" TEXT,
    "reversesEventId" TEXT,
    "eventKey" TEXT NOT NULL,
    "reason" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssetEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaxReportSnapshot" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "periodKey" TEXT NOT NULL,
    "formVersion" TEXT NOT NULL,
    "valuesJson" TEXT NOT NULL,
    "valuesSha256" TEXT NOT NULL,
    "sourceSha256" TEXT NOT NULL,
    "partial" BOOLEAN NOT NULL,
    "corrected" BOOLEAN NOT NULL DEFAULT false,
    "supersedesId" TEXT,
    "note" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaxReportSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EuerYearDecision" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "journalEntryId" TEXT NOT NULL,
    "targetYear" INTEGER NOT NULL,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "decision" TEXT NOT NULL,
    "categoryKey" TEXT NOT NULL,
    "reason" TEXT,
    "refDecisionId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EuerYearDecision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FixedAsset_acquisitionLineId_key" ON "FixedAsset"("acquisitionLineId");

-- CreateIndex
CREATE UNIQUE INDEX "FixedAsset_openingEntryId_key" ON "FixedAsset"("openingEntryId");

-- CreateIndex
CREATE INDEX "FixedAsset_orgId_poolYear_idx" ON "FixedAsset"("orgId", "poolYear");

-- CreateIndex
CREATE UNIQUE INDEX "FixedAsset_orgId_number_key" ON "FixedAsset"("orgId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "AssetEvent_journalEntryId_key" ON "AssetEvent"("journalEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "AssetEvent_reversesEventId_key" ON "AssetEvent"("reversesEventId");

-- CreateIndex
CREATE INDEX "AssetEvent_orgId_assetId_idx" ON "AssetEvent"("orgId", "assetId");

-- CreateIndex
CREATE INDEX "AssetEvent_orgId_year_idx" ON "AssetEvent"("orgId", "year");

-- CreateIndex
CREATE UNIQUE INDEX "AssetEvent_orgId_eventKey_key" ON "AssetEvent"("orgId", "eventKey");

-- CreateIndex
CREATE UNIQUE INDEX "TaxReportSnapshot_supersedesId_key" ON "TaxReportSnapshot"("supersedesId");

-- CreateIndex
CREATE INDEX "TaxReportSnapshot_orgId_kind_year_periodKey_idx" ON "TaxReportSnapshot"("orgId", "kind", "year", "periodKey");

-- CreateIndex
CREATE UNIQUE INDEX "EuerYearDecision_refDecisionId_key" ON "EuerYearDecision"("refDecisionId");

-- CreateIndex
CREATE INDEX "EuerYearDecision_orgId_journalEntryId_idx" ON "EuerYearDecision"("orgId", "journalEntryId");

-- AddForeignKey
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_ledgerAccountId_fkey" FOREIGN KEY ("ledgerAccountId") REFERENCES "LedgerAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_acquisitionLineId_fkey" FOREIGN KEY ("acquisitionLineId") REFERENCES "JournalLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_openingEntryId_fkey" FOREIGN KEY ("openingEntryId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetEvent" ADD CONSTRAINT "AssetEvent_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetEvent" ADD CONSTRAINT "AssetEvent_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "FixedAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetEvent" ADD CONSTRAINT "AssetEvent_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetEvent" ADD CONSTRAINT "AssetEvent_reversesEventId_fkey" FOREIGN KEY ("reversesEventId") REFERENCES "AssetEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxReportSnapshot" ADD CONSTRAINT "TaxReportSnapshot_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxReportSnapshot" ADD CONSTRAINT "TaxReportSnapshot_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "TaxReportSnapshot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EuerYearDecision" ADD CONSTRAINT "EuerYearDecision_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EuerYearDecision" ADD CONSTRAINT "EuerYearDecision_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EuerYearDecision" ADD CONSTRAINT "EuerYearDecision_refDecisionId_fkey" FOREIGN KEY ("refDecisionId") REFERENCES "EuerYearDecision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

