/** Pruefer-Export: Nachweise des internen Kontrollsystems. Kontrollberichte, erklaerte Luecken, Aufbewahrung, Archivpruefungen, Ruecksicherungen. */
import { dbInternal } from "@/lib/db";
import { exportTable, paged, pagedByNumber, type ExportTable } from "./define";

export const CONTROL_TABLES: readonly ExportTable[] = [
  exportTable({
    file: "kontrollberichte.csv",
    name: "Kontrollberichte",
    description: "Ergebnis aller Kontrollen der Buchfuehrung, festgehalten im Zeitraum (MONTHLY monatlich von selbst, MANUAL von Hand); inhalt als JSON, sha256 steht auch im Aenderungsprotokoll",
    key: 1,
    source: (ctx) => paged((p) => dbInternal.controlReport.findMany({ where: { orgId: ctx.orgId, createdAt: ctx.window }, orderBy: { id: "asc" }, ...p })),
    cols: [
      ["bericht_id", "text", "id"], ["art", "text", "kind"], ["zeitraum", "text", "periodKey"], ["erstellt_am", "datetime", "createdAt"], ["erstellt_von", "text", "actor"], ["kontrollen", "int", "controls"],
      ["handlungsbedarf", "int", "actionCount"], ["hinweise", "int", "hintCount"], ["inhalt", "text", "contentJson"], ["sha256", "text", "contentSha256"],
    ],
  }),
  exportTable({
    file: "kontrollberichte_gesehen.csv",
    name: "Kontrollberichte gesehen",
    description: "Bestaetigungen zu Kontrollberichten im Zeitraum",
    key: 1,
    source: (ctx) => paged((p) => dbInternal.controlReportAck.findMany({ where: { orgId: ctx.orgId, createdAt: ctx.window }, orderBy: { id: "asc" }, ...p })),
    cols: [["bestaetigung_id", "text", "id"], ["bericht_id", "text", "reportId"], ["bemerkung", "text", "note"], ["bestaetigt_von", "text", "actor"], ["bestaetigt_am", "datetime", "createdAt"]],
  }),
  exportTable({
    file: "nummernluecken.csv",
    name: "Erklaerte Nummernluecken",
    description: "Erklaerungen zu Luecken in den Nummernkreisen (alle, unabhaengig vom Zeitraum)",
    key: 1,
    source: (ctx) => paged((p) => dbInternal.numberGapExplanation.findMany({ where: { orgId: ctx.orgId }, orderBy: { id: "asc" }, ...p })),
    cols: [
      ["erklaerung_id", "text", "id"], ["belegart", "text", "docType"], ["nummernkreis", "text", "seriesKey"], ["von_nummer", "text", "fromNumber"], ["bis_nummer", "text", "toNumber"], ["begruendung", "text", "reason"],
      ["erklaert_von", "text", "actor"], ["erklaert_am", "datetime", "createdAt"],
    ],
  }),
  exportTable({
    file: "aufbewahrung.csv",
    name: "Verlaengerte Aufbewahrung",
    description: "Jahre, deren Aufbewahrungsfrist weiterlaeuft (Ablaufhemmung); je Jahr gilt die juengste Zeile, aktiv nein = aufgehoben",
    key: 1,
    source: (ctx) => paged((p) => dbInternal.retentionHold.findMany({ where: { orgId: ctx.orgId }, orderBy: { id: "asc" }, ...p })),
    cols: [["eintrag_id", "text", "id"], ["jahr", "int", "year"], ["aktiv", "text", (r) => (r.active ? "ja" : "nein")], ["begruendung", "text", "reason"], ["eingetragen_von", "text", "actor"], ["eingetragen_am", "datetime", "createdAt"]],
  }),
  exportTable({
    file: "archivpruefungen.csv",
    name: "Archivpruefungen",
    description: "Durchgaenge der Archivpruefung, begonnen im Zeitraum: jede abgelegte Datei gegen ihre Pruefsumme",
    key: 1,
    source: (ctx) => paged((p) => dbInternal.archiveCheckRun.findMany({ where: { orgId: ctx.orgId, startedAt: ctx.window }, orderBy: { id: "asc" }, ...p })),
    cols: [["lauf_id", "text", "id"], ["ausloeser", "text", "trigger"], ["beginn", "datetime", "startedAt"], ["ende", "datetime", "finishedAt"], ["dateien", "int", "files"], ["auffaellig", "int", "problems"], ["befunde", "text", "problemsJson"]],
  }),
  exportTable({
    file: "zweites_archiv.csv",
    name: "Zweites Archiv",
    description: "Verbindungen zum zweiten Archiv in einem S3-Speicher (alle, unabhaengig vom Zeitraum); sperre COMPLIANCE = bis zum Fristende von niemandem loeschbar, GOVERNANCE = nur mit Sonderrecht, NONE = keine Sperre",
    key: 1,
    source: (ctx) => paged((p) => dbInternal.externalArchive.findMany({ where: { orgId: ctx.orgId }, orderBy: { id: "asc" }, ...p })),
    cols: [
      ["archiv_id", "text", "id"], ["stand", "text", "status"], ["anbieter", "text", "provider"], ["adresse", "text", "endpoint"], ["region", "text", "region"], ["bucket", "text", "bucket"], ["ordner", "text", "folder"],
      ["sperre", "text", "lockMode"], ["geprueft_am", "datetime", "testedAt"], ["letzter_lauf_ohne_stoerung", "datetime", "lastSuccessAt"], ["eingerichtet_von", "text", "createdBy"], ["eingerichtet_am", "datetime", "createdAt"],
    ],
  }),
  exportTable({
    file: "zweites_archiv_kopien.csv",
    name: "Kopien im zweiten Archiv",
    description: "Im Zeitraum vorgemerkte Kopien: Datei, Pruefsumme, Sperrfrist und letzter Abgleich",
    key: 1,
    source: (ctx) => pagedByNumber((after, take) => dbInternal.externalArchiveCopy.findMany({ where: { orgId: ctx.orgId, plannedAt: ctx.window, id: { gt: after } }, orderBy: { id: "asc" }, take })),
    cols: [
      ["kopie_id", "int", "id"], ["archiv_id", "text", "archiveId"], ["quelle", "text", "source"], ["beleg_id", "text", "sourceId"], ["art", "text", "kind"], ["ablage", "text", "objectKey"], ["sha256", "text", "sha256"], ["groesse", "int", "sizeBytes"],
      ["jahr", "int", "year"], ["sperre", "text", "lockMode"], ["gesperrt_bis", "datetime", "lockUntil"], ["stand", "text", "status"], ["abgelegt_am", "datetime", "storedAt"], ["nachgesehen_am", "datetime", "checkedAt"], ["zurueckgelesen_am", "datetime", "readAt"],
    ],
  }),
  exportTable({
    file: "ruecksicherungen.csv",
    name: "Proben der Ruecksicherung",
    description: "Von Hand eingetragene Proben der Ruecksicherung, eingetragen im Zeitraum",
    key: 1,
    source: (ctx) => paged((p) => dbInternal.restoreTestEntry.findMany({ where: { orgId: ctx.orgId, createdAt: ctx.window }, orderBy: { id: "asc" }, ...p })),
    cols: [["probe_id", "text", "id"], ["tag", "text", "testedOn"], ["erfolgreich", "text", (r) => (r.ok ? "ja" : "nein")], ["bemerkung", "text", "note"], ["eingetragen_von", "text", "actor"], ["eingetragen_am", "datetime", "createdAt"]],
  }),
  exportTable({
    file: "verfahrensdokumentationen.csv",
    name: "Verfahrensdokumentationen",
    description: "Freigegebene Fassungen der Verfahrensdokumentation (alle, unabhaengig vom Zeitraum); die Dateien liegen im Ordner verfahrensdokumentation",
    key: 1,
    source: (ctx) => paged((p) => dbInternal.procedureDocVersion.findMany({ where: { orgId: ctx.orgId }, orderBy: { id: "asc" }, ...p })),
    cols: [
      ["fassung_id", "text", "id"], ["fassung", "int", "version"], ["gueltig_ab", "day", "validFrom"], ["freigegeben_am", "datetime", "approvedAt"], ["freigegeben_von", "text", "approvedByName"], ["anlass", "text", "reason"],
      ["programmversion", "text", "programVersion"], ["offene_angaben", "int", "openAnswers"], ["sha256", "text", "sha256"],
    ],
  }),
];
