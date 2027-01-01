/**
 * Kontoauszug als Buchungsbeleg im write-once-Belegarchiv (nur bei eingeschalteter Buchhaltung).
 * Ablage unter `bank-statements/<orgId>/<jjjj>/<sha256>.xml`, `.csv` oder `.json` (Abruf ueber einen Dienst; Inhaltsadresse): gleicher Inhalt = bereits vorhanden ok,
 * abweichender Inhalt unter demselben Namen -> Fehler. Fehler werden als `BankStatementArchiveError` gemeldet
 * (feste Meldung ohne Pfad/Inhalt); der Import bricht dann ab (fail-closed).
 */
import { describeError } from "@/lib/safe-error";
import { sha256Hex, writeArchiveFile } from "@/lib/archive/storage";

export interface ArchivedStatement {
  sha256: string;
  /** Relativ zum Archivverzeichnis. */
  path: string;
  size: number;
}

export class BankStatementArchiveError extends Error {
  readonly status = 500;
  constructor() {
    super("Der Kontoauszug konnte nicht im Belegarchiv abgelegt werden. Der Import wurde abgebrochen.");
    this.name = "BankStatementArchiveError";
  }
}

const ORG_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SHA_RE = /^[0-9a-f]{64}$/;

export type StatementFileType = "xml" | "csv" | "json";

export function statementArchivePath(orgId: string, year: number, sha256: string, type: StatementFileType = "xml"): string {
  if (!ORG_ID_RE.test(orgId) || !Number.isInteger(year) || year < 1000 || year > 9999 || !SHA_RE.test(sha256)) {
    throw new BankStatementArchiveError();
  }
  return `bank-statements/${orgId}/${year}/${sha256}.${type}`;
}

/** Legt die Auszugsdatei (Originalbytes) write-once ab; `created` = neu geschrieben. */
export async function archiveStatementFile(orgId: string, bytes: Uint8Array, year: number, type: StatementFileType = "xml"): Promise<ArchivedStatement & { created: boolean }> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sha256 = sha256Hex(buf);
  const path = statementArchivePath(orgId, year, sha256, type);
  try {
    const created = await writeArchiveFile(path, buf);
    return { sha256, path, size: buf.length, created };
  } catch (e) {
    console.error("Kontoauszug: Archivierung fehlgeschlagen", describeError(e));
    throw new BankStatementArchiveError();
  }
}
