/** Das eine Eingabeschema fuer Steuersaetze (REST, MCP, Formulare, Einstellungen, Import). */
import { z } from "zod";
import { isTaxRate } from "@/lib/tax-rate";

// Kein `multipleOf(0.01)`: im JSON-Schema (OpenAPI, MCP) pruefen Clients das mit Gleitkomma und lehnen gueltige Saetze ab.
export const taxRateSchema = z
  .number()
  .min(0)
  .max(100)
  .refine(isTaxRate, "Steuersatz: höchstens 2 Nachkommastellen (z. B. 25.5)")
  .describe("Steuersatz in Prozent, 0 bis 100 mit höchstens 2 Nachkommastellen, z. B. 19 oder 25.5");
