import type { ArchiveProvider } from "@/schemas/external-archive";
import type { ArchiveLockMode } from "@/domain/external-archive/types";

interface ProviderSetup {
  name: string;
  endpoint: string;
  region: string;
  endpointHint: string;
  steps: readonly string[];
}

export const PROVIDER_SETUP: Readonly<Record<ArchiveProvider, ProviderSetup>> = {
  HETZNER: {
    name: "Hetzner",
    endpoint: "https://fsn1.your-objectstorage.com",
    region: "fsn1",
    endpointHint: "fsn1 steht für Falkenstein, nbg1 für Nürnberg, hel1 für Helsinki. Adresse und Region müssen zusammenpassen.",
    steps: [
      "Lege in der Hetzner Console unter Object Storage einen neuen, privaten Bucket an. Schalte dabei „Object Lock“ ein, nachträglich geht das nicht.",
      "Erzeuge dort einen S3-Zugangsschlüssel. Das Geheimnis wird nur einmal angezeigt.",
      "Schließe mit Hetzner den Vertrag zur Auftragsverarbeitung, falls du das noch nicht getan hast.",
    ],
  },
  AWS: {
    name: "Amazon S3",
    endpoint: "https://s3.eu-central-1.amazonaws.com",
    region: "eu-central-1",
    endpointHint: "eu-central-1 ist Frankfurt. Adresse und Region müssen zusammenpassen.",
    steps: [
      "Lege einen neuen, privaten Bucket in einer EU-Region an und schalte „Object Lock“ ein.",
      "Lege einen eigenen Benutzer nur für diesen Bucket an. Er braucht PutObject, PutObjectRetention, GetObject, GetObjectVersion, GetObjectRetention und GetBucketObjectLockConfiguration, aber kein Recht zum Löschen.",
      "Erzeuge für diesen Benutzer einen Zugangsschlüssel.",
    ],
  },
  OTHER: {
    name: "Anderer Anbieter",
    endpoint: "",
    region: "",
    endpointHint: "Die Adresse des S3-Zugangs, ohne den Namen des Buckets.",
    steps: [
      "Der Speicher muss S3 sprechen und „Object Lock“ können. Am besten steht er in der EU und nicht am selben Ort wie dieses Programm.",
      "Lege einen neuen, privaten Bucket mit eingeschaltetem „Object Lock“ an.",
      "Erzeuge einen Zugangsschlüssel nur für diesen Bucket, möglichst ohne Recht zum Löschen.",
    ],
  },
};

export const LOCK_TEXT: Readonly<Record<ArchiveLockMode, { label: string; hint: string; short: string }>> = {
  COMPLIANCE: { label: "Streng (empfohlen)", hint: "Bis zum Ende der Aufbewahrungsfrist kann niemand eine Datei löschen oder ersetzen, auch du und der Anbieter nicht.", short: "Streng gesperrt" },
  GOVERNANCE: { label: "Mit Ausnahme", hint: "Wie streng, aber wer beim Anbieter ein besonderes Recht hat, kann die Sperre aufheben. Gut zum Ausprobieren.", short: "Gesperrt, mit Ausnahme" },
  NONE: { label: "Ohne Löschschutz", hint: "Nur eine zweite Kopie. Wer den Zugang hat, kann sie löschen.", short: "Nicht gesperrt" },
};
