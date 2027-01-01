/**
 * Systemkategorien (Vorschlag je Vorgang). Konten je Kontenrahmen aus chart/skr03.ts und chart/skr04.ts; die Kategorie
 * wirkt nur auf künftige Buchungen. deductibleBasisPoints = als Betriebsausgabe abzugsfähiger Anteil GENAU der Zeile
 * dieser Kategorie (wie an der Journalzeile): Bewirtung abzugsfähig 10000, Bewirtung nicht abzugsfähig 0, Geschenke nicht
 * abzugsfähig 0. Die Teilung einer Bewirtung 70/30 (§ 4 Abs. 5 Satz 1 Nr. 2 EStG) läuft ausschließlich über die zwei
 * Konten bzw. Kategorien; so kürzt die Einnahmenüberschussrechnung nie doppelt. recurring = regelmäßig wiederkehrend
 * (10-Tage-Regel § 11 EStG).
 */
import type { CategoryDirection } from "@/schemas/accounting";
import type { TaxCodeValue } from "../tax-code/codes";

export interface SystemCategory {
  key: string;
  name: string;
  direction: CategoryDirection;
  account: { skr03: number | null; skr04: number | null };
  defaultTaxCode: TaxCodeValue | null;
  deductibleBasisPoints: number;
  receiptRequired: boolean;
  recurring: boolean;
}

export const SYSTEM_CATEGORIES: readonly SystemCategory[] = [
  { key: "WARENEINKAUF", name: "Wareneinkauf 19 %", direction: "EXPENSE", account: { skr03: 3400, skr04: 5400 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "WARENEINKAUF_7", name: "Wareneinkauf 7 %", direction: "EXPENSE", account: { skr03: 3300, skr04: 5300 }, defaultTaxCode: "VST7", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "FREMDLEISTUNGEN", name: "Fremdleistungen", direction: "EXPENSE", account: { skr03: 3100, skr04: 5900 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "FREMDLEISTUNG_13B_EU", name: "Fremdleistung EU-Unternehmer (§ 13b)", direction: "EXPENSE", account: { skr03: 3100, skr04: 5900 }, defaultTaxCode: "RC13B_EU", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "FREMDLEISTUNG_13B", name: "Fremdleistung Drittland/Inland (§ 13b)", direction: "EXPENSE", account: { skr03: 3100, skr04: 5900 }, defaultTaxCode: "RC13B_OTHER", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "MIETE", name: "Miete", direction: "EXPENSE", account: { skr03: 4210, skr04: 6310 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: true },
  { key: "STROM_GAS_WASSER", name: "Strom, Gas, Wasser", direction: "EXPENSE", account: { skr03: 4240, skr04: 6325 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: true },
  { key: "REINIGUNG", name: "Reinigung", direction: "EXPENSE", account: { skr03: 4250, skr04: 6330 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "TELEFON", name: "Telefon", direction: "EXPENSE", account: { skr03: 4920, skr04: 6805 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: true },
  { key: "INTERNET", name: "Internet", direction: "EXPENSE", account: { skr03: 4925, skr04: 6810 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: true },
  { key: "SOFTWARE", name: "Software und Lizenzen", direction: "EXPENSE", account: { skr03: 4964, skr04: 6837 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: true },
  { key: "SOFTWARE_WARTUNG", name: "Wartung Hard- und Software", direction: "EXPENSE", account: { skr03: 4806, skr04: 6495 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "BUEROBEDARF", name: "Bürobedarf", direction: "EXPENSE", account: { skr03: 4930, skr04: 6815 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "PORTO", name: "Porto", direction: "EXPENSE", account: { skr03: 4910, skr04: 6800 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "FACHLITERATUR", name: "Fachliteratur", direction: "EXPENSE", account: { skr03: 4940, skr04: 6820 }, defaultTaxCode: "VST7", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "FORTBILDUNG", name: "Fortbildung", direction: "EXPENSE", account: { skr03: 4945, skr04: 6821 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "RECHT_BERATUNG", name: "Rechts- und Beratungskosten", direction: "EXPENSE", account: { skr03: 4950, skr04: 6825 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "BUCHFUEHRUNG", name: "Buchführung und Steuerberatung", direction: "EXPENSE", account: { skr03: 4955, skr04: 6830 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "REISEKOSTEN", name: "Reisekosten", direction: "EXPENSE", account: { skr03: 4670, skr04: 6670 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "FAHRTKOSTEN", name: "Fahrtkosten", direction: "EXPENSE", account: { skr03: 4673, skr04: 6673 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "VERPFLEGUNGSMEHRAUFWAND", name: "Verpflegungsmehraufwand", direction: "EXPENSE", account: { skr03: 4674, skr04: 6674 }, defaultTaxCode: "NO_VST", deductibleBasisPoints: 10000, receiptRequired: false, recurring: false },
  { key: "UEBERNACHTUNG", name: "Übernachtung", direction: "EXPENSE", account: { skr03: 4676, skr04: 6680 }, defaultTaxCode: "VST7", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "BEWIRTUNG_ABZ", name: "Bewirtung (abzugsfähiger Anteil)", direction: "EXPENSE", account: { skr03: 4650, skr04: 6640 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "BEWIRTUNG_NICHT_ABZ", name: "Bewirtung (nicht abzugsfähiger Anteil)", direction: "EXPENSE", account: { skr03: 4654, skr04: 6644 }, defaultTaxCode: "VST19", deductibleBasisPoints: 0, receiptRequired: true, recurring: false },
  { key: "GESCHENKE_ABZ", name: "Geschenke (abzugsfähig)", direction: "EXPENSE", account: { skr03: 4630, skr04: 6610 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "GESCHENKE_NICHT_ABZ", name: "Geschenke (nicht abzugsfähig)", direction: "EXPENSE", account: { skr03: 4635, skr04: 6620 }, defaultTaxCode: "VST_NICHT_ABZ", deductibleBasisPoints: 0, receiptRequired: true, recurring: false },
  { key: "VERSICHERUNGEN", name: "Versicherungen", direction: "EXPENSE", account: { skr03: 4360, skr04: 6400 }, defaultTaxCode: "NO_VST", deductibleBasisPoints: 10000, receiptRequired: true, recurring: true },
  { key: "BEITRAEGE", name: "Beiträge", direction: "EXPENSE", account: { skr03: 4380, skr04: 6420 }, defaultTaxCode: "NO_VST", deductibleBasisPoints: 10000, receiptRequired: true, recurring: true },
  { key: "KFZ_BETRIEB", name: "Kfz-Betriebskosten", direction: "EXPENSE", account: { skr03: 4530, skr04: 6530 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "KFZ_REPARATUR", name: "Kfz-Reparaturen", direction: "EXPENSE", account: { skr03: 4540, skr04: 6540 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "KFZ_VERSICHERUNG", name: "Kfz-Versicherung", direction: "EXPENSE", account: { skr03: 4520, skr04: 6520 }, defaultTaxCode: "NO_VST", deductibleBasisPoints: 10000, receiptRequired: true, recurring: true },
  { key: "KFZ_STEUER", name: "Kfz-Steuer", direction: "EXPENSE", account: { skr03: 4510, skr04: 7685 }, defaultTaxCode: "NO_VST", deductibleBasisPoints: 10000, receiptRequired: true, recurring: true },
  { key: "KFZ_LEASING", name: "Kfz-Leasing", direction: "EXPENSE", account: { skr03: 4570, skr04: 6560 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: true },
  { key: "KFZ_PRIVATFAHRZEUG", name: "Kilometerpauschale (privates Fahrzeug)", direction: "EXPENSE", account: { skr03: 4590, skr04: 6590 }, defaultTaxCode: "NO_VST", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "LEASING", name: "Leasing Betriebs- und Geschäftsausstattung", direction: "EXPENSE", account: { skr03: 4965, skr04: 6840 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: true },
  { key: "WERBUNG", name: "Werbekosten", direction: "EXPENSE", account: { skr03: 4600, skr04: 6600 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "PROVISIONEN", name: "Verkaufsprovisionen", direction: "EXPENSE", account: { skr03: 4760, skr04: 6770 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "GWG", name: "Geringwertiges Wirtschaftsgut", direction: "EXPENSE", account: { skr03: 4855, skr04: 6260 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "BANKGEBUEHREN", name: "Bankgebühren", direction: "EXPENSE", account: { skr03: 4970, skr04: 6855 }, defaultTaxCode: "NO_VST", deductibleBasisPoints: 10000, receiptRequired: false, recurring: false },
  { key: "ZINSAUFWAND", name: "Zinsaufwand", direction: "EXPENSE", account: { skr03: 2100, skr04: 7300 }, defaultTaxCode: "NO_VST", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "SONSTIGER_AUFWAND", name: "Sonstige betriebliche Aufwendungen", direction: "EXPENSE", account: { skr03: 4900, skr04: 6300 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "GEWERBESTEUER", name: "Gewerbesteuer", direction: "TAX", account: { skr03: 4320, skr04: 7610 }, defaultTaxCode: "NO_VST", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "UST_ZAHLUNG", name: "Umsatzsteuer-Zahlung an das Finanzamt", direction: "TAX", account: { skr03: 1780, skr04: 3820 }, defaultTaxCode: "NO_VST", deductibleBasisPoints: 10000, receiptRequired: false, recurring: true },
  // Zahlung an das Bundeszentralamt für Steuern (§ 18j Abs. 4 UStG): Fälligkeit Monatsende, daher keine 10-Tage-Regel.
  { key: "OSS_ZAHLUNG", name: "OSS-Zahlung an das Bundeszentralamt für Steuern", direction: "TAX", account: { skr03: 1729, skr04: 3799 }, defaultTaxCode: "NO_VST", deductibleBasisPoints: 10000, receiptRequired: false, recurring: false },
  { key: "EINNAHME_19", name: "Erlöse 19 %", direction: "INCOME", account: { skr03: 8400, skr04: 4400 }, defaultTaxCode: "UST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "EINNAHME_7", name: "Erlöse 7 %", direction: "INCOME", account: { skr03: 8300, skr04: 4300 }, defaultTaxCode: "UST7", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "EINNAHME_AUSFUHR", name: "Steuerfreie Ausfuhr", direction: "INCOME", account: { skr03: 8120, skr04: 4120 }, defaultTaxCode: "UST0_AUSFUHR", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "EINNAHME_IGL", name: "Innergemeinschaftliche Lieferung", direction: "INCOME", account: { skr03: 8125, skr04: 4125 }, defaultTaxCode: "UST0_IGL", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "EINNAHME_KU", name: "Erlöse Kleinunternehmer", direction: "INCOME", account: { skr03: 8195, skr04: 4185 }, defaultTaxCode: "UST0_KU", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "SONSTIGE_ERTRAEGE", name: "Sonstige Erträge", direction: "INCOME", account: { skr03: 2700, skr04: 4830 }, defaultTaxCode: null, deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "ZINSERTRAG", name: "Zinserträge", direction: "INCOME", account: { skr03: 2650, skr04: 7100 }, defaultTaxCode: null, deductibleBasisPoints: 10000, receiptRequired: false, recurring: false },
  { key: "PRIVATENTNAHME", name: "Privatentnahme", direction: "PRIVATE", account: { skr03: 1800, skr04: 2100 }, defaultTaxCode: null, deductibleBasisPoints: 10000, receiptRequired: false, recurring: false },
  { key: "PRIVATEINLAGE", name: "Privateinlage", direction: "PRIVATE", account: { skr03: 1890, skr04: 2180 }, defaultTaxCode: null, deductibleBasisPoints: 10000, receiptRequired: false, recurring: false },
  { key: "PRIVATSTEUERN", name: "Private Steuern", direction: "PRIVATE", account: { skr03: 1810, skr04: 2150 }, defaultTaxCode: null, deductibleBasisPoints: 10000, receiptRequired: false, recurring: false },
  { key: "UMBUCHUNG", name: "Umbuchung (Geldtransit)", direction: "TRANSFER", account: { skr03: 1360, skr04: 1460 }, defaultTaxCode: null, deductibleBasisPoints: 10000, receiptRequired: false, recurring: false },
  { key: "ANLAGE_BUEROEINRICHTUNG", name: "Anlagenkauf Büroeinrichtung", direction: "ASSET", account: { skr03: 420, skr04: 650 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "ANLAGE_SOFTWARE", name: "Anlagenkauf Software", direction: "ASSET", account: { skr03: 27, skr04: 135 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "ANLAGE_PKW", name: "Anlagenkauf Pkw", direction: "ASSET", account: { skr03: 320, skr04: 520 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  // Plan 24d: Anlagen, Anlagenverkauf und unentgeltliche Wertabgaben (WITHDRAWAL nie über Bank, Kasse, Beleg oder Handbuchung).
  { key: "ANLAGE_BGA", name: "Anlagenkauf Betriebs- und Geschäftsausstattung", direction: "ASSET", account: { skr03: 300, skr04: 500 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "ANLAGE_GWG", name: "Anlagenkauf geringwertiges Wirtschaftsgut (Anlagenverzeichnis)", direction: "ASSET", account: { skr03: 480, skr04: 670 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "ANLAGE_SAMMELPOSTEN", name: "Anlagenkauf Sammelposten", direction: "ASSET", account: { skr03: 485, skr04: 675 }, defaultTaxCode: "VST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "ANLAGENVERKAUF_19", name: "Anlagenverkauf 19 %", direction: "INCOME", account: { skr03: 8820, skr04: 4845 }, defaultTaxCode: "UST19", deductibleBasisPoints: 10000, receiptRequired: true, recurring: false },
  { key: "WERTABGABE_WAREN_19", name: "Wertabgabe Waren 19 %", direction: "WITHDRAWAL", account: { skr03: 8910, skr04: 4620 }, defaultTaxCode: "UST19", deductibleBasisPoints: 10000, receiptRequired: false, recurring: false },
  { key: "WERTABGABE_WAREN_7", name: "Wertabgabe Waren 7 %", direction: "WITHDRAWAL", account: { skr03: 8915, skr04: null }, defaultTaxCode: "UST7", deductibleBasisPoints: 10000, receiptRequired: false, recurring: false },
  { key: "WERTABGABE_KFZ_19", name: "Wertabgabe Kfz-Nutzung 19 %", direction: "WITHDRAWAL", account: { skr03: 8921, skr04: 4645 }, defaultTaxCode: "UST19", deductibleBasisPoints: 10000, receiptRequired: false, recurring: false },
  { key: "WERTABGABE_KFZ_OHNE", name: "Wertabgabe Kfz-Nutzung ohne USt", direction: "WITHDRAWAL", account: { skr03: 8924, skr04: 4639 }, defaultTaxCode: null, deductibleBasisPoints: 10000, receiptRequired: false, recurring: false },
  { key: "WERTABGABE_TELEFON_19", name: "Wertabgabe Telefon-Nutzung 19 %", direction: "WITHDRAWAL", account: { skr03: 8922, skr04: 4646 }, defaultTaxCode: "UST19", deductibleBasisPoints: 10000, receiptRequired: false, recurring: false },
  { key: "WERTABGABE_LEISTUNG_19", name: "Wertabgabe sonstige Leistung 19 %", direction: "WITHDRAWAL", account: { skr03: 8925, skr04: 4660 }, defaultTaxCode: "UST19", deductibleBasisPoints: 10000, receiptRequired: false, recurring: false },
  { key: "WERTABGABE_LEISTUNG_7", name: "Wertabgabe sonstige Leistung 7 %", direction: "WITHDRAWAL", account: { skr03: 8932, skr04: 4650 }, defaultTaxCode: "UST7", deductibleBasisPoints: 10000, receiptRequired: false, recurring: false },
  { key: "WERTABGABE_LEISTUNG_OHNE", name: "Wertabgabe sonstige Leistung ohne USt", direction: "WITHDRAWAL", account: { skr03: 8929, skr04: 4659 }, defaultTaxCode: null, deductibleBasisPoints: 10000, receiptRequired: false, recurring: false },
];
