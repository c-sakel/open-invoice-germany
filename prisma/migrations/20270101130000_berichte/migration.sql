-- Auswertungen an die Steuerberatung senden: eine neue Tabelle mit hoechstens einer Zeile je Firma, Bestandsdaten bleiben unberuehrt.
-- CreateTable
CREATE TABLE "AdvisorReportSettings" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "kindsJson" TEXT NOT NULL DEFAULT '[]',
    "includeCsv" BOOLEAN NOT NULL DEFAULT true,
    "autoEnabled" BOOLEAN NOT NULL DEFAULT false,
    "autoDay" INTEGER NOT NULL DEFAULT 10,
    "lastAutoPeriod" TEXT,
    "updatedBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AdvisorReportSettings_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "AdvisorReportSettings_orgId_key" ON "AdvisorReportSettings"("orgId");
