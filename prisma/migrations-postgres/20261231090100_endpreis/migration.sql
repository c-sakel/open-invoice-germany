-- Produktpreis als Endpreis kennzeichnen (Kleinunternehmer § 19 UStG). Nur additiv, kein Preis aendert sich.
-- Kleinunternehmer haben den Preis schon bisher unveraendert auf ihren Belegen: er ist der Endpreis.
ALTER TABLE "Product" ADD COLUMN "priceIncludesTax" BOOLEAN NOT NULL DEFAULT false;
UPDATE "Product" SET "priceIncludesTax" = true
WHERE "orgId" IN (SELECT "id" FROM "Organization" WHERE "smallBusiness" = true OR "defaultTaxScheme" = 'KLEINUNTERNEHMER');
