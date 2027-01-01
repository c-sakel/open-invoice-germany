/** Vorbelegung der E-Mail an die Steuerberatung. Rein: die Vorschau im Browser und die Automatik schreiben denselben Text. */
import { resultPeriodLabel, type ResultPeriod } from "../bwa/period";

export function advisorMailText(company: string, files: readonly { label: string }[], period: ResultPeriod, year: number): { subject: string; text: string } {
  const when = resultPeriodLabel(period, year);
  return {
    subject: `Auswertungen ${when}, ${company}`.slice(0, 200),
    text: ["Guten Tag,", "", `anbei die Auswertungen für ${period === "YEAR" || period.startsWith("Q") ? `das ${when}` : when}:`, ...files.map((f) => `- ${f.label}`), "", "Die Zahlen sind vorläufig. Bei Fragen melden Sie sich gern.", "", "Freundliche Grüße", company].join("\n"),
  };
}
