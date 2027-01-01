/** S3-Anbindung: gemeinsame Typen. Fehler nur als Code, nie mit dem Inhalt der Antwort. */

export type S3ErrorCode =
  | "ADDRESS_INVALID"
  | "NETWORK_BLOCKED"
  | "NETWORK_FAILED"
  | "TIMEOUT"
  | "TOO_LARGE"
  | "REDIRECT"
  | "LOGIN_FAILED"
  | "KEY_UNREADABLE"
  | "CLOCK_SKEW"
  | "RIGHTS_MISSING"
  | "BUCKET_MISSING"
  | "NOT_FOUND"
  | "LOCK_MISSING"
  | "REGION_WRONG"
  | "BUSY"
  | "ANSWER_INVALID";

/** Betrifft die Verbindung als Ganzes, nicht die einzelne Datei: der Lauf hoert auf und versucht es spaeter wieder. */
const CONNECTION: ReadonlySet<S3ErrorCode> = new Set(["ADDRESS_INVALID", "NETWORK_BLOCKED", "NETWORK_FAILED", "TIMEOUT", "REDIRECT", "LOGIN_FAILED", "KEY_UNREADABLE", "CLOCK_SKEW", "RIGHTS_MISSING", "BUCKET_MISSING", "LOCK_MISSING", "REGION_WRONG", "BUSY"]);

export class S3Error extends Error {
  constructor(readonly code: S3ErrorCode) {
    super(code);
    this.name = "S3Error";
  }
  get connection(): boolean {
    return CONNECTION.has(this.code);
  }
}

export const S3_ERROR_TEXT: Readonly<Record<S3ErrorCode, string>> = {
  ADDRESS_INVALID: "Die Adresse stimmt nicht. Sie beginnt mit https:// und enthält weder den Namen des Buckets noch einen Pfad.",
  NETWORK_BLOCKED: "Diese Adresse ist hier nicht erlaubt.",
  NETWORK_FAILED: "Der Speicher ist gerade nicht erreichbar. Prüfe die Adresse oder versuch es später noch einmal.",
  TIMEOUT: "Der Speicher antwortet nicht rechtzeitig.",
  TOO_LARGE: "Die Antwort des Speichers ist zu groß.",
  REDIRECT: "Der Speicher leitet auf eine andere Adresse um. Prüfe Adresse und Region.",
  LOGIN_FAILED: "Der Zugangsschlüssel oder das Geheimnis stimmt nicht.",
  KEY_UNREADABLE: "Der gespeicherte Zugang lässt sich nicht mehr lesen. Bitte trage ihn noch einmal ein.",
  CLOCK_SKEW: "Die Uhr des Servers geht falsch. Der Speicher lehnt die Anmeldung deshalb ab.",
  RIGHTS_MISSING: "Der Zugang hat nicht genug Rechte für diesen Bucket.",
  BUCKET_MISSING: "Diesen Bucket gibt es dort nicht.",
  NOT_FOUND: "Die Datei ist im Speicher nicht vorhanden.",
  LOCK_MISSING: "Der Bucket lässt keinen Löschschutz zu. Meist muss man „Object Lock“ schon beim Anlegen des Buckets einschalten.",
  REGION_WRONG: "Die Region passt nicht zum Bucket.",
  BUSY: "Der Speicher ist gerade überlastet.",
  ANSWER_INVALID: "Der Speicher hat unerwartet geantwortet.",
};

export type LockMode = "COMPLIANCE" | "GOVERNANCE";

export interface ObjectLock {
  mode: LockMode;
  until: Date;
}

export interface S3Request {
  method: "GET" | "PUT" | "HEAD" | "DELETE";
  path: string;
  search: string;
  headers: Readonly<Record<string, string>>;
  body: Buffer | null;
  maxBytes: number;
}

export interface S3Response {
  status: number;
  headers: Readonly<Record<string, string>>;
  body: Buffer;
}

/** Netzpunkt; in Tests durch eine Attrappe ersetzbar. */
export type S3Transport = (req: S3Request) => Promise<S3Response>;

export interface S3Target {
  /** https://rechner[:port] */
  endpoint: string;
  region: string;
  bucket: string;
}

export interface ObjectInfo {
  size: number;
  versionId: string | null;
  lock: ObjectLock | null;
}
