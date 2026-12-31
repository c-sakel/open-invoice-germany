-- Eigene Aufgaben und Haken der Checkliste zum Jahreswechsel: zwei neue Tabellen, Bestandsdaten bleiben unberuehrt.
-- CreateTable
CREATE TABLE "UserTask" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "note" TEXT,
    "dueOn" TEXT,
    "repeat" TEXT,
    "repeatDay" INTEGER,
    "doneAt" TIMESTAMP(3),
    "doneBy" TEXT,
    "customerId" TEXT,
    "invoiceId" TEXT,
    "quoteId" TEXT,
    "incomingInvoiceId" TEXT,
    "previousId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "YearEndCheck" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "key" TEXT NOT NULL,
    "doneAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneBy" TEXT NOT NULL,

    CONSTRAINT "YearEndCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UserTask_previousId_key" ON "UserTask"("previousId");

-- CreateIndex
CREATE INDEX "UserTask_orgId_doneAt_dueOn_idx" ON "UserTask"("orgId", "doneAt", "dueOn");

-- CreateIndex
CREATE INDEX "UserTask_customerId_idx" ON "UserTask"("customerId");

-- CreateIndex
CREATE INDEX "UserTask_invoiceId_idx" ON "UserTask"("invoiceId");

-- CreateIndex
CREATE INDEX "UserTask_quoteId_idx" ON "UserTask"("quoteId");

-- CreateIndex
CREATE INDEX "UserTask_incomingInvoiceId_idx" ON "UserTask"("incomingInvoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "YearEndCheck_orgId_year_key_key" ON "YearEndCheck"("orgId", "year", "key");

-- AddForeignKey
ALTER TABLE "UserTask" ADD CONSTRAINT "UserTask_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserTask" ADD CONSTRAINT "UserTask_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserTask" ADD CONSTRAINT "UserTask_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserTask" ADD CONSTRAINT "UserTask_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserTask" ADD CONSTRAINT "UserTask_incomingInvoiceId_fkey" FOREIGN KEY ("incomingInvoiceId") REFERENCES "IncomingInvoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "YearEndCheck" ADD CONSTRAINT "YearEndCheck_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Die neue Benachrichtigungsart ist auch fuer Firmen mit gespeicherter Auswahl eingeschaltet (abwaehlbar in den Einstellungen).
UPDATE "NotificationSettings"
SET "enabledTypesJson" = CASE
  WHEN "enabledTypesJson" = '[]' THEN '["TASK_DUE"]'
  ELSE SUBSTR("enabledTypesJson", 1, LENGTH("enabledTypesJson") - 1) || ',"TASK_DUE"]'
END
WHERE "enabledTypesJson" LIKE '[%]' AND "enabledTypesJson" NOT LIKE '%"TASK_DUE"%';
