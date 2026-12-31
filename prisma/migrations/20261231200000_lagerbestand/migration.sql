-- Lagerbestand: Lagerorte, unveraenderliche Bewegungen und Lagerfelder am Artikel (Standard aus). Angebots- und
-- Lieferscheinpositionen merken sich den Artikel; Bestand bleibt NULL und bucht deshalb nichts nach.
-- AlterTable
ALTER TABLE "QuoteLine" ADD COLUMN "productId" TEXT;

-- AlterTable
ALTER TABLE "DeliveryNoteLine" ADD COLUMN "productId" TEXT;

-- CreateTable
CREATE TABLE "StorageLocation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "note" TEXT,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "StorageLocation_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "StockMovement" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "locationId" TEXT,
    "quantityMilli" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "invoiceId" TEXT,
    "originLineId" TEXT,
    "transferId" TEXT,
    "dedupeKey" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StockMovement_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StockMovement_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "StockMovement_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "StorageLocation" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Product" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "articleNumber" TEXT,
    "unit" TEXT NOT NULL DEFAULT 'C62',
    "netPriceCents" INTEGER NOT NULL,
    "priceIncludesTax" BOOLEAN NOT NULL DEFAULT false,
    "taxRate" REAL NOT NULL DEFAULT 19,
    "taxCategory" TEXT NOT NULL DEFAULT 'S',
    "differential" BOOLEAN NOT NULL DEFAULT false,
    "ossCategory" TEXT NOT NULL DEFAULT 'NONE',
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "gtin" TEXT,
    "trackStock" BOOLEAN NOT NULL DEFAULT false,
    "minStockMilli" INTEGER,
    "defaultLocationId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Product_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Product_defaultLocationId_fkey" FOREIGN KEY ("defaultLocationId") REFERENCES "StorageLocation" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Product" ("articleNumber", "createdAt", "description", "differential", "id", "isArchived", "name", "netPriceCents", "orgId", "ossCategory", "priceIncludesTax", "taxCategory", "taxRate", "unit", "updatedAt") SELECT "articleNumber", "createdAt", "description", "differential", "id", "isArchived", "name", "netPriceCents", "orgId", "ossCategory", "priceIncludesTax", "taxCategory", "taxRate", "unit", "updatedAt" FROM "Product";
DROP TABLE "Product";
ALTER TABLE "new_Product" RENAME TO "Product";
CREATE INDEX "Product_orgId_idx" ON "Product"("orgId");
CREATE INDEX "Product_orgId_updatedAt_idx" ON "Product"("orgId", "updatedAt");
CREATE INDEX "Product_orgId_articleNumber_idx" ON "Product"("orgId", "articleNumber");
CREATE INDEX "Product_orgId_gtin_idx" ON "Product"("orgId", "gtin");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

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

