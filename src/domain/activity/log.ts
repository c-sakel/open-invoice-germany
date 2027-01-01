/**
 * Aktivitaetsprotokoll (Phase 8b, Task 3) — GoBD-KEIN Ersatz fuer die ChangeLog-Hash-Kette
 * (Audit K5, `src/domain/audit.ts`): `logActivity` schreibt einen einfachen, unverketteten
 * Eintrag ins `ActivityLog` und speist damit `buildTimeline` (`src/domain/timeline/build.ts`).
 *
 * Ruling (Plan-Header, Global Constraints): ein Fehler in `logActivity` darf das ausloesende
 * Ereignis NIE verhindern — deshalb try/catch um jeden Schreibversuch, Fehler landen nur in
 * `console.error`, nie als geworfene Exception beim Aufrufer. Laeuft innerhalb bestehender
 * Transaktionen mit `tx`, ausserhalb mit `dbInternal` (Task-3-Facts) — `db` nimmt deshalb
 * beide Client-Formen an.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";

export type ActivityDbClient = Prisma.TransactionClient | PrismaClient;

// "API_KEY" (Fix-Welle Should-fix 6): Anlage/Widerruf eines API-Schluessels — ein
// Credential, das lesend UND schreibend auf alle GoBD-relevanten Daten zugreifen kann,
// darf keine spurlose Anlage/Widerruf haben. ActivityLog statt ChangeLog (Audit K5 —
// unverkettetes Protokoll, keine Hash-Kette, siehe Modulkommentar oben).
// "TAG" (Phase 13d, Koordinator-Ruling aus T2-Review): Loeschen eines Tags entfernt seine
// Zuordnungen an potenziell vielen Belegen zugleich (DB-Cascade) — kein einzelner Beleg
// ist Ziel des Ereignisses, deshalb ein eigener entityType statt eines willkuerlich
// gewaehlten Belegs (entityId = Tag.id, src/domain/tag/manage.ts#deleteTag).
// "TEMPLATE" (Phase 13d, Task 4, Koordinator-Nachtrag): analog "TAG" — eine Vorlage ist
// nach dem Speichern unabhaengig vom Quellbeleg, ihr Loeschen ist kein Ereignis AN einem
// Beleg (entityId = DocumentTemplate.id, src/domain/template/save.ts#deleteTemplate).
// "USER" (Phase 14a, Task 8, R12): Anmeldeereignisse (Fehlversuch/Sperre, spaeter
// Passwortaenderung) sind an keinen Beleg gebunden, sondern an das Anmeldekonto selbst
// (entityId = User.id, src/domain/auth/login.ts#attemptLogin). Nur fuer eine BEKANNTE
// E-Mail-Adresse (existierender User) protokolliert — bei unbekannter E-Mail gibt es
// keine entityId und der Versuch waere ohnehin nur ueber die E-Mail identifizierbar,
// die laut R12 nie ins Protokoll darf; die IP-Bremse (src/lib/rate-limit.ts) deckt das
// Durchprobieren unbekannter Adressen ab.
export type ActivityEntityType = "INVOICE" | "QUOTE" | "DELIVERY_NOTE" | "CUSTOMER" | "RECURRING" | "API_KEY" | "TAG" | "TEMPLATE" | "USER" | "EXCHANGE_RATE" | "LAYOUT_DESIGN" | "POSTAL" | "IMPORT" | "INVOICE_BATCH" | "PORTAL" | "BANK_IMPORT" | "BANK_TRANSACTION" | "PAYMENT_RULE" | "PAYMENT_PROVIDER" | "DATEV" | "INCOMING_INVOICE" | "INBOUND_MAIL" | "BANK_CONNECTION" | "ACCOUNTING" | "PLUGIN" | "MCP_CONNECTION";

/** Aktivitaetstypen (`ActivityLog.type`) mit deutschem Anzeigetext (Task-3-Brief). */
export const ACTIVITY_TYPES = {
  CREATED: "Erstellt",
  UPDATED: "Bearbeitet",
  FINALIZED: "Festgeschrieben",
  SENT: "Versendet",
  DELIVERED: "Zugestellt",
  BOUNCED: "Unzustellbar",
  PAYMENT_RECORDED: "Zahlung erfasst",
  PAYMENT_REVERSED: "Zahlung gegengebucht",
  CANCELLED: "Storniert",
  CREDIT_NOTE_CREATED: "Gutschrift erstellt",
  DUNNING_CREATED: "Mahnung erstellt",
  DUNNING_SENT: "Mahnung versendet",
  DUNNING_STATE: "Mahnstatus geändert",
  COST_CENTER: "Kostenstelle geändert",
  PROJECT: "Projekt geändert",
  CONVERTED: "Umgewandelt",
  DUPLICATED: "Dupliziert",
  TAKEN_OVER: "Als Vorlage übernommen",
  ATTACHMENT_ADDED: "Anhang hinzugefügt",
  ATTACHMENT_REMOVED: "Anhang entfernt",
  STATUS_CHANGED: "Status geändert",
  SHARE_LINK_CREATED: "Annahme-Link erstellt",
  QUOTE_ACCEPTED: "Angebot angenommen",
  QUOTE_REJECTED: "Angebot abgelehnt",
  REVOKED: "Widerrufen",
  // Phase 13d: Tag-Zuordnung (src/domain/tag/assign.ts) und Belegvorlagen
  // (src/domain/template/*, Task 3+) — beide nutzen bestehende ActivityEntityType-Werte
  // (INVOICE|QUOTE|DELIVERY_NOTE), kein eigener entityType noetig.
  TAG_ADDED: "Tag gesetzt",
  TAG_REMOVED: "Tag entfernt",
  TAG_DELETED: "Tag gelöscht",
  TEMPLATE_SAVED: "Als Belegvorlage gespeichert",
  TEMPLATE_APPLIED: "Aus Belegvorlage erzeugt",
  TEMPLATE_DELETED: "Vorlage gelöscht",
  // Phase 14a, Task 8 (R12): Anmeldung haerten — src/domain/auth/login.ts.
  // PASSWORD_CHANGED wird erst in Task 9 (Passwort aendern) ausgeloest, der Typ wird
  // hier bereits mit den anderen beiden Anmelde-Ereignissen angelegt (Plan-Vorgabe).
  LOGIN_FAILED: "Anmeldung fehlgeschlagen",
  LOGIN_LOCKED: "Konto gesperrt",
  PASSWORD_CHANGED: "Passwort geändert",
  // Phase 17d: Zwei-Faktor-Anmeldung und Passwort-Reset (entityType USER, src/domain/auth/*).
  TOTP_ENABLED: "Zwei-Faktor-Anmeldung eingerichtet",
  TOTP_DISABLED: "Zwei-Faktor-Anmeldung abgeschaltet",
  RECOVERY_CODES_RENEWED: "Wiederherstellungscodes erneuert",
  RECOVERY_CODE_USED: "Wiederherstellungscode verwendet",
  PASSWORD_RESET_REQUESTED: "Passwort-Reset angefordert",
  PASSWORD_RESET: "Passwort zurückgesetzt",
  // Pruefzugang: jede geoeffnete Seite und Datei (src/domain/audit/auditor-log.ts), entityId = User.id, data.path.
  AUDITOR_VIEW: "Angesehen",
  PASSKEY_ADDED: "Passkey hinzugefügt",
  PASSKEY_REMOVED: "Passkey entfernt",
  SESSIONS_ENDED: "Andere Geräte abgemeldet",
  // Phase 16b: manuell gepflegter Wechselkurs (src/domain/fx/store.ts#upsertManualRate), entityId = ExchangeRate.id.
  FX_RATE_SET: "Wechselkurs gesetzt",
  // Phase 16g: Layout-Designs (src/domain/layout-design/save.ts), entityId = LayoutDesign.id.
  LAYOUT_DESIGN_SAVED: "Layout-Design gespeichert",
  LAYOUT_DESIGN_ARCHIVED: "Layout-Design archiviert",
  // Phase 16d: Postversand-Einstellungen (src/domain/postal/settings.ts), entityType POSTAL, entityId = PostalSettings.id.
  POSTAL_SETTINGS_CHANGED: "Postversand-Einstellungen geändert",
  // Phase 16d: Versand per Post (src/domain/postal/send.ts, cancel.ts), entityType INVOICE, entityId = Rechnung.
  POSTAL_SENT: "Per Post versendet",
  POSTAL_DRY_RUN: "Postversand (Trockenlauf) protokolliert",
  POSTAL_CANCELLED: "Postversand storniert",
  POSTAL_FAILED: "Postversand fehlgeschlagen",
  // Automatischer Versand von Abo-Rechnungen (src/domain/recurring/auto-send.ts), entityType INVOICE; Daten nur Status/Code/Zaehler.
  AUTO_SEND_PROBLEM: "Automatischer Versand gestört",
  AUTO_SEND_RETRIED: "Automatischer Versand neu gestartet",
  // Phase 18b: CSV-Import von Kunden/Produkten (src/domain/import/run.ts), entityType IMPORT, entityId = Datei-Hash.
  CSV_IMPORTED: "CSV-Import",
  // Phase 18c: Sammel-Storno (src/domain/invoice/bulk-cancel.ts), entityType INVOICE_BATCH, entityId = batchId.
  BULK_CANCELLED: "Sammel-Storno",
  // Phase 18d: Sammelanlage von Kunden (src/domain/import/contacts-bulk.ts), entityType IMPORT, entityId = Sammel-Id.
  CONTACTS_BULK_CREATED: "Kunden-Sammelanlage",
  // Phase 18f: Abo-Verbrauch (src/domain/recurring/usage.ts, run.ts), entityType RECURRING, entityId = Abo.
  USAGE_RECORDED: "Verbrauch erfasst",
  USAGE_VOIDED: "Verbrauch storniert",
  USAGE_EMPTY_PERIOD: "Zeitraum ohne Verbrauch",
  // Sammelrechnung (src/domain/recurring/collective-run.ts), entityType RECURRING, entityId = Abo, data.reasons = abweichende Felder.
  COLLECTIVE_SPLIT: "Nicht in Sammelrechnung zusammengefasst",
  // Kundenportal: Link-Ereignisse (entityType CUSTOMER, entityId = Kunde, data.linkId; nie das Token).
  PORTAL_LINK_CREATED: "Portal-Link erstellt",
  PORTAL_LINK_REVOKED: "Portal-Link widerrufen",
  PORTAL_LINK_MAILED: "Portal-Link per E-Mail versendet",
  // Kundenportal-Einstellungen (entityType PORTAL, entityId = Organisation).
  PORTAL_SETTINGS_CHANGED: "Portal-Einstellungen geändert",
  // Bankabgleich (entityType BANK_IMPORT bzw. BANK_TRANSACTION).
  BANK_STATEMENT_IMPORTED: "Kontoauszug importiert",
  BANK_MATCH_CONFIRMED: "Bankumsatz zugeordnet",
  BANK_MATCH_UNDONE: "Zuordnung aufgehoben",
  BANK_RETURN_BOOKED: "Rücklastschrift gebucht",
  BANK_TRANSACTION_IGNORED: "Bankumsatz ignoriert",
  BANK_TRANSACTION_REOPENED: "Bankumsatz wieder geöffnet",
  BANK_RETURN_DISMISSED: "Rückbuchung ohne Gegenbuchung erledigt",
  // Regeln nach Zahlungseingang (entityType PAYMENT_RULE, entityId = Regel; Ausfuehrung zusaetzlich an der Rechnung).
  PAYMENT_RULE_SAVED: "Zahlungsregel gespeichert",
  PAYMENT_RULE_ARCHIVED: "Zahlungsregel archiviert",
  PAYMENT_RULE_EXECUTED: "Aktion nach Zahlungseingang",
  PAYMENT_CONFIRMATION_SENT: "Zahlungsbestätigung versendet",
  RECURRING_RESUMED_BY_RULE: "Abo nach Zahlungseingang fortgesetzt",
  RECURRING_RESUMED: "Abo fortgesetzt",
  // Online-Zahlung: Bezahllink je Rechnung (entityType INVOICE; Daten nie mit Token) und Einstellungen (entityType PAYMENT_PROVIDER).
  PAY_LINK_CREATED: "Bezahllink angelegt",
  PAY_LINK_DISABLED: "Bezahllink deaktiviert",
  PAY_LINK_REACTIVATED: "Bezahllink reaktiviert",
  ONLINE_PAYMENT_SETTINGS_SAVED: "Online-Zahlung: Einstellungen gespeichert",
  // DATEV-Export (entityType DATEV; Daten nennen nur Feldnamen und Anzahlen, nie Werte).
  DATEV_SETTINGS_SAVED: "DATEV: Einstellungen gespeichert",
  DATEV_MAPPING_SAVED: "DATEV: Kontenzuordnung gespeichert",
  DATEV_TEMPLATE_APPLIED: "DATEV: Kontenvorlage übernommen",
  DATEV_MAPPING_CONFIRMED: "DATEV: Kontenzuordnung bestätigt",
  DATEV_DEBTOR_ACCOUNT_SET: "DATEV: Debitorennummer geändert",
  DATEV_CREDITOR_ACCOUNT_SET: "DATEV: Kreditorennummer geändert",
  DATEV_EXPORT_CREATED: "DATEV: Export erstellt",
  // Postfach-Abruf (entityType INBOUND_MAIL, entityId = Anlage; Daten ohne Betreff, Absenderadresse und Grundtext).
  INBOUND_MAIL_ACCEPTED: "Postfach-Anlage übernommen",
  INBOUND_MAIL_DISCARDED: "Postfach-Anlage verworfen",
  INBOUND_MAIL_RESTORED: "Postfach-Anlage wiederhergestellt",
  // Kontoabruf (entityType BANK_CONNECTION, entityId = Bankzugang; Daten nennen nur Feldnamen, nie PIN, TAN oder Banktexte).
  BANK_CONNECTION_CREATED: "Bankzugang angelegt",
  BANK_CONNECTION_UPDATED: "Bankzugang geändert",
  BANK_CONNECTION_ARCHIVED: "Bankzugang archiviert",
  BANK_FETCH_PIN_REJECTED: "Kontoabruf: PIN abgelehnt",
  BANK_FETCH_ACTION: "Kontoabruf: Eingriff nötig",
  ACCOUNTING_BACKFILL: "Buchhaltung: Bestandsaufbau gestartet",
  // One-Stop-Shop (entityType ACCOUNTING, entityId = Organisation; Daten nennen Datum, Art, Anzahl und Quartal).
  OSS_SETTINGS_SAVED: "One-Stop-Shop: Einstellung gespeichert",
  OSS_DECISION_SAVED: "One-Stop-Shop: Steuer einer Rechnung bestätigt",
  OSS_RETURN_MARKED: "One-Stop-Shop: Meldung als abgegeben markiert",
  OSS_RETURN_REOPENED: "One-Stop-Shop: Markierung der Meldung aufgehoben",
} as const;

export type ActivityType = keyof typeof ACTIVITY_TYPES;

export interface LogActivityInput {
  orgId: string;
  entityType: ActivityEntityType;
  entityId: string;
  type: ActivityType;
  actor: string;
  at?: Date;
  data?: unknown;
}

/**
 * Schreibt einen Aktivitaetseintrag. Wirft NIE als JS-Exception — ein Fehler (z. B.
 * DB-Ausfall) wird nur geloggt.
 *
 * Fix-Welle (S8, Ruling — Doku statt Umbau): AUSSERHALB einer Transaktion (db =
 * dbInternal) blockiert ein Fehler hier tatsaechlich nie das aufrufende Ereignis. RUFT
 * MAN diese Funktion aber mit `tx` INNERHALB eines `$transaction`-Blocks auf (finalize,
 * payment, status, attachment/manage, dunning/*, recurring/run), gilt das auf Postgres
 * NICHT uneingeschraenkt: ein fehlgeschlagenes SQL-Statement versetzt die Postgres-
 * Transaktion in den Zustand "aborted" — das Abfangen der JS-Exception hier hebt diesen
 * DB-seitigen Abort nicht auf, jeder nachfolgende `tx.*`-Aufruf UND der Commit schlagen
 * dann ebenfalls fehl, das eigentliche Geschaeftsereignis wird also doch blockiert. Das
 * betrifft nur einen echten DB-Fehler beim ActivityLog-Insert (Kontention/Ausfall), nicht
 * den Normalfall. Backlog: ActivityLog-Eintraege nach dem Commit schreiben (auszerhalb der
 * Transaktion), dann gilt die "blockiert nie"-Garantie ausnahmslos.
 */
export async function logActivity(db: ActivityDbClient, input: LogActivityInput): Promise<void> {
  try {
    await db.activityLog.create({
      data: {
        orgId: input.orgId,
        entityType: input.entityType,
        entityId: input.entityId,
        type: input.type,
        actor: input.actor,
        at: input.at ?? new Date(),
        dataJson: input.data !== undefined ? JSON.stringify(input.data) : null,
      },
    });
  } catch (e) {
    console.error("logActivity: Schreiben fehlgeschlagen (Ereignis läuft unverändert weiter)", e);
  }
}
