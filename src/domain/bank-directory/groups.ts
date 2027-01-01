/**
 * Bankgruppen und die Anleitung zum Herunterladen der Umsaetze (rein, auch fuer Client-Komponenten). Die Namen der Knoepfe
 * unterscheiden sich je Bank etwas; genannt wird, was an der Oberflaeche der Gruppe ueblich ist.
 */
export const BANK_GROUPS = ["SPARKASSE", "VR", "COMMERZBANK", "DEUTSCHE", "ING", "DKB", "N26", "PAYPAL", "NEO", "OTHER"] as const;
export type BankGroup = (typeof BANK_GROUPS)[number];

/** Banken ohne eigene Bankleitzahl im Verzeichnis oder ohne FinTS, unter dem Namen, den Leute eintippen. */
export const NEO_BANKS: ReadonlyArray<{ name: string; words: string }> = [
  { name: "Qonto", words: "qonto olinda" },
  { name: "Revolut Business", words: "revolut" },
  { name: "Finom", words: "finom" },
  { name: "Holvi", words: "holvi" },
  { name: "Kontist", words: "kontist" },
  { name: "FYRST", words: "fyrst" },
  { name: "Wise", words: "wise transferwise" },
  { name: "bunq", words: "bunq" },
  { name: "Vivid Business", words: "vivid" },
  { name: "Tide", words: "tide" },
];

export function bankGroupOf(name: string, bankCode: string | null): BankGroup {
  const n = name.toLowerCase();
  if (n.includes("paypal")) return "PAYPAL";
  if (NEO_BANKS.some((b) => b.name !== "FYRST" && b.words.split(" ").some((w) => n.includes(w)))) return "NEO";
  if (/\bn26\b/.test(n)) return "N26";
  if (/sparkasse|landesbank|haspa/.test(n)) return "SPARKASSE";
  if (/volksbank|raiffeisen|vr[ -]?bank|genossenschaft|apotheker|apobank|sparda|psd bank|\bgls\b|ethikbank|dz bank|evangelische bank|spar- und darlehn/.test(n)) return "VR";
  if (/commerzbank|comdirect/.test(n)) return "COMMERZBANK";
  if (/deutsche bank|postbank|fyrst|norisbank/.test(n)) return "DEUTSCHE";
  if (/ing-diba|^ing\b/.test(n)) return "ING";
  if (/deutsche kreditbank|\bdkb\b/.test(n)) return "DKB";
  // Vierte Stelle der Bankleitzahl: 5 = Sparkassen, 6 und 9 = Genossenschaftsbanken.
  const kind = bankCode?.charAt(3);
  if (kind === "5") return "SPARKASSE";
  if (kind === "6" || kind === "9") return "VR";
  return "OTHER";
}

export interface FileGuide {
  steps: string[];
  /** Name des Formats, das gewaehlt werden soll. */
  format: string;
}

const GUIDES: Record<BankGroup, FileGuide> = {
  SPARKASSE: {
    steps: ["Melde dich im Online-Banking an und öffne die Umsätze deines Kontos.", "Wähle oben den Zeitraum und klicke auf „Export“.", "Wähle „CSV-CAMT V8“ und speichere die Datei."],
    format: "CSV-CAMT V8",
  },
  VR: {
    steps: ["Melde dich im OnlineBanking an und öffne die Umsätze deines Kontos.", "Wähle den Zeitraum und öffne das Menü mit den drei Punkten.", "Wähle „Exportieren“, dann „CAMT“ oder „CSV“, und speichere die Datei."],
    format: "CAMT oder CSV",
  },
  COMMERZBANK: {
    steps: ["Melde dich an und öffne die Umsätze deines Kontos.", "Stell den Zeitraum ein und klicke auf „Exportieren“ oder „CSV-Export“.", "Speichere die CSV-Datei."],
    format: "CSV",
  },
  DEUTSCHE: {
    steps: ["Melde dich an und öffne die Umsätze deines Kontos.", "Stell den Zeitraum ein.", "Klicke unter oder über der Liste auf „CSV“ und speichere die Datei."],
    format: "CSV",
  },
  ING: {
    steps: ["Melde dich am Computer an und öffne die Umsätze deines Girokontos.", "Stell den Zeitraum ein.", "Klicke beim Herunterladen auf „CSV“ und speichere die Datei."],
    format: "CSV",
  },
  DKB: {
    steps: ["Melde dich am Computer an und öffne die Umsätze deines Kontos.", "Stell den Zeitraum ein.", "Klicke auf das Symbol zum Herunterladen und speichere die CSV-Datei."],
    format: "CSV",
  },
  N26: {
    steps: ["Melde dich am Computer bei N26 an.", "Öffne den Bereich zum Herunterladen der Kontobewegungen und wähle den Zeitraum.", "Wähle „CSV“ und speichere die Datei."],
    format: "CSV",
  },
  PAYPAL: {
    steps: ["Melde dich am Computer bei PayPal an und öffne „Berichte“, dann „Aktivitäten herunterladen“.", "Wähle alle Transaktionen, den Zeitraum und das Format „CSV“, und erstelle den Bericht.", "Warte, bis der Bericht fertig ist, und lade ihn herunter."],
    format: "CSV",
  },
  NEO: {
    steps: ["Melde dich am Computer an und öffne die Umsätze oder Transaktionen.", "Wähle den Zeitraum und „Exportieren“ oder „Kontoauszug“.", "Nimm das Format „CSV“ und speichere die Datei."],
    format: "CSV",
  },
  OTHER: {
    steps: ["Melde dich im Online-Banking an und öffne die Umsätze deines Kontos.", "Suche „Exportieren“ oder „Herunterladen“ und wähle den Zeitraum.", "Nimm „CAMT“ (XML), wenn es das gibt, sonst „CSV“, und speichere die Datei."],
    format: "CAMT oder CSV",
  },
};

export function fileGuideFor(group: BankGroup): FileGuide {
  return GUIDES[group];
}
