/**
 * /api/v1/Settings — Einstellungen (task-2-facts.md Registry, singulaere Ressource: kein
 * [id]-Unterpfad, siehe task-2-report.md "Deviations"). Buendelt die vier bestehenden
 * Fragment-Domains (Dokument-/Briefpapier-/Druck-/Mahnwesen-Einstellungen) unter je einem
 * Schluessel. Scope: `admin` fuer GET UND PATCH (Brief-Ruling "admin fuer ApiKey/Settings"
 * — anders als der sonstige read/write-Split).
 *
 * Phase 14a, Task 4 (R6): `dunning` ist ANDERS verdrahtet als die drei aelteren Fragmente —
 * `saveDunningSettings` (src/domain/dunning/settings.ts) merged seit diesem Task selbst mit
 * dem aktuellen Stand UND muss dafuer das ROHE, ungemergte `raw.dunning` sehen (Erkennung
 * eines Altschreibvorgangs auf `baseInterestRateBp`/`baseRateValidFrom` — ein solcher
 * Schreibvorgang legt zusaetzlich einen `BaseInterestRate`-Eintrag an, siehe dortiger
 * Kommentar). Ein lokales Zusammenfuehren wie bei den drei anderen Fragmenten
 * wuerde diese Unterscheidung genau an dieser Stelle wieder
 * einebnen (das gemergte Ergebnis enthaelt IMMER alle Feldnamen).
 */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { loadDocumentSettings, saveDocumentSettings } from "@/domain/document/settings";
import { loadBrandingSettings, saveBrandingSettings } from "@/domain/settings/branding";
import { loadPrintSettings, savePrintSettings } from "@/domain/settings/print";
import { loadDunningSettings, saveDunningSettings } from "@/domain/dunning/settings";
import { documentSettingsInputSchema, brandingSettingsInputSchema, printSettingsInputSchema, dunningSettingsInputSchema } from "@/schemas";
import { partialInputShape } from "@/schemas/partial-input";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function loadAll(orgId: string) {
  const [documents, branding, print, dunning] = await Promise.all([
    loadDocumentSettings(orgId),
    loadBrandingSettings(orgId),
    loadPrintSettings(orgId),
    loadDunningSettings(orgId),
  ]);
  return { objectName: "Settings" as const, documents, branding, print, dunning };
}

export const GET = withApi(async (_req, ctx) => {
  return apiData(await loadAll(ctx.orgId));
}, { scope: "admin" });

// Fix-Welle (Fix 1): logoPath/backgroundPath/faviconPath/appLogoPath sind NIE per API
// schreibbar — dieselbe Regel wie im MCP-Tool update_branding_settings
// (src/mcp/tools/settings.ts). `.omit(...)` entfernt sie bereits aus dem Zod-Schema, ein
// mitgeschickter Wert wird beim `.parse()` unten verworfen (kein Passthrough). Nur die Upload-Route
// (POST /api/settings/branding/upload) setzt sie.
const brandingPatchSchema = brandingSettingsInputSchema.omit({
  logoPath: true,
  backgroundPath: true,
  faviconPath: true,
  appLogoPath: true,
});

// Ohne Defaults (partialInputShape): das geparste Fragment enthaelt genau die gesendeten Felder,
// alles andere bleibt beim Zusammenfuehren mit dem gespeicherten Stand erhalten.
const patchBodySchema = z.object({
  documents: z.object(partialInputShape(documentSettingsInputSchema)).optional(),
  branding: z.object(partialInputShape(brandingPatchSchema)).optional(),
  print: z.object(partialInputShape(printSettingsInputSchema)).optional(),
  dunning: z.object(partialInputShape(dunningSettingsInputSchema)).optional(),
});

export const PATCH = withApi(async (_req, ctx) => {
  const v = patchBodySchema.parse(ctx.body);
  const raw = (ctx.body && typeof ctx.body === "object" ? (ctx.body as Record<string, unknown>) : {}) as Record<string, unknown>;

  if (v.documents) await saveDocumentSettings(ctx.orgId, { ...(await loadDocumentSettings(ctx.orgId)), ...v.documents }, ctx.actor);
  if (v.branding) await saveBrandingSettings(ctx.orgId, { ...(await loadBrandingSettings(ctx.orgId)), ...v.branding });
  if (v.print) await savePrintSettings(ctx.orgId, { ...(await loadPrintSettings(ctx.orgId)), ...v.print });
  // Bewusst OHNE Zusammenfuehren hier — siehe Modulkommentar (R6-Altschreibweg-Erkennung
  // braucht das rohe raw.dunning, saveDunningSettings merged selbst).
  if (v.dunning) {
    await saveDunningSettings(ctx.orgId, raw.dunning, ctx.actor);
  }
  return apiData(await loadAll(ctx.orgId));
}, { scope: "admin" });

export const spec = {
  get: {
    path: "/api/v1/Settings",
    method: "GET",
    summary: "Einstellungen abrufen (Dokumente/Briefpapier/Druck/Mahnwesen)",
    scope: "admin",
    response: apiDataResponseSchema(z.unknown()),
    errors: [401, 403, 429],
  },
  update: {
    path: "/api/v1/Settings",
    method: "PATCH",
    summary: "Einstellungsfragmente aktualisieren",
    scope: "admin",
    request: { body: patchBodySchema },
    response: apiDataResponseSchema(z.unknown()),
    errors: [400, 401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
