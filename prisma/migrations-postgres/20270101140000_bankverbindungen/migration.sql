-- Bankverbindungen: Art des Zugangs, verschluesselte Zugangsdaten des Dienstes, Freigabe und Stand je Konto sowie aufgeteilte Kassenbucheintraege. Nur neue Spalten, Bestandsdaten bleiben unberuehrt.
-- AlterTable
ALTER TABLE "BankConnection" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'FINTS';
ALTER TABLE "BankConnection" ADD COLUMN "secretEnc" TEXT;

-- AlterTable
ALTER TABLE "BankConnectionAccount" ADD COLUMN "externalId" TEXT;
ALTER TABLE "BankConnectionAccount" ADD COLUMN "bankName" TEXT;
ALTER TABLE "BankConnectionAccount" ADD COLUMN "consentUntil" TIMESTAMP(3);
ALTER TABLE "BankConnectionAccount" ADD COLUMN "balanceCents" INTEGER;
ALTER TABLE "BankConnectionAccount" ADD COLUMN "balanceAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "CashEntry" ADD COLUMN "splitJson" TEXT;
