-- Onlineshops: vier neue Tabellen (Verbindung, Bestellung, Erstattung, Protokoll) und zwei leere Spalten an der Einnahme (Land des Kaeufers, One-Stop-Shop). Bestandsdaten bleiben unberuehrt.
-- AlterTable
ALTER TABLE "ExternalIncome" ADD COLUMN     "buyerCountry" TEXT,
ADD COLUMN     "ossKind" TEXT;

-- CreateTable
CREATE TABLE "ShopConnection" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SETUP',
    "host" TEXT,
    "configJson" TEXT NOT NULL DEFAULT '{}',
    "secretsEnc" TEXT,
    "tokenEnc" TEXT,
    "testedAt" TIMESTAMP(3),
    "mode" TEXT,
    "invoiceAction" TEXT NOT NULL DEFAULT 'DRAFT',
    "sendMail" BOOLEAN NOT NULL DEFAULT false,
    "incomeGrouping" TEXT NOT NULL DEFAULT 'SINGLE',
    "autoBook" BOOLEAN NOT NULL DEFAULT false,
    "recordPayments" BOOLEAN NOT NULL DEFAULT true,
    "goodsKind" TEXT NOT NULL DEFAULT 'GOODS',
    "syncProducts" BOOLEAN NOT NULL DEFAULT false,
    "deductStock" BOOLEAN NOT NULL DEFAULT false,
    "importFrom" TIMESTAMP(3),
    "syncedUntil" TIMESTAMP(3),
    "productsAt" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),
    "lastRunOk" BOOLEAN,
    "lastRunError" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShopConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShopOrder" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "orderedAt" TIMESTAMP(3) NOT NULL,
    "paidAt" TIMESTAMP(3),
    "externalStatus" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "netCents" INTEGER NOT NULL,
    "taxCents" INTEGER NOT NULL,
    "grossCents" INTEGER NOT NULL,
    "buyerName" TEXT,
    "buyerCountry" TEXT,
    "paymentLabel" TEXT,
    "paymentMethod" TEXT,
    "transactionId" TEXT,
    "feeCents" INTEGER,
    "dataJson" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'OPEN',
    "reasonCode" TEXT,
    "reasonText" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "invoiceId" TEXT,
    "incomeId" TEXT,
    "paymentAt" TIMESTAMP(3),
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShopOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShopRefund" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "refundedAt" TIMESTAMP(3) NOT NULL,
    "grossCents" INTEGER NOT NULL,
    "dataJson" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'OPEN',
    "reasonCode" TEXT,
    "reasonText" TEXT,
    "creditInvoiceId" TEXT,
    "incomeId" TEXT,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShopRefund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShopRun" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    "errorCode" TEXT,
    "ordersRead" INTEGER NOT NULL DEFAULT 0,
    "ordersNew" INTEGER NOT NULL DEFAULT 0,
    "done" INTEGER NOT NULL DEFAULT 0,
    "review" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ShopRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ShopConnection_orgId_status_idx" ON "ShopConnection"("orgId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ShopOrder_invoiceId_key" ON "ShopOrder"("invoiceId");

-- CreateIndex
CREATE INDEX "ShopOrder_orgId_state_idx" ON "ShopOrder"("orgId", "state");

-- CreateIndex
CREATE INDEX "ShopOrder_connectionId_orderedAt_idx" ON "ShopOrder"("connectionId", "orderedAt");

-- CreateIndex
CREATE INDEX "ShopOrder_incomeId_idx" ON "ShopOrder"("incomeId");

-- CreateIndex
CREATE UNIQUE INDEX "ShopOrder_connectionId_externalId_key" ON "ShopOrder"("connectionId", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "ShopRefund_creditInvoiceId_key" ON "ShopRefund"("creditInvoiceId");

-- CreateIndex
CREATE INDEX "ShopRefund_orgId_state_idx" ON "ShopRefund"("orgId", "state");

-- CreateIndex
CREATE INDEX "ShopRefund_incomeId_idx" ON "ShopRefund"("incomeId");

-- CreateIndex
CREATE UNIQUE INDEX "ShopRefund_orderId_externalId_key" ON "ShopRefund"("orderId", "externalId");

-- CreateIndex
CREATE INDEX "ShopRun_connectionId_startedAt_idx" ON "ShopRun"("connectionId", "startedAt");

-- AddForeignKey
ALTER TABLE "ShopConnection" ADD CONSTRAINT "ShopConnection_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopOrder" ADD CONSTRAINT "ShopOrder_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopOrder" ADD CONSTRAINT "ShopOrder_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "ShopConnection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopOrder" ADD CONSTRAINT "ShopOrder_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopOrder" ADD CONSTRAINT "ShopOrder_incomeId_fkey" FOREIGN KEY ("incomeId") REFERENCES "ExternalIncome"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopRefund" ADD CONSTRAINT "ShopRefund_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopRefund" ADD CONSTRAINT "ShopRefund_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "ShopOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopRefund" ADD CONSTRAINT "ShopRefund_creditInvoiceId_fkey" FOREIGN KEY ("creditInvoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopRefund" ADD CONSTRAINT "ShopRefund_incomeId_fkey" FOREIGN KEY ("incomeId") REFERENCES "ExternalIncome"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopRun" ADD CONSTRAINT "ShopRun_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopRun" ADD CONSTRAINT "ShopRun_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "ShopConnection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

