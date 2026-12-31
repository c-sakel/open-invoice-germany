-- Benutzer und Rechte: Rolle, Sperre, Ablaufdatum, 2FA-Pflicht und Sitzungsstand je Konto, dazu Einladungen.
-- Bestandskonten werden Inhaber und gehoeren zum eingerichteten Unternehmen. Neue Zeilen ohne Angabe erhalten die Rolle
-- mit den wenigsten Rechten.
ALTER TABLE "User" ADD COLUMN "orgId" TEXT REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "User" ADD COLUMN "role" TEXT NOT NULL DEFAULT 'STEUERBUERO';
ALTER TABLE "User" ADD COLUMN "blockedAt" DATETIME;
ALTER TABLE "User" ADD COLUMN "accessExpiresAt" DATETIME;
ALTER TABLE "User" ADD COLUMN "totpRequired" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 0;
UPDATE "User" SET "role" = 'INHABER', "orgId" = (SELECT "id" FROM "Organization" ORDER BY "createdAt" ASC LIMIT 1);

-- CreateTable
CREATE TABLE "UserInvitation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orgId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "totpRequired" BOOLEAN NOT NULL DEFAULT false,
    "accessExpiresAt" DATETIME,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "usedAt" DATETIME,
    "revokedAt" DATETIME,
    "createdBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UserInvitation_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "User_orgId_role_idx" ON "User"("orgId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "UserInvitation_tokenHash_key" ON "UserInvitation"("tokenHash");

-- CreateIndex
CREATE INDEX "UserInvitation_orgId_createdAt_idx" ON "UserInvitation"("orgId", "createdAt");
