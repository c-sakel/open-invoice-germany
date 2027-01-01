-- Verfahrensdokumentation: Arbeitsstand des Fragebogens je Firma und freigegebene, unveraenderliche Fassungen. Zwei neue Tabellen, Bestandsdaten bleiben unberuehrt.
-- CreateTable
CREATE TABLE "ProcedureDocDraft" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "answersJson" TEXT NOT NULL DEFAULT '{}',
    "updatedBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ProcedureDocDraft_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ProcedureDocVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "validFrom" DATETIME NOT NULL,
    "approvedAt" DATETIME NOT NULL,
    "approvedBy" TEXT NOT NULL,
    "approvedByName" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "programVersion" TEXT NOT NULL,
    "factsJson" TEXT NOT NULL,
    "answersJson" TEXT NOT NULL,
    "changesJson" TEXT NOT NULL,
    "openAnswers" INTEGER NOT NULL,
    "path" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProcedureDocVersion_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "ProcedureDocDraft_orgId_key" ON "ProcedureDocDraft"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcedureDocVersion_orgId_version_key" ON "ProcedureDocVersion"("orgId", "version");
