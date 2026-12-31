-- Belege in Fremdwaehrung: Kurs am Eingangsbeleg und Kursdifferenz an der Zahlung. Bestand bleibt unveraendert
-- (kein Kurs, Kursdifferenz 0).
-- AlterTable
ALTER TABLE "IncomingInvoice" ADD COLUMN "fxCurrency" TEXT;
ALTER TABLE "IncomingInvoice" ADD COLUMN "fxRateMicros" INTEGER;
ALTER TABLE "IncomingInvoice" ADD COLUMN "fxRateDate" DATETIME;
ALTER TABLE "IncomingInvoice" ADD COLUMN "fxRateSource" TEXT;

-- AlterTable
ALTER TABLE "IncomingPayment" ADD COLUMN "fxDifferenceCents" INTEGER NOT NULL DEFAULT 0;
