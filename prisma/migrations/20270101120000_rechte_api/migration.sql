-- Rechte je Bereich (Benutzer), Ausbau der API-Schluessel und des Protokolls, KI-Assistenten. Nur neue Tabellen und leere Spalten, Bestandsdaten bleiben unberuehrt.
-- CreateTable
CREATE TABLE "UserAccess" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "rightsJson" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "UserAccess_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "UserAccess_orgId_email_key" ON "UserAccess"("orgId", "email");

-- CreateIndex
CREATE INDEX "ChangeLog_orgId_actor_at_idx" ON "ChangeLog"("orgId", "actor", "at");

-- CreateIndex
CREATE INDEX "ActivityLog_orgId_actor_at_idx" ON "ActivityLog"("orgId", "actor", "at");

