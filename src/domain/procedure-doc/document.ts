/**
 * Inhalt der Verfahrensdokumentation: aus Fakten (facts.ts), Antworten (Fragebogen) und dem Datenmodell wird ein gegliedertes
 * Dokument. Rein, ohne Datenbank und ohne Format.
 *
 * Gliederung nach GoBD Rz. 153: allgemeine Beschreibung, Anwenderdokumentation, technische Systemdokumentation,
 * Betriebsdokumentation; dazu das interne Kontrollsystem (Rz. 100 bis 102) und das Erfassen von Papier (Rz. 136 bis 141).
 * Orientiert an den Themen des AWV-Praxisleitfadens und der Muster-Verfahrensdokumentationen von AWV sowie BStBK/DStV,
 * in eigenen Worten.
 */
import { OPEN_TEXT, type DocBlock, type DocChapter, type DocSection, type ProcedureDoc } from "@/lib/procedure-doc/doc-types";
import { answerText, openQuestions, type Answers } from "@/lib/procedure-doc/questions";
import type { ProcedureFacts, SystemFact } from "@/lib/procedure-doc/types";
import { TAX_CODE_LIST } from "@/domain/accounting/tax-code/codes";
import { TAX_CODE_LABEL } from "@/domain/accounting/tax-code/labels";
import type { TableInfo } from "./tables";

const MANUAL_URL = "https://github.com/c-sakel/open-invoice-germany/blob/main/docs/ANLEITUNG.md";
const SOURCE_URL = "https://github.com/c-sakel/open-invoice-germany";

export interface VersionLine {
  version: number;
  validFrom: string;
  validUntil: string | null;
  approvedBy: string;
  reason: string;
}

export interface DocumentInput {
  facts: ProcedureFacts;
  answers: Answers;
  tables: readonly TableInfo[];
  /** Programmversionen, soweit bekannt. */
  programs: readonly { version: string; since: string }[];
  /** Fruehere Fassungen, aelteste zuerst. */
  earlier: readonly VersionLine[];
  changes: readonly string[];
  /** Fehlt beim Entwurf. */
  approval?: { version: number; validFrom: string; approvedAt: string; approvedBy: string; reason: string };
  today: string;
}

const p = (text: string): DocBlock => ({ t: "p", text });
const note = (text: string): DocBlock => ({ t: "note", text });
const ul = (...items: (string | null | false)[]): DocBlock => ({ t: "list", items: items.filter((x): x is string => typeof x === "string") });
const kv = (...rows: (readonly [string, string] | null)[]): DocBlock => ({ t: "kv", rows: rows.filter((x): x is readonly [string, string] => x !== null) });
const table = (columns: readonly (readonly [string, number])[], rows: readonly (readonly string[])[]): DocBlock => ({ t: "table", columns: columns.map(([header, weight]) => ({ header, weight })), rows });

const usedText = (s: SystemFact): string => (s.used ? `wird genutzt${s.detail ? `: ${s.detail}` : ""}` : "wird nicht genutzt");

export function buildDocument(input: DocumentInput): ProcedureDoc {
  const { facts: f, answers: a, approval } = input;
  const ans = (key: string): string => answerText(key, a) ?? OPEN_TEXT;
  const is = (key: string, ...v: string[]): boolean => typeof a[key] === "string" && v.includes(a[key]);
  const has = (key: string, v: string): boolean => Array.isArray(a[key]) && a[key].includes(v);
  const used = (key: string): boolean => f.systems.some((s) => s.key === key && s.used);
  const auto = (key: string): boolean => f.automations.some((s) => s.key === key && s.used);
  const own = (key: string): DocSection[] => {
    const text = answerText(key, a);
    return text ? [{ no: "", title: "Ergänzungen des Betriebs", blocks: text.split(/\n{2,}/).map((x) => p(x.trim())) }] : [];
  };
  const number = (no: string, sections: Omit<DocSection, "no">[], extra: DocSection[] = []): DocSection[] => [...sections.map((s, i) => ({ ...s, no: `${no}.${i + 1}` })), ...extra];
  const open = openQuestions(a);
  const acc = f.accounting;
  const scans = is("scan", "ALL", "SOME");
  const destroys = is("destroy", "YES", "PART");

  // ── Vorspann ──
  const front: DocSection[] = [
    {
      no: "",
      title: "Wozu dieses Dokument dient",
      blocks: [
        p(`Es beschreibt, wie ${f.company.name} steuerlich wichtige Belege annimmt, verarbeitet, bucht, aufbewahrt und wiederfindet. Ein sachkundiger Dritter, zum Beispiel ein Betriebsprüfer, soll den Weg jedes Vorgangs in angemessener Zeit nachvollziehen können (GoBD Rz. 151 bis 155).`),
        p("Beschrieben ist der gelebte Ablauf. Der Betrieb muss sich daran halten. Ändert sich etwas, wird eine neue Fassung erstellt; frühere Fassungen bleiben erhalten."),
        note("Dieses Dokument ersetzt keine steuerliche Beratung. Die Angaben zu Programm und Einstellungen stammen aus dem Programm selbst, alle übrigen Angaben vom Betrieb."),
      ],
    },
    {
      no: "",
      title: "Offene Angaben",
      blocks: open.length === 0 ? [p("Alle Fragen wurden beantwortet.")] : [p(`${open.length === 1 ? "Eine Angabe ist" : `${open.length} Angaben sind`} noch offen:`), { t: "list", items: open.map((x) => `${x.step.title}: ${x.question.label}`) }],
    },
    ...(input.changes.length > 0 || input.earlier.length > 0
      ? [{ no: "", title: "Änderungen gegenüber der vorigen Fassung", blocks: input.changes.length > 0 ? [{ t: "list", items: input.changes } as DocBlock] : [p("Keine inhaltlichen Änderungen.")] }]
      : []),
    {
      no: "",
      title: "Fassungen",
      blocks: [
        table(
          [["Fassung", 1], ["Gültig von", 1.3], ["Gültig bis", 1.3], ["Freigegeben von", 2.4], ["Anlass", 4]],
          [
            ...input.earlier.map((v) => [String(v.version), v.validFrom, v.validUntil ?? "heute", v.approvedBy, v.reason]),
            approval ? [String(approval.version), approval.validFrom, "heute", approval.approvedBy, approval.reason] : ["Entwurf", "offen", "", "", "Noch nicht freigegeben"],
          ],
        ),
      ],
    },
  ];

  // ── 1 Allgemeine Beschreibung ──
  const flow: string[][] = [
    ["Eigene Rechnungen, Gutschriften, Stornorechnungen", "Im Programm geschrieben", "Nummer beim Festschreiben, danach unveränderbar; PDF und E-Rechnung im Belegarchiv"],
    ["Angebote, Auftragsbestätigungen, Lieferscheine", "Im Programm geschrieben", "Nach der Ausgabe gesperrt, Kopie jederzeit abrufbar"],
    ["Papierbelege mit der Post und Quittungen", has("inWays", "PAPER") || has("inWays", "RECEIPT") ? "Kommen vor" : a.inWays === undefined || a.inWays === null ? OPEN_TEXT : "Kommen nicht vor", scans ? "Werden gescannt (Kapitel 6) und als PDF abgelegt" : is("scan", "NO") ? "Bleiben im Ordner, Angaben werden im Programm erfasst" : "Ablage siehe Kapitel 6"],
    ["Rechnungen per E-Mail", has("inWays", "MAIL") || used("mailbox") ? "Kommen vor" : a.inWays === undefined || a.inWays === null ? OPEN_TEXT : "Kommen nicht vor", used("mailbox") ? "Anhänge holt das Programm aus dem Postfach, ein Mensch übernimmt sie" : "Anhang wird von Hand in das Programm geladen"],
    ["E-Rechnungen (XRechnung, ZUGFeRD)", "Werden angenommen", "Die XML-Daten sind das Original und werden unverändert abgelegt, ein PDF-Teil ebenso"],
    ["Rechnungen aus Portalen", has("inWays", "PORTAL") || f.systems.some((s) => s.key.startsWith("plugin:") && s.used) ? "Kommen vor" : a.inWays === undefined || a.inWays === null ? OPEN_TEXT : "Kommen nicht vor", "Herunterladen und hochladen, bei verbundenen Anbietern automatisch"],
    ["Onlineshop-Bestellungen", used("shops") ? "Kommen vor" : "Kommen nicht vor", "Werden über die Schnittstelle als Rechnung oder Einnahme übernommen"],
    ["Kontoumsätze", used("bankFetch") || used("bankFile") ? "Kommen vor" : "Werden nicht im Programm geführt", "Jeder Umsatz wird einem Beleg oder Konto zugeordnet"],
    ["Bargeld", is("cash", "NO") ? "Kommt nicht vor" : is("cash", "PRIVATE") ? "Nur privat ausgelegte Ausgaben" : is("cash", "REGISTER") ? "Elektronische Kasse" : is("cash", "BOOK") || used("cash") ? "Kassenbuch im Programm" : OPEN_TEXT, is("cashWhen", "LATER") ? "Einzeln festgehalten, nicht am selben Tag" : is("cash", "NO") ? "Entfällt" : "Einzeln und täglich festgehalten"],
    ["Fahrten und Reisen", used("travel") ? "Kommen vor" : "Werden nicht im Programm erfasst", "Pauschalen werden berechnet, Belege angehängt"],
    ["Arbeitszeiten für Rechnungen", used("time") ? "Kommen vor" : "Werden nicht im Programm erfasst", "Erfasste Stunden gehen in Rechnungen ein"],
  ];
  const general = number(
    "1",
    [
      {
        title: "Das Unternehmen",
        blocks: [
          kv(
            ["Firma", f.company.name],
            ["Anschrift", f.company.address],
            f.company.owner ? ["Inhaber oder Geschäftsführung", f.company.owner] : null,
            ["Gegenstand", ans("business")],
            ["Steuernummer", f.company.taxNumber ?? "nicht hinterlegt"],
            ["USt-IdNr.", f.company.vatId ?? "nicht hinterlegt"],
            ["Größe", ans("staff")],
            ["Standorte", is("sites", "MORE") ? ans("sitesText") : is("sites", "ONE") ? "Ein Standort" : OPEN_TEXT],
          ),
        ],
      },
      {
        title: "Steuerliche Grundlagen",
        blocks: [
          kv(
            ["Gewinnermittlung", ans("profit")],
            ["Umsatzsteuer", f.company.taxScheme],
            ["Voranmeldung", acc.setUp ? `${acc.vatPeriod}${acc.permanentExtension ? ", mit Dauerfristverlängerung" : ""}` : "im Programm nicht eingestellt"],
            ["Zusammenfassende Meldung", acc.zmPeriod ?? "im Programm nicht eingestellt"],
            ["One-Stop-Shop (EU-Privatkunden)", acc.oss ? `wird genutzt ab ${acc.oss}` : "wird nicht genutzt"],
            ["Kontenrahmen", acc.chart ?? "nicht festgelegt"],
            ["Beginn der Buchführung im Programm", acc.start ?? "Buchhaltung ist nicht eingerichtet"],
          ),
          ...(acc.years.length > 0 ? [table([["Geschäftsjahr", 1], ["Versteuerung", 3], ["Erfassung", 2]], acc.years.map((y) => [String(y.year), y.taxation, y.complete ? "vollständig" : "unvollständig"]))] : []),
        ],
      },
      {
        title: "Organisation und Zuständigkeiten",
        blocks: [
          table(
            [["Aufgabe", 3], ["Zuständig", 3]],
            [
              ["Verantwortlich für die Buchhaltung", ans("responsible")],
              ["Vertretung", is("hasDeputy", "NO") ? "Es gibt keine Vertretung" : is("hasDeputy", "YES") ? ans("deputy") : OPEN_TEXT],
              ["Post und E-Mail öffnen", ans("whoOpens")],
              ["Belege erfassen und buchen", ans("whoBooks")],
              ["Rechnungen von Lieferanten prüfen", ans("whoChecks")],
              ["Überweisungen freigeben", ans("whoPays")],
              ["Kontrollen nach Kapitel 5", ans("controlWho")],
            ],
          ),
          p(is("trained", "ALONE") ? "Eine Person erledigt alle Aufgaben. Eine Trennung der Aufgaben ist deshalb nicht möglich; die Kontrollen in Kapitel 5 gleichen das aus." : is("trained", "YES") ? "Alle, die mit Belegen arbeiten, wurden in die Abläufe eingewiesen." : is("trained", "PLANNED") ? "Die Einweisung aller Beteiligten steht noch aus." : `Einweisung der Beteiligten: ${OPEN_TEXT}.`),
        ],
      },
      {
        title: "Geltung und Rechtsgrundlagen",
        blocks: [
          p("Das Dokument gilt für alle Unterlagen, die für die Besteuerung wichtig sind, und für alle Personen, die damit arbeiten. Maßgeblich sind §§ 145 bis 147 der Abgabenordnung, §§ 238, 239 und 257 des Handelsgesetzbuchs (soweit der Betrieb buchführungspflichtig ist), §§ 14 bis 14b des Umsatzsteuergesetzes und die GoBD (BMF-Schreiben vom 28.11.2019, geändert am 11.03.2024 und 14.07.2025)."),
        ],
      },
      {
        title: "Eingesetzte Programme und Schnittstellen",
        blocks: [
          p(`Hauptprogramm ist OpenInvoice Germany, Version ${f.program.version}. Was nicht genutzt wird, steht ausdrücklich dabei.`),
          table([["Programmteil oder Dienst", 2.4], ["Aufgabe", 4], ["Stand", 2.6]], f.systems.map((s) => [s.label, s.purpose, usedText(s)])),
          kv(
            ["Lohnabrechnung", is("staff", "ONE") ? "Keine Beschäftigten" : ans("payroll")],
            is("cash", "REGISTER") ? ["Elektronische Kasse", `${ans("register")}. TSE und Meldung: ${ans("registerTse")}`] : null,
          ),
        ],
      },
      { title: "Belegarten und Belegfluss", blocks: [table([["Belegart", 2.6], ["Im Betrieb", 2.2], ["Weg im Programm", 4]], flow)] },
      {
        title: "Ordnung und Wiederfinden",
        blocks: [
          ul(
            "Eigene Belege tragen eine fortlaufende Nummer aus einem Nummernkreis (Kapitel 3.7).",
            "Eingangsbelege erhalten beim Annehmen Zeitpunkt, Herkunft und eine Prüfsumme. Gesucht wird nach Lieferant, Betrag, Datum, Rechnungsnummer und Stichwort.",
            "Jede Buchung im Journal hat eine laufende Nummer je Geschäftsjahr und verweist auf ihren Beleg. Vom Beleg führt ein Verweis zur Buchung. So lässt sich jeder Vorgang in beide Richtungen verfolgen.",
            "Zahlungen sind mit Rechnung oder Beleg und mit dem Kontoumsatz verknüpft, soweit Kontoumsätze im Programm geführt werden.",
          ),
          kv(["Ablage von Papier", is("scan", "NONE") ? "Es gibt keine Papierbelege" : ans("paperPlace")]),
        ],
      },
      {
        title: "Aufbewahrung",
        blocks: [
          table(
            [["Unterlagen", 5], ["Frist", 1.4]],
            [
              ["Bücher, Journal, Inventare, Jahresabschlüsse, EÜR und die zum Verständnis nötigen Unterlagen, auch diese Verfahrensdokumentation", "10 Jahre"],
              ["Buchungsbelege, auch Rechnungen, Kontoauszüge und Kassenbelege", "8 Jahre"],
              ["Empfangene und verschickte Geschäftsbriefe, auch Angebote und Auftragsbestätigungen", "6 Jahre"],
            ],
          ),
          p("Die Frist beginnt mit dem Ende des Kalenderjahres, in dem der Beleg entstanden oder der letzte Eintrag gemacht worden ist. Sie läuft nicht ab, solange die Unterlagen für noch offene Steuern wichtig sind (§ 147 Abs. 3 und 4 AO). Das Programm löscht festgeschriebene Belege, Eingangsbelege und Buchungen nicht von selbst."),
          kv(["Belegarchiv", `Eigener Ordner auf dem Server: ${f.storage.archiveDir}`]),
        ],
      },
      {
        title: "Zusammenarbeit mit dem Steuerbüro",
        blocks: is("advisor", "NO")
          ? [p("Der Betrieb arbeitet ohne Steuerbüro.")]
          : is("advisor", "YES")
            ? [
                kv(["Steuerbüro", ans("advisorName")], ["Übernimmt", ans("advisorTasks")], ["Erhält die Unterlagen über", ans("advisorWay")], ["Rhythmus", ans("advisorRhythm")]),
                ...(has("advisorTasks", "BOOK") ? [p("Verbindlich ist die Buchführung des Steuerbüros. Das Journal in diesem Programm ist die Vorerfassung dazu.")] : []),
                p("Ist ein Monat als übergeben markiert und wird er noch einmal geöffnet, kennzeichnet das Programm ihn als Nachtrag."),
              ]
            : [p(`${OPEN_TEXT}.`)],
      },
      {
        title: "Früheres Programm und Umstellung",
        blocks: is("before", "NONE")
          ? [p("Der Betrieb hat von Anfang an mit diesem Programm gearbeitet.")]
          : is("before", "PAPER", "PROGRAM")
            ? [
                kv(
                  ["Vorher genutzt", is("before", "PROGRAM") ? ans("beforeName") : "Papier, Word oder Excel"],
                  ["Genutzt bis", ans("beforeUntil")],
                  ["Ort der alten Unterlagen", ans("beforePlace")],
                  is("before", "PROGRAM") ? ["Auswertbar", ans("beforeAccess")] : null,
                  ["Übernommen", ans("beforeMoved")],
                ),
                p("Die alten Unterlagen bleiben bis zum Ende ihrer Frist lesbar und, soweit sie elektronisch entstanden sind, auswertbar (GoBD Rz. 142 bis 144)."),
              ]
            : [p(`${OPEN_TEXT}.`)],
      },
    ],
    own("add1"),
  );

  // ── 2 Anwenderdokumentation ──
  const user = number(
    "2",
    [
      { title: "Anleitung", blocks: [p(`Die Bedienung ist in der Anleitung beschrieben: ${MANUAL_URL}. Im Programm führt „Alle Funktionen“ zu jeder Seite. Dieses Kapitel beschreibt die Abläufe, wie sie in diesem Betrieb eingestellt sind.`)] },
      {
        title: "Rechnungen schreiben",
        blocks: [
          ul(
            "Eine Rechnung beginnt als Entwurf und lässt sich frei ändern. Entwürfe haben keine Rechnungsnummer.",
            "Beim Festschreiben prüft das Programm die Pflichtangaben, vergibt die nächste Nummer und sperrt den Beleg.",
            "Ein Fehler wird nie überschrieben: Es entsteht eine Stornorechnung oder Gutschrift, die auf das Original verweist.",
            `Versand: per E-Mail ${used("mail") ? "über den eigenen Mailserver" : "wird nicht genutzt"}, per Post ${used("post") ? "über den Versanddienst" : "wird nicht genutzt"}. Jeder Versand wird protokolliert.`,
            auto("recurring") ? `Wiederkehrende Rechnungen entstehen zum Stichtag von selbst${auto("recurringFinal") ? ", einige werden ohne Durchsicht festgeschrieben" : " als Entwurf und werden vor dem Festschreiben durchgesehen"}.` : "Wiederkehrende Rechnungen werden nicht genutzt.",
          ),
        ],
      },
      {
        title: "Mahnungen",
        blocks: [
          p(`Mahnungen werden ${auto("dunningCreate") ? "vom Programm vorbereitet" : "von Hand angelegt"} und ${auto("dunningSend") ? "bei freigegebenen Stufen selbst verschickt" : "von Hand verschickt"}.`),
          ...(f.dunningStages.length > 0 ? [table([["Stufe", 2], ["Regel", 4]], f.dunningStages.map((s) => [s.label, s.value]))] : []),
        ],
      },
      {
        title: "Eingangsbelege",
        blocks: [
          kv(["Posteingang wird durchgesehen", ans("openRhythm")], ["Beleg ist im Programm", ans("captureDelay")], has("inWays", "MAIL") ? ["E-Mail mit der Rechnung", ans("mailKeep")] : null),
          ul(
            "Die Datei wird unverändert abgelegt und mit einer Prüfsumme versehen. Ein zweites Hochladen derselben Datei erkennt das Programm.",
            "Werte aus Datei, Texterkennung oder KI sind Vorschläge. Gültig werden sie erst, wenn ein Mensch sie bestätigt.",
            "Bei E-Rechnungen gelten die Daten der XML-Datei. Das Programm prüft deren Aufbau, soweit die Prüfung eingerichtet ist.",
            "Vor der Zahlung werden Leistung, Preis, Empfänger und Bankverbindung geprüft.",
            used("ai") ? "Belege werden zum Auslesen an einen KI-Dienst geschickt (Kapitel 4.8)." : "Es werden keine Belege an einen KI-Dienst geschickt.",
          ),
        ],
      },
      {
        title: "Bank und Zahlungen",
        blocks: [
          ...(f.bankAccounts.length > 0 ? [table([["Konto", 3], ["Weg der Umsätze", 3]], f.bankAccounts.map((b) => [b.label, b.value]))] : [p("Im Programm sind keine Bankkonten hinterlegt.")]),
          ul(
            "Eingelesene Umsätze lassen sich nicht ändern und nicht löschen. Doppelte erkennt das Programm.",
            "Zu jedem Umsatz schlägt das Programm Rechnung, Beleg oder Konto vor. Ein Mensch bestätigt.",
            auto("bankRules") ? "Für wiederkehrende Umsätze gibt es feste Regeln, die ohne Rückfrage buchen. Jeder Treffer wird protokolliert." : "Automatische Buchungen nach fester Regel sind nicht eingeschaltet.",
            used("transfers") ? "Überweisungen entstehen als SEPA-Datei und werden im Onlinebanking freigegeben." : "Überweisungen werden nicht aus dem Programm erzeugt.",
            used("payOnline") ? "Online bezahlte Rechnungen trägt das Programm nach Rückmeldung des Zahlungsanbieters als bezahlt ein." : "Online-Zahlung wird nicht genutzt.",
          ),
        ],
      },
      {
        title: "Bargeld",
        blocks: is("cash", "NO")
          ? [p("Im Betrieb gibt es keine Einnahmen oder Ausgaben in bar.")]
          : is("cash", "PRIVATE")
            ? [p("Es gibt keine Kasse. Einzelne Ausgaben werden privat ausgelegt, mit Beleg erfasst und als Einlage gebucht.")]
            : is("cash", "BOOK", "REGISTER")
              ? [
                  kv(["Art", ans("cash")], ["Ort und Zugriff", ans("cashPlace")], ["Eintrag", ans("cashWhen")], ["Zählen der Kasse", ans("cashCount")], ["Kassen im Programm", f.cashBooks.length > 0 ? f.cashBooks.map((c) => c.label).join(", ") : "keine"]),
                  ul("Jede Bewegung wird einzeln eingetragen und erhält eine laufende Nummer ohne Lücke.", "Ein Bestand unter null wird nicht angenommen.", "Korrigiert wird nur mit einem Gegeneintrag und Begründung.", "Beim Zählen wird der gezählte mit dem errechneten Bestand verglichen und das Ergebnis festgehalten.", is("cash", "REGISTER") && "Die Daten der elektronischen Kasse werden im Kassensystem selbst aufbewahrt und für eine Prüfung ausgegeben."),
                ]
              : [p(`${OPEN_TEXT}.`)],
      },
      { title: "Buchen und Monatsabschluss", blocks: acc.enabled
        ? [
            ul(
              "Festgeschriebene Rechnungen und Zahlungen bucht das Programm selbst. Eingangsbelege werden nach der Kontierung gebucht.",
              "Was nicht eindeutig ist, bleibt unter „Buchungen klären“ liegen, bis ein Mensch entscheidet. Es wird nichts geraten.",
              "Monate werden der Reihe nach abgeschlossen. Ein abgeschlossener Monat nimmt keine Buchung mehr an. Wieder öffnen geht nur mit Begründung und wird protokolliert.",
            ),
            kv(["Monatsabschluss", ans("cClose")], ["Durchsicht von „Buchungen klären“", ans("cClarify")]),
          ]
        : [p("Die Buchhaltung im Programm ist nicht eingeschaltet. Gebucht wird außerhalb dieses Programms.")] },
      { title: "Steuermeldungen", blocks: [p("Das Programm berechnet die Werte für Voranmeldung, Zusammenfassende Meldung, EÜR und OSS. Es übermittelt sie nicht an das Finanzamt. Gemeldete Werte werden mit Prüfsumme festgehalten, sodass spätere Abweichungen auffallen.")] },
    ],
    own("add2"),
  );

  // ── 3 Technische Systemdokumentation ──
  const tech = number(
    "3",
    [
      {
        title: "Programm und Versionen",
        blocks: [
          kv(
            ["Name", "OpenInvoice Germany"],
            ["Version", f.program.version + (f.program.commit ? ` (Stand ${f.program.commit.slice(0, 12)})` : "")],
            ["Lizenz", "AGPL-3.0, freie Software"],
            ["Quelltext", SOURCE_URL],
            ["Eigene Anpassungen", "Abweichungen vom veröffentlichten Quelltext sind in den Ergänzungen genannt, falls es sie gibt"],
          ),
          p("Der vollständige Quelltext jeder Version ist öffentlich. Jede Regel, die in diesem Kapitel beschrieben ist, lässt sich dort nachlesen."),
          table([["Programmversion", 1], ["Im Einsatz seit", 2]], input.programs.map((x) => [x.version, x.since])),
        ],
      },
      {
        title: "Aufbau und Speicherorte",
        blocks: [
          kv(["Datenbank", f.storage.database], ["Belegarchiv", f.storage.archiveDir], ["Anhänge", f.storage.attachmentsDir], ["Zweites Archiv", f.storage.secondArchive ?? "wird nicht genutzt"], ["Zeitzone", "Europe/Berlin, gespeichert wird in Weltzeit (UTC)"]),
          p("Das Programm ist eine Webanwendung mit einer Datenbank und zwei Dateiordnern. Im Belegarchiv werden Dateien nur neu angelegt, nie überschrieben. Die Datenbank kennt zu jeder Archivdatei die Prüfsumme (SHA-256)."),
        ],
      },
      { title: "Datenmodell", blocks: [p(`Die Datenbank hat ${input.tables.length} Tabellen. Anhang A nennt jede mit Inhalt und Feldern. Für die Übergabe an die Betriebsprüfung erzeugt das Programm Tabellen mit einer maschinenlesbaren Beschreibung (index.xml), die jede Spalte erklärt.`)] },
      {
        title: "Rechenregeln",
        blocks: [
          ul(
            "Beträge werden als ganze Cent gespeichert, Mengen in Tausendsteln. Gerundet wird kaufmännisch.",
            "Die Umsatzsteuer wird je Steuersatz auf die Summe der Positionen berechnet.",
            "Steuersatz, Währung, Kurs, Kundendaten und Firmendaten werden beim Festschreiben in den Beleg übernommen. Spätere Änderungen an Stammdaten verändern alte Belege nicht.",
            "Fremdwährungen werden mit dem Kurs des Bundesfinanzministeriums oder der Europäischen Zentralbank umgerechnet; Kurs, Quelle und Tag stehen am Beleg.",
          ),
        ],
      },
      {
        title: "Buchungslogik",
        blocks: [
          p(acc.enabled ? `Das Journal ist ein doppeltes Journal nach ${acc.chart ?? "dem gewählten Kontenrahmen"}. Lieferanten: ${acc.creditorMode}.` : "Die Buchhaltung ist nicht eingeschaltet. Die folgenden Regeln gelten, sobald sie genutzt wird."),
          table(
            [["Vorgang", 2.2], ["Buchung", 4]],
            [
              ["Eigene Rechnung", "Forderung an Erlös und Umsatzsteuer. Bei Ist-Versteuerung zuerst „Umsatzsteuer nicht fällig“, Umbuchung mit der Zahlung"],
              ["Zahlung vom Kunden", "Bank oder Kasse an Forderung, Skonto mindert Erlös und Steuer"],
              ["Eingangsbeleg", "Aufwand oder Anlage und Vorsteuer an Verbindlichkeit"],
              ["Zahlung an Lieferanten", "Verbindlichkeit an Bank oder Kasse, Skonto mindert Aufwand und Vorsteuer"],
              ["§ 13b und Einkauf aus der EU", "Steuer und Vorsteuer in gleicher Höhe"],
              ["Storno", "Gegenbuchung mit vertauschten Seiten, eigener Nummer und Verweis auf das Original"],
              ["Abschreibung", "Aufwand an Anlagekonto nach Nutzungsdauer"],
            ],
          ),
          p("Jede Buchung trägt Nummer, Beleg-, Buchungs- und Erfassungszeitpunkt, Herkunft, Konten, Beträge, Steuerschlüssel und Kennzahl. Soll und Haben müssen gleich sein."),
        ],
      },
      { title: "Steuerschlüssel", blocks: [table([["Schlüssel", 2], ["Bedeutung", 3.6], ["Richtung", 1.2], ["Satz", 0.8]], TAX_CODE_LIST.map((t) => [t.code, TAX_CODE_LABEL[t.code], t.side === "OUT" ? "Einnahme" : "Ausgabe", t.code.startsWith("OSS") ? "je Land" : t.directAmount ? "laut Bescheid" : `${t.rateBasisPoints / 100} %`]))] },
      {
        title: "Nummernkreise",
        blocks: [
          table([["Belegart", 2.2], ["Aufbau", 4], ["Nächste Nummer heute", 1.8]], f.numberRanges.map((n) => [n.label, n.value, n.example])),
          p("Rechnungsnummern entstehen erst beim Festschreiben und werden nur einmal vergeben. Ein Zähler lässt sich nicht unter bereits vergebene Nummern zurückstellen. Jede Änderung an einem Nummernkreis wird protokolliert."),
        ],
      },
      {
        title: "Schutz vor nachträglicher Änderung",
        blocks: [
          ul(
            "Festgeschriebene Rechnungen, Zahlungen, Buchungen, Kassenbewegungen, Kontoumsätze und Eingangsbelege sind gegen Ändern und Löschen gesperrt. Fortgeschrieben werden nur Bearbeitungsstände wie „bezahlt“.",
            "Die Sperren gelten doppelt: im Programm und zusätzlich in der Datenbank selbst. Das Programm prüft sie im Hintergrund, ergänzt fehlende und vermerkt das im Änderungsprotokoll.",
            "Korrekturen sind immer eigene Vorgänge (Storno, Gegenbuchung, Gegeneintrag) mit Verweis auf das Original.",
            "Ausgegebene Rechnungen und angenommene Belege liegen als Datei im Belegarchiv. Vor jeder Ausgabe wird die Prüfsumme verglichen. Passt sie nicht, wird der Beleg nicht ausgegeben und ein Alarm gemeldet.",
            "Jede Woche vergleicht das Programm alle Dateien im Belegarchiv mit ihren Prüfsummen und hält das Ergebnis fest.",
            ...(f.storage.secondArchive === null ? [] : ["Jede Archivdatei, die Anhänge ausgestellter Belege, das Änderungsprotokoll und das Buchungsjournal werden zusätzlich in ein zweites Archiv kopiert und dort für die Dauer der Aufbewahrungsfrist gesperrt, sofern der Löschschutz eingeschaltet ist. Das Programm sieht dort regelmäßig nach und meldet Abweichungen."]),
            "Anhänge an ausgestellten Belegen lassen sich ausblenden, aber nicht löschen. Die Datei bleibt aufbewahrt.",
            "Auch jede freigegebene Fassung dieser Verfahrensdokumentation liegt im Belegarchiv, ihre Prüfsumme steht im Änderungsprotokoll.",
          ),
        ],
      },
      {
        title: "Änderungsprotokoll",
        blocks: [
          p("Das Programm schreibt mit, wer wann was geändert hat. Jeder Eintrag enthält die Prüfsumme seines Vorgängers. Wird ein Eintrag nachträglich verändert oder entfernt, passt die Kette ab dieser Stelle nicht mehr (Hash-Kette)."),
          p("Das Programm prüft die Kette jede Woche, dazu Journal und abgelegte Belege. Ein Bruch löst einen Alarm aus, der sich nicht abschalten lässt."),
          p("Jede gültige Prüfung legt einen Prüfstand mit Anzahl, Prüfsumme und Zeitpunkt im Belegarchiv ab, also außerhalb der Datenbank. Die nächste Prüfung vergleicht damit. So fällt auch auf, wenn die Datenbank durch einen älteren Stand ersetzt wurde. Eine Rücksicherung bestätigt der Inhaber mit Begründung."),
          p("Erfasst sind auch Einstellungen, Stammdaten, Benutzer und Rechte, mit altem und neuem Wert, sowie jede neue Programmversion. Passwörter und Zugangsdaten stehen nie im Protokoll, nur dass sie geändert wurden."),
          kv(["Letzte Prüfung", f.chain ? `${dayOf(f.chain.checkedAt)}, Ergebnis: ${f.chain.valid ? "in Ordnung" : "Bruch gefunden"}` : "noch keine Prüfung gelaufen"]),
        ],
      },
      {
        title: "Automatische Abläufe",
        blocks: [
          p(f.schedulerOn ? "Der eingebaute Zeitplan erledigt diese Aufgaben im Hintergrund. Jeder Lauf wird mit Ergebnis protokolliert." : "Der eingebaute Zeitplan ist ausgeschaltet. Aufgaben laufen nur, wenn sie von außen gestartet werden."),
          table([["Automatik", 2.6], ["Wirkung", 3.4], ["Stand", 1.4]], f.automations.map((x) => [x.label, x.purpose, x.used ? "eingeschaltet" : "ausgeschaltet"])),
        ],
      },
    ],
    own("add3"),
  );

  // ── 4 Betriebsdokumentation ──
  const backupOff = is("backupRhythm", "NEVER");
  const ops = number(
    "4",
    [
      {
        title: "Ort und Betreiber",
        blocks: [
          kv(
            ["Betrieb des Programms", ans("hosting")],
            is("hosting", "RENTED", "SERVICE") ? ["Anbieter", ans("hostName")] : null,
            ["Standort des Geräts", ans("serverPlace")],
            is("hosting", "RENTED", "SERVICE") ? ["Vertrag zur Auftragsverarbeitung", ans("dpa")] : null,
          ),
        ],
      },
      {
        title: "Datensicherung",
        blocks: [
          kv(
            ["Rhythmus", ans("backupRhythm")],
            ...(backupOff ? [] : ([["Ziel", ans("backupWhere")], ["Kontrolle durch", ans("backupWho")]] as const)),
            ["Meldung an das Programm", f.backup.monitored ? (f.backup.lastOkAt ? `letzte erfolgreiche Sicherung am ${dayOf(f.backup.lastOkAt)}` : "eingerichtet, noch keine erfolgreiche Sicherung gemeldet") : "nicht eingerichtet; ob gesichert wird, kann das Programm nicht selbst feststellen"],
          ),
          p("Zu sichern sind immer gemeinsam: Datenbank, Belegarchiv, Anhänge und die Einstellungsdatei des Servers. Nur mit ihr lassen sich verschlüsselte Zugangsdaten wieder lesen."),
        ],
      },
      {
        title: "Zurückspielen einer Sicherung",
        blocks: [
          backupOff ? p("Ohne Sicherung ist ein Zurückspielen nicht möglich.") : kv(["Zuletzt geprüft", is("restoreDone", "YES") ? ans("restoreDate") : is("restoreDone", "NO") ? "noch nie" : OPEN_TEXT], ["Rhythmus der Prüfung", ans("cRestore")]),
          p("Für die Prüfung wird eine Sicherung auf einem getrennten System eingespielt. Verglichen werden Anzahl der Datensätze, Hash-Kette und Stichproben aus dem Belegarchiv."),
        ],
      },
      {
        title: "Zugriffsschutz",
        blocks: [
          ul(
            "Jede Person hat ein eigenes Konto. Kennwörter werden nur als Prüfwert gespeichert.",
            "Anmelden ist mit Kennwort oder Passkey möglich, auf Wunsch zusätzlich mit einem zweiten Faktor (2FA). Nach mehreren Fehlversuchen wird das Konto vorübergehend gesperrt.",
            "Zugangsdaten für Bank, Mail und Dienste liegen verschlüsselt in der Datenbank und werden nie angezeigt.",
            "Rechte gelten je Bereich (kein Zugriff, ansehen, bearbeiten) und werden bei jeder Anfrage geprüft.",
          ),
        ],
      },
      { title: "Benutzer und Rechte", blocks: [table([["Anmeldung", 3], ["Rolle, 2FA und Stand", 4]], f.users.map((u) => [u.label, u.value])), p("Anlegen, Ändern und Sperren von Konten darf nur der Inhaber. Jede Änderung steht im Änderungsprotokoll.")] },
      { title: "Updates", blocks: [p("Neue Programmversionen werden vom Betreiber eingespielt, vorher wird gesichert. Das Programm ergänzt dabei seine Datenbank, ohne vorhandene Belege zu verändern. Die Änderungen jeder Version stehen in den Veröffentlichungen zum Quelltext. Ändern sich Abläufe, wird eine neue Fassung dieses Dokuments erstellt.")] },
      {
        title: "Notfall",
        blocks: [
          kv(["Hilfe bei Ausfall", ans("emergency")]),
          ul("Belege werden in der Zwischenzeit gesammelt und danach nacherfasst. Papier wird bis dahin nicht vernichtet.", "Bargeld wird auf einem Zettel mit Datum, Betrag und Grund festgehalten und am selben Tag unterschrieben.", "Nach dem Wiederherstellen wird die Hash-Kette geprüft und der letzte Beleg mit dem Papier oder der Bank verglichen."),
        ],
      },
      {
        title: "Datenschutz",
        blocks: [
          p("Rechnungen und Belege enthalten personenbezogene Daten. Sie werden verarbeitet, um Verträge zu erfüllen und gesetzliche Pflichten einzuhalten. Solange eine Aufbewahrungspflicht läuft, werden sie nicht gelöscht, sondern nur noch dafür genutzt."),
          p("Diese Dienste erhalten Daten aus dem Programm. Mit Auftragsverarbeitern ist ein Vertrag nötig (Art. 28 DSGVO):"),
          { t: "list", items: externalServices(f) },
        ],
      },
    ],
    own("add4"),
  );

  // ── 5 Internes Kontrollsystem ──
  const iks = number(
    "5",
    [
      {
        title: "Was das Programm prüft",
        blocks: [
          table(
            [["Kontrolle", 2.4], ["Wirkung", 3.6], ["Wann", 1.4]],
            [
              ["Pflichtangaben", "Eine Rechnung mit fehlenden Angaben wird nicht festgeschrieben", "bei jeder Rechnung"],
              ["Eindeutige Nummern", "Keine Rechnungsnummer wird zweimal vergeben", "bei jeder Rechnung"],
              ["Doppelte Belege und Umsätze", "Dieselbe Datei und derselbe Umsatz werden erkannt", "beim Annehmen"],
              ["Soll gleich Haben", "Unausgeglichene Buchungen werden abgelehnt", "bei jeder Buchung"],
              ["Zahlung nicht höher als Rechnung", "Überzahlungen werden gemeldet oder abgelehnt", "bei jeder Zahlung"],
              ["Kasse nicht unter null", "Der Eintrag wird abgelehnt", "bei jedem Eintrag"],
              ["Gesperrte Monate", "Buchungen in abgeschlossene Monate werden abgelehnt", "bei jeder Buchung"],
              ["Fehlende Belege und offene Klärungen", "Stehen als Aufgabe auf der Startseite", "laufend"],
              ["Später Beleg", "Belege, die länger als 10 Tage ungebucht sind, werden gemeldet", "laufend"],
              ["Hash-Kette, Journal und Archiv", "Veränderungen lösen einen Alarm aus", "jede Woche"],
              ["Sicherung und Speicherplatz", f.backup.monitored ? "Fehlende Sicherung und wenig Platz werden gemeldet" : "Wenig Platz wird gemeldet; die Sicherung ist nicht angebunden", "laufend"],
              ["Rechte", "Jede Anfrage wird gegen die Rechte des Kontos geprüft", "immer"],
            ],
          ),
        ],
      },
      {
        title: "Was ein Mensch prüft",
        blocks: [
          kv(["Zuständig", ans("controlWho")]),
          table(
            [["Kontrolle", 4], ["Rhythmus", 2]],
            [
              ["Bankumsätze vollständig zugeordnet", ans("cBank")],
              ["Zu jeder Zahlung liegt ein Beleg vor", ans("cReceipts")],
              ["Offene Rechnungen durchgesehen", ans("cOpen")],
              ["Ungeklärte Buchungen bearbeitet", ans("cClarify")],
              ["Monat geprüft und abgeschlossen", ans("cClose")],
              ["Bereich „Prüfung“ angesehen (Sicherung, Protokoll, Speicherplatz)", ans("cAudit")],
              ["Zugänge und Rechte durchgesehen", ans("cUsers")],
              ["Zurückspielen einer Sicherung geprüft", ans("cRestore")],
              ...(is("cash", "BOOK", "REGISTER") ? [["Kasse gezählt", ans("cashCount")]] : []),
            ],
          ),
        ],
      },
      { title: "Umgang mit Fehlern", blocks: [kv(["Vorgehen", ans("onError")]), p("Korrigiert wird immer sichtbar. Ist ein Ablauf die Ursache, wird er geändert und dieses Dokument angepasst.")] },
    ],
    own("add5"),
  );

  // ── 6 Scannen ──
  const scan: DocSection[] = number(
    "6",
    is("scan", "NONE")
      ? [{ title: "Kein Papier", blocks: [p("Der Betrieb erhält keine Papierbelege. Kommt doch einer an, wird er im Original aufgehoben, bis dieses Kapitel ergänzt ist.")] }]
      : is("scan", "NO")
        ? [{ title: "Papier bleibt Papier", blocks: [p("Papierbelege werden nicht gescannt. Sie bleiben bis zum Ende der Aufbewahrungsfrist im Original erhalten."), kv(["Ort", ans("paperPlace")])] }]
        : !scans
          ? [{ title: "Umgang mit Papier", blocks: [p(`${OPEN_TEXT}.`)] }]
          : [
              {
                title: "Wer, wann und womit",
                blocks: [kv(["Umfang", is("scan", "SOME") ? `Ein Teil: ${ans("scanSomeText")}` : "Alle Papierbelege"], ["Wer scannt", ans("scanWho")], ["Wann", ans("scanWhen")], ["Gerät", ans("scanDevice")], ["Farbe", ans("scanColor")])],
              },
              {
                title: "Ablauf",
                blocks: [
                  ul(
                    "Vorbereiten: Klammern lösen, Seiten sortieren, auch beschriebene Rückseiten mitnehmen.",
                    "Aufnehmen: Alle Seiten eines Belegs kommen in eine Datei.",
                    "Ablegen: Die Datei wird im Programm unverändert gespeichert und erhält Zeitpunkt, Herkunft und Prüfsumme.",
                    has("scanDevice", "PHONE") && "Handy: Das Programm schneidet das Foto auf den Beleg zu, richtet es gerade und entfernt Ortsangaben. Die geprüfte Fassung ist das Original der Ablage.",
                    "Erfassen: Angaben werden ergänzt und der Beleg wird gebucht. Der Verweis zwischen Beleg und Buchung bleibt bestehen.",
                  ),
                ],
              },
              { title: "Kontrolle der Bilder", blocks: [kv(["Prüfung", ans("scanCheck")]), p("Geprüft wird, ob alle Seiten da sind, alles lesbar ist und nichts abgeschnitten wurde. Ist ein Bild schlecht, wird der Beleg noch einmal aufgenommen; das gilt, solange das Papier noch vorhanden ist.")] },
              {
                title: "Was mit dem Papier passiert",
                blocks: is("destroy", "NO")
                  ? [p("Das Papier wird nicht vernichtet. Es bleibt bis zum Ende der Aufbewahrungsfrist erhalten."), kv(["Ort", ans("paperPlace")])]
                  : destroys
                    ? [
                        kv(["Vernichtung", is("destroy", "PART") ? "Teilweise" : "Ja"], ["Frühestens", ans("destroyWhen")], ["Durch", ans("destroyWho")], ["Immer aufgehoben wird", ans("keepPaper")], ["Ort dafür", ans("paperPlace")]),
                        p("Vernichtet wird nur, was vollständig und lesbar gescannt, im Programm abgelegt und gesichert ist. Unterlagen, die im Original aufbewahrt werden müssen oder als Beweis wichtig sind, bleiben Papier. Dazu gehören Jahresabschlüsse und Eröffnungsbilanzen sowie Zollunterlagen mit Originalpflicht."),
                      ]
                    : [p(`${OPEN_TEXT}.`)],
              },
            ],
    own("add6"),
  );

  // ── Anhang ──
  const groups = [...new Set(input.tables.map((t) => t.group))];
  const appendixA: DocSection[] = groups.map((g, i) => ({
    no: `A.${i + 1}`,
    title: g,
    blocks: [table([["Tabelle", 2.1], ["Inhalt", 1.9], ["Felder", 4]], input.tables.filter((t) => t.group === g).map((t) => [t.name, t.text || "ohne Beschreibung", t.fields.join(", ")]))],
  }));
  const chapters: DocChapter[] = [
    { no: "", title: "Über dieses Dokument", sections: front },
    { no: "1", title: "Allgemeine Beschreibung", sections: general },
    { no: "2", title: "Anwenderdokumentation", sections: user },
    { no: "3", title: "Technische Systemdokumentation", sections: tech },
    { no: "4", title: "Betriebsdokumentation", sections: ops },
    { no: "5", title: "Internes Kontrollsystem", sections: iks },
    { no: "6", title: "Papier und Scannen", sections: scan },
    { no: "A", title: "Tabellen und Felder", sections: appendixA },
    { no: "B", title: "Abkürzungen und Schlüssel", sections: [{ no: "", title: "", blocks: [table([["Abkürzung", 1.4], ["Bedeutung", 5]], GLOSSARY)] }] },
  ];

  return {
    title: "Verfahrensdokumentation",
    company: f.company.name,
    address: f.company.address,
    versionLabel: approval ? `Fassung ${approval.version}` : `Entwurf vom ${input.today}`,
    draft: !approval,
    cover: approval
      ? [["Fassung", String(approval.version)], ["Gültig ab", approval.validFrom], ["Freigegeben am", approval.approvedAt], ["Freigegeben von", approval.approvedBy], ["Anlass", approval.reason], ["Programm", `OpenInvoice Germany ${f.program.version}`]]
      : [["Stand", `Entwurf vom ${input.today}, noch nicht freigegeben`], ["Programm", `OpenInvoice Germany ${f.program.version}`]],
    chapters,
  };
}

const dayOf = (iso: string): string => new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(iso));

/** Fremde Dienste, an die Daten gehen, aus den eingeschalteten Programmteilen. */
function externalServices(f: ProcedureFacts): string[] {
  const text: Record<string, string> = {
    mail: "Mailserver: Empfänger, Mailtext und Belege",
    post: "LetterXpress: Anschrift und Brief",
    mailbox: "Anbieter des Rechnungs-Postfachs",
    bankFetch: "Bank, PayPal oder Kontodienst: Abruf der Umsätze",
    payOnline: "Zahlungsanbieter: Betrag, Rechnungsnummer, Zahlungsdaten",
    shops: "Onlineshop: Abruf der Bestellungen",
    "plugin:datev-upload-mail": "DATEV: weitergeleitete Belege",
    mcp: "Anbieter des KI-Assistenten: alles, was der Assistent abruft",
    webhooks: "Empfänger der Webhooks: Ereignisse mit Belegdaten",
  };
  const out = f.systems.filter((s) => s.used).flatMap((s) => (s.key === "ai" ? [`KI-Dienst zum Auslesen${s.detail ? ` (${s.detail})` : ""}: Bild oder Text des Belegs`] : text[s.key] ? [text[s.key]!] : []));
  return out.length > 0 ? out : ["Es ist kein Dienst eingeschaltet, der Daten erhält."];
}

const GLOSSARY: readonly (readonly string[])[] = [
  ["2FA", "Zwei-Faktor-Anmeldung: Kennwort und zusätzlich ein Code"],
  ["AO", "Abgabenordnung"],
  ["API", "Schnittstelle, über die andere Programme Daten austauschen"],
  ["BMF", "Bundesministerium der Finanzen"],
  ["CAMT, MT940", "Dateiformate der Banken für Kontoauszüge"],
  ["CII, UBL", "Die beiden XML-Formate der E-Rechnung"],
  ["DATEV", "Genossenschaft der Steuerberater, auch Name ihres Dateiformats für Buchungen"],
  ["DSGVO", "Datenschutz-Grundverordnung"],
  ["EÜR", "Einnahmen-Überschuss-Rechnung"],
  ["Festschreiben", "Beleg endgültig machen; danach ist er unveränderbar"],
  ["FinTS, PSD2", "Wege, Kontoumsätze elektronisch abzurufen"],
  ["GoBD", "Grundsätze der Finanzverwaltung zur ordnungsmäßigen elektronischen Buchführung"],
  ["Hash, Prüfsumme (SHA-256)", "Kennzahl einer Datei; ändert sich die Datei, ändert sich die Kennzahl"],
  ["IKS", "Internes Kontrollsystem"],
  ["Kennzahl", "Nummer des Feldes im Formular der Voranmeldung"],
  ["OSS", "One-Stop-Shop, Meldeverfahren für Verkäufe an Privatkunden in der EU"],
  ["SKR03, SKR04", "Standard-Kontenrahmen von DATEV"],
  ["Soll-Versteuerung, Ist-Versteuerung", "Umsatzsteuer nach Rechnung oder erst nach Zahlung"],
  ["TSE", "Technische Sicherheitseinrichtung einer elektronischen Kasse"],
  ["XRechnung, ZUGFeRD", "Deutsche Formate der E-Rechnung"],
  ["ZM", "Zusammenfassende Meldung über Verkäufe an Firmen in der EU"],
];
