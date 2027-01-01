# Sicherheitshinweise

## Welche Versionen Korrekturen bekommen

Korrekturen erscheinen mit der jeweils neuesten Version. Halte deine Installation aktuell; ein Hinweis neben der Versionsnummer zeigt, wenn es etwas Neues gibt.

## Schwachstellen melden

Bitte melde Sicherheitslücken **nicht** über öffentliche Issues, sondern vertraulich über GitHub: Reiter *Security* → **Report a vulnerability** (Private Vulnerability Reporting).

Wir bestätigen den Eingang i. d. R. innerhalb weniger Tage und halten dich über den Fortschritt auf dem Laufenden. Bitte gib uns angemessene Zeit zur Behebung, bevor du Details veröffentlichst (Responsible Disclosure).

## Hinweise zum sicheren Betrieb

- **Aufbewahrung & DSGVO**: Rechnungsdaten unterliegen gesetzlichen Aufbewahrungsfristen (siehe [COMPLIANCE.md](COMPLIANCE.md)). Lösch-/Sperrkonzept beachten.
- **Backups**: Datenbank (SQLite-Datei `prisma/dev.db` oder PostgreSQL), Archiv (`ARCHIVE_DIR`), Anhänge (`ATTACHMENTS_DIR`) und `AUTH_SECRET` regelmäßig sichern und die Rücksicherung proben. Die GoBD-Audit-Chain schützt vor *unbemerkter* Manipulation, ersetzt aber keine Backups.
- **Secrets**: Niemals echte Zugangsdaten committen. Alles über `.env` (ist in `.gitignore`).
- **Anmeldung**: Die App hat eine eingebaute Anmeldung (scrypt-Passwort-Hash, signiertes httpOnly-Session-Cookie; App + API sind geschützt). In **Produktion**: ein starkes `AUTH_SECRET` setzen (`openssl rand -base64 32`) und hinter **HTTPS** betreiben. Die Musterdaten (`npm run db:seed`, `npm run db:demo`) legen `admin@example.com` / `demo1234` an und gehören **nicht in den echten Betrieb**; dort legst du dein Konto über `/setup` an. Optional schützt eine **Zwei-Faktor-Anmeldung** (TOTP, Authenticator-App, mit einmaligen Wiederherstellungscodes) das Konto; **Passkeys** (WebAuthn) sind eine zweite, gegen nachgebaute Anmeldeseiten geschützte Anmeldeart; ein **Passwort-Reset per E-Mail** (Link 30 Minuten gültig, einmal einlösbar) setzt ein eingerichtetes SMTP und `APP_BASE_URL` voraus. Bei verlorenem zweiten Faktor gibt es als **Notfallzugang** nur das Server-Skript `scripts/disable-2fa.sh`. Restrisiken: die IP-Bremsen im Speicher sind hinter einem falsch konfigurierten Proxy umgehbar (siehe `CLIENT_IP_SOURCE`), die Kontosperre (5 Fehlversuche, 15 Minuten) begrenzt das Raten von Codes, bleibt aber ein Restrisiko.
- **Benutzer und Rechte**: Vorlagen für Inhaber, Mitarbeit, Steuerbüro (nur lesen) und „Nur Zeiten“, dazu eine eigene Auswahl in acht Bereichen. Der Server prüft die Rechte bei jeder Anfrage gegen die Datenbank; nicht eingestufte Seiten, Routen und Server Actions darf nur der Inhaber nutzen. Sperren und Herabstufen beendet alle Sitzungen der Person sofort. Für eine Betriebsprüfung gibt es einen eigenen, befristeten Lesezugang.
- **Schnittstellen**: API-Schlüssel gehören der Firma, nicht einer Person. Gib ihnen nur die nötigen Bereiche, nach Möglichkeit feste IP-Adressen, und widerrufe sie, wenn jemand geht. Jede Anfrage steht im Protokoll. Der KI-Zugang (`/api/mcp`) ist ab Werk aus; der lokale MCP-Server hat direkten Zugriff auf die Datenbank und kennt keine Rollen (siehe [LIMITATIONEN](docs/LIMITATIONEN.md)).
- **Manipulationsschutz**: Festgeschriebene Rechnungen und Buchungen sind zusätzlich in der Datenbank gesperrt. Wer vollen Zugriff auf den Datenbankserver hat, kann solche Sperren entfernen; die Prüfungen in der Software machen das sichtbar. Beschränke deshalb den Zugriff auf Server und Sicherungen.
