/**
 * Pruefer-Export: Stammdaten und Einstellungen im aktuellen Stand, dazu die Erklaerung der Steuerschluessel. Aenderungen daran
 * stehen mit Zeitpunkt und Benutzer im Aenderungsprotokoll. Zugangsdaten, Kennwoerter und interne Notizen werden nie gelesen.
 */
import { dbInternal } from "@/lib/db";
import { parseRights } from "@/lib/auth/areas";
import { parseRole, ROLE_RIGHTS } from "@/lib/auth/roles";
import { TAX_CODE_LIST } from "@/domain/accounting/tax-code/codes";
import { TAX_CODE_LABEL } from "@/domain/accounting/tax-code/labels";
import { effectiveHeader, INCOMING_EXPORT_SELECT } from "@/domain/incoming/export-rows";
import { incomingInPackage } from "../export-format";
import { exportTable, paged, type ExportTable } from "./define";

/** Adresse eines geloeschten Kontos aus dem Protokoll: Akteure alter Buchungen bleiben so zuordenbar. */
function emailFromDiff(json: string): string | null {
  const m = /"email":"([^"\\]{3,320})"/.exec(json);
  return m ? m[1] : null;
}

interface SettingRow {
  area: string;
  key: string;
  value: string | number | boolean | Date | null;
}

const settings = (area: string, row: Record<string, string | number | boolean | Date | null> | null): SettingRow[] =>
  row === null ? [] : Object.entries(row).map(([key, value]) => ({ area, key, value: value instanceof Date ? value.toISOString() : value }));

export const MASTER_TABLES: readonly ExportTable[] = [
  exportTable({
    file: "firma.csv",
    name: "Firma",
    description: "Stammdaten der Firma (aktueller Stand); am Beleg gilt der dort festgehaltene Stand",
    key: 1,
    source: async (ctx) => dbInternal.organization.findMany({ where: { id: ctx.orgId }, omit: { logoPath: true } }),
    cols: [
      ["firma_id", "text", "id"], ["name", "text", "legalName"], ["inhaber", "text", "ownerName"], ["anschrift1", "text", "addressLine1"], ["anschrift2", "text", "addressLine2"], ["plz", "text", "postalCode"], ["ort", "text", "city"],
      ["land", "text", "country"], ["steuernummer", "text", "taxNumber"], ["ust_id", "text", "vatId"], ["kleinunternehmer_id", "text", "kuIdNr"], ["kleinunternehmer", "bool", "smallBusiness"], ["steuerschema", "text", "defaultTaxScheme"],
      ["iban", "text", "iban"], ["bic", "text", "bic"], ["bank", "text", "bankName"], ["glaeubiger_id", "text", "sepaCreditorId"], ["erfasst_am", "datetime", "createdAt"], ["geaendert_am", "datetime", "updatedAt"],
    ],
  }),
  exportTable({
    file: "einstellungen.csv",
    name: "Einstellungen",
    description: "Steuerlich bedeutsame Einstellungen (aktueller Stand) als Bereich, Schluessel und Wert; Betraege in Cent; fruehere Werte stehen im Aenderungsprotokoll",
    key: 2,
    source: async (ctx) => {
      const where = { orgId: ctx.orgId };
      const [accounting, documents, dunning, datev] = await Promise.all([
        dbInternal.accountingSettings.findUnique({ where, omit: { id: true, orgId: true } }),
        dbInternal.documentSettings.findUnique({
          where,
          select: {
            defaultCurrency: true, autoFinalizeOnSend: true, invoiceDueDays: true, autoDeliveryDate: true, refreshIssueDateOnFinalize: true, eInvoiceDefault: true, recurringAutoFinalizeDefault: true, recurringAutoSendDefault: true,
            taxRatesJson: true, fxRateSource: true, ossCountMode: true, ossWarnPercent: true, ossSince: true, ossDefaultKind: true, viesCheckEnabled: true, viesCheckOnFinalize: true, kuWarnPercent: true, kuBusinessStartYear: true,
            kuExternalRevenueJson: true, consumerDefaultNotice: true, updatedAt: true,
          },
        }),
        dbInternal.dunningSettings.findUnique({ where, omit: { id: true, orgId: true } }),
        dbInternal.datevSettings.findUnique({ where, omit: { id: true, orgId: true, confirmedHash: true } }),
      ]);
      return [...settings("BUCHHALTUNG", accounting), ...settings("BELEGE", documents), ...settings("MAHNUNGEN", dunning), ...settings("DATEV", datev)];
    },
    cols: [["bereich", "text", "area"], ["schluessel", "text", "key"], ["wert", "text", (r) => (typeof r.value === "number" ? String(r.value) : r.value)]],
  }),
  exportTable({
    file: "geschaeftsjahre.csv",
    name: "Geschaeftsjahre",
    description: "Geschaeftsjahre mit Besteuerung (SOLL vereinbarte, IST vereinnahmte Entgelte), Voranmeldung und Vollstaendigkeit",
    key: 1,
    source: async (ctx) => dbInternal.fiscalYear.findMany({ where: { orgId: ctx.orgId }, orderBy: { year: "asc" } }),
    cols: [
      ["jahr", "int", "year"], ["besteuerung", "text", "taxation"], ["vollstaendigkeit", "text", "completeness"], ["bestaetigt_am", "datetime", "completenessConfirmedAt"], ["bestaetigt_von", "text", "completenessConfirmedBy"],
      ["begruendung", "text", "completenessReason"], ["voranmeldung", "text", "vatPeriod"], ["dauerfristverlaengerung", "bool", "permanentExtension"], ["sondervorauszahlung", "amount", "specialPrepaymentCents"],
      ["erfasst_am", "datetime", "createdAt"], ["geaendert_am", "datetime", "updatedAt"],
    ],
  }),
  exportTable({
    file: "steuerschluessel.csv",
    name: "Steuerschluessel",
    description: "Erklaerung der Steuerschluessel in Journal und Kontierung: Bedeutung, Steuersatz, Steuerkonto und Kennzahlen der Umsatzsteuer-Voranmeldung (seite OUT Umsatz, IN Einkauf)",
    key: 1,
    source: async function* (ctx) {
      const accounts = new Map((await dbInternal.ledgerAccount.findMany({ where: { orgId: ctx.orgId, systemKey: { not: null } }, select: { systemKey: true, number: true } })).map((a) => [a.systemKey, a.number]));
      if (accounts.size === 0) return;
      yield TAX_CODE_LIST.map((c) => ({ ...c, label: TAX_CODE_LABEL[c.code], account: c.taxAccountKey === null ? null : accounts.get(c.taxAccountKey), counter: c.counterAccountKey === null ? null : accounts.get(c.counterAccountKey) }));
    },
    cols: [
      ["steuerschluessel", "text", "code"], ["bedeutung", "text", "label"], ["seite", "text", "side"], ["steuersatz", "percent", "rateBasisPoints"], ["steuerkonto", "int", "account"], ["gegenkonto_steuer", "int", "counter"],
      ["kennzahl_bemessungsgrundlage", "int", "vatKzBase"], ["kennzahl_steuer", "int", "vatKzTax"], ["kennzahl_vorsteuer", "int", "vatKzInput"], ["steuerschuld_empfaenger", "bool", "reverseCharge"],
      ["zusammenfassende_meldung", "bool", "zm"], ["betrag_statt_satz", "bool", "directAmount"],
    ],
  }),
  exportTable({
    file: "nummernkreise.csv",
    name: "Nummernkreise",
    description: "Nummernkreise je Belegart (aktueller Stand): Aufbau der Nummer und zuletzt vergebener Zaehler (jahr 0 = fortlaufend ueber alle Jahre)",
    key: 1,
    source: async (ctx) => dbInternal.numberRange.findMany({ where: { orgId: ctx.orgId }, orderBy: [{ docType: "asc" }, { year: "asc" }] }),
    cols: [
      ["nummernkreis_id", "text", "id"], ["belegart", "text", "docType"], ["jahr", "int", "year"], ["vorsatz", "text", "prefix"], ["muster", "text", "pattern"], ["stellen", "int", "seqPadding"], ["letzter_zaehler", "int", "currentValue"],
      ["aktiv", "bool", "isActive"], ["erfasst_am", "datetime", "createdAt"], ["geaendert_am", "datetime", "updatedAt"],
    ],
  }),
  exportTable({
    file: "kundenstamm.csv",
    name: "Kundenstamm",
    description: "Kontakte der Firma (Kunden und Lieferanten, aktueller Stand, ohne Notizen); wie die Angaben am Beleg standen, nennt kunden.csv",
    key: 1,
    source: (ctx) =>
      paged((p) =>
        dbInternal.customer.findMany({
          where: { orgId: ctx.orgId }, orderBy: { id: "asc" }, ...p,
          select: {
            id: true, customerNumber: true, type: true, name: true, contactName: true, addressLine1: true, addressLine2: true, postalCode: true, city: true, countryCode: true, email: true, vatId: true, vatIdValidatedAt: true, leitwegId: true,
            defaultPaymentTermsDays: true, defaultDiscountPermille: true, defaultCurrency: true, datevAccount: true, datevCreditorAccount: true, sepaMandateReference: true, sepaMandateSignedAt: true, isArchived: true, createdAt: true, updatedAt: true,
          },
        }),
      ),
    cols: [
      ["kunde_id", "text", "id"], ["kundennummer", "text", "customerNumber"], ["art", "text", "type"], ["name", "text", "name"], ["ansprechpartner", "text", "contactName"], ["anschrift1", "text", "addressLine1"], ["anschrift2", "text", "addressLine2"],
      ["plz", "text", "postalCode"], ["ort", "text", "city"], ["land", "text", "countryCode"], ["email", "text", "email"], ["ust_id", "text", "vatId"], ["ust_id_geprueft_am", "datetime", "vatIdValidatedAt"], ["leitweg_id", "text", "leitwegId"],
      ["zahlungsziel_tage", "int", "defaultPaymentTermsDays"], ["rabatt_promille", "int", "defaultDiscountPermille"], ["waehrung", "text", "defaultCurrency"], ["debitorenkonto", "int", "datevAccount"], ["kreditorenkonto", "int", "datevCreditorAccount"],
      ["sepa_mandat", "text", "sepaMandateReference"], ["sepa_mandat_vom", "date", "sepaMandateSignedAt"], ["archiviert", "bool", "isArchived"], ["erfasst_am", "datetime", "createdAt"], ["geaendert_am", "datetime", "updatedAt"],
    ],
  }),
  exportTable({
    file: "kunden_anschriften.csv",
    name: "Kundenanschriften",
    description: "Weitere Rechnungs- und Lieferanschriften der Kontakte (aktueller Stand)",
    key: 1,
    refs: [{ columns: ["kunde_id"], file: "kundenstamm.csv" }],
    source: (ctx) => paged((p) => dbInternal.customerAddress.findMany({ where: { orgId: ctx.orgId }, orderBy: { id: "asc" }, ...p })),
    cols: [
      ["anschrift_id", "text", "id"], ["kunde_id", "text", "customerId"], ["art", "text", "type"], ["bezeichnung", "text", "label"], ["anschrift1", "text", "addressLine1"], ["anschrift2", "text", "addressLine2"], ["plz", "text", "postalCode"],
      ["ort", "text", "city"], ["land", "text", "countryCode"], ["standard", "bool", "isDefault"], ["erfasst_am", "datetime", "createdAt"], ["geaendert_am", "datetime", "updatedAt"],
    ],
  }),
  exportTable({
    file: "lieferanten.csv",
    name: "Lieferanten",
    description: "Lieferanten laut den Eingangsbelegen des Zeitraums mit Zahl der Belege und Summe brutto, soweit der Beleg Kopfdaten traegt; kunde_id nennt den verknuepften Kontakt",
    refs: [{ columns: ["kunde_id"], file: "kundenstamm.csv" }],
    source: async function* (ctx) {
      const found = new Map<string, { name: string | null; vatId: string | null; taxNumber: string | null; contactId: string | null; count: number; gross: number }>();
      for await (const page of paged((p) => dbInternal.incomingInvoice.findMany({ where: incomingInPackage(ctx.orgId, ctx.window), orderBy: { id: "asc" }, ...p, select: INCOMING_EXPORT_SELECT }))) {
        for (const r of page) {
          const head = effectiveHeader(r);
          const key = JSON.stringify([head.supplierName, head.supplierVatId, r.supplierTaxNumber, r.supplierContactId]);
          const s = found.get(key) ?? { name: head.supplierName, vatId: head.supplierVatId, taxNumber: r.supplierTaxNumber, contactId: r.supplierContactId, count: 0, gross: 0 };
          s.count++;
          s.gross += head.grossCents ?? 0;
          found.set(key, s);
        }
      }
      const rows = [...found.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, s]) => s);
      const contacts = new Map((await dbInternal.customer.findMany({ where: { orgId: ctx.orgId, id: { in: [...new Set(rows.flatMap((r) => r.contactId ?? []))] } }, select: { id: true, name: true, datevCreditorAccount: true } })).map((c) => [c.id, c]));
      yield rows.map((r) => ({ ...r, contact: r.contactId === null ? undefined : contacts.get(r.contactId) }));
    },
    cols: [
      ["name", "text", (r) => r.name ?? r.contact?.name], ["ust_id", "text", "vatId"], ["steuernummer", "text", "taxNumber"], ["kunde_id", "text", "contactId"],
      ["kreditorenkonto", "int", (r) => r.contact?.datevCreditorAccount], ["belege", "int", "count"], ["summe_brutto", "amount", "gross"],
    ],
  }),
  exportTable({
    file: "artikel.csv",
    name: "Artikel",
    description: "Artikelstamm (aktueller Stand); am Beleg gilt der dort festgehaltene Preis",
    key: 1,
    source: (ctx) => paged((p) => dbInternal.product.findMany({ where: { orgId: ctx.orgId }, orderBy: { id: "asc" }, ...p })),
    cols: [
      ["artikel_id", "text", "id"], ["artikelnummer", "text", "articleNumber"], ["name", "text", "name"], ["beschreibung", "text", "description"], ["einheit", "text", "unit"], ["preis", "amount", "netPriceCents"], ["preis_ist_endpreis", "bool", "priceIncludesTax"],
      ["steuersatz", "rate", "taxRate"], ["steuerkategorie", "text", "taxCategory"], ["differenzbesteuert", "bool", "differential"], ["oss_art", "text", "ossCategory"], ["gtin", "text", "gtin"], ["lagerbestand_fuehren", "bool", "trackStock"],
      ["mindestbestand", "quantity", "minStockMilli"], ["archiviert", "bool", "isArchived"], ["erfasst_am", "datetime", "createdAt"], ["geaendert_am", "datetime", "updatedAt"],
    ],
  }),
  exportTable({
    file: "zahlungsarten.csv",
    name: "Zahlungsarten",
    description: "Zahlungsarten fuer Rechnungen (aktueller Stand)",
    key: 1,
    source: async (ctx) => dbInternal.paymentMethod.findMany({ where: { orgId: ctx.orgId }, orderBy: { code: "asc" } }),
    cols: [
      ["code", "text", "code"], ["name", "text", "name"], ["zahlungsziel_tage", "int", "paymentTermsDays"], ["text_auf_rechnung", "text", "invoiceText"], ["iban", "text", "bankIban"], ["untdid_code", "text", "untdidCode"],
      ["anbieter", "text", "onlineProvider"], ["aktiv", "bool", "isActive"], ["erfasst_am", "datetime", "createdAt"], ["geaendert_am", "datetime", "updatedAt"],
    ],
  }),
  exportTable({
    file: "mahnstufen.csv",
    name: "Mahnstufen",
    description: "Mahnstufen mit Fristen und Gebuehren (aktueller Stand)",
    key: 1,
    source: async (ctx) => dbInternal.dunningStage.findMany({ where: { orgId: ctx.orgId }, orderBy: { order: "asc" } }),
    cols: [
      ["stufe", "int", "order"], ["name", "text", "name"], ["tage_nach_faelligkeit", "int", "daysAfterDue"], ["neue_frist_tage", "int", "newDueDays"], ["gebuehr", "amount", "feeCents"], ["zinsen", "bool", "calculateInterest"],
      ["pauschale_40", "bool", "includeB2BFlatFee"], ["automatisch_versenden", "bool", "autoSend"], ["aktiv", "bool", "enabled"], ["geaendert_am", "datetime", "updatedAt"],
    ],
  }),
  exportTable({
    file: "basiszinssaetze.csv",
    name: "Basiszinssaetze",
    description: "Hinterlegte Basiszinssaetze fuer Verzugszinsen",
    key: 1,
    source: async (ctx) => dbInternal.baseInterestRate.findMany({ where: { orgId: ctx.orgId }, orderBy: { validFrom: "asc" } }),
    cols: [["gueltig_ab", "date", "validFrom"], ["zinssatz", "percent", "rateBp"], ["quelle", "text", "source"], ["erfasst_am", "datetime", "createdAt"]],
  }),
  exportTable({
    file: "benutzer.csv",
    name: "Benutzer",
    description: "Benutzerkonten mit Rolle und Rechten je Bereich als JSON (aktueller Stand, ohne Kennwoerter). Die benutzer_id steht in allen Tabellen in den Spalten mit erfasst_von, akteur oder actor. status GELOESCHT: Konto gibt es nicht mehr, die Adresse stammt aus dem Aenderungsprotokoll",
    key: 1,
    source: async (ctx) => {
      const users = await dbInternal.user.findMany({
        where: { OR: [{ orgId: ctx.orgId }, { orgId: null }] }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, email: true, role: true, createdAt: true, lastLoginAt: true, blockedAt: true, accessExpiresAt: true, totpRequired: true, totpEnabledAt: true },
      });
      const own = new Map((await dbInternal.userAccess.findMany({ where: { orgId: ctx.orgId }, select: { email: true, rightsJson: true } })).map((r) => [r.email, r.rightsJson]));
      const present = new Set(users.map((u) => u.id));
      const gone = new Map<string, string | null>();
      for (const r of await dbInternal.changeLog.findMany({ where: { orgId: ctx.orgId, entity: "USER" }, orderBy: { id: "asc" }, select: { entityId: true, diffJson: true } })) {
        if (!present.has(r.entityId)) gone.set(r.entityId, emailFromDiff(r.diffJson) ?? gone.get(r.entityId) ?? null);
      }
      const now = Date.now();
      return [
        ...users.map((u) => {
          const role = parseRole(u.role);
          const rights = role === null ? null : role === "INDIVIDUELL" ? parseRights(own.get(u.email) ?? "{}") : ROLE_RIGHTS[role];
          const ended = u.accessExpiresAt !== null && u.accessExpiresAt.getTime() <= now;
          return { ...u, rights: rights === null ? null : JSON.stringify(rights), status: u.blockedAt ? "GESPERRT" : ended ? "ABGELAUFEN" : "AKTIV" };
        }),
        ...[...gone].map(([id, email]) => ({ id, email, role: null, createdAt: null, lastLoginAt: null, blockedAt: null, accessExpiresAt: null, totpRequired: null, totpEnabledAt: null, rights: null, status: "GELOESCHT" })),
      ];
    },
    cols: [
      ["benutzer_id", "text", "id"], ["email", "text", "email"], ["rolle", "text", "role"], ["rechte", "text", "rights"], ["status", "text", "status"], ["zwei_faktor_aktiv_seit", "datetime", "totpEnabledAt"], ["zwei_faktor_pflicht", "bool", "totpRequired"],
      ["zugang_endet_am", "datetime", "accessExpiresAt"], ["gesperrt_am", "datetime", "blockedAt"], ["letzte_anmeldung", "datetime", "lastLoginAt"], ["angelegt_am", "datetime", "createdAt"],
    ],
  }),
  exportTable({
    file: "schnittstellen.csv",
    name: "Schnittstellen",
    description: "Zugaenge fuer andere Programme (ohne Schluessel): Name, Umfang und Laufzeit. Im Aenderungsprotokoll steht ein solcher Zugang als api: und Name oder als mcp",
    key: 1,
    source: async (ctx) => {
      const where = { orgId: ctx.orgId };
      const keys = await dbInternal.apiKey.findMany({ where, orderBy: { id: "asc" }, select: { id: true, name: true, scopesJson: true, createdAt: true, revokedAt: true, expiresAt: true, lastUsedAt: true } });
      const chats = await dbInternal.mcpConnection.findMany({ where, orderBy: { id: "asc" }, select: { id: true, clientName: true, access: true, createdAt: true, revokedAt: true, lastUsedAt: true } });
      return [...keys.map((k) => ({ ...k, scopes: k.scopesJson, kind: "API" })), ...chats.map((c) => ({ ...c, name: c.clientName, scopes: c.access, expiresAt: null, kind: "MCP" }))];
    },
    cols: [
      ["zugang_id", "text", "id"], ["art", "text", "kind"], ["name", "text", "name"], ["umfang", "text", "scopes"], ["angelegt_am", "datetime", "createdAt"], ["gueltig_bis", "datetime", "expiresAt"], ["widerrufen_am", "datetime", "revokedAt"],
      ["zuletzt_benutzt_am", "datetime", "lastUsedAt"],
    ],
  }),
];
