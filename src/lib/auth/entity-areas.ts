/**
 * Bereich von Daten, die auf gemeinsamen Seiten stehen: Meldungen, Aufgaben, Anhaenge, Suchtreffer und "Zu erledigen". Was dort
 * erscheint, wird mit denselben Bereichen gefiltert wie die Seiten selbst (access-areas.ts).
 */
import { ANY_AREA, type Scope } from "@/lib/auth/areas";
import type { AttachmentDocType } from "@/domain/attachment/manage";
import type { TodoKey } from "@/domain/dashboard/todo";
import type { NotificationType } from "@/domain/notifications/settings";
import type { SearchGroupKey } from "@/domain/search/query";
import type { TaskLinkType } from "@/schemas/task";
import type { ProjectDocKind } from "@/app/actions/projects";

const REPORTS: Scope = [["AUSWERTUNGEN", "STEUERN"]];

export const TASK_LINK_SCOPE: Readonly<Record<TaskLinkType, Scope>> = {
  CUSTOMER: ["KUNDEN"],
  INVOICE: ["RECHNUNGEN"],
  QUOTE: ["RECHNUNGEN"],
  RECEIPT: ["BELEGE"],
};
/** Aufgaben eines Projekts, auch zusaetzlich zu einer Verknuepfung. */
export const TASK_PROJECT_SCOPE: Scope = ["PROJEKTE"];

/** Alles ausser Dateien am Kunden haengt an Rechnungen, Angeboten oder Lieferscheinen. */
export const attachmentScope = (docType: AttachmentDocType): Scope => (docType === "CUSTOMER" ? ["KUNDEN"] : ["RECHNUNGEN"]);

/** Einen Beleg einem Projekt zuordnen: bearbeiten bei Projekten und dort, wo der Beleg liegt. */
export const PROJECT_DOC_SCOPE: Readonly<Record<ProjectDocKind, Scope>> = {
  INVOICE: ["PROJEKTE", "RECHNUNGEN"],
  QUOTE: ["PROJEKTE", "RECHNUNGEN"],
  RECEIPT: ["PROJEKTE", "BELEGE"],
  TRAVEL: ["PROJEKTE", "BELEGE"],
};

/** Umsatz, Kosten, Ergebnis und Euro-Budget eines Projekts stammen aus Rechnungen und Belegen. Stunden gehoeren zum Projekt. */
export const PROJECT_MONEY_SCOPE: Scope = ["RECHNUNGEN", "BELEGE"];

export const SEARCH_SCOPE: Readonly<Record<SearchGroupKey, Scope>> = {
  invoices: ["RECHNUNGEN"],
  documents: ["RECHNUNGEN"],
  deliveryNotes: ["RECHNUNGEN"],
  customers: ["KUNDEN"],
  projects: ["PROJEKTE"],
  products: ["KUNDEN"],
};

export const TODO_SCOPE: Readonly<Record<TodoKey, Scope>> = {
  RECEIPTS_BOOK: ["BELEGE"],
  RECEIPTS_CHECK: ["BELEGE"],
  MAILBOX: ["BELEGE"],
  MISSING_RECEIPTS: ["BELEGE"],
  EXPENSE_MISSING: ["BELEGE"],
  EXPENSE_REMINDER: ["BELEGE"],
  PAYMENTS: ["BANK"],
  PAYMENT_RETURNS: ["BANK"],
  CASH: ["BANK"],
  CLARIFY: ["STEUERN"],
  AUDIT: ["STEUERN"],
  VAT_RETURN: ["STEUERN"],
  OSS_RETURN: ["STEUERN"],
  INVOICES_OVERDUE: ["RECHNUNGEN"],
  INVOICE_DRAFTS: ["RECHNUNGEN"],
  INCOMES_CHECK: ["RECHNUNGEN"],
  INCOMES_OVERDUE: ["RECHNUNGEN"],
};

export const NOTIFICATION_SCOPE: Readonly<Record<NotificationType, Scope>> = {
  SHOP_REVIEW: ["RECHNUNGEN"],
  SHOP_ERROR: ["RECHNUNGEN"],
  INVOICE_DUE_TODAY: ["RECHNUNGEN"],
  INVOICE_OVERDUE: ["RECHNUNGEN"],
  DUNNING_STAGE_REACHED: ["RECHNUNGEN"],
  DUNNING_NOT_SENT: ["RECHNUNGEN"],
  QUOTE_EXPIRING: ["RECHNUNGEN"],
  EMAIL_BOUNCED: ["RECHNUNGEN"],
  RECURRING_FAILED: ["RECHNUNGEN"],
  RECURRING_NOT_SENT: ["RECHNUNGEN"],
  EINVOICE_INVALID: ["RECHNUNGEN"],
  POSTAL_FAILED: ["RECHNUNGEN"],
  POSTAL_PENDING: ["RECHNUNGEN"],
  PAYMENT_RULE: ["RECHNUNGEN"],
  PAYMENT_RULE_FAILED: ["RECHNUNGEN"],
  ONLINE_OVERPAYMENT: ["RECHNUNGEN"],
  ONLINE_PAYMENT_ISSUE: ["RECHNUNGEN"],
  INCOMING_DUE: ["BELEGE"],
  INBOUND_MAIL_NEW: ["BELEGE"],
  INBOUND_MAIL_ERROR: ["BELEGE"],
  PLUGIN_NEW: ["BELEGE"],
  PLUGIN_ERROR: ["BELEGE"],
  RECEIPT_MISSING: ["BELEGE"],
  EXPENSE_MISSING: ["BELEGE"],
  EXPENSE_REMINDER: ["BELEGE"],
  BANK_FETCH_ACTION: ["BANK"],
  BANK_FETCH_ERROR: ["BANK"],
  CUSTOMER_REMINDER: ["KUNDEN"],
  OSS_THRESHOLD: REPORTS,
  KU_THRESHOLD: REPORTS,
  DATEV_LATE_ITEMS: ["STEUERN"],
  VAT_RETURN_DUE: ["STEUERN"],
  ADVISOR_REPORT_FAILED: ["STEUERN"],
  ZM_DUE: ["STEUERN"],
  FISCAL_YEAR_MISSING: ["STEUERN"],
  BASE_RATE_MISSING: ["STEUERN"],
  FX_FETCH_FAILED: ["STEUERN"],
  // Betrieb und Unversehrtheit der Buecher
  AUDIT_CONTROL: ["STEUERN"],
  PERIOD_AUTO_CLOSE: ["STEUERN"],
  ARCHIVE_TAMPERED: ["STEUERN"],
  ARCHIVE_FAILED: ["STEUERN"],
  CHAIN_BROKEN: ["STEUERN"],
  DB_GUARDS_MISSING: ["STEUERN"],
  SCHEDULER_FAILED: ["STEUERN"],
  SCHEDULER_STALE: ["STEUERN"],
  BACKUP_STALE: ["STEUERN"],
  DISK_LOW: ["STEUERN"],
  WEBHOOK_DEAD: ["STEUERN"],
  // Aufgaben zu einem Beleg oder Kunden filtert notificationWhere zusaetzlich nach deren Bereich.
  TASK_DUE: ANY_AREA,
};
