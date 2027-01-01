-- Betriebspruefung: Jahre des Prueferzugangs an Konto und Einladung (leer bei allen anderen), Liste der Pakete fuer die Datenueberlassung. Eine neue Tabelle, Bestandsdaten bleiben unberuehrt.
-- AlterTable
ALTER TABLE "User" ADD COLUMN     "auditFromYear" INTEGER,
ADD COLUMN     "auditToYear" INTEGER;

-- AlterTable
ALTER TABLE "UserInvitation" ADD COLUMN     "auditFromYear" INTEGER,
ADD COLUMN     "auditToYear" INTEGER;

-- CreateTable
CREATE TABLE "AuditExportPackage" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "fromDay" TEXT NOT NULL,
    "toDay" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "step" TEXT,
    "doneCount" INTEGER NOT NULL DEFAULT 0,
    "totalCount" INTEGER NOT NULL DEFAULT 0,
    "invoices" INTEGER,
    "sizeKb" INTEGER,
    "sha256" TEXT,
    "filePath" TEXT,
    "error" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "heartbeatAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "AuditExportPackage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AuditExportPackage_orgId_createdAt_idx" ON "AuditExportPackage"("orgId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditExportPackage_status_idx" ON "AuditExportPackage"("status");

-- AddForeignKey
ALTER TABLE "AuditExportPackage" ADD CONSTRAINT "AuditExportPackage_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

