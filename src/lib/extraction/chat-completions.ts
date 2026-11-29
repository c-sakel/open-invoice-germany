/**
 * Auslese-Adapter im Chat-Completions-Format (einziges Drahtformat): POST `<Endpunkt>/chat/completions`,
 * Bearer-Schluessel (entfaellt bei leerem Schluessel fuer lokale Server), Antwort als JSON nach Schema.
 * Kein `tools`, `tool_choice`, `stream`. Fehler nur als Code; Antwortinhalte erscheinen nie in Fehlern oder Logs.
 */
import { ExtractionError } from "@/domain/incoming/errors";
import { AI_TIMEOUT_MS, MAX_AI_CONTENT_CHARS, MAX_AI_IMAGE_BYTES, MAX_AI_REQUEST_BYTES, MAX_AI_RESPONSE_BYTES } from "@/domain/incoming/limits";
import { defaultExtractionTransport } from "./transport";
import { SYSTEM_PROMPT, textBlock, userInstruction } from "./prompt";
import { aiResponseSchema, BELEG_JSON_SCHEMA_NAME, belegJsonSchema } from "./response-schema";
import type { ExtractionHints, ExtractionProvider, ExtractionProviderInput, ExtractionTransport, ProviderResult } from "./types";

export interface ChatCompletionsOptions {
  endpointUrl: string;
  model: string;
  /** Leer = kein Authorization-Header. */
  apiKey: string;
  maxPages: number;
  transport?: ExtractionTransport;
}

const MODEL_MAX = 100;

type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

function buildUserContent(input: ExtractionProviderInput, hints: ExtractionHints, maxPages: number): ContentPart[] {
  const parts: ContentPart[] = [{ type: "text", text: userInstruction(hints) }];
  if (input.kind === "images") {
    const images = input.images.slice(0, Math.max(1, maxPages));
    if (images.length === 0) throw new ExtractionError("NO_CONTENT");
    for (const img of images) {
      if (img.data.length === 0) throw new ExtractionError("NO_CONTENT");
      if (img.data.length > MAX_AI_IMAGE_BYTES) throw new ExtractionError("TOO_LARGE");
      parts.push({ type: "image_url", image_url: { url: `data:${img.mime};base64,${img.data.toString("base64")}` } });
    }
  } else {
    if (input.text.trim() === "") throw new ExtractionError("NO_CONTENT");
    parts.push({ type: "text", text: textBlock(input.text) });
  }
  return parts;
}

function statusToError(status: number): ExtractionError {
  if (status === 401 || status === 403) return new ExtractionError("AUTH");
  if (status === 429) return new ExtractionError("RATE_LIMITED");
  if (status >= 500) return new ExtractionError("SERVER");
  return new ExtractionError("INVALID_RESPONSE");
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Inhalt der ersten Antwortauswahl; Werkzeugaufrufe und Verweigerungen sind ungueltig. */
function extractContent(body: string): { content: string; model: string | null } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new ExtractionError("INVALID_RESPONSE");
  }
  const root = asRecord(parsed);
  const choices = root?.choices;
  const first = Array.isArray(choices) ? asRecord(choices[0]) : null;
  const message = first ? asRecord(first.message) : null;
  if (!message) throw new ExtractionError("INVALID_RESPONSE");
  const calls = message.tool_calls;
  if (Array.isArray(calls) ? calls.length > 0 : calls !== undefined && calls !== null) throw new ExtractionError("INVALID_RESPONSE");
  if (message.function_call !== undefined && message.function_call !== null) throw new ExtractionError("INVALID_RESPONSE");
  if (typeof message.refusal === "string" && message.refusal !== "") throw new ExtractionError("INVALID_RESPONSE");
  const content = message.content;
  if (typeof content !== "string" || content === "" || content.length > MAX_AI_CONTENT_CHARS) throw new ExtractionError("INVALID_RESPONSE");
  const model = typeof root?.model === "string" ? root.model : null;
  return { content, model };
}

function isTimeout(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const code = (e as { code?: unknown }).code;
  return e.name === "TimeoutError" || e.name === "AbortError" || code === "ETIMEDOUT" || code === "ABORT_ERR";
}

export function createChatCompletionsProvider(opts: ChatCompletionsOptions): ExtractionProvider {
  const endpoint = opts.endpointUrl.replace(/\/+$/, "");
  return {
    async extract(input, hints): Promise<ProviderResult> {
      const content = buildUserContent(input, hints, opts.maxPages);
      const body = JSON.stringify({
        model: opts.model,
        temperature: 0,
        max_tokens: 800,
        response_format: { type: "json_schema", json_schema: { name: BELEG_JSON_SCHEMA_NAME, strict: true, schema: belegJsonSchema } },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content },
        ],
      });
      const bytesSent = Buffer.byteLength(body, "utf8");
      if (bytesSent > MAX_AI_REQUEST_BYTES) throw new ExtractionError("TOO_LARGE");
      const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
      if (opts.apiKey !== "") headers.Authorization = `Bearer ${opts.apiKey}`;
      const transport = opts.transport ?? defaultExtractionTransport();
      const started = Date.now();
      let res: Awaited<ReturnType<ExtractionTransport>>;
      try {
        res = await transport({
          url: `${endpoint}/chat/completions`,
          headers,
          body,
          timeoutMs: AI_TIMEOUT_MS,
          maxRequestBytes: MAX_AI_REQUEST_BYTES,
          maxResponseBytes: MAX_AI_RESPONSE_BYTES,
        });
      } catch (e) {
        if (e instanceof ExtractionError) throw e;
        throw new ExtractionError(isTimeout(e) ? "TIMEOUT" : "SERVER");
      }
      const durationMs = Date.now() - started;
      if (res.status !== 200) throw statusToError(res.status);
      if (Buffer.byteLength(res.body, "utf8") > MAX_AI_RESPONSE_BYTES) throw new ExtractionError("TOO_LARGE");
      const { content: text, model } = extractContent(res.body);
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new ExtractionError("INVALID_RESPONSE");
      }
      const checked = aiResponseSchema.safeParse(json);
      if (!checked.success) throw new ExtractionError("INVALID_RESPONSE");
      // Steuerzeichen in der Modellkennung der Antwort: nicht verwendbar.
      if (model !== null && /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(model)) throw new ExtractionError("INVALID_RESPONSE");
      const reported = (model ?? opts.model).trim().slice(0, MODEL_MAX);
      return { suggestion: checked.data, model: reported === "" ? opts.model.slice(0, MODEL_MAX) : reported, bytesSent, durationMs };
    },
  };
}
