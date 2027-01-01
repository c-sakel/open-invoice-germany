/**
 * Pruefer-Export: was das Programm protokolliert hat. Versand per Mail und Post, Uebergaben an das Steuerbuero, Pruefungen
 * von USt-IdNr., E-Rechnungen und Hash-Kette, Anhaenge zu Mails und verwendete Wechselkurse.
 */
import { dbInternal } from "@/lib/db";
import { incomingInPackage } from "../export-format";
import { exportTable, paged, type ExportTable } from "./define";
import { maskPortalLinks } from "@/domain/portal/mask";
import { invoiceNumbers, withInvoiceNumber } from "./lookup";

/** Empfaengerliste aus dem Protokoll (`["a@b.de"]`) als Text mit Komma. */
function addressList(json: string): string {
  try {
    const raw: unknown = JSON.parse(json);
    return Array.isArray(raw) ? raw.filter((x) => typeof x === "string").join(", ") : "";
  } catch {
    return "";
  }
}

/** Belegnummer zu einem Versand: Rechnung, Angebot, Lieferschein oder Mahnung. */
async function documentNumbers(orgId: string, ids: string[]): Promise<Map<string, string | null>> {
  const out = await invoiceNumbers(orgId, ids);
  const where = { orgId, id: { in: ids } };
  const select = { id: true, number: true } as const;
  for (const r of await dbInternal.quote.findMany({ where, select })) out.set(r.id, r.number);
  for (const r of await dbInternal.deliveryNote.findMany({ where, select })) out.set(r.id, r.number);
  for (const r of await dbInternal.dunning.findMany({ where: { id: { in: ids }, invoice: { orgId } }, select })) out.set(r.id, r.number);
  return out;
}

export const LOG_TABLES: readonly ExportTable[] = [
  exportTable({
    file: "versand_mail.csv",
    name: "Mailversand",
    description: "Aus dem Programm verschickte Mails mit Datum im Zeitraum: Empfaenger, Betreff, Text und Anhaenge mit SHA-256 (JSON); persoenliche Zugangslinks sind unkenntlich gemacht",
    key: 1,
    source: async function* (ctx) {
      for await (const page of paged((p) => dbInternal.emailLog.findMany({ where: { orgId: ctx.orgId, createdAt: ctx.window }, orderBy: { id: "asc" }, ...p }), 200)) {
        const numbers = await documentNumbers(ctx.orgId, page.map((m) => m.docId));
        yield page.map((m) => ({ ...m, number: numbers.get(m.docId) }));
      }
    },
    cols: [
      ["mail_id", "text", "id"], ["beleg_art", "text", "docType"], ["belegnummer", "text", "number"], ["beleg_id", "text", "docId"], ["an", "text", (r) => addressList(r.toJson)], ["kopie", "text", (r) => addressList(r.ccJson)],
      ["blindkopie", "text", (r) => addressList(r.bccJson)], ["absender", "text", "fromEmail"], ["betreff", "text", "subject"], ["text", "text", (r) => maskPortalLinks(r.bodySnapshot)], ["anhaenge", "text", "attachmentsJson"],
      ["status", "text", "status"], ["fehler", "text", "error"], ["erneut_zu", "text", "resendOfId"], ["versendet_am", "datetime", "sentAt"], ["versendet_von", "text", "sentByUserId"], ["angelegt_am", "datetime", "createdAt"],
    ],
  }),
  exportTable({
    file: "versand_post.csv",
    name: "Postversand",
    description: "Briefe ueber den Postdienst, angelegt im Zeitraum (modus DRY_RUN und TEST sind Probelaeufe ohne Versand); pdf_sha256 nennt die verschickte Datei",
    key: 1,
    refs: [{ columns: ["rechnung"], file: "rechnungen.csv" }],
    source: async function* (ctx) {
      for await (const page of paged((p) => dbInternal.postalJob.findMany({ where: { orgId: ctx.orgId, createdAt: ctx.window }, orderBy: { id: "asc" }, ...p }))) yield await withInvoiceNumber(ctx.orgId, page);
    },
    cols: [
      ["brief_id", "text", "id"], ["beleg_art", "text", "docType"], ["belegnummer", "text", "docNumber"], ["rechnung", "text", "invoiceNumber"], ["modus", "text", "mode"], ["ausloeser", "text", "trigger"], ["status", "text", "status"],
      ["anbieter", "text", "provider"], ["auftrag_beim_anbieter", "int", "providerJobId"], ["dateiname", "text", "filename"], ["seiten", "int", "pages"], ["versandart", "text", "shipping"], ["einschreiben", "text", "registered"],
      ["preis_netto", "amount", "priceCents"], ["steuer", "amount", "vatCents"], ["pdf_sha256", "text", "pdfSha256"], ["sendungsnummer", "text", "trackingCode"], ["fehler", "text", "error"], ["erfasst_von", "text", "createdBy"],
      ["angelegt_am", "datetime", "createdAt"], ["uebergeben_am", "datetime", "submittedAt"], ["abgeschlossen_am", "datetime", "finishedAt"],
    ],
  }),
  exportTable({
    file: "ustid_pruefungen.csv",
    name: "USt-IdNr.-Pruefungen",
    description: "Pruefungen von USt-IdNrn. beim EU-Dienst mit Datum im Zeitraum (VALID gueltig, INVALID ungueltig, ERROR keine Antwort); anfrage_nr ist der Nachweis des Dienstes",
    key: 1,
    refs: [{ columns: ["kunde_id"], file: "kundenstamm.csv" }, { columns: ["beleg"], file: "rechnungen.csv" }],
    source: async function* (ctx) {
      for await (const page of paged((p) => dbInternal.vatIdCheck.findMany({ where: { orgId: ctx.orgId, checkedAt: ctx.window }, orderBy: { id: "asc" }, ...p }))) yield await withInvoiceNumber(ctx.orgId, page);
    },
    cols: [
      ["pruefung_id", "text", "id"], ["kunde_id", "text", "customerId"], ["beleg", "text", "invoiceNumber"], ["ust_id", "text", "vatId"], ["eigene_ust_id", "text", "requesterVatId"], ["ergebnis", "text", "status"], ["fehler", "text", "errorCode"],
      ["anfrage_nr", "text", "requestIdentifier"], ["anfrage_am", "datetime", "requestDate"], ["name", "text", "traderName"], ["anschrift", "text", "traderAddress"], ["ausloeser", "text", "trigger"], ["geprueft_am", "datetime", "checkedAt"],
    ],
  }),
  exportTable({
    file: "erechnung_pruefungen.csv",
    name: "E-Rechnungspruefungen",
    description: "Pruefungen der empfangenen E-Rechnungen des Zeitraums gegen die Regeln des Formats mit Zahl der Fehler und Einzelheiten (JSON)",
    key: 1,
    refs: [{ columns: ["eingang_id"], file: "eingangsrechnungen.csv" }],
    source: (ctx) => paged((p) => dbInternal.incomingInvoiceValidation.findMany({ where: { incomingInvoice: incomingInPackage(ctx.orgId, ctx.window) }, orderBy: { id: "asc" }, ...p }), 200),
    cols: [
      ["pruefung_id", "text", "id"], ["eingang_id", "text", "incomingInvoiceId"], ["geprueft_am", "datetime", "at"], ["pruefprogramm", "text", "engine"], ["regelfassung", "text", "artefactVersion"], ["ergebnis", "text", "result"],
      ["grund", "text", "reason"], ["formatfehler", "int", "formatErrors"], ["regelfehler", "int", "ruleErrors"], ["warnungen", "int", "warnings"], ["einzelheiten", "text", "findingsJson"],
    ],
  }),
  exportTable({
    file: "mail_anhaenge.csv",
    name: "Anhaenge empfangener Mails",
    description: "Anhaenge aus dem Belegpostfach mit Abruf im Zeitraum und was damit geschah (ACCEPTED uebernommen, DISCARDED verworfen mit Grund, DUPLICATE doppelt, SKIPPED nicht passend, INBOX noch offen)",
    key: 1,
    refs: [{ columns: ["eingang_id"], file: "eingangsrechnungen.csv" }],
    source: (ctx) =>
      paged((p) =>
        dbInternal.inboundMailAttachment.findMany({
          where: { orgId: ctx.orgId, createdAt: ctx.window }, orderBy: { id: "asc" }, ...p,
          select: {
            id: true, fileName: true, mime: true, size: true, sha256: true, status: true, skipReason: true, incomingInvoiceId: true, decidedAt: true, decidedBy: true, discardReason: true, purgedAt: true, createdAt: true,
            message: { select: { senderDomain: true, internalDate: true } },
          },
        }),
      ),
    cols: [
      ["anhang_id", "text", "id"], ["dateiname", "text", "fileName"], ["mime", "text", "mime"], ["groesse", "int", "size"], ["sha256", "text", "sha256"], ["absender_domain", "text", (r) => r.message.senderDomain],
      ["mail_vom", "datetime", (r) => r.message.internalDate], ["status", "text", "status"], ["uebergangen_weil", "text", "skipReason"], ["eingang_id", "text", "incomingInvoiceId"], ["entschieden_am", "datetime", "decidedAt"],
      ["entschieden_von", "text", "decidedBy"], ["verworfen_weil", "text", "discardReason"], ["datei_geloescht_am", "datetime", "purgedAt"], ["abgerufen_am", "datetime", "createdAt"],
    ],
  }),
  exportTable({
    file: "datev_uebergaben.csv",
    name: "DATEV-Uebergaben",
    description: "An DATEV uebergebene Stapel, erstellt im Zeitraum oder fuer Monate des Zeitraums (quelle DOCUMENT Ausgangsbelege, JOURNAL Buchungen) mit SHA-256 der Datei und den Einstellungen als JSON",
    key: 1,
    source: (ctx) =>
      paged((p) =>
        dbInternal.datevExport.findMany({
          where: { orgId: ctx.orgId, OR: [{ createdAt: ctx.window }, { fromMonth: { lte: ctx.toDay.slice(0, 7) }, toMonth: { gte: ctx.fromDay.slice(0, 7) } }] }, orderBy: { id: "asc" }, ...p, omit: { archivePath: true },
        }),
      ),
    cols: [
      ["uebergabe_id", "text", "id"], ["quelle", "text", "source"], ["art", "text", "mode"], ["monat_von", "text", "fromMonth"], ["monat_bis", "text", "toMonth"], ["wiederholung", "bool", "repeat"], ["zeilen", "int", "lineCount"],
      ["posten", "int", "itemCount"], ["von_hand", "int", "manualCount"], ["debitoren", "int", "debtorCount"], ["sha256", "text", "sha256"], ["dateien", "text", "filesJson"], ["einstellungen", "text", "settingsJson"],
      ["erfasst_von", "text", "createdBy"], ["erfasst_am", "datetime", "createdAt"],
    ],
  }),
  exportTable({
    file: "datev_posten.csv",
    name: "DATEV-Posten",
    description: "Belege und Zahlungen in DATEV-Uebergaben (quelle DOCUMENT) mit Buchungsmonat im Zeitraum; MANUAL = nicht uebergeben, von Hand zu buchen (grund)",
    key: 1,
    refs: [{ columns: ["uebergabe_id"], file: "datev_uebergaben.csv" }, { columns: ["beleg"], file: "rechnungen.csv" }],
    source: async function* (ctx) {
      for await (const page of paged((p) => dbInternal.datevExportItem.findMany({ where: { orgId: ctx.orgId, month: { gte: ctx.fromDay.slice(0, 7), lte: ctx.toDay.slice(0, 7) } }, orderBy: { id: "asc" }, ...p }))) yield await withInvoiceNumber(ctx.orgId, page);
    },
    cols: [
      ["posten_id", "text", "id"], ["uebergabe_id", "text", "exportId"], ["beleg", "text", "invoiceNumber"], ["zahlung_id", "text", "paymentId"], ["monat", "text", "month"], ["status", "text", "status"], ["zeilen", "int", "lineCount"],
      ["betrag", "amount", "amountCents"], ["grund", "text", "reason"], ["hinweis", "text", "warning"], ["erfasst_am", "datetime", "createdAt"],
    ],
  }),
  exportTable({
    file: "datev_buchungen.csv",
    name: "DATEV-Buchungen",
    description: "Welche Journalbuchung des Zeitraums in welcher DATEV-Uebergabe stand (quelle JOURNAL); LEGACY = schon vorher ueber die Ausgangsbelege uebergeben",
    key: 1,
    refs: [{ columns: ["uebergabe_id"], file: "datev_uebergaben.csv" }, { columns: ["buchung_jahr", "buchung_nr"], file: "journal.csv", to: ["jahr", "nr"] }],
    source: async function* (ctx) {
      for await (const page of paged((p) => dbInternal.journalExportItem.findMany({ where: { orgId: ctx.orgId, journalEntry: { bookingDate: ctx.window } }, orderBy: { id: "asc" }, ...p, include: { journalEntry: { select: { fiscalYear: true, seq: true } } } }))) yield page;
    },
    cols: [
      ["eintrag_id", "text", "id"], ["uebergabe_id", "text", "datevExportId"], ["art", "text", "kind"], ["erfasst_am", "datetime", "createdAt"], ["buchung_jahr", "int", (r) => r.journalEntry.fiscalYear], ["buchung_nr", "int", (r) => r.journalEntry.seq],
    ],
  }),
  exportTable({
    file: "datev_konten.csv",
    name: "DATEV-Kontenzuordnung",
    description: "Zuordnung von Erloesen und Geldkonten zu DATEV-Konten (aktueller Stand; der Stand je Uebergabe steht in datev_uebergaben.csv)",
    key: 2,
    source: async (ctx) => dbInternal.datevAccountMapping.findMany({ where: { orgId: ctx.orgId }, orderBy: [{ kind: "asc" }, { key: "asc" }] }),
    cols: [["art", "text", "kind"], ["merkmal", "text", "key"], ["konto", "int", "account"], ["bu_schluessel", "text", "buKey"], ["erfasst_am", "datetime", "createdAt"], ["geaendert_am", "datetime", "updatedAt"]],
  }),
  exportTable({
    file: "wechselkurse.csv",
    name: "Wechselkurse",
    description: "Hinterlegte Kurse fuer die Fremdwaehrungen der Belege (Einheiten der Fremdwaehrung je Euro) bis Ende des Zeitraums; der am Beleg verwendete Kurs steht beim Beleg",
    key: 3,
    source: async function* (ctx) {
      const used = new Set<string>();
      for (const r of await dbInternal.invoice.groupBy({ by: ["currency"], where: { orgId: ctx.orgId, issueDate: ctx.window } })) used.add(r.currency);
      for (const r of await dbInternal.incomingInvoice.groupBy({ by: ["fxCurrency"], where: incomingInPackage(ctx.orgId, ctx.window) })) if (r.fxCurrency) used.add(r.fxCurrency);
      used.delete("EUR");
      if (used.size === 0) return;
      // Der Monatskurs des Belegs kann vor dem Zeitraum liegen, deshalb ein halbes Jahr Vorlauf.
      const from = new Date(ctx.window.gte.getTime() - 184 * 86_400_000);
      yield* paged((p) => dbInternal.exchangeRate.findMany({ where: { currency: { in: [...used] }, rateDate: { gte: from, lte: ctx.window.lte } }, orderBy: { id: "asc" }, ...p, omit: { note: true } }));
    },
    cols: [["quelle", "text", "source"], ["waehrung", "text", "currency"], ["kursdatum", "date", "rateDate"], ["kurs_je_eur", "fx", "rateMicros"], ["herkunft", "text", "origin"], ["abgerufen_am", "datetime", "fetchedAt"]],
  }),
  exportTable({
    file: "kettenpruefungen.csv",
    name: "Kettenpruefungen",
    description: "Pruefungen der Hash-Kette des Aenderungsprotokolls mit Datum im Zeitraum (woechentlich automatisch, bei jedem Export und von Hand); grund nennt die Art einer Abweichung",
    key: 1,
    source: (ctx) => paged((p) => dbInternal.chainVerification.findMany({ where: { orgId: ctx.orgId, checkedAt: ctx.window }, orderBy: { id: "asc" }, ...p })),
    cols: [
      ["pruefung_id", "text", "id"], ["geprueft_am", "datetime", "checkedAt"], ["gueltig", "bool", "valid"], ["eintraege", "int", "entries"], ["erster_fehler", "int", "brokenEntryId"], ["letzter_hash", "text", "lastHash"], ["ausloeser", "text", "trigger"],
      ["grund", "text", "reason"],
    ],
  }),
];
