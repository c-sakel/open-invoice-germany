/** Aendern und Erneuern eines API-Schluessels: org-gescoped, mit Eintrag im Aenderungsprotokoll und im Verlauf, nie mit Token oder Hash. */
import { dbInternal } from "@/lib/db";
import { logActivity } from "@/domain/activity/log";
import { InvalidOperationError, NotFoundError, ValidationError } from "@/domain/errors";
import { ADMIN_NEEDS_ALL, rotateApiKeyInputSchema, updateApiKeyInputSchema, type RotateApiKeyInput, type UpdateApiKeyInput } from "@/schemas";
import { allowedIpsWithin, generateApiToken, type CreatedApiKey } from "./create";
import { toApiKeySummary, type ApiKeySummary } from "./list";
import { recordChanges, recordCreated, recordedChange, recordedTx } from "@/domain/audit/record";

const HOUR_MS = 3_600_000;

async function loadActive(orgId: string, id: string) {
  const row = await dbInternal.apiKey.findFirst({ where: { id, orgId } });
  if (!row) throw new NotFoundError("API-Schlüssel nicht gefunden.");
  if (row.revokedAt) throw new InvalidOperationError("Dieser Schlüssel ist widerrufen und lässt sich nicht mehr ändern.");
  return row;
}

/** Hat dieser Schluessel der Firma schon `admin`? Unbekannte Ids: nein, den Fehler meldet danach die Aenderung selbst. */
export async function keyHasAdmin(orgId: string, id: string): Promise<boolean> {
  const row = await dbInternal.apiKey.findFirst({ where: { id, orgId } });
  return row !== null && toApiKeySummary(row).scopes.includes("admin");
}

export async function updateApiKey(orgId: string, id: string, raw: UpdateApiKeyInput, actor: string, issuerIps?: readonly string[] | null): Promise<ApiKeySummary> {
  const input = updateApiKeyInputSchema.parse(raw);
  const row = await loadActive(orgId, id);
  const before = toApiKeySummary(row);
  const scopes = input.scopes ?? before.scopes;
  const rights = input.rights === undefined ? before.rights : input.rights;
  if (rights && scopes.includes("admin")) throw new ValidationError(ADMIN_NEEDS_ALL);
  const allowedIps = allowedIpsWithin(input.allowedIps === undefined ? before.allowedIps : input.allowedIps, issuerIps);

  const data = {
    name: input.name ?? row.name,
    scopesJson: scopes.join(","),
    rightsJson: rights ? JSON.stringify(rights) : null,
    allowedIpsJson: allowedIps ? JSON.stringify(allowedIps) : null,
    ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt ? new Date(input.expiresAt) : null } : {}),
  };
  const updated = await recordedChange({ orgId, actor }, { table: "API_KEY", where: { id: row.id } }, (tx) => tx.apiKey.update({ where: { id: row.id }, data }));
  await logActivity(dbInternal, {
    orgId,
    entityType: "API_KEY",
    entityId: row.id,
    type: "UPDATED",
    actor,
    data: { name: updated.name, prefix: updated.prefix, scopes, rights, allowedIps, expiresAt: updated.expiresAt?.toISOString() ?? null },
  });
  return toApiKeySummary(updated);
}

export interface RotatedApiKey {
  key: CreatedApiKey;
  /** Bis dahin gilt der alte Schluessel; `null` = sofort widerrufen. */
  oldValidUntil: Date | null;
}

/**
 * Neuer Schluessel mit denselben Rechten, der alte gilt noch `graceHours` Stunden. So laesst sich das andere Programm ohne Ausfall
 * umstellen. Die Laufzeit beginnt neu. Jeder Schluessel laesst sich genau einmal erneuern (eindeutiges `replacesId`).
 */
export async function rotateApiKey(orgId: string, id: string, raw: RotateApiKeyInput, actor: string, now: Date = new Date()): Promise<RotatedApiKey> {
  const { graceHours } = rotateApiKeyInputSchema.parse(raw);
  const old = await loadActive(orgId, id);
  const { token, prefix, hash } = generateApiToken();
  const lifetime = old.expiresAt ? old.expiresAt.getTime() - old.createdAt.getTime() : null;
  const graceEnd = new Date(now.getTime() + graceHours * HOUR_MS);
  // Die Uebergangszeit verlaengert nie einen Schluessel, der vorher ablaeuft.
  const oldValidUntil = graceHours === 0 ? null : old.expiresAt && old.expiresAt < graceEnd ? old.expiresAt : graceEnd;

  const row = await recordedTx(orgId, async (tx) => {
    if (await tx.apiKey.findUnique({ where: { replacesId: old.id }, select: { id: true } })) {
      throw new InvalidOperationError("Dieser Schlüssel wurde schon erneuert. Nimm den neuen Schlüssel.");
    }
    const created = await tx.apiKey.create({
      data: {
        orgId,
        name: old.name,
        keyHash: hash,
        prefix,
        scopesJson: old.scopesJson,
        rightsJson: old.rightsJson,
        allowedIpsJson: old.allowedIpsJson,
        expiresAt: lifetime === null ? null : new Date(now.getTime() + Math.max(lifetime, 24 * HOUR_MS)),
        createdAt: now,
        createdBy: actor,
        replacesId: old.id,
      },
    });
    await recordCreated(tx, { orgId, actor, at: now }, "API_KEY", created.id);
    await recordChanges(tx, { orgId, actor, at: now, action: "REPLACE", extra: { replacedBy: created.prefix } }, { table: "API_KEY", where: { id: old.id } }, () =>
      tx.apiKey.update({ where: { id: old.id }, data: oldValidUntil ? { expiresAt: oldValidUntil } : { revokedAt: now } }),
    );
    await logActivity(tx, {
      orgId,
      entityType: "API_KEY",
      entityId: created.id,
      type: "CREATED",
      actor,
      data: { name: created.name, prefix: created.prefix, replaces: old.prefix, oldValidUntil: oldValidUntil?.toISOString() ?? null },
    });
    return created;
  });
  return { key: { ...toApiKeySummary(row), token }, oldValidUntil };
}
