-- Lernende Buchungsvorschlaege: feste Vorgabe und Stichtag "vergessen" je Lieferant. Neue Tabelle, Bestand unveraendert.
-- CreateTable
CREATE TABLE "IncomingSupplierRule" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "categoryKey" TEXT,
    "taxCode" TEXT,
    "forgetBefore" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IncomingSupplierRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "IncomingSupplierRule_orgId_kind_key_key" ON "IncomingSupplierRule"("orgId", "kind", "key");

-- AddForeignKey
ALTER TABLE "IncomingSupplierRule" ADD CONSTRAINT "IncomingSupplierRule_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

