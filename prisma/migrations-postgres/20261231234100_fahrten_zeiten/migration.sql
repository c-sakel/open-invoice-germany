-- Fahrten und Reisen, Kundennotizen, Zeiterfassung und laufende Stoppuhr: vier neue Tabellen, Bestandsdaten bleiben unberuehrt.
-- CreateTable
CREATE TABLE "TravelEntry" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "startTime" TEXT,
    "endDay" TEXT NOT NULL,
    "endTime" TEXT,
    "fromPlace" TEXT,
    "toPlace" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "customerId" TEXT,
    "km" INTEGER,
    "roundTrip" BOOLEAN NOT NULL DEFAULT false,
    "vehicle" TEXT,
    "country" TEXT,
    "fullDayCents" INTEGER,
    "partialDayCents" INTEGER,
    "mealsJson" TEXT,
    "continuesBefore" BOOLEAN NOT NULL DEFAULT false,
    "continuesAfter" BOOLEAN NOT NULL DEFAULT false,
    "amountCents" INTEGER NOT NULL,
    "receiptId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerNote" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "remindOn" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TimeEntry" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "minutes" INTEGER NOT NULL,
    "activity" TEXT NOT NULL,
    "rateCents" INTEGER NOT NULL,
    "billable" BOOLEAN NOT NULL DEFAULT true,
    "invoiceId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TimeEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TimeTimer" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "startedBy" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "customerId" TEXT NOT NULL,
    "activity" TEXT NOT NULL,
    "rateCents" INTEGER NOT NULL,

    CONSTRAINT "TimeTimer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TravelEntry_orgId_day_idx" ON "TravelEntry"("orgId", "day");

-- CreateIndex
CREATE INDEX "TravelEntry_receiptId_idx" ON "TravelEntry"("receiptId");

-- CreateIndex
CREATE INDEX "TravelEntry_customerId_idx" ON "TravelEntry"("customerId");

-- CreateIndex
CREATE INDEX "CustomerNote_orgId_customerId_day_idx" ON "CustomerNote"("orgId", "customerId", "day");

-- CreateIndex
CREATE INDEX "CustomerNote_orgId_remindOn_idx" ON "CustomerNote"("orgId", "remindOn");

-- CreateIndex
CREATE INDEX "TimeEntry_orgId_customerId_invoiceId_idx" ON "TimeEntry"("orgId", "customerId", "invoiceId");

-- CreateIndex
CREATE INDEX "TimeEntry_orgId_day_idx" ON "TimeEntry"("orgId", "day");

-- CreateIndex
CREATE INDEX "TimeEntry_invoiceId_idx" ON "TimeEntry"("invoiceId");

-- CreateIndex
CREATE INDEX "TimeTimer_customerId_idx" ON "TimeTimer"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "TimeTimer_orgId_startedBy_key" ON "TimeTimer"("orgId", "startedBy");

-- AddForeignKey
ALTER TABLE "TravelEntry" ADD CONSTRAINT "TravelEntry_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelEntry" ADD CONSTRAINT "TravelEntry_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelEntry" ADD CONSTRAINT "TravelEntry_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "IncomingInvoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerNote" ADD CONSTRAINT "CustomerNote_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerNote" ADD CONSTRAINT "CustomerNote_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeEntry" ADD CONSTRAINT "TimeEntry_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeEntry" ADD CONSTRAINT "TimeEntry_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeEntry" ADD CONSTRAINT "TimeEntry_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeTimer" ADD CONSTRAINT "TimeTimer_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeTimer" ADD CONSTRAINT "TimeTimer_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

