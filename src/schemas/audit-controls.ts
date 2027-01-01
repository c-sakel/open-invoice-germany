/** Eingaben der Kontrollen (Einstellungen, Prüfung). */
import { z } from "zod";

const id = z.string().min(1).max(64);
const reason = z.string("Bitte gib einen Grund an.").trim().min(5, "Bitte beschreib den Grund in ein paar Worten.").max(500, "Höchstens 500 Zeichen.");

export const restoreTestSchema = z
  .object({
    testedOn: z.iso.date("Bitte gib den Tag der Probe an."),
    ok: z.boolean(),
    note: z.string().trim().max(500, "Höchstens 500 Zeichen.").optional(),
  })
  .strict();

/** Erklärung einer Lücke: genau der angezeigte Bereich eines Nummernkreises. */
export const gapExplanationSchema = z
  .object({ docType: z.string().min(1).max(40), seriesKey: z.string().min(1).max(200), from: z.number().int().min(0), to: z.number().int().min(0), reason })
  .strict();

export const reportAckSchema = z.object({ reportId: id, note: z.string().trim().max(500, "Höchstens 500 Zeichen.").optional() }).strict();

export const retentionHoldSchema = z.object({ year: z.number().int().min(1990).max(2200), active: z.boolean(), reason }).strict();

export const controlReportListSchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(12) }).strict();

/** MCP get_audit_controls: Zahl der Berichte, die mitkommen. */
export const auditControlsInputSchema = z.object({ reports: z.number().int().min(1).max(24).default(3).describe("Anzahl der letzten Kontrollberichte (Standard 3)") }).strict();

/** Antworten der Schnittstellen. */
const count = z.number().int();
export const controlStateResponseSchema = z.object({
  checkedAt: z.iso.datetime(),
  action: count.describe("Kontrollen mit Handlungsbedarf"),
  hint: count.describe("Kontrollen mit Hinweis"),
  unknown: count.describe("Kontrollen, die das Programm nicht selbst prüfen kann"),
  controls: z.array(
    z.object({
      key: z.string(),
      group: z.string(),
      title: z.string(),
      state: z.enum(["OK", "HINT", "ACTION", "UNKNOWN"]),
      count,
      text: z.string(),
      basis: z.string().describe("Fundstelle, z. B. GoBD mit Randziffer"),
      details: z.array(z.string()),
    }),
  ),
});
export const controlReportResponseSchema = z.object({
  id: z.string(),
  kind: z.enum(["MONTHLY", "MANUAL"]),
  period: z.string().nullable().describe("Monat JJJJ-MM beim Monatsbericht"),
  createdAt: z.iso.datetime(),
  controls: count,
  action: count,
  hint: count,
  sha256: z.string().describe("Prüfsumme des Inhalts, auch im Änderungsprotokoll"),
  acknowledgedAt: z.iso.datetime().nullable(),
});
