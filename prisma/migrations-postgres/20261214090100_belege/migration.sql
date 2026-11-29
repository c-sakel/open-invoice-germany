-- Belege: Belegtyp an der Eingangsrechnung, Ausleseprotokoll (append-only) und KI-Einstellungen je Firma. Nur additiv.

-- AlterTable
ALTER TABLE "IncomingInvoice" ADD COLUMN     "docType" TEXT NOT NULL DEFAULT 'INVOICE';

-- Bestehende E-Rechnungen mit Gutschrift-Dokumenttyp (BT-3) erhalten den Belegtyp CREDIT_NOTE, wie bei einer Neuannahme derselben Datei.
UPDATE "IncomingInvoice" SET "docType" = 'CREDIT_NOTE'
 WHERE "kind" IN ('EINVOICE', 'HYBRID') AND "typeCode" IN ('381', '261', '262', '296', '308', '396', '420', '458', '532');

-- CreateTable
CREATE TABLE "IncomingExtraction" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "incomingInvoiceId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "suggestionJson" TEXT,
    "hintsJson" TEXT NOT NULL DEFAULT '[]',
    "model" TEXT,
    "endpointHost" TEXT,
    "pages" INTEGER NOT NULL DEFAULT 0,
    "bytesSent" INTEGER NOT NULL DEFAULT 0,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "trigger" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IncomingExtraction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExtractionSettings" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "autoExtract" BOOLEAN NOT NULL DEFAULT false,
    "endpointUrl" TEXT,
    "model" TEXT,
    "apiKeyEnc" TEXT,
    "dailyLimit" INTEGER NOT NULL DEFAULT 50,
    "maxPages" INTEGER NOT NULL DEFAULT 3,
    "privacyAcceptedAt" TIMESTAMP(3),
    "privacyAcceptedBy" TEXT,
    "credentialsChangedAt" TIMESTAMP(3),
    "lastTestAt" TIMESTAMP(3),
    "lastTestOk" BOOLEAN,
    "lastTestError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExtractionSettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IncomingExtraction_orgId_source_createdAt_idx" ON "IncomingExtraction"("orgId", "source", "createdAt");

-- CreateIndex
CREATE INDEX "IncomingExtraction_incomingInvoiceId_createdAt_idx" ON "IncomingExtraction"("incomingInvoiceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ExtractionSettings_orgId_key" ON "ExtractionSettings"("orgId");

-- AddForeignKey
ALTER TABLE "IncomingExtraction" ADD CONSTRAINT "IncomingExtraction_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomingExtraction" ADD CONSTRAINT "IncomingExtraction_incomingInvoiceId_fkey" FOREIGN KEY ("incomingInvoiceId") REFERENCES "IncomingInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExtractionSettings" ADD CONSTRAINT "ExtractionSettings_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
