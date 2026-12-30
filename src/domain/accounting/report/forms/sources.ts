/**
 * Quellen der Formulartabellen und Meldeformate (rein, ohne Datenbank).
 *
 * Prüfnotiz (abgerufen 2026-11-30):
 * - Anlage EÜR 2026: PDF des BMF-Schreibens heruntergeladen, SHA-256 geprüft, Text per `pdftotext -layout` gezogen und jede
 *   Zeile der Tabellen in report/euer/lines-2026.ts und report/euer/aveuer-2026.ts gegen den Text geprüft (Seiten je Zeile dort).
 *   Vordruck Anlage EÜR = PDF-Seiten 3–6, Anlage AVEÜR = PDF-Seiten 7–10, Anleitung zur Anlage EÜR = PDF-Seiten 14–27.
 * - USt 1 A / USt 1 H 2026: PDF des BMF-Schreibens heruntergeladen, SHA-256 geprüft, jede Zeile in report/vat/ustva-2026.ts gegen
 *   den Text geprüft. USt 1 A = PDF-Seiten 4–6, USt 1 H = PDF-Seite 7, Anleitung USt 1 E = PDF-Seiten 8–15, USt 5 E = PDF-Seite 16.
 * - USt 1 A / USt 1 H 2027 (2026-12-30): nur das Schreiben (Wiedergabe) und die ELSTER-Anleitung gelesen, der Vordruck selbst
 *   nicht; Umfang der Prüfung in report/vat/ustva-2027.ts, Zeilen dort verified = false.
 * - ZM-Import: HTML-Quelltext der Hilfeseite „Import von Meldelisten zur Zusammenfassenden Meldung“ geladen; Kopfzeilen und
 *   Spaltenbezeichnungen aus dem Beispiel (Element `pre`) nach Entfernen der HTML-Auszeichnung übernommen.
 * - Gesetzestexte von gesetze-im-internet.de geladen und die verwendeten Werte am Wortlaut geprüft.
 */

export const FORM_SOURCES = {
  ANLAGE_EUER_2026: {
    title: "Anlage EÜR 2026 (Vordrucke und Anleitungen, Anlage AVEÜR)",
    issuer: "Bundesministerium der Finanzen",
    reference: "IV C 6 - S 2142/00024/010/001",
    date: "2026-09-01",
    url: "https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Einkommensteuer/2026-09-01-anlage-EUER-2026.pdf?__blob=publicationFile",
    sha256: "03d3033acc5c5a126729e58743128596ae39193759c55b207872da9432b83a8f",
    formVersion: "August 2026",
    guideVersion: "2.5.1.1",
    retrieved: "2026-11-30",
  },
  USTVA_2026: {
    title: "Muster der Vordrucke im Umsatzsteuer-Voranmeldungs- und -Vorauszahlungsverfahren 2026 (USt 1 A, USt 1 H, USt 1 E, USt 5 E)",
    issuer: "Bundesministerium der Finanzen",
    reference: "III C 3 - S 7344/00039/007/036",
    date: "2025-12-29",
    url: "https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/2025-12-29-vordruckmuster-USt-voranmeldung-2026.pdf?__blob=publicationFile",
    sha256: "82e7d63a0faec542bb184acb438eaf4ce90a2d7db067bb47f92ae13b4b17613d",
    formVersion: "Dezember 2025",
    guideVersion: null,
    retrieved: "2026-11-30",
  },
  USTVA_2027: {
    title: "Muster der Vordrucke im Umsatzsteuer-Voranmeldungs- und -Vorauszahlungsverfahren 2027 (USt 1 A, USt 1 H, USt 1 E, USt 5 E)",
    issuer: "Bundesministerium der Finanzen",
    /** Wiedergabe bei DATEV; andere Wiedergaben nennen III C 3 - S 7344/00040/009/031. Am Original zu klären. */
    reference: "III C 3 - S 7344/00039/008/033",
    /** Datum des Schreibens; veröffentlicht am 22.12.2026. */
    date: "2026-12-18",
    url: "https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/2026-12-22-vordruckmuster-USt-voranmeldung-2027.pdf?__blob=publicationFile",
    /** null: PDF nicht abrufbar; Inhalt des Schreibens nach der Wiedergabe unter readVia gelesen. */
    sha256: null,
    readVia: "https://www.datev.de/web/de/berufsgruppenuebergreifend/nachrichten/ndsr/steuern/Muster-Vordrucke-Umsatzsteuer-Voranmeldungs-und-Vorauszahlungsverfahren-2027",
    formVersion: null,
    guideVersion: null,
    retrieved: "2026-12-30",
  },
  USTVA_GUIDE_2027: {
    title: "Mein ELSTER Hilfe: Anleitung zur UStVA (Umsatzsteuer-Voranmeldung) 2027",
    issuer: "ELSTER",
    reference: null,
    date: null,
    url: "https://www.elster.de/eportal/helpGlobal?themaGlobal=help_ustva_2027",
    sha256: null,
    formVersion: null,
    guideVersion: null,
    retrieved: "2026-12-30",
  },
  ZM_IMPORT_HELP: {
    title: "Mein ELSTER Hilfe: Import von Meldelisten zur Zusammenfassenden Meldung",
    issuer: "Bundeszentralamt für Steuern / ELSTER",
    reference: "CSV-Version 3.0, Excel-Version 3.2.1",
    date: null,
    url: "https://www.elster.de/eportal/helpGlobal?themaGlobal=zmdo_import_eop",
    /** Prüfsumme des geladenen HTML-Quelltexts (dynamische Seite, nur zur Nachvollziehbarkeit des Abrufs). */
    sha256: "f3462da7e1008cb45796517c7ad39c0ef33767020d771f30977b78a5be449b86",
    formVersion: null,
    guideVersion: null,
    retrieved: "2026-11-30",
  },
  CSV_IMPORT_HELP: {
    title: "Mein ELSTER Hilfe: Allgemeine Anleitung zur Erstellung von CSV-Dateien für die Importfunktion",
    issuer: "ELSTER",
    reference: null,
    date: null,
    url: "https://www.elster.de/eportal/helpGlobal?themaGlobal=allgemeine_csv-anleitung",
    sha256: "e75c6ff7c998b0f1b00dc2d66f2568cb6d04589c84fd0a8e9632f7f688ad821d",
    formVersion: null,
    guideVersion: null,
    retrieved: "2026-11-30",
  },
} as const;

export type FormSourceId = keyof typeof FORM_SOURCES;

/**
 * Gesetzesstellen, deren Werte die Auswertungen verwenden (Wortlaut geprüft auf gesetze-im-internet.de, 2026-11-30).
 * sha256 = Prüfsumme der geladenen HTML-Seite (dynamische Seite, nur zur Nachvollziehbarkeit des Abrufs).
 */
export const LAW_SOURCES = [
  { ref: "§ 6 Abs. 2 Satz 1 EStG", retrieved: "2026-11-30", sha256: "7888cea55ee179f051c84a3dd9cee5d48871e33b3789d28e0fa18a509e40e40f", url: "https://www.gesetze-im-internet.de/estg/__6.html", content: "Sofortabzug, wenn AK/HK vermindert um Vorsteuer 800 Euro nicht übersteigen" },
  { ref: "§ 6 Abs. 2a EStG", retrieved: "2026-11-30", sha256: "7888cea55ee179f051c84a3dd9cee5d48871e33b3789d28e0fa18a509e40e40f", url: "https://www.gesetze-im-internet.de/estg/__6.html", content: "Sammelposten über 250 Euro bis 1 000 Euro, Auflösung mit je einem Fünftel im Jahr der Bildung und den vier folgenden Jahren; Ausscheiden mindert den Sammelposten nicht" },
  { ref: "§ 7 Abs. 1 Satz 4 EStG", retrieved: "2026-11-30", sha256: "6a9a7530293debb0ba9a1cdff44c86ea1c50bd1115b6850a0ed29edf23a352f4", url: "https://www.gesetze-im-internet.de/estg/__7.html", content: "Im Anschaffungsjahr Minderung um ein Zwölftel je vollem Monat vor dem Anschaffungsmonat" },
  { ref: "§ 11 EStG", retrieved: "2026-11-30", sha256: "fa07a7805b96905289274c0181192e53bff996059b6ac1e854afdcdb33653e02", url: "https://www.gesetze-im-internet.de/estg/__11.html", content: "Regelmäßig wiederkehrende Einnahmen/Ausgaben kurze Zeit vor Beginn oder nach Ende des Kalenderjahres" },
  { ref: "§ 13 Abs. 1 Nr. 2 UStG", retrieved: "2026-11-30", sha256: "651a989b51b160c85addf12be5cceabf2e668b8f945fcdd6aca64e5baa867967", url: "https://www.gesetze-im-internet.de/ustg_1980/__13.html", content: "Steuer für Leistungen nach § 3 Abs. 1b und 9a entsteht mit Ablauf des Voranmeldungszeitraums der Ausführung" },
  { ref: "§ 18a UStG", retrieved: "2026-11-30", sha256: "5b0ab5f4cf793821558e35fbef4767fea35fc55d463a4688a46839f878d23dfe", url: "https://www.gesetze-im-internet.de/ustg_1980/__18a.html", content: "ZM bis zum 25. Tag nach Ablauf des Meldezeitraums; vierteljährlich bis 50 000 Euro Warenlieferungen je Quartal; Inhalt nach Abs. 7" },
  { ref: "§ 47 Abs. 1 UStDV", retrieved: "2026-11-30", sha256: "b78a891ebb4a5a546bf3e216ef179b36169fda42702f147dcdb0c107fcc70d9c", url: "https://www.gesetze-im-internet.de/ustdv_1980/__47.html", content: "Sondervorauszahlung = ein Elftel der Summe der Vorauszahlungen des Vorjahres" },
] as const;

/**
 * Rundung auf volle Euro (Bemessungsgrundlagen der USt-VA, Beträge der ZM). Die Anleitung zur USt-Voranmeldung 2026 verlangt nur
 * „Beträge in vollen Euro“ bzw. „in vollen Euro (ohne Centbeträge)“ (USt 1 E, PDF-Seiten 8 und 9); die ZM-Importhilfe nur
 * „eine ganze Zahl“. Eine amtliche Aussage zur Rundungsrichtung wurde nicht gefunden (USt 1 E, USt 5 E, Anlage-EÜR-Anleitung,
 * ZM-Importhilfe, ELSTER-Hilfe zur ZM durchsucht). Bis dahin: Cent abschneiden und als ungeprüft kennzeichnen.
 */
export const ROUNDING = {
  vatBase: "TRUNCATE",
  zm: "TRUNCATE",
  verified: false,
  note: "Rundungsrichtung amtlich nicht belegt; Vordruck nennt nur volle Euro ohne Centbeträge",
} as const;

/**
 * Format der ZM-CSV laut Importhilfe (CSV-Version 3.0 / Excel-Version 3.2.1). Kopfzeilen byte-genau aus dem Beispiel der
 * Hilfeseite. Trennzeichen Komma oder Semikolon (dateiweit eines), UTF-8, keine leeren Zeilen, höchstens 1.500 Datenzeilen,
 * Betrag ganze Zahl mit höchstens 11 Ziffern (mit Minus 12), Art der Leistung L, S oder D.
 * Zeilenende: die Hilfe schreibt keines vor; das Beispiel verwendet LF (lineEndingVerified = false).
 */
export const ZM_CSV = {
  versionLines: ["#v3.0", "#ve3.2.1"],
  header: "Umsatzsteuer-Identifikationsnummer (USt-IdNr.),Summe (Euro),Art der Leistung",
  delimiter: ",",
  encoding: "UTF-8",
  lineEnding: "\n",
  lineEndingVerified: false,
  maxLines: 1500,
  amountMaxDigits: 11,
  kinds: { DELIVERY: "L", SERVICE: "S", TRIANGULAR: "D" },
  verified: true,
} as const;

/**
 * Offene Punkte des Kontenrahmens, die erst eine weitere Quelle klärt. SKR04 Entnahme Waren 7 %: im Open-Source-Datensatz l10n_de, Release 17.0
 * (account.account-de_skr04.csv, abgerufen 2026-11-30) tragen 4610 und 4616 dieselbe Bezeichnung „Entnahme durch den
 * Unternehmer für Zwecke außerhalb des Unternehmens (Waren) 7 % USt“ — nicht entscheidbar, daher ohne Kontonummer.
 */
export const CHART_OPEN_POINTS = {
  SKR04_WITHDRAWAL_GOODS_7: {
    number: null,
    candidates: [4610, 4616],
    verified: false,
    note: "4610 und 4616 im Datensatz gleich benannt; ohne Kontonummer bis zur Klärung",
  },
} as const;
