/**
 * Zugriffsstufe je Server-Aktion ("use server"-Datei -> exportierter Name). Der Proxy (src/proxy.ts) und die Anmeldepruefung
 * in der Aktion (require-session.ts) schlagen hier nach. Fehlt eine Aktion, darf sie nur der Inhaber ausfuehren; der Test
 * access-coverage.test.ts schlaegt dann fehl. Neue Aktion: hier eintragen und die niedrigste passende Stufe waehlen.
 * `read` nur fuer Aktionen, die nichts schreiben und keine Zugangsdaten liefern. Der Bereich (Rechnungen, Bank ...) steht in
 * access-areas.ts.
 */
import { scopeOfAction } from "@/lib/auth/access-areas";
import { OWNER_ONLY, type Access, type Need } from "@/lib/auth/roles";

export const ACTION_ACCESS: Readonly<Record<string, Readonly<Record<string, Access>>>> = {
  // ── Taegliche Arbeit ──
  "src/app/actions/invoices.ts": { finalizeAction: "work", cancelAction: "work", markInvoicesPaidAction: "work" },
  "src/app/actions/masterdata.ts": {
    saveOrganization: "work",
    saveCustomer: "work",
    createCustomerInline: "work",
    archiveCustomer: "work",
    saveProduct: "work",
    createProductInline: "work",
    archiveProduct: "work",
  },
  "src/app/actions/customer-notes.ts": { saveCustomerNoteAction: "work", deleteCustomerNoteAction: "work" },
  "src/app/actions/task.ts": { saveTaskAction: "work", completeTaskAction: "work", reopenTaskAction: "work", deleteTaskAction: "work" },
  "src/app/actions/oss.ts": { saveOssSettingsAction: "owner", decideOssInvoicesAction: "owner", markOssReturnAction: "work", reopenOssReturnAction: "owner" },
  "src/app/actions/year-end.ts": { setYearEndCheckAction: "work" },
  "src/app/actions/plan.ts": { savePlanAction: "work", prefillPlanAction: "work" },
  "src/app/actions/income.ts": {
    saveIncomeAction: "work",
    discardIncomeAction: "work",
    reopenIncomeAction: "work",
    rereadIncomeAction: "work",
    payIncomeAction: "work",
    reverseIncomePaymentAction: "work",
    payIncomeFromBankAction: "work",
  },
  "src/app/actions/shop.ts": {
    connectShopAction: "owner",
    saveShopAction: "owner",
    pauseShopAction: "owner",
    removeShopAction: "owner",
    fetchShopAction: "work",
    retryShopAction: "work",
    retryShopOrderAction: "work",
    draftShopOrderAction: "work",
    dismissShopOrderAction: "work",
    dismissShopRefundAction: "work",
    creditShopRefundAction: "work",
  },
  "src/app/actions/vat-check.ts": { checkVatIdAction: "work" },
  "src/app/actions/cost-centers.ts": { saveCostCenterAction: "work", archiveCostCenterAction: "work", deleteCostCenterAction: "work", assignCostCenterAction: "work" },
  "src/app/actions/projects.ts": { saveProjectAction: "work", setProjectStatusAction: "work", deleteProjectAction: "work", assignProjectAction: "work" },
  "src/app/actions/tags.ts": { saveTagAction: "work", deleteTagAction: "work", tagDocumentAction: "work", untagDocumentAction: "work" },
  "src/app/actions/templates.ts": { saveEmailTemplateAction: "work", deleteEmailTemplateAction: "work", setDefaultEmailTemplateAction: "work" },
  "src/app/actions/text-templates.ts": { saveTextTemplateAction: "work", deleteTextTemplateAction: "work", setDefaultTextTemplateAction: "work" },
  "src/app/actions/templates-doc.ts": { saveTemplateFromDocumentAction: "work", renameTemplateAction: "work", deleteTemplateAction: "work", applyTemplateAction: "work" },
  "src/app/actions/exchange-rate.ts": { previewFxRateAction: "work", upsertExchangeRateAction: "work", refreshExchangeRatesAction: "work" },
  "src/app/actions/stock.ts": {
    bookStockAction: "work",
    startTrackingAction: "work",
    scanAction: "work",
    saveLocationAction: "work",
    createLocationSeriesAction: "work",
    archiveLocationAction: "work",
  },
  "src/app/actions/time.ts": {
    startTimerAction: "work",
    stopTimerAction: "work",
    discardTimerAction: "work",
    saveTimeAction: "work",
    deleteTimeAction: "work",
    saveWeekCellAction: "work",
    billTimesAction: "work",
    discardTimeDraftAction: "work",
    releaseTimesAction: "work",
  },
  "src/app/actions/travel.ts": { saveTravelAction: "work", deleteTravelAction: "work", bookTravelAction: "work", releaseTravelAction: "work" },
  "src/app/actions/expense.ts": {
    saveExpenseAction: "work",
    setExpenseStatusAction: "work",
    skipOccurrenceAction: "work",
    finishReminderAction: "work",
    dismissExpenseAction: "work",
  },
  "src/app/actions/transfer.ts": { prepareTransferAction: "work", revertTransferAction: "work" },
  "src/app/actions/forecast.ts": { setManualBalanceAction: "work" },
  "src/app/actions/incoming-learning.ts": { pinSupplierAction: "work", forgetSupplierAction: "work" },
  "src/app/eingang/actions.ts": {
    revalidateIncomingAction: "work",
    setIncomingStatusAction: "work",
    updateIncomingAction: "work",
    setIncomingDocTypeAction: "work",
    extractIncomingAction: "work",
    createContactFromIncomingAction: "work",
  },
  "src/app/eingang/bulk-actions.ts": { bookSureAction: "work", setCategoryAction: "work", markPaidAction: "work" },
  "src/app/actions/incoming-reread.ts": { rereadIncomingAction: "work" },
  "src/app/eingang/postfach/actions.ts": { acceptInboundAction: "work", acceptInboundBatchAction: "work", discardInboundAction: "work", restoreInboundAction: "work" },
  "src/app/bankabgleich/actions.ts": {
    confirmMatchAction: "work",
    ignoreAction: "work",
    reopenAction: "work",
    undoAction: "work",
    returnAction: "work",
    searchInvoicesAction: "work",
  },
  "src/app/bankabgleich/accounting-actions.ts": {
    loadAssignContextAction: "work",
    assignAction: "work",
    acceptProposalsAction: "work",
    undoAcceptedAction: "work",
    undoAssignmentAction: "work",
    linkReceiptAction: "work",
    ownReceiptAction: "work",
    searchIncomingAction: "work",
    createRuleFromLearnedAction: "work",
  },
  "src/app/bankabgleich/fetch-actions.ts": { startBankFetchAction: "work", continueBankFetchAction: "work", cancelBankFetchAction: "work" },
  "src/app/bankabgleich/verbinden/actions.ts": {
    searchBanksAction: "work",
    connectFeedAction: "owner",
    fetchFeedsAction: "work",
    disconnectFeedAction: "owner",
    selectFeedAccountsAction: "owner",
  },
  "src/app/kunden/[id]/portal-actions.ts": { createPortalLinkAction: "work", revokePortalLinkAction: "work", revealPortalUrlAction: "work", sendPortalLinkAction: "work" },
  "src/app/rechnungen/[id]/auto-send-actions.ts": { retryAutoSendAction: "work" },
  "src/app/rechnungen/[id]/pay-link-actions.ts": { ensurePayLinkAction: "work", disablePayLinkAction: "work", refreshPayLinkAction: "work" },
  "src/app/actions/postal.ts": {
    savePostalSettingsAction: "owner",
    testPostalConnectionAction: "owner",
    quotePostalAction: "work",
    sendByPostAction: "work",
    cancelPostalJobAction: "work",
    resolveUnknownPostalJobAction: "work",
    quotePendingBatchAction: "work",
    sendPendingBatchAction: "work",
  },

  // ── Buchhaltung: buchen ist Arbeit, einschalten und wieder oeffnen nur Inhaber ──
  "src/app/actions/accounting.ts": {
    loadClarifyCountAction: "read",
    previewAccountingSetupAction: "owner",
    completeAccountingSetupAction: "owner",
    answerZeroRateQuestionAction: "owner",
    changeBookkeepingStartAction: "owner",
    setAccountingEnabledAction: "owner",
    createYearLikeLastAction: "owner",
    setTaxationAction: "owner",
    confirmFiscalYearCompleteAction: "owner",
    reopenPeriodAction: "owner",
    runBackfillAction: "owner",
    runPostingNowAction: "work",
    retryClarifyAction: "work",
    addMissingAccountAction: "owner",
    bookNextOpenMonthAction: "work",
    resolveTaskManuallyAction: "work",
    previewIstCreditAction: "work",
    confirmIstCreditAction: "work",
    dismissTaskAction: "work",
    closePeriodAction: "work",
    handOverPeriodAction: "work",
    createManualEntryAction: "work",
    reverseEntryAction: "work",
  },
  "src/app/actions/accounting-incoming.ts": {
    saveIncomingAllocationAction: "work",
    saveIncomingFxRateAction: "work",
    bookIncomingAction: "work",
    saveAndBookIncomingAction: "work",
    bookReceiptAction: "work",
    saveReceiptAction: "work",
    previewReceiptAction: "work",
    undoReceiptBookingAction: "work",
    bookWithPaymentAction: "work",
    reverseIncomingBookingAction: "work",
    recordIncomingPaymentAction: "work",
    reverseIncomingPaymentAction: "work",
  },
  "src/app/actions/accounting-cash.ts": {
    loadMissingReceiptsCountAction: "read",
    createCashBookAction: "work",
    startCashAction: "work",
    loadCashReceiptAction: "work",
    archiveCashBookAction: "work",
    addCashEntryAction: "work",
    reverseCashEntryAction: "work",
    countCashAction: "work",
  },
  "src/app/actions/accounting-asset.ts": {
    createAssetAction: "work",
    disposeAssetAction: "work",
    cancelAssetAction: "work",
    runDepreciationAction: "work",
    reverseDepreciationAction: "work",
    bookWithdrawalAction: "work",
    setFiscalYearVatAction: "owner",
    setZmPeriodAction: "owner",
    extendChartAction: "owner",
  },
  "src/app/actions/accounting-report.ts": { markReportSubmittedAction: "work", decideTenDayAction: "work", setVatElsewhereAction: "work" },
  "src/app/actions/advisor-report.ts": { saveAdvisorSettingsAction: "owner", sendAdvisorReportsAction: "work" },
  "src/app/actions/accounting-datev.ts": { previewDatevBatchAction: "work", runDatevBatchAction: "work", saveDatevBatchSettingsAction: "owner", setDatevCreditorAction: "work" },

  // ── Einstellungen: `work` braucht den Bereich Einstellungen. Zugangsdaten, Benutzer und Buchungsregeln: nur Inhaber ──
  "src/app/actions/audit-package.ts": {
    startAuditPackageAction: "owner",
    removeAuditPackageAction: "owner",
  },
  "src/app/actions/users.ts": {
    inviteUserAction: "owner",
    renewInvitationAction: "owner",
    revokeInvitationAction: "owner",
    updateUserAction: "owner",
    setUserBlockedAction: "owner",
    removeUserAction: "owner",
  },
  "src/app/actions/accounting-bank-settings.ts": {
    setLedgerIbanAction: "owner",
    createBankRuleAction: "owner",
    updateBankRuleAction: "owner",
    archiveBankRuleAction: "owner",
    setRuleAutoBookAction: "owner",
  },
  "src/app/actions/base-interest-rate.ts": { upsertBaseRateAction: "work", deleteBaseRateAction: "work" },
  "src/app/actions/document-settings.ts": { saveDocumentSettingsAction: "work" },
  "src/app/actions/email.ts": { saveMailSettingsAction: "owner", sendTestMailAction: "owner" },
  "src/app/actions/layout-design.ts": { saveLayoutDesignAction: "work", archiveLayoutDesignAction: "work" },
  "src/app/actions/payment-methods.ts": { savePaymentMethodAction: "work", deletePaymentMethodAction: "work" },
  "src/app/einstellungen/auslesen/actions.ts": {
    saveExtractionSettingsAction: "owner",
    testExtractionConnectionAction: "owner",
    enableExtractionAction: "owner",
    disableExtractionAction: "owner",
  },
  "src/app/einstellungen/datev/actions.ts": {
    saveDatevSettingsAction: "owner",
    applyDatevTemplateAction: "owner",
    saveDatevMappingAction: "owner",
    confirmDatevMappingAction: "owner",
    previewDatevExportAction: "owner",
    runDatevExportAction: "owner",
  },
  "src/app/einstellungen/kontoabruf/actions.ts": {
    saveBankFetchSettingsAction: "owner",
    createBankConnectionAction: "owner",
    updateBankConnectionAction: "owner",
    archiveBankConnectionAction: "owner",
    storeBankPinAction: "owner",
    setBankAutoAction: "owner",
    selectBankAccountsAction: "owner",
    connectBankAction: "owner",
    continueBankSetupAction: "owner",
    cancelBankSetupAction: "owner",
  },
  "src/app/einstellungen/kundenportal/actions.ts": { savePortalSettingsAction: "work" },
  "src/app/einstellungen/online-zahlung/actions.ts": {
    saveOnlinePaymentSettingsAction: "owner",
    saveProviderOptionsAction: "owner",
    setProviderApiKeyAction: "owner",
    setProviderWebhookSecretAction: "owner",
    testProviderConnectionAction: "owner",
    setProviderEnabledAction: "owner",
  },
  "src/app/einstellungen/plugins/[id]/actions.ts": {
    savePluginAction: "owner",
    setPluginEnabledAction: "owner",
    disconnectPluginAction: "owner",
    registerPluginAction: "owner",
    testPluginAction: "owner",
    createPushKeyAction: "owner",
    connectPluginAction: "owner",
    fetchPluginNowAction: "owner",
  },
  "src/app/einstellungen/postfach/actions.ts": {
    saveMailboxSettingsAction: "owner",
    testMailboxConnectionAction: "owner",
    setMailboxEnabledAction: "owner",
    fetchMailboxNowAction: "owner",
  },
  "src/app/einstellungen/zahlungsregeln/actions.ts": {
    createPaymentRuleAction: "work",
    updatePaymentRuleAction: "work",
    archivePaymentRuleAction: "work",
    previewPaymentRuleAction: "work",
    retryPaymentRuleRunAction: "work",
  },

  // ── Ohne Anmeldung (Token im Link) ──
  "src/app/angebot/[token]/actions.ts": { decideOfferAction: "public" },
  "src/app/portal/[token]/actions.ts": { enterPostalCodeAction: "public", decidePortalOfferAction: "public" },
};

/** Stufe einer Aktion; unbekannt = nur Inhaber. */
export function actionAccess(name: { file: string; name: string } | null): Access {
  if (!name) return "owner";
  const file = Object.hasOwn(ACTION_ACCESS, name.file) ? ACTION_ACCESS[name.file] : undefined;
  return file && Object.hasOwn(file, name.name) ? file[name.name]! : "owner";
}

/** Stufe und Bereich einer Aktion; ohne Bereich = nur Inhaber. */
export function actionNeed(name: { file: string; name: string } | null): Need {
  const access = actionAccess(name);
  if (!name || access === "owner") return OWNER_ONLY;
  const scope = scopeOfAction(name.file, name.name) ?? [];
  if (access === "public" || access === "self") return { access, scope };
  // Der Pruefzugang fuehrt keine Aktion aus, auch keine lesende.
  return scope.length > 0 ? { access, scope, auditor: false } : OWNER_ONLY;
}
