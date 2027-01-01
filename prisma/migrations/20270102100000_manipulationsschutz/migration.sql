-- Manipulationsschutz: Art der Abweichung je Kettenpruefung und Protokoll der Archivpruefung.
-- Die Sperren in der Datenbank richtet der Programmstart ein (src/lib/db-guards).

-- AlterTable
ALTER TABLE "ChainVerification" ADD COLUMN "reason" TEXT;

-- CreateTable
CREATE TABLE "ArchiveCheckRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    "files" INTEGER NOT NULL DEFAULT 0,
    "problems" INTEGER NOT NULL DEFAULT 0,
    "problemsJson" TEXT NOT NULL DEFAULT '[]',
    "cursor" TEXT
);

-- CreateIndex
CREATE INDEX "ArchiveCheckRun_orgId_startedAt_idx" ON "ArchiveCheckRun"("orgId", "startedAt");
