// ── Bank und Kasse (Buchhaltung): Zuordnung, Beleg fehlt, Eigenbeleg, Saldo-Abgleich, Regeln, Kassenbuch ─────────────
// Dieselben Aktionen (`src/api/bank-accounting-actions.ts`) und Zod-Schemas wie REST. Schreibende Werkzeuge tragen den
// Pflicht-Parameter `idempotencyKey` (gleiche Daten liefern das bisherige Ergebnis, andere Daten einen Fehler). Die
// Autobuchung einer Regel und die Zuordnung einer IBAN zu einem Geldkonto gibt es nur in der Oberfläche.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
  addEntry,
  archiveRule,
  assignTransaction,
  countCashBook,
  archiveCashBookAction,
  createCashBookAction,
  createOwn,
  createRule,
  linkCashEntryReceipt,
  linkTransactionReceipt,
  readBalanceCheck,
  readBankRules,
  readCashBooks,
  readCashEntries,
  readMissingReceipts,
  readMoneyAccounts,
  readRuleHits,
  readTransactionAccounting,
  reverseEntry,
  undoTransactionAssignment,
  updateRule,
} from "@/api/bank-accounting-actions";
import { bankAssignSchema, bankIdempotencyKey, bankRuleSchema, bankRuleUpdateSchema, bankUndoAssignmentSchema, cashBookSchema, cashCountSchema, cashEntrySchema, cashReverseSchema, ownReceiptSchema } from "@/schemas/bank-accounting";
import { bankApiIdSchema, bankRuleHitQuerySchema, missingReceiptQuerySchema } from "@/schemas/bank-accounting-api";
import { MCP_ACTOR } from "../actor";
import { accountingFail } from "./accounting";
import type { McpToolsContext, Result } from "./context";

const txShape = { transactionId: bankApiIdSchema };
const ruleShape = { ruleId: bankApiIdSchema };
const cashShape = { cashBookId: bankApiIdSchema };

export function registerBankAccountingTools(server: McpServer, ctx: McpToolsContext): void {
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
    "get_bank_transaction_accounting",
    ...def(
      "Zuordnungsstand eines Bankumsatzes lesen",
      "Liefert Rest, Geldkonto der IBAN, Zuordnungen (auch zurückgenommene), Zahlungs-Matches, zulässige Ziele und Kategorien sowie Gegenumsatz-Vorschläge für Umbuchungen. IBANs maskiert, kein Verwendungszweck. Nur lesend.",
      txShape,
      (orgId, { transactionId }) => readTransactionAccounting(orgId, transactionId),
    ),
  );

  server.registerTool(
    "assign_bank_transaction",
    ...def(
      "Bankumsatz zuordnen",
      "Ordnet einen Umsatz zu (assignments 1 bis 20): target INCOMING_PAYMENT oder INCOMING_PAID (incomingInvoiceId, amountCents, bei INCOMING_PAYMENT optional skontoCents; bei einem Beleg in Fremdwährung fxSettled true, wenn er damit vollständig bezahlt ist: der Unterschied zum Euro-Betrag wird als Kursdifferenz gebucht), CATEGORY (categoryKey, amountCents, optional taxCode, counterpartTransactionId) CASH (cashBookId, amountCents) oder INCOME_PAYMENT (incomeId, amountCents, optional skontoCents: Geldeingang zu einer Einnahme ohne eigene Rechnung). expectedAllocatedCents ist Pflicht (Schutz vor parallelen Änderungen). idempotencyKey (8 bis 100 Zeichen) macht den Aufruf wiederholbar: gleiche Daten liefern das bisherige Ergebnis (replayed). Eine PayPal-Zahlung, die ein Onlineshop oder Zahlungsanbieter schon eingetragen hat, verbindet das Programm selbst (target RECORDED); als neue Zahlung oder Einnahme wird sie abgelehnt (ALREADY_RECORDED). Autobuchung und IBAN-Zuordnung gibt es nur in der Oberfläche.",
      { ...txShape, ...bankAssignSchema.shape },
      (orgId, { transactionId, ...body }) => assignTransaction(orgId, transactionId, body, body.idempotencyKey, MCP_ACTOR, "mcp"),
    ),
  );

  server.registerTool(
    "undo_bank_assignment",
    ...def(
      "Bankzuordnung zurücknehmen",
      "Nimmt eine Zuordnung des Umsatzes per Gegenbuchung zurück (reason 10 bis 500 Zeichen). Ein geschlossener Monat verschiebt das Datum der Gegenbuchung (shifted). idempotencyKey ist Pflicht.",
      { ...txShape, assignmentId: bankUndoAssignmentSchema.shape.assignmentId, reason: bankUndoAssignmentSchema.shape.reason, idempotencyKey: bankIdempotencyKey },
      (orgId, { transactionId, assignmentId, ...body }) => undoTransactionAssignment(orgId, transactionId, assignmentId, body, body.idempotencyKey, MCP_ACTOR),
    ),
  );

  server.registerTool(
    "link_bank_receipt",
    ...def(
      "Beleg an eine Bankzuordnung verknüpfen",
      "Verknüpft einen Eingangsbeleg (incomingInvoiceId) mit einer Kategorie-Zuordnung (assignmentId) des Umsatzes. Der Brutto-Betrag des Belegs muss dem der Zuordnung entsprechen (sonst RECEIPT_AMOUNT_MISMATCH), seine Umsatzsteuer mindestens der gebuchten Vorsteuer (sonst RECEIPT_TAX_MISMATCH). idempotencyKey ist Pflicht.",
      { ...txShape, assignmentId: bankApiIdSchema, incomingInvoiceId: bankApiIdSchema, idempotencyKey: bankIdempotencyKey },
      (orgId, { transactionId, ...body }) => linkTransactionReceipt(orgId, transactionId, body, body.idempotencyKey, MCP_ACTOR),
    ),
  );

  server.registerTool(
    "link_cash_receipt",
    ...def(
      "Beleg an einen Kasseneintrag verknüpfen",
      "Verknüpft einen Eingangsbeleg (incomingInvoiceId) nachträglich mit einem Kategorie-Eintrag (cashEntryId) des Kassenbuchs (cashBookId). Der Brutto-Betrag des Belegs muss dem des Eintrags entsprechen (sonst RECEIPT_AMOUNT_MISMATCH), seine Umsatzsteuer mindestens der gebuchten Vorsteuer (sonst RECEIPT_TAX_MISMATCH). idempotencyKey ist Pflicht.",
      { ...cashShape, cashEntryId: bankApiIdSchema, incomingInvoiceId: bankApiIdSchema, idempotencyKey: bankIdempotencyKey },
      (orgId, { cashBookId, cashEntryId, ...body }) => linkCashEntryReceipt(orgId, cashBookId, cashEntryId, body, body.idempotencyKey, MCP_ACTOR),
    ),
  );

  server.registerTool(
    "list_missing_receipts",
    ...def(
      "Buchungen ohne Beleg auflisten",
      "Listet Kategorie-Buchungen von Bank und Kasse mit Belegpflicht, an denen noch kein Beleg hängt (älteste zuerst, höchstens 3 Belegvorschläge je Zeile). limit (1 bis 100) und cursor (nextCursor der Vorseite). Ein Hinweis, keine Sperre. Nur lesend.",
      missingReceiptQuerySchema.shape,
      (orgId, args) => readMissingReceipts(orgId, args),
    ),
  );

  server.registerTool(
    "create_own_receipt",
    ...def(
      "Eigenbeleg anlegen",
      "Legt für eine Ausgabe ohne Originalbeleg einen Eigenbeleg (Ersatzbeleg-PDF) an: date, amountCents (brutto), payee, reason (10 bis 500 Zeichen); ein Eigenbeleg trägt nie Vorsteuer, einen taxCode gibt es nicht. categoryKey ist ohne Verknüpfung Pflicht, mit Verknüpfung gilt die Kategorie der Buchung. Optional sofort verknüpfen (assignmentId einer Bankzuordnung oder cashEntryId, höchstens eines; eine Buchung mit Vorsteuer wird abgelehnt). Eine nicht mögliche Verknüpfung steht in link.code, der Beleg bleibt abgelegt. idempotencyKey ist Pflicht.",
      { ...ownReceiptSchema.shape },
      (orgId, body) => createOwn(orgId, body, body.idempotencyKey, MCP_ACTOR),
    ),
  );

  server.registerTool(
    "get_balance_check",
    ...def(
      "Saldo-Abgleich lesen",
      "Vergleicht je Bank-Geldkonto den jüngsten Auszugssaldo mit dem Journalsaldo: Differenz, Beginn der Abweichung, noch offene Umsätze und Umbuchungen. IBANs maskiert. Nur lesend.",
      {},
      (orgId) => readBalanceCheck(orgId),
    ),
  );

  server.registerTool(
    "list_money_accounts",
    ...def(
      "Geldkonten auflisten",
      "Listet die Geldkonten (Bank, Kasse) mit maskierter IBAN und die IBANs aus Importen ohne Geldkonto. Die Zuordnung einer IBAN gibt es nur in der Oberfläche. Nur lesend.",
      {},
      (orgId) => readMoneyAccounts(orgId),
    ),
  );

  server.registerTool(
    "list_bank_rules",
    ...def(
      "Bankregeln auflisten",
      "Listet die Bankregeln (nach Priorität); archivierte nur mit includeArchived=true. Die eigene IBAN ist maskiert, ein Gegenkonto nur als Merker. Nur lesend.",
      { includeArchived: z.boolean().optional() },
      async (orgId, { includeArchived }) => {
        const items = await readBankRules(orgId, includeArchived === undefined ? {} : { includeArchived: String(includeArchived) });
        return { items, total: items.length };
      },
    ),
  );

  server.registerTool(
    "create_bank_rule",
    ...def(
      "Bankregel anlegen",
      "Legt eine Regel an: name, mindestens eine Bedingung (direction CRDT/DBIT, accountIban, counterpartyIban, textContains, amountMinCents, amountMaxCents), categoryKey, optional taxCode, priority (1 bis 1000, Standard 100), enabled. idempotencyKey ist Pflicht (Wiederholung liefert die Regel mit replayed). Die Autobuchung einer Regel gibt es nur in der Oberfläche; Felder zur Autobuchung kennt das Werkzeug nicht und sie werden nicht übernommen (REST lehnt sie mit 400 ab).",
      { ...bankRuleSchema.shape, idempotencyKey: bankIdempotencyKey },
      (orgId, body) => createRule(orgId, body, body.idempotencyKey, MCP_ACTOR),
    ),
  );

  server.registerTool(
    "update_bank_rule",
    ...def(
      "Bankregel ändern",
      "Ändert eine Regel: fehlendes Feld = unverändert, null entfernt eine Bedingung; die IBAN-Bedingungen bleiben ohne Angabe bestehen. idempotencyKey ist Pflicht (gleiche Änderung erneut = replayed, andere Änderung = Fehler). Die Autobuchung gibt es nur in der Oberfläche; Felder dazu kennt das Werkzeug nicht und sie werden nicht übernommen (REST lehnt sie mit 400 ab).",
      { ...ruleShape, ...bankRuleUpdateSchema.shape, idempotencyKey: bankIdempotencyKey },
      (orgId, { ruleId, ...body }) => updateRule(orgId, ruleId, body, body.idempotencyKey, MCP_ACTOR),
    ),
  );

  server.registerTool(
    "archive_bank_rule",
    ...def("Bankregel archivieren", "Archiviert eine Regel (sie trifft nie wieder, bleibt aber im Trefferprotokoll). Schon archiviert = changed false. idempotencyKey ist Pflicht.", { ...ruleShape, idempotencyKey: bankIdempotencyKey }, (orgId, { ruleId, idempotencyKey }) => archiveRule(orgId, ruleId, idempotencyKey, MCP_ACTOR)),
  );

  server.registerTool(
    "list_bank_rule_hits",
    ...def(
      "Regeltreffer auflisten",
      "Listet das Trefferprotokoll der Bankregeln (neueste zuerst, limit 1 bis 200, Standard 100), optional je ruleId oder transactionId. outcome SUGGESTED, AUTO_BOOKED oder AUTO_SKIPPED mit festem reasonCode. Nur lesend.",
      bankRuleHitQuerySchema.shape,
      async (orgId, args) => {
        const items = await readRuleHits(orgId, args);
        return { items, total: items.length };
      },
    ),
  );

  server.registerTool(
    "list_cash_books",
    ...def(
      "Kassenbücher auflisten",
      "Listet die Kassenbücher mit aktuellem Bestand. Kein Kassensystem: offene Ladenkasse und Registrierkasse sind nicht abgedeckt. Nur lesend.",
      {},
      async (orgId) => {
        const items = await readCashBooks(orgId);
        return { items, total: items.length };
      },
    ),
  );

  server.registerTool(
    "create_cash_book",
    ...def(
      "Kassenbuch anlegen",
      "Legt ein Kassenbuch an: name, optional accountNumber eines vorhandenen Geldkontos (sonst das Kassenkonto der Buchungsregeln; fehlt es, CASH_ACCOUNT_MISMATCH). Kein Kassensystem. idempotencyKey ist Pflicht (Wiederholung liefert dasselbe Kassenbuch mit replayed).",
      { ...cashBookSchema.shape, idempotencyKey: bankIdempotencyKey },
      (orgId, body) => createCashBookAction(orgId, body, body.idempotencyKey, MCP_ACTOR),
    ),
  );

  server.registerTool(
    "archive_cash_book",
    ...def("Kassenbuch archivieren", "Archiviert ein Kassenbuch (nur bei Bestand 0, sonst CASH_NOT_EMPTY; es bleibt lesbar, erhält aber keine neuen Einträge). Schon archiviert = changed false. idempotencyKey ist Pflicht.", { ...cashShape, idempotencyKey: bankIdempotencyKey }, (orgId, { cashBookId, idempotencyKey }) => archiveCashBookAction(orgId, cashBookId, idempotencyKey, MCP_ACTOR)),
  );

  server.registerTool(
    "list_cash_entries",
    ...def(
      "Kassenbuch eines Monats lesen",
      "Liefert die Monatsliste eines Kassenbuchs: Anfangs- und Endbestand, Zeilen mit Bestand nach jeder Zeile, Tage mit negativem Tagesendbestand. year und month (Berliner Monat), ohne Angabe der laufende Monat. Nur lesend.",
      { ...cashShape, year: z.number().int().optional(), month: z.number().int().optional() },
      (orgId, { cashBookId, ...query }) => readCashEntries(orgId, cashBookId, query),
    ),
  );

  server.registerTool(
    "add_cash_entry",
    ...def(
      "Kasseneintrag buchen",
      "Bucht einen Kasseneintrag: date (JJJJ-MM-TT, nicht in der Zukunft), direction IN oder OUT, amountCents (brutto), categoryKey mit optionalem taxCode oder statt dessen parts (2 bis 10 Teile mit categoryKey, amountCents und optionalem taxCode, zusammen genau amountCents), optional receiptId, text. Der Bestand darf nicht negativ werden (CASH_NEGATIVE). idempotencyKey ist Pflicht.",
      { ...cashShape, ...cashEntrySchema.omit({ cashBookId: true }).shape },
      (orgId, { cashBookId, ...body }) => addEntry(orgId, cashBookId, body, body.idempotencyKey, MCP_ACTOR),
    ),
  );

  server.registerTool(
    "reverse_cash_entry",
    ...def(
      "Kasseneintrag stornieren",
      "Storniert einen Kasseneintrag per Gegeneintrag (reason 10 bis 500 Zeichen); der Eintrag muss zum Kassenbuch gehören. idempotencyKey ist Pflicht.",
      { ...cashShape, cashEntryId: cashReverseSchema.shape.cashEntryId, reason: cashReverseSchema.shape.reason, idempotencyKey: bankIdempotencyKey },
      (orgId, { cashBookId, cashEntryId, ...body }) => reverseEntry(orgId, cashBookId, cashEntryId, body, body.idempotencyKey, MCP_ACTOR),
    ),
  );

  server.registerTool(
    "count_cash",
    ...def(
      "Kassensturz erfassen",
      "Erfasst den gezählten Bestand (countedCents) zum Tag (date) gegen den Buchbestand. Bei einer Differenz ist differenceCategoryKey Pflicht (Mehrbetrag = Einnahme, Fehlbetrag = Ausgabe, ohne Steuer); optional note. idempotencyKey ist Pflicht.",
      { ...cashShape, ...cashCountSchema.omit({ cashBookId: true }).shape },
      (orgId, { cashBookId, ...body }) => countCashBook(orgId, cashBookId, body, body.idempotencyKey, MCP_ACTOR),
    ),
  );
}
