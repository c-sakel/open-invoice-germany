-- Kontrollen (internes Kontrollsystem): Kontrollberichte mit „gesehen“, Erklaerungen zu Luecken im Nummernkreis, Ablaufhemmung der Aufbewahrung je Jahr, Probe der Ruecksicherung, Zwischenspeicher des Standes. Selbsttaetiges Abschliessen vergangener Monate (aus). Nur neue Tabellen und Spalten, Bestandsdaten bleiben unveraendert.
-- AlterTable
ALTER TABLE "AccountingSettings" ADD COLUMN     "autoCloseMonths" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "autoCloseWarnedAt" TIMESTAMP(3),
ADD COLUMN     "autoCloseWarnedMonth" TEXT;

-- CreateTable
CREATE TABLE "ControlReport" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "actor" TEXT NOT NULL,
    "controls" INTEGER NOT NULL,
    "actionCount" INTEGER NOT NULL,
    "hintCount" INTEGER NOT NULL,
    "contentJson" TEXT NOT NULL,
    "contentSha256" TEXT NOT NULL,

    CONSTRAINT "ControlReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlReportAck" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "note" TEXT,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlReportAck_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NumberGapExplanation" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "docType" TEXT NOT NULL,
    "seriesKey" TEXT NOT NULL,
    "fromSeq" INTEGER NOT NULL,
    "toSeq" INTEGER NOT NULL,
    "fromNumber" TEXT NOT NULL,
    "toNumber" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NumberGapExplanation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetentionHold" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL,
    "reason" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RetentionHold_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RestoreTestEntry" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "testedOn" TEXT NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "note" TEXT,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RestoreTestEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlState" (
    "orgId" TEXT NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL,
    "resultJson" TEXT NOT NULL,
    "notifiedJson" TEXT NOT NULL DEFAULT '[]',

    CONSTRAINT "ControlState_pkey" PRIMARY KEY ("orgId")
);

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
