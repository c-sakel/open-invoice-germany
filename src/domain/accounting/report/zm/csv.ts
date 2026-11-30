/**
 * CSV der Zusammenfassenden Meldung fuer den Import im BZSt-Online-Portal (CSV-Version 3.0, Excel-Version 3.2.1).
 *
 * Format laut `ZM_CSV` (forms/sources.ts, byte-genau aus der Importhilfe): UTF-8 ohne BOM, Komma, zwei Versionszeilen, Kopfzeile,
 * je Zeile `USt-IdNr.,ganze Euro,Art`, Zeilenende LF (die Hilfe schreibt keines vor, `lineEndingVerified = false`), keine
 * leeren Zeilen und kein abschliessender Zeilenumbruch. Je Empfaenger und Art eine Zeile; Summe 0 Euro entfaellt.
 * Formelschutz: ein Praefix (`'`) wuerde den Import verfaelschen. Stattdessen muessen die Zellen durch die Formatpruefung
 * der USt-IdNr. (Laendercode zuerst) gelaufen sein; der Schreiber lehnt jede Zelle mit Formelanfang, Trennzeichen oder
 * Zeilenumbruch ab. Klaerposten blockieren den Export; mehr als 1.500 Zeilen -> `ZM_TOO_MANY_LINES`.
 */
import { FORMULA_START } from "@/lib/formula-guard";
import { AccountingError } from "../../errors";
import { ZM_CSV } from "../forms/sources";
import { ZM_VAT_ID_MISSING, type ZmReport } from "./report";

const SAFE_CELL = /^[0-9A-Z+*]+$/;

export function zmCsv(report: ZmReport): Uint8Array {
  if (report.clarify.length > 0) throw new AccountingError("VALIDATION", [ZM_VAT_ID_MISSING]);
  const rows = report.rows.filter((r) => r.euro !== 0);
  if (rows.length > ZM_CSV.maxLines) throw new AccountingError("ZM_TOO_MANY_LINES");
  const lines: string[] = [...ZM_CSV.versionLines, ZM_CSV.header];
  for (const r of rows) {
    if (!Number.isSafeInteger(r.euro)) throw new AccountingError("VALIDATION");
    const amount = String(r.euro);
    if (amount.replace("-", "").length > ZM_CSV.amountMaxDigits) throw new AccountingError("VALIDATION");
    if (!SAFE_CELL.test(r.vatId) || FORMULA_START.test(r.vatId) || (r.kind !== "L" && r.kind !== "S")) throw new AccountingError("VALIDATION");
    lines.push([r.vatId, amount, r.kind].join(ZM_CSV.delimiter));
  }
  return new TextEncoder().encode(lines.join(ZM_CSV.lineEnding));
}

/**
 * Portal-Datei fuer UI, REST und MCP (eine gemeinsame Pruefung): nicht fuer Kleinunternehmer (`ZM_SMALL_BUSINESS`) und erst
 * nach Ende des Meldezeitraums (`ZM_NOT_ENDED`); danach gelten die Sperren von `zmCsv` (Klaerposten, Zeilenzahl).
 */
export function zmPortalCsv(report: ZmReport): Uint8Array {
  if (report.smallBusiness) throw new AccountingError("ZM_SMALL_BUSINESS");
  if (!report.complete) throw new AccountingError("ZM_NOT_ENDED");
  return zmCsv(report);
}
