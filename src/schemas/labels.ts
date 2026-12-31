import { z } from "zod";
import { CUSTOM_TEMPLATE_KEY, LABEL_TEMPLATES, labelTemplate, templateProblem, type LabelTemplate } from "@/lib/label/templates";

export const LABEL_MAX_TOTAL = 1000;
export const LABEL_OFFSET_MAX_MM = 15;

const size = (label: string) => z.number(`${label} fehlt.`).min(8, `${label}: mindestens 8 mm`).max(320, `${label}: höchstens 320 mm`);
const gapMm = (label: string) => z.number(`${label} fehlt.`).min(0, `${label}: nicht unter 0`).max(300, `${label}: höchstens 300 mm`);

/** Eigene Vorlage mit freien Massen in mm; Rand und Luecke statt Etikettenabstand, weil man das so nachmisst. */
export const customTemplateSchema = z
  .object({
    pageW: size("Blattbreite"),
    pageH: size("Blatthöhe"),
    w: size("Etikettbreite"),
    h: size("Etiketthöhe"),
    cols: z.number("Spalten fehlen.").int().min(1, "Mindestens eine Spalte").max(20, "Höchstens 20 Spalten"),
    rows: z.number("Zeilen fehlen.").int().min(1, "Mindestens eine Zeile").max(50, "Höchstens 50 Zeilen"),
    left: gapMm("Rand links"),
    top: gapMm("Rand oben"),
    gapX: gapMm("Lücke nebeneinander"),
    gapY: gapMm("Lücke untereinander"),
  })
  .superRefine((v, ctx) => {
    const problem = templateProblem(fromCustom(v));
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });
export type CustomTemplate = z.infer<typeof customTemplateSchema>;

export function fromCustom(v: CustomTemplate): LabelTemplate {
  const { gapX, gapY, ...rest } = v;
  return { ...rest, key: CUSTOM_TEMPLATE_KEY, name: "Eigene Maße", roll: v.cols * v.rows === 1, pitchX: v.w + gapX, pitchY: v.h + gapY };
}

export const labelRequestSchema = z
  .object({
    items: z.array(z.object({ kind: z.enum(["PRODUCT", "LOCATION"]), id: z.string().min(1).max(64), count: z.number("Bitte die Anzahl eingeben.").int().min(1, "Anzahl: mindestens 1").max(500, "Anzahl: höchstens 500") })).max(500),
    show: z.object({ name: z.boolean(), number: z.boolean(), price: z.boolean(), qr: z.boolean(), barcode: z.boolean(), place: z.boolean() }),
    template: z.enum([...LABEL_TEMPLATES.map((t) => t.key), CUSTOM_TEMPLATE_KEY]),
    custom: customTemplateSchema.optional(),
    /** Erstes freies Etikett auf dem Bogen, ab 0. */
    start: z.number().int().min(0).default(0),
    offsetX: z.number().min(-LABEL_OFFSET_MAX_MM, `Verschieben: höchstens ${LABEL_OFFSET_MAX_MM} mm`).max(LABEL_OFFSET_MAX_MM, `Verschieben: höchstens ${LABEL_OFFSET_MAX_MM} mm`).default(0),
    offsetY: z.number().min(-LABEL_OFFSET_MAX_MM, `Verschieben: höchstens ${LABEL_OFFSET_MAX_MM} mm`).max(LABEL_OFFSET_MAX_MM, `Verschieben: höchstens ${LABEL_OFFSET_MAX_MM} mm`).default(0),
    /** Schnittrahmen um jedes Etikett mitdrucken. */
    frames: z.boolean().default(false),
    /** Testblatt: nur Rahmen aller Etiketten, zum Pruefen gegen das Licht. */
    test: z.boolean().default(false),
  })
  .superRefine((v, ctx) => {
    if (v.template === CUSTOM_TEMPLATE_KEY && !v.custom) ctx.addIssue({ code: "custom", path: ["custom"], message: "Bitte die eigenen Maße eingeben." });
    if (!v.test && v.items.length === 0) ctx.addIssue({ code: "custom", path: ["items"], message: "Bitte mindestens ein Etikett auswählen." });
    if (v.items.reduce((s, i) => s + i.count, 0) > LABEL_MAX_TOTAL) ctx.addIssue({ code: "custom", path: ["items"], message: `Höchstens ${LABEL_MAX_TOTAL} Etiketten auf einmal.` });
    if (!Object.values(v.show).some(Boolean) && !v.test) ctx.addIssue({ code: "custom", path: ["show"], message: "Bitte wählen, was auf dem Etikett stehen soll." });
  });
export type LabelRequest = z.infer<typeof labelRequestSchema>;
export type LabelRequestInput = z.input<typeof labelRequestSchema>;

export function requestTemplate(v: LabelRequest): LabelTemplate {
  return v.custom && v.template === CUSTOM_TEMPLATE_KEY ? fromCustom(v.custom) : (labelTemplate(v.template) ?? LABEL_TEMPLATES[0]);
}
