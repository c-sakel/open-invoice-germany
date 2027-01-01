-- Verfahrensdokumentation: Arbeitsstand des Fragebogens je Firma und freigegebene, unveraenderliche Fassungen. Zwei neue Tabellen, Bestandsdaten bleiben unberuehrt.
-- CreateTable
CREATE TABLE "ProcedureDocDraft" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "answersJson" TEXT NOT NULL DEFAULT '{}',
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProcedureDocDraft_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcedureDocVersion" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "validFrom" TIMESTAMP(3) NOT NULL,
    "approvedAt" TIMESTAMP(3) NOT NULL,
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
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcedureDocVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProcedureDocDraft_orgId_key" ON "ProcedureDocDraft"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcedureDocVersion_orgId_version_key" ON "ProcedureDocVersion"("orgId", "version");

-- AddForeignKey
ALTER TABLE "ProcedureDocDraft" ADD CONSTRAINT "ProcedureDocDraft_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcedureDocVersion" ADD CONSTRAINT "ProcedureDocVersion_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
