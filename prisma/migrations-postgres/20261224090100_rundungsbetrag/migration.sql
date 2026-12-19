-- Rundungsbetrag (EN 16931 BT-114) an der Rechnung. Nur additiv; Bestand bleibt 0 (kein Rundungsbetrag).
ALTER TABLE "Invoice" ADD COLUMN "roundingCents" INTEGER NOT NULL DEFAULT 0;
