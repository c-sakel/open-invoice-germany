-- Buchhaltungskern: Einstellungen, Geschaeftsjahre, Konten, Kategorien, Journal (append-only), Buchungsaufgaben, Export-Zuordnung. Nur additiv.

-- CreateTable
CREATE TABLE "AccountingSettings" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "chart" TEXT,
    "bookkeepingStart" DATETIME,
    "vatPeriod" TEXT NOT NULL DEFAULT 'QUARTER',
    "permanentExtension" BOOLEAN NOT NULL DEFAULT false,
    "creditorMode" TEXT NOT NULL DEFAULT 'COLLECTIVE',
    "setupCompletedAt" DATETIME,
    "setupBy" TEXT,
    "enabledAt" DATETIME,
    "enabledBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AccountingSettings_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "FiscalYear" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "taxation" TEXT NOT NULL,
    "completeness" TEXT NOT NULL,
    "completenessConfirmedAt" DATETIME,
    "completenessConfirmedBy" TEXT,
    "completenessReason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "FiscalYear_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "LedgerAccount" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "systemKey" TEXT,
    "defaultTaxCode" TEXT,
    "euerKey" TEXT,
    "system" BOOLEAN NOT NULL DEFAULT false,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "LedgerAccount_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BookingCategory" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "ledgerAccountId" TEXT,
    "defaultTaxCode" TEXT,
    "deductibleBasisPoints" INTEGER NOT NULL DEFAULT 10000,
    "receiptRequired" BOOLEAN NOT NULL DEFAULT true,
    "recurring" BOOLEAN NOT NULL DEFAULT false,
    "system" BOOLEAN NOT NULL DEFAULT false,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BookingCategory_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BookingCategory_ledgerAccountId_fkey" FOREIGN KEY ("ledgerAccountId") REFERENCES "LedgerAccount" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "JournalEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "fiscalYear" INTEGER NOT NULL,
    "seq" INTEGER NOT NULL,
    "documentDate" DATETIME NOT NULL,
    "bookingDate" DATETIME NOT NULL,
    "text" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "originId" TEXT,
    "originKey" TEXT NOT NULL,
    "reversesEntryId" TEXT,
    "reason" TEXT,
    "contentSha256" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "JournalEntry_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "JournalEntry_reversesEntryId_fkey" FOREIGN KEY ("reversesEntryId") REFERENCES "JournalEntry" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "JournalLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "ledgerAccountId" TEXT NOT NULL,
    "accountNumber" INTEGER NOT NULL,
    "side" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "taxCode" TEXT,
    "vatKz" TEXT,
    "vatBaseCents" INTEGER,
    "categoryKey" TEXT,
    "euerKey" TEXT,
    "deductibleBasisPoints" INTEGER NOT NULL DEFAULT 10000,
    "settlesEntryId" TEXT,
    "customerId" TEXT,
    "text" TEXT,
    CONSTRAINT "JournalLine_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "JournalLine_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "JournalEntry" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "JournalLine_ledgerAccountId_fkey" FOREIGN KEY ("ledgerAccountId") REFERENCES "LedgerAccount" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "JournalLine_settlesEntryId_fkey" FOREIGN KEY ("settlesEntryId") REFERENCES "JournalEntry" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PostingTask" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "originId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reasonCode" TEXT,
    "reasonText" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "journalEntryId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "postedAt" DATETIME,
    CONSTRAINT "PostingTask_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "JournalExportItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "journalEntryId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "datevExportId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "JournalExportItem_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "JournalExportItem_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "JournalExportItem_datevExportId_fkey" FOREIGN KEY ("datevExportId") REFERENCES "DatevExport" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "AccountingSettings_orgId_key" ON "AccountingSettings"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "FiscalYear_orgId_year_key" ON "FiscalYear"("orgId", "year");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerAccount_orgId_number_key" ON "LedgerAccount"("orgId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerAccount_orgId_systemKey_key" ON "LedgerAccount"("orgId", "systemKey");

-- CreateIndex
CREATE UNIQUE INDEX "BookingCategory_orgId_key_key" ON "BookingCategory"("orgId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_reversesEntryId_key" ON "JournalEntry"("reversesEntryId");

-- CreateIndex
CREATE INDEX "JournalEntry_orgId_bookingDate_idx" ON "JournalEntry"("orgId", "bookingDate");

-- CreateIndex
CREATE INDEX "JournalEntry_orgId_origin_originId_idx" ON "JournalEntry"("orgId", "origin", "originId");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_orgId_fiscalYear_seq_key" ON "JournalEntry"("orgId", "fiscalYear", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_orgId_originKey_key" ON "JournalEntry"("orgId", "originKey");

-- CreateIndex
CREATE INDEX "JournalLine_orgId_ledgerAccountId_idx" ON "JournalLine"("orgId", "ledgerAccountId");

-- CreateIndex
CREATE INDEX "JournalLine_settlesEntryId_idx" ON "JournalLine"("settlesEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "JournalLine_entryId_lineNo_key" ON "JournalLine"("entryId", "lineNo");

-- CreateIndex
CREATE INDEX "PostingTask_orgId_status_createdAt_idx" ON "PostingTask"("orgId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PostingTask_orgId_origin_originId_key" ON "PostingTask"("orgId", "origin", "originId");

-- CreateIndex
CREATE INDEX "JournalExportItem_orgId_kind_idx" ON "JournalExportItem"("orgId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "JournalExportItem_journalEntryId_datevExportId_key" ON "JournalExportItem"("journalEntryId", "datevExportId");

