/**
 * Fragebogen der Verfahrensdokumentation (GoBD Rz. 151 bis 155): nur das, was das Programm nicht selbst wissen kann. Reine
 * Daten ohne Datenbank, von Oberflaeche, Pruefung der Eingaben und Dokument gemeinsam benutzt.
 *
 * Antworten: Text oder Auswahl = string, Mehrfachauswahl = string[], "Weiss ich nicht" = null, noch nicht beantwortet = fehlt.
 * Beides letzte zaehlt als offene Angabe, solange die Frage sichtbar und nicht freiwillig ist.
 * `suggest` ist nur ein sichtbarer Vorschlag im Formular; gespeichert wird er erst, wenn der Schritt bestaetigt wird. Fragen mit
 * Folgen (Papier vernichten, Serverstandort, Rueckspieltest) haben absichtlich keinen.
 */
export type Answer = string | string[] | null;
export type Answers = Readonly<Record<string, Answer>>;

export interface Option {
  value: string;
  label: string;
}

export interface Question {
  key: string;
  label: string;
  hint?: string;
  kind: "choice" | "multi" | "text" | "long" | "date";
  options?: readonly Option[];
  /** Freiwillig: zaehlt nie als offen und hat kein "Weiss ich nicht". */
  optional?: true;
  placeholder?: string;
  showIf?: (a: Answers) => boolean;
  /** Hinweis, sobald die Antwort gegeben ist (z. B. Folgen einer Auswahl). */
  note?: (a: Answers) => string | null;
}

export interface Step {
  key: string;
  title: string;
  intro: string;
  questions: readonly Question[];
}

const o = (value: string, label: string): Option => ({ value, label });
const is = (key: string, ...values: string[]) => (a: Answers): boolean => typeof a[key] === "string" && values.includes(a[key]);
const has = (key: string, value: string) => (a: Answers): boolean => Array.isArray(a[key]) && a[key].includes(value);

export const TEXT_MAX = 200;
export const LONG_MAX = 4000;

const WHO = [o("OWNER", "Inhaber oder Geschäftsführung"), o("STAFF", "Mitarbeitende"), o("ADVISOR", "Steuerbüro"), o("SHARED", "Mehrere gemeinsam")] as const;
const HOW_OFTEN = [o("DAILY", "Täglich"), o("WEEKLY", "Jede Woche"), o("MONTHLY", "Jeden Monat"), o("QUARTERLY", "Jedes Quartal"), o("YEARLY", "Einmal im Jahr"), o("NEVER", "Machen wir nicht")] as const;
const YES_NO = [o("YES", "Ja"), o("NO", "Nein")] as const;

const scans = is("scan", "ALL", "SOME");
const drawer = is("cash", "BOOK", "REGISTER");

export const STEPS: readonly Step[] = [
  {
    key: "betrieb",
    title: "Dein Betrieb",
    intro: "Firma, Adresse und Steuerangaben stehen schon drin. Hier fehlt nur, was dein Betrieb macht.",
    questions: [
      { key: "business", label: "Was macht dein Betrieb?", kind: "text", placeholder: "z. B. Elektroinstallation für Privathaushalte und kleine Betriebe", hint: "Ein Satz genügt." },
      { key: "profit", label: "Wie wird der Gewinn ermittelt?", kind: "choice", options: [o("EUER", "Einnahmen-Überschuss-Rechnung (EÜR)"), o("BALANCE", "Bilanz (doppelte Buchführung)")], hint: "GmbH und UG erstellen immer eine Bilanz. Viele Einzelbetriebe machen eine EÜR." },
      { key: "staff", label: "Wie viele Personen arbeiten im Betrieb?", kind: "choice", options: [o("ONE", "Nur ich"), o("SMALL", "2 bis 5"), o("MEDIUM", "6 bis 20"), o("LARGE", "Mehr als 20")] },
      { key: "sites", label: "Gibt es mehrere Standorte?", kind: "choice", options: [o("ONE", "Nein, nur einen"), o("MORE", "Ja, mehrere")] },
      { key: "sitesText", label: "Welche Standorte gibt es, und wo wird gebucht?", kind: "text", showIf: is("sites", "MORE") },
    ],
  },
  {
    key: "personen",
    title: "Wer ist zuständig?",
    intro: "Ein Prüfer will wissen, wen er fragen kann.",
    questions: [
      { key: "responsible", label: "Wer ist für die Buchhaltung verantwortlich?", kind: "text", placeholder: "Vor- und Nachname" },
      { key: "hasDeputy", label: "Gibt es eine Vertretung, etwa bei Krankheit?", kind: "choice", options: [...YES_NO] },
      { key: "deputy", label: "Wer vertritt?", kind: "text", placeholder: "Vor- und Nachname", showIf: is("hasDeputy", "YES") },
      { key: "whoBooks", label: "Wer bucht die Belege im Programm?", kind: "choice", options: [...WHO] },
      { key: "whoChecks", label: "Wer prüft Rechnungen von Lieferanten, bevor sie bezahlt werden?", kind: "choice", options: [...WHO], hint: "Stimmen Leistung, Preis und Empfänger?" },
      { key: "whoPays", label: "Wer gibt Überweisungen frei?", kind: "choice", options: [...WHO] },
      {
        key: "trained",
        label: "Wurden alle eingewiesen, die mit Belegen arbeiten?",
        kind: "choice",
        options: [o("YES", "Ja"), o("PLANNED", "Noch nicht, das holen wir nach"), o("ALONE", "Ich arbeite allein")],
      },
    ],
  },
  {
    key: "eingang",
    title: "Wie kommen Belege an?",
    intro: "Vom Briefkasten bis ins Programm.",
    questions: [
      {
        key: "inWays",
        label: "Auf welchen Wegen kommen Belege?",
        kind: "multi",
        options: [o("PAPER", "Papier mit der Post"), o("RECEIPT", "Quittungen vor Ort (Tankstelle, Baumarkt)"), o("MAIL", "E-Mail"), o("PORTAL", "Download aus Kundenkonten und Portalen")],
      },
      { key: "whoOpens", label: "Wer öffnet die Post und die Mails?", kind: "choice", options: [...WHO] },
      { key: "openRhythm", label: "Wie oft wird nachgesehen?", kind: "choice", options: [o("DAILY", "Täglich"), o("SEVERAL", "Mehrmals in der Woche"), o("WEEKLY", "Einmal in der Woche"), o("RARE", "Seltener")] },
      {
        key: "captureDelay",
        label: "Wann ist ein Beleg spätestens im Programm?",
        kind: "choice",
        options: [o("SAME_DAY", "Am selben Tag"), o("WEEK", "Innerhalb einer Woche"), o("TEN_DAYS", "Innerhalb von 10 Tagen"), o("MONTH", "Erst am Monatsende"), o("LATER", "Später")],
        note: (a) => (is("captureDelay", "MONTH", "LATER")(a) ? "Das Finanzamt erwartet, dass Vorgänge ohne Bargeld in der Regel innerhalb von 10 Tagen festgehalten werden. Besprich den Ablauf mit deinem Steuerbüro." : null),
      },
      {
        key: "mailKeep",
        label: "Was passiert mit der E-Mail, an der eine Rechnung hing?",
        kind: "choice",
        options: [o("KEEP", "Sie bleibt im Postfach"), o("DELETE", "Sie wird gelöscht, die Rechnung liegt im Programm")],
        hint: "Steht in der Mail selbst etwas Wichtiges zur Rechnung, muss auch die Mail aufgehoben werden.",
        showIf: has("inWays", "MAIL"),
      },
    ],
  },
  {
    key: "scannen",
    title: "Papier und Scannen",
    intro: "Papier darf oft weg, wenn Scan, Kontrolle und Ablauf stimmen. Entscheide hier, wie es bei dir wirklich läuft.",
    questions: [
      { key: "scan", label: "Werden Papierbelege gescannt oder fotografiert?", kind: "choice", options: [o("ALL", "Ja, alle"), o("SOME", "Ja, einen Teil"), o("NO", "Nein, Papier bleibt Papier"), o("NONE", "Wir bekommen kein Papier")] },
      { key: "scanSomeText", label: "Welche Belege werden gescannt?", kind: "text", placeholder: "z. B. Quittungen und Rechnungen, keine Verträge", showIf: is("scan", "SOME") },
      { key: "scanWho", label: "Wer scannt?", kind: "choice", options: [...WHO], showIf: scans },
      { key: "scanWhen", label: "Wann wird gescannt?", kind: "choice", options: [o("RECEIPT", "Sofort beim Erhalt"), o("DAILY", "Täglich gesammelt"), o("WEEKLY", "Einmal in der Woche"), o("MONTHLY", "Einmal im Monat")], showIf: scans },
      { key: "scanDevice", label: "Womit wird gescannt?", kind: "multi", options: [o("PHONE", "Handy, direkt im Programm"), o("SCANNER", "Scanner oder Multifunktionsgerät")], showIf: scans },
      { key: "scanColor", label: "In Farbe?", kind: "choice", options: [o("COLOR", "Ja, in Farbe"), o("MIXED", "Farbe, wenn sie etwas bedeutet"), o("GREY", "Nein, schwarz-weiß oder grau")], showIf: scans, note: (a) => (is("scanColor", "GREY")(a) ? "Wenn Farbe auf einem Beleg etwas bedeutet, etwa rote Minusbeträge, muss der Scan farbig sein." : null) },
      { key: "scanCheck", label: "Wird jedes Bild geprüft?", kind: "choice", options: [o("EACH", "Ja, jedes Bild gleich nach der Aufnahme"), o("SAMPLE", "Nur Stichproben"), o("NO", "Nein")], hint: "Alles lesbar, alle Seiten da, nichts abgeschnitten?", showIf: scans },
      {
        key: "destroy",
        label: "Wird das Papier danach vernichtet?",
        kind: "choice",
        options: [o("NO", "Nein, es bleibt im Ordner"), o("YES", "Ja"), o("PART", "Teilweise")],
        showIf: scans,
        note: (a) => (is("destroy", "YES", "PART")(a) && !is("scanCheck", "EACH")(a) ? "Papier wegzuwerfen, ohne jedes Bild zu prüfen, ist riskant. Besser jedes Bild prüfen." : null),
      },
      { key: "destroyWhen", label: "Wann frühestens?", kind: "choice", options: [o("BACKUP", "Nach der Prüfung und der nächsten Sicherung"), o("MONTH", "Nach dem Abschluss des Monats"), o("YEAR", "Nach dem Jahresabschluss")], showIf: is("destroy", "YES", "PART") },
      { key: "destroyWho", label: "Wer vernichtet das Papier?", kind: "choice", options: [o("INHOUSE", "Wir selbst mit dem Aktenvernichter"), o("SERVICE", "Ein Entsorgungsbetrieb"), o("BIN", "Es kommt ins Altpapier")], showIf: is("destroy", "YES", "PART"), note: (a) => (is("destroyWho", "BIN")(a) ? "Auf Belegen stehen oft Namen und Adressen. Die gehören in den Aktenvernichter." : null) },
      {
        key: "keepPaper",
        label: "Welches Papier wird immer aufgehoben?",
        kind: "multi",
        options: [o("CONTRACT", "Verträge und Urkunden mit Unterschrift"), o("CUSTOMS", "Zollbelege"), o("ANNUAL", "Unterschriebene Jahresabschlüsse"), o("TAXCERT", "Steuerbescheinigungen"), o("WARRANTY", "Garantie- und Kfz-Unterlagen")],
        showIf: is("destroy", "YES", "PART"),
      },
      { key: "paperPlace", label: "Wo liegt das Papier, das aufgehoben wird?", kind: "text", placeholder: "z. B. Ordner im Büro, Schrank links, nach Monat sortiert", showIf: (a) => is("scan", "ALL", "SOME", "NO")(a) },
    ],
  },
  {
    key: "kasse",
    title: "Bargeld",
    intro: "Bei Bargeld schaut das Finanzamt besonders genau hin.",
    questions: [
      {
        key: "cash",
        label: "Gibt es Einnahmen oder Ausgaben in bar?",
        kind: "choice",
        options: [o("NO", "Nein"), o("PRIVATE", "Selten, einzelne Ausgaben werden privat ausgelegt"), o("BOOK", "Ja, mit dem Kassenbuch im Programm"), o("REGISTER", "Ja, mit einer elektronischen Kasse")],
      },
      { key: "cashPlace", label: "Wo steht die Kasse, und wer hat Zugriff?", kind: "text", placeholder: "z. B. Geldkassette im Büro, Schlüssel bei der Inhaberin", showIf: drawer },
      {
        key: "cashWhen",
        label: "Wann werden Bewegungen eingetragen?",
        kind: "choice",
        options: [o("AT_ONCE", "Sofort"), o("DAILY", "Am selben Tag"), o("LATER", "Später")],
        showIf: drawer,
        note: (a) => (is("cashWhen", "LATER")(a) ? "Bargeld muss jeden Tag festgehalten werden (§ 146 Abs. 1 AO)." : null),
      },
      { key: "cashCount", label: "Wie oft wird das Geld gezählt?", kind: "choice", options: [o("DAILY", "An jedem Tag mit Bewegungen"), o("WEEKLY", "Jede Woche"), o("MONTHLY", "Jeden Monat"), o("NEVER", "Gar nicht")], showIf: drawer },
      { key: "register", label: "Welche Kasse ist es?", kind: "text", placeholder: "Hersteller, Modell und Seriennummer", showIf: is("cash", "REGISTER") },
      { key: "registerTse", label: "Hat die Kasse eine TSE und ist sie beim Finanzamt gemeldet?", kind: "choice", options: [o("BOTH", "Ja, beides"), o("TSE", "TSE ja, gemeldet noch nicht"), o("NO", "Nein")], hint: "TSE ist die technische Sicherheitseinrichtung, die jeden Verkauf absichert.", showIf: is("cash", "REGISTER"), note: (a) => (is("registerTse", "TSE", "NO")(a) ? "Elektronische Kassen brauchen in aller Regel eine TSE und müssen gemeldet sein (§ 146a AO)." : null) },
    ],
  },
  {
    key: "sicherung",
    title: "Server und Sicherung",
    intro: "Wo liegen deine Daten, und was passiert, wenn das Gerät kaputtgeht?",
    questions: [
      { key: "hosting", label: "Wo läuft dieses Programm?", kind: "choice", options: [o("OFFICE", "Auf einem eigenen Gerät im Betrieb"), o("RENTED", "Auf einem gemieteten Server"), o("SERVICE", "Ein Dienstleister betreibt es für uns")] },
      { key: "hostName", label: "Wie heißt der Anbieter oder Dienstleister?", kind: "text", showIf: is("hosting", "RENTED", "SERVICE") },
      {
        key: "serverPlace",
        label: "In welchem Land steht das Gerät?",
        kind: "choice",
        options: [o("DE", "Deutschland"), o("EU", "Anderes EU-Land"), o("OTHER", "Außerhalb der EU")],
        note: (a) =>
          is("serverPlace", "OTHER")(a)
            ? "Dafür brauchst du in der Regel vorher eine Bewilligung vom Finanzamt (§ 146 Abs. 2b AO)."
            : is("serverPlace", "EU")(a)
              ? "Das ist erlaubt. Das Finanzamt muss aber jederzeit auf die Daten zugreifen können (§ 146 Abs. 2a AO)."
              : null,
      },
      { key: "dpa", label: "Gibt es mit dem Anbieter einen Vertrag zur Auftragsverarbeitung (AV-Vertrag)?", kind: "choice", options: [...YES_NO], showIf: is("hosting", "RENTED", "SERVICE"), hint: "Den bieten fast alle Anbieter im Kundenkonto an.", note: (a) => (is("dpa", "NO")(a) ? "Der Anbieter kann Kundendaten sehen. Dafür verlangt der Datenschutz einen solchen Vertrag (Art. 28 DSGVO)." : null) },
      { key: "backupRhythm", label: "Wie oft wird gesichert?", kind: "choice", options: [o("DAILY", "Täglich"), o("WEEKLY", "Jede Woche"), o("RARE", "Seltener"), o("NEVER", "Gar nicht")], note: (a) => (is("backupRhythm", "RARE", "NEVER")(a) ? "Gehen Daten verloren, kann die Buchführung verworfen werden. Richte eine tägliche Sicherung ein." : null) },
      { key: "backupWhere", label: "Wohin wird gesichert?", kind: "multi", options: [o("SAME", "Auf dasselbe Gerät"), o("SERVER", "Auf einen anderen Server oder in die Cloud"), o("DISK", "Auf eine externe Festplatte")], showIf: (a) => !is("backupRhythm", "NEVER")(a), note: (a) => (Array.isArray(a.backupWhere) && a.backupWhere.length === 1 && a.backupWhere[0] === "SAME" ? "Brennt oder stirbt das Gerät, ist auch die Sicherung weg. Lege eine zweite an einen anderen Ort." : null) },
      { key: "backupWho", label: "Wer prüft, ob die Sicherung geklappt hat?", kind: "text", showIf: (a) => !is("backupRhythm", "NEVER")(a) },
      { key: "restoreDone", label: "Wurde schon einmal geprüft, ob sich eine Sicherung zurückspielen lässt?", kind: "choice", options: [o("YES", "Ja"), o("NO", "Nein, noch nie")], showIf: (a) => !is("backupRhythm", "NEVER")(a) },
      { key: "restoreDate", label: "Wann zuletzt?", kind: "date", showIf: is("restoreDone", "YES") },
      { key: "emergency", label: "Wer hilft, wenn das Programm ausfällt?", kind: "text", placeholder: "Name oder Firma", hint: "Nur der Name, keine Zugangsdaten." },
    ],
  },
  {
    key: "steuerbuero",
    title: "Steuerbüro",
    intro: "Wer macht was, und wie kommen die Zahlen dorthin?",
    questions: [
      { key: "advisor", label: "Arbeitest du mit einem Steuerbüro?", kind: "choice", options: [...YES_NO] },
      { key: "advisorName", label: "Wie heißt das Steuerbüro?", kind: "text", showIf: is("advisor", "YES") },
      { key: "advisorTasks", label: "Was übernimmt das Steuerbüro?", kind: "multi", options: [o("BOOK", "Laufende Buchführung"), o("VAT", "Umsatzsteuer-Voranmeldung"), o("PAYROLL", "Lohnabrechnung"), o("YEAR", "Jahresabschluss oder EÜR"), o("TAX", "Steuererklärungen")], showIf: is("advisor", "YES") },
      { key: "advisorWay", label: "Wie bekommt es die Unterlagen?", kind: "multi", options: [o("DATEV", "DATEV-Datei aus dem Programm"), o("ACCESS", "Eigener Zugang zum Programm"), o("MAIL", "Auswertungen per E-Mail"), o("FORWARD", "Belege werden automatisch weitergeleitet"), o("PAPER", "Papierordner")], showIf: is("advisor", "YES") },
      { key: "advisorRhythm", label: "Wie oft?", kind: "choice", options: [o("MONTHLY", "Jeden Monat"), o("QUARTERLY", "Jedes Quartal"), o("YEARLY", "Einmal im Jahr")], showIf: is("advisor", "YES") },
      { key: "payroll", label: "Womit werden Löhne abgerechnet?", kind: "text", placeholder: "z. B. Steuerbüro, oder Name des Lohnprogramms", showIf: (a) => !is("staff", "ONE")(a), hint: "Löhne rechnet dieses Programm nicht ab." },
    ],
  },
  {
    key: "frueher",
    title: "Früheres Programm",
    intro: "Alte Daten müssen so lange lesbar bleiben, wie sie aufbewahrt werden müssen.",
    questions: [
      { key: "before", label: "Womit hast du vorher gearbeitet?", kind: "choice", options: [o("NONE", "Mit nichts, der Betrieb ist neu"), o("PAPER", "Mit Papier, Word oder Excel"), o("PROGRAM", "Mit einem anderen Programm")] },
      { key: "beforeName", label: "Wie hieß das Programm?", kind: "text", placeholder: "Name und Version, wenn bekannt", showIf: is("before", "PROGRAM") },
      { key: "beforeUntil", label: "Bis wann wurde damit gearbeitet?", kind: "date", showIf: is("before", "PROGRAM", "PAPER") },
      { key: "beforePlace", label: "Wo liegen die alten Unterlagen und Daten?", kind: "text", placeholder: "z. B. Export vom 31.12. auf dem Firmenlaufwerk, Ordner im Keller", showIf: is("before", "PROGRAM", "PAPER") },
      {
        key: "beforeAccess",
        label: "Lassen sich die alten Daten noch auswerten?",
        kind: "choice",
        options: [o("RUNNING", "Ja, das alte Programm läuft noch"), o("EXPORT", "Ja, als vollständiger Export (Tabellen, GDPdU oder DATEV)"), o("PDF", "Nur als PDF oder Ausdruck"), o("NO", "Nein")],
        showIf: is("before", "PROGRAM"),
        note: (a) => (is("beforeAccess", "PDF", "NO")(a) ? "Das Finanzamt darf die alten Daten auch auswerten, nicht nur ansehen. Frag den alten Anbieter nach einem vollständigen Export." : null),
      },
      { key: "beforeMoved", label: "Was wurde in dieses Programm übernommen?", kind: "multi", options: [o("CONTACTS", "Kunden und Lieferanten"), o("PRODUCTS", "Artikel"), o("BALANCES", "Anfangsbestände"), o("OPEN", "Offene Rechnungen"), o("NOTHING", "Nichts, es wurde neu begonnen")], showIf: is("before", "PROGRAM", "PAPER") },
    ],
  },
  {
    key: "kontrollen",
    title: "Deine Kontrollen",
    intro: "Vieles prüft das Programm selbst. Hier geht es um das, was ein Mensch nachsieht. Trag ein, was ihr wirklich macht.",
    questions: [
      { key: "controlWho", label: "Wer macht diese Kontrollen?", kind: "text", placeholder: "Vor- und Nachname" },
      { key: "cBank", label: "Alle Bankumsätze zugeordnet?", kind: "choice", options: [...HOW_OFTEN] },
      { key: "cReceipts", label: "Fehlen Belege zu Zahlungen?", kind: "choice", options: [...HOW_OFTEN] },
      { key: "cOpen", label: "Offene Rechnungen durchgesehen?", kind: "choice", options: [...HOW_OFTEN] },
      { key: "cClarify", label: "„Buchungen klären“ abgearbeitet?", kind: "choice", options: [...HOW_OFTEN] },
      { key: "cClose", label: "Monat geprüft und abgeschlossen?", kind: "choice", options: [...HOW_OFTEN] },
      { key: "cAudit", label: "Bereich „Prüfung“ angesehen?", kind: "choice", options: [...HOW_OFTEN], hint: "Sicherung, Speicherplatz und Änderungsprotokoll." },
      { key: "cUsers", label: "Zugänge und Rechte noch richtig?", kind: "choice", options: [...HOW_OFTEN], hint: "Ehemalige Mitarbeitende gesperrt?" },
      { key: "cRestore", label: "Zurückspielen einer Sicherung getestet?", kind: "choice", options: [...HOW_OFTEN] },
      { key: "onError", label: "Was passiert, wenn ein Fehler auffällt?", kind: "choice", options: [o("FIX_NOTE", "Er wird berichtigt und kurz notiert"), o("FIX", "Er wird berichtigt"), o("ADVISOR", "Wir klären ihn mit dem Steuerbüro")] },
    ],
  },
  {
    key: "ergaenzungen",
    title: "Ergänzungen",
    intro: "Freiwillig. Alles, was bei dir anders läuft und oben keinen Platz hatte. Keine Passwörter und keine Kundendaten.",
    questions: [
      { key: "add1", label: "Zu Kapitel 1: Betrieb und Belege", kind: "long", optional: true },
      { key: "add2", label: "Zu Kapitel 2: Abläufe", kind: "long", optional: true },
      { key: "add3", label: "Zu Kapitel 3: Technik", kind: "long", optional: true },
      { key: "add4", label: "Zu Kapitel 4: Betrieb des Programms", kind: "long", optional: true },
      { key: "add5", label: "Zu Kapitel 5: Kontrollen", kind: "long", optional: true },
      { key: "add6", label: "Zu Kapitel 6: Scannen", kind: "long", optional: true },
    ],
  },
];

export const QUESTIONS: readonly Question[] = STEPS.flatMap((s) => s.questions);
const BY_KEY = new Map(QUESTIONS.map((q) => [q.key, q]));

export const questionOf = (key: string): Question | undefined => BY_KEY.get(key);
export const stepIndex = (key: string): number => STEPS.findIndex((s) => s.key === key);

/**
 * Nur Antworten auf Fragen, die gerade gestellt werden. Haengt eine Frage an einer anderen, die selbst entfallen ist (erst "wird
 * gescannt", dann doch nicht), entfaellt auch sie.
 */
export function effectiveAnswers(a: Answers): Answers {
  let now = a;
  for (;;) {
    const kept = Object.entries(now).filter(([k]) => {
      const q = BY_KEY.get(k);
      return q !== undefined && (!q.showIf || q.showIf(now));
    });
    if (kept.length === Object.keys(now).length) return now;
    now = Object.fromEntries(kept);
  }
}

/** Sichtbare Fragen eines Schritts bei diesen Antworten. */
export const visibleQuestions = (step: Step, a: Answers): readonly Question[] => step.questions.filter((q) => !q.showIf || q.showIf(a));

const isOpen = (q: Question, a: Answers): boolean => {
  const v = a[q.key];
  return !q.optional && (v === undefined || v === null || v.length === 0);
};

/** Offene Angaben: sichtbare Pflichtfragen ohne Antwort oder mit "Weiss ich nicht". */
export function openQuestions(a: Answers): { step: Step; question: Question }[] {
  return STEPS.flatMap((step) => visibleQuestions(step, a).filter((q) => isOpen(q, a)).map((question) => ({ step, question })));
}

/** Erster Schritt, der noch nie gespeichert wurde; sonst der erste mit offenen Angaben; sonst der erste. */
export function resumeStep(a: Answers): number {
  const untouched = STEPS.findIndex((s) => visibleQuestions(s, a).some((q) => !q.optional && a[q.key] === undefined));
  if (untouched >= 0) return untouched;
  const open = STEPS.findIndex((s) => visibleQuestions(s, a).some((q) => isOpen(q, a)));
  return Math.max(open, 0);
}

/** Antwort als Text fuer Dokument und Aenderungsliste; null, wenn offen. */
export function answerText(key: string, a: Answers): string | null {
  const q = BY_KEY.get(key);
  const v = a[key];
  if (!q || v === undefined || v === null || v.length === 0) return null;
  const label = (x: string): string => q.options?.find((opt) => opt.value === x)?.label ?? x;
  if (Array.isArray(v)) return v.map(label).join(", ");
  if (q.kind === "date") return v.split("-").reverse().join(".");
  return label(v);
}
