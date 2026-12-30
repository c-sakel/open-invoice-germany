-- DATEV-Stapel aus dem Journal. Nur additiv, bestehende Exporte bleiben Laeufe der Ausgangsseite (DOCUMENT).
ALTER TABLE "DatevExport" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'DOCUMENT';
ALTER TABLE "JournalExportItem" ADD COLUMN "handoverKey" TEXT;
ALTER TABLE "AccountingSettings" ADD COLUMN "collectiveCreditorAccount" INTEGER;
ALTER TABLE "Customer" ADD COLUMN "datevCreditorAccount" INTEGER;
CREATE UNIQUE INDEX "JournalExportItem_handoverKey_key" ON "JournalExportItem"("handoverKey");
CREATE UNIQUE INDEX "Customer_orgId_datevCreditorAccount_key" ON "Customer"("orgId", "datevCreditorAccount");
