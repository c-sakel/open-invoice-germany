-- Kontrollen (internes Kontrollsystem): Kontrollberichte mit „gesehen“, Erklaerungen zu Luecken im Nummernkreis, Ablaufhemmung der Aufbewahrung je Jahr, Probe der Ruecksicherung, Zwischenspeicher des Standes. Selbsttaetiges Abschliessen vergangener Monate (aus). Nur neue Tabellen und Spalten, Bestandsdaten bleiben unveraendert.
-- CreateTable
CREATE TABLE "ControlReport" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL,
    "actor" TEXT NOT NULL,
    "controls" INTEGER NOT NULL,
    "actionCount" INTEGER NOT NULL,
    "hintCount" INTEGER NOT NULL,
    "contentJson" TEXT NOT NULL,
    "contentSha256" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "ControlReportAck" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "note" TEXT,
    "actor" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "NumberGapExplanation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "docType" TEXT NOT NULL,
    "seriesKey" TEXT NOT NULL,
    "fromSeq" INTEGER NOT NULL,
    "toSeq" INTEGER NOT NULL,
    "fromNumber" TEXT NOT NULL,
    "toNumber" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "RetentionHold" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL,
    "reason" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "RestoreTestEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "testedOn" TEXT NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "note" TEXT,
    "actor" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ControlState" (
    "orgId" TEXT NOT NULL PRIMARY KEY,
    "checkedAt" DATETIME NOT NULL,
    "resultJson" TEXT NOT NULL,
    "notifiedJson" TEXT NOT NULL DEFAULT '[]'
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AccountingSettings" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "chart" TEXT,
    "bookkeepingStart" DATETIME,
    "vatPeriod" TEXT NOT NULL DEFAULT 'QUARTER',
    "permanentExtension" BOOLEAN NOT NULL DEFAULT false,
    "creditorMode" TEXT NOT NULL DEFAULT 'COLLECTIVE',
    "collectiveCreditorAccount" INTEGER,
    "zmPeriod" TEXT,
    "setupCompletedAt" DATETIME,
    "setupBy" TEXT,
    "enabledAt" DATETIME,
    "enabledBy" TEXT,
    "autoCloseMonths" BOOLEAN NOT NULL DEFAULT false,
    "autoCloseWarnedMonth" TEXT,
    "autoCloseWarnedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AccountingSettings_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_AccountingSettings" ("bookkeepingStart", "chart", "collectiveCreditorAccount", "createdAt", "creditorMode", "enabled", "enabledAt", "enabledBy", "id", "orgId", "permanentExtension", "setupBy", "setupCompletedAt", "updatedAt", "vatPeriod", "zmPeriod") SELECT "bookkeepingStart", "chart", "collectiveCreditorAccount", "createdAt", "creditorMode", "enabled", "enabledAt", "enabledBy", "id", "orgId", "permanentExtension", "setupBy", "setupCompletedAt", "updatedAt", "vatPeriod", "zmPeriod" FROM "AccountingSettings";
DROP TABLE "AccountingSettings";
ALTER TABLE "new_AccountingSettings" RENAME TO "AccountingSettings";
CREATE UNIQUE INDEX "AccountingSettings_orgId_key" ON "AccountingSettings"("orgId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "ControlReport_orgId_createdAt_idx" ON "ControlReport"("orgId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ControlReport_orgId_periodKey_key" ON "ControlReport"("orgId", "periodKey");

-- CreateIndex
CREATE INDEX "ControlReportAck_orgId_reportId_idx" ON "ControlReportAck"("orgId", "reportId");

-- CreateIndex
CREATE INDEX "NumberGapExplanation_orgId_docType_seriesKey_idx" ON "NumberGapExplanation"("orgId", "docType", "seriesKey");

-- CreateIndex
CREATE INDEX "RetentionHold_orgId_year_createdAt_idx" ON "RetentionHold"("orgId", "year", "createdAt");

-- CreateIndex
CREATE INDEX "RestoreTestEntry_orgId_testedOn_idx" ON "RestoreTestEntry"("orgId", "testedOn");


-- Die beiden neuen Meldungen auch bei Firmen einschalten, die ihre Auswahl schon gespeichert haben.
UPDATE "NotificationSettings"
SET "enabledTypesJson" = CASE
  WHEN "enabledTypesJson" = '[]' THEN '["AUDIT_CONTROL"]'
  ELSE SUBSTR("enabledTypesJson", 1, LENGTH("enabledTypesJson") - 1) || ',"AUDIT_CONTROL"]'
END
WHERE "enabledTypesJson" LIKE '[%]' AND "enabledTypesJson" NOT LIKE '%"AUDIT_CONTROL"%';
UPDATE "NotificationSettings"
SET "enabledTypesJson" = CASE
  WHEN "enabledTypesJson" = '[]' THEN '["PERIOD_AUTO_CLOSE"]'
  ELSE SUBSTR("enabledTypesJson", 1, LENGTH("enabledTypesJson") - 1) || ',"PERIOD_AUTO_CLOSE"]'
END
WHERE "enabledTypesJson" LIKE '[%]' AND "enabledTypesJson" NOT LIKE '%"PERIOD_AUTO_CLOSE"%';
