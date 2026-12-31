/**
 * Bewertung und Texte zum Speicherplatz (rein): gemeinsame Grundlage fuer den Waechter, die
 * Benachrichtigung und die Seite Einstellungen, Pruefung.
 */
export const GB = 1024 ** 3;

export type DiskVolume = "archive" | "attachments";

/** Ein Datentraeger mit den darauf liegenden Verzeichnissen der Anwendung. */
export interface DiskState {
  volumes: DiskVolume[];
  freeBytes: number;
  totalBytes: number;
  /** Von den Dateien der Anwendung belegt; null = nicht ermittelbar oder nicht ermittelt. */
  ownBytes: number | null;
  /** false = `ownBytes` ist eine Untergrenze. */
  ownComplete: boolean;
}

/**
 * Unterhalb dieses freien Platzes wird gewarnt: 15 % des Datentraegers, hoechstens 5 GB (grosse Platten
 * warnen nicht mehr bei 100 GB frei) und mindestens 1 GB (kleine Datentraeger). Auf Datentraegern unter
 * 2 GB gilt statt 1 GB die Haelfte, sonst stuende die Warnung dort dauerhaft an.
 */
export function minFreeBytes(totalBytes: number): number {
  return Math.max(Math.min(totalBytes * 0.15, 5 * GB), Math.min(GB, totalBytes * 0.5));
}

export function isDiskLow(d: { freeBytes: number; totalBytes: number }): boolean {
  return d.totalBytes > 0 && d.freeBytes < minFreeBytes(d.totalBytes);
}

/** Groesse in MB bzw. GB (1024er-Schritte, deutsche Schreibweise): "960 MB", "8 GB", "1,2 GB", "unter 1 MB". */
export function formatBytes(bytes: number): string {
  const mb = bytes / 1024 ** 2;
  if (mb < 1) return bytes === 0 ? "0 MB" : "unter 1 MB";
  // Ab 1000 MB in GB, damit nie "1.023 MB" erscheint.
  if (mb < 1000) return `${Math.floor(mb)} MB`;
  return `${new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 }).format(bytes / GB)} GB`;
}

const VOLUME_TEXT: Record<DiskVolume, string> = { archive: "dem Belegarchiv", attachments: "den Anhängen" };

/** "Datenträger mit dem Belegarchiv und den Anhängen". */
export function diskLabel(d: DiskState): string {
  return `Datenträger mit ${d.volumes.map((v) => VOLUME_TEXT[v]).join(" und ")}`;
}

/** Belegter Platz und Anteil der eigenen Dateien als Satz; leer, wenn der Anteil nicht ermittelt wurde. */
export function ownUsageText(d: DiskState): string {
  if (d.ownBytes === null) return "";
  return `Belegt oder reserviert sind ${formatBytes(d.totalBytes - d.freeBytes)}, davon ${d.ownComplete ? "" : "mindestens "}${formatBytes(d.ownBytes)} durch die Dateien dieses Programms.`;
}

/** Weniger als ein Viertel des belegten Platzes stammt von den Dateien der Anwendung. */
export function isMostlyForeign(d: DiskState): boolean {
  return d.ownBytes !== null && d.ownComplete && d.ownBytes < (d.totalBytes - d.freeBytes) / 4;
}

/** Rat zum Engpass: bei kleinem Eigenanteil aufraeumen, sonst erweitern. */
export function diskAdvice(d: DiskState): string {
  if (isMostlyForeign(d)) {
    return "Der größte Teil kommt von anderem, z. B. vom Betriebssystem, der Datenbank, Sicherungen oder alten Container-Images. Bei Betrieb mit Docker entfernt der Befehl „docker image prune“ auf dem Server alte Images früherer Updates. Reicht das nicht, den Speicher erweitern.";
  }
  return "Bitte den Speicher erweitern, bevor Dokumente nicht mehr abgelegt werden können.";
}

/** Titel und Text der Benachrichtigung `DISK_LOW`. */
export function diskLowMessage(d: DiskState): { title: string; body: string } {
  return {
    title: `Speicherplatz knapp: ${formatBytes(d.freeBytes)} von ${formatBytes(d.totalBytes)} frei`,
    body: [`Betroffen ist der ${diskLabel(d)}.`, ownUsageText(d), diskAdvice(d)].filter((t) => t !== "").join(" "),
  };
}
