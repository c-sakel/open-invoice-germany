/** Eingaben fuer das zweite Archiv (Einstellungen, Prüfung, Zweites Archiv). */
import { z } from "zod";

export const ARCHIVE_PROVIDERS = ["HETZNER", "AWS", "OTHER"] as const;
export type ArchiveProvider = (typeof ARCHIVE_PROVIDERS)[number];

const secret = (text: string) => z.string().trim().min(3, text).max(300, text).regex(/^[\x21-\x7e]+$/, text);

export const externalArchiveSchema = z
  .object({
    provider: z.enum(ARCHIVE_PROVIDERS),
    endpoint: z.string().trim().min(3, "Bitte gib die Adresse des Speichers an.").max(300),
    region: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{1,40}$/, "Die Region besteht aus Buchstaben, Ziffern und Bindestrichen, z. B. fsn1."),
    bucket: z.string().trim().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, "Der Name des Buckets hat 3 bis 63 Zeichen: Kleinbuchstaben, Ziffern, Punkt und Bindestrich."),
    folder: z.string().trim().transform((v) => v.replace(/^\/+|\/+$/g, "")).pipe(z.string().max(100).regex(/^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*)?$/, "Der Ordner darf nur Buchstaben, Ziffern, Punkt, Binde- und Unterstrich enthalten.")),
    lockMode: z.enum(["COMPLIANCE", "GOVERNANCE", "NONE"]),
    accessKey: secret("Bitte gib den Zugangsschlüssel an."),
    secretKey: secret("Bitte gib das Geheimnis zum Zugangsschlüssel an."),
    /** Bestaetigt, dass sich streng gesperrte Dateien nicht vorzeitig loeschen lassen. */
    confirmed: z.boolean(),
  })
  .strict()
  .refine((v) => v.lockMode !== "COMPLIANCE" || v.confirmed, { message: "Bitte bestätige, dass sich die Dateien bis zum Ende der Frist nicht löschen lassen.", path: ["confirmed"] });
export type ExternalArchiveInput = z.infer<typeof externalArchiveSchema>;
