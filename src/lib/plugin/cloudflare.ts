/**
 * Belegquelle Cloudflare: Abrechnungsverlauf und Beleg-PDF ueber die amtliche Client-API v4.
 *
 * Quellen: developers.cloudflare.com/api und die OpenAPI-Beschreibung (github.com/cloudflare/api-schemas):
 * - `GET /accounts` (Konto bestimmen, wenn keine Konto-ID eingetragen ist)
 * - `GET /accounts/{account_id}/billing/history` (Recht „Billing Read“, hoechstens 50 je Seite, kein Datumsfilter)
 * - `GET /accounts/{account_id}/receipts/{receipt_id}/pdf` (Recht nicht dokumentiert; api-schemas#58 meldet dort die
 *   Fehler 7000/7003). Andere, nicht dokumentierte Adressen werden bewusst nicht versucht.
 * Ausser `charge` nennt die Dokumentation keine Werte fuer `type`, und keine Reihenfolge der Eintraege. Deshalb werden
 * alle Seiten gelesen, und Eintraege ohne Beleg werden sichtbar festgehalten statt ausgelassen.
 */
import { z } from "zod";
import { PluginError, type PluginContext, type PluginResponse, type PluginSession, type ReceiptTokenSourcePlugin, type SourceDocument } from "./types";

const API = "https://api.cloudflare.com/client/v4";
const PAGE_SIZE = 50;
const MAX_PDF_BYTES = 15 * 1024 * 1024;
const ID = /^(?=.*[A-Za-z0-9])[A-Za-z0-9._-]{1,200}$/;
/** Kennung eines Eintrags ohne Beleg; der Doppelpunkt kommt in Belegkennungen nicht vor. */
const NO_RECEIPT = "eintrag:";

function get(ctx: PluginContext, token: string, path: string, maxBytes?: number): Promise<PluginResponse> {
  return ctx.transport({ method: "GET", url: `${API}${path}`, headers: { authorization: `Bearer ${token}` }, ...(maxBytes === undefined ? {} : { maxBytes }) });
}

function assertListOk(res: PluginResponse): void {
  if (res.status === 200) return;
  if (res.status === 401 || res.status === 403) throw new PluginError("TOKEN_REJECTED");
  if (res.status === 404) throw new PluginError("ACCOUNT_UNCLEAR");
  if (res.status === 429) throw new PluginError("RATE_LIMITED");
  throw new PluginError("PROVIDER_ERROR");
}

const envelope = z.object({
  success: z.literal(true),
  result: z.array(z.unknown()).nullable(),
  result_info: z.object({ per_page: z.number().int().positive().nullish(), total_count: z.number().int().nonnegative().nullish() }).nullish(),
});

function parseList(res: PluginResponse): z.infer<typeof envelope> {
  assertListOk(res);
  let body: unknown;
  try {
    body = JSON.parse(Buffer.from(res.bytes).toString("utf8"));
  } catch {
    throw new PluginError("UNEXPECTED_RESPONSE");
  }
  const parsed = envelope.safeParse(body);
  if (!parsed.success) throw new PluginError("UNEXPECTED_RESPONSE");
  return parsed.data;
}

const itemSchema = z.object({
  id: z.string().nullish(),
  receipt_id: z.string().nullish(),
  invoice_id: z.string().nullish(),
  external_invoice_id: z.string().nullish(),
  occurred_at: z.string(),
  type: z.string().nullish(),
  description: z.string().nullish(),
  amount: z.number().nullish(),
  currency: z.string().nullish(),
});

/** Nur Anzeige: der Betrag wird nicht umgerechnet und nicht als Belegbetrag uebernommen. */
function amountText(amount: number | null | undefined, currency: string | null | undefined): string | null {
  const m = amount == null ? null : /^(-?\d+)(?:\.(\d{1,2}))?$/.exec(String(amount));
  if (!m || !currency || !/^[A-Za-z]{3}$/.test(currency)) return null;
  return `${m[1]},${(m[2] ?? "").padEnd(2, "0")} ${currency.toUpperCase()}`;
}

export function parseBillingItem(raw: unknown): SourceDocument & { documentDate: Date } {
  const parsed = itemSchema.safeParse(raw);
  if (!parsed.success) throw new PluginError("UNEXPECTED_RESPONSE");
  const i = parsed.data;
  const documentDate = new Date(i.occurred_at);
  const key = i.receipt_id || i.id;
  // Ohne Datum oder brauchbare Kennung darf ein Eintrag nicht still fehlen.
  if (Number.isNaN(documentDate.getTime()) || !key || !ID.test(key)) throw new PluginError("UNEXPECTED_RESPONSE");
  const label = [i.external_invoice_id || i.invoice_id, i.description, amountText(i.amount, i.currency)].filter(Boolean).join(" · ");
  return {
    // Mehrere Eintraege koennen zum selben Beleg gehoeren: die Belegkennung verhindert den doppelten Abruf.
    externalId: i.receipt_id ? key : `${NO_RECEIPT}${key}`,
    label: label.slice(0, 200) || null,
    documentDate,
    fileName: `cloudflare-${key}.pdf`,
    kind: /^(credit|credit_note|refund)$/i.test(i.type ?? "") ? "CREDIT_NOTE" : "INVOICE",
  };
}

const accountPath = (session: PluginSession) => `/accounts/${encodeURIComponent(session.config.accountId ?? "")}`;

export const cloudflarePlugin: ReceiptTokenSourcePlugin = {
  kind: "SOURCE",
  id: "cloudflare",
  name: "Cloudflare",
  summary: "Liest den Abrechnungsverlauf deines Cloudflare-Kontos und holt die Belege als PDF. Gibt Cloudflare eine PDF nicht heraus, steht der Eintrag mit Hinweis in der Liste.",
  docsUrl: "https://developers.cloudflare.com/billing/understand/billing-permissions/",
  foreignSupplier: true,
  fields: [
    { key: "apiToken", label: "API-Token", type: "secret", required: true, maxLength: 500, pattern: /^[A-Za-z0-9._~+/-]{20,}=*$/, help: "Nur mit dem Recht „Account → Billing → Read“, nicht den Global API Key." },
    { key: "accountId", label: "Konto-ID (optional)", type: "text", required: false, maxLength: 32, pattern: /^[0-9a-fA-F]{32}$/, help: "Leer: wird ermittelt, wenn das Token genau ein Konto sieht." },
  ],
  credentialKeys: ["apiToken", "accountId"],
  sinceLabel: "Belege ab",
  sinceHelp: "Leer: ab dem Tag des Einschaltens. Bei einem früheren Datum können Belege kommen, die du schon selbst hochgeladen hast.",
  setupSteps: [
    "Im Cloudflare-Dashboard unter „My Profile → API Tokens“ auf „Create Token“ klicken und „Custom token“ wählen.",
    "Als einzige Berechtigung „Account → Billing → Read“ setzen und unter „Account Resources“ nur das gewünschte Konto auswählen.",
    "Token hier eintragen und speichern. Cloudflare zeigt es nur einmal an.",
    "„Verbindung testen“, danach einschalten.",
    "Umsatzsteuer bei jedem Beleg selbst prüfen: Rechnungen aus dem Ausland weisen oft keine deutsche Umsatzsteuer aus, dann kommt § 13b UStG in Betracht.",
  ],
  allowedHosts: new Set([new URL(API).hostname]),
  pollHours: 24,
  apiToken: {
    field: "apiToken",
    async prepare(ctx) {
      if (ctx.config.accountId) return ctx.config;
      const accounts = parseList(await get(ctx, ctx.config.apiToken ?? "", "/accounts?page=1&per_page=5")).result ?? [];
      const only = accounts.length === 1 ? z.object({ id: z.string().regex(ID) }).safeParse(accounts[0]) : null;
      if (!only?.success) throw new PluginError("ACCOUNT_UNCLEAR");
      return { ...ctx.config, accountId: only.data.id };
    },
  },
  async list(session, since, page) {
    const { result, result_info: info } = parseList(await get(session, session.accessToken, `${accountPath(session)}/billing/history?page=${page}&per_page=${PAGE_SIZE}`));
    const items = result ?? [];
    const perPage = info?.per_page ?? PAGE_SIZE;
    return {
      documents: items.map(parseBillingItem).filter((d) => d.documentDate >= since),
      hasMore: items.length > 0 && (items.length >= perPage || page * perPage < (info?.total_count ?? 0)),
    };
  },
  async download(session, doc) {
    if (doc.externalId.startsWith(NO_RECEIPT)) throw new PluginError("NO_DOCUMENT");
    if (!ID.test(doc.externalId)) throw new PluginError("UNEXPECTED_RESPONSE");
    const res = await get(session, session.accessToken, `${accountPath(session)}/receipts/${encodeURIComponent(doc.externalId)}/pdf`, MAX_PDF_BYTES);
    // Die Liste war mit demselben Token lesbar: der Anbieter gibt nur diese PDF nicht heraus.
    if (res.status === 400 || res.status === 403 || res.status === 404) throw new PluginError("DOCUMENT_UNAVAILABLE");
    assertListOk(res);
    if (Buffer.from(res.bytes.subarray(0, 5)).toString("latin1") !== "%PDF-") throw new PluginError("NOT_A_PDF");
    return res.bytes;
  },
};
