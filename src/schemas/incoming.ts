/**
 * Schemas der Eingangsrechnungen: ausgelesenes Modell einer fremden Rechnungsdatei.
 */
import { z } from "zod";
import { syncFilterShape } from "@/domain/sync/updated-since";
import {
  MAX_AMOUNT_CENTS,
  MAX_DISPLAY_TEXT,
  MAX_INCOMING_LINES,
  MAX_INCOMING_REST_BODY_BYTES,
  MAX_LIST_ITEMS,
  MAX_NOTE_TEXT,
} from "@/domain/incoming/limits";
import { DOC_TYPES } from "@/domain/incoming/doc-type";
import { isValidIban, normalizeIban } from "@/lib/iban";
import { costCenterIdSchema } from "./cost-center";
import { projectIdSchema } from "./project";

const text = z.string().max(MAX_DISPLAY_TEXT);
const cents = z.number().int().min(-MAX_AMOUNT_CENTS).max(MAX_AMOUNT_CENTS).nullable();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const incomingHintCodeSchema = z.enum([
  "AMOUNT_OVERFLOW",
  "AMOUNT_INVALID",
  "DATE_INVALID",
  "CURRENCY_INVALID",
  "TEXT_TRUNCATED",
  "LINES_TRUNCATED",
  "LIST_TRUNCATED",
  "PROFILE_MISSING",
  "ZUGFERD_1_LIMITED",
]);
export type IncomingHintCode = z.infer<typeof incomingHintCodeSchema>;

const periodSchema = z.object({ start: isoDate.nullable(), end: isoDate.nullable() }).nullable();

export const incomingPartySchema = z.object({
  name: text.nullable(),
  vatId: text.nullable(),
  taxNumber: text.nullable(),
  legalId: text.nullable(),
  address: z
    .object({
      street: text.nullable(),
      postalCode: text.nullable(),
      city: text.nullable(),
      countryCode: text.nullable(),
    })
    .nullable(),
  contact: z.object({ name: text.nullable(), phone: text.nullable(), email: text.nullable() }).nullable(),
});

export const parsedIncomingInvoiceSchema = z.object({
  syntax: z.enum(["UBL", "CII", "FERD1"]),
  profile: text.nullable(),
  isEInvoice: z.boolean(),
  xrechnung: z.boolean(),
  typeCode: z.string().max(20).nullable(),
  number: text.nullable(),
  issueDate: isoDate.nullable(),
  dueDate: isoDate.nullable(),
  deliveryDate: isoDate.nullable(),
  period: periodSchema,
  currency: z
    .string()
    .refine((v) => /^[A-Z]{3}$/.test(v))
    .nullable(),
  buyerReference: text.nullable(),
  orderReference: text.nullable(),
  precedingInvoices: z.array(z.object({ number: text, issueDate: isoDate.nullable() })).max(MAX_LIST_ITEMS),
  notes: z.array(z.string().max(MAX_NOTE_TEXT)).max(MAX_LIST_ITEMS),
  seller: incomingPartySchema,
  buyer: incomingPartySchema,
  payee: incomingPartySchema.nullable(),
  lines: z
    .array(
      z.object({
        id: text.nullable(),
        name: text.nullable(),
        description: text.nullable(),
        quantity: z.string().max(60).nullable(),
        unitCode: z.string().max(20).nullable(),
        unitPrice: z.string().max(60).nullable(),
        netCents: cents,
        vatCategory: z.string().max(10).nullable(),
        vatRate: z.string().max(60).nullable(),
        period: periodSchema,
      }),
    )
    .max(MAX_INCOMING_LINES),
  lineCount: z.number().int().min(0),
  linesTruncated: z.boolean(),
  taxes: z
    .array(
      z.object({
        category: z.string().max(10).nullable(),
        rate: z.string().max(60).nullable(),
        basisCents: cents,
        taxCents: cents,
        exemptionReason: text.nullable(),
      }),
    )
    .max(MAX_LIST_ITEMS),
  totals: z.object({
    lineNetCents: cents,
    allowanceCents: cents,
    chargeCents: cents,
    netCents: cents,
    taxCents: cents,
    grossCents: cents,
    prepaidCents: cents,
    roundingCents: cents,
    payableCents: cents,
  }),
  payment: z.object({
    means: z
      .array(
        z.object({
          code: z.string().max(20).nullable(),
          iban: z.string().max(60).nullable(),
          bic: z.string().max(60).nullable(),
          accountName: text.nullable(),
          cardLast4: z.string().max(4).nullable(),
          mandateRef: text.nullable(),
        }),
      )
      .max(MAX_LIST_ITEMS),
    terms: text.nullable(),
    dueDate: isoDate.nullable(),
    /** BT-83 Verwendungszweck. */
    remittance: text.nullable().default(null),
  }),
  attachments: z
    .array(
      z.object({
        index: z.number().int().min(0),
        id: text.nullable(),
        description: text.nullable(),
        mime: z.string().max(120).nullable(),
        fileName: text.nullable(),
        size: z.number().int().min(0).nullable(),
        externalUri: text.nullable(),
      }),
    )
    .max(MAX_LIST_ITEMS),
  hints: z.array(z.object({ code: incomingHintCodeSchema, field: z.string().max(60).nullable() })).max(MAX_LIST_ITEMS),
});
export type ParsedIncomingInvoice = z.infer<typeof parsedIncomingInvoiceSchema>;

// ── Eingabe und Abfrage (REST, MCP) ─────────────────────────────────────────────

/** Belegtyp: Rechnung, Quittung/Kassenbon, Gutschrift, Eigenbeleg, Sonstiger Beleg. */
export const incomingDocTypeSchema = z.enum(DOC_TYPES);

/** Die Groessenpruefung der Datei (413) macht die Annahme; das Schema begrenzt nur den Text. */
export const incomingReceiveInputSchema = z.object({
  contentBase64: z.string().min(1).max(MAX_INCOMING_REST_BODY_BYTES),
  fileName: z.string().trim().min(1).max(200),
  docType: incomingDocTypeSchema.optional().describe("Belegtyp; bei einer E-Rechnung gilt der Typ der Datei"),
});
export type IncomingReceiveInput = z.infer<typeof incomingReceiveInputSchema>;

export const INCOMING_KINDS = ["EINVOICE", "HYBRID", "OTHER"] as const;
export const INCOMING_VALIDATION_STATUSES = ["PENDING", "VALID", "WARNINGS", "INVALID", "NOT_CHECKED", "NOT_APPLICABLE"] as const;
export const INCOMING_STATUSES = ["NEW", "CHECKED", "APPROVED", "PAID", "REJECTED"] as const;

/** Kalendertag `YYYY-MM-DD` per Round-Trip geprueft (kein Umrechnen von 2026-02-31 auf den 03.03.). */
export function isValidIsoDay(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

const day = z.string().refine(isValidIsoDay, "Datum als YYYY-MM-DD.");

export const INCOMING_DUE_FILTERS = ["DUE_SOON", "OVERDUE"] as const;

export const incomingListQuerySchema = z.object({
  status: z.enum(INCOMING_STATUSES).optional(),
  validationStatus: z.enum(INCOMING_VALIDATION_STATUSES).optional(),
  kind: z.enum(INCOMING_KINDS).optional(),
  docType: incomingDocTypeSchema.optional().describe("Belegtyp"),
  receivedFrom: day.optional().describe("Eingang ab (Berliner Kalendertag, YYYY-MM-DD)"),
  receivedTo: day.optional().describe("Eingang bis einschliesslich (Berliner Kalendertag, YYYY-MM-DD)"),
  supplier: z.string().trim().min(1).max(100).optional().describe("Teiltext aus Lieferantenname oder USt-IdNr."),
  due: z.enum(INCOMING_DUE_FILTERS).optional().describe("DUE_SOON = offen und fällig bis heute + 7 Tage (inkl. überfällig), OVERDUE = offen und überfällig"),
  supplierContactId: z.string().min(1).max(64).optional().describe("Zugeordneter Kontakt"),
  ...syncFilterShape,
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type IncomingListQuery = z.infer<typeof incomingListQuerySchema>;

/** Gelesene Fassung einer Eingangsrechnung (Anzeige und Ausgabe; Betraege in Cent, Texte nur als Text). */
const hintSchema = z.object({ code: z.string().max(40), field: z.string().max(60).nullable(), text: z.string().max(300) });
export type IncomingViewHint = z.infer<typeof hintSchema>;

const viewPartySchema = incomingPartySchema;

export const incomingViewSchema = z.object({
  designation: z.enum(["EINVOICE", "INCOMPLETE", "OTHER"]).describe("EINVOICE = EN-16931-Format, INCOMPLETE = Profil ohne vollständige EN 16931, OTHER = sonstige Rechnung"),
  designationText: z.string(),
  docType: incomingDocTypeSchema.describe("Belegtyp"),
  docTypeLabel: z.string(),
  typeCode: z.string().nullable(),
  typeText: z.string().nullable(),
  selfBilled: z.boolean().describe("Typ 389: vom Kunden über Ihre Leistung ausgestellt"),
  syntax: z.string().nullable(),
  profile: z.string().nullable(),
  xrechnung: z.boolean(),
  number: z.string().nullable(),
  issueDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  deliveryDate: z.string().nullable(),
  period: periodSchema,
  currency: z.string().nullable(),
  buyerReference: z.string().nullable(),
  orderReference: z.string().nullable(),
  precedingInvoices: z.array(z.object({ number: z.string(), issueDate: z.string().nullable() })),
  notes: z.array(z.string()),
  seller: viewPartySchema.nullable(),
  buyer: viewPartySchema.nullable(),
  payee: viewPartySchema.nullable(),
  lines: z.array(parsedIncomingInvoiceSchema.shape.lines.element),
  lineCount: z.number().int(),
  linesTruncated: z.boolean(),
  taxes: parsedIncomingInvoiceSchema.shape.taxes,
  totals: parsedIncomingInvoiceSchema.shape.totals.nullable(),
  payment: z
    .object({
      means: z.array(
        z.object({
          code: z.string().nullable(),
          iban: z.string().nullable().describe("In REST und MCP maskiert"),
          bic: z.string().nullable(),
          accountName: z.string().nullable(),
          cardLast4: z.string().nullable(),
          mandateRef: z.string().nullable(),
        }),
      ),
      terms: z.string().nullable(),
      dueDate: z.string().nullable(),
      remittance: z.string().nullable().describe("Verwendungszweck (BT-83)"),
    })
    .nullable(),
  attachments: z.array(
    z.object({
      index: z.number().int(),
      id: z.string().nullable(),
      description: z.string().nullable(),
      mime: z.string().nullable(),
      fileName: z.string().nullable(),
      size: z.number().int().nullable(),
      externalReference: z.string().nullable().describe("Externer Verweis (BT-124) nur als Text, nie als Link"),
    }),
  ),
  hints: z.array(hintSchema),
});
export type IncomingView = z.infer<typeof incomingViewSchema>;

// ── Arbeitsablauf ────────────────────────────────────────────────────────────────

export const INCOMING_ACTIONS = ["CHECK", "APPROVE", "MARK_PAID", "REJECT", "REVERT"] as const;

export const incomingStatusInputSchema = z
  .object({
    action: z.enum(INCOMING_ACTIONS),
    reason: z.string().max(500).nullable().optional().describe("Grund (Ablehnen, Zurücksetzen), 3 bis 500 Zeichen"),
    paidOn: day.nullable().optional().describe("Zahltag (Berliner Kalendertag), Standard heute; nur ein Merker, keine Buchung"),
    paidNote: z.string().max(500).nullable().optional().describe("Vermerk zur Zahlung"),
  })
  .strict();
export type IncomingStatusInput = z.infer<typeof incomingStatusInputSchema>;

const manualCents = z.number().int().min(0).max(MAX_AMOUNT_CENTS);

export const incomingManualSchema = z
  .object({
    supplierName: z.string().trim().min(1).max(200),
    /** Pflicht je Belegtyp prueft die Bearbeitung (updateIncomingInvoice). */
    number: z.string().trim().min(1).max(100).optional(),
    issueDate: day,
    grossCents: manualCents,
    currency: z
      .string()
      .refine((v) => /^[A-Z]{3}$/.test(v), "Währungscode mit 3 Großbuchstaben.")
      .default("EUR"),
    dueDate: day.optional(),
    supplierVatId: z.string().trim().min(1).max(20).optional(),
    netCents: manualCents.optional(),
    taxCents: manualCents.optional(),
    taxes: z
      .array(z.object({ rateBasisPoints: z.number().int().min(0).max(10_000), netCents: manualCents, taxCents: manualCents }).strict())
      .max(5)
      .optional(),
    iban: z
      .string()
      .max(60) // Rohwert mit Leerzeichen/Gruppierung; die IBAN selbst hat nach der Normalisierung hoechstens 34 Zeichen
      .transform(normalizeIban)
      .pipe(z.string().max(34))
      .refine(isValidIban, "IBAN mit gültiger Prüfziffer.")
      .optional(),
    ibanConfirmed: z.boolean().default(false),
  })
  .strict();
export type IncomingManual = z.infer<typeof incomingManualSchema>;

/** Felder der Bearbeitung ohne die Pflicht "mindestens ein Feld" (fuer MCP-Werkzeugeingaben). */
export const incomingPatchFieldsSchema = z
  .object({
    supplierContactId: z.string().min(1).max(64).nullable().optional(),
    internalNote: z.string().max(4000).nullable().optional(),
    costCenterId: costCenterIdSchema.optional(),
    projectId: projectIdSchema.optional(),
    manual: incomingManualSchema.nullable().optional(),
    docType: incomingDocTypeSchema.optional(),
    extractionId: z.string().min(1).max(64).optional().describe("Ausleseergebnis, aus dem die Felder übernommen wurden"),
  })
  .strict();

export const incomingPatchSchema = incomingPatchFieldsSchema.refine((v) => Object.keys(v).length > 0, "Mindestens ein Feld angeben.");
export type IncomingPatch = z.infer<typeof incomingPatchSchema>;

export const incomingContactInputSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    addressLine1: z.string().trim().min(1).max(120).optional(),
    postalCode: z.string().trim().min(1).max(12).optional(),
    city: z.string().trim().min(1).max(80).optional(),
    countryCode: z
      .string()
      .refine((v) => /^[A-Z]{2}$/.test(v), "Ländercode mit 2 Großbuchstaben.")
      .optional(),
    email: z.string().trim().max(200).optional(),
    vatId: z.string().trim().max(30).optional(),
  })
  .strict();
export type IncomingContactInput = z.infer<typeof incomingContactInputSchema>;

/** Zeitraum der Uebergabe an die Buchhaltung (Eingangsdatum, Berliner Kalendertage). */
export const INCOMING_HANDOVER_MAX_DAYS = 366;
export const incomingHandoverQuerySchema = z
  .object({
    from: day.describe("Eingang ab (Berliner Kalendertag, YYYY-MM-DD)"),
    to: day.describe("Eingang bis einschliesslich (Berliner Kalendertag, YYYY-MM-DD)"),
    includeRejected: z
      .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
      .default(false)
      .transform((v) => v === true || v === "true" || v === "1")
      .describe("Abgelehnte Eingangsrechnungen einbeziehen (Standard: nein)"),
  })
  .refine((v) => v.to >= v.from, { message: "Das Enddatum darf nicht vor dem Startdatum liegen.", path: ["to"] })
  .refine((v) => (Date.parse(`${v.to}T00:00:00.000Z`) - Date.parse(`${v.from}T00:00:00.000Z`)) / 86_400_000 < INCOMING_HANDOVER_MAX_DAYS, {
    message: `Der Zeitraum darf höchstens ${INCOMING_HANDOVER_MAX_DAYS} Tage umfassen.`,
    path: ["to"],
  });
export type IncomingHandoverQuery = z.infer<typeof incomingHandoverQuerySchema>;
