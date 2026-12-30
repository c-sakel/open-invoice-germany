/**
 * Amazon ohne Business-Konto: Eine mitgelieferte Browser-Erweiterung liest die Bestellseite, die der Nutzer selbst
 * geoeffnet hat, und schickt die Rechnungen der angehakten Bestellungen hierher. Diese Anwendung verbindet sich nie mit
 * Amazon und kennt weder Passwort noch Sitzung.
 *
 * Fuer Privatkonten gibt es keine offizielle Schnittstelle (die Document API gilt nur fuer Amazon Business). Die Adresse
 * der Rechnungsliste stammt aus dem Projekt alexdlaird/amazon-orders (MIT, Pull Request 148, mit amazon.de geprueft).
 */
import type { ReceiptPushPlugin } from "./types";

export const amazonBrowserPlugin: ReceiptPushPlugin = {
  kind: "PUSH",
  id: "amazon-browser",
  name: "Amazon (Browser-Erweiterung)",
  summary: "Übernimmt Rechnungen aus deinem normalen Amazon-Konto. Du hakst in Chrome die geschäftlichen Bestellungen an, private bleiben draußen.",
  docsUrl: "https://www.amazon.de/your-orders/orders",
  fields: [],
  credentialKeys: [],
  sinceLabel: "",
  sinceHelp: "",
  setupSteps: [
    "Erweiterung herunterladen und entpacken.",
    "In Chrome chrome://extensions öffnen, den Entwicklermodus einschalten, „Entpackte Erweiterung laden“ wählen und den Ordner angeben.",
    "Hier einen Schlüssel erzeugen und ihn mit der Adresse {origin} in der Erweiterung eintragen.",
    "Bei Amazon „Meine Bestellungen“ öffnen, auf das Symbol der Erweiterung klicken, Bestellungen anhaken und übertragen.",
  ],
  notice: "Die Amazon-Nutzungsbedingungen erlauben keine Programme, die Daten automatisch auslesen. Die Erweiterung arbeitet deshalb nur auf deinen Klick und nur mit den angehakten Bestellungen. Ob du sie nutzt, entscheidest du.",
  extension: { dir: "amazon", files: ["manifest.json", "background.js", "page.js", "panel.html", "panel.css", "panel.js"], downloadName: "openinvoice-amazon-erweiterung.zip" },
  externalId: /^(?:\d{3}|[A-Z]\d{2})-\d{7}-\d{7}:[a-z0-9-]{1,60}$/,
};
