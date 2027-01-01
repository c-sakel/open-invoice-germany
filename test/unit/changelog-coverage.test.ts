/**
 * Jede steuerlich erhebliche Änderung steht im Änderungsprotokoll. Dieser Test liest den Quelltext und fällt auf, wenn
 *  - eine neue Tabelle keine Einstufung hat,
 *  - eine Funktion eine protokollpflichtige Tabelle schreibt, ohne zu protokollieren,
 *  - ein Aufrufer aus Oberfläche, Schnittstelle oder KI-Assistent nicht sagt, wer es war.
 * Ausnahmen stehen hier mit Grund; eine überholte Ausnahme ist ebenfalls ein Fehler.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { AUDIT_TABLES } from "@/domain/audit/logged-fields";

const ROOT = path.resolve(__dirname, "../..");

/** Jede schreibende Funktion protokolliert in derselben Transaktion. */
const LOGGED = new Set(
  `organization customer customerAddress customerNote product numberRange paymentMethod textTemplate documentSettings dunningStage dunningSettings baseInterestRate exchangeRate
   quote quoteLine invoice invoiceLine finalInvoiceDeduction payment archivedDocument deliveryNote deliveryNoteLine dunning recurringInvoice recurringInvoiceLine recurringUsage ossInvoiceDecision ossReturn
   documentAttachment documentRelation emailLog postalJob quoteShareLink
   incomingInvoice incomingAllocation incomingPayment incomingSupplierRule inboundMailAttachment inboundMailboxSettings extractionSettings recurringExpense recurringExpenseOccurrence
   externalIncome externalIncomeLine externalIncomePayment paymentOrder paymentOrderItem
   bankStatementImport bankStatementBalance bankTransaction bankMatch bankAssignment bankRule bankConnection bankConnectionAccount bankFetchSettings paymentRule paymentProviderSettings paymentProviderAccount
   cashBook cashEntry cashCount cashForecastSettings financePlanLine
   accountingSettings advisorReportSettings fiscalYear ledgerAccount bookingCategory journalEntry journalLine postingTask accountingPeriod costCenter fixedAsset assetEvent taxReportSnapshot euerYearDecision yearEndCheck
   datevSettings datevAccountMapping datevExport datevExportItem
   procedureDocVersion controlReport controlReportAck numberGapExplanation retentionHold restoreTestEntry externalArchive
   travelEntry timeEntry project shopConnection shopOrder shopRefund
   user userInvitation userAccess apiKey apiSettings mcpConnection pluginConnection webhookEndpoint`.split(/\s+/),
);

/** Die Zeile ist selbst der Nachweis: sie kommt nur dazu und wird nie geändert. */
const OWN_RECORD: Record<string, string> = {
  changeLog: "das Änderungsprotokoll selbst",
  activityLog: "Aktivitäten, nur anfügen",
  chainVerification: "Ergebnis jeder Kettenprüfung",
  vatIdCheck: "Ergebnis jeder USt-IdNr.-Prüfung",
  archiveCheckRun: "Ergebnis jeder Archivprüfung",
  externalArchiveCopy: "Verzeichnis der Kopien im zweiten Archiv; Befunde und Wiederholungen stehen im Protokoll",
  incomingInvoiceValidation: "Ergebnis jeder Prüfung einer E-Rechnung",
  stockMovement: "Lagerbuchungen, Korrektur nur als neue Bewegung",
  bankRuleHit: "welche Bankregel gegriffen hat; die Buchung steht im Protokoll",
  journalExportItem: "welche Buchung in welchem DATEV-Export war",
  postalJobEvent: "Verlauf eines Briefs",
  pluginDocument: "welcher Beleg aus einer Erweiterung kam; der Beleg selbst steht im Protokoll",
  paymentProviderEvent: "Meldungen des Zahlungsanbieters; die Zahlung steht im Protokoll",
  inboundMailMessage: "welche E-Mails gelesen wurden",
};

/** Ohne Bedeutung für Steuer und Buchführung. */
const NOT_RELEVANT: Record<string, string> = {
  customFieldDefinition: "eigene Felder ohne steuerliche Wirkung",
  contactPerson: "Ansprechpartner, nicht die Anschrift der Rechnung",
  storageLocation: "Name eines Lagerorts",
  emailTemplate: "Begleittext der E-Mail; was verschickt wurde, steht im E-Mail-Protokoll",
  mailSettings: "Zugang zum Versand",
  brandingSettings: "Aussehen",
  printSettings: "Aussehen",
  layoutDesign: "Aussehen; jede ausgestellte Rechnung ist als Datei aufbewahrt",
  layoutDesignVersion: "jede Fassung des Aussehens bleibt erhalten",
  documentTemplate: "Vorlage für neue Entwürfe",
  tag: "Ordnungshilfe",
  documentTag: "Ordnungshilfe",
  userTask: "persönliche Aufgaben",
  notification: "Hinweise in der Oberfläche",
  notificationSettings: "Hinweise in der Oberfläche",
  postalSettings: "Zugang zum Briefversand; jeder Brief steht im Protokoll",
  customerPortalSettings: "Anzeige im Kundenportal",
  customerPortalLink: "Zugang eines Kunden zum Portal",
  customerPortalEvent: "Aufrufe des Kundenportals",
  invoicePayLink: "Zahllink; die Zahlung steht im Protokoll",
  bankCounterpartyHint: "Merkhilfe für Vorschläge",
  incomingExtraction: "Vorschlag beim Auslesen; der bestätigte Beleg steht im Protokoll",
};

/** Betrieb: Sperren, Warteschlangen, Anmeldungen, Zwischenstände. */
const TECHNICAL: Record<string, string> = {
  auditExportPackage: "Auftrag und Fortschritt eines Pakets für die Prüfung; die Ausgabe selbst steht mit Prüfsumme im Protokoll (AUDIT_EXPORT)",
  procedureDocDraft: "Arbeitsstand des Fragebogens; verbindlich ist erst die Freigabe",
  controlState: "Zwischenspeicher der Kontrollen",
  systemMarker: "Merker der Installation",
  schedulerRun: "Läufe der Automatik",
  schedulerLock: "Sperre der Automatik",
  userSession: "Anmeldung",
  userPasskey: "Anmeldung ohne Passwort",
  passkeyChallenge: "Anmeldung",
  recoveryCode: "Anmeldung",
  passwordResetToken: "Anmeldung",
  timeTimer: "laufende Stoppuhr; der Zeiteintrag steht im Protokoll",
  invoiceAutoSend: "Warteschlange; der Versand steht im E-Mail-Protokoll",
  apiIdempotency: "Schutz vor doppelten Aufrufen",
  apiRequestLog: "Aufrufe der Schnittstelle",
  mcpAuthCode: "Anmeldung des KI-Assistenten",
  mcpToken: "Anmeldung des KI-Assistenten",
  webhookDelivery: "Warteschlange",
  paymentRuleRun: "Warteschlange; was die Regel ändert, steht im Protokoll",
  paymentProviderAttempt: "Zwischenstand einer Online-Zahlung",
  bankFetchRun: "Läufe des Kontoabrufs",
  shopRun: "Läufe des Shop-Abgleichs",
};

const SYSTEM_DEFAULT = "Grundwerte des Programms beim ersten Start";
const CALLER = "nur Baustein: der Aufrufer protokolliert in derselben Transaktion";
const STATE = "Stand des Abrufs, keine Einstellung";
const QUEUE = "Stand der Warteschlange; die Buchung selbst steht im Protokoll";
const HELPER = "protokolliert über die Hilfsfunktion derselben Datei";
const LOGIN = "Zähler und Zeitpunkte der Anmeldung";

/** `datei#funktion`: schreibt eine protokollpflichtige Tabelle, ohne selbst zu protokollieren. */
const EXCEPTIONS: Record<string, string> = {
  "src/domain/accounting/auto-close.ts#autoCloseOrg": "schon vorgewarnter Monat; der Abschluss selbst steht im Protokoll",
  "src/domain/accounting/report/advisor/job.ts#runAdvisorReportJob": "Zeitpunkt des letzten Versands",
  "src/domain/api-key/verify.ts#verifyApiToken": "zuletzt benutzt",
  "src/domain/external-archive/plan.ts#planFiles": "Zeitpunkt der letzten Suche",
  "src/domain/external-archive/plan.ts#planLogs": "Tag des letzten Auszugs",
  "src/domain/external-archive/run.ts#runArchive": "Zeitpunkt und Störung des letzten Laufs",
  "src/domain/external-archive/store.ts#retestArchive": "Zeitpunkt der letzten Prüfung des Zugangs",
  "src/domain/bank-fetch/feed-run.ts#conclude": STATE,
  "src/domain/bank-fetch/feed-run.ts#execute": STATE,
  "src/domain/bank-fetch/job.ts#runBankFetchJob": STATE,
  "src/domain/bank-fetch/lease.ts#acquireLease": STATE,
  "src/domain/bank-fetch/lease.ts#renewLease": STATE,
  "src/domain/bank-fetch/lease.ts#releaseLease": STATE,
  "src/domain/bank-fetch/run.ts#persistBankingInfo": STATE,
  "src/domain/bank-fetch/run.ts#concludeDone": STATE,
  "src/domain/bank-fetch/run.ts#concludeScaBlocked": STATE,
  "src/domain/bank-fetch/run.ts#executeStart": STATE,
  "src/domain/bank-fetch/run.ts#scheduleNext": STATE,
  "src/domain/bank-fetch/run.ts#holdScheduled": STATE,
  "src/domain/bank-fetch/run.ts#finishAccount": STATE,
  "src/domain/bank-fetch/setup.ts#connectBankConnection": STATE,
  "src/domain/dunning/base-rate.ts#loadBaseRates": SYSTEM_DEFAULT,
  "src/domain/accounting/seed.ts#seedAccountsAndCategories": CALLER,
  "src/domain/accounting/setup.ts#applyYears": CALLER,
  "src/domain/export/datev/mapping.ts#applyTemplate": CALLER,
  "src/domain/settings/print.ts#setPrintOptions": "nur Aussehen des Ausdrucks",
  "src/domain/delivery-note/source-lines.ts#reattachNoteLines": CALLER,
  "src/domain/attachment/manage.ts#addAttachment": HELPER,
  "src/domain/attachment/manage.ts#restore": HELPER,
  "src/domain/attachment/manage.ts#removeAttachment": HELPER,
  "src/domain/relations.ts#linkDocuments": CALLER,
  "src/domain/dunning/snapshot.ts#ensureDunningSnapshots": "hält Anschriften einer Mahnung fest, sobald sie fehlen",
  "src/domain/dunning/settings.ts#loadDunningSettings": SYSTEM_DEFAULT,
  "src/domain/masterdata/ensure.ts#ensureOrgMasterdata": SYSTEM_DEFAULT,
  "src/domain/masterdata/ensure.ts#ensureOrgEmailTemplates": SYSTEM_DEFAULT,
  "src/domain/text-template/ensure.ts#ensureOrgTextTemplates": SYSTEM_DEFAULT,
  "src/domain/email/email-log.ts#createQueuedEmailLog": "Beginn eines Versands; das Ergebnis steht im Protokoll",
  "src/domain/fx/store.ts#storeDailyRates": "amtliche Kurse mit Quelle, kommen nur dazu",
  "src/domain/fx/store.ts#computeMonthlyAverages": "aus amtlichen Kursen berechnet, kommen nur dazu",
  "src/domain/mailbox/fetch.ts#fetchMailboxForOrg": "Eingang einer Datei; Übernehmen und Verwerfen stehen im Protokoll",
  "src/domain/mailbox/fetch.ts#saveRun": STATE,
  "src/domain/mailbox/settings.ts#testMailboxConnection": STATE,
  "src/domain/incoming/validate.ts#validateIncomingInvoice": "Ergebnis der Prüfung, eigene Tabelle",
  "src/domain/incoming/validate.ts#markNotChecked": "Ergebnis der Prüfung, eigene Tabelle",
  "src/domain/invoice/paid-amount.ts#incrementPaidAmount": CALLER,
  "src/domain/invoice/paid-amount.ts#decrementPaidAmount": CALLER,
  "src/domain/invoice/payment-reversal.ts#createReversalRow": CALLER,
  "src/domain/mcp/connections.ts#purgeMcp": "räumt Verbindungen auf, die längst getrennt sind",
  "src/domain/mcp/tokens.ts#verifyAccessToken": "zuletzt benutzt",
  "src/domain/numbering/ranges.ts#assignDocumentNumber": "laufende Nummer; der Beleg mit seiner Nummer steht im Protokoll",
  "src/domain/online-payment/settings.ts#ensureAccount": "leere Zeile vor dem ersten Speichern",
  "src/domain/plugin/connect.ts#startPluginConnect": "begonnene Anmeldung; erst das Verbinden ist eine Änderung",
  "src/domain/plugin/push.ts#receivePushed": STATE,
  "src/domain/plugin/run.ts#accessToken": STATE,
  "src/domain/plugin/run.ts#fetchPluginForOrg": STATE,
  "src/domain/postal/events.ts#transitionPostalJob": CALLER,
  "src/domain/postal/send.ts#sendOne": "Beginn eines Briefs; das Ergebnis steht im Protokoll",
  "src/domain/accounting/backfill.ts#enqueueMissing": QUEUE,
  "src/domain/accounting/clarify.ts#finishPostedWithinTx": QUEUE,
  "src/domain/accounting/clarify.ts#dismissTask": HELPER,
  "src/domain/accounting/posting/enqueue.ts#enqueuePostingWithinTx": QUEUE,
  "src/domain/accounting/posting/release.ts#releaseDependentTasksWithinTx": QUEUE,
  "src/domain/accounting/posting/reset-task.ts#resetPostingTaskWithinTx": QUEUE,
  "src/domain/accounting/posting/reset-task.ts#reopenTaskAfterReversalWithinTx": QUEUE,
  "src/domain/accounting/posting/runner.ts#recordOutcomeWithinTx": QUEUE,
  "src/domain/accounting/posting/runner.ts#postWithinTx": QUEUE,
  "src/domain/accounting/settings.ts#enqueueMissedWhileDisabledWithinTx": QUEUE,
  "src/domain/income/posting.ts#queueIncomePostingWithinTx": QUEUE,
  "src/domain/income/posting.ts#cancelIncomePostingWithinTx": QUEUE,
  "src/domain/oss/settings.ts#release": QUEUE,
  "src/domain/stock/locations.ts#setLocationArchived": "Standardlagerort entfällt mit dem Lagerort",
  "src/domain/document/convert.ts#convertQuoteToOrderConfirmation": "die neue Auftragsbestätigung steht im Protokoll; hier nur der Verweis",
  "src/domain/quote-share/link.ts#resolveShareToken": "zuletzt geöffnet",
  "src/domain/expense/manage.ts#createExpense": HELPER,
  "src/domain/expense/manage.ts#updateExpense": HELPER,
  "src/domain/expense/manage.ts#setExpenseStatus": HELPER,
  "src/domain/expense/manage.ts#finishReminder": HELPER,
  "src/domain/expense/manage.ts#dismissSuggestion": HELPER,
  "src/domain/expense/manage.ts#setOccurrenceSkipped": HELPER,
  "src/domain/expense/overview.ts#syncExpenses": "berechnete Fälligkeiten",
  "src/domain/recurring/resume.ts#resumePausedRecurringWithinTx": CALLER,
  "src/domain/recurring/run-parts.ts#advanceEmptyPeriod": "nächster Stichtag nach einem Lauf; die Rechnung steht im Protokoll",
  "src/domain/recurring/run-parts.ts#advanceAfterEmit": "nächster Stichtag nach einem Lauf; die Rechnung steht im Protokoll",
  "src/domain/recurring/usage.ts#markUsageBilled": "Verweis auf die Rechnung; die Rechnung steht im Protokoll",
  "src/domain/shop/products.ts#syncProducts": STATE,
  "src/domain/shop/run.ts#runShop": STATE,
  "src/domain/shop/store.ts#accessFor": STATE,
  "src/domain/shop/sync.ts#syncOrders": STATE,
  "src/domain/shop/sync.ts#upsertOrder": "Bestellung aus dem Shop; die Rechnung oder Einnahme daraus steht im Protokoll",
  "src/domain/shop/sync.ts#importAmazon": "Bestellung aus dem Shop; die Rechnung oder Einnahme daraus steht im Protokoll",
  "src/domain/shop/sync.ts#saveRefunds": "Erstattung aus dem Shop; die Gutschrift daraus steht im Protokoll",
  "src/domain/shop/sync.ts#adoptEarlyRefunds": STATE,
  "src/domain/shop/context.ts#claimOrder": STATE,
  "src/domain/shop/income.ts#finishIncome": STATE,
  "src/domain/shop/income.ts#dailyIncomes": STATE,
  "src/domain/shop/income.ts#settleIncomes": STATE,
  "src/domain/shop/invoice.ts#settleInvoices": STATE,
  "src/domain/shop/manage.ts#retryAll": STATE,
  "src/domain/shop/process.ts#refundedBefore": STATE,
  "src/domain/shop/process.ts#orderFailed": STATE,
  "src/domain/shop/process.ts#refundFailed": STATE,
  "src/domain/shop/refund.ts#claimRefund": STATE,
  "src/domain/shop/refund.ts#correctIncome": STATE,
  "src/domain/shop/refund.ts#processRefund": STATE,
  "src/domain/auth/attempts.ts#reserveAttempt": LOGIN,
  "src/domain/auth/attempts.ts#releaseAttempt": LOGIN,
  "src/domain/auth/attempts.ts#lockIfUsedUp": LOGIN,
  "src/domain/auth/attempts.ts#clearAttempts": LOGIN,
  "src/domain/auth/passkeys.ts#finishPasskeyLogin": LOGIN,
  "src/domain/auth/password-reset.ts#requestPasswordReset": LOGIN,
  "src/domain/auth/two-factor.ts#beginTotpSetup": "noch nicht bestätigt; erst das Einschalten ist eine Änderung",
  "src/domain/auth/two-factor.ts#claimTotpStep": LOGIN,
  "src/domain/auth/two-factor.ts#renewRecoveryCodes": LOGIN,
  "src/domain/auth/users.ts#lockUsers": "nur Sperre gegen gleichzeitige Änderungen",
};

const WRITES = new Set(["create", "createMany", "createManyAndReturn", "update", "updateMany", "updateManyAndReturn", "upsert", "delete", "deleteMany"]);
const RECORDS = /\b(appendChangeLogs?|recordChanges|recordedChange|recordCreated|recordedAccountChange)(<[^>]*>)?\(/;

const models = [...readFileSync(path.join(ROOT, "prisma/schema.prisma"), "utf8").matchAll(/^model (\w+)/gm)].map((m) => m[1]!.charAt(0).toLowerCase() + m[1]!.slice(1));

function walk(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return rel === "src/generated" ? [] : walk(rel);
    return /\.tsx?$/.test(e.name) ? [rel] : [];
  });
}
const sources = new Map(walk("src").map((f) => [f, ts.createSourceFile(f, readFileSync(path.join(ROOT, f), "utf8"), ts.ScriptTarget.Latest, true)]));

const topLevelName = (s: ts.Statement): string | null =>
  (ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && s.name ? s.name.text : ts.isVariableStatement(s) ? s.declarationList.declarations[0]!.name.getText() : null;

/** Schreibstellen, deren umgebende Funktion nicht protokolliert. */
function unrecorded(): { site: string; model: string }[] {
  const out: { site: string; model: string }[] = [];
  for (const [file, sf] of sources) {
    for (const s of sf.statements) {
      if (RECORDS.test(s.getText(sf))) continue;
      const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && WRITES.has(n.expression.name.text) && ts.isPropertyAccessExpression(n.expression.expression)) {
          const model = n.expression.expression.name.text;
          if (LOGGED.has(model)) out.push({ site: `${file}#${topLevelName(s) ?? "?"}`, model });
        }
        ts.forEachChild(n, visit);
      };
      visit(s);
    }
  }
  return out;
}

describe("Änderungsprotokoll: lückenlos", () => {
  it("jede Tabelle ist genau einmal eingestuft", () => {
    const all = [...LOGGED, ...Object.keys(OWN_RECORD), ...Object.keys(NOT_RELEVANT), ...Object.keys(TECHNICAL)];
    expect(models.filter((m) => !all.includes(m)), "Neue Tabelle: bitte oben einstufen. Im Zweifel protokollieren.").toEqual([]);
    expect(all.filter((m) => !models.includes(m)), "Diese Tabelle gibt es nicht mehr").toEqual([]);
    expect(all.filter((m, i) => all.indexOf(m) !== i)).toEqual([]);
  });

  it("jede Tabelle mit Feldliste ist protokollpflichtig", () => {
    expect(Object.values(AUDIT_TABLES).map((t) => t.model).filter((m) => !LOGGED.has(m))).toEqual([]);
  });

  it("wer eine protokollpflichtige Tabelle schreibt, protokolliert in derselben Funktion oder steht als Ausnahme da", () => {
    const sites = unrecorded();
    expect(
      sites.filter((s) => !(s.site in EXCEPTIONS)).map((s) => `${s.site} (${s.model})`),
      "Bitte recordedChange/recordChanges aus src/domain/audit/record.ts benutzen oder eine Ausnahme mit Grund eintragen.",
    ).toEqual([]);
    const found = new Set(sites.map((s) => s.site));
    expect(Object.keys(EXCEPTIONS).filter((k) => !found.has(k)), "Überholte Ausnahme: bitte streichen").toEqual([]);
  });

  it("niemand schreibt an Prisma vorbei", () => {
    const raw = [...sources].filter(([, sf]) => /\$executeRaw/.test(sf.text)).map(([f]) => f);
    // Die Sperren der Datenbank lassen sich nur per SQL einrichten; Inhalte schreibt diese Datei nicht.
    expect(raw).toEqual(["src/lib/db-guards/install.ts"]);
  });

  it("Oberfläche, Schnittstelle und KI-Assistent sagen immer, wer es war", () => {
    const withActor = new Map<string, number>();
    for (const [f, sf] of sources)
      if (f.startsWith("src/domain/"))
        for (const s of sf.statements) if (ts.isFunctionDeclaration(s) && s.name) s.parameters.forEach((p, i) => p.name.getText(sf) === "actor" && p.initializer && withActor.set(s.name!.text, i));
    expect(withActor.size).toBeGreaterThan(20);
    const silent: string[] = [];
    for (const [f, sf] of sources) {
      if (!/^src\/(app|mcp|api)\//.test(f)) continue;
      const visit = (n: ts.Node): void => {
        const at = ts.isCallExpression(n) && ts.isIdentifier(n.expression) ? withActor.get(n.expression.text) : undefined;
        if (at !== undefined && (n as ts.CallExpression).arguments.length <= at) silent.push(`${f}: ${(n as ts.CallExpression).expression.getText(sf)}`);
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
    expect(silent).toEqual([]);
  });
});
