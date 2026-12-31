-- Belege in Fremdwaehrung: Kurs am Eingangsbeleg und Kursdifferenz an der Zahlung. Bestand bleibt unveraendert
-- (kein Kurs, Kursdifferenz 0).
-- AlterTable
ALTER TABLE "IncomingInvoice" ADD COLUMN     "fxCurrency" TEXT,
ADD COLUMN     "fxRateDate" TIMESTAMP(3),
ADD COLUMN     "fxRateMicros" INTEGER,
ADD COLUMN     "fxRateSource" TEXT;

-- AlterTable
ALTER TABLE "IncomingPayment" ADD COLUMN     "fxDifferenceCents" INTEGER NOT NULL DEFAULT 0;
