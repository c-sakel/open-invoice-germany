-- Rechte je Bereich (Benutzer), Ausbau der API-Schluessel und des Protokolls, KI-Assistenten. Nur neue Tabellen und leere Spalten, Bestandsdaten bleiben unberuehrt.
-- AlterTable
ALTER TABLE "ApiKey" ADD COLUMN "allowedIpsJson" TEXT;
ALTER TABLE "ApiKey" ADD COLUMN "lastUsedIp" TEXT;
ALTER TABLE "ApiKey" ADD COLUMN "replacesId" TEXT;
ALTER TABLE "ApiKey" ADD COLUMN "rightsJson" TEXT;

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

-- CreateTable
CREATE TABLE "McpConnection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientName" TEXT NOT NULL,
    "access" TEXT NOT NULL,
    "irreversible" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" DATETIME,
    "revokedAt" DATETIME
);

-- CreateTable
CREATE TABLE "McpAuthCode" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "usedAt" DATETIME
);

-- CreateTable
CREATE TABLE "McpToken" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "usedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "McpToken_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "McpConnection" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- AlterTable
ALTER TABLE "ApiRequestLog" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'REST';
ALTER TABLE "ApiRequestLog" ADD COLUMN "tool" TEXT;
ALTER TABLE "ApiRequestLog" ADD COLUMN "connectionId" TEXT;
CREATE INDEX "ApiRequestLog_orgId_apiKeyId_createdAt_idx" ON "ApiRequestLog"("orgId", "apiKeyId", "createdAt");
CREATE INDEX "ApiRequestLog_orgId_requestId_idx" ON "ApiRequestLog"("orgId", "requestId");

-- AlterTable
ALTER TABLE "ApiSettings" ADD COLUMN "mcpEnabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "UserAccess_orgId_email_key" ON "UserAccess"("orgId", "email");

-- CreateIndex
CREATE INDEX "McpConnection_orgId_createdAt_idx" ON "McpConnection"("orgId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "McpAuthCode_codeHash_key" ON "McpAuthCode"("codeHash");

-- CreateIndex
CREATE INDEX "McpAuthCode_expiresAt_idx" ON "McpAuthCode"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "McpToken_tokenHash_key" ON "McpToken"("tokenHash");

-- CreateIndex
CREATE INDEX "McpToken_connectionId_idx" ON "McpToken"("connectionId");

-- CreateIndex
CREATE INDEX "McpToken_expiresAt_idx" ON "McpToken"("expiresAt");

-- CreateIndex
CREATE INDEX "ChangeLog_orgId_actor_at_idx" ON "ChangeLog"("orgId", "actor", "at");

-- CreateIndex
CREATE INDEX "ActivityLog_orgId_actor_at_idx" ON "ActivityLog"("orgId", "actor", "at");

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_replacesId_key" ON "ApiKey"("replacesId");

