-- Zweites Archiv in einem S3-Speicher: Verbindung je Firma und Verzeichnis der abgelegten Dateien. Nur neue Tabellen, Bestandsdaten bleiben unveraendert.
-- CreateTable
CREATE TABLE "ExternalArchive" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "provider" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "folder" TEXT NOT NULL,
    "lockMode" TEXT NOT NULL,
    "secretsEnc" TEXT,
    "testedAt" TIMESTAMP(3),
    "plannedAt" TIMESTAMP(3),
    "logDay" TEXT,
    "lastRunAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExternalArchive_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExternalArchiveCopy" (
    "id" SERIAL NOT NULL,
    "orgId" TEXT NOT NULL,
    "archiveId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "sizeBytes" INTEGER,
    "rangeFrom" INTEGER,
    "rangeTo" INTEGER,
    "year" INTEGER NOT NULL,
    "lockMode" TEXT NOT NULL,
    "lockUntil" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "versionId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "plannedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "storedAt" TIMESTAMP(3),
    "checkedAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),

    CONSTRAINT "ExternalArchiveCopy_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ExternalArchive_orgId_status_idx" ON "ExternalArchive"("orgId", "status");

-- CreateIndex
CREATE INDEX "ExternalArchiveCopy_archiveId_status_id_idx" ON "ExternalArchiveCopy"("archiveId", "status", "id");

-- CreateIndex
CREATE INDEX "ExternalArchiveCopy_archiveId_checkedAt_idx" ON "ExternalArchiveCopy"("archiveId", "checkedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalArchiveCopy_archiveId_source_path_key" ON "ExternalArchiveCopy"("archiveId", "source", "path");

-- AddForeignKey
ALTER TABLE "ExternalArchive" ADD CONSTRAINT "ExternalArchive_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalArchiveCopy" ADD CONSTRAINT "ExternalArchiveCopy_archiveId_fkey" FOREIGN KEY ("archiveId") REFERENCES "ExternalArchive"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

