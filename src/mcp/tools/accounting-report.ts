// ── Auswertung (Buchhaltung): EÜR, USt-VA, Sondervorauszahlung, ZM, Kurzauswertung, Meldungen, 10-Tage-Regel, Anlagen, AfA-Lauf, Wertabgabe ──
// Dieselben Aktionen (`src/api/accounting-report-actions.ts`) und Zod-Schemas wie REST. Schreibende Werkzeuge tragen den
// Pflicht-Parameter `idempotencyKey` (gleiche Daten liefern das bisherige Ergebnis, andere Daten einen Fehler). Meldung als
// übermittelt markieren, USt-Jahreseinstellungen, ZM-Zeitraum und Kontenplan ergänzen gibt es nur in der Oberfläche.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
  bookWithdrawalAction,
  cancelAsset,
  createAsset,
  decideTenDayAction,
  disposeAsset,
  readAccountSheet,
  readAsset,
  readAssetCandidates,
  readAssetRegister,
  readAssets,
  readBwa,
  readDeviation,
  readDepreciationPreview,
  readEuer,
  readGuv,
  readSnapshots,
  readSpecialPrepayment,
  readSummary,
  readTenDayCandidates,
  readVatReturn,
  readZm,
  readZmCsv,
  reverseDepreciationAction,
  runDepreciationAction,
  updateAsset,
} from "@/api/accounting-report-actions";
import {
  depreciationRunSchema,
  reportDeviationQuerySchema,
  reportYearQuerySchema,
  snapshotListQuerySchema,
  tenDayDecisionSchema,
  vatPeriodQuerySchema,
  withdrawalSchema,
} from "@/schemas/accounting-report";
import {
  accountSheetQuerySchema,
  assetCancelMcpShape,
  assetDisposeMcpShape,
  depreciationPreviewQuerySchema,
  depreciationReverseMcpShape,
  fixedAssetCreateMcpShape,
  fixedAssetPatchMcpSchema,
  reportApiIdSchema,
  resultQuerySchema,
  tenDayQuerySchema,
  zmQuerySchema,
} from "@/schemas/accounting-report-api";
import { MCP_ACTOR } from "../actor";
import { accountingFail } from "./accounting";
import type { McpToolsContext, Result } from "./context";

export function registerAccountingReportTools(server: McpServer, ctx: McpToolsContext): void {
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

  /** Wie `def`, aber mit strengem Objekt: unbekannte Felder werden abgelehnt statt still verworfen (schreibende Werkzeuge). */
  function defStrict<O extends z.ZodObject>(
    title: string,
    description: string,
    inputSchema: O,
    run: (orgId: string, args: z.infer<O>) => Promise<unknown>,
  ): [{ title: string; description: string; inputSchema: O }, (args: Record<string, unknown>) => Promise<Result>] {
    return [
      { title, description, inputSchema },
      async (args): Promise<Result> => {
        try {
          const org = await ctx.requireOrg();
          return ctx.ok(JSON.stringify(await run(org.id, args as z.infer<O>), null, 2));
        } catch (e) {
          return accountingFail(ctx, e);
        }
      },
    ];
  }

  const VORERFASSUNG = "Vorerfassung, verbindlich ist die Buchführung der Kanzlei (Feld disclaimer).";

  // ── Berichte lesen ──

  server.registerTool(
    "get_euer_report",
    ...def(
      "Einnahmenüberschussrechnung lesen",
      `Einnahmenüberschussrechnung eines Jahres (year 2000 bis 2999, optional formYear für ein anderes Formularjahr): Zeilen nach Vordruck mit Aufriss, Summen, Klärposten, Hinweise, Vollständig-Kennzeichen (complete), kanonische Werte und valuesSha256. ${VORERFASSUNG} Nur lesend.`,
      reportYearQuerySchema.shape,
      (orgId, args) => readEuer(orgId, args),
    ),
  );

  server.registerTool(
    "get_vat_return",
    ...def(
      "Umsatzsteuer-Voranmeldung lesen",
      `Umsatzsteuer-Voranmeldung eines Zeitraums (year, period: Monat 01 bis 12 oder Quartal Q1 bis Q4 passend zum Voranmeldungszeitraum des Jahres, optional formYear): Summen je Kennzahl, Vordruckzeilen, Fälligkeit, Klärposten, Hinweise, kanonische Werte und valuesSha256. ${VORERFASSUNG} Als übermittelt markieren nur in der Oberfläche. Nur lesend.`,
      vatPeriodQuerySchema.shape,
      (orgId, args) => readVatReturn(orgId, args),
    ),
  );

  server.registerTool(
    "get_special_prepayment",
    ...def(
      "Sondervorauszahlung lesen",
      `Sondervorauszahlung zur Dauerfristverlängerung eines Jahres (year, optional formYear für die Vorjahreswerte): ob sie anzumelden ist, festgesetzter Wert (storedCents), Vorschlag aus dem Vorjahr, Fälligkeit, Anrechnung in der Dezember-Voranmeldung. ${VORERFASSUNG} Den Wert pflegt nur die Oberfläche. Nur lesend.`,
      reportYearQuerySchema.shape,
      (orgId, args) => readSpecialPrepayment(orgId, args),
    ),
  );

  server.registerTool(
    "get_zm_report",
    ...def(
      "Zusammenfassende Meldung lesen",
      `Zusammenfassende Meldung eines Zeitraums (year, period: Monat 01 bis 12 oder Quartal Q1 bis Q4 passend zum Meldezeitraum): Zeilen je USt-IdNr. und Art (L, S) in vollen Euro, Klärposten, Monatsmeldungs-Warnung, Hinweise, kanonische Werte und valuesSha256. ${VORERFASSUNG} Den Meldezeitraum legt nur die Oberfläche fest. Nur lesend.`,
      zmQuerySchema.shape,
      (orgId, args) => readZm(orgId, args),
    ),
  );

  server.registerTool(
    "get_zm_csv",
    ...def(
      "ZM-Datei für das Portal lesen",
      "ZM-Datei für den Import im Portal des Bundeszentralamts für Steuern (year, period): Antwort mit filename, contentType und csv (UTF-8 ohne BOM, CSV-Version 3.0). Die Datei gibt es erst nach Ende des Meldezeitraums und nicht für Kleinunternehmer; Klärposten und mehr als 1.500 Zeilen verhindern sie. Vorerfassung; es wird nichts übermittelt. Nur lesend.",
      zmQuerySchema.shape,
      async (orgId, args) => {
        const r = await readZmCsv(orgId, args);
        return { objectName: "ZmCsv", filename: r.filename, contentType: "text/csv; charset=utf-8", csv: new TextDecoder().decode(r.bytes) };
      },
    ),
  );

  server.registerTool(
    "get_report_summary",
    ...def(
      "Kurzauswertung lesen",
      `Kurzauswertung eines Jahres (year, optional formYear): Betriebseinnahmen und -ausgaben nach Kategorie und Monat mit Summe und Vorjahr, vorläufiges Ergebnis; gleiche Grundlage wie die EÜR (Zufluss/Abfluss), keine BWA. ${VORERFASSUNG} Nur lesend.`,
      reportYearQuerySchema.shape,
      (orgId, args) => readSummary(orgId, args),
    ),
  );

  server.registerTool(
    "get_bwa",
    ...def(
      "BWA lesen",
      `Betriebswirtschaftliche Auswertung eines Zeitraums (year, period: Monat 01 bis 12, Quartal Q1 bis Q4 oder YEAR, ohne Angabe YEAR): Umsatz, Material, Rohertrag, Kostenarten, Betriebsergebnis und vorläufiges Ergebnis mit Anteil an der Gesamtleistung, Vorjahr und Abweichung, auch seit Jahresbeginn; Konten je Zeile und Werte je Monat. Zählt nach Rechnungsdatum, anders als die EÜR (Zufluss/Abfluss). ${VORERFASSUNG} Nur lesend.`,
      resultQuerySchema.shape,
      (orgId, args) => readBwa(orgId, args),
    ),
  );

  server.registerTool(
    "get_guv",
    ...def(
      "Gewinn- und Verlustrechnung lesen",
      `Gewinn- und Verlustrechnung nach dem Gesamtkostenverfahren (§ 275 Abs. 2 HGB) für year und period (Monat, Quartal oder YEAR, ohne Angabe YEAR): Posten mit Vorjahr und Konten, Erträge positiv, Aufwendungen negativ. Entwurf für die Kanzlei, kein Jahresabschluss. ${VORERFASSUNG} Nur lesend.`,
      resultQuerySchema.shape,
      (orgId, args) => readGuv(orgId, args),
    ),
  );

  server.registerTool(
    "get_account_sheet",
    ...def(
      "Kontenblatt lesen",
      `Alle Buchungen eines Kontos (account: Kontonummer, year, optional period wie bei get_bwa, offset und limit bis 1000) mit laufendem Saldo (Soll positiv, Haben negativ), Anfangs- und Endstand, Gegenkonten und Beleg. ${VORERFASSUNG} Nur lesend.`,
      accountSheetQuerySchema.shape,
      (orgId, args) => readAccountSheet(orgId, args),
    ),
  );

  server.registerTool(
    "list_tax_report_snapshots",
    ...def(
      "Übermittelte Meldungen auflisten",
      "Als übermittelt markierte Meldungen (älteste zuerst, Original vor Berichtigung), optional nach kind (USTVA, ZM, EUER, SVZ), year und periodKey: festgehaltene Werte, valuesSha256, Quell-Hash, Berichtigungskette. Das Markieren einer Meldung gibt es nur in der Oberfläche. Nur lesend.",
      snapshotListQuerySchema.shape,
      (orgId, args) => readSnapshots(orgId, args),
    ),
  );

  server.registerTool(
    "get_report_deviation",
    ...def(
      "Abweichung zur übermittelten Meldung lesen",
      `Abweichung zwischen der letzten als übermittelt markierten Meldung eines Zeitraums und der Neuberechnung (kind USTVA, ZM, EUER oder SVZ; year; periodKey: Monat 01 bis 12, Q1 bis Q4, YEAR bzw. SVZ; optional formYear): je Schlüssel alter und neuer Wert, Hinweis „berichtigte Meldung nötig“ nur bei Abweichung im Vordruck. ${VORERFASSUNG} Nur lesend.`,
      reportDeviationQuerySchema.shape,
      (orgId, args) => readDeviation(orgId, args),
    ),
  );

  // ── 10-Tage-Regel ──

  server.registerTool(
    "list_ten_day_candidates",
    ...def(
      "Vorschläge der 10-Tage-Regel auflisten",
      "Geldbuchungen im Fenster 22.12. bis 10.01. um den Jahreswechsel des Berichtsjahres (year) mit Zieljahr, Fälligkeitsvorschlag und der aktiven Entscheidung. Nur lesend.",
      tenDayQuerySchema.shape,
      (orgId, args) => readTenDayCandidates(orgId, args),
    ),
  );

  server.registerTool(
    "decide_ten_day",
    ...defStrict(
      "10-Tage-Regel entscheiden",
      "Bestätigt oder widerruft die Jahreszuordnung einer Geldbuchung nach der 10-Tage-Regel (journalEntryId, targetYear, dueDate JJJJ-MM-TT, decision CONFIRMED oder REVOKED, reason 10 bis 500 Zeichen). idempotencyKey (8 bis 100 Zeichen) ist Pflicht: gleiche Daten liefern die bisherige Entscheidung (replayed).",
      tenDayDecisionSchema,
      (orgId, body) => decideTenDayAction(orgId, body, body.idempotencyKey, MCP_ACTOR),
    ),
  );

  // ── Anlagen ──

  server.registerTool(
    "list_fixed_assets",
    ...def(
      "Anlagegüter auflisten",
      "Alle Anlagegüter der Firma nach Nummer mit Status (ACTIVE, DISPOSED, CANCELLED) und Buchwert zum heutigen Tag. Nur lesend.",
      {},
      (orgId) => readAssets(orgId),
    ),
  );

  server.registerTool(
    "get_fixed_asset",
    ...def(
      "Anlagegut lesen",
      "Ein Anlagegut mit Abschreibungsplan je Jahr (geplant, gebucht), Ereignissen (AfA, Abgang, Storno, Gegenbuchung; die Ereignis-Id der AfA braucht reverse_depreciation) und Buchwert. Nur lesend.",
      { assetId: reportApiIdSchema },
      (orgId, { assetId }) => readAsset(orgId, assetId),
    ),
  );

  server.registerTool(
    "create_fixed_asset",
    ...defStrict(
      "Anlagegut anlegen",
      "Legt ein Anlagegut an: source LINE (acquisitionLineId aus list_asset_candidates, optional acquisitionDate), MANUAL (acquisitionDate, costCents, ledgerAccountId) oder OPENING (Altbestand: acquisitionDate, costCents, openingBookValueCents, openingRemainingMonths, ledgerAccountId, optional takeoverMonth JJJJ-MM); dazu name, group (INTANGIBLE, VEHICLE, OFFICE, OTHER), method (LINEAR mit usefulLifeMonths, GWG, POOL). Anschaffungskosten, Datum, Methode und Konto sind danach unveränderlich. idempotencyKey ist Pflicht.",
      z.object(fixedAssetCreateMcpShape).strict(),
      (orgId, body) => createAsset(orgId, body, body.idempotencyKey, MCP_ACTOR),
    ),
  );

  // Strenges Objekt: ein Betrag, Datum oder anderes unveränderliches Feld wird abgelehnt (nicht still ignoriert), wie bei REST.
  server.registerTool(
    "update_fixed_asset",
    {
      title: "Anlagegut ändern",
      description:
        "Ändert den Stammtext eines Anlageguts: name, inventoryNo, note (null löscht). Betrag, Datum, Methode, Nutzungsdauer und Konto sind unveränderlich (andere Felder werden abgelehnt). idempotencyKey ist Pflicht.",
      inputSchema: fixedAssetPatchMcpSchema,
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const { assetId, ...body } = args;
        return ctx.ok(JSON.stringify(await updateAsset(org.id, assetId, body, body.idempotencyKey, MCP_ACTOR), null, 2));
      } catch (e) {
        return accountingFail(ctx, e);
      }
    },
  );

  server.registerTool(
    "dispose_fixed_asset",
    ...defStrict(
      "Anlagegut ausbuchen (Abgang)",
      "Bucht den Abgang eines Anlageguts (date, kind SALE oder SCRAP, reason 10 bis 500 Zeichen): zeitanteilige AfA des Abgangsjahres und Restbuchwert werden gebucht, das Anlagekonto ausgebucht; einen Verkaufserlös bucht die Bankzuordnung. idempotencyKey ist Pflicht.",
      z.object(assetDisposeMcpShape).strict(),
      (orgId, { assetId, ...body }) => disposeAsset(orgId, assetId, body, body.idempotencyKey, MCP_ACTOR),
    ),
  );

  server.registerTool(
    "cancel_fixed_asset",
    ...defStrict(
      "Anlagegut stornieren",
      "Storniert ein Anlagegut (reason 10 bis 500 Zeichen), solange keine AfA gebucht und kein Abgang erfasst ist; bei Altbestand wird die Eröffnungsbuchung gegengebucht, eine Anschaffungszeile wieder freigegeben. idempotencyKey ist Pflicht.",
      z.object(assetCancelMcpShape).strict(),
      (orgId, { assetId, ...body }) => cancelAsset(orgId, assetId, body, body.idempotencyKey, MCP_ACTOR),
    ),
  );

  server.registerTool(
    "list_asset_candidates",
    ...def(
      "Anschaffungen ohne Anlagegut auflisten",
      "Soll-Buchungszeilen auf Anlagekonten, zu denen noch kein Anlagegut besteht (neueste zuerst); lineId für create_fixed_asset mit source LINE. Ein Hinweis, keine Sperre. Nur lesend.",
      {},
      (orgId) => readAssetCandidates(orgId),
    ),
  );

  // ── AfA-Lauf ──

  server.registerTool(
    "preview_depreciation",
    ...def(
      "Abschreibungslauf vorab ansehen",
      "Vorschau des Abschreibungslaufs eines Jahres (year): je Anlagegut Betrag, Konten und Buchungstag 31.12., Summe, Kandidaten, Blocker (z. B. Vorjahr fehlt, Dezember geschlossen) und previewHash. run_depreciation braucht genau diesen Hash. Nur lesend.",
      depreciationPreviewQuerySchema.shape,
      (orgId, args) => readDepreciationPreview(orgId, args),
    ),
  );

  server.registerTool(
    "run_depreciation",
    ...defStrict(
      "Abschreibungslauf buchen",
      "Bucht den Abschreibungslauf eines Jahres (year, previewHash der zuvor gelesenen Vorschau): je Anlagegut eine Buchung zum 31.12., genau einmal je Gut und Jahr (nach später gebuchtem Skonto eine weitere über den Unterschied). Hat sich die Vorschau geändert, wird nichts gebucht (PREVIEW_CHANGED). idempotencyKey ist Pflicht.",
      depreciationRunSchema,
      (orgId, body) => runDepreciationAction(orgId, body, body.idempotencyKey, MCP_ACTOR),
    ),
  );

  server.registerTool(
    "reverse_depreciation",
    ...defStrict(
      "Abschreibung gegenbuchen",
      "Hebt eine gebuchte Abschreibung (eventId aus get_fixed_asset) per Gegenbuchung auf (year, reason 10 bis 500 Zeichen). Ist der Dezember geschlossen, steht die Gegenbuchung im ersten offenen Folgemonat (shifted). idempotencyKey ist Pflicht.",
      z.object(depreciationReverseMcpShape).strict(),
      (orgId, { eventId, ...body }) => reverseDepreciationAction(orgId, eventId, body, body.idempotencyKey, MCP_ACTOR),
    ),
  );

  server.registerTool(
    "get_asset_register",
    ...def(
      "Anlagenverzeichnis lesen",
      `Anlagenverzeichnis eines Jahres (year, optional formYear): je Anlagegut Anschaffung, Zugang, AfA, Abgang, Buchwerte, Summen je Gruppe, Sammelposten, GWG-Verzeichnis und die Werte der Anlage AVEÜR (null ohne Formulartabelle). ${VORERFASSUNG} Nur lesend.`,
      reportYearQuerySchema.shape,
      (orgId, args) => readAssetRegister(orgId, args),
    ),
  );

  // ── Wertabgabe ──

  server.registerTool(
    "book_withdrawal",
    ...defStrict(
      "Unentgeltliche Wertabgabe buchen",
      "Bucht eine unentgeltliche Wertabgabe (categoryKey einer Wertabgabe-Kategorie, date, netCents: Bemessungsgrundlage netto, die der Bediener angibt; reason 10 bis 500 Zeichen): Privatentnahme brutto gegen Erlös und Umsatzsteuer (sofort fällig); bei Kleinunternehmern (§ 19 UStG) ohne Umsatzsteuer und ohne Kennzahl; keine Automatik, kein Fahrtenbuch. idempotencyKey ist Pflicht.",
      withdrawalSchema,
      (orgId, body) => bookWithdrawalAction(orgId, body, body.idempotencyKey, MCP_ACTOR),
    ),
  );
}
