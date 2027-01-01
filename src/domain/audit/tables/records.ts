/**
 * Pruefer-Export: Projekte, Zeiten, Fahrten und Reisen, Lager, Kostenstellen, One-Stop-Shop und die Prueflisten zum Jahresende.
 */
import { dbInternal } from "@/lib/db";
import { incomingInPackage } from "../export-format";
import { exportTable, paged, type ExportTable } from "./define";
import { invoiceNumbers, withInvoiceNumber } from "./lookup";

const entry = { select: { fiscalYear: true, seq: true } } as const;

export const RECORD_TABLES: readonly ExportTable[] = [
  exportTable({
    file: "kostenstellen.csv",
    name: "Kostenstellen",
    description: "Kostenstellen der Firma (aktueller Stand); die Zuordnung steht in belegzuordnung.csv",
    key: 1,
    source: (ctx) => paged((p) => dbInternal.costCenter.findMany({ where: { orgId: ctx.orgId }, orderBy: { id: "asc" }, ...p })),
    cols: [["kostenstelle_id", "text", "id"], ["nummer", "text", "number"], ["name", "text", "name"], ["archiviert_am", "datetime", "archivedAt"], ["erfasst_von", "text", "createdBy"], ["erfasst_am", "datetime", "createdAt"]],
  }),
  exportTable({
    file: "projekte.csv",
    name: "Projekte",
    description: "Projekte der Firma (aktueller Stand, ohne interne Notizen)",
    key: 1,
    refs: [{ columns: ["kunde_id"], file: "kundenstamm.csv" }],
    source: (ctx) => paged((p) => dbInternal.project.findMany({ where: { orgId: ctx.orgId, createdAt: { lte: ctx.window.lte } }, orderBy: { id: "asc" }, ...p, omit: { note: true } })),
    cols: [
      ["projekt_id", "text", "id"], ["nummer", "text", "number"], ["name", "text", "name"], ["kunde_id", "text", "customerId"], ["status", "text", "status"], ["beginn", "day", "startOn"], ["ende", "day", "endOn"],
      ["budget_minuten", "int", "budgetMinutes"], ["budget_netto", "amount", "budgetCents"], ["stundensatz", "amount", "rateCents"], ["erfasst_von", "text", "createdBy"], ["erfasst_am", "datetime", "createdAt"], ["geaendert_am", "datetime", "updatedAt"],
    ],
  }),
  exportTable({
    file: "belegzuordnung.csv",
    name: "Belegzuordnung",
    description: "Kostenstelle und Projekt je Rechnung, Eingangsbeleg und Einnahme des Zeitraums (beleg_art INVOICE, INCOMING, INCOME); nur Belege mit Zuordnung",
    key: 2,
    refs: [{ columns: ["kostenstelle_id"], file: "kostenstellen.csv" }, { columns: ["projekt_id"], file: "projekte.csv" }],
    source: async function* (ctx) {
      const where = { orgId: ctx.orgId, OR: [{ costCenterId: { not: null } }, { projectId: { not: null } }] };
      const select = { id: true, number: true, costCenterId: true, projectId: true } as const;
      for await (const page of paged((p) => dbInternal.invoice.findMany({ where: { ...where, status: { not: "DRAFT" }, number: { not: null }, issueDate: ctx.window }, orderBy: { id: "asc" }, ...p, select }))) yield page.map((r) => ({ ...r, kind: "INVOICE", ref: r.number }));
      for await (const page of paged((p) => dbInternal.incomingInvoice.findMany({ where: { AND: [where, incomingInPackage(ctx.orgId, ctx.window)] }, orderBy: { id: "asc" }, ...p, select }))) yield page.map((r) => ({ ...r, kind: "INCOMING", ref: r.id }));
      for await (const page of paged((p) => dbInternal.externalIncome.findMany({ where: { orgId: ctx.orgId, costCenterId: { not: null }, OR: [{ issueDate: ctx.window }, { issueDate: null, createdAt: ctx.window }] }, orderBy: { id: "asc" }, ...p, select: { id: true, number: true, costCenterId: true } }))) yield page.map((r) => ({ ...r, kind: "INCOME", ref: r.id, projectId: null }));
    },
    cols: [["beleg_art", "text", "kind"], ["beleg", "text", "ref"], ["belegnummer", "text", "number"], ["kostenstelle_id", "text", "costCenterId"], ["projekt_id", "text", "projectId"]],
  }),
  exportTable({
    file: "zeiten.csv",
    name: "Zeiten",
    description: "Erfasste Arbeitszeiten mit Datum im Zeitraum; rechnung nennt die Rechnung, auf der die Zeit abgerechnet ist",
    key: 1,
    refs: [{ columns: ["kunde_id"], file: "kundenstamm.csv" }, { columns: ["projekt_id"], file: "projekte.csv" }, { columns: ["rechnung"], file: "rechnungen.csv" }],
    source: (ctx) => paged((p) => dbInternal.timeEntry.findMany({ where: { orgId: ctx.orgId, day: { gte: ctx.fromDay, lte: ctx.toDay } }, orderBy: { id: "asc" }, ...p, include: { invoice: { select: { number: true } } } })),
    cols: [
      ["zeit_id", "text", "id"], ["datum", "day", "day"], ["kunde_id", "text", "customerId"], ["projekt_id", "text", "projectId"], ["minuten", "int", "minutes"], ["beginn", "text", "startTime"], ["ende", "text", "endTime"],
      ["taetigkeit", "text", "activity"], ["stundensatz", "amount", "rateCents"], ["abrechenbar", "bool", "billable"], ["rechnung", "text", (r) => r.invoice?.number], ["erfasst_von", "text", "createdBy"], ["erfasst_am", "datetime", "createdAt"],
      ["geaendert_am", "datetime", "updatedAt"],
    ],
  }),
  exportTable({
    file: "fahrten_reisen.csv",
    name: "Fahrten und Reisen",
    description: "Fahrten (art DRIVE) und Reisen mit Verpflegung (art TRIP) mit Beginn im Zeitraum; betrag ist der errechnete Pauschbetrag; mahlzeiten nennt je Tag die abgezogenen Mahlzeiten als JSON",
    key: 1,
    refs: [{ columns: ["kunde_id"], file: "kundenstamm.csv" }, { columns: ["projekt_id"], file: "projekte.csv" }, { columns: ["eingang_id"], file: "eingangsrechnungen.csv" }],
    source: (ctx) => paged((p) => dbInternal.travelEntry.findMany({ where: { orgId: ctx.orgId, day: { gte: ctx.fromDay, lte: ctx.toDay } }, orderBy: { id: "asc" }, ...p })),
    cols: [
      ["fahrt_id", "text", "id"], ["art", "text", "kind"], ["datum", "day", "day"], ["beginn", "text", "startTime"], ["enddatum", "day", "endDay"], ["ende", "text", "endTime"], ["von", "text", "fromPlace"], ["nach", "text", "toPlace"],
      ["anlass", "text", "purpose"], ["kunde_id", "text", "customerId"], ["projekt_id", "text", "projectId"], ["kilometer_einfach", "int", "km"], ["hin_und_zurueck", "bool", "roundTrip"], ["fahrzeug", "text", "vehicle"],
      ["land", "text", "country"], ["satz_ganzer_tag", "amount", "fullDayCents"], ["satz_teiltag", "amount", "partialDayCents"], ["mahlzeiten", "text", "mealsJson"], ["betrag", "amount", "amountCents"],
      ["eingang_id", "text", "receiptId"], ["erfasst_von", "text", "createdBy"], ["erfasst_am", "datetime", "createdAt"], ["geaendert_am", "datetime", "updatedAt"],
    ],
  }),
  exportTable({
    file: "lagerorte.csv",
    name: "Lagerorte",
    description: "Lagerorte der Firma (aktueller Stand)",
    key: 1,
    source: (ctx) => paged((p) => dbInternal.storageLocation.findMany({ where: { orgId: ctx.orgId }, orderBy: { id: "asc" }, ...p, omit: { note: true } })),
    cols: [["lagerort_id", "text", "id"], ["kuerzel", "text", "code"], ["name", "text", "name"], ["archiviert", "bool", "isArchived"], ["erfasst_am", "datetime", "createdAt"]],
  }),
  exportTable({
    file: "lagerbewegungen.csv",
    name: "Lagerbewegungen",
    description: "Lagerbewegungen mit Datum im Zeitraum (menge mit Vorzeichen; grund INITIAL, RECEIPT, ISSUE, SALE, CANCEL, CORRECTION, TRANSFER); unveraenderlich",
    key: 1,
    refs: [{ columns: ["artikel_id"], file: "artikel.csv" }, { columns: ["lagerort_id"], file: "lagerorte.csv" }],
    source: async function* (ctx) {
      for await (const page of paged((p) => dbInternal.stockMovement.findMany({ where: { orgId: ctx.orgId, occurredAt: ctx.window }, orderBy: { id: "asc" }, ...p }))) yield await withInvoiceNumber(ctx.orgId, page);
    },
    cols: [
      ["bewegung_id", "text", "id"], ["artikel_id", "text", "productId"], ["lagerort_id", "text", "locationId"], ["datum", "date", "occurredAt"], ["menge", "quantity", "quantityMilli"], ["grund", "text", "reason"], ["bemerkung", "text", "note"],
      ["beleg", "text", "invoiceNumber"], ["umlagerung_id", "text", "transferId"], ["erfasst_von", "text", "createdBy"], ["erfasst_am", "datetime", "createdAt"],
    ],
  }),
  exportTable({
    file: "lagerbestaende.csv",
    name: "Lagerbestaende",
    description: "Bestand je Artikel und Lagerort am Ende des Zeitraums, gerechnet aus allen Lagerbewegungen bis dahin",
    refs: [{ columns: ["artikel_id"], file: "artikel.csv" }, { columns: ["lagerort_id"], file: "lagerorte.csv" }],
    source: async function* (ctx) {
      const rows = await dbInternal.stockMovement.groupBy({ by: ["productId", "locationId"], where: { orgId: ctx.orgId, occurredAt: { lte: ctx.window.lte } }, _sum: { quantityMilli: true }, orderBy: [{ productId: "asc" }, { locationId: "asc" }] });
      yield rows;
    },
    cols: [["artikel_id", "text", "productId"], ["lagerort_id", "text", "locationId"], ["bestand", "quantity", (r) => r._sum.quantityMilli ?? 0]],
  }),
  exportTable({
    file: "oss_entscheidungen.csv",
    name: "OSS Entscheidungen",
    description: "Entscheidungen je Rechnung des Zeitraums, ob deutsche Steuer (DOMESTIC) oder die Steuer des Kundenlands ueber den One-Stop-Shop (OSS) gilt",
    key: 1,
    refs: [{ columns: ["beleg"], file: "rechnungen.csv" }],
    source: async function* (ctx) {
      for await (const page of paged((p) => dbInternal.ossInvoiceDecision.findMany({ where: { orgId: ctx.orgId, createdAt: { lte: ctx.window.lte } }, orderBy: { id: "asc" }, ...p }))) {
        // Nur Entscheidungen zu Rechnungen des Zeitraums.
        const found = await dbInternal.invoice.findMany({ where: { orgId: ctx.orgId, id: { in: page.map((r) => r.invoiceId) }, issueDate: ctx.window }, select: { id: true, number: true } });
        const numbers = new Map(found.map((i) => [i.id, i.number]));
        yield page.flatMap((r) => (numbers.has(r.invoiceId) ? [{ ...r, number: numbers.get(r.invoiceId) }] : []));
      }
    },
    cols: [["entscheidung_id", "text", "id"], ["beleg", "text", "number"], ["entscheidung", "text", "decision"], ["erfasst_von", "text", "createdBy"], ["erfasst_am", "datetime", "createdAt"]],
  }),
  exportTable({
    file: "oss_meldungen.csv",
    name: "OSS Meldungen",
    description: "Als uebermittelt markierte Meldungen zum One-Stop-Shop der beruehrten Jahre mit den festgehaltenen Werten als JSON und deren SHA-256",
    key: 1,
    source: async (ctx) => dbInternal.ossReturn.findMany({ where: { orgId: ctx.orgId, year: { in: [...ctx.years] } }, orderBy: [{ year: "asc" }, { quarter: "asc" }] }),
    cols: [["meldung_id", "text", "id"], ["jahr", "int", "year"], ["quartal", "int", "quarter"], ["werte_json", "text", "valuesJson"], ["werte_sha256", "text", "valuesSha256"], ["erfasst_von", "text", "submittedBy"], ["uebermittelt_am", "datetime", "submittedAt"]],
  }),
  exportTable({
    file: "jahresabschluss_pruefliste.csv",
    name: "Pruefliste Jahresende",
    description: "Abgehakte Schritte der Pruefliste zum Jahresende fuer die beruehrten Jahre",
    key: 2,
    source: async (ctx) => dbInternal.yearEndCheck.findMany({ where: { orgId: ctx.orgId, year: { in: [...ctx.years] } }, orderBy: [{ year: "asc" }, { key: "asc" }] }),
    cols: [["jahr", "int", "year"], ["schritt", "text", "key"], ["erledigt_von", "text", "doneBy"], ["erledigt_am", "datetime", "doneAt"]],
  }),
  exportTable({
    file: "buchungsaufgaben.csv",
    name: "Buchungsaufgaben",
    description: "Rechnungen und Zahlungen, die beim automatischen Buchen nicht sofort gebucht wurden (erfasst bis Ende des Zeitraums): offen (PENDING), zu klaeren (BLOCKED), uebersprungen (SKIPPED) oder von Hand geloest",
    key: 1,
    refs: [{ columns: ["buchung_jahr", "buchung_nr"], file: "journal.csv", to: ["jahr", "nr"] }],
    source: async function* (ctx) {
      const where = { orgId: ctx.orgId, createdAt: { lte: ctx.window.lte }, OR: [{ status: { not: "POSTED" } }, { resolution: { not: null } }] };
      for await (const page of paged((p) => dbInternal.postingTask.findMany({ where, orderBy: { id: "asc" }, ...p }))) {
        const entries = new Map((await dbInternal.journalEntry.findMany({ where: { orgId: ctx.orgId, id: { in: page.flatMap((t) => t.journalEntryId ?? []) } }, select: { id: true, ...entry.select } })).map((e) => [e.id, e]));
        const ids = page.map((t) => t.originId);
        const invoices = await invoiceNumbers(ctx.orgId, ids);
        for (const x of await dbInternal.payment.findMany({ where: { id: { in: ids }, invoice: { orgId: ctx.orgId } }, select: { id: true, invoice: { select: { number: true } } } })) invoices.set(x.id, x.invoice.number);
        yield page.map((t) => ({ ...t, number: invoices.get(t.originId), entry: t.journalEntryId === null ? undefined : entries.get(t.journalEntryId) }));
      }
    },
    cols: [
      ["aufgabe_id", "text", "id"], ["herkunft", "text", "origin"], ["herkunfts_id", "text", "originId"], ["beleg", "text", "number"], ["status", "text", "status"], ["grund_code", "text", "reasonCode"], ["grund", "text", "reasonText"],
      ["loesung", "text", "resolution"], ["begruendung", "text", "resolutionNote"], ["erfasst_am", "datetime", "createdAt"], ["gebucht_am", "datetime", "postedAt"], ["buchung_jahr", "int", (r) => r.entry?.fiscalYear], ["buchung_nr", "int", (r) => r.entry?.seq],
    ],
  }),
];
