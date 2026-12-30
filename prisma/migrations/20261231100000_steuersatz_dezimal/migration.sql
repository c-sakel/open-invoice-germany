-- Steuersaetze mit bis zu zwei Nachkommastellen (z. B. 25,5 %): Spaltentyp INTEGER -> REAL. Kein Wert aendert sich, 19 bleibt 19.
-- SQLite kann den Spaltentyp nicht aendern, deshalb werden die sechs Tabellen neu angelegt und kopiert (Indizes und Fremdschluessel wie zuvor).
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Product_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Product" ("articleNumber", "createdAt", "description", "differential", "id", "isArchived", "name", "netPriceCents", "orgId", "ossCategory", "priceIncludesTax", "taxCategory", "taxRate", "unit", "updatedAt") SELECT "articleNumber", "createdAt", "description", "differential", "id", "isArchived", "name", "netPriceCents", "orgId", "ossCategory", "priceIncludesTax", "taxCategory", "taxRate", "unit", "updatedAt" FROM "Product";
DROP TABLE "Product";
ALTER TABLE "new_Product" RENAME TO "Product";
CREATE INDEX "Product_orgId_idx" ON "Product"("orgId");
CREATE INDEX "Product_orgId_updatedAt_idx" ON "Product"("orgId", "updatedAt");
CREATE INDEX "Product_orgId_articleNumber_idx" ON "Product"("orgId", "articleNumber");
CREATE TABLE "new_QuoteLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "quoteId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "lineType" TEXT NOT NULL DEFAULT 'ITEM',
    "description" TEXT NOT NULL,
    "descriptionLong" TEXT,
    "articleNumber" TEXT,
    "quantityMilli" INTEGER NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'C62',
    "unitNetPriceCents" INTEGER NOT NULL,
    "taxRate" REAL NOT NULL,
    "taxCategory" TEXT NOT NULL DEFAULT 'S',
    "discountPermille" INTEGER NOT NULL DEFAULT 0,
    "discountCents" INTEGER NOT NULL DEFAULT 0,
    "lineNetCents" INTEGER NOT NULL,
    "ossCategory" TEXT,
    "unitNetPriceMilliCents" INTEGER,
    CONSTRAINT "QuoteLine_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_QuoteLine" ("articleNumber", "description", "descriptionLong", "discountCents", "discountPermille", "id", "lineNetCents", "lineType", "ossCategory", "position", "quantityMilli", "quoteId", "taxCategory", "taxRate", "unit", "unitNetPriceCents", "unitNetPriceMilliCents") SELECT "articleNumber", "description", "descriptionLong", "discountCents", "discountPermille", "id", "lineNetCents", "lineType", "ossCategory", "position", "quantityMilli", "quoteId", "taxCategory", "taxRate", "unit", "unitNetPriceCents", "unitNetPriceMilliCents" FROM "QuoteLine";
DROP TABLE "QuoteLine";
ALTER TABLE "new_QuoteLine" RENAME TO "QuoteLine";
CREATE INDEX "QuoteLine_quoteId_idx" ON "QuoteLine"("quoteId");
CREATE TABLE "new_FinalInvoiceDeduction" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "finalInvoiceId" TEXT NOT NULL,
    "downpaymentInvoiceId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "issueDate" DATETIME NOT NULL,
    "netCents" INTEGER NOT NULL,
    "taxCents" INTEGER NOT NULL,
    "grossCents" INTEGER NOT NULL,
    "taxRate" REAL NOT NULL,
    "taxCategory" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FinalInvoiceDeduction_finalInvoiceId_fkey" FOREIGN KEY ("finalInvoiceId") REFERENCES "Invoice" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "FinalInvoiceDeduction_downpaymentInvoiceId_fkey" FOREIGN KEY ("downpaymentInvoiceId") REFERENCES "Invoice" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_FinalInvoiceDeduction" ("createdAt", "downpaymentInvoiceId", "finalInvoiceId", "grossCents", "id", "issueDate", "netCents", "number", "taxCategory", "taxCents", "taxRate") SELECT "createdAt", "downpaymentInvoiceId", "finalInvoiceId", "grossCents", "id", "issueDate", "netCents", "number", "taxCategory", "taxCents", "taxRate" FROM "FinalInvoiceDeduction";
DROP TABLE "FinalInvoiceDeduction";
ALTER TABLE "new_FinalInvoiceDeduction" RENAME TO "FinalInvoiceDeduction";
CREATE INDEX "FinalInvoiceDeduction_finalInvoiceId_idx" ON "FinalInvoiceDeduction"("finalInvoiceId");
CREATE UNIQUE INDEX "FinalInvoiceDeduction_finalInvoiceId_downpaymentInvoiceId_taxRate_taxCategory_key" ON "FinalInvoiceDeduction"("finalInvoiceId", "downpaymentInvoiceId", "taxRate", "taxCategory");
CREATE TABLE "new_InvoiceLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "invoiceId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "lineType" TEXT NOT NULL DEFAULT 'ITEM',
    "productId" TEXT,
    "description" TEXT NOT NULL,
    "descriptionLong" TEXT,
    "articleNumber" TEXT,
    "quantityMilli" INTEGER NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'C62',
    "unitNetPriceCents" INTEGER NOT NULL,
    "taxRate" REAL NOT NULL,
    "taxCategory" TEXT NOT NULL DEFAULT 'S',
    "discountPermille" INTEGER NOT NULL DEFAULT 0,
    "discountCents" INTEGER NOT NULL DEFAULT 0,
    "lineNetCents" INTEGER NOT NULL,
    "sourceLineId" TEXT,
    "ossCategory" TEXT,
    "unitNetPriceMilliCents" INTEGER,
    "servicePeriodStart" DATETIME,
    "servicePeriodEnd" DATETIME,
    "recurringInvoiceId" TEXT,
    CONSTRAINT "InvoiceLine_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_InvoiceLine" ("articleNumber", "description", "descriptionLong", "discountCents", "discountPermille", "id", "invoiceId", "lineNetCents", "lineType", "ossCategory", "position", "productId", "quantityMilli", "recurringInvoiceId", "servicePeriodEnd", "servicePeriodStart", "sourceLineId", "taxCategory", "taxRate", "unit", "unitNetPriceCents", "unitNetPriceMilliCents") SELECT "articleNumber", "description", "descriptionLong", "discountCents", "discountPermille", "id", "invoiceId", "lineNetCents", "lineType", "ossCategory", "position", "productId", "quantityMilli", "recurringInvoiceId", "servicePeriodEnd", "servicePeriodStart", "sourceLineId", "taxCategory", "taxRate", "unit", "unitNetPriceCents", "unitNetPriceMilliCents" FROM "InvoiceLine";
DROP TABLE "InvoiceLine";
ALTER TABLE "new_InvoiceLine" RENAME TO "InvoiceLine";
CREATE INDEX "InvoiceLine_invoiceId_idx" ON "InvoiceLine"("invoiceId");
CREATE TABLE "new_RecurringInvoiceLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "recurringInvoiceId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "quantityMilli" INTEGER NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'C62',
    "unitNetPriceCents" INTEGER NOT NULL,
    "taxRate" REAL NOT NULL,
    "taxCategory" TEXT NOT NULL DEFAULT 'S',
    "discountPermille" INTEGER NOT NULL DEFAULT 0,
    "ossCategory" TEXT,
    "lineType" TEXT NOT NULL DEFAULT 'ITEM',
    "productId" TEXT,
    "descriptionLong" TEXT,
    "articleNumber" TEXT,
    "discountCents" INTEGER NOT NULL DEFAULT 0,
    "unitNetPriceMilliCents" INTEGER,
    "billing" TEXT NOT NULL DEFAULT 'FIXED',
    "usageUnitLabel" TEXT,
    CONSTRAINT "RecurringInvoiceLine_recurringInvoiceId_fkey" FOREIGN KEY ("recurringInvoiceId") REFERENCES "RecurringInvoice" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_RecurringInvoiceLine" ("articleNumber", "billing", "description", "descriptionLong", "discountCents", "discountPermille", "id", "lineType", "ossCategory", "position", "productId", "quantityMilli", "recurringInvoiceId", "taxCategory", "taxRate", "unit", "unitNetPriceCents", "unitNetPriceMilliCents", "usageUnitLabel") SELECT "articleNumber", "billing", "description", "descriptionLong", "discountCents", "discountPermille", "id", "lineType", "ossCategory", "position", "productId", "quantityMilli", "recurringInvoiceId", "taxCategory", "taxRate", "unit", "unitNetPriceCents", "unitNetPriceMilliCents", "usageUnitLabel" FROM "RecurringInvoiceLine";
DROP TABLE "RecurringInvoiceLine";
ALTER TABLE "new_RecurringInvoiceLine" RENAME TO "RecurringInvoiceLine";
CREATE INDEX "RecurringInvoiceLine_recurringInvoiceId_idx" ON "RecurringInvoiceLine"("recurringInvoiceId");
CREATE TABLE "new_DeliveryNoteLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "deliveryNoteId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "sourceType" TEXT,
    "sourceId" TEXT,
    "sourceLineId" TEXT,
    "description" TEXT NOT NULL,
    "articleNumber" TEXT,
    "quantityMilli" INTEGER NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'C62',
    "unitNetPriceCents" INTEGER,
    "taxRate" REAL,
    CONSTRAINT "DeliveryNoteLine_deliveryNoteId_fkey" FOREIGN KEY ("deliveryNoteId") REFERENCES "DeliveryNote" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_DeliveryNoteLine" ("articleNumber", "deliveryNoteId", "description", "id", "position", "quantityMilli", "sourceId", "sourceLineId", "sourceType", "taxRate", "unit", "unitNetPriceCents") SELECT "articleNumber", "deliveryNoteId", "description", "id", "position", "quantityMilli", "sourceId", "sourceLineId", "sourceType", "taxRate", "unit", "unitNetPriceCents" FROM "DeliveryNoteLine";
DROP TABLE "DeliveryNoteLine";
ALTER TABLE "new_DeliveryNoteLine" RENAME TO "DeliveryNoteLine";
CREATE INDEX "DeliveryNoteLine_deliveryNoteId_idx" ON "DeliveryNoteLine"("deliveryNoteId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

