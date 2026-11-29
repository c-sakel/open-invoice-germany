/**
 * Einstellungen der KI-Auslesung (je Firma, Standard aus).
 * - Schluessel nur verschluesselt (EXTRACTION_KEY_PURPOSE), nie in Status, ChangeLog oder Fehlern.
 * - Aenderung von Endpunkt, Modell oder Schluessel schaltet aus und verlangt neuen Test; Einschalten nur nach
 *   erfolgreichem Test (nicht aelter als die letzte Aenderung) und mit ausdruecklicher Kenntnisnahme der Datenweitergabe.
 * - Der Verbindungstest sendet nur einen erfundenen Textbeleg, nie echte Daten.
 * - Nur Oberflaeche; REST/MCP setzen und lesen keinen Schluessel.
 */
import { dbInternal } from "@/lib/db";
import { appendChangeLog } from "@/domain/audit";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { lockOrganization } from "@/lib/db-lock";
import { decryptSecret, encryptSecret, EXTRACTION_KEY_PURPOSE } from "@/lib/crypto/secrets";
import { ExtractionError } from "@/domain/incoming/errors";
import { parseExtractionEndpoint } from "@/lib/extraction/hosts";
import { createChatCompletionsProvider } from "@/lib/extraction/chat-completions";
import { DEFAULT_EXTRACTION_HINTS, type ExtractionTransport } from "@/lib/extraction/types";
import { extractionEnableSchema, extractionSettingsInputSchema } from "@/schemas/extraction";
import { getExtractionStatus, hostLabelOf, type ExtractionStatus } from "./status";

const ENTITY = "EXTRACTION_SETTINGS";

/** Erfundener Belegtext fuer den Verbindungstest; enthaelt nie echte Daten. */
export const TEST_DOCUMENT_TEXT = [
  "Musterbeleg GmbH, Beispielweg 1, 00000 Beispielstadt",
  "USt-IdNr. DE000000000",
  "Rechnung Nr. TEST-0001 vom 2026-01-15, faellig am 2026-01-29",
  "Position Testleistung  100,00 EUR netto",
  "Umsatzsteuer 19 %  19,00 EUR",
  "Gesamtbetrag 119,00 EUR",
].join("\n");

export interface ExtractionConfig {
  enabled: boolean;
  autoExtract: boolean;
  endpointUrl: string;
  model: string;
  apiKey: string;
  dailyLimit: number;
  maxPages: number;
}

function readKey(enc: string | null): string {
  if (enc === null) return "";
  try {
    return decryptSecret(enc, EXTRACTION_KEY_PURPOSE);
  } catch {
    throw new ExtractionError("AUTH");
  }
}

/** Nur server-intern: Zugang inklusive Klartextschluessel (leer = ohne Schluessel). null: nicht eingerichtet. */
export async function loadExtractionConfig(orgId: string): Promise<ExtractionConfig | null> {
  const row = await dbInternal.extractionSettings.findUnique({
    where: { orgId },
    select: { enabled: true, autoExtract: true, endpointUrl: true, model: true, apiKeyEnc: true, dailyLimit: true, maxPages: true },
  });
  if (!row?.endpointUrl || !row.model) return null;
  return {
    enabled: row.enabled,
    autoExtract: row.autoExtract,
    endpointUrl: row.endpointUrl,
    model: row.model,
    apiKey: readKey(row.apiKeyEnc),
    dailyLimit: row.dailyLimit,
    maxPages: row.maxPages,
  };
}

function normalizeEndpoint(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export async function saveExtractionSettings(orgId: string, raw: unknown, actor: string, now: Date = new Date()): Promise<ExtractionStatus> {
  const input = extractionSettingsInputSchema.parse(raw);
  const endpointUrl = normalizeEndpoint(input.endpointUrl);
  // Host sofort pruefen: nichts Ungepruefte wird gespeichert.
  parseExtractionEndpoint(endpointUrl);
  // Verschluesseln VOR der Transaktion: ohne AUTH_SECRET wird nichts gespeichert.
  const keyEnc = input.apiKey === undefined ? undefined : input.apiKey === "" ? null : encryptSecret(input.apiKey, EXTRACTION_KEY_PURPOSE);
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const prev = await tx.extractionSettings.findUnique({
        where: { orgId },
        select: { endpointUrl: true, model: true, apiKeyEnc: true, dailyLimit: true, maxPages: true, autoExtract: true },
      });
      const keyChanged = keyEnc !== undefined && (keyEnc === null ? prev?.apiKeyEnc != null : true);
      const credentialsChanged = prev === null || prev.endpointUrl !== endpointUrl || prev.model !== input.model || keyChanged;
      const data = {
        endpointUrl,
        model: input.model,
        dailyLimit: input.dailyLimit,
        maxPages: input.maxPages,
        autoExtract: input.autoExtract,
        ...(keyEnc !== undefined ? { apiKeyEnc: keyEnc } : {}),
        ...(credentialsChanged
          ? { enabled: false, credentialsChangedAt: now, lastTestAt: null, lastTestOk: null, lastTestError: null, privacyAcceptedAt: null, privacyAcceptedBy: null }
          : {}),
      };
      const row = await tx.extractionSettings.upsert({
        where: { orgId },
        create: { orgId, ...data },
        update: data,
        select: { id: true },
      });
      await appendChangeLog(tx, {
        orgId,
        entity: ENTITY,
        entityId: row.id,
        action: "UPDATED",
        actor,
        at: now,
        diff: {
          endpointHost: hostLabelOf(endpointUrl),
          model: input.model,
          dailyLimit: input.dailyLimit,
          maxPages: input.maxPages,
          autoExtract: input.autoExtract,
          keyChanged,
          credentialsChanged,
          ...(credentialsChanged ? { enabled: false } : {}),
        },
      });
    }),
  );
  return getExtractionStatus(orgId, now);
}

/** Verbindungstest mit erfundenem Textbeleg; speichert nur das Ergebnis (fester Code, nie Antworttext). */
export async function testExtractionConnection(
  orgId: string,
  actor: string,
  deps: { transport?: ExtractionTransport; now?: Date } = {},
): Promise<{ ok: boolean; error: string | null }> {
  const now = deps.now ?? new Date();
  const snapshot = await dbInternal.extractionSettings.findUnique({
    where: { orgId },
    select: { id: true, credentialsChangedAt: true },
  });
  let config: ExtractionConfig | null = null;
  let ok = false;
  let error: string | null = null;
  try {
    config = await loadExtractionConfig(orgId);
  } catch (e) {
    // Nicht entschluesselbarer Schluessel: als Testergebnis speichern (UI zeigt den aktuellen Stand).
    if (snapshot) error = e instanceof ExtractionError ? e.code : "AUTH";
    else throw e;
  }
  if (!snapshot || (!config && error === null)) throw new ExtractionError("NOT_ENABLED");
  try {
    if (!config) throw new ExtractionError(error === "AUTH" ? "AUTH" : "NOT_ENABLED");
    parseExtractionEndpoint(config.endpointUrl);
    const provider = createChatCompletionsProvider({
      endpointUrl: config.endpointUrl,
      model: config.model,
      apiKey: config.apiKey,
      maxPages: config.maxPages,
      ...(deps.transport ? { transport: deps.transport } : {}),
    });
    await provider.extract({ kind: "text", text: TEST_DOCUMENT_TEXT }, DEFAULT_EXTRACTION_HINTS);
    ok = true;
  } catch (e) {
    error = e instanceof ExtractionError ? e.code : "SERVER";
  }
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      // Nur speichern, wenn sich der Zugang waehrend des Tests nicht geaendert hat.
      const res = await tx.extractionSettings.updateMany({
        where: { id: snapshot.id, credentialsChangedAt: snapshot.credentialsChangedAt },
        data: { lastTestAt: now, lastTestOk: ok, lastTestError: error },
      });
      if (res.count === 0) return;
      await appendChangeLog(tx, { orgId, entity: ENTITY, entityId: snapshot.id, action: "TESTED", actor, at: now, diff: { ok, error } });
    }),
  );
  return { ok, error };
}

export async function enableExtraction(orgId: string, raw: unknown, actor: string, now: Date = new Date()): Promise<ExtractionStatus> {
  extractionEnableSchema.parse(raw);
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const row = await tx.extractionSettings.findUnique({
        where: { orgId },
        select: { id: true, endpointUrl: true, model: true, credentialsChangedAt: true, lastTestAt: true, lastTestOk: true },
      });
      if (!row?.endpointUrl || !row.model) throw new ExtractionError("NOT_ENABLED");
      parseExtractionEndpoint(row.endpointUrl);
      const fresh = row.lastTestAt !== null && (row.credentialsChangedAt === null || row.lastTestAt >= row.credentialsChangedAt);
      if (row.lastTestOk !== true || !fresh) throw new ExtractionError("NOT_ENABLED");
      await tx.extractionSettings.update({ where: { id: row.id }, data: { enabled: true, privacyAcceptedAt: now, privacyAcceptedBy: actor } });
      await appendChangeLog(tx, { orgId, entity: ENTITY, entityId: row.id, action: "ENABLED", actor, at: now, diff: { enabled: true, privacyAccepted: true } });
    }),
  );
  return getExtractionStatus(orgId, now);
}

export async function disableExtraction(orgId: string, actor: string, now: Date = new Date()): Promise<ExtractionStatus> {
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const row = await tx.extractionSettings.findUnique({ where: { orgId }, select: { id: true, enabled: true } });
      if (!row || !row.enabled) return;
      await tx.extractionSettings.update({ where: { id: row.id }, data: { enabled: false } });
      await appendChangeLog(tx, { orgId, entity: ENTITY, entityId: row.id, action: "DISABLED", actor, at: now, diff: { enabled: false } });
    }),
  );
  return getExtractionStatus(orgId, now);
}
