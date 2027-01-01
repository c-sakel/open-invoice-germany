-- Änderungsprotokoll: entfernte Anhänge bleiben aufbewahrt (Zeitpunkt und Person), zwei Indizes für die Seite „Änderungsprotokoll“. Keine neue Tabelle, Bestandsdaten bleiben unberührt.
-- AlterTable
ALTER TABLE "DocumentAttachment" ADD COLUMN "removedAt" DATETIME;
ALTER TABLE "DocumentAttachment" ADD COLUMN "removedBy" TEXT;

-- CreateIndex
CREATE INDEX "ChangeLog_orgId_entity_id_idx" ON "ChangeLog"("orgId", "entity", "id");

-- CreateIndex
CREATE INDEX "ChangeLog_orgId_at_idx" ON "ChangeLog"("orgId", "at");
