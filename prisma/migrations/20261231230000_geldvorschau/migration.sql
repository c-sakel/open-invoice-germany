-- Geldvorschau: regelmaessige Ausgaben mit ihren Terminen, Sammler fuer SEPA-Ueberweisungsdateien und der von Hand
-- eingetragene Kontostand. Nur neue Tabellen; die beiden neuen Benachrichtigungen werden bei bestehenden Firmen eingeschaltet.
-- CreateTable
CREATE TABLE "RecurringExpense" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "interval" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "toleranceBp" INTEGER NOT NULL DEFAULT 1500,
    "anchorDay" INTEGER NOT NULL,
    "firstDue" DATETIME NOT NULL,
    "receiptExpected" BOOLEAN NOT NULL DEFAULT true,
    "supplierContactId" TEXT,
    "supplierVatId" TEXT,
    "supplierIbanHash" TEXT,
    "supplierName" TEXT,
    "cancelNote" TEXT,
    "remindOn" DATETIME,
    "reminderDoneAt" DATETIME,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "RecurringExpense_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RecurringExpenseOccurrence" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "dueOn" DATETIME NOT NULL,
    "incomingInvoiceId" TEXT,
    "transactionId" TEXT,
    "skippedAt" DATETIME,
    "skippedBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "RecurringExpenseOccurrence_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "RecurringExpense" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "RecurringExpenseOccurrence_incomingInvoiceId_fkey" FOREIGN KEY ("incomingInvoiceId") REFERENCES "IncomingInvoice" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "RecurringExpenseOccurrence_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "BankTransaction" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PaymentOrder" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PREPARED',
    "requestKey" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "executionDate" DATETIME NOT NULL,
    "debtorName" TEXT NOT NULL,
    "debtorIban" TEXT NOT NULL,
    "debtorBic" TEXT,
    "itemCount" INTEGER NOT NULL,
    "totalCents" INTEGER NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileXml" TEXT NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revertedBy" TEXT,
    "revertedAt" DATETIME,
    CONSTRAINT "PaymentOrder_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PaymentOrderItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "incomingInvoiceId" TEXT NOT NULL,
    "activeKey" TEXT,
    "position" INTEGER NOT NULL,
    "creditorName" TEXT NOT NULL,
    "creditorIban" TEXT NOT NULL,
    "remittance" TEXT NOT NULL,
    "endToEndId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "skontoCents" INTEGER NOT NULL DEFAULT 0,
    "ibanConfirmed" BOOLEAN NOT NULL DEFAULT false,
    "releasedBy" TEXT,
    "releasedAt" DATETIME,
    CONSTRAINT "PaymentOrderItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "PaymentOrder" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PaymentOrderItem_incomingInvoiceId_fkey" FOREIGN KEY ("incomingInvoiceId") REFERENCES "IncomingInvoice" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CashForecastSettings" (
    "orgId" TEXT NOT NULL PRIMARY KEY,
    "manualBalanceCents" INTEGER NOT NULL,
    "manualBalanceOn" DATETIME NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CashForecastSettings_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "RecurringExpense_orgId_status_idx" ON "RecurringExpense"("orgId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "RecurringExpenseOccurrence_incomingInvoiceId_key" ON "RecurringExpenseOccurrence"("incomingInvoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "RecurringExpenseOccurrence_transactionId_key" ON "RecurringExpenseOccurrence"("transactionId");

-- CreateIndex
CREATE INDEX "RecurringExpenseOccurrence_orgId_dueOn_idx" ON "RecurringExpenseOccurrence"("orgId", "dueOn");

-- CreateIndex
CREATE UNIQUE INDEX "RecurringExpenseOccurrence_expenseId_dueOn_key" ON "RecurringExpenseOccurrence"("expenseId", "dueOn");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentOrder_messageId_key" ON "PaymentOrder"("messageId");

-- CreateIndex
CREATE INDEX "PaymentOrder_orgId_createdAt_idx" ON "PaymentOrder"("orgId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentOrder_orgId_requestKey_key" ON "PaymentOrder"("orgId", "requestKey");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentOrderItem_activeKey_key" ON "PaymentOrderItem"("activeKey");

-- CreateIndex
CREATE INDEX "PaymentOrderItem_orgId_incomingInvoiceId_idx" ON "PaymentOrderItem"("orgId", "incomingInvoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentOrderItem_orderId_position_key" ON "PaymentOrderItem"("orderId", "position");

UPDATE "NotificationSettings"
SET "enabledTypesJson" = CASE
  WHEN "enabledTypesJson" = '[]' THEN '["EXPENSE_MISSING"]'
  ELSE SUBSTR("enabledTypesJson", 1, LENGTH("enabledTypesJson") - 1) || ',"EXPENSE_MISSING"]'
END
WHERE "enabledTypesJson" LIKE '[%]' AND "enabledTypesJson" NOT LIKE '%"EXPENSE_MISSING"%';

UPDATE "NotificationSettings"
SET "enabledTypesJson" = CASE
  WHEN "enabledTypesJson" = '[]' THEN '["EXPENSE_REMINDER"]'
  ELSE SUBSTR("enabledTypesJson", 1, LENGTH("enabledTypesJson") - 1) || ',"EXPENSE_REMINDER"]'
END
WHERE "enabledTypesJson" LIKE '[%]' AND "enabledTypesJson" NOT LIKE '%"EXPENSE_REMINDER"%';
