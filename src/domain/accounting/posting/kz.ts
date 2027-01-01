/**
 * Kennzahl der Umsatzsteuer-Voranmeldung für eine Journalzeile ableiten (rein): aus Steuerschlüssel und Konto, nie frei
 * eingegeben. Genutzt von Handauflösungen („Buchungen klären“), damit jede Kennzahl-Zeile zum Schlüssel passt.
 *
 * - Umsatzsteuerkonto (`VAT_OUT_19/7`, `VAT_OUT_13B_19`, `VAT_OUT_IGE_*`): Kennzahl der Bemessungsgrundlage des Schlüssels,
 *   `vatBaseCents` Pflicht (Haben ≥ 0, Soll ≤ 0).
 * - „Umsatzsteuer nicht fällig“ (`VAT_OUT_NOT_DUE_*`, Ist): keine Kennzahl, Satz muss passen, keine Basis.
 * - Vorsteuerkonto (`INPUT_VAT_*`): Vorsteuer-Kennzahl des Schlüssels (66/67/61/62), keine Basis.
 * - Erlöskonto mit 0-%-Ausgangsschlüssel: Kennzahl der Bemessungsgrundlage (41/43/21/60/45), Basis Pflicht;
 *   mit Steuersatz trägt die Steuerzeile die Kennzahl (hier keine); nur ein Kleinstbetrag ohne Steuerzeile (Steuer 0)
 *   trägt sie mit Basis an der Erlöszeile (Basis angegeben); Kleinunternehmer ohne Kennzahl.
 * - Steuer anderer EU-Länder (`OSS_TAX_*`): nur mit passendem OSS-Schlüssel, nie eine Kennzahl, keine Basis.
 * - Aufwand/Anlage: nur Eingangsschlüssel, keine Kennzahl.
 * - Alles andere mit Steuerschlüssel (Geld, Forderungen, Verbindlichkeiten, Privat, Vorauszahlung, Eigenkapital) und
 *   Steuerkonten ohne Schlüssel: unpassend -> VALIDATION.
 */
import { AccountingError } from "@/domain/accounting/errors";
import { taxCodeByValue } from "@/domain/accounting/tax-code/codes";
import type { JournalSide, LedgerKind } from "@/schemas/accounting";
import { notDueKey } from "./journal-common";

export interface KzLine {
  side: JournalSide;
  taxCode?: string | null;
  vatBaseCents?: number | null;
}

export interface KzAccount {
  number: number;
  kind: LedgerKind;
  systemKey: string | null;
}

export interface DerivedKz {
  vatKz: string | null;
  vatBaseCents: number | null;
}

function invalid(): never {
  throw new AccountingError("VALIDATION");
}

/** Steuerkonto im Sinne der Kennzahlen: Umsatzsteuer (auch nicht fällig), Vorsteuer oder Steuer anderer EU-Länder (One-Stop-Shop). */
export function isTaxSystemKey(systemKey: string | null): boolean {
  return systemKey !== null && (systemKey.startsWith("VAT_OUT_") || systemKey.startsWith("INPUT_VAT_") || systemKey.startsWith("OSS_TAX_"));
}

/** Basis Pflicht, ganze Zahl, Vorzeichen zur Seite passend (Haben erhöht, Soll mindert die Bemessungsgrundlage). */
function requiredBase(line: KzLine): number {
  const base = line.vatBaseCents ?? null;
  if (base === null || !Number.isInteger(base)) invalid();
  if ((line.side === "C" && base < 0) || (line.side === "D" && base > 0)) invalid();
  return base === 0 ? 0 : base;
}

function withBase(kz: number | null, line: KzLine): DerivedKz {
  if (kz === null) invalid();
  return { vatKz: String(kz), vatBaseCents: requiredBase(line) };
}

function withoutBase(line: KzLine, vatKz: string | null): DerivedKz {
  if ((line.vatBaseCents ?? null) !== null) invalid();
  return { vatKz, vatBaseCents: null };
}

/** Kennzahl und Bemessungsgrundlage einer Zeile; unpassende Kombination -> AccountingError VALIDATION. */
export function deriveKz(line: KzLine, account: KzAccount): DerivedKz {
  const taxCode = line.taxCode ?? null;
  const key = account.systemKey;
  if (taxCode === null) {
    if (isTaxSystemKey(key)) invalid();
    return withoutBase(line, null);
  }
  const code = taxCodeByValue(taxCode);
  if (code === null) invalid();

  if (key !== null && key.startsWith("VAT_OUT_NOT_DUE_")) {
    if (code.side !== "OUT" || notDueKey(code.rateBasisPoints) !== key) invalid();
    return withoutBase(line, null);
  }
  if (key !== null && key.startsWith("VAT_OUT_")) {
    const matches = (code.side === "OUT" && code.taxAccountKey === key) || (code.side === "IN" && code.counterAccountKey === key);
    if (!matches) invalid();
    return withBase(code.vatKzBase, line);
  }
  if (key !== null && key.startsWith("OSS_TAX_")) {
    if (code.taxAccountKey !== key) invalid();
    return withoutBase(line, null);
  }
  if (key !== null && key.startsWith("INPUT_VAT_")) {
    if (code.side !== "IN" || code.taxAccountKey !== key || code.vatKzInput === null) invalid();
    return withoutBase(line, String(code.vatKzInput));
  }

  switch (account.kind) {
    case "REVENUE":
      if (code.side !== "OUT") invalid();
      if (code.rateBasisPoints === 0 && code.vatKzBase !== null) return withBase(code.vatKzBase, line);
      // Steuerpflichtiger Kleinstbetrag ohne Steuerzeile (Steuer 0): Kennzahl mit Basis an der Erlöszeile, wie die
      // Rechnungs- und Handbuchungsregeln; mit Steuerzeile bleibt die Basis weg (die Steuerzeile trägt die Kennzahl).
      if (code.rateBasisPoints > 0 && code.vatKzBase !== null && (line.vatBaseCents ?? null) !== null) return withBase(code.vatKzBase, line);
      return withoutBase(line, null);
    case "EXPENSE":
    case "ASSET":
      if (code.side !== "IN") invalid();
      return withoutBase(line, null);
    default:
      return invalid();
  }
}
