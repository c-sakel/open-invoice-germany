/** Ereignisse und Zustellstatus in Worten, nach Arbeitsgebiet gruppiert (Anlegen und Aendern eines Webhooks). */
export const WEBHOOK_EVENT_GROUPS: readonly { label: string; events: Readonly<Record<string, string>> }[] = [
  { label: "Rechnungen", events: { "invoice.finalized": "Rechnung fertiggestellt", "invoice.cancelled": "Rechnung storniert", "invoice.paid": "Rechnung bezahlt", "dunning.created": "Mahnung erstellt" } },
  { label: "Zahlungen", events: { "payment.recorded": "Zahlung erfasst", "payment.reversed": "Zahlung zurückgenommen", "payment_rule.triggered": "Regel nach Zahlungseingang ausgelöst" } },
  { label: "Angebote und Lieferscheine", events: { "quote.sent": "Angebot versendet", "quote.accepted": "Angebot angenommen", "quote.rejected": "Angebot abgelehnt", "delivery_note.created": "Lieferschein erstellt" } },
  { label: "E-Mail und Post", events: { "email.sent": "E-Mail versendet", "email.failed": "E-Mail nicht zugestellt", "postal.submitted": "Brief beauftragt", "postal.done": "Brief verschickt", "postal.failed": "Brief fehlgeschlagen", "postal.cancelled": "Brief abgebrochen" } },
];

const EVENT_LABELS: Readonly<Record<string, string>> = { "webhook.test": "Test", ...Object.assign({}, ...WEBHOOK_EVENT_GROUPS.map((g) => g.events)) };
export const webhookEventLabel = (event: string): string => EVENT_LABELS[event] ?? event;

export const DELIVERY_STATES: Readonly<Record<string, { label: string; tone: "good" | "warn" | "bad" | "plain" }>> = {
  PENDING: { label: "Wartet", tone: "plain" },
  DELIVERED: { label: "Zugestellt", tone: "good" },
  FAILED: { label: "Fehlgeschlagen, neuer Versuch folgt", tone: "warn" },
  DEAD: { label: "Aufgegeben", tone: "bad" },
};
