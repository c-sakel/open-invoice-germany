/**
 * Benutzerdefinierte Kundenfelder (Phase 8a, Task 1, §31) — Definitionen je Organisation
 * (CustomFieldDefinition) und deren Werte je Kunde (Customer.customFieldsJson).
 *
 * Loeschen einer Definition entfernt bestehende Werte NICHT aus dem gespeicherten JSON
 * (Betreiber-Ruling, siehe Brief) — `parseCustomerCustomFields` ignoriert beim Lesen
 * einfach Keys, zu denen keine (mehr existierende) Definition passt, statt strikt zu
 * validieren. `setCustomerCustomFields` (Schreiben) nutzt dagegen das strikte
 * `customFieldValuesSchema` und lehnt unbekannte Keys/Tippfehler ab.
 */
import { dbInternal } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { NotFoundError, InvalidOperationError } from "@/domain/errors";
import {
  customFieldDefinitionInputSchema,
  customFieldsReorderSchema,
  customFieldValuesSchema,
  type CustomFieldDefinitionLike,
  type CustomFieldType,
} from "@/schemas";
import { parsePatch } from "@/schemas/partial-input";
import { recordedChange } from "@/domain/audit/record";

type CustomFieldDefinitionRow = {
  id: string;
  orgId: string;
  key: string;
  label: string;
  type: string;
  optionsJson: string | null;
  required: boolean;
  sortOrder: number;
  isActive: boolean;
};

export function toLike(def: CustomFieldDefinitionRow): CustomFieldDefinitionLike {
  let options: string[] | undefined;
  if (def.optionsJson) {
    try {
      const parsed: unknown = JSON.parse(def.optionsJson);
      options = Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : undefined;
    } catch {
      options = undefined;
    }
  }
  return { key: def.key, label: def.label, type: def.type as CustomFieldType, options, required: def.required };
}

/** Alle Kundenfeld-Definitionen einer Organisation, aufsteigend nach sortOrder. */
export async function listCustomFieldDefinitions(
  orgId: string,
  opts: { activeOnly?: boolean } = {},
  db: Pick<Prisma.TransactionClient, "customFieldDefinition"> = dbInternal,
) {
  return db.customFieldDefinition.findMany({
    where: { orgId, ...(opts.activeOnly ? { isActive: true } : {}) },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
}

/**
 * Legt eine Definition an (kein `id`) oder aktualisiert sie (mit `id`, Teil-Update; ein
 * Typwechsel weg von SELECT entfernt die Optionen). `key` ist je
 * Organisation eindeutig (@@unique([orgId, key])) — ein Konflikt wirft
 * InvalidOperationError (409), nicht die generische Prisma-Unique-Fehlermeldung.
 */
export async function upsertCustomFieldDefinition(orgId: string, rawInput: unknown, id?: string) {
  const existing = id ? await dbInternal.customFieldDefinition.findFirst({ where: { id, orgId } }) : null;
  if (id && !existing) throw new NotFoundError("Kundenfeld nicht gefunden.");
  const type = (rawInput as { type?: string } | null)?.type ?? existing?.type;
  const stored = existing && { ...existing, options: type === "SELECT" ? toLike(existing).options : undefined };
  const input = parsePatch(customFieldDefinitionInputSchema, stored, rawInput);

  const conflict = await dbInternal.customFieldDefinition.findFirst({
    where: { orgId, key: input.key, ...(id ? { id: { not: id } } : {}) },
  });
  if (conflict) {
    throw new InvalidOperationError(`Kundenfeld-Schlüssel "${input.key}" ist in dieser Organisation bereits vergeben.`);
  }

  const data = {
    key: input.key,
    label: input.label,
    type: input.type,
    optionsJson: input.options ? JSON.stringify(input.options) : null,
    required: input.required,
    sortOrder: input.sortOrder,
    isActive: input.isActive,
  };

  if (id) {
    return dbInternal.customFieldDefinition.update({ where: { id }, data });
  }
  return dbInternal.customFieldDefinition.create({ data: { orgId, ...data } });
}

/** Loescht eine Definition. Bestehende Werte im Customer.customFieldsJson bleiben (siehe Modulkommentar). */
export async function deleteCustomFieldDefinition(orgId: string, id: string): Promise<void> {
  const existing = await dbInternal.customFieldDefinition.findFirst({ where: { id, orgId } });
  if (!existing) throw new NotFoundError("Kundenfeld nicht gefunden.");
  await dbInternal.customFieldDefinition.delete({ where: { id } });
}

/**
 * Setzt die Reihenfolge aller Kundenfeld-Definitionen einer Organisation neu
 * (Drag&Drop). `ids` muss GENAU die vorhandene Menge enthalten — analog zu
 * reorderDunningStages, aber ohne Zweiphasen-Trick: sortOrder traegt keinen
 * Unique-Index, eine Zwischenzuweisung kann daher nicht kollidieren.
 */
export async function reorderCustomFields(orgId: string, rawInput: unknown): Promise<void> {
  const { ids } = customFieldsReorderSchema.parse(rawInput);
  const existing = await dbInternal.customFieldDefinition.findMany({ where: { orgId }, select: { id: true } });
  const existingIds = new Set(existing.map((d) => d.id));
  const inputIds = new Set(ids);
  if (ids.length !== existing.length || existingIds.size !== inputIds.size || ids.some((id) => !existingIds.has(id))) {
    throw new InvalidOperationError("ids muss genau die vorhandenen Kundenfeld-Ids der Organisation enthalten.");
  }
  await dbInternal.$transaction(ids.map((id, index) => dbInternal.customFieldDefinition.update({ where: { id }, data: { sortOrder: index } })));
}

/**
 * Liest die Kundenfeld-Werte eines Kunden (rohes JSON) und validiert sie GEGEN JEDE
 * bekannte Definition (aktiv oder nicht) EINZELN, statt strikt als Ganzes — Werte zu
 * inzwischen geloeschten Definitionen (Key nicht mehr vorhanden) werden dabei still
 * uebergangen, ein defekter Einzelwert blockiert nicht die uebrigen Felder.
 */
export async function parseCustomerCustomFields(
  orgId: string,
  json: string | null,
  db: Pick<Prisma.TransactionClient, "customFieldDefinition"> = dbInternal,
): Promise<Record<string, unknown>> {
  if (!json) return {};
  const definitions = await listCustomFieldDefinitions(orgId, {}, db);
  return customFieldValuesFromJson(json, definitions.map(toLike));
}

/** Gespeichertes Werte-JSON als Objekt; fehlendes oder defektes JSON ergibt {}. */
function storedValues(json: string | null): Record<string, unknown> {
  if (!json) return {};
  try {
    const raw: unknown = JSON.parse(json);
    return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Reine Kernlogik von `parseCustomerCustomFields` (ohne Datenbankzugriff; Phase 18b: auch
 * fuer den CSV-Export, der die Definitionen einmal laedt): rohes JSON gegen die uebergebenen
 * Definitionen, je Feld einzeln validiert; defektes JSON, unbekannte Keys und ungueltige
 * Einzelwerte werden still uebergangen.
 */
export function customFieldValuesFromJson(json: string | null, definitions: CustomFieldDefinitionLike[]): Record<string, unknown> {
  const raw = storedValues(json);
  const result: Record<string, unknown> = {};
  for (const def of definitions) {
    const value = raw[def.key];
    if (value === undefined) continue;
    const singleFieldSchema = customFieldValuesSchema([{ ...def, required: false }]);
    const parsed = singleFieldSchema.safeParse({ [def.key]: value });
    if (parsed.success && parsed.data[def.key] !== undefined) {
      result[def.key] = parsed.data[def.key];
    }
  }
  return result;
}

/**
 * Validiert `raw` STRIKT gegen die aktiven Definitionen (unbekannte Keys/Tippfehler
 * werden abgelehnt, siehe customFieldValuesSchema) und ersetzt damit die Werte der aktiven
 * Felder. Werte zu deaktivierten oder geloeschten Definitionen bleiben im JSON stehen.
 */
export async function setCustomerCustomFields(orgId: string, customerId: string, raw: unknown, actor: string = "system") {
  const customer = await dbInternal.customer.findFirst({ where: { id: customerId, orgId } });
  if (!customer) throw new NotFoundError("Kunde nicht gefunden.");
  const definitions = (await listCustomFieldDefinitions(orgId, { activeOnly: true })).map(toLike);
  const schema = customFieldValuesSchema(definitions);
  const validated = schema.parse(raw);
  const active = new Set(definitions.map((d) => d.key));
  const kept = Object.entries(storedValues(customer.customFieldsJson)).filter(([key]) => !active.has(key));
  return recordedChange({ orgId, actor }, { table: "CUSTOMER", where: { id: customerId, orgId } }, (tx) => tx.customer.update({
    where: { id: customerId },
    data: { customFieldsJson: JSON.stringify({ ...Object.fromEntries(kept), ...validated }) },
  }));
}
