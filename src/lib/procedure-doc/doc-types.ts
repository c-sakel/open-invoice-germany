/** Aufbau der Verfahrensdokumentation unabhaengig vom Ausgabeformat (PDF, Text fuer Word, Vorschau auf der Seite). */
export type DocBlock =
  | { t: "p"; text: string }
  | { t: "note"; text: string }
  | { t: "list"; items: readonly string[] }
  | { t: "kv"; rows: readonly (readonly [string, string])[] }
  | { t: "table"; columns: readonly { header: string; weight: number }[]; rows: readonly (readonly string[])[] };

export interface DocSection {
  /** "1.4"; leer bei Abschnitten ohne Nummer. */
  no: string;
  title: string;
  blocks: readonly DocBlock[];
}

export interface DocChapter {
  /** "1", "A"; leer beim Vorspann. */
  no: string;
  title: string;
  sections: readonly DocSection[];
}

export interface ProcedureDoc {
  title: string;
  company: string;
  address: string;
  /** "Fassung 3" bzw. "Entwurf"; steht auf jeder Seite. */
  versionLabel: string;
  draft: boolean;
  cover: readonly (readonly [string, string])[];
  chapters: readonly DocChapter[];
}

/** Platzhalter einer nicht beantworteten Frage; wird ueberall hervorgehoben. */
export const OPEN_TEXT = "Offen, noch zu klären";
