/** Alle Kontrollen in der Reihenfolge der Anzeige. Eine neue Kontrolle: Modul unter `list/` anlegen und hier eintragen. */
import { apiKeys } from "./list/api-keys";
import { archiveComplete } from "./list/archive-complete";
import { archiveFiles } from "./list/archive-files";
import { backup } from "./list/backup";
import { bankBalance } from "./list/bank-balance";
import { bankOpen } from "./list/bank-open";
import { bankStatements } from "./list/bank-statements";
import { bookingsLate } from "./list/bookings-late";
import { cashCount } from "./list/cash-count";
import { cashDaily } from "./list/cash-daily";
import { chain } from "./list/chain";
import { dbGuard } from "./list/db-guard";
import { disk } from "./list/disk";
import { externalArchive } from "./list/external-archive";
import { invoicesBooked } from "./list/invoices-booked";
import { monthsOpen } from "./list/months-open";
import { numberDuplicates } from "./list/numbers-duplicates";
import { numberGaps } from "./list/numbers-gaps";
import { owner2fa } from "./list/owner-2fa";
import { paymentsBank } from "./list/payments-bank";
import { procedureDoc } from "./list/procedure-doc";
import { receiptsDuplicate } from "./list/receipts-duplicate";
import { receiptsFields } from "./list/receipts-fields";
import { receiptsLate } from "./list/receipts-late";
import { receiptsMissing } from "./list/receipts-missing";
import { restoreTest } from "./list/restore-test";
import { sharedAccounts } from "./list/shared-accounts";
import { unusedAccounts } from "./list/unused-accounts";
import type { ControlDef } from "./types";

export const CONTROLS: readonly ControlDef[] = [
  numberGaps,
  numberDuplicates,
  invoicesBooked,
  receiptsLate,
  receiptsMissing,
  receiptsFields,
  receiptsDuplicate,
  bankOpen,
  bankBalance,
  bankStatements,
  paymentsBank,
  cashDaily,
  cashCount,
  bookingsLate,
  monthsOpen,
  chain,
  dbGuard,
  archiveComplete,
  archiveFiles,
  externalArchive,
  backup,
  restoreTest,
  disk,
  owner2fa,
  sharedAccounts,
  unusedAccounts,
  apiKeys,
  procedureDoc,
];
