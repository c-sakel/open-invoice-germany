/** Anzeigename je API-Schluessel und je verbundenem KI-Assistenten, fuer Protokoll, CSV und Auswertung. */
import { dbInternal } from "@/lib/db";

export async function apiCallerNames(orgId: string): Promise<Map<string, string>> {
  const [keys, connections] = await Promise.all([
    dbInternal.apiKey.findMany({ where: { orgId }, select: { id: true, name: true } }),
    dbInternal.mcpConnection.findMany({ where: { orgId }, select: { id: true, clientName: true } }),
  ]);
  return new Map([...keys.map((k) => [k.id, k.name] as const), ...connections.map((c) => [c.id, c.clientName] as const)]);
}
