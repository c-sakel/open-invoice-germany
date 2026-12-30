-- CreateTable
CREATE TABLE "PluginConnection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "configJson" TEXT NOT NULL DEFAULT '{}',
    "secretsEnc" TEXT,
    "tokenEnc" TEXT,
    "connectedAt" DATETIME,
    "oauthStateHash" TEXT,
    "oauthStateExpiresAt" DATETIME,
    "setupPublicKey" TEXT,
    "setupDoneAt" DATETIME,
    "fetchSince" DATETIME,
    "syncedUntil" DATETIME,
    "lastRunAt" DATETIME,
    "lastRunOk" BOOLEAN,
    "lastRunError" TEXT,
    "lastRunFetched" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PluginConnection_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PluginDocument" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "label" TEXT,
    "documentDate" DATETIME,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "incomingInvoiceId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PluginDocument_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PluginDocument_incomingInvoiceId_fkey" FOREIGN KEY ("incomingInvoiceId") REFERENCES "IncomingInvoice" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "PluginConnection_orgId_pluginId_key" ON "PluginConnection"("orgId", "pluginId");

-- CreateIndex
CREATE INDEX "PluginDocument_orgId_pluginId_createdAt_idx" ON "PluginDocument"("orgId", "pluginId", "createdAt");

-- CreateIndex
CREATE INDEX "PluginDocument_incomingInvoiceId_idx" ON "PluginDocument"("incomingInvoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "PluginDocument_orgId_pluginId_externalId_key" ON "PluginDocument"("orgId", "pluginId", "externalId");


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
