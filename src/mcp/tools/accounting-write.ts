// ── Buchhaltung (schreibend): Kontierung, Belegbuchung, Zahlungen, Handbuchung, Perioden, Klärung ──────────────
// Dieselben Aktionen (`src/api/accounting-actions.ts`) und Zod-Schemas wie REST. Wiederholungsschutz: Zahlungen und
// Handbuchungen tragen `idempotencyKey`. Perioden lassen sich nur lesen und schließen; Wiederöffnen und Übergabe
// gibt es nur in der Oberfläche, ebenso Einrichten und Einschalten.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
  addAccountGap,
  bookIncoming,
  bookTaskNextMonth,
  closeAccountingPeriod,
  confirmIstCreditTask,
  createManual,
  dismissPostingTask,
  previewIstCreditTask,
  readClarifications,
  readIncomingAccounting,
  readPeriods,
  recordPayment,
  resolvePostingTask,
  retryPostingTasks,
  reverseBooking,
  reverseJournal,
  reversePayment,
  saveAllocation,
  saveFxRate,
} from "@/api/accounting-actions";
import { POSTING_REASON } from "@/domain/accounting/constants";
import { clarifyDismissSchema, clarifyListQuerySchema, clarifyMissingAccountSchema, clarifyResolveSchema } from "@/domain/accounting/clarify";
import { manualEntrySchema, periodCloseSchema } from "@/schemas/accounting";
import { accountingIdSchema, incomingFxRateTextShape, periodListQuerySchema } from "@/schemas/accounting-api";
import { allocationSaveSchema, incomingBookSchema, incomingPaymentSchema, reverseReasonSchema } from "@/schemas/accounting-incoming";
import { MCP_ACTOR } from "../actor";
import { accountingFail } from "./accounting";
import type { McpToolsContext, Result } from "./context";

const idShape = { id: accountingIdSchema };
const [categoryEntry, accountsEntry] = manualEntrySchema.options;

export function registerAccountingWriteTools(server: McpServer, ctx: McpToolsContext): void {
  /** Definition eines Tools: Org auflösen, ausführen, Ergebnis als JSON; Fehler mit festen Texten. */
  function def<S extends z.ZodRawShape>(
    title: string,
    description: string,
    inputSchema: S,
    run: (orgId: string, args: z.infer<z.ZodObject<S>>) => Promise<unknown>,
  ): [{ title: string; description: string; inputSchema: z.ZodRawShape }, (args: Record<string, unknown>) => Promise<Result>] {
    return [
      { title, description, inputSchema: inputSchema as z.ZodRawShape },
      async (args): Promise<Result> => {
        try {
          const org = await ctx.requireOrg();
          return ctx.ok(JSON.stringify(await run(org.id, args as z.infer<z.ZodObject<S>>), null, 2));
        } catch (e) {
          return accountingFail(ctx, e);
        }
      },
    ];
  }

  server.registerTool(
    "get_incoming_accounting",
    ...def(
    "Kontierung und Buchungsstand einer Eingangsrechnung lesen",
    "Liefert Kontierung, Kontierungsvorschlag, Buchung, Zahlungen mit offenem Betrag, Skonto-Vorschlag, Sperrgründe (blockers, reverseBlockers) und Hinweise einer Eingangsrechnung. Nur lesend.",
    idShape,
    (orgId, { id }) => readIncomingAccounting(orgId, id),
  ));

  server.registerTool(
    "save_incoming_allocation",
    ...def(
    "Kontierung einer Eingangsrechnung speichern",
    "Ersetzt die Kontierung (1 bis 50 Zeilen: categoryKey, netCents, taxCode, optional taxCents und text). Die Summe muss beim Buchen dem Rechnungsbetrag entsprechen. Ein gebuchter Beleg ist gesperrt. Liefert den neuen Stand wie get_incoming_accounting.",
    { ...idShape, ...allocationSaveSchema.shape },
    (orgId, { id, ...body }) => saveAllocation(orgId, id, body, MCP_ACTOR),
  ));

  server.registerTool(
    "set_incoming_exchange_rate",
    ...def(
    "Wechselkurs einer Eingangsrechnung in Fremdwährung setzen",
    "Speichert den Kurs eines Belegs in Fremdwährung (rate = Fremdwährung je Euro als Text, z. B. 1.0840). Ohne rate gilt der Vorschlag: Monatskurs zum Leistungs- bzw. Belegdatum (§ 16 Abs. 6 UStG), je nach Einstellung der EZB-Tageskurs. null entfernt den Kurs. Danach stehen alle Beträge in Euro; vorher ist der Beleg nicht buchbar. Liefert den neuen Stand wie get_incoming_accounting.",
    { ...idShape, ...incomingFxRateTextShape },
    (orgId, { id, ...body }) => saveFxRate(orgId, id, body, MCP_ACTOR),
  ));

  server.registerTool(
    "book_incoming_invoice",
    ...def(
    "Eingangsrechnung buchen",
    "Bucht eine kontierte Eingangsrechnung: mode OPEN (offene Verbindlichkeit) oder PAID (sofort bezahlt, dann moneyAccountNumber Pflicht); optional bookingDate (JJJJ-MM-TT, frühestens Belegdatum, spätestens morgen). Die Buchung selbst ist unveränderlich, Korrektur nur per reverse_incoming_booking.",
    { ...idShape, ...incomingBookSchema.shape },
    (orgId, { id, ...body }) => bookIncoming(orgId, id, body, MCP_ACTOR),
  ));

  server.registerTool(
    "reverse_incoming_booking",
    ...def(
    "Belegbuchung einer Eingangsrechnung stornieren",
    "Bucht die Belegbuchung per Gegenbuchung zurück (reason 10 bis 500 Zeichen). Mit aktiven Zahlungen nicht möglich (PAYMENTS_EXIST); zuerst die Zahlungen stornieren. Ein geschlossener Monat verschiebt das Datum der Gegenbuchung (shifted).",
    { ...idShape, ...reverseReasonSchema.shape },
    (orgId, { id, ...body }) => reverseBooking(orgId, id, body, MCP_ACTOR),
  ));

  server.registerTool(
    "record_incoming_payment",
    ...def(
    "Zahlung zu einer Eingangsrechnung erfassen",
    "Bucht eine Zahlung zur gebuchten Eingangsrechnung: amountCents, skontoCents (Standard 0), paidAt (JJJJ-MM-TT, höchstens morgen), moneyAccountNumber, optional note; bei einem Beleg in Fremdwährung fxSettled true, wenn er damit vollständig bezahlt ist (der Unterschied wird als Kursdifferenz gebucht). idempotencyKey (UUID) macht den Aufruf wiederholbar: gleiche Daten liefern das bisherige Ergebnis (replayed), andere Daten IDEMPOTENCY_CONFLICT. Der Schlüssel ist Pflicht (MCP hat keinen Wiederholungsschutz über Header).",
    { ...idShape, ...incomingPaymentSchema.shape, idempotencyKey: incomingPaymentSchema.shape.idempotencyKey.unwrap() },
    (orgId, { id, ...body }) => recordPayment(orgId, id, body, MCP_ACTOR),
  ));

  server.registerTool(
    "reverse_incoming_payment",
    ...def(
    "Zahlung zu einer Eingangsrechnung stornieren",
    "Storniert eine aktive Zahlung per Gegenbuchung (reason 10 bis 500 Zeichen). id ist die Eingangsrechnung, paymentId die Zahlung; gehört die Zahlung nicht zu diesem Beleg, wird sie nicht gefunden.",
    { ...idShape, paymentId: accountingIdSchema, ...reverseReasonSchema.shape },
    (orgId, { id, paymentId, ...body }) => reversePayment(orgId, id, paymentId, body, MCP_ACTOR),
  ));

  server.registerTool(
    "create_manual_entry",
    ...def(
    "Handbuchung anlegen",
    "Handbuchung in zwei Formen. mode CATEGORY: categoryKey, flow (IN oder OUT), grossCents, optional taxCode, moneyAccountNumber. mode ACCOUNTS: debitAccount, creditAccount, amountCents (ohne Steuer). Immer: date (JJJJ-MM-TT), text, reason (10 bis 500 Zeichen), idempotencyKey (8 bis 100 Zeichen; gleiche Daten liefern die bisherige Buchung, andere Daten einen Fehler).",
    {
      mode: z.enum(["CATEGORY", "ACCOUNTS"]),
      categoryKey: categoryEntry.shape.categoryKey.optional(),
      flow: categoryEntry.shape.flow.optional(),
      grossCents: categoryEntry.shape.grossCents.optional(),
      taxCode: categoryEntry.shape.taxCode,
      moneyAccountNumber: categoryEntry.shape.moneyAccountNumber.optional(),
      debitAccount: accountsEntry.shape.debitAccount.optional(),
      creditAccount: accountsEntry.shape.creditAccount.optional(),
      amountCents: accountsEntry.shape.amountCents.optional(),
      date: categoryEntry.shape.date,
      text: categoryEntry.shape.text,
      reason: categoryEntry.shape.reason,
      idempotencyKey: categoryEntry.shape.idempotencyKey,
    },
    (orgId, body) => createManual(orgId, body, MCP_ACTOR),
  ));

  server.registerTool(
    "reverse_journal_entry",
    ...def(
    "Handbuchung stornieren",
    "Storniert eine Handbuchung (oder eine gelöste Klärbuchung) per Gegenbuchung (reason 10 bis 500 Zeichen). Buchungen aus Rechnungen, Zahlungen und Eingangsbelegen werden über ihren Beleg storniert (ORIGIN_NOT_REVERSIBLE).",
    { ...idShape, ...reverseReasonSchema.shape },
    (orgId, { id, ...body }) => reverseJournal(orgId, id, body, MCP_ACTOR),
  ));

  server.registerTool(
    "list_accounting_periods",
    ...def(
    "Buchungsperioden eines Jahres lesen",
    "Die zwölf Monate des Jahres (year) mit Status OPEN/CLOSED, Übergabe, Nachtrag und Zählern offener und blockierter Aufgaben sowie ungebuchter Belege, offener Bankumsätze (openBankTransactions), ignorierter Bankumsätze (ignoredBankTransactions, nicht gebucht), fehlender Belege (missingReceipts) und Anschaffungen ohne Anlagegut (assetCandidates). Nur lesend.",
    periodListQuerySchema.shape,
    async (orgId, args) => ({ items: await readPeriods(orgId, args) }),
  ));

  server.registerTool(
    "close_accounting_period",
    ...def(
    "Buchungsperiode schließen",
    "Schließt einen abgelaufenen Monat (year, month). Vormonate müssen geschlossen sein; offene oder blockierte Buchungsaufgaben im Monat verhindern das Schließen. Wiederöffnen und Übergabe an die Kanzlei gibt es nur in der Oberfläche.",
    periodCloseSchema.shape,
    (orgId, args) => closeAccountingPeriod(orgId, args, MCP_ACTOR),
  ));

  server.registerTool(
    "list_clarifications",
    ...def(
    "Buchungen zur Klärung auflisten",
    "Offene und blockierte Buchungsaufgaben, älteste zuerst, mit festem Grundtext, Hinweis und möglichen Aktionen. Filter status (PENDING, BLOCKED), reason (Grundcode); limit (Standard 50, max. 200) und cursor. counts zählt alle offenen und blockierten Aufgaben.",
    clarifyListQuerySchema.shape,
    (orgId, args) => readClarifications(orgId, args),
  ));

  server.registerTool(
    "retry_posting_tasks",
    ...def(
    "Blockierte Buchungsaufgaben erneut versuchen",
    "Setzt blockierte Aufgaben zurück, damit sie erneut gebucht werden: entweder ids (bis 200) oder reason (Grundcode), nie beides.",
    { ids: z.array(accountingIdSchema).min(1).max(200).optional(), reason: z.enum(POSTING_REASON.BLOCKED).optional() },
    (orgId, args) => retryPostingTasks(orgId, args, MCP_ACTOR),
  ));

  server.registerTool(
    "add_missing_account",
    ...def(
    "Fehlendes Konto nachtragen",
    "Legt ein fehlendes Konto an (number, name, optional systemKey und kind); wartende Aufgaben werden wieder freigegeben (released).",
    clarifyMissingAccountSchema.shape,
    (orgId, args) => addAccountGap(orgId, args, MCP_ACTOR),
  ));

  server.registerTool(
    "resolve_posting_task",
    ...def(
    "Buchungsaufgabe von Hand buchen",
    "Bucht eine blockierte Aufgabe von Hand: reason (10 bis 500 Zeichen), lines (2 bis 50 Zeilen mit accountNumber, side D/C, amountCents, optional taxCode und vatBaseCents; Soll gleich Haben), optional date (JJJJ-MM-TT) und text.",
    { ...idShape, ...clarifyResolveSchema.shape },
    (orgId, { id, ...body }) => resolvePostingTask(orgId, id, body, MCP_ACTOR),
  ));

  server.registerTool(
    "confirm_ist_credit",
    ...def(
    "Gutschrift nach Zahlung bei Ist-Versteuerung bestätigen",
    "Mit preview true nur die Vorschau (Zeilen, Datum, digest), ohne zu buchen. Sonst wird die Buchung bestätigt; mit digest aus der Vorschau wird eine geänderte Planung nicht gebucht (TASK_STATE, PREVIEW_CHANGED).",
    { ...idShape, preview: z.boolean().optional(), digest: z.string().optional() },
    (orgId, { id, preview, digest }) => (preview === true ? previewIstCreditTask(orgId, id) : confirmIstCreditTask(orgId, id, { digest }, MCP_ACTOR)),
  ));

  server.registerTool(
    "book_posting_task_next_month",
    ...def(
    "Buchungsaufgabe im nächsten offenen Monat buchen",
    "Bucht eine durch eine geschlossene Periode blockierte Aufgabe im nächsten offenen Monat (bookingDate im Ergebnis).",
    idShape,
    (orgId, { id }) => bookTaskNextMonth(orgId, id, MCP_ACTOR),
  ));

  server.registerTool(
    "dismiss_posting_task",
    ...def(
    "Buchungsaufgabe verwerfen",
    "Verwirft eine blockierte Aufgabe mit Begründung (reason 10 bis 500 Zeichen); es wird nichts gebucht.",
    { ...idShape, ...clarifyDismissSchema.shape },
    (orgId, { id, ...body }) => dismissPostingTask(orgId, id, body, MCP_ACTOR),
  ));
}
