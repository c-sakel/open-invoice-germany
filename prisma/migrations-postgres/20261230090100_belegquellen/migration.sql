-- CreateTable
CREATE TABLE "PluginConnection" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "configJson" TEXT NOT NULL DEFAULT '{}',
    "secretsEnc" TEXT,
    "tokenEnc" TEXT,
    "connectedAt" TIMESTAMP(3),
    "oauthStateHash" TEXT,
    "oauthStateExpiresAt" TIMESTAMP(3),
    "setupPublicKey" TEXT,
    "setupDoneAt" TIMESTAMP(3),
    "fetchSince" TIMESTAMP(3),
    "syncedUntil" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),
    "lastRunOk" BOOLEAN,
    "lastRunError" TEXT,
    "lastRunFetched" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PluginConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PluginDocument" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "label" TEXT,
    "documentDate" TIMESTAMP(3),
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "incomingInvoiceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PluginDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PluginConnection_orgId_pluginId_key" ON "PluginConnection"("orgId", "pluginId");

-- CreateIndex
CREATE INDEX "PluginDocument_orgId_pluginId_createdAt_idx" ON "PluginDocument"("orgId", "pluginId", "createdAt");

-- CreateIndex
CREATE INDEX "PluginDocument_incomingInvoiceId_idx" ON "PluginDocument"("incomingInvoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "PluginDocument_orgId_pluginId_externalId_key" ON "PluginDocument"("orgId", "pluginId", "externalId");

-- AddForeignKey
ALTER TABLE "PluginConnection" ADD CONSTRAINT "PluginConnection_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginDocument" ADD CONSTRAINT "PluginDocument_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginDocument" ADD CONSTRAINT "PluginDocument_incomingInvoiceId_fkey" FOREIGN KEY ("incomingInvoiceId") REFERENCES "IncomingInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Bestands-Organisationen: Benachrichtigungstypen PLUGIN_NEW und PLUGIN_ERROR aktivieren (bleiben abwaehlbar, keine Pflicht-Alarme).
-- enabledTypesJson ist ein kompaktes JSON-Array (JSON.stringify); '[]' und Arrays ohne den Typ werden ergaenzt.
UPDATE "NotificationSettings"
SET "enabledTypesJson" = CASE
  WHEN "enabledTypesJson" = '[]' THEN '["PLUGIN_NEW"]'
  ELSE SUBSTR("enabledTypesJson", 1, LENGTH("enabledTypesJson") - 1) || ',"PLUGIN_NEW"]'
END
WHERE "enabledTypesJson" LIKE '[%]' AND "enabledTypesJson" NOT LIKE '%"PLUGIN_NEW"%';
UPDATE "NotificationSettings"
SET "enabledTypesJson" = SUBSTR("enabledTypesJson", 1, LENGTH("enabledTypesJson") - 1) || ',"PLUGIN_ERROR"]'
WHERE "enabledTypesJson" LIKE '[%]' AND "enabledTypesJson" NOT LIKE '%"PLUGIN_ERROR"%';
