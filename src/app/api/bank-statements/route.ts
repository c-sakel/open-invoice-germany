/**
 * POST /api/bank-statements — Kontoauszug-Upload (CAMT.052/.053/.054 oder CSV) fuer die eingeloggte Oberflaeche.
 * `multipart/form-data`: `file`, `mode=preview|commit`; nur CSV: `account` (Kennzeichen der Auswahl oder IBAN) und `mapping`
 * (Spalten von Hand als JSON, `ask` = danach fragen). Fehlt eine dieser Angaben, nennt die Antwort 422 unter `csv` Spalten,
 * erste Zeilen und die eigenen Konten. Session-Auth ueber `src/proxy.ts`; die Organisation
 * kommt aus der Sitzung. Pruefreihenfolge wie beim CSV-Import: Same-Origin, Content-Type, Content-Length
 * (Pflicht, hoechstens 10 MB + 64 KB) VOR `formData()`, dann `File.size`. Es wird keine Datei gespeichert.
 */
import { z } from "zod";
import { getActiveOrg } from "@/lib/org";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { jsonNoStore } from "@/lib/http/account-route";
import { RateLimitError, rateLimit } from "@/lib/rate-limit";
import { CamtFormatError, MAX_CAMT_BYTES } from "@/domain/bank/errors";
import { bankAccountChoices, resolveBankAccount } from "@/domain/bank/accounts";
import { CsvInputNeededError, csvMappingSchema, type CsvMapping } from "@/domain/bank/csv/input";
import { BankImportConflictError, BankImportDuplicateError, BankSupplementNotEnabledError, importBankStatement } from "@/domain/bank/import";
import { serializeBankImportResult } from "@/api/serializers/bank";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MULTIPART_OVERHEAD = 64 * 1024;
/** Zuordnung der Spalten aus dem Formular; `undefined` = keine, Text = Eingabefehler. */
function readMapping(raw: FormDataEntryValue | null): { mapping?: CsvMapping | "ask" } | string {
  if (raw === null || raw === "") return {};
  if (raw === "ask") return { mapping: "ask" };
  if (typeof raw !== "string" || raw.length > 4_000) return "Die Zuordnung der Spalten ist ungültig.";
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return "Die Zuordnung der Spalten ist ungültig.";
  }
  const parsed = csvMappingSchema.safeParse(json);
  if (parsed.success) return { mapping: parsed.data };
  return parsed.error.issues.find((i) => i.code === "custom")?.message ?? "Die Zuordnung der Spalten ist ungültig.";
}

const TOO_LARGE = "Datei zu groß (höchstens 10 MB).";

export async function POST(req: Request) {
  let orgId: string | null = null;
  if (!isSameOriginRequest(req)) return jsonNoStore({ error: "Anfrage nicht zulässig." }, { status: 403 });
  try {
    if (!/^multipart\/form-data\s*;/i.test((req.headers.get("content-type") ?? "").trim())) {
      return jsonNoStore({ error: "Content-Type muss multipart/form-data sein." }, { status: 415 });
    }
    const rawLength = req.headers.get("content-length");
    if (rawLength === null) return jsonNoStore({ error: TOO_LARGE }, { status: 413 });
    const length = Number(rawLength);
    if (rawLength.trim() === "" || !Number.isFinite(length) || length < 0) {
      return jsonNoStore({ error: "Ungültige Anfragelänge." }, { status: 400 });
    }
    if (length > MAX_CAMT_BYTES + MULTIPART_OVERHEAD) return jsonNoStore({ error: TOO_LARGE }, { status: 413 });
    const org = await getActiveOrg();
    orgId = org.id;
    // Grobe Bremse VOR dem Einlesen des Bodies (der Import selbst begrenzt je Organisation noch einmal).
    rateLimit(`bank-import-route:${org.id}`, { limit: 60, windowMs: 60_000 });
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return jsonNoStore({ error: "Keine Datei übermittelt." }, { status: 400 });
    if (file.size > MAX_CAMT_BYTES) return jsonNoStore({ error: TOO_LARGE }, { status: 413 });
    const parsedMode = z.enum(["preview", "commit"]).safeParse(form.get("mode") ?? "preview");
    if (!parsedMode.success) return jsonNoStore({ error: "mode muss preview oder commit sein." }, { status: 400 });
    const mode = parsedMode.data;
    // Nachlese (Belastungen und Rueckgaben aus bereits importierten Auszuegen nachtragen); der Dienst lehnt sie ohne Buchhaltung ab.
    const parsedImportMode = z.enum(["NORMAL", "SUPPLEMENT"]).safeParse(form.get("importMode") ?? "NORMAL");
    if (!parsedImportMode.success) return jsonNoStore({ error: "importMode muss NORMAL oder SUPPLEMENT sein." }, { status: 400 });
    const mapping = readMapping(form.get("mapping"));
    if (typeof mapping === "string") return jsonNoStore({ error: mapping }, { status: 400 });
    const account = form.get("account");
    if (account !== null && (typeof account !== "string" || account.length > 60)) return jsonNoStore({ error: "Das Konto ist ungültig." }, { status: 400 });
    const result = await importBankStatement(org.id, new Uint8Array(await file.arrayBuffer()), {
      actor: await requireSessionActor(),
      source: "UI",
      fileName: file.name,
      dryRun: mode === "preview",
      ...(parsedImportMode.data === "SUPPLEMENT" ? { mode: "SUPPLEMENT" as const } : {}),
      ...mapping,
      ...(account ? { accountIban: await resolveBankAccount(org.id, account) } : {}),
    });
    return jsonNoStore({ result: serializeBankImportResult(result) }, { status: result.status === "imported" ? 201 : 200 });
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    if (e instanceof CsvInputNeededError && orgId !== null) {
      return jsonNoStore({ error: e.message, code: e.code, csv: { ...e.table, accounts: await bankAccountChoices(orgId) } }, { status: 422 });
    }
    if (e instanceof CamtFormatError) return jsonNoStore({ error: e.message, code: e.code }, { status: 422 });
    if (e instanceof BankImportDuplicateError) {
      return jsonNoStore({ error: e.message, code: "ALREADY_IMPORTED", importId: e.importId, supplementPossible: e.supplementPossible }, { status: 409 });
    }
    if (e instanceof BankSupplementNotEnabledError) return jsonNoStore({ error: e.message, code: "SUPPLEMENT_NOT_ENABLED" }, { status: 409 });
    if (e instanceof BankImportConflictError) return jsonNoStore({ error: e.message }, { status: 409 });
    if (e instanceof RateLimitError) {
      return jsonNoStore({ error: "Zu viele Importe — bitte kurz warten." }, { status: 429, headers: { "Retry-After": String(Math.ceil(e.retryAfterMs / 1000)) } });
    }
    console.error("POST /api/bank-statements:", e instanceof Error ? e.name : "unbekannt");
    return jsonNoStore({ error: "Interner Fehler" }, { status: 500 });
  }
}
