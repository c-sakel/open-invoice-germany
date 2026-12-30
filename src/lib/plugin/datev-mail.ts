/**
 * Weitergabe an DATEV Unternehmen online per „DATEV Upload Mail“: jeder Beleg als eigene E-Mail mit einem Anhang.
 *
 * Quellen: DATEV-Community „E-Rechnung (XML-Datei) via upload mail“ und „Limitierungen DATEV Upload Mail“ (angenommen
 * werden nur PDF und TIFF bis 20 MB; reine XML-Rechnungen auch kuenftig nicht). Fotos (JPEG) werden deshalb in ein PDF
 * gelegt; XML und PNG werden nicht gesendet, sondern als nicht weitergegeben ausgewiesen.
 */
import { jpegSanitize } from "@/lib/images/jpeg-info";
import { jpegsToPdf } from "@/lib/images/jpeg-pdf";
import type { ReceiptTargetPlugin } from "./types";

const APPROVED = ["APPROVED", "PAID"] as const;
const CHECKED = ["CHECKED", ...APPROVED] as const;
const ANY = ["NEW", ...CHECKED] as const;

export const datevMailPlugin: ReceiptTargetPlugin = {
  kind: "TARGET",
  id: "datev-upload-mail",
  name: "DATEV Upload Mail",
  summary: "Leitet Belege automatisch per E-Mail an DATEV Unternehmen online weiter, jeden Beleg genau einmal.",
  docsUrl: "https://apps.datev.de/knowledge/redirects/v1/hilfe/1007550",
  fields: [
    { key: "address", label: "Upload-Mail-Adresse", type: "secret", required: true, maxLength: 254, pattern: /^[^\s@,;:<>"()]+@(?:[a-z0-9-]+\.)*datev\.de$/i, help: "Die Adresse ist wie ein Passwort: Wer sie kennt, kann Belege einliefern. Sie wird verschlüsselt gespeichert und nie angezeigt." },
    { key: "trigger", label: "Weiterleiten", type: "select", required: true, maxLength: 20, defaultValue: "APPROVED", options: [{ value: "APPROVED", label: "nach der Freigabe" }, { value: "CHECKED", label: "nach der Prüfung" }, { value: "ANY", label: "sofort nach dem Eingang" }], help: "Abgelehnte Belege werden nie weitergeleitet." },
    { key: "channel", label: "Welche Belege", type: "select", required: true, maxLength: 20, defaultValue: "ALL", options: [{ value: "ALL", label: "alle Belege" }, { value: "PLUGIN", label: "nur von Plugins abgerufene" }], help: "Leitet schon ein anderes Programm Belege an DATEV weiter, wähle so, dass kein Beleg doppelt ankommt." },
  ],
  credentialKeys: ["address"],
  sinceLabel: "Eingegangen ab",
  sinceHelp: "Leer: ab dem Tag des Einschaltens. Belege, die vor diesem Tag eingegangen sind, werden nicht weitergeleitet.",
  setupSteps: [
    "In DATEV Unternehmen online die Upload-Mail-Adresse für Rechnungseingang einrichten oder nachsehen.",
    "Dort die Absenderadresse aus Einstellungen → E-Mail als erlaubten Absender eintragen.",
    "Die Adresse hier eintragen, speichern und einschalten.",
  ],
  recipient: (config) => config.address ?? "",
  statuses: (config) => (config.trigger === "ANY" ? ANY : config.trigger === "CHECKED" ? CHECKED : APPROVED),
  channel: (config) => (config.channel === "PLUGIN" ? "PLUGIN" : null),
  convert(file) {
    if (file.mime === "application/pdf") return file.bytes;
    if (file.mime !== "image/jpeg") return null;
    const jpeg = Buffer.from(file.bytes);
    return jpegSanitize(jpeg) === null ? null : jpegsToPdf([jpeg]);
  },
};
