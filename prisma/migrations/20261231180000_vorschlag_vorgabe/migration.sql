-- Lernende Buchungsvorschlaege: feste Vorgabe und Stichtag "vergessen" je Lieferant. Neue Tabelle, Bestand unveraendert.
-- CreateTable
CREATE TABLE "IncomingSupplierRule" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "categoryKey" TEXT,
    "taxCode" TEXT,
    "forgetBefore" DATETIME,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "IncomingSupplierRule_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "IncomingSupplierRule_orgId_kind_key_key" ON "IncomingSupplierRule"("orgId", "kind", "key");

