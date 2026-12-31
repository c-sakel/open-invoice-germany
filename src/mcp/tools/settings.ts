// ── Einstellungen (Beleg-Defaults, Druck, Briefpapier, Nummernkreise, Mahnwesen) ─
// Task 1 (Phase 9): reiner Move aus server.ts — Verhalten unveraendert.
import { berlinYear } from "@/lib/berlin-time";
import { z } from "zod";
import { MCP_ACTOR } from "../actor";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { loadDocumentSettings, saveDocumentSettings } from "@/domain/document/settings";
import { loadPrintSettings, savePrintSettings, setPrintOptions } from "@/domain/settings/print";
import { loadBrandingSettings, saveBrandingSettings } from "@/domain/settings/branding";
import { listNumberRanges, updateNumberRange } from "@/domain/numbering/ranges";
import { loadDunningSettings, saveDunningSettings } from "@/domain/dunning/settings";
import { listBaseRates, upsertBaseRate, deleteBaseRate, missingBaseRateHalfYear, publishedBaseRateHint } from "@/domain/dunning/base-rate";
import { NotFoundError, InvalidOperationError, ValidationError } from "@/domain/errors";
import {
  documentSettingsInputSchema,
  printSettingsInputSchema,
  printOptionsOverrideSchema,
  brandingSettingsInputSchema,
  NumberRangeDocType,
  dunningSettingsInputSchema,
  baseInterestRateInputSchema,
} from "@/schemas";
import { listLayouts } from "@/lib/pdf/layouts/registry";
import { ToolError, type McpToolsContext, type Result } from "./context";
// Fix-Welle (Abschluss-Review Phase 11b, Block 5b): `partialInputShape` lebt jetzt in
// einem eigenen Modul, damit `dunning.ts#update_dunning_stage` (dieselbe Teil-Update-
// Problematik, siehe dort) sie ebenfalls nutzen kann — siehe partial-input.ts fuer die
// ausfuehrliche Begruendung.
import { partialInputShape } from "@/schemas/partial-input";

export function registerSettingsTools(server: McpServer, ctx: McpToolsContext): void {
  // ── get_settings ─────────────────────────────────────────────────────────────
  server.registerTool(
    "get_settings",
    {
      title: "Einstellungen abrufen",
      description:
        "Liest die Einstellungen eines Bereichs: documents (Beleg-Defaults, §33), print (globale Druckoptionen, §36), branding (Briefpapier, §35 — ohne Dateiinhalte), numberRanges (Nummernkreise, §34, optional 'year'), dunning (Mahnwesen-Einstellungen, §26).",
      inputSchema: {
        area: z.enum(["documents", "print", "branding", "numberRanges", "dunning"]),
        year: z.number().int().optional().describe("Nur fuer area=numberRanges — Geschaeftsjahr (Default: laufendes Jahr)"),
      },
    },
    async ({ area, year }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        switch (area) {
          case "documents":
            return ctx.ok(JSON.stringify(await loadDocumentSettings(org.id), null, 2));
          case "print":
            return ctx.ok(JSON.stringify(await loadPrintSettings(org.id), null, 2));
          case "branding":
            return ctx.ok(JSON.stringify(await loadBrandingSettings(org.id), null, 2));
          case "numberRanges":
            return ctx.ok(JSON.stringify(await listNumberRanges(org.id, year ?? berlinYear(new Date())), null, 2));
          case "dunning":
            return ctx.ok(JSON.stringify(await loadDunningSettings(org.id), null, 2));
        }
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── update_document_settings ───────────────────────────────────────────────────
  server.registerTool(
    "update_document_settings",
    {
      title: "Beleg-Einstellungen aktualisieren",
      description:
        "Aktualisiert die org-weiten Beleg-Einstellungen (§33: Angebote/Rechnungen/Lieferscheine/wiederkehrende Rechnungen), freigegebene Steuersaetze (taxRates, Prozentwerte 0-100 mit hoechstens 2 Nachkommastellen, 1-30 Eintraege) und Kursquelle fuer Fremdwaehrungsbelege (fxRateSource: BMF_MONTHLY = amtlicher Monatsdurchschnitt, Standard; ECB_DAILY = EZB-Tageskurs, NUR mit Gestattung des Finanzamts setzen, § 16 Abs. 6 UStG). OSS-Schwelle (§ 3c Abs. 4 UStG): ossCountMode (ALL_EU_B2C = alle EU-B2C-Umsaetze, Standard; BY_PRODUCT = nur Positionen mit OSS-Kategorie) und ossWarnPercent (1-99, Standard 80). USt-IdNr.-Pruefung ueber VIES: viesCheckEnabled (Standard an) und viesCheckOnFinalize (automatische Pruefung beim Festschreiben, Standard aus). Kleinunternehmer-Umsatzgrenzen (§ 19 UStG): kuWarnPercent (1-99, Standard 80), kuBusinessStartYear (Jahr der Taetigkeitsaufnahme oder null), kuExternalRevenue (Umsatz ausserhalb des Programms je Jahr in Cent, z. B. 2025 -> 1234500, hoechstens 10 Jahre). consumerDefaultNotice: Verzugshinweis fuer Verbraucher auf Rechnungen (§ 286 Abs. 3 BGB, Standard aus). Nicht angegebene Felder bleiben unveraendert (Merge mit dem aktuellen Stand).",
      inputSchema: partialInputShape(documentSettingsInputSchema),
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const current = await loadDocumentSettings(org.id);
        const saved = await saveDocumentSettings(org.id, { ...current, ...args });
        return ctx.ok(`Beleg-Einstellungen gespeichert: ${JSON.stringify(saved)}`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── update_print_settings ──────────────────────────────────────────────────────
  server.registerTool(
    "update_print_settings",
    {
      title: "Globale Druckoptionen aktualisieren",
      description:
        "Aktualisiert die globalen Druckoptionen (§36): zehn Schalter plus die GiroCode-Groesse giroSizeMm (15-40 mm). Nicht angegebene Felder bleiben unveraendert (Merge mit dem aktuellen Stand).",
      inputSchema: partialInputShape(printSettingsInputSchema),
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const current = await loadPrintSettings(org.id);
        const saved = await savePrintSettings(org.id, { ...current, ...args });
        return ctx.ok(`Druckoptionen gespeichert: ${JSON.stringify(saved)}`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── update_branding_settings ───────────────────────────────────────────────────
  server.registerTool(
    "update_branding_settings",
    {
      title: "Briefpapier-Einstellungen aktualisieren",
      description:
        "Aktualisiert Farbe/Raender/Schriftgroesse/Fusszeilen/Absenderzeile des Briefpapiers (§35) sowie das PDF-Layout: `layoutId` (Organisationsstandard), `layoutByType` (je Belegtyp INVOICE/CREDIT_NOTE/QUOTE/ORDER_CONFIRMATION/PROFORMA/DELIVERY_NOTE/DUNNING), `footerMode` (AUTO = Stammdaten-Fusszeile, CUSTOM = footerLeft/-Center/-Right). Waehlbare Layout-Ids ueber list_pdf_layouts; `layoutId`/`layoutByType`-Werte duerfen auch ein eigenes Design referenzieren (`design:<id>`, siehe list_layout_designs). OHNE Dateien — Logo-/Hintergrund-Upload nur ueber die UI-Route (Magic-Byte-Pruefung). Nicht angegebene Felder bleiben unveraendert — Ausnahme: wird `layoutByType` mitgeschickt, ersetzt es die gesamte bisherige Zuordnung (nicht nur die genannten Belegtypen); um einen einzelnen Belegtyp zu aendern, vorher den aktuellen Stand per get_settings lesen und zusammenfuehren.",
      inputSchema: partialInputShape(
        brandingSettingsInputSchema.omit({ logoPath: true, backgroundPath: true, faviconPath: true, appLogoPath: true }),
      ),
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const current = await loadBrandingSettings(org.id);
        // Verteidigung in der Tiefe: logoPath/backgroundPath/faviconPath/appLogoPath NIE
        // aus `args` uebernehmen, selbst wenn ein Aufrufer sie mitschickt — die
        // inputSchema-Validierung des McpServer-Dispatchers wuerde sie zwar bereits
        // herausfiltern (Zod-Objekt ohne .passthrough), aber ein direkter Handler-Aufruf
        // (z. B. in Tests) umgeht diese Schicht. Datei-Uploads laufen ausschliesslich
        // ueber die UI-Route (Fix-Welle 12c Fix 1: faviconPath/appLogoPath ergaenzt,
        // dieselbe Regel wie logoPath/backgroundPath).
        const {
          logoPath: _ignoredLogoPath,
          backgroundPath: _ignoredBackgroundPath,
          faviconPath: _ignoredFaviconPath,
          appLogoPath: _ignoredAppLogoPath,
          ...safeArgs
        } = args as Record<string, unknown>;
        void _ignoredLogoPath;
        void _ignoredBackgroundPath;
        void _ignoredFaviconPath;
        void _ignoredAppLogoPath;
        const saved = await saveBrandingSettings(org.id, {
          ...current,
          ...safeArgs,
          logoPath: current.logoPath,
          backgroundPath: current.backgroundPath,
          faviconPath: current.faviconPath,
          appLogoPath: current.appLogoPath,
        });
        return ctx.ok(`Briefpapier-Einstellungen gespeichert: ${JSON.stringify(saved)}`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof ValidationError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── update_number_range ────────────────────────────────────────────────────────
  server.registerTool(
    "update_number_range",
    {
      title: "Nummernkreis aktualisieren",
      description:
        "Aktualisiert Muster/Praefix/Polsterung/jaehrlichen Reset/naechste Nummer eines Nummernkreises (§34, u.a. CUSTOMER/PRODUCT/INVOICE/ANGEBOT/...). Nummern koennen nie zurueckgedreht werden (GoBD). Nicht angegebene Felder bleiben unveraendert (Merge mit dem aktuellen Stand des laufenden Jahres).",
      inputSchema: {
        docType: NumberRangeDocType,
        pattern: z.string().optional(),
        prefix: z.string().optional(),
        seqPadding: z.number().int().min(1).max(8).optional(),
        yearlyReset: z.boolean().optional(),
        nextValue: z.number().int().min(1).optional(),
      },
    },
    async ({ docType, ...args }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const year = berlinYear(new Date());
        const ranges = await listNumberRanges(org.id, year);
        const current = ranges.find((r) => r.docType === docType);
        if (!current) return ctx.fail(`Unbekannter Nummernkreis-Typ "${docType}".`);
        const merged = {
          pattern: args.pattern ?? current.pattern,
          prefix: args.prefix ?? current.prefix,
          seqPadding: args.seqPadding ?? current.seqPadding,
          yearlyReset: args.yearlyReset ?? current.yearlyReset,
          nextValue: args.nextValue ?? current.currentValue + 1,
        };
        const saved = await updateNumberRange(org.id, docType, merged, MCP_ACTOR);
        return ctx.ok(`Nummernkreis "${docType}" gespeichert: ${JSON.stringify(saved)}`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof InvalidOperationError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── set_print_options ────────────────────────────────────────────────────────
  // S9 (Fix-Welle, Final-Review): MCP-Pendant zu PUT /api/{invoices,documents,
  // delivery-notes}/[id]/print-options — dieselbe Domain-Funktion (setPrintOptions),
  // dieselbe Zod-Validierung (printOptionsOverrideSchema), kein Bypass-Pfad (§55).
  server.registerTool(
    "set_print_options",
    {
      title: "Beleg-individuelle Druckoptionen setzen",
      description:
        "Setzt die Beleg-individuelle Ueberschreibung der globalen Druckoptionen (§36) UND optional des PDF-Layouts (layoutId, Phase 11b) fuer eine Rechnung/Gutschrift (kind=INVOICE), ein Angebot/eine Auftragsbestaetigung (kind=QUOTE) oder einen Lieferschein (kind=DELIVERY_NOTE). Nur erlaubt, solange der Beleg im Entwurf (DRAFT) ist. Nur die uebergebenen Felder werden gesetzt (Ersatz der bisherigen Ueberschreibung, kein Merge). Waehlbare Layout-Ids ueber list_pdf_layouts.",
      inputSchema: {
        kind: z.enum(["INVOICE", "QUOTE", "DELIVERY_NOTE"]),
        id: z.string().min(1),
        options: printOptionsOverrideSchema,
      },
    },
    async ({ kind, id, options }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const saved = await setPrintOptions(org.id, { kind, id }, options);
        return ctx.ok(`Druckoptionen fuer ${kind} "${id}" gespeichert: ${JSON.stringify(saved)}`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── list_pdf_layouts ─────────────────────────────────────────────────────────
  // Phase 11b, Task 8: feste Liste der sieben PDF-Layouts (kein Input) — dieselbe
  // Funktion, die auch /api/v1/Layout (src/app/api/v1/Layout/route.ts) und die
  // Briefpapier-Galerie (Task 7) nutzen.
  server.registerTool(
    "list_pdf_layouts",
    {
      title: "PDF-Layouts auflisten",
      description:
        "Liste der sieben festen PDF-Layouts (id, name, description); eigene Designs ueber list_layout_designs/save_layout_design (Referenz `design:<id>`). Auswahl je Belegtyp ueber update_branding_settings {layoutId, layoutByType}, je Beleg ueber set_print_options {options: {layoutId}}.",
      inputSchema: {},
    },
    async (): Promise<Result> => ctx.ok(JSON.stringify(listLayouts(), null, 2)),
  );

  // ── update_dunning_settings ────────────────────────────────────────────────────
  server.registerTool(
    "update_dunning_settings",
    {
      title: "Mahnwesen-Einstellungen aktualisieren",
      description:
        "Aktualisiert die org-weiten Mahnwesen-Einstellungen (§26, Nachtrag Phase 7/§55: autoCreate, autoSend, Basiszinssatz, Karenztage). Nicht angegebene Felder bleiben unveraendert.",
      inputSchema: partialInputShape(dunningSettingsInputSchema),
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        // Fix-Welle (Phase 14a, Task 4, R6): `args` UNGEMISCHT durchreichen — `saveDunningSettings`
        // merged jetzt selbst mit dem aktuellen Stand und muss dafuer sehen, welche Felder der
        // Aufrufer WIRKLICH mitgeschickt hat (Altschreibweg-Erkennung fuer baseInterestRateBp/
        // baseRateValidFrom, siehe dortiger Kommentar). Ein vorheriges `{ ...current, ...args }`
        // haette baseInterestRateBp IMMER in die Merge-Eingabe gemischt, auch wenn der Aufrufer
        // nur z. B. autoSend aendern wollte.
        const saved = await saveDunningSettings(org.id, args);
        return ctx.ok(`Mahnwesen-Einstellungen gespeichert: ${JSON.stringify(saved)}`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── list_base_interest_rates ────────────────────────────────────────────────────
  // Phase 14a, Task 4 (R6): Basiszinssatz-Halbjahrestabelle (§ 288 Abs. 1 Satz 2 BGB) —
  // seit Task 3 die alleinige Quelle der Verzugszinsberechnung, ersetzt das einzelne
  // Feld DunningSettings.baseInterestRateBp. Dieselbe Domain-Funktion wie
  // /api/v1/BaseInterestRate (GET) und die Server-Action fuer die Oberflaeche.
  server.registerTool(
    "list_base_interest_rates",
    {
      title: "Basiszinssatz-Historie auflisten",
      description:
        "Listet die Basiszinssatz-Historie der Organisation (§ 288 Abs. 1 Satz 2 BGB, Bekanntgabe der Deutschen Bundesbank zum 01.01./01.07.), aufsteigend nach 'gueltig ab', als JSON-Array im ersten Text-Block; fehlt fuer das laufende Halbjahr ein Satz, folgt ein zweiter Text-Block mit einer Warnung (bis zur Eingabe wird mit dem letzten Satz gerechnet). Der fuer einen Tag gueltige Satz ist der Eintrag mit dem groessten 'gueltig ab' <= diesem Tag.",
      inputSchema: {},
    },
    async (): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const rates = await listBaseRates(org.id);
        const missing = missingBaseRateHalfYear(rates, new Date());
        const content: Result["content"] = [{ type: "text", text: JSON.stringify(rates, null, 2) }];
        if (missing) {
          content.push({
            type: "text",
            text: `Warnung: Für das ${missing.label} ist kein Basiszinssatz gepflegt; bis zur Eingabe wird mit dem letzten Satz gerechnet.${publishedBaseRateHint(missing.validFrom)}`,
          });
        }
        return { content };
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── set_base_interest_rate ───────────────────────────────────────────────────────
  server.registerTool(
    "set_base_interest_rate",
    {
      title: "Basiszinssatz anlegen oder ueberschreiben",
      description:
        "Legt einen Basiszinssatz zu einem Stichtag an oder ueberschreibt den bestehenden Eintrag zu genau diesem Stichtag (Upsert auf 'gueltig ab', § 288 Abs. 1 Satz 2 BGB). rateBp in Basispunkten (127 = 1,27 %, 0-2000). Wirkt erst auf Mahnungen, die NACH dem Speichern erstellt werden — festgeschriebene Mahnungen behalten ihren Snapshot.",
      inputSchema: baseInterestRateInputSchema.shape,
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const saved = await upsertBaseRate(org.id, args);
        return ctx.ok(`Basiszinssatz gespeichert: ${JSON.stringify(saved)}`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── delete_base_interest_rate ────────────────────────────────────────────────────
  server.registerTool(
    "delete_base_interest_rate",
    {
      title: "Basiszinssatz loeschen",
      description:
        "Loescht einen Basiszinssatz-Eintrag der Organisation. Der letzte verbleibende Eintrag kann nicht geloescht werden — die Verzugszinsberechnung braucht mindestens einen Satz.",
      inputSchema: { id: z.string().min(1) },
    },
    async ({ id }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        await deleteBaseRate(org.id, id);
        return ctx.ok(`Basiszinssatz "${id}" geloescht.`);
      } catch (e) {
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof ValidationError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );
}
