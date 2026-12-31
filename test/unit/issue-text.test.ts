/** Deutsche Meldungen statt Zod-Englisch mit Codenamen in der Oberflaeche. */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { fieldLabel } from "@/lib/forms/field-labels";
import { firstError, issueText } from "@/lib/forms/issue-text";
import * as schemas from "@/schemas";
import { emailTemplateInputSchema, mailSettingsInputSchema, sendEmailInputSchema } from "@/schemas/email";
import { exchangeRateUpsertSchema } from "@/schemas/fx";
import { tagInputSchema } from "@/schemas/tag";

function texts(schema: z.ZodType, input: unknown): string[] {
  const r = schema.safeParse(input);
  return r.success ? [] : r.error.issues.map(issueText);
}

describe("Meldungen der Eingabepruefung", () => {
  it("nennt Feld und Grund auf Deutsch", () => {
    expect(texts(schemas.customerSchema, { name: "Muster", addressLine1: "Weg 1", city: "Ort" })).toEqual(["PLZ: Angabe fehlt"]);
    expect(texts(schemas.customerSchema, { name: "Muster", addressLine1: "Weg 1", postalCode: "12345", city: "Ort", email: "keine", countryCode: "DEU" })).toEqual([
      "Land: Genau 2 Zeichen",
      "Ungültige E-Mail-Adresse",
    ]);
    expect(texts(schemas.documentSettingsInputSchema, { quoteValidityDays: "abc", invoiceDueDays: "400", ossWarnPercent: 0 })).toEqual([
      "Standard-Gültigkeit neuer Angebote (Tage): Zahl erwartet",
      "Standard-Zahlungsziel (Tage): Höchstens 365",
      "OSS-Warnung ab (%): Mindestens 1",
    ]);
  });

  it("nennt die Position und wiederholt den Feldnamen nicht", () => {
    expect(issueText({ code: "custom", path: ["lines", 1, "description"], message: "Angabe fehlt" })).toBe("Position 2, Bezeichnung: Angabe fehlt");
    expect(issueText({ code: "custom", path: ["quantityMilli"], message: "Menge darf nicht 0 sein" })).toBe("Menge darf nicht 0 sein");
    expect(issueText({ code: "custom", path: ["lines"], message: "Angabe fehlt" })).toBe("Positionen: Angabe fehlt");
    expect(issueText({ code: "custom", path: ["lines"], message: "Mindestens 2 Zeilen" })).toBe("Mindestens 2 Zeilen");
  });

  it("zeigt bei unbekannten Feldern keinen Codenamen", () => {
    const r = z.object({ geheimerCodename: z.number() }).safeParse({ geheimerCodename: "x" });
    expect(r.success ? "" : firstError(r.error.issues)).toBe("Ungültige Eingabe: Zahl erwartet");
    expect(firstError([])).toBe("Ungültige Eingabe.");
  });

  it("nennt die beanstandete Adresse in Standard-CC", () => {
    const mail = { host: "smtp.example.org", port: "587", security: "TLS", fromName: "Muster", fromEmail: "a@example.org" };
    expect(texts(mailSettingsInputSchema, { ...mail, defaultCc: "b@example.org, keine-adresse" })).toEqual(["Standard-CC: Ungültige E-Mail-Adresse „keine-adresse“"]);
    expect(texts(mailSettingsInputSchema, { ...mail, defaultBcc: Array.from({ length: 21 }, (_, i) => `a${i}@example.org`).join(",") })).toEqual(["Standard-BCC: Höchstens 20 Empfänger"]);
    expect(texts(mailSettingsInputSchema, { ...mail, defaultCc: "b@example.org; c@example.org" })).toEqual([]);
  });

  it("laesst Pfad und Code fuer Maschinen unveraendert", () => {
    const r = schemas.customerSchema.safeParse({ name: "Muster", addressLine1: "Weg 1", city: "Ort" });
    expect(r.error?.issues[0]).toMatchObject({ code: "invalid_type", expected: "string", path: ["postalCode"] });
  });

  it("kennt einen deutschen Namen fuer jedes Feld der Formulare", () => {
    const forms: Record<string, z.ZodObject> = {
      organisation: schemas.organizationFieldsSchema,
      kunde: schemas.customerFieldsSchema,
      produkt: schemas.productSchema,
      belege: schemas.documentSettingsInputSchema,
      textvorlage: schemas.textTemplateInputSchema,
      zahlungsmethode: schemas.paymentMethodSchema,
      mail: mailSettingsInputSchema,
      mailvorlage: emailTemplateInputSchema,
      kurs: exchangeRateUpsertSchema,
      zins: schemas.baseInterestRateInputSchema,
      tag: tagInputSchema,
    };
    const missing = Object.entries(forms).flatMap(([form, s]) => Object.keys(s.shape).filter((k) => k !== "id" && fieldLabel([k]) === null).map((k) => `${form}.${k}`));
    const line = Object.keys(schemas.invoiceLineBaseShape).filter((k) => !fieldLabel(["lines", 0, k])?.includes(","));
    expect([...missing, ...line]).toEqual([]);
    expect(fieldLabel(Object.keys(sendEmailInputSchema.shape).filter((k) => k === "subject"))).toBe("Betreff");
  });
});

describe("Server-Aktionen", () => {
  it("geben Zod-Meldungen nur ueber firstError/issueText weiter", () => {
    const root = path.resolve(import.meta.dirname, "../../src");
    const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f) && (f.includes("actions") || f.startsWith("components")));
    const bad = files.filter((f) => /issues\[0\]\?*\.message|\.path\.join\(/.test(readFileSync(path.join(root, f), "utf8")));
    // Der Layout-Designer ordnet Befunde ueber den Pfad seinen Feldern zu.
    expect(bad.filter((f) => !f.includes("layout-design"))).toEqual([]);
  });
});
