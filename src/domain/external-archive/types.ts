/** Zweites Archiv (S3): gemeinsame Typen, ohne Datenbank, auch fuer die Oberflaeche. */
import { ARCHIVE_SOURCE_NAMES } from "./source-names";

export type CopySource = (typeof ARCHIVE_SOURCE_NAMES)[number];
export type CopyStatus = "PENDING" | "STORED" | "FAILED" | "DAMAGED";
export type ArchiveLockMode = "COMPLIANCE" | "GOVERNANCE" | "NONE";

/** Warum eine einzelne Datei nicht abgelegt ist oder auffaellt. */
export const COPY_ERROR_TEXT: Readonly<Record<string, string>> = {
  LOCAL_MISSING: "Die Datei fehlt auf dem Server.",
  LOCAL_CHANGED: "Die Datei auf dem Server passt nicht mehr zu ihrer Prüfsumme.",
  TOO_LARGE: "Die Datei ist zu groß.",
  ANSWER_INVALID: "Der Speicher hat die Datei nicht angenommen.",
  NOT_FOUND: "Die Kopie ist im Speicher nicht mehr da.",
  RIGHTS_MISSING: "Der Speicher gibt die Kopie nicht heraus.",
  CHANGED: "Die Kopie im Speicher hat einen anderen Inhalt.",
  LOCK_GONE: "Die Kopie im Speicher ist nicht mehr wie geplant gesperrt.",
};
