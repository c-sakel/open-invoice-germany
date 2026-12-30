-- Steuersaetze mit bis zu zwei Nachkommastellen (z. B. 25,5 %): Spaltentyp integer -> double precision. Kein Wert aendert sich, 19 bleibt 19.
-- AlterTable
ALTER TABLE "Product" ALTER COLUMN "taxRate" SET DEFAULT 19,
ALTER COLUMN "taxRate" SET DATA TYPE DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "QuoteLine" ALTER COLUMN "taxRate" SET DATA TYPE DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "FinalInvoiceDeduction" ALTER COLUMN "taxRate" SET DATA TYPE DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "InvoiceLine" ALTER COLUMN "taxRate" SET DATA TYPE DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "RecurringInvoiceLine" ALTER COLUMN "taxRate" SET DATA TYPE DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "DeliveryNoteLine" ALTER COLUMN "taxRate" SET DATA TYPE DOUBLE PRECISION;

