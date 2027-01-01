/** LIESMICH.txt im Pruefpaket: einfaches Deutsch fuer Inhaber und Pruefer, mit dem tatsaechlichen Inhalt dieses Pakets. */
import type { ReconcileSummary } from "./reconcile";
import type { TableDef } from "./tables/define";

export interface ReadmeInput {
  company: string;
  from: string;
  to: string;
  createdAt: string;
  invoices: number;
  tables: readonly { def: TableDef; rows: number }[];
  empty: readonly TableDef[];
  folders: readonly { name: string; files: number }[];
  withJournal: boolean;
  chainValid: boolean;
  reconcile: ReconcileSummary;
  procedureDocs: number;
}

const FOLDERS: Record<string, string> = {
  belege: "Ausgangsrechnungen als PDF und als XRechnung (XML), Name = Rechnungsnummer",
  eingang: "Eingangsbelege im Original, bei Hybrid-Rechnungen daneben die ausgelesene XML",
  einnahmen: "Originale zu Einnahmen ohne eigene Rechnung, Name = einnahme_id",
  kontoauszuege: "Kontoauszüge im Original, Name = SHA-256 des Inhalts",
  mahnungen: "Mahnungen und Zahlungserinnerungen als PDF, Name = Mahnnummer",
  anhaenge: "Anhänge zu Belegen, Name = SHA-256 des Inhalts, Liste in anhaenge.csv",
  zahlungsauftraege: "Dateien mit Sammelüberweisungen für die Bank",
  verfahrensdokumentation: "Freigegebene Fassungen der Verfahrensdokumentation",
};

export function buildReadme(i: ReadmeInput): string {
  const n = (x: number) => String(x);
  const width = Math.max(...i.tables.map((t) => t.def.file.length)) + 2;
  return [
    "DATEN FÜR DIE PRÜFUNG",
    "Datenüberlassung nach § 147 Abs. 6 Abgabenordnung (Zugriffsart Z3)",
    "",
    `Firma:      ${i.company}`,
    `Zeitraum:   ${i.from} bis ${i.to}`,
    `Erstellt:   ${i.createdAt} UTC`,
    `Rechnungen: ${n(i.invoices)}`,
    "",
    "",
    "1. SO WIRD DAS PAKET EINGELESEN",
    "",
    "Für die Prüfsoftware IDEA: das Paket entpacken, in IDEA den Import nach Beschreibungsstandard wählen und die Datei",
    "index.xml öffnen. Sie beschreibt alle Tabellen und verknüpft sie miteinander.",
    "Die amtliche GDPdU-DTD (Version 01.09.2004) liegt als gdpdu-01-09-2004.dtd bei.",
    "",
    "Aufbau der CSV-Dateien: Zeichensatz UTF-8, Trennzeichen Semikolon, Textzeichen Anführungszeichen, Datensätze enden mit",
    "CR+LF, die erste Zeile nennt die Spalten. Dezimalzeichen ist das Komma, Tausenderzeichen gibt es nicht. Datumsspalten",
    "haben die Form TT.MM.JJJJ.",
    "",
    "Die CSV-Dateien bitte nicht in einer Tabellenkalkulation mit Formelauswertung öffnen: Texte sind unverändert übernommen,",
    "auch wenn sie mit einem Gleichheitszeichen beginnen. Nur Zeilenumbrüche im Text sind vereinheitlicht.",
    "",
    "Tage (Beleg-, Liefer-, Fälligkeits-, Zahlungs- und Buchungsdatum) sind deutsche Kalendertage. Zeitpunkte mit Uhrzeit",
    "stehen in UTC, also im Winter eine und im Sommer zwei Stunden vor deutscher Zeit.",
    "",
    "",
    "2. IST DAS PAKET VOLLSTÄNDIG?",
    "",
    "pruefsummen.csv    nennt jede Datei mit Zahl der Datensätze, Größe und SHA-256.",
    "kontrollsummen.csv nennt die Summe jeder Betragsspalte.",
    "abstimmung.csv     vergleicht Rechnungen und Zahlungen mit dem Journal und benennt jede Abweichung.",
    `                   In diesem Paket: ${i.reconcile.open === 0 ? "nichts zu prüfen" : `${n(i.reconcile.open)} Zeilen mit PRUEFEN`}, ${n(i.reconcile.explained)} erklärte Abweichungen.`,
    `kettenpruefung.txt prüft das Änderungsprotokoll auf nachträgliche Änderungen. Ergebnis: ${i.chainValid ? "in Ordnung" : "UNTERBROCHEN"}.`,
    "",
    "",
    "3. TABELLEN IN DIESEM PAKET",
    "",
    ...i.tables.map((t) => `${t.def.file.padEnd(width)}${n(t.rows)} ${t.rows === 1 ? "Datensatz" : "Datensätze"}`),
    "",
    ...(i.empty.length > 0
      ? ["Zu diesen Tabellen gibt es im Zeitraum keine Daten, sie liegen deshalb nicht bei:", ...wrap(i.empty.map((t) => t.file).join(", ")), ""]
      : []),
    ...(i.withJournal ? [] : ["In diesem Programm wird keine Buchführung geführt. Journal, Konten, Bank und Anlagen liegen deshalb nicht bei.", ""]),
    "Was jede Tabelle enthält, steht in index.xml bei der Tabelle (Description).",
    "",
    "",
    "4. ORDNER MIT ORIGINALEN",
    "",
    ...(i.folders.length > 0 ? i.folders.map((f) => `${`${f.name}/`.padEnd(26)}${n(f.files)} ${f.files === 1 ? "Datei" : "Dateien"}: ${FOLDERS[f.name] ?? ""}`) : ["Keine."]),
    ...(i.procedureDocs === 0 ? ["", "Eine freigegebene Verfahrensdokumentation liegt nicht bei."] : []),
    "",
    "belege/<nr>.xml ist immer die archivierte XRechnung (UBL), auch bei ZUGFeRD-Belegen. Deren XML (CII) steckt im PDF, ihr",
    "SHA-256 steht in archiv.csv.",
    "",
    "",
    "5. SO HÄNGEN DIE DATEN ZUSAMMEN",
    "",
    "Rechnung       rechnungen.csv, positionen.csv, zahlungen.csv und mahnungen.csv tragen in der Spalte beleg die Rechnungsnummer.",
    ...(i.withJournal
      ? [
          "Buchung        Eine Buchung hat Jahr und laufende Nummer (Spalte buchung: Jahr-Nummer). Je Buchung ist Soll gleich Haben.",
          "Beleg          belegnummer in journal.csv ist die Nummer des Ursprungsbelegs, belegdatei die Datei dazu in diesem Paket.",
          "Vorgang        geschaeftsvorfall ist bei Rechnung, Zahlung und Storno desselben Vorgangs gleich.",
          "Festschreibung Eine Buchung ist ab der Erfassung unveränderlich. Korrigiert wird nur mit einer Stornobuchung.",
          "Steuer         steuerschluessel.csv erklärt die Steuerschlüssel, kontenblaetter.csv und summen_salden.csv die Konten.",
          "Meldungen      steuermeldungen.csv enthält die Werte, die als übermittelt markiert wurden, samt SHA-256.",
        ]
      : []),
    "Benutzer       benutzer.csv löst die Kennungen in Spalten wie erfasst_von, akteur und actor auf.",
    "Änderungen     aenderungsprotokoll.csv nennt jede Änderung mit Zeitpunkt und Benutzer.",
    "",
    "Stammdaten und Einstellungen stehen im aktuellen Stand. Wie Name und Anschrift am Beleg standen, nennt kunden.csv.",
    "",
    "",
    "6. WAS NICHT BEILIEGT",
    "",
    "Interne Notizen, Kennwörter, Zugangsdaten zu Bank, Mail und Anbietern, persönliche Aufgaben, Planungen und Gestaltung der",
    "Belege. Sie sind nicht steuerlich bedeutsam. Steht im Änderungsprotokoll eine interne Notiz, ist ihr Text ersetzt und die",
    "Spalte diff_gekuerzt zeigt ja.",
    "Entwürfe ohne Nummer liegen nicht bei.",
    "",
  ].join("\r\n");
}

function wrap(text: string, width = 118): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line !== "" && line.length + word.length + 1 > width) {
      out.push(line);
      line = word;
    } else line = line === "" ? word : `${line} ${word}`;
  }
  if (line !== "") out.push(line);
  return out;
}
