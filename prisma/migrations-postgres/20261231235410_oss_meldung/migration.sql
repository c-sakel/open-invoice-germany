-- One-Stop-Shop (§ 18j UStG): Beginn und Voreinstellung, Entscheidungen zu einzelnen Rechnungen, als abgegeben markierte Meldungen.
-- AlterTable
ALTER TABLE "DocumentSettings" ADD COLUMN     "ossDefaultKind" TEXT NOT NULL DEFAULT 'SERVICE',
ADD COLUMN     "ossSince" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "OssInvoiceDecision" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OssInvoiceDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OssReturn" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "quarter" INTEGER NOT NULL,
    "valuesJson" TEXT NOT NULL,
    "valuesSha256" TEXT NOT NULL,
    "submittedBy" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OssReturn_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OssInvoiceDecision_invoiceId_key" ON "OssInvoiceDecision"("invoiceId");

-- CreateIndex
CREATE INDEX "OssInvoiceDecision_orgId_idx" ON "OssInvoiceDecision"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "OssReturn_orgId_year_quarter_key" ON "OssReturn"("orgId", "year", "quarter");

-- AddForeignKey
ALTER TABLE "OssInvoiceDecision" ADD CONSTRAINT "OssInvoiceDecision_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OssReturn" ADD CONSTRAINT "OssReturn_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
