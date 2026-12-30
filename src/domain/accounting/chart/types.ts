import type { LedgerKind } from "@/schemas/accounting";
import type { EuerKey } from "./euer-keys";
import type { SystemKey } from "./system-keys";
import type { TaxCodeValue } from "../tax-code/codes";

/** Zeile des Kontenrahmenauszugs. number null = nicht sicher belegt, der Assistent fragt nach. */
export interface ChartRow {
  number: number | null;
  name: string;
  kind: LedgerKind;
  systemKey?: SystemKey;
  euerKey?: EuerKey;
  defaultTaxCode?: TaxCodeValue;
  /** Automatikkonto (AM/AV): Steuer ergibt sich aus dem Konto, im Export kein BU-Schlüssel (siehe `datev-automatic.ts`). */
  automatic?: boolean;
}
