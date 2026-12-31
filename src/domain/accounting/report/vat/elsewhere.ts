/**
 * „Schon woanders abgegeben“: Voranmeldungen und Sondervorauszahlungen, die im alten Programm oder ueber die Kanzlei
 * abgegeben wurden. Nur ein Merker gegen Erinnerungen, keine Meldung: es gibt keine Werte, kein `TaxReportSnapshot`, und
 * Voranmeldungszeitraum und Dauerfrist bleiben aenderbar. Gespeichert als Haken je Firma und Jahr (`YearEndCheck`) mit eigenem
 * Schluessel `VAT_ELSEWHERE:<Art>:<Zeitraum>`; die Checkliste zum Jahreswechsel kennt nur ihre eigenen Schluessel.
 */
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";

export type VatReturnKind = "USTVA" | "SVZ";

export interface VatReturnRef {
  kind: VatReturnKind;
  year: number;
  period: string;
}

export interface VatElsewhere extends VatReturnRef {
  /** Berliner Tag, an dem es vermerkt wurde. */
  markedOn: string;
}

const PREFIX = "VAT_ELSEWHERE:";

export const vatElsewhereKey = (r: Pick<VatReturnRef, "kind" | "period">): string => `${PREFIX}${r.kind}:${r.period}`;

/** Vermerkte Zeitraeume, neueste zuerst; `years` begrenzt auf diese Jahre. */
export async function listVatElsewhere(orgId: string, years?: readonly number[]): Promise<VatElsewhere[]> {
  const rows = await dbInternal.yearEndCheck.findMany({
    where: { orgId, key: { startsWith: PREFIX }, ...(years ? { year: { in: [...years] } } : {}) },
    orderBy: [{ year: "desc" }, { key: "desc" }],
    select: { year: true, key: true, doneAt: true },
  });
  return rows.flatMap((r) => {
    const [kind, period] = r.key.slice(PREFIX.length).split(":");
    return (kind === "USTVA" || kind === "SVZ") && period ? [{ kind, year: r.year, period, markedOn: berlinDateKey(r.doneAt) }] : [];
  });
}
