/** Eingaben der Verfahrensdokumentation. Erlaubt ist nur, was im Fragebogen steht; Auswahlen nur mit den dort genannten Werten. */
import { z } from "zod";
import { isIsoDay } from "@/lib/iso-day";
import { LONG_MAX, TEXT_MAX, questionOf, type Answer } from "@/lib/procedure-doc/questions";

const noControl = (multi: boolean) => (s: string): boolean => !(multi ? /[\u0000-\u0009\u000b-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(s);

function checkAnswer(key: string, v: unknown): { ok: true; value: Answer } | { ok: false; message: string } {
  const q = questionOf(key);
  if (!q) return { ok: false, message: "Unbekannte Frage." };
  if (v === null) return { ok: true, value: null };
  const bad = { ok: false, message: `„${q.label}“: Diese Antwort ist nicht möglich.` } as const;
  const allowed = new Set(q.options?.map((o) => o.value));
  if (q.kind === "multi") {
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !allowed.has(x))) return bad;
    return { ok: true, value: [...new Set(v as string[])] };
  }
  if (typeof v !== "string") return bad;
  if (q.kind === "choice") return allowed.has(v) ? { ok: true, value: v } : bad;
  const text = q.kind === "long" ? v.replace(/\r\n?/g, "\n").trim() : v.trim();
  if (text === "") return { ok: true, value: q.optional ? "" : null };
  if (q.kind === "date") return isIsoDay(text) && text >= "1950-01-01" ? { ok: true, value: text } : { ok: false, message: `„${q.label}“: Bitte ein gültiges Datum eingeben.` };
  const max = q.kind === "long" ? LONG_MAX : TEXT_MAX;
  if (text.length > max) return { ok: false, message: `„${q.label}“: höchstens ${max} Zeichen.` };
  if (!noControl(q.kind === "long")(text)) return bad;
  return { ok: true, value: text };
}

export const procedureAnswersSchema = z.record(z.string().max(40), z.unknown()).transform((raw, ctx): Record<string, Answer> => {
  const out: Record<string, Answer> = {};
  for (const [key, v] of Object.entries(raw)) {
    const r = checkAnswer(key, v);
    if (r.ok) out[key] = r.value;
    else ctx.addIssue({ code: "custom", path: [key], message: r.message });
  }
  return out;
});

const line = (max: number, empty: string) => z.string().trim().min(2, empty).max(max, `Höchstens ${max} Zeichen.`).refine(noControl(false), "Dieses Zeichen ist nicht erlaubt.");

export const approveProcedureDocSchema = z.object({
  /** Nummer, die der Bediener gesehen hat: ein doppelter Klick legt keine zweite Fassung an. */
  version: z.number().int().min(1).max(10_000),
  name: line(120, "Bitte den Namen der freigebenden Person eintragen."),
  validFrom: z.string().refine(isIsoDay, "Bitte ein gültiges Datum eingeben."),
  reason: line(300, "Bitte den Anlass kurz nennen."),
  confirmed: z.literal(true, { error: "Bitte bestätigen, dass es bei euch wirklich so läuft." }),
});
export type ApproveProcedureDocInput = z.infer<typeof approveProcedureDocSchema>;

/** Nummer einer Fassung in der Adresse. */
export const procedureVersionParam = z.string().regex(/^[1-9]\d{0,4}$/, "Ungültige Nummer.").transform(Number);
