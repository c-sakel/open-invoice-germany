/** Deutsche Bezeichnungen aller Status (Rechnung, Angebot/AB/Proforma, Lieferschein, Kunde, Abo, Mahnsperre). */
export const STATUS_LABEL: Readonly<Record<string, string>> = {
  DRAFT: "Entwurf",
  FINALIZED: "Festgeschrieben",
  SENT: "Versendet",
  PARTIALLY_PAID: "Teilbezahlt",
  PAID: "Bezahlt",
  CANCELLED: "Storniert",
  ACCEPTED: "Angenommen",
  REJECTED: "Abgelehnt",
  EXPIRED: "Abgelaufen",
  CREATED: "Erstellt",
  DELIVERED: "Geliefert",
  OPEN: "Offen",
  DUE: "Fällig heute",
  OVERDUE: "Überfällig",
  ARCHIVED: "Archiviert",
  ACTIVE: "Aktiv",
  PAUSED: "Pausiert",
  ENDED: "Beendet",
  STOPPED: "Beendet",
  // Einnahmen ohne eigene Rechnung.
  UNCHECKED: "Zu prüfen",
  DISCARDED: "Verworfen",
  SETTLED: "Verrechnet",
};

export function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status;
}
