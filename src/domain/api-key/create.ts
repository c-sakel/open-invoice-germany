/**
 * Erzeugung von API-Schluesseln (Phase 10, Task 1, task-1-facts.md).
 *
 * Token-Format: `oig_` + base64url(32 zufaellige Bytes) via node:crypto. Nur der
 * SHA-256-Hash (hex) wird gespeichert; `prefix` sind die ersten 8 Zeichen NACH `oig_`
 * (fuer die Anzeige in der Liste, § Einstellungen -> API). Das Klartext-Token wird
 * ausschliesslich im Rueckgabewert von `createApiKey` einmalig sichtbar — die DB
 * speichert es nie.
 */
import { createHash, randomBytes } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { logActivity } from "@/domain/activity/log";
import { ValidationError } from "@/domain/errors";
import { isIpEntryWithin } from "@/lib/net/ip-allow";
import { createApiKeyInputSchema, type CreateApiKeyInput } from "@/schemas";
import { toApiKeySummary, type ApiKeySummary } from "./list";
import { recordCreated, recordedTx } from "@/domain/audit/record";

const TOKEN_PREFIX = "oig_";

export interface GeneratedToken {
  token: string;
  prefix: string;
  hash: string;
}

/** Erzeugt ein neues Klartext-Token + Anzeige-Praefix + Speicher-Hash. Exportiert fuer Tests. */
export function generateApiToken(): GeneratedToken {
  const bytes = randomBytes(32);
  const token = TOKEN_PREFIX + bytes.toString("base64url");
  const prefix = token.slice(TOKEN_PREFIX.length, TOKEN_PREFIX.length + 8);
  const hash = hashApiToken(token);
  return { token, prefix, hash };
}

/** SHA-256(hex) eines Klartext-Tokens — dieselbe Funktion nutzt verify.ts beim Pruefen. */
export function hashApiToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * Wandelt einen Namen in einen Audit-Actor-Slug (`api:<slug>`) um — Lastenheft-Ruling
 * (task-1-facts.md): "Audit-Actor: api:<keyName> (keyName aus ApiKey.name, slugified)".
 * Nicht-ASCII wird transliteriert (NFKD + Diakritika entfernen), Rest auf [a-z0-9-]
 * reduziert. Leerer Slug faellt auf "key" zurueck, damit der Actor nie leer ist.
 */
export function slugifyKeyName(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "key";
}

export interface CreatedApiKey extends ApiKeySummary {
  /** Klartext-Token — nur hier, nie wieder abrufbar. */
  token: string;
}

/**
 * Adressliste fuer einen Schluessel, den ein anderer Schluessel anlegt oder aendert: ist der aufrufende Schluessel auf Adressen
 * begrenzt, gilt das auch fuer alles, was er vergibt. Sonst liesse sich die Sperre mit einem zweiten Schluessel umgehen.
 */
export function allowedIpsWithin(requested: string[] | null, issuer: readonly string[] | null | undefined): string[] | null {
  if (!issuer) return requested;
  if (requested === null) return [...issuer];
  if (!requested.every((ip) => isIpEntryWithin(ip, issuer))) {
    throw new ValidationError("Dieser Schlüssel darf nur Adressen vergeben, die für ihn selbst freigegeben sind.");
  }
  return requested;
}

/** `issuerIps`: Adressliste des aufrufenden API-Schluessels (nur API), siehe `allowedIpsWithin`. */
export async function createApiKey(orgId: string, input: CreateApiKeyInput, createdBy?: string | null, issuerIps?: readonly string[] | null): Promise<CreatedApiKey> {
  const parsed = createApiKeyInputSchema.parse(input);
  const allowedIps = allowedIpsWithin(parsed.allowedIps ?? null, issuerIps);
  const { token, prefix, hash } = generateApiToken();
  const row = await recordedTx(orgId, async (tx) => {
    const created = await tx.apiKey.create({
      data: {
        orgId,
        name: parsed.name,
        keyHash: hash,
        prefix,
        scopesJson: parsed.scopes.join(","),
        expiresAt: parsed.expiresAt ? new Date(parsed.expiresAt) : null,
        createdBy: createdBy ?? null,
        rightsJson: parsed.rights ? JSON.stringify(parsed.rights) : null,
        allowedIpsJson: allowedIps ? JSON.stringify(allowedIps) : null,
      },
    });
    await recordCreated(tx, { orgId, actor: createdBy ?? "system" }, "API_KEY", created.id);
    return created;
  });
  // Zusaetzlich zum Aenderungsprotokoll oben fuer den Verlauf — NIE Token/Hash.
  await logActivity(dbInternal, {
    orgId,
    entityType: "API_KEY",
    entityId: row.id,
    type: "CREATED",
    actor: createdBy ?? "system",
    data: { name: row.name, prefix: row.prefix, scopes: parsed.scopes, rights: parsed.rights ?? null, allowedIps },
  });

  return { ...toApiKeySummary(row), token };
}
