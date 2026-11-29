/** Status der KI-Auslesung fuer Oberflaeche, REST und MCP. Nie mit Schluessel; der Schluessel hat nur `keySet`. */
import { dbInternal } from "@/lib/db";
import { berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { endpointHostLabel, parseExtractionEndpoint } from "@/lib/extraction/hosts";
import { DEFAULT_AI_DAILY_LIMIT } from "@/domain/incoming/limits";

export interface ExtractionStatus {
  enabled: boolean;
  autoExtract: boolean;
  /** Adresse des Dienstes (ohne Zugangsdaten, Query oder Fragment). */
  endpointUrl: string | null;
  /** Host (mit Port, falls nicht Standard); null, wenn nichts eingestellt oder nicht (mehr) freigegeben. */
  endpointHost: string | null;
  model: string | null;
  keySet: boolean;
  dailyLimit: number;
  maxPages: number;
  usedToday: number;
  privacyAcceptedAt: Date | null;
  lastTestAt: Date | null;
  lastTestOk: boolean | null;
  lastTestError: string | null;
}

export function berlinDayStart(now: Date): Date {
  const { year, month, day } = berlinParts(now);
  return berlinMidnight(year, month, day);
}

export function hostLabelOf(endpointUrl: string | null): string | null {
  if (!endpointUrl) return null;
  try {
    return endpointHostLabel(parseExtractionEndpoint(endpointUrl));
  } catch {
    try {
      const u = new URL(endpointUrl);
      return u.host.slice(0, 253);
    } catch {
      return null;
    }
  }
}

export async function getExtractionStatus(orgId: string, now: Date = new Date()): Promise<ExtractionStatus> {
  const [row, usedToday] = await Promise.all([
    dbInternal.extractionSettings.findUnique({
      where: { orgId },
      select: {
        enabled: true,
        autoExtract: true,
        endpointUrl: true,
        model: true,
        apiKeyEnc: true,
        dailyLimit: true,
        maxPages: true,
        privacyAcceptedAt: true,
        lastTestAt: true,
        lastTestOk: true,
        lastTestError: true,
      },
    }),
    dbInternal.incomingExtraction.count({ where: { orgId, source: "AI", createdAt: { gte: berlinDayStart(now) } } }),
  ]);
  return {
    enabled: row?.enabled ?? false,
    autoExtract: row?.autoExtract ?? false,
    endpointUrl: row?.endpointUrl ?? null,
    endpointHost: hostLabelOf(row?.endpointUrl ?? null),
    model: row?.model ?? null,
    keySet: row?.apiKeyEnc != null,
    dailyLimit: row?.dailyLimit ?? DEFAULT_AI_DAILY_LIMIT,
    maxPages: row?.maxPages ?? 3,
    usedToday,
    privacyAcceptedAt: row?.privacyAcceptedAt ?? null,
    lastTestAt: row?.lastTestAt ?? null,
    lastTestOk: row?.lastTestOk ?? null,
    lastTestError: row?.lastTestError ?? null,
  };
}
