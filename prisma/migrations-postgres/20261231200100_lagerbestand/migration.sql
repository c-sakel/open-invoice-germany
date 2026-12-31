-- Lagerbestand: Lagerorte, unveraenderliche Bewegungen und Lagerfelder am Artikel (Standard aus). Angebots- und
-- Lieferscheinpositionen merken sich den Artikel; Bestand bleibt NULL und bucht deshalb nichts nach.
-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "defaultLocationId" TEXT,
ADD COLUMN     "gtin" TEXT,
ADD COLUMN     "minStockMilli" INTEGER,
ADD COLUMN     "trackStock" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "QuoteLine" ADD COLUMN     "productId" TEXT;

-- AlterTable
ALTER TABLE "DeliveryNoteLine" ADD COLUMN     "productId" TEXT;

-- CreateTable
CREATE TABLE "StorageLocation" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "note" TEXT,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StorageLocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockMovement" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "locationId" TEXT,
    "quantityMilli" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "invoiceId" TEXT,
    "originLineId" TEXT,
    "transferId" TEXT,
    "dedupeKey" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockMovement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StorageLocation_orgId_code_key" ON "StorageLocation"("orgId", "code");

-- CreateIndex
CREATE INDEX "StockMovement_orgId_productId_occurredAt_idx" ON "StockMovement"("orgId", "productId", "occurredAt");

-- CreateIndex
CREATE INDEX "StockMovement_orgId_locationId_idx" ON "StockMovement"("orgId", "locationId");

-- CreateIndex
CREATE INDEX "StockMovement_originLineId_idx" ON "StockMovement"("originLineId");

-- CreateIndex
CREATE UNIQUE INDEX "StockMovement_orgId_dedupeKey_key" ON "StockMovement"("orgId", "dedupeKey");

-- CreateIndex
CREATE INDEX "Product_orgId_gtin_idx" ON "Product"("orgId", "gtin");

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_defaultLocationId_fkey" FOREIGN KEY ("defaultLocationId") REFERENCES "StorageLocation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StorageLocation" ADD CONSTRAINT "StorageLocation_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "StorageLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

