/**
 * Erfundene CSV-Kontoauszuege je Bank. Spaltenkoepfe wie in den Exporten der Banken, Inhalte frei erfunden
 * (Beispiel-IBANs aus der oeffentlichen Dokumentation bzw. mit berechneter Pruefsumme).
 */
export const OWN = "DE02120300000000202051";
export const OTHER = "DE89370400440532013000";
export const SHOP = "DE75512108001245126199";

/** Je Format dieselben beiden Umsaetze: Eingang 119,00 von Muster GmbH (Rechnung RE-1001), Ausgang 1.234,56 an Beispiel AG. */
export interface CsvSample {
  bank: string;
  text: string;
  encoding: "utf-8" | "windows-1252";
  /** Die Datei nennt das eigene Konto. */
  own: boolean;
}

export const lines = (...l: string[]): string => l.join("\r\n") + "\r\n";

const IN = "Rechnung RE-1001";
const OUT = "Büromöbel 4711";

export const SAMPLES: Record<string, CsvSample> = {
  sparkasseCamt: {
    bank: "sparkasse-camt",
    encoding: "windows-1252",
    own: true,
    text: lines(
      '"Auftragskonto";"Buchungstag";"Valutadatum";"Buchungstext";"Verwendungszweck";"Glaeubiger ID";"Mandatsreferenz";"Kundenreferenz (End-to-End)";"Sammlerreferenz";"Lastschrift Ursprungsbetrag";"Auslagenersatz Ruecklastschrift";"Beguenstigter/Zahlungspflichtiger";"Kontonummer/IBAN";"BIC (SWIFT-Code)";"Betrag";"Waehrung";"Info"',
      `"${OWN}";"06.05.31";"06.05.31";"UEBERWEISUNG";"morgen";"";"";"";"";"";"";"Beispiel AG";"${SHOP}";"";"-5,00";"EUR";"Umsatz vorgemerkt"`,
      `"${OWN}";"05.05.31";"05.05.31";"GUTSCHR. UEBERWEISUNG";"${IN}";"";"";"E2E-1";"";"";"";"Muster GmbH";"${OTHER}";"COBADEFFXXX";"119,00";"EUR";"Umsatz gebucht"`,
      `"${OWN}";"04.05.31";"05.05.31";"ONLINE-UEBERWEISUNG";"${OUT}";"";"";"NOTPROVIDED";"";"";"";"Beispiel AG";"${SHOP}";"";"-1.234,56";"EUR";"Umsatz gebucht"`,
    ),
  },
  sparkasseMt940: {
    bank: "sparkasse-mt940",
    encoding: "windows-1252",
    own: false,
    text: lines(
      '"Auftragskonto";"Buchungstag";"Valutadatum";"Buchungstext";"Verwendungszweck";"Beguenstigter/Zahlungspflichtiger";"Kontonummer";"BLZ";"Betrag";"Waehrung";"Info"',
      `"202051";"05.05.31";"05.05.31";"GUTSCHR. UEBERWEISUNG";"EREF+E2E-1 SVWZ+${IN}";"Muster GmbH";"${OTHER}";"COBADEFFXXX";"119,00";"EUR";"Umsatz gebucht"`,
      `"202051";"04.05.31";"05.05.31";"ONLINE-UEBERWEISUNG";"${OUT}";"Beispiel AG";"${SHOP}";"";"-1.234,56";"EUR";"Umsatz gebucht"`,
    ),
  },
  volksbankAlt: {
    bank: "volksbank",
    encoding: "windows-1252",
    own: false,
    text: lines(
      '"Volksbank Musterstadt eG"',
      "",
      '"Umsatzanzeige"',
      "",
      '"BLZ:";"12030000";;"Datum:";"06.05.2031"',
      '"Konto:";"202051";;"Uhrzeit:";"10:00:00"',
      "",
      '"Kontoinhaber:";"Test GmbH"',
      "",
      '"Buchungstag";"Valuta";"Auftraggeber/Zahlungsempfänger";"Empfänger/Zahlungspflichtiger";"Konto-Nr.";"IBAN";"BLZ";"BIC";"Vorgang/Verwendungszweck";"Kundenreferenz";"Währung";"Umsatz";" "',
      `"05.05.2031";"05.05.2031";"Test GmbH";"Muster GmbH";;"${OTHER}";;"COBADEFFXXX";"${IN}";;"EUR";"119,00";"H"`,
      `"04.05.2031";"05.05.2031";"Test GmbH";"Beispiel AG";;"${SHOP}";;"";"${OUT}";;"EUR";"1.234,56";"S"`,
      "",
      '"01.05.2031";;;;;;;;;"Anfangssaldo";"EUR";"5.000,00";"H"',
      '"06.05.2031";;;;;;;;;"Endsaldo";"EUR";"3.884,44";"H"',
    ),
  },
  volksbankMitte: {
    bank: "volksbank",
    encoding: "utf-8",
    own: false,
    text: lines(
      "Buchungstag;Valuta;Textschlüssel;Primanota;Zahlungsempfänger;ZahlungsempfängerKto;ZahlungsempfängerIBAN;ZahlungsempfängerBLZ;ZahlungsempfängerBIC;Vorgang/Verwendungszweck;Kundenreferenz;Währung;Umsatz;Soll/Haben",
      `05.05.2031;05.05.2031;51 Überweisungsgutschr.;931;Muster GmbH;;${OTHER};;COBADEFFXXX;${IN};;EUR;119,00;H`,
      `04.05.2031;05.05.2031;20 Euro-Überweisung;931;Beispiel AG;;${SHOP};;;${OUT};;EUR;1.234,56;S`,
    ),
  },
  volksbankNeu: {
    bank: "volksbank",
    encoding: "utf-8",
    own: true,
    text: lines(
      "Bezeichnung Auftragskonto;IBAN Auftragskonto;BIC Auftragskonto;Bankname Auftragskonto;Buchungstag;Valutadatum;Name Zahlungsbeteiligter;IBAN Zahlungsbeteiligter;BIC (SWIFT-Code) Zahlungsbeteiligter;Buchungstext;Verwendungszweck;Betrag;Waehrung;Saldo nach Buchung;Bemerkung;Gekennzeichneter Umsatz;Glaeubiger ID;Mandatsreferenz",
      `Girokonto;${OWN};GENODEF1XXX;Volksbank Musterstadt;05.05.2031;05.05.2031;Muster GmbH;${OTHER};COBADEFFXXX;Überweisungsgutschr.;${IN};119,00;EUR;3.884,44;;;;`,
      `Girokonto;${OWN};GENODEF1XXX;Volksbank Musterstadt;04.05.2031;05.05.2031;Beispiel AG;${SHOP};;Euro-Überweisung;${OUT};-1.234,56;EUR;3.765,44;;;;`,
    ),
  },
  dkb: {
    bank: "dkb",
    encoding: "utf-8",
    own: true,
    text:
      "\ufeff" +
      lines(
        `"Girokonto";"${OWN}"`,
        '"Zeitraum:";"01.05.2031 - 06.05.2031"',
        '"Kontostand vom 06.05.2031:";"3.884,44 €"',
        '""',
        '"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"',
        `"";"";"Vorgemerkt";"Test GmbH";"Beispiel AG";"morgen";"Ausgang";"${SHOP}";"-5,00";"";"";""`,
        `"05.05.31";"05.05.31";"Gebucht";"Muster GmbH";"Test GmbH";"${IN}";"Eingang";"${OTHER}";"119,00";"";"";"E2E-1"`,
        `"04.05.31";"05.05.31";"Gebucht";"Test GmbH";"Beispiel AG";"${OUT}";"Ausgang";"${SHOP}";"-1.234,56";"";"";""`,
      ),
  },
  dkbAlt: {
    bank: "dkb",
    encoding: "windows-1252",
    own: true,
    text: lines(
      `"Kontonummer:";"${OWN} / Girokonto";`,
      "",
      '"Von:";"01.05.2031";',
      '"Bis:";"06.05.2031";',
      '"Kontostand vom 06.05.2031:";"3.884,44 EUR";',
      "",
      '"Buchungstag";"Wertstellung";"Buchungstext";"Auftraggeber / Begünstigter";"Verwendungszweck";"Kontonummer";"BLZ";"Betrag (EUR)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz";',
      `"05.05.2031";"05.05.2031";"Gutschrift";"Muster GmbH";"${IN}";"${OTHER}";"COBADEFFXXX";"119,00";"";"";"";`,
      `"04.05.2031";"05.05.2031";"Überweisung";"Beispiel AG";"${OUT}";"${SHOP}";"";"-1.234,56";"";"";"";`,
    ),
  },
  ing: {
    bank: "ing",
    encoding: "windows-1252",
    own: true,
    text: lines(
      "Umsatzanzeige;Datei erstellt am: 06.05.2031 10:00",
      "",
      "IBAN;DE02 1203 0000 0000 2020 51",
      "Kontoname;Girokonto",
      "Bank;ING",
      "Kunde;Test GmbH",
      "Zeitraum;01.05.2031 - 06.05.2031",
      "Saldo;3.884,44;EUR",
      "",
      "In der CSV-Datei finden Sie alle bereits gebuchten Umsätze. Die vorgemerkten Umsätze werden nicht aufgenommen, auch wenn sie in Ihrem Internetbanking angezeigt werden.",
      "",
      "Buchung;Wertstellungsdatum;Auftraggeber/Empfänger;Buchungstext;Verwendungszweck;Saldo;Währung;Betrag;Währung",
      `05.05.2031;05.05.2031;Muster GmbH;Gutschrift;${IN};3.884,44;EUR;119,00;EUR`,
      `04.05.2031;05.05.2031;Beispiel AG;Überweisung;${OUT};3.765,44;EUR;-1.234,56;EUR`,
    ),
  },
  commerzbank: {
    bank: "commerzbank",
    encoding: "utf-8",
    own: true,
    text:
      "\ufeff" +
      lines(
        "Buchungstag;Wertstellung;Umsatzart;Buchungstext;Betrag;Währung;Auftraggeberkonto;Bankleitzahl Auftraggeberkonto;IBAN Auftraggeberkonto;Kategorie",
        `05.05.2031;05.05.2031;Gutschrift;Muster GmbH ${IN} End-to-End-Ref.: E2E-1;119,00;EUR;202051;12030000;${OWN};Umsatz`,
        `04.05.2031;05.05.2031;Überweisung;Beispiel AG ${OUT};-1234,56;EUR;202051;12030000;${OWN};Büro`,
      ),
  },
  deutscheBank: {
    bank: "deutsche-bank",
    encoding: "windows-1252",
    own: false,
    text: lines(
      "Umsätze Girokonto (00);;;Kundennummer: 000 0000000",
      "01.05.2031 - 06.05.2031",
      "Letzter Kontostand;;;;5.000,00;EUR",
      "Vorgemerkte und noch nicht gebuchte Umsätze sind nicht Bestandteil dieser Übersicht.",
      "Buchungstag;Wert;Umsatzart;Begünstigter / Auftraggeber;Verwendungszweck;IBAN;BIC;Kundenreferenz;Mandatsreferenz ;Gläubiger ID;Fremde Gebühren;Betrag;Abweichender Empfänger;Anzahl der Aufträge;Anzahl der Schecks;Soll;Haben;Währung",
      `05.05.2031;05.05.2031;SEPA-Gutschrift;Muster GmbH;${IN};${OTHER};COBADEFFXXX;;;;;;;;;;119,00;EUR`,
      `04.05.2031;05.05.2031;SEPA-Überweisung;Beispiel AG;${OUT};${SHOP};;;;;;;;;;-1.234,56;;EUR`,
      "Kontostand;06.05.2031;;;3.884,44;EUR",
    ),
  },
  n26: {
    bank: "n26",
    encoding: "utf-8",
    own: false,
    text: lines(
      '"Booking Date","Value Date","Partner Name","Partner Iban",Type,"Payment Reference","Account Name","Amount (EUR)","Original Amount","Original Currency","Exchange Rate"',
      `2031-05-05,2031-05-05,"Muster GmbH",${OTHER},"Credit Transfer","${IN}",Hauptkonto,119.0,,,`,
      `2031-05-04,2031-05-05,"Beispiel AG",${SHOP},"Debit Transfer","${OUT}",Hauptkonto,-1234.56,1300.00,USD,0.94966`,
    ),
  },
  n26Alt: {
    bank: "n26",
    encoding: "utf-8",
    own: false,
    text: lines(
      '"Datum","Empfänger","Kontonummer","Transaktionstyp","Verwendungszweck","Kategorie","Betrag (EUR)","Betrag (Fremdwährung)","Fremdwährung","Wechselkurs"',
      `"2031-05-05","Muster GmbH","${OTHER}","Einkommen","${IN}","","119.0","","",""`,
      `"2031-05-04","Beispiel AG","${SHOP}","Überweisung","${OUT}","","-1234.56","","",""`,
    ),
  },
  qonto: {
    bank: "qonto",
    encoding: "utf-8",
    own: false,
    text: lines(
      "Status;Transaction ID;Operation date (UTC);Operation date (local);Settlement date (UTC);Settlement date (local);Counterparty name;Payment method;Initiator;Category;Reference;Note;Total amount (incl. VAT);Currency;Total amount (incl. VAT) (local);Currency (local);Total VAT amount;Attachment",
      "processing;tx-3;06-05-2031 08:00:00;06-05-2031 10:00:00;;;Beispiel AG;Card;Max Muster;;morgen;;-5,00;EUR;-5,00;EUR;;",
      `settled;tx-1;05-05-2031 08:00:00;05-05-2031 10:00:00;05-05-2031 08:00:00;05-05-2031 10:00:00;Muster GmbH;Transfer;;;${IN};;119,00;EUR;119,00;EUR;;`,
      `settled;tx-2;04-05-2031 08:00:00;04-05-2031 10:00:00;04-05-2031 08:00:00;04-05-2031 10:00:00;Beispiel AG;Transfer;;;${OUT};;-1234,56;EUR;-1234,56;EUR;;`,
    ),
  },
  moneymoney: {
    bank: "moneymoney",
    encoding: "utf-8",
    own: false,
    text: lines(
      "Datum;Wertstellung;Kategorie;Name;Verwendungszweck;Konto;Bank;Betrag;Währung",
      `05.05.31;05.05.31;Umsatz;Muster GmbH;"${IN}";${OTHER};COBADEFFXXX;119,00;EUR`,
      `04.05.31;05.05.31;Büro;Beispiel AG;"${OUT}";${SHOP};;-1.234,56;EUR`,
    ),
  },
};

export const PAYPAL_HEADER =
  '"Datum","Uhrzeit","Zeitzone","Name","Typ","Status","Währung","Brutto","Gebühr","Netto","Transaktionscode","Zugehöriger Transaktionscode","Rechnungsnummer","Betreff","Guthaben","Auswirkung auf Guthaben"';

export function encodeCsv(text: string, encoding: "utf-8" | "windows-1252" = "utf-8"): Uint8Array {
  if (encoding === "utf-8") return new TextEncoder().encode(text);
  return Uint8Array.from([...text].map((c) => (c === "€" ? 0x80 : c.charCodeAt(0))));
}
