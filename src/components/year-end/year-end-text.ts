/** Texte und Ziele der Checkliste zum Jahreswechsel (rein, ohne Server). */
import type { YearEndItem, YearEndKey } from "@/domain/year-end/checklist";
import { formatIsoDayDe } from "@/lib/iso-day";

export const YEAR_END_SECTIONS: readonly { title: string; keys: readonly YearEndKey[] }[] = [
  { title: "Rechnungen", keys: ["DRAFTS", "INCOME_DRAFTS", "OVERDUE", "PRICES"] },
  { title: "Belege und Zahlungen", keys: ["RECEIPTS", "SUPPLIERS_UNPAID", "PAYMENTS", "MISSING_RECEIPTS", "CASH", "TRAVEL", "STOCK"] },
  { title: "Steuern", keys: ["WITHDRAWAL", "DEPRECIATION", "VAT_RETURNS", "OSS_RETURNS", "EXTENSION", "TAX_RETURNS"] },
  { title: "Neues Jahr und Archiv", keys: ["NEW_YEAR", "BACKUP", "ARCHIVE_EXPORT"] },
];

export interface YearEndText {
  title: string;
  text: string;
  href: string;
  button: string;
  /** Dieses Geschäftsjahr fehlt noch: Knopf zum Anlegen direkt am Punkt. */
  createYear?: number;
}

const n = (count: number, one: string, many: string): string => (count === 1 ? `1 ${one}` : `${count} ${many}`);

export function yearEndText(item: YearEndItem, year: number, accounting: boolean): YearEndText {
  const { count, state } = item;
  const end = `${year}-12-31`;
  const next = year + 1;
  const clear = count === 0;
  switch (item.key) {
    case "DRAFTS":
      return {
        title: "Entwürfe fertig machen",
        text: clear ? "Keine alten Entwürfe mehr da." : `${n(count, "Rechnung ist", "Rechnungen sind")} noch ein Entwurf. Stell sie fertig oder lösche sie.`,
        href: `/rechnungen?status=draft&to=${end}`,
        button: "Entwürfe ansehen",
      };
    case "INCOME_DRAFTS":
      return {
        title: "Hochgeladene Einnahmen prüfen",
        text: clear ? "Alle Einnahmen sind geprüft." : `${n(count, "Einnahme ist", "Einnahmen sind")} noch ein Entwurf und ${count === 1 ? "zählt" : "zählen"} nicht mit. Sieh die Angaben an und ${accounting ? "buch sie" : "übernimm sie"}.`,
        href: "/einnahmen?status=draft",
        button: "Einnahmen ansehen",
      };
    case "OVERDUE":
      return {
        title: "Überfällige Rechnungen klären",
        text: clear ? "Keine Rechnung ist überfällig." : `${n(count, "Rechnung ist", "Rechnungen sind")} noch nicht bezahlt. Frag nach oder schick eine Mahnung.`,
        href: `/rechnungen?status=overdue&to=${end}`,
        button: "Rechnungen ansehen",
      };
    case "PRICES":
      return {
        title: `Preise für ${next} prüfen`,
        text: "Sollen deine Preise steigen? Denk auch an Rechnungen, die von allein wiederkommen.",
        href: "/abos",
        button: "Wiederkehrende ansehen",
      };
    case "RECEIPTS":
      return {
        title: accounting ? "Belege buchen" : "Belege prüfen",
        text: clear ? "Alle Belege sind erledigt." : `${n(count, "Beleg ist", "Belege sind")} noch nicht ${accounting ? "gebucht" : "geprüft"}.`,
        href: accounting ? "/eingang" : "/eingang?tab=NEW",
        button: "Belege ansehen",
      };
    case "SUPPLIERS_UNPAID":
      return {
        title: "Belege ohne Zahlung",
        text: clear ? "Alle Belege sind bezahlt." : `Bei ${n(count, "Beleg", "Belegen")} fehlt noch die Zahlung. Bezahl sie oder ordne die Zahlung zu.`,
        href: "/buchhaltung/ueberweisungen",
        button: "Offene Belege ansehen",
      };
    case "PAYMENTS":
      return {
        title: "Zahlungen zuordnen",
        text: clear ? "Alle Zahlungen vom Konto sind zugeordnet." : `${n(count, "Zahlung vom Konto ist", "Zahlungen vom Konto sind")} noch nicht zugeordnet.`,
        href: "/bankabgleich",
        button: "Zahlungen ansehen",
      };
    case "MISSING_RECEIPTS":
      return {
        title: "Zahlungen ohne Beleg",
        text: clear ? "Zu jeder Zahlung ist ein Beleg da." : `Zu ${n(count, "Zahlung", "Zahlungen")} fehlt noch der Beleg.`,
        href: "/buchhaltung/belege-fehlen",
        button: "Fehlende Belege ansehen",
      };
    case "CASH":
      return {
        title: "Kasse zählen",
        text:
          state === "LATER"
            ? `Zähl die Kasse am 31.12.${year} nach der letzten Einnahme.`
            : clear
              ? "Die Kasse ist gezählt."
              : `${n(count, "Kasse ist", "Kassen sind")} nach der letzten Buchung des Jahres noch nicht gezählt.`,
        href: "/buchhaltung/kasse",
        button: "Zur Kasse",
      };
    case "TRAVEL":
      return {
        title: "Fahrten und Reisen nachtragen",
        text: `Sind alle Fahrten und Reisen aus ${year} eingetragen und gebucht?`,
        href: `/buchhaltung/fahrten?jahr=${year}`,
        button: "Fahrten ansehen",
      };
    case "STOCK":
      return {
        title: "Lager zählen",
        text: "Zähl am Jahresende, was da ist, und trag den Bestand ein.",
        href: "/lager",
        button: "Zum Lager",
      };
    case "WITHDRAWAL":
      return {
        title: "Private Nutzung buchen",
        text: clear
          ? "Nutzt du Auto, Telefon oder Ware aus der Firma auch privat? Dann buch den privaten Anteil. Sonst hak den Punkt ab."
          : `${n(count, "Buchung", "Buchungen")} für ${year} gefunden. Schau kurz, ob nichts fehlt.`,
        href: "/buchhaltung/wertabgabe",
        button: "Zur Wertabgabe",
      };
    case "DEPRECIATION":
      if (item.detail === "ASSET_CANDIDATES")
        return {
          title: "Anlagen anlegen",
          text: `${n(count, "gekauftes Gerät ist", "gekaufte Geräte sind")} noch nicht als Anlage erfasst. Danach kommt die Abschreibung.`,
          href: "/buchhaltung/anlagen",
          button: "Zu den Anlagen",
        };
      return {
        title: "Abschreibung buchen",
        text: clear
          ? `Für ${year} ist nichts mehr abzuschreiben.`
          : state === "LATER"
            ? `Für ${n(count, "Anlage", "Anlagen")}. Das geht ab dem 30.12.${year}.`
            : `Für ${n(count, "Anlage", "Anlagen")} fehlt noch die Abschreibung ${year}.`,
        href: `/buchhaltung/anlagen/afa?year=${year}`,
        button: "Zur Abschreibung",
      };
    case "VAT_RETURNS":
      return {
        title: "Umsatzsteuer melden",
        text:
          count > 0
            ? `${n(count, "Voranmeldung ist", "Voranmeldungen sind")} noch offen.${item.vat ? ` ${item.vat.overdue ? "Die älteste war fällig" : "Die nächste ist fällig"} am ${formatIsoDayDe(item.vat.due)}.` : ""}`
            : state === "LATER"
              ? `Bisher ist alles gemeldet. Die letzte Meldung für ${year} kommt nach dem Jahresende.`
              : `Alle Voranmeldungen für ${year} sind als gemeldet markiert.`,
        href: item.vat ? `/buchhaltung/umsatzsteuer?year=${item.vat.year}&period=${item.vat.period}` : "/buchhaltung/umsatzsteuer",
        button: "Zur Umsatzsteuer",
      };
    case "OSS_RETURNS":
      return {
        title: "OSS-Meldung abgeben",
        text:
          count > 0
            ? `${n(count, "Meldung ist", "Meldungen sind")} noch offen.${item.oss ? ` ${item.oss.overdue ? "Die älteste war fällig" : "Die nächste ist fällig"} am ${formatIsoDayDe(item.oss.due)}.` : ""}`
            : state === "LATER"
              ? `Bisher ist alles gemeldet. Die letzte Meldung für ${year} kommt nach dem Jahresende.`
              : `Die Meldungen für ${year} sind als abgegeben markiert.`,
        href: item.oss ? `/buchhaltung/oss?year=${item.oss.year}&quarter=${item.oss.quarter}` : "/buchhaltung/oss",
        button: "Zur OSS-Meldung",
      };
    case "EXTENSION": {
      const title = `Mehr Zeit für die Umsatzsteuer ${next}`;
      if (item.detail === "NEXT_YEAR_MISSING")
        return { title, text: `Leg zuerst das Geschäftsjahr ${next} an. Die Dauerfristverlängerung kommt aus ${year} mit.`, href: "/einstellungen/buchhaltung", button: "Zu den Einstellungen", createYear: next };
      if (item.detail === "EXTENSION_OFF")
        return {
          title,
          text: "Mit der Dauerfristverlängerung hast du für jede Voranmeldung einen Monat länger Zeit. Du beantragst sie über ELSTER. Brauchst du sie nicht, hak den Punkt ab.",
          href: "/einstellungen/buchhaltung",
          button: "Zu den Einstellungen",
        };
      return {
        title,
        text:
          item.detail === "PREPAYMENT"
            ? `Melde die Sondervorauszahlung ${next}${item.day ? ` bis zum ${formatIsoDayDe(item.day)}` : ""}.${state === "LATER" ? " Das geht ab Januar." : ""}`
            : "Die Dauerfristverlängerung ist eingestellt.",
        href: `/buchhaltung/auswertungen/umsatzsteuer?year=${next}`,
        button: "Zur Umsatzsteuer",
      };
    }
    case "TAX_RETURNS":
      return {
        title: `Steuererklärung ${year} vorbereiten`,
        text: "Sieh dir deinen Gewinn an und gib die Zahlen in ELSTER ein oder schick sie deiner Steuerberatung.",
        href: accounting ? `/buchhaltung/auswertungen/euer?year=${year}` : "/buchhaltung/uebersicht",
        button: "Zahlen ansehen",
      };
    case "NEW_YEAR":
      return {
        title: `Geschäftsjahr ${next} anlegen`,
        text: clear
          ? `Das Geschäftsjahr ${next} ist da. Prüf kurz, ob die Versteuerung noch passt.`
          : `Es entsteht ab Dezember von selbst, mit den Einstellungen von ${year}. Du kannst es auch gleich anlegen.`,
        href: "/einstellungen/buchhaltung",
        button: "Zu den Einstellungen",
        ...(clear ? {} : { createYear: next }),
      };
    case "BACKUP":
      return {
        title: "Datensicherung prüfen",
        text: item.manual
          ? "Ob gesichert wird, ist hier nicht zu sehen. Schau nach, ob es eine aktuelle Sicherung an einem anderen Ort gibt."
          : clear
            ? `Letzte Sicherung am ${item.day ? formatIsoDayDe(item.day) : "heutigen Tag"}.`
            : item.day
              ? `Die letzte Sicherung ist vom ${formatIsoDayDe(item.day)}. Das ist zu lange her.`
              : "Es ist keine Sicherung zu finden.",
        href: "/einstellungen/pruefung",
        button: "Sicherung ansehen",
      };
    case "ARCHIVE_EXPORT":
      return {
        title: `Daten ${year} fürs Archiv sichern`,
        text: "Erstelle am Schluss das Paket mit allen Rechnungen und Daten des Jahres, lade es herunter und bewahre es gut auf.",
        href: `/einstellungen/pruefung/export?jahr=${year}`,
        button: "Zum Paket",
      };
  }
}
