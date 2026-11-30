-- Bank 2.0 und Kasse: Salden, Zuordnungen, Regeln, Kassenbuch; Importmodus, Umsatzart, Konto-IBAN. Nur additiv.

-- AlterTable
ALTER TABLE "LedgerAccount" ADD COLUMN "iban" TEXT;

-- CreateTable
CREATE TABLE "BankStatementBalance" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "importId" TEXT NOT NULL,
    "accountIban" TEXT NOT NULL,
    "statementRef" TEXT,
    "code" TEXT NOT NULL,
    "balanceDate" DATETIME NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BankStatementBalance_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BankStatementBalance_importId_fkey" FOREIGN KEY ("importId") REFERENCES "BankStatementImport" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BankAssignment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "categoryKey" TEXT,
    "taxCode" TEXT,
    "incomingInvoiceId" TEXT,
    "incomingPaymentId" TEXT,
    "journalEntryId" TEXT,
    "counterpartTransactionId" TEXT,
    "ruleId" TEXT,
    "refAssignmentId" TEXT,
    "reason" TEXT,
    "text" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BankAssignment_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BankAssignment_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "BankTransaction" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BankAssignment_incomingInvoiceId_fkey" FOREIGN KEY ("incomingInvoiceId") REFERENCES "IncomingInvoice" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BankAssignment_incomingPaymentId_fkey" FOREIGN KEY ("incomingPaymentId") REFERENCES "IncomingPayment" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BankAssignment_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BankAssignment_counterpartTransactionId_fkey" FOREIGN KEY ("counterpartTransactionId") REFERENCES "BankTransaction" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BankAssignment_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "BankRule" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BankAssignment_refAssignmentId_fkey" FOREIGN KEY ("refAssignmentId") REFERENCES "BankAssignment" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BankRule" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "direction" TEXT,
    "accountIban" TEXT,
    "counterpartyIbanHash" TEXT,
    "textContains" TEXT,
    "amountMinCents" INTEGER,
    "amountMaxCents" INTEGER,
    "categoryKey" TEXT NOT NULL,
    "taxCode" TEXT,
    "autoBook" BOOLEAN NOT NULL DEFAULT false,
    "autoBookMaxCents" INTEGER,
    "autoBookEnabledAt" DATETIME,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BankRule_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BankRuleHit" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "reasonCode" TEXT,
    "assignmentId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BankRuleHit_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BankRuleHit_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "BankRule" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BankRuleHit_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "BankTransaction" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BankRuleHit_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "BankAssignment" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CashBook" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "ledgerAccountId" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CashBook_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CashBook_ledgerAccountId_fkey" FOREIGN KEY ("ledgerAccountId") REFERENCES "LedgerAccount" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CashEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "cashBookId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "entryDate" DATETIME NOT NULL,
    "direction" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "categoryKey" TEXT,
    "taxCode" TEXT,
    "text" TEXT NOT NULL,
    "journalEntryId" TEXT NOT NULL,
    "reversesCashEntryId" TEXT,
    "bankAssignmentId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CashEntry_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CashEntry_cashBookId_fkey" FOREIGN KEY ("cashBookId") REFERENCES "CashBook" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CashEntry_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CashEntry_reversesCashEntryId_fkey" FOREIGN KEY ("reversesCashEntryId") REFERENCES "CashEntry" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CashEntry_bankAssignmentId_fkey" FOREIGN KEY ("bankAssignmentId") REFERENCES "BankAssignment" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CashCount" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "cashBookId" TEXT NOT NULL,
    "countDate" DATETIME NOT NULL,
    "countedCents" INTEGER NOT NULL,
    "bookBalanceCents" INTEGER NOT NULL,
    "differenceCents" INTEGER NOT NULL,
    "differenceEntryId" TEXT,
    "note" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CashCount_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CashCount_cashBookId_fkey" FOREIGN KEY ("cashBookId") REFERENCES "CashBook" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CashCount_differenceEntryId_fkey" FOREIGN KEY ("differenceEntryId") REFERENCES "CashEntry" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- AlterTable (additiv statt Tabellenneubau: Bestand wird nicht umkopiert)
ALTER TABLE "BankStatementImport" ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'NORMAL';
ALTER TABLE "BankStatementImport" ADD COLUMN "sourceSha256" TEXT;
ALTER TABLE "BankStatementImport" ADD COLUMN "archiveJson" TEXT;
ALTER TABLE "BankStatementImport" ADD COLUMN "debitsIncluded" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "BankTransaction" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'REGULAR';

-- CreateIndex
CREATE INDEX "BankStatementBalance_orgId_accountIban_balanceDate_idx" ON "BankStatementBalance"("orgId", "accountIban", "balanceDate");

-- CreateIndex
CREATE INDEX "BankStatementBalance_importId_idx" ON "BankStatementBalance"("importId");

-- CreateIndex
CREATE UNIQUE INDEX "BankAssignment_incomingPaymentId_key" ON "BankAssignment"("incomingPaymentId");

-- CreateIndex
CREATE UNIQUE INDEX "BankAssignment_journalEntryId_key" ON "BankAssignment"("journalEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "BankAssignment_refAssignmentId_key" ON "BankAssignment"("refAssignmentId");

-- CreateIndex
CREATE INDEX "BankAssignment_orgId_transactionId_idx" ON "BankAssignment"("orgId", "transactionId");

-- CreateIndex
CREATE INDEX "BankAssignment_orgId_incomingInvoiceId_idx" ON "BankAssignment"("orgId", "incomingInvoiceId");

-- CreateIndex
CREATE INDEX "BankAssignment_counterpartTransactionId_idx" ON "BankAssignment"("counterpartTransactionId");

-- CreateIndex
CREATE INDEX "BankRule_orgId_active_idx" ON "BankRule"("orgId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "BankRuleHit_assignmentId_key" ON "BankRuleHit"("assignmentId");

-- CreateIndex
CREATE INDEX "BankRuleHit_orgId_transactionId_idx" ON "BankRuleHit"("orgId", "transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "BankRuleHit_ruleId_transactionId_outcome_key" ON "BankRuleHit"("ruleId", "transactionId", "outcome");

-- CreateIndex
CREATE UNIQUE INDEX "CashBook_ledgerAccountId_key" ON "CashBook"("ledgerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "CashBook_orgId_name_key" ON "CashBook"("orgId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "CashEntry_journalEntryId_key" ON "CashEntry"("journalEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "CashEntry_reversesCashEntryId_key" ON "CashEntry"("reversesCashEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "CashEntry_bankAssignmentId_key" ON "CashEntry"("bankAssignmentId");

-- CreateIndex
CREATE INDEX "CashEntry_orgId_cashBookId_entryDate_idx" ON "CashEntry"("orgId", "cashBookId", "entryDate");

-- CreateIndex
CREATE UNIQUE INDEX "CashEntry_cashBookId_seq_key" ON "CashEntry"("cashBookId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "CashCount_differenceEntryId_key" ON "CashCount"("differenceEntryId");

-- CreateIndex
CREATE INDEX "CashCount_orgId_cashBookId_countDate_idx" ON "CashCount"("orgId", "cashBookId", "countDate");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerAccount_orgId_iban_key" ON "LedgerAccount"("orgId", "iban");

