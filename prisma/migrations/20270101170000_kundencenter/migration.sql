-- Kundencenter und Bankabgleich: Angebote im Kundenportal (an), Abfrage der Postleitzahl (aus) mit Zaehler je Link, Verweis auf schon eingetragene Zahlungen, Vorgangsnummer bei PayPal. Keine neue Tabelle, Bestandsdaten bleiben unberuehrt.
-- AlterTable
ALTER TABLE "CustomerPortalSettings" ADD COLUMN "showQuotes" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "CustomerPortalSettings" ADD COLUMN "requirePostalCode" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "CustomerPortalLink" ADD COLUMN "postalFails" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "CustomerPortalLink" ADD COLUMN "postalLockedUntil" DATETIME;

-- AlterTable
ALTER TABLE "BankAssignment" ADD COLUMN "recordedKey" TEXT;

-- AlterTable
ALTER TABLE "PaymentProviderAttempt" ADD COLUMN "paypalRef" TEXT;

-- CreateIndex
CREATE INDEX "BankAssignment_orgId_recordedKey_idx" ON "BankAssignment"("orgId", "recordedKey");

-- CreateIndex
CREATE INDEX "PaymentProviderAttempt_orgId_paypalRef_idx" ON "PaymentProviderAttempt"("orgId", "paypalRef");
