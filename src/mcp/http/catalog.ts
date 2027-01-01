/**
 * Welche Werkzeuge es ueber HTTP gibt, was sie bewirken und zu welchem Arbeitsbereich sie gehoeren. Jedes Werkzeug aus
 * src/mcp/tools steht hier genau einmal; fehlt es, gibt es das Werkzeug ueber HTTP nicht und mcp-catalog.test.ts schlaegt fehl.
 *
 * - read     liest nur
 * - write    legt an oder aendert, laesst sich in der Anwendung wieder aendern oder gegenbuchen
 * - final    laesst sich nicht zuruecknehmen oder geht nach aussen: festschreiben, stornieren, verschicken, Links fuer Kunden,
 *            Abos (sie schreiben spaeter von selbst fest und verschicken)
 * - admin    Einstellungen, Schluessel, Webhooks: nur mit einem API-Schluessel mit `admin`, nie fuer verbundene Assistenten
 * - local    schreibt Dateien auf den Rechner des Servers: nur im lokalen MCP-Server
 */
import { AREAS, type Scope } from "@/lib/auth/areas";

export const TOOL_KINDS = ["read", "write", "final", "admin", "local"] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];

export interface ToolEntry {
  kind: ToolKind;
  scope: Scope;
}

const EVERYTHING: Scope = AREAS;

const CATALOG: readonly { scope: Scope; tools: Partial<Record<ToolKind, string>> }[] = [
  {
    scope: EVERYTHING,
    tools: {
      read: "get_status get_dashboard get_timeline list_notifications verify_audit_chain get_procedure_documentation get_audit_controls list_tags",
      write: "mark_notifications_read create_tag delete_tag tag_document untag_document",
      final: "run_scheduler_job",
      admin: "list_change_log list_api_requests create_api_key update_api_key rotate_api_key revoke_api_key list_api_keys list_webhooks upsert_webhook test_webhook replay_webhook_delivery",
      local: "create_audit_export",
    },
  },
  {
    scope: ["RECHNUNGEN"],
    tools: {
      read:
        "get_invoice list_invoices get_invoice_archive get_billing_state list_documents get_quote get_delivery_note get_document_file list_share_links " +
        "list_overdue_invoices list_recurring list_usage list_templates list_shops get_shop list_shop_orders get_shop_order get_postal_price get_postal_quote list_postal_jobs get_postal_job get_invoice_pay_link",
      write:
        "create_invoice create_partial_invoice create_downpayment_invoice create_final_invoice update_invoice_draft create_document convert_document_to_invoice " +
        "convert_document create_delivery_note update_delivery_note set_document_status duplicate_document take_over_last_document set_print_options create_dunning " +
        "set_dunning_state record_usage void_usage create_template_from_document apply_template refresh_invoice_pay_link",
      final:
        "finalize_invoice cancel_invoice cancel_invoices credit_invoice retry_invoice_auto_send create_share_link revoke_share_link send_dunning send_email " +
        "create_recurring update_recurring_invoice run_recurring set_recurring_state send_by_post cancel_postal_job resolve_postal_job create_invoice_pay_link disable_invoice_pay_link",
      local: "export_invoice",
    },
  },
  { scope: ["RECHNUNGEN", "BANK"], tools: { write: "record_payment reverse_payment" } },
  { scope: ["RECHNUNGEN", "BELEGE", "KUNDEN"], tools: { read: "list_attachments", write: "add_attachment remove_attachment" } },
  {
    scope: ["KUNDEN"],
    tools: {
      read: "list_customers list_customer_addresses list_contact_persons list_custom_fields list_vat_id_checks list_products",
      write:
        "upsert_customer create_contacts update_customer archive_customer upsert_customer_address delete_customer_address set_default_address upsert_contact_person " +
        "delete_contact_person set_default_contact update_customer_defaults set_customer_custom_fields check_vat_id upsert_product update_product book_stock archive_product " +
        "import_contacts import_products",
    },
  },
  {
    scope: ["KUNDEN", "RECHNUNGEN"],
    tools: {
      read: "get_customer_overview get_portal_link list_portal_events",
      final: "create_portal_link reveal_portal_link send_portal_link revoke_portal_link",
    },
  },
  {
    scope: ["PROJEKTE"],
    tools: {
      read: "list_projects get_project list_time_entries get_timer",
      write: "create_project update_project delete_project create_time_entry update_time_entry delete_time_entry start_timer stop_timer",
    },
  },
  { scope: ["PROJEKTE", "RECHNUNGEN"], tools: { write: "bill_time_entries" } },
  { scope: ["PROJEKTE", "RECHNUNGEN", "BELEGE"], tools: { write: "assign_project" } },
  {
    scope: ["BELEGE"],
    tools: {
      read:
        "list_incoming_invoices get_incoming_invoice get_incoming_extraction get_extraction_status get_inbound_mailbox_status list_inbound_mail get_inbound_mail " +
        "get_incoming_accounting list_missing_receipts",
      write:
        "receive_incoming_invoice validate_incoming_invoice set_incoming_invoice_status update_incoming_invoice create_contact_from_incoming_invoice extract_incoming_invoice " +
        "accept_inbound_mail discard_inbound_mail restore_inbound_mail save_incoming_allocation set_incoming_exchange_rate book_incoming_invoice reverse_incoming_booking " +
        "record_incoming_payment reverse_incoming_payment create_own_receipt",
      local: "export_incoming_invoices",
    },
  },
  {
    scope: ["BANK"],
    tools: {
      read:
        "list_bank_imports list_bank_transactions get_bank_transaction get_bank_suggestions get_bank_fetch_status list_bank_fetch_runs get_bank_transaction_accounting " +
        "get_balance_check list_money_accounts list_bank_rules list_bank_rule_hits list_cash_books list_cash_entries",
      write:
        "import_bank_statement confirm_bank_match confirm_unambiguous_bank_matches ignore_bank_transaction reopen_bank_transaction undo_bank_match confirm_bank_return " +
        "assign_bank_transaction undo_bank_assignment link_bank_receipt link_cash_receipt create_bank_rule update_bank_rule archive_bank_rule create_cash_book archive_cash_book " +
        "add_cash_entry reverse_cash_entry count_cash book_withdrawal",
    },
  },
  {
    scope: ["STEUERN"],
    tools: {
      read:
        "get_oss_threshold get_oss_return list_datev_exports get_datev_status get_datev_settings get_datev_journal_status get_accounting_status list_journal_entries get_journal_entry " +
        "list_ledger_accounts list_booking_categories list_posting_tasks list_accounting_periods list_clarifications get_euer_report get_vat_return get_special_prepayment get_zm_report " +
        "get_zm_csv get_report_summary get_bwa get_guv get_account_sheet list_tax_report_snapshots get_report_deviation list_ten_day_candidates list_fixed_assets get_fixed_asset list_asset_candidates " +
        "preview_depreciation get_asset_register",
      write:
        "set_datev_creditor_account create_manual_entry reverse_journal_entry retry_posting_tasks resolve_posting_task confirm_ist_credit book_posting_task_next_month " +
        "dismiss_posting_task decide_ten_day create_fixed_asset update_fixed_asset dispose_fixed_asset cancel_fixed_asset run_depreciation reverse_depreciation",
      final: "close_accounting_period",
      admin: "add_missing_account update_datev_settings update_datev_mapping apply_datev_template update_datev_journal_settings",
      local: "export_datev export_datev_journal",
    },
  },
  { scope: ["AUSWERTUNGEN"], tools: { read: "get_report" } },
  { scope: [["AUSWERTUNGEN", "STEUERN"]], tools: { read: "get_small_business_threshold" } },
  { scope: [["RECHNUNGEN", "BELEGE", "BANK", "STEUERN"]], tools: { read: "get_exchange_rate", write: "set_exchange_rate refresh_exchange_rates" } },
  { scope: EVERYTHING, tools: { read: "export_csv" } },
  {
    scope: ["EINSTELLUNGEN"],
    tools: {
      read:
        "list_payment_methods list_dunning_stages get_settings list_pdf_layouts list_base_interest_rates list_layout_designs get_postal_settings get_portal_settings " +
        "get_online_payment_settings",
      admin:
        "setup_company upsert_custom_field delete_custom_field reorder_custom_fields update_dunning_stage update_document_settings update_print_settings update_branding_settings " +
        "update_number_range update_dunning_settings set_base_interest_rate delete_base_interest_rate save_layout_design update_postal_print_options test_postal_connection " +
        "update_portal_settings update_online_payment_settings test_online_payment_connection",
      local: "preview_layout_design",
    },
  },
  {
    scope: ["EINSTELLUNGEN", "BANK"],
    tools: { read: "list_payment_rules list_payment_rule_runs test_payment_rule", final: "retry_payment_rule_run", admin: "upsert_payment_rule archive_payment_rule" },
  },
];

const BY_NAME = new Map<string, ToolEntry>();
for (const { scope, tools } of CATALOG) {
  for (const kind of TOOL_KINDS) {
    for (const name of (tools[kind] ?? "").split(" ").filter(Boolean)) {
      if (BY_NAME.has(name)) throw new Error(`MCP-Werkzeug ${name} steht doppelt im Katalog.`);
      BY_NAME.set(name, { kind, scope });
    }
  }
}

export const toolEntry = (name: string): ToolEntry | undefined => BY_NAME.get(name);
export const catalogNames = (): string[] => [...BY_NAME.keys()];

/** `write`-Werkzeuge, die mit diesen Angaben festschreiben: ohne Erlaubnis abgelehnt und im Schema gar nicht erst angeboten. */
export const FINAL_ARGS: Readonly<Record<string, readonly string[]>> = {
  create_invoice: ["finalize", "payment", "idempotencyKey"],
};

/** Loeschen und Gegenbuchen: Programme mit Rueckfrage sollen hier nachfragen. */
const DESTRUCTIVE = /^(delete|remove|archive|cancel|reverse|undo|void|discard|dismiss|dispose|revoke|untag|disable)_/;

export const isDestructive = (name: string, kind: ToolKind): boolean => kind === "final" || DESTRUCTIVE.test(name);

/** Programme, mit denen das Werkzeug ausserhalb der Anwendung etwas abfragt oder verschickt. */
const OPEN_WORLD = /^(send_|check_vat_id|refresh_|get_postal_|cancel_postal|retry_invoice_auto|extract_|run_)/;

export const isOpenWorld = (name: string): boolean => OPEN_WORLD.test(name);
