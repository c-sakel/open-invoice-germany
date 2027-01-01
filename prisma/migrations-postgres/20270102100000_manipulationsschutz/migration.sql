-- Manipulationsschutz: Art der Abweichung je Kettenpruefung und Protokoll der Archivpruefung.
-- Die Sperren in der Datenbank richtet der Programmstart ein (src/lib/db-guards).

-- AlterTable
ALTER TABLE "ChainVerification" ADD COLUMN "reason" TEXT;

-- CreateTable
CREATE TABLE "ArchiveCheckRun" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "files" INTEGER NOT NULL DEFAULT 0,
    "problems" INTEGER NOT NULL DEFAULT 0,
    "problemsJson" TEXT NOT NULL DEFAULT '[]',
    "cursor" TEXT,

    CONSTRAINT "ArchiveCheckRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ArchiveCheckRun_orgId_startedAt_idx" ON "ArchiveCheckRun"("orgId", "startedAt");
