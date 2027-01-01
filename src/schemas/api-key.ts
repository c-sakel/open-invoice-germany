/**
 * Zod-Schemas fuer API-Schluessel (Phase 10, Task 1, §55: Zod an jeder Boundary —
 * Session-Routen UND MCP-Tools nutzen dieselben Schemas wie die Domain-Funktionen).
 */
import { z } from "zod";
import { AREAS, LEVELS } from "@/lib/auth/areas";
import { normalizeIpEntry } from "@/lib/net/ip-allow";

export const API_KEY_SCOPES = ["read", "write", "send", "admin"] as const;
export const apiKeyScopeSchema = z.enum(API_KEY_SCOPES);
export type ApiKeyScope = z.infer<typeof apiKeyScopeSchema>;

/** Stufe je Arbeitsbereich; `null` = alle Bereiche. Fehlende Bereiche heissen "kein Zugriff". */
export const apiKeyRightsSchema = z
  .partialRecord(z.enum(AREAS), z.enum(LEVELS))
  .refine((r) => Object.values(r).some((l) => l !== "NONE"), "Bitte mindestens einen Bereich freigeben.");

/** Adressen oder Netze (`203.0.113.7`, `203.0.113.0/24`, `2001:db8::/48`); leer oder `null` = von ueberall. */
export const allowedIpsSchema = z
  .array(z.string().trim().max(64))
  .max(50, "Höchstens 50 Adressen je Schlüssel.")
  .transform((list, ctx) => {
    const out = new Set<string>();
    for (const entry of list.filter(Boolean)) {
      const ip = normalizeIpEntry(entry);
      if (ip) out.add(ip);
      else ctx.addIssue({ code: "custom", message: `„${entry}“ ist keine gültige IP-Adresse. Beispiele: 203.0.113.7 oder 203.0.113.0/24.` });
    }
    return out.size > 0 ? [...out] : null;
  });

const scopesSchema = z.array(apiKeyScopeSchema).min(1, "Mindestens ein Scope erforderlich.");
const expiresAtSchema = z.string().datetime();

/** Verwalten (Schluessel, Webhooks, Einstellungen) reicht ueber alle Bereiche und passt nicht zu einer Auswahl. */
export const ADMIN_NEEDS_ALL = "Die Berechtigung „Verwalten“ geht nur mit Zugriff auf alle Bereiche.";

export const createApiKeyInputSchema = z
  .object({
    name: z.string().min(1).max(80),
    scopes: scopesSchema,
    // ISO-8601 — optional, kein Ablauf wenn weggelassen/null.
    expiresAt: expiresAtSchema.optional().nullable(),
    rights: apiKeyRightsSchema.nullish(),
    allowedIps: allowedIpsSchema.nullish(),
  })
  .refine((k) => !(k.rights && k.scopes.includes("admin")), { message: ADMIN_NEEDS_ALL, path: ["rights"] });
export type CreateApiKeyInput = z.input<typeof createApiKeyInputSchema>;

/** Nur genannte Felder aendern sich; `null` hebt Ablauf, Bereichsauswahl oder Adressliste auf. */
export const updateApiKeyInputSchema = z
  .object({
    name: z.string().min(1).max(80).optional(),
    scopes: scopesSchema.optional(),
    expiresAt: expiresAtSchema.nullish(),
    rights: apiKeyRightsSchema.nullish(),
    allowedIps: allowedIpsSchema.nullish(),
  })
  .strict();
export type UpdateApiKeyInput = z.input<typeof updateApiKeyInputSchema>;

export const rotateApiKeyInputSchema = z.object({
  /** So lange gilt der alte Schluessel weiter; 0 = sofort widerrufen. */
  graceHours: z.coerce.number().int().min(0).max(720).default(24),
});
export type RotateApiKeyInput = z.input<typeof rotateApiKeyInputSchema>;
