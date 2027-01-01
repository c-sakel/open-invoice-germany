import { redirect } from "next/navigation";

/** Webhooks stehen jetzt unter "API & Verbindungen"; alte Lesezeichen und Benachrichtigungen fuehren dorthin. */
export default function WebhooksRedirect(): never {
  redirect("/einstellungen/api/webhooks");
}
