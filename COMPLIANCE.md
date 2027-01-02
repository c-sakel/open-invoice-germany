# COMPLIANCE.md — Rechtliche Anforderungen Rechnungssoftware (Deutschland)

**Single Source of Truth** für alle rechtlichen Anforderungen, gegen die diese kostenlose Open-Source-Rechnungssoftware gebaut, getestet und validiert wird.

**Stand: 2026-11** (Basiszins-Warnung bei fehlendem Halbjahressatz, Berliner Kalendertag für Mahnungen, Zugang frühestens am nächsten Geschäftstag, Leistungszeitpunkt im Freitext; Skonto-Basis bei Schlussrechnungen und Verzugsbeginn der Zinsen ergänzt, Pflichtprüfungen §§ 14a, 19, 33 UStG/§ 286 BGB; übrige Abschnitte mit eigenem Stand-Datum) · Geltungsbereich: Deutschland (UStG/UStDV/AO/HGB/BGB/DSGVO + EU-Normen EN 16931, MwStSystRL)

---

## ⚠️ DISCLAIMER — bitte zuerst lesen

> **Dies ist KEINE Steuer- oder Rechtsberatung.** Dieses Dokument fasst recherchierte und gegen Primärquellen verifizierte Rechtslage zusammen, ersetzt aber nicht die Beratung durch einen Steuerberater oder Rechtsanwalt.
>
> - **GoBD-Konformität entsteht NICHT allein durch die Software.** Sie erfordert zusätzlich eine **Verfahrensdokumentation des Anwenders** (Beschreibung des konkreten Einsatzes vom Belegeingang bis zur Aufbewahrung). Die Software kann GoBD-Konformität nur *ermöglichen*, nicht *garantieren*.
> - **Stand 2026.** Steuer- und Handelsrecht ändern sich laufend (halbjährliche Zinsanpassungen, neue BMF-Schreiben, Gesetzesnovellen). Jede harte Zahl ist mit Stand-Datum versehen; vor Produktivnutzung gegen den jeweils aktuellen Normtext/BMF-Schreiben gegenprüfen.
> - **Ohne Gewähr.** Trotz Primärquellen-Verifikation können Fehler enthalten sein. Mit `[ungesichert]` markierte Aussagen beruhen auf Sekundärquellen oder Auslegung und sind vor rechtsverbindlicher Nutzung gesondert abzusichern.
> - **Vor Produktivnutzung:** Die in Abschnitt 16 gelisteten offenen Fragen mit einem Steuerberater klären.

---

Datumsangaben zu Altbelegen beziehen sich auf den Programmstand; maßgeblich ist, wann die eigene Installation aktualisiert wurde.

## Inhalt

1. [§ 14 UStG — Pflichtangaben einer Rechnung](#1--14-ustg--pflichtangaben-einer-rechnung)
2. [§ 33/§ 34 UStDV — Kleinbetragsrechnung & Fahrausweis](#2--33---34-ustdv--kleinbetragsrechnung--fahrausweis)
3. [§ 19/§ 34a UStDV — Kleinunternehmer (Reform 2025)](#3--19---34a-ustdv--kleinunternehmer-reform-2025)
4. [E-Rechnungspflicht B2B + Formate (EN 16931)](#4-e-rechnungspflicht-b2b--formate-en-16931)
5. [B2G E-Rechnung + Leitweg-ID](#5-b2g-e-rechnung--leitweg-id)
6. [GoBD — Unveränderbarkeit, Verfahrensdoku, Nummernkreise](#6-gobd--unveränderbarkeit-verfahrensdokumentation-nummernkreise)
7. [Aufbewahrungsfristen (§ 147 AO / § 14b UStG / BEG IV)](#7-aufbewahrungsfristen--147-ao---14b-ustg--beg-iv)
8. [Reverse Charge, ig. Lieferung/Leistung, USt-IdNr/VIES, ZM](#8-reverse-charge--13b-ig-lieferungleistung-ust-idnrvies-zm)
9. [§ 25a Differenzbesteuerung (Gebrauchtwaren/Refurb)](#9--25a-differenzbesteuerung-gebrauchtwarenrefurb)
10. [OSS-Verfahren § 18j UStG (B2C EU)](#10-oss-verfahren--18j-ustg-b2c-eu)
11. [Storno/Korrektur/Gutschrift + § 14c + Skonto](#11-stornokorrekturgutschrift---14c--skonto-in-e-rechnung)
12. [Mahnwesen (Verzug, Verzugszinsen, Mahngebühren)](#12-mahnwesen---286-verzug--288-verzugszinsen-mahngebühren)
13. [DSGVO für Rechnungsdaten + E-Rechnung-Tooling](#13-dsgvo-für-rechnungsdaten--e-rechnung-tooling)
14. [Abschlags- und Schlussrechnungen (§ 14 Abs. 5 UStG)](#14-abschlags--und-schlussrechnungen--14-abs-5-ustg)
15. [UMSETZUNGS-MATRIX (Software-Pflichten)](#15-umsetzungs-matrix--software-pflichten)
16. [Offene rechtliche Fragen (mit Steuerberater klären)](#16-offene-rechtliche-fragen--vor-produktivnutzung-mit-steuerberater-klären)
17. [Quellenverzeichnis](#17-quellenverzeichnis)
18. [REST-API & Webhooks — Audit-Actor, GoBD-Bindung, Datenschutz](#18-rest-api--webhooks--audit-actor-gobd-bindung-datenschutz)
19. [AGPL-3.0 — Lizenzpflichten dieser Software](#19-agpl-30--lizenzpflichten-dieser-software-13-agpl-30)

---

## 1. § 14 UStG — Pflichtangaben einer Rechnung

**Kurzregel:** Eine umsatzsteuerlich ordnungsgemäße Vollrechnung muss nach **§ 14 Abs. 4 UStG** zehn Pflichtangaben enthalten (i.V.m. § 31 UStDV zu Leistungszeitpunkt/Identifizierbarkeit). Fallabhängig kommen Zusatzhinweise nach § 14a UStG hinzu. Eine Rechnung ist jedes Dokument, mit dem über eine Lieferung/Leistung abgerechnet wird (§ 14 Abs. 1).

### Pflichtangaben (§ 14 Abs. 4 UStG)

| Nr. | Pflichtangabe | Norm |
|-----|---------------|------|
| 1 | Vollständiger Name **und** Anschrift des leistenden Unternehmers **UND** des Leistungsempfängers (müssen sich eindeutig feststellen lassen) | § 14 Abs. 4 Nr. 1 UStG; § 31 Abs. 2 UStDV |
| 2 | Steuernummer **ODER** USt-IdNr. des leistenden Unternehmers | § 14 Abs. 4 Nr. 2 UStG |
| 3 | Ausstellungsdatum | § 14 Abs. 4 Nr. 3 UStG |
| 4 | Fortlaufende Nummer mit einer oder mehreren Zahlenreihen, **einmalig** vergeben (Rechnungsnummer) | § 14 Abs. 4 Nr. 4 UStG |
| 5 | Menge und Art (handelsübliche Bezeichnung) der Lieferung / Umfang und Art der sonstigen Leistung | § 14 Abs. 4 Nr. 5 UStG |
| 6 | Zeitpunkt der Lieferung/Leistung bzw. Vereinnahmung (Angabe des **Kalendermonats** genügt) | § 14 Abs. 4 Nr. 6 UStG; § 31 Abs. 4 UStDV |
| 7 | Nach Steuersätzen/Befreiungen aufgeschlüsseltes Entgelt (Netto) **sowie jede im Voraus vereinbarte Entgeltminderung** (Skonto/Rabatt/Bonus), sofern nicht bereits im Entgelt berücksichtigt | § 14 Abs. 4 Nr. 7 UStG |
| 8 | Anzuwendender Steuersatz und Steuerbetrag **ODER** im Fall der Steuerbefreiung ein Hinweis auf die Befreiung | § 14 Abs. 4 Nr. 8 UStG |
| 9 | Ggf. Hinweis auf Aufbewahrungspflicht des Leistungsempfängers (bei Bauleistungen an Privatpersonen) | § 14 Abs. 4 Nr. 9 UStG i.V.m. § 14b Abs. 1 S. 5 |
| 10 | Bei Abrechnung durch den Leistungsempfänger: Angabe **„Gutschrift"** | § 14 Abs. 4 Nr. 10 UStG |

**Umsetzung Nr. 6 (Leistungszeitpunkt im Freitext):** Ohne Leistungsdatum oder -zeitraum akzeptiert die Software den Freitext nur, wenn er ein plausibles Datum, Monat/Jahr (Kalendermonat genügt, § 31 Abs. 4 UStDV), Quartal/Halbjahr oder den Bezug „entspricht dem Rechnungsdatum“ nennt (Verweis auf das Rechnungsdatum als Leistungszeitpunkt, Abschn. 14.5 Abs. 16 UStAE). Geprüft wird nur die Form, nicht die Bedeutung des Datums. Bei Korrekturbelegen (Storno, Gutschrift) genügt beliebiger Freitext.

### Rechnungsnummer — fortlaufend ≠ lückenlos

- Die Nummer muss **fortlaufend und einmalig** sein. Eine **lückenlose** Abfolge ist **NICHT** zwingend (Abschn. 14.5 Abs. 10 S. 4 UStAE).
- **Mehrere Nummernkreise** sind zulässig (zeitlich: Jahr/Monat/Woche; geografisch: Filialen/Betriebsstätten; organisatorisch: Organgesellschaften) — ebenso Kombinationen aus Ziffern und Buchstaben.
- **Einmaligkeit ist zwingend**, Lückenlosigkeit nicht. ABER: Unerklärte große Lücken können bei einer Betriebsprüfung als Indiz für nicht erfasste Umsätze gewertet werden und eine Schätzung auslösen → Lücken (Storno, Systemwechsel, Jahreswechsel) systematisch dokumentieren.

### Zusatzhinweise nach § 14a UStG (fallabhängig)

| Fall | Pflichthinweis | Norm |
|------|----------------|------|
| Reverse Charge | „Steuerschuldnerschaft des Leistungsempfängers" | § 14a Abs. 5 UStG |
| Reiseleistungen | „Sonderregelung für Reisebüros" | § 25 UStG |
| Differenzbesteuerung | „Gebrauchtgegenstände/Sonderregelung" o.ä. | § 14a Abs. 6 / § 25a |
| ig. Lieferung / Dreiecksgeschäft | USt-IdNr. von Leistendem **und** Empfänger | § 14a Abs. 1/3/7 |
| Ausstellfrist ig. Lieferung / ig. sonstige Leistung | Rechnung bis zum **15. Tag des Monats, der auf den Monat der Ausführung folgt** | § 14a Abs. 3 S. 1 UStG (ig. Lieferung); § 14a Abs. 1 S. 2 UStG (sonstige Leistung nach § 3a Abs. 2 mit Steuerschuld des Empfängers) |
| Steuerbefreiung allgemein | **Konkreter** Grund der Befreiung (z.B. „steuerfreie innergemeinschaftliche Lieferung"); Paragraf-Zitat nicht zwingend | § 14 Abs. 4 Nr. 8 |

### Fristen

- **Rechnungsstellung:** spätestens **6 Monate** nach Leistungsausführung — bei Leistungen an Unternehmer/jur. Personen sowie bei grundstücksbezogenen Werk-/sonstigen Leistungen (auch ggü. Privatpersonen). (§ 14 Abs. 2 S. 1–2 UStG)

### Pflichthinweis-Prüfung je Steuerschema

Die Software kennt acht wählbare Steuerschemata; sieben davon verlangen nach § 14 Abs. 4 Nr. 8 / § 14a UStG einen **wortgleichen oder inhaltsgleich zugelassenen** Hinweistext im Rechnungstext (BT-22/`notes`). Das achte (`REGULAR`, Normalfall 19 %/7 %) verlangt keinen Hinweis.

| Schema | Gedruckter Satz (Default) | Norm |
|--------|----------------------------|------|
| `REVERSE_CHARGE` | „Steuerschuldnerschaft des Leistungsempfängers" | § 14a Abs. 5 S. 1 UStG |
| `IG_LEISTUNG` (ig. sonstige Leistung) | „Steuerschuldnerschaft des Leistungsempfängers" | § 3a Abs. 2 i. V. m. § 14a Abs. 1 UStG |
| `IG_LIEFERUNG` | „Steuerfreie innergemeinschaftliche Lieferung (§ 4 Nr. 1 Buchst. b i. V. m. § 6a UStG)" | § 4 Nr. 1 Buchst. b, § 6a UStG |
| `AUSFUHR` | „Steuerfreie Ausfuhrlieferung (§ 4 Nr. 1 Buchst. a i. V. m. § 6 UStG)" | § 4 Nr. 1 Buchst. a, § 6 UStG |
| `NICHT_STEUERBAR` (Dienstleistung an Drittland-Empfänger, UNTDID-5305-Kategorie **O**, VATEX-EU-O) | „Nicht im Inland steuerbare Leistung (Leistungsort außerhalb Deutschlands, § 3a UStG)" | § 3a Abs. 2 UStG (B2B, Empfänger Unternehmer im Drittland); § 3a Abs. 5 S. 2 Nr. 3 UStG (B2C, auf elektronischem Weg erbrachte Leistungen, z. B. Webhosting nach MwStVO Anh. I) sowie die Katalogleistungen des § 3a Abs. 4 UStG an Privatkunden im Drittland; Hinweis empfohlen aus EN 16931 BR-O-10/BT-120 (keine Steuerbefreiung, daher kein Fall des § 14 Abs. 4 S. 1 Nr. 8 UStG) |
| `KLEINUNTERNEHMER` | „Kleinunternehmer gemäß § 19 UStG, kein Ausweis von Umsatzsteuer" | § 19 UStG i. V. m. § 34a UStDV (Fassung ab 1.1.2025) |
| `DIFFERENZ` | „Gebrauchtgegenstände/Sonderregelung (§ 25a UStG)" (austauschbar gegen „Kunstgegenstände/Sonderregelung" bzw. „Sammlungsstücke und Antiquitäten/Sonderregelung") | § 14a Abs. 6 S. 1 UStG i. V. m. § 25a UStG |

**Hinweis je Steuerkategorie, nicht nur je Schema.** Auch bei `REGULAR` und Positionen mit 0 % ist der Grund der Steuerfreiheit (§ 14 Abs. 4 Satz 1 Nr. 8 UStG) bzw. bei Kategorie O der Grund der Nichtsteuerbarkeit anzugeben (bei O keine § 14-Pflicht, sondern empfohlen/EN 16931 BR-O-10). Das PDF druckt deshalb für jede in den Steuergruppen vorkommende Nicht-S-Kategorie genau einen Hinweis (`CATEGORY_NOTICE`/`categoryNoticesToPrint`, `src/domain/invoice/mandatory.ts`), sofern der Hinweistext (`notes`) den Grund nicht bereits nennt (keine Dublette zum Schemahinweis): `G` Ausfuhrlieferung (§ 4 Nr. 1 Buchst. a i. V. m. § 6 UStG), `K` ig. Lieferung (§ 4 Nr. 1 Buchst. b i. V. m. § 6a UStG), `AE` „Steuerschuldnerschaft des Leistungsempfängers", `E` „Steuerfreie Leistung" (Kleinunternehmer/§ 25a tragen ihren Schemahinweis), `Z` „Umsatzsteuersatz 0 % (§ 12 Abs. 3 UStG)", `O` Hinweis wie `NICHT_STEUERBAR`. Der Summenblock benennt 0-%-Gruppen der Kategorien G/K/AE/Z/O („Umsatzsteuer 0 % (nicht steuerbar)"); `E` bleibt ohne USt-Zeile. Die Festschreibungsprüfung wurde dafür **nicht** verschärft (nur Ausdruck); BT-120/BT-121 der E-Rechnung bleiben in `src/lib/einvoice/exemption.ts`.

**Kategorie O / Schema `NICHT_STEUERBAR` (A3).** Dienstleistungen an Unternehmer im Drittland (§ 3a Abs. 2 UStG) sowie an Privatkunden im Drittland, soweit es sich um auf elektronischem Weg erbrachte Leistungen (§ 3a Abs. 5 S. 2 Nr. 3 UStG, z. B. Webhosting) oder Katalogleistungen nach § 3a Abs. 4 UStG handelt, sind im Inland nicht steuerbar. Sonstige B2C-Leistungen an Drittland-Privatkunden bleiben nach § 3a Abs. 1 UStG (Sitzort des Leistenden) in Deutschland steuerbar — dann Schema `REGULAR`. Bei Empfängern in Deutschland oder einem EU-Mitgliedstaat blockt das Festschreiben `NICHT_STEUERBAR` (EU-Unternehmer: `IG_LEISTUNG`; sonst `REGULAR`). `G` (Ausfuhrlieferung) gilt nur für Warenlieferungen. Schema `NICHT_STEUERBAR` setzt Kategorie `O` und Satz 0 %, ist im Editor, in REST v1 (`taxScheme`) und MCP (`create_invoice`) wählbar. EN-16931-Regeln: **BR-O-02** (keine Verkäufer-USt-IdNr. BT-31 / Käufer-USt-IdNr. BT-48 — die Builder lassen sie bei Kategorie O weg; BT-29 trägt Steuernummer bzw. ersatzweise die USt-IdNr. als generische Verkäuferkennung, damit BR-CO-26 erfüllt bleibt), **BR-O-05..07** (kein Positions-/Rabatt-Steuersatz), **BR-O-09/-10** (Steuerbetrag 0, BT-120 „Nicht steuerbar" / BT-121 VATEX-EU-O), **BR-O-11..14** (keine weiteren Kategorien im Beleg — `validateMandatoryFields` blockt das Festschreiben eines Neubelegs mit O und anderen Kategorien, Korrekturbelege ausgenommen). BT-119 bleibt auch bei O (Wert 0) stehen (XRechnung BR-DE-14). Fixture `nicht-steuerbar-o` im `validate:erechnung`-Lauf (UBL + CII). Quellen: [§ 3a UStG](https://www.gesetze-im-internet.de/ustg_1980/__3a.html), [§ 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html), [§ 12 UStG](https://www.gesetze-im-internet.de/ustg_1980/__12.html), EN 16931-1 (UNTDID 5305 „O — Services outside scope of tax").

**Umsetzung dieser Software:** Die sieben Texte sind **einmal** definiert (`SCHEME_NOTICE`, `src/domain/invoice/mandatory.ts`) — `src/lib/editor/constants.ts` (Editor-UI) und `src/mcp/tools/invoices.ts` (MCP) importieren von dort, es gibt keine zweite Kopie. Beim Festschreiben prüft `validateMandatoryFields` den Hinweistext gegen `SCHEME_NOTICE_ACCEPTED` — je Schema eine Liste regulärer Ausdrücke auf einer normalisierten Form (`normalizeNotice`: klein geschrieben, Umlaute/ß gefaltet, Whitespace vereinheitlicht). Das ersetzt eine frühere Heuristik ("kommt das erste Wort des Pflichttextes irgendwo im Hinweistext vor"), die z. B. „Steuerfreie Lieferung nach Absprache" fälschlich als ig.-Lieferung-Hinweis akzeptiert hätte. Bestandsentwürfe mit dem alten (nun nicht mehr exakt passenden) IG_LIEFERUNG-Text bleiben unverändert festschreibbar, sofern ihr Text weiterhin einem der zugelassenen Muster entspricht — die Prüfung greift nur beim tatsächlichen Festschreiben, nicht rückwirkend auf bereits festgeschriebene Belege.

**Quellen:** [§ 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html) · [§ 31 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__31.html) · [§ 14a UStG](https://www.gesetze-im-internet.de/ustg_1980/__14a.html) · [HK Hamburg — Pflichtangaben](https://www.handelskammer-hamburg.de/recht-steuern/steuerrecht/umsatzsteuer-mehrwertsteuer/umsatzsteuer-mehrwertsteuer-national/umsatzsteuer-pflichtangaben-rechnungen-6680494)
**Stand:** 2026-09-08 (Pflichthinweis-Prüfung ergänzt; übriger Abschnitt primärquellen-verifiziert gegen gesetze-im-internet.de, Stand 2026-06-09)

---

## 2. § 33 / § 34 UStDV — Kleinbetragsrechnung & Fahrausweis

**Kurzregel:** Bis **250 € brutto** (Gesamtbetrag einschl. USt) genügt eine Kleinbetragsrechnung mit reduzierten Pflichtangaben — **keine** fortlaufende Nummer, **keine** Empfängerangaben.

### § 33 UStDV — Kleinbetragsrechnung (≤ 250 € brutto): abschließende Pflichtangaben

| Nr. | Angabe | Norm |
|-----|--------|------|
| 1 | Vollständiger Name **und** Anschrift des **leistenden** Unternehmers | § 33 S. 1 Nr. 1 UStDV |
| 2 | Ausstellungsdatum | § 33 S. 1 Nr. 2 UStDV |
| 3 | Menge/Art der Gegenstände bzw. Umfang/Art der sonstigen Leistung | § 33 S. 1 Nr. 3 UStDV |
| 4 | Entgelt **und** Steuerbetrag in **EINER Summe** (Bruttobetrag) **sowie** der anzuwendende Steuersatz — bei Steuerbefreiung ein Hinweis darauf (Steuerbefreiungshinweis steht innerhalb Nr. 4, **nicht** als eigene Nr. 5) | § 33 S. 1 Nr. 4 UStDV |

**Darf weggelassen werden** ggü. § 14 Abs. 4 UStG: Name/Anschrift des Empfängers · Steuernummer/USt-IdNr. des Leistenden · fortlaufende Rechnungsnummer · Leistungszeitpunkt · getrennter Netto-/Steuerausweis (Brutto + Steuersatz genügt).

**§ 33 NICHT anwendbar** (dann volle § 14/§ 14a-Angaben!): Fernverkauf (§ 3c), innergemeinschaftliche Lieferung (§ 6a), Reverse Charge (§ 13b). (§ 33 S. 3 UStDV)

**Umsetzung:** Das Programm kennzeichnet eine Rechnung (Typ Rechnung, in EUR bzw. mit festgehaltenem EUR-Wert; im Entwurf nur EUR) mit einem Gesamtbetrag über 0 € bis einschließlich 250,00 € brutto als Kleinbetragsrechnung — im Editor, in der Belegansicht und im Feld `smallAmount` von REST und MCP. Nicht gekennzeichnet werden ig. Lieferung, Reverse Charge, ig. Leistung und Lieferungen an EU-Privatkunden im Ausland (Fernverkauf). Es bleibt bei der Kennzeichnung: Jedes Rechnungs-PDF trägt ein vollständiges EN-16931-XML (Käufername und -land sind dort Pflicht, BR-07/BR-11), daher werden weiter die vollen Angaben verlangt; § 33 S. 4 UStDV erlaubt die Übermittlung als sonstige Rechnung, verpflichtet aber nicht zu reduzierten Angaben.

### § 34 UStDV — Fahrausweis als Rechnung

- Pflicht: Name/Anschrift des Beförderers · Ausstellungsdatum · Entgelt+Steuerbetrag in einer Summe · Steuersatz **nur, wenn die Beförderung NICHT dem ermäßigten Satz (§ 12 Abs. 2 Nr. 10) unterliegt** (bei ermäßigtem 7 %-Satz entfällt die Steuersatz-Angabe; ohne Angabe gilt der ermäßigte Satz) · bei grenzüberschreitender Luftbeförderung: entsprechender Hinweis. (§ 34 Abs. 1 UStDV)
- Keine fortlaufende Nummer, kein Empfängername erforderlich.
- Grenzüberschreitende Personenbeförderung: zusätzlich Bescheinigung über inländischen Streckenanteil (§ 34 Abs. 2); gilt entsprechend im Reisegepäckverkehr (§ 34 Abs. 3).

### E-Rechnung: Dauerausnahmen

§§ 33, 34, 34a UStDV befreien **dauerhaft** (nicht nur Übergangszeit) von der **Ausstellungs**pflicht einer E-Rechnung — Kleinbetrag/Fahrausweis/Kleinunternehmer dürfen „immer als sonstige Rechnung" (Papier/PDF) übermittelt werden (§ 33 S. 4 / § 34 Abs. 1 S. 2 / § 34a S. 2 UStDV, Wachstumschancengesetz, seit 1.1.2025). **ABER:** Die **Empfangs**pflicht (§ 4) gilt seit 1.1.2025 für ALLE inländischen Unternehmer ohne Ausnahme.

**Quellen:** [§ 33 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__33.html) · [§ 34 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__34.html) · [BMF-FAQ E-Rechnung](https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html)
**Stand:** 2026-06-09 (§ 33/§ 34-Wortlaut primärquellen-verifiziert)

---

## 3. § 19 / § 34a UStDV — Kleinunternehmer (Reform 2025)

**Kurzregel:** Seit **1.1.2025** sind Kleinunternehmer-Umsätze **echt steuerfrei** (statt „Steuer wird nicht erhoben"). Schwellen: Vorjahr ≤ **25.000 € netto** UND laufendes Jahr ≤ **100.000 € netto**. **Kein USt-Ausweis**, dafür **Pflicht-Hinweis** auf die Steuerbefreiung.

### Schwellen & Rechtsfolge (§ 19 Abs. 1 UStG, JStG 2024)

| | Vorher (bis 2024) | Ab 1.1.2025 |
|--|--|--|
| Untere Grenze (Vorjahr) | 22.000 € brutto | **25.000 € netto** (nicht überschritten) |
| Obere Grenze (lfd. Jahr) | 50.000 € brutto (Prognose) | **100.000 € netto** (nicht überschreitet) |
| Rechtsfolge | „wird nicht erhoben" | **echte Steuerbefreiung** |

- Gesamtumsatz wird **nach vereinnahmten Entgelten** (§ 10 Abs. 1 UStG) berechnet.
- **Berechnungsgrundlage (§ 19 Abs. 2 UStG):** Summe der steuerbaren Umsätze nach § 1 Abs. 1 Nr. 1 UStG, ohne bestimmte steuerfreie Umsätze (§ 4 Nr. 8 bis 9 Buchst. b und Nr. 11 bis 28) und ohne Hilfsumsätze und Umsätze aus Anlagevermögen; das Programm kann diese Ausnahmen nicht erkennen (Umsetzung siehe unten).
- **Unterjähriger Sofort-Wegfall:** Wird die **100.000-€-Grenze** im laufenden Jahr überschritten, endet die Befreiung **sofort** — **bereits der Umsatz, mit dem die Grenze überschritten wird**, ist regulär zu versteuern (nicht erst ab Folgejahr/-monat).
  - ⚠️ **Korrigierte Rechtsgrundlage:** Diese Sofort-Rechtsfolge ergibt sich aus dem Tatbestandsmerkmal „nicht überschreitet" in **§ 19 Abs. 1 Satz 1 UStG** i.V.m. **BMF-Schreiben v. 18.03.2025** (Abschn. 19.1) — **NICHT** aus § 19 Abs. 1 Satz 2 UStG (der regelt die Nicht-Anwendung anderer Vorschriften).

### Umsetzung der Umsatzgrenzen

Das Programm wertet je Berliner Kalenderjahr zwei Netto-Summen in EUR aus: den **vereinnahmten** Umsatz (Zahlungen nach Zahlungsdatum, Gegenbuchungen negativ, ohne Skonto-Zeilen und ohne Verrechnungen mit Gutschriften; Nettoanteil einer Zahlung = Zahlung × Netto/Brutto des Belegs) und den **berechneten** Umsatz (festgeschriebene Belege nach Belegdatum, Gutschriften negativ). Maßgeblich für „überschritten" ist der vereinnahmte Umsatz; der berechnete Umsatz löst nur die Vorwarnung aus. Gutschriften mindern den vereinnahmten Umsatz nur, wenn die Erstattung als Gegenbuchung der Zahlung erfasst wird; sonst bleibt der Wert höher, die Warnung kommt eher früher. Nicht gezählt werden im Inland nicht steuerbare Umsätze (Schemata `IG_LEISTUNG`, `NICHT_STEUERBAR`); alle übrigen Belege zählen mit. Umsatz außerhalb des Programms trägt der Betreiber je Jahr von Hand ein (Belegeinstellungen), ebenso das Jahr der Aufnahme der Tätigkeit (dann gilt im laufenden Jahr die Grenze von 25.000 €).

| Stufe | Bedeutung |
|--|--|
| `OK` | unterhalb der Warnschwelle (Standard 80 % der Grenze) |
| `WARN` | Warnschwelle erreicht (laufende Grenze oder 25.000 € für das Folgejahr), auch wenn nur der berechnete Umsatz darüber liegt |
| `NEXT_YEAR_LOST` | laufendes Jahr über 25.000 €: die Befreiung entfällt im Folgejahr |
| `EXCEEDED` | Vorjahr über 25.000 € oder laufendes Jahr über 100.000 € (im Aufnahmejahr über 25.000 €) |

Die Stufe erscheint als Dashboard-Karte, als Benachrichtigung (einmal je Jahr und Stufe), als Hinweis beim Festschreiben einer Kleinunternehmer-Rechnung und über REST/MCP. Das Steuerschema wird nie automatisch umgestellt. Hilfsumsätze und Anlagevermögen sind nicht erkennbar (siehe LIMITATIONEN). Die Fundstelle für die Grenze im Jahr der Aufnahme der Tätigkeit (BMF-Schreiben vom 18.03.2025, Abschn. 19.1) ist vor rechtsverbindlicher Nutzung am Originaltext zu prüfen. **[ungesichert]**

### Rechnungsangaben Kleinunternehmer (§ 34a UStDV — neu ab 1.1.2025)

| Nr. | Angabe |
|-----|--------|
| 1 | Name/Anschrift beider Parteien |
| 2 | Steuernummer **ODER** USt-IdNr. **ODER** Kleinunternehmer-IdNr. (KU-IdNr., § 19a) |
| 3 | Ausstellungsdatum |
| 4 | Menge/Art bzw. Umfang/Art der Leistung |
| 5 | Entgelt in **einer Summe** **MIT Hinweis auf die Steuerbefreiung** für Kleinunternehmer (§ 19 UStG) — **KEIN** USt-Ausweis, **KEIN** Steuersatz |
| 6 | Bei Abrechnung durch Leistungsempfänger: „Gutschrift" |

- **Hinweis-Formulierung:** umgangssprachlich ausreichend (z.B. „steuerfreier Kleinunternehmer"), wenn die Steuerfreiheit eindeutig bezeichnet wird (BMF 18.03.2025, Abschn. 14.7a). Der genaue Wortlaut ist **nicht** gesetzlich vorgeschrieben.
- Bei Kleinbetragsrechnung (§ 33) / Fahrausweis (§ 34): reduzierte Angaben, **aber der Steuerbefreiungs-Hinweis bleibt erforderlich**.

### E-Rechnung

- **Ausstellung:** Kleinunternehmer **befreit** (§ 34a S. 2 UStDV) — dürfen stets „sonstige Rechnung" (Papier/PDF) ausstellen.
- **Empfang:** **Pflicht** seit 1.1.2025 für ALLE, auch Kleinunternehmer (E-Mail-Postfach genügt).
- **Stellt ein Kleinunternehmer dennoch eine XRechnung/ZUGFeRD aus** (z. B. weil ein Geschäftskunde es verlangt) und hat **keine** USt-IdNr.: **BR-CO-26** (EN 16931) verlangt zwingend eine der drei Kennungen BT-29 (Verkäuferkennung), BT-30 (Handelsregisternummer) oder BT-31 (USt-IdNr.) — die Steuernummer (BT-32) allein erfüllt diese **Kern**regel **nicht** (wohl aber die zusätzliche XRechnung-CIUS-Regel BR-DE, die BT-31 **oder** BT-32 genügen lässt). **Umsetzung dieser Software** (`appendParty` in `src/lib/einvoice/xrechnung.ts` / `buildFacturXCII` in `src/lib/einvoice/cii.ts`): fehlt die USt-IdNr., wird die Steuernummer **zusätzlich** als generische Verkäuferkennung (BT-29: `cac:PartyIdentification` in UBL, unqualifiziertes `ram:ID` in CII) ausgegeben — ausschließlich in diesem Fall, alle übrigen Belege bleiben unverändert. Ohne diesen Zusatz wäre jede Kleinunternehmer-E-Rechnung ohne USt-IdNr. amtlich ungültig (siehe Fixture `kleinunternehmer-e`, `npm run validate:erechnung`).

### Risiko § 14c

Weist ein Kleinunternehmer dennoch USt gesondert aus, schuldet er den Betrag grundsätzlich nach **§ 14c Abs. 2 UStG**. → Der Kleinunternehmer-Modus darf **NIEMALS** einen USt-Betrag/Steuersatz erzeugen.
*Ausnahme bei Leistungen ausschließlich an Endverbraucher (keine Gefährdung des Steueraufkommens, EuGH C-378/21, BMF 27.02.2024)* — **[ungesichert]**: Reichweite im Kleinunternehmer-Kontext nicht primärquellen-verifiziert, im Einzelfall steuerberaterlich absichern.

### KU-IdNr. (§ 19a UStG — neu 2025)

Für EU-weite Inanspruchnahme der Befreiung in anderen Mitgliedstaaten (besonderes Meldeverfahren beim BZSt, quartalsweise Umsatzmeldungen). Für rein inländisch tätige Kleinunternehmer **nicht zwingend**; verwendbar als IdNr. in der Rechnung.

**Quellen:** [§ 19 UStG](https://www.gesetze-im-internet.de/ustg_1980/__19.html) · [§ 19a UStG](https://www.gesetze-im-internet.de/ustg_1980/__19a.html) · [§ 34a UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__34a.html) · [BMF-Schreiben 18.03.2025 Kleinunternehmer](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/2025-03-18-sonderregelung-kleinunternehmer.pdf) · [§ 14c UStG](https://www.gesetze-im-internet.de/ustg_1980/__14c.html)
**Stand:** 2026-09-08 (BR-CO-26-Umsetzung ergänzt; übriger Abschnitt Stand 2025-01-01 / BMF 2025-03-18)

---

## 4. E-Rechnungspflicht B2B + Formate (EN 16931)

**Kurzregel:** Im inländischen **B2B** ist die E-Rechnung (strukturiertes Format nach **EN 16931**) Pflicht. **Empfang** seit 1.1.2025 für alle; **Ausstellung** gestaffelt bis 2028. PDF/Papier ist seit 2025 **keine** E-Rechnung, sondern „sonstige Rechnung".

### Definitionen (§ 14 Abs. 1 UStG)

- **E-Rechnung** = strukturiertes elektronisches Format, das ausgestellt, übermittelt und empfangen wird und elektronische Verarbeitung ermöglicht (konform EN 16931 / RL 2014/55/EU).
- **Sonstige Rechnung** = Papier oder anderes elektronisches Format (z.B. einfaches PDF).
- E-Rechnungspflicht gilt **nur inländisches B2B**, **nicht B2C**.

### Timeline E-Rechnung (§ 27 Abs. 38 UStG)

| Datum | Wer | Pflicht |
|-------|-----|---------|
| **01.01.2025** | Alle inländischen Unternehmer (auch Kleinunternehmer, steuerfreie Vermieter, Land-/Forstwirte) | **Empfangspflicht** ohne Übergang (E-Mail-Postfach genügt) |
| 2025–2026 | Alle Aussteller | Papier weiter zulässig; anderes E-Format (PDF) nur **mit Zustimmung** des Empfängers |
| bis 31.12.2027 | Aussteller mit Vorjahresumsatz (2026) ≤ **800.000 €** | Übergang: sonstige Rechnungen weiter erlaubt; EDI ohne EN-16931-Konformität bis 31.12.2027 |
| **01.01.2027** | Aussteller mit Vorjahresumsatz (2026) **> 800.000 €** | **Ausstellungspflicht** E-Rechnung |
| **01.01.2028** | ALLE inländischen B2B-Umsätze | **Ausstellungspflicht** ausnahmslos |

### Format-Tabelle

| Format | Syntax | EN-16931-konform? | Hinweis |
|--------|--------|-------------------|---------|
| **XRechnung** | UBL **oder** CII | ✅ ja | Deutscher CIUS zu EN 16931; reines XML |
| **ZUGFeRD/Factur-X ≥ 2.0.1 — Profil MINIMUM** | CII | ❌ **nein** | nicht zulässig |
| **ZUGFeRD/Factur-X ≥ 2.0.1 — Profil BASIC-WL** | CII | ❌ **nein** | nicht zulässig |
| **ZUGFeRD/Factur-X ≥ 2.0.1 — Profil BASIC** | CII | ✅ ja | zulässig |
| **ZUGFeRD/Factur-X ≥ 2.0.1 — Profil EN 16931 (COMFORT)** | CII | ✅ ja | zulässig |
| **ZUGFeRD/Factur-X ≥ 2.0.1 — Profil EXTENDED** | CII | ✅ ja | zulässig |
| **Peppol BIS Billing 3.0** | UBL | ✅ ja | zulässig |

- **Hybrid (ZUGFeRD):** PDF/A-3b (eingebettete Schriften, sRGB-OutputIntent, Factur-X-XMP-Erweiterungsschema), im CI mit **veraPDF** geprüft, mit eingebettetem CII-XML. Der **strukturierte XML-Teil ist führend** (BMF 15.10.2025); bei Abweichung zwischen XML und Bildteil ist der XML-Teil maßgebend. Einschränkungen siehe `docs/LIMITATIONEN.md`.
- ZUGFeRD **vor 2.0.1** sowie MINIMUM/BASIC-WL gelten **NICHT** als gültige E-Rechnung.

### Wichtigste EN-16931-Kern-/Pflichtfelder (BT-Nummern)

| BT/BG | Feld | Bezug |
|-------|------|-------|
| BG-4 / BT-27, BT-31 | Seller (Name, USt-IdNr./Steuernr.) | § 14 Abs. 4 Nr. 1/2 |
| BG-7 / BT-44 | Buyer (Name) | § 14 Abs. 4 Nr. 1 |
| BT-1 | Rechnungsnummer | § 14 Abs. 4 Nr. 4 |
| BT-2 | Ausstellungsdatum | § 14 Abs. 4 Nr. 3 |
| BT-9 | Fälligkeitsdatum | (Mahnwesen) |
| BT-10 | **Buyer reference** (= Leitweg-ID im B2G; im B2B i.d.R. leer) | § 5 ERechV (B2G) |
| BT-34 / BT-49 | **Elektronische Adresse** Verkäufer / Erwerber (`EndpointID` in UBL, `URIUniversalCommunication` in CII) mit Schemacode (`schemeID`, EAS), s. u. | EN 16931; XRechnung 3.0.2 |
| BT-47 | Handelsregister-/Unternehmensnummer des Erwerbers (`PartyLegalEntity/CompanyID` bzw. `SpecifiedLegalOrganization/ID`) — Alternative zu BT-48 bei Reverse Charge (BR-AE-02) | EN 16931 BR-AE-02 |
| BT-13 | Referenz der Bestellung (Bestellnummer) | § 14 Abs. 4 Nr. 5 (Leistungsbeschreibung/Bezug) |
| BT-20 | Payment terms (Zahlungs-/Skontobedingungen, Freitext) | § 14 Abs. 4 Nr. 7 |
| BT-154 | Freitext-Detailbeschreibung der Position (Rich-Text als Klartext) | § 14 Abs. 4 Nr. 5 |
| BT-155 | Artikelnummer der Position | § 14 Abs. 4 Nr. 5 |
| BG-13/BG-15 / BT-70, BT-75–BT-78, BT-80 | Lieferanschrift (Name, Straße, Ort, PLZ, Land) — nur wenn am Beleg abweichend von der Rechnungsanschrift gewählt (`Invoice.shippingAddressId`); ohne Auswahl weiterhin Ort/PLZ/Land der Rechnungsanschrift als Näherung (BR-DE-10/BR-DE-11) | EN 16931 (optional, kein § 14-Pflichtfeld) |
| BG-23 / BT-118, BT-119 | VAT category code + rate | § 14 Abs. 4 Nr. 8 |
| BT-121 | VAT category code (z.B. „AE" Reverse charge, „E" steuerbefreit) | § 14a |
| BG-25 / BT-129, BT-153 | Menge / Art der Leistung | § 14 Abs. 4 Nr. 5 |
| BG-27 / BT-136, BT-140 | Rabatt auf Zeilenebene (`AllowanceCharge`, Positionsrabatt) | § 14 Abs. 4 Nr. 7 (Entgeltminderung) |
| BG-28 / BT-141, BT-145 | Aufschlag auf Zeilenebene (`AllowanceCharge`) | § 14 Abs. 4 Nr. 7 |
| BG-20 / BT-92, BT-93, BT-96 | Rabatt auf Dokumentebene (`AllowanceCharge`, Belegrabatt) | § 14 Abs. 4 Nr. 7 |
| BG-21 / BT-99, BT-100, BT-103 | Aufschlag auf Dokumentebene (`AllowanceCharge`, Belegaufschlag) | § 14 Abs. 4 Nr. 7 |
| BT-107, BT-108 | Summe Zeilenrabatte / Summe Zeilenaufschläge (Netto-Summenfelder) | Rechenprobe EN 16931 |

### Elektronische Adressen (BT-34/BT-49) und EAS-Codeliste

- **Schemacode:** `schemeID` bzw. das Schema der Adresse folgt der Codeliste **BR-CL-25** (Electronic Address Scheme, z. B. `EM` E-Mail, `0204` Leitweg-ID, `9930` USt-IdNr. Deutschland, `0088` GLN, `0060` DUNS). Die Liste ist aus den offiziellen EN-16931-Schematron-Regeln (validation 1.3.13) übernommen (`src/lib/einvoice/eas.ts`); ein unbekannter Code wird abgelehnt.
- **Pflicht in XRechnung 3.0.2:** `PEPPOL-EN16931-R010` (Erwerber-Adresse, BT-49) und `PEPPOL-EN16931-R020` (Verkäufer-Adresse, BT-34) verlangen je eine elektronische Adresse mit Schema. Fehlt dem Erwerber jede Adresse (weder Peppol-ID noch Leitweg-ID noch E-Mail), kann die XRechnung die Prüfung nicht bestehen — die Software weist darauf im Kundenblatt und beim Festschreiben hin (kein Blocker, ZUGFeRD/PDF sind davon nicht betroffen).
- **Auflösung:** Erwerber: Peppol-ID mit Schema, sonst Leitweg-ID (`0204`), sonst E-Mail (`EM`). Verkäufer: eigene elektronische Adresse mit Schema, sonst Firmen-E-Mail (`EM`). Die Auswahl wird beim Festschreiben im Beleg-Snapshot eingefroren; spätere Stammdatenänderungen ändern alte Belege nicht.
- **CII und Altbelege:** CII gibt BT-34/BT-49 jetzt ebenfalls aus. Bei **nicht archivierten Altbelegen** (vor Einführung der Endpunkt-Snapshots am 13.11.2026 festgeschrieben, ohne Snapshot-Endpunkt) gibt der Neu-Export BT-34/BT-49 als `EM` aus; bereits archivierte Ausgaben (Belegarchiv, § 20) bleiben unberührt.

> **[ungesichert]** Das konkrete Mapping der Reverse-Charge-/§-25a-/Steuerbefreiungs-Hinweise auf EN-16931-VAT-Category-Codes und Begründungstexte (BT-120/BT-121) ist gegen die aktuelle KoSIT/XRechnung-Spezifikation zu prüfen — nicht primärquellen-verifiziert.

### Zahlungsmittel BG-16 bis BG-19

- **Zuordnung (XRechnung 3.0.2):** UNTDID-4461-Code `48`, `54`, `55` (Karte) verlangt die Gruppe BG-18 (BR-DE-24-a), Code `59` (SEPA-Lastschrift) die Gruppe BG-19 (BR-DE-25-a). Bei diesen Codes ist BG-17 (Zahlungsempfänger-Konto) verboten (BR-DE-24-b, BR-DE-25-b); die Software gibt es dort nicht aus. Die Gläubiger-ID (BT-90) steht nur bei BG-19 (BR-DE-30), die belastete IBAN (BT-91) ist dort Pflicht und muss gültig sein (BR-DE-20, BR-DE-31).
- **Karte (BG-18):** BT-87 ist die **gekürzte** Kartennummer. EN 16931 BR-51 begrenzt sie auf 10 Zeichen inklusive Maskierung; die Software speichert nur die **letzten 4 Ziffern** (BR-51 verweist sinngemäß auf die Maskierung nach PCI DSS, bei der höchstens die ersten 6 und die letzten 4 Ziffern lesbar bleiben; die volle Nummer wird nie erfasst, gespeichert oder protokolliert). BT-88 Karteninhaber optional. Das Kartennetz (UBL `NetworkID`) ist Pflichtangabe der Software, CII kennt es nicht.
- **Lastschrift (BG-19):** Mandatsreferenz (BT-89), Gläubiger-ID (BT-90) und belastetes Konto (BT-91). Die Gläubiger-ID wird nach dem EPC-Rulebook (SEPA Core Direct Debit) geprüft: Format, für Deutschland 18 Zeichen, Prüfziffer MOD 97-10 über die Id ohne Geschäftsbereichskennung. Die Mandatsreferenz hat höchstens 35 Zeichen aus dem Rulebook-Zeichensatz (die Software verlangt zusätzlich: ohne Leerzeichen).
- **Rückfall, nie Blocker:** Fehlen Angaben (Karte: letzte 4 Ziffern oder Netz; Lastschrift: Gläubiger-ID, Mandat, IBAN oder Fälligkeitsdatum), gibt die E-Rechnung Code `1` (nicht festgelegt) aus, und das Festschreiben zeigt einen Hinweis. **Gutschriften** tragen nie BG-18/BG-19. Der Gläubiger-ID-Schemacode `SEPA` bei BT-90 ist die Ausnahme in BR-CL-10 (EN-16931-Schematron 1.3.13).
- **Vorabankündigung:** Das PDF einer Lastschriftrechnung nennt Betrag, Fälligkeitsdatum, die maskierte IBAN, Mandatsreferenz und Gläubiger-ID (Pre-Notification nach Rulebook). Die **Frist** (laut EPC-Rulebook für SEPA Core Direct Debit in der aktuellen Fassung regulär 14 Kalendertage, per Vereinbarung kürzer) prüft die Software nicht; sie ist Sache der Mandatsvereinbarung (Betreiber/Steuerberater).
- **Quellen:** EN 16931-1:2017 (BG-16 bis BG-19, BT-81, BT-87 bis BT-91, BR-49 bis BR-51, BR-61, BR-CO-27); EN-16931-Schematron 1.3.13 (BR-CL-10); XRechnung 3.0.2 (BR-DE-20, BR-DE-23 bis BR-DE-25, BR-DE-30, BR-DE-31); UNTDID 4461; EPC SEPA Core Direct Debit Rulebook (Gläubiger-ID, Mandat, Vorabankündigung); PCI DSS v4.0 (Maskierung der Kartennummer, Req. 3.4.1; [ungesichert]: Nummerierung vor Nutzung prüfen). Umsetzung `src/lib/einvoice/payment-means.ts`, `xrechnung.ts`, `cii.ts`; Aufbau siehe `docs/ARCHITEKTUR.md`.

### Einzelpreis mit Nachkommastellen und Positionszeitraum

- **BT-146 (Einzelpreis netto) mit bis zu 5 Nachkommastellen.** Ist ein Einzelpreis in tausendstel Cent gespeichert (`unitNetPriceMilliCents`), gibt der Export `cbc:PriceAmount` (UBL) bzw. `ram:ChargeAmount` (CII) mit 5 Stellen aus (`src/lib/einvoice/xrechnung.ts:193`, `src/lib/einvoice/cii.ts:114`, z. B. `0.00200`); ohne Sub-Cent-Anteil bleibt es zweistellig wie bisher (Bestandsbelege byte-gleich). Der KoSIT-Validator bleibt Gate (`npm run validate:erechnung`, 65 Dokumente, 5 Stellen akzeptiert); ein Rückfall über die Basismenge (BT-149) war nicht nötig.
- **BT-131 (Positionsnetto) bleibt zweistellig** (BR-DEC-23): Menge × exakter Preis, kaufmännisch auf ganze Cent gerundet (`src/lib/pricing/line.ts:41`). Die Dokumentsummen folgen den gerundeten Positionsnetten.
- **BG-26 (Rechnungszeitraum der Position: BT-134 Beginn, BT-135 Ende)** wird je Position ausgegeben, wenn ein Zeitraum gespeichert ist: UBL `cac:InvoicePeriod` im `cac:InvoiceLine`, CII `ram:BillingSpecifiedPeriod` in der Positionsabrechnung (`xrechnung.ts:461`, `cii.ts:203`). Daten als Berliner Kalendertag.
- **Brutto-Eingabe:** Die Rückrechnung aus einem Bruttopreis geschieht beim Anlegen; die Rechnung selbst trägt nur Nettopreise, Steuerbasis und Steuer je Satz (Details § 16, Punkt 15).
- **Quellen:** EN 16931-1:2017 (BT-131, BT-134, BT-135, BT-146, BG-26, BR-DEC-23); CEN/TS 16931-3-2 (UBL-Bindung) und CEN/TS 16931-3-3 (CII-Bindung).

### Empfang von E-Rechnungen (Umsetzung)

**Pflicht:** Seit 1.1.2025 muss jeder inländische Unternehmer E-Rechnungen **empfangen** können (§ 14 Abs. 1 UStG, § 27 Abs. 38 UStG). Ein E-Mail-Postfach genügt (BMF-Schreiben v. 15.10.2024, BStBl I S. 1320, geändert durch BMF-Schreiben v. 15.10.2025). Die Software ist **kein** Pflichtbestandteil dieses Empfangs, bietet aber eine Ablage mit Lesefassung und Prüfung an („Belege“, `/eingang`, REST `/api/v1/IncomingInvoice`, MCP `receive_incoming_invoice`).

**Was die Software tut:**

- **Annehmen und unverändert aufbewahren:** XML (UBL, CII), PDF mit eingebetteter XML (ZUGFeRD, Factur-X, XRechnung) oder sonstige Dateien (PDF, Bild). Die Originaldatei wird mit SHA-256 write-once im Belegarchiv abgelegt, nie verändert und nie gelöscht (Abschnitt 6 und 7). Bei einer Hybrid-Rechnung wird die eingebettete XML zusätzlich als eigene Datei abgelegt; sie ist maßgeblich (BMF-Schreiben v. 15.10.2025).
- **Einordnen:** EN-16931-konforme Syntax (UBL, CII) und Profil (BT-24) gelten als E-Rechnung; MINIMUM, BASIC WL und ZUGFeRD 1.0 sind **keine** vollständigen E-Rechnungen im Sinne der EN 16931 und werden als solche gekennzeichnet (Profile unterhalb der EN 16931 genügen nach dem BMF-Schreiben v. 15.10.2024 nicht als E-Rechnung); PDF/Bild ohne XML ist eine „sonstige Rechnung“. Typ 389 (Gutschrift im Selbstabrechnungsverfahren) wird als „vom Kunden über Ihre Leistung ausgestellt“ gekennzeichnet.
- **Prüfen:** Mit dem Validator der Koordinierungsstelle für IT-Standards (KoSIT, Version 1.6.3) und der Konfiguration XRechnung 3.0.2 (Schema, EN 16931, XRechnung); Ergebnis je Prüfung unveränderlich. Fehlerarten: **Format** (Schema), **Regel** (EN 16931/XRechnung) und **Warnung**; Status `VALID`, `WARNINGS`, `INVALID`, `NOT_CHECKED` (Prüfung nicht möglich, z. B. Zeit, Speicher, Profil ohne Szenario, Prüfer nicht verfügbar) und `NOT_APPLICABLE` (keine vollständige E-Rechnung). Eine nicht bestandene Prüfung verhindert die Annahme **nicht**: die Datei bleibt als Eingang aufbewahrt.
- **Lesefassung:** Parteien, Positionen, Steuern, Summen (mit rechnerischer Gegenprobe), Zahlungsangaben und Hinweise werden als Text dargestellt; maßgeblich bleibt immer die Originaldatei.
- **Empfang über ein eigenes Postfach (optional, standardmäßig aus):** Die Software kann ein eigens für Rechnungen eingerichtetes Postfach per IMAP abrufen und legt XML- und PDF-Anlagen zunächst in einer Zwischenablage zur Sichtung ab. Erst „Übernehmen“ ist die Annahme: Dann gilt der Ablauf oben (unveränderliche Ablage im Belegarchiv mit SHA-256, Prüfung); Absender-Domain, Betreff, Empfangs- und Abrufzeit werden als Herkunft der Mail festgehalten (Absender laut Mail, nicht geprüft). Mails im Postfach werden nie gelöscht oder verschoben; der Empfangskanal bleibt damit das Postfach des Unternehmens (BMF-Schreiben v. 15.10.2024, BStBl I S. 1320).

**Was die Software nicht tut:** Sie bewertet nicht, ob eine Rechnung sachlich richtig ist oder zum Vorsteuerabzug (§ 15 UStG) berechtigt, sie bucht und kontiert nicht, und sie übernimmt nichts aus einem Postfach ohne Entscheidung des Anwenders. Ob eine Rechnung mit Bild und XML inhaltlich übereinstimmt, vergleicht sie nicht. Prüfung durch den Steuerberater bleibt erforderlich.

**Sicherheit:** Fremde Dateien werden nie im Hauptprozess ungeschützt gelesen: XML ohne DTD und externe Entitäten mit Größen-, Tiefen- und Elementgrenzen, PDF in einem isolierten Worker mit Grenzen für Entpackung und Laufzeit, der Validator als eigener Prozess ohne Umgebungsvariablen der Anwendung, mit Zeit- und Speichergrenze; externe Verweise im Dokument werden nicht aufgelöst.

**Quellen:** [§ 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html) · [§ 27 UStG](https://www.gesetze-im-internet.de/ustg_1980/__27.html) · [BMF-FAQ E-Rechnung](https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html) · [BMF-Schreiben 15.10.2025 obligatorische E-Rechnung](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/2025-10-15-einfuehrung-obligatorische-e-rechnung.html) · [KoSIT-Validator](https://github.com/itplr-kosit/validator) · [Validator-Konfiguration XRechnung](https://github.com/itplr-kosit/validator-configuration-xrechnung)
**Stand:** 2026-11

### Ausnahmen von der E-Rechnungspflicht

Kleinbeträge ≤ 250 € brutto (§ 33 UStDV) · Fahrausweise (§ 34) · Kleinunternehmer-Ausstellung (§ 34a/§ 19) · B2C · bestimmte steuerfreie Umsätze (§ 4 Nr. 8–29). Pflichtangaben müssen im strukturierten XML **maschinenlesbar** enthalten sein.

**Quellen:** [§ 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html) · [§ 27 UStG](https://www.gesetze-im-internet.de/ustg_1980/__27.html) · [BMF-FAQ E-Rechnung](https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html) · [BMF-Schreiben 15.10.2025 obligatorische E-Rechnung](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/2025-10-15-einfuehrung-obligatorische-e-rechnung.html) · [Haufe — BMF E-Rechnung](https://www.haufe.de/finance/buchfuehrung-kontierung/bmf-schreiben-e-rechnung_186_634646.html)
**Stand:** 2026-06-09

---

## 5. B2G E-Rechnung + Leitweg-ID

**Kurzregel:** Im **B2G** (Rechnung an die öffentliche Hand) ist die E-Rechnung des Bundes seit **27.11.2020** Pflicht (ERechV). Pflichtformat: **XRechnung**, alternativ jedes EN-16931-konforme Format. Kern-Pflichtfeld: die **Leitweg-ID** (BT-10). **Wichtig:** B2G (ERechV, Leitweg-ID, BMI) ist rechtlich getrennt von der B2B-Pflicht (§ 14 UStG, BMF) — im B2B gibt es **keine** Leitweg-ID.

### B2G-Eckdaten (ERechV)

| Anforderung | Wert/Norm |
|-------------|-----------|
| Rechtsgrundlage | ERechV (auf § 4a EGovG), in Kraft 27.11.2018; subzentrale Auftraggeber 27.11.2019 |
| Lieferantenpflicht (Bund) | seit **27.11.2020** (§ 3 ERechV) |
| Bagatellgrenze (Bund) | keine Pflicht bei **Direktauftrag ≤ 1.000 €** (§ 3 Abs. 3 ERechV) |
| Pflichtformat | XRechnung (§ 4 Abs. 1 ERechV); alternativ EN-16931-konform (z.B. ZUGFeRD ab Profil EN 16931/COMFORT) |
| Profil-Falle | MINIMUM/BASIC-WL erfüllen EN 16931 **nicht** → werden abgelehnt |

### Pflichtangaben B2G zusätzlich zu § 14 Abs. 4 UStG (§ 5 ERechV)

| Feld | Norm |
|------|------|
| **Leitweg-ID** in BT-10 „Buyer Reference" | § 5 Abs. 1 ERechV |
| Bankverbindung des Rechnungsstellers | § 5 Abs. 1 ERechV |
| Zahlungsbedingungen | § 5 Abs. 1 ERechV |
| De-Mail-/E-Mail-Adresse des Rechnungsstellers | § 5 Abs. 1 ERechV |
| Lieferantennummer (sofern vorher übermittelt) | § 5 Abs. 2 ERechV |
| Bestellnummer (sofern vorher übermittelt) | § 5 Abs. 2 ERechV |
| Alle USt-Pflichtangaben nach § 14 Abs. 4 UStG | bleiben zusätzlich erforderlich |

### Leitweg-ID — Format (KoSIT-Formatspezifikation v2.0.2, 28.07.2021)

- **Aufbau:** Grobadressierung **2–12 Ziffern** (numerisch) + optionale Feinadressierung **bis 30 alphanumerische Zeichen** + **2-stellige Prüfziffer**; Teile durch Bindestrich getrennt. Gesamtlänge ca. 5–46 Zeichen.
- **Prüfziffer:** nach **ISO/IEC 7064 Mod 97-10** (wie IBAN) — *primärquellen-bestätigt* in der KoSIT-Spezifikation.
- **Beispiele:** mit Feinadressierung `04011000-12345ABCXYZ-86`; ohne `991-0123456789-01`.
- **Erste zwei Stellen = Empfängerkreis:** 01 SH, 02 HH, 03 NI, 04 HB, 05 NW, 06 HE, 07 RP, 08 BW, 09 BY, 10 SL, 11 BE, 12 BB, 13 MV, 14 SN, 15 ST, 16 TH; **99 = Bund**.
- **Umsetzung:** Die Leitweg-ID wird als **BT-10** (Buyer reference) **und** als elektronische Adresse des Erwerbers **BT-49 mit Schema `0204`** ausgegeben (UBL und CII). Die Eingabe wird gegen das Format und die **Prüfziffer (Mod 97-10)** geprüft (`isValidLeitwegId`); Quelle: KoSIT-Formatspezifikation v2.0.2 (s. o.). Die ID bleibt vom Auftraggeber vorgegeben und wird nie generiert.
- Die Leitweg-ID wird vom **öffentlichen Auftraggeber mitgeteilt** (Vertrag/Bestellung) — der Lieferant erfindet sie nicht selbst.

### ⚠️ KORRIGIERT — Bundes-Präfixe 991/992/993

> **Frühere Annahme (FALSCH/refuted):** 991 = unmittelbare, 992/993 = *mittelbare* Bundesverwaltung.
>
> **Korrekt (laut offizieller e-rechnung-bund.de-FAQ):** **Alle drei Präfixe gehören zur UNMITTELBAREN (direkten) Bundesverwaltung:**
> - **991** = unmittelbare Bundesverwaltung / Verfassungsorgan, Empfang über **OZG-RE**
> - **992** = unmittelbare Bundesverwaltung, Empfang über **OZG-RE**
> - **993** = unmittelbare Bundesverwaltung **mit Eigenlösung** (nicht über OZG-RE)

### ⚠️ Portal-Konsolidierung 2025

Das **ZRE** (Zentrales Rechnungseingangsportal, ITZBund) wurde am **19.09.2025 abgeschaltet**; die gesamte unmittelbare Bundesverwaltung wurde auf die **OZG-RE** migriert. Seither gibt es nur noch **EIN** Bundes-Eingangsportal (OZG-RE, Login `xrechnung-bdr.de`). Veraltete Doku, die 991 noch dem ZRE zuordnet, führt zu Zustellfehlern.

### Übermittlungswege OZG-RE

(1) Web-Erfassung · (2) Datei-Upload (XML) · (3) E-Mail · (4) **Peppol** (Adressierung Schema `0204:<Leitweg-ID>`; Leitweg-ID steht zusätzlich in BT-10).
> **[ungesichert]** Aussage „Peppol ist der EINZIGE Weg für vollautomatischen M2M-/Massenversand" nicht primärquellen-verifiziert (E-Mail-Route kann teilautomatisiert betrieben werden).

### Länder-B2G

> **[ungesichert]** Die Länder regeln B2G heterogen (abweichende Stichtage/Schwellen, teils nur Empfangs- statt Lieferantenpflicht). Konkrete Einzelwerte (z.B. 1.000-€-Schwelle BW/HH/SL, Stichtage HB 27.11.2020, SL/BW 01.01.2022) stammen aus Sekundärquellen — vor konkretem Mandat die jeweilige Landes-E-Rechnungsverordnung prüfen.

**Quellen:** [ERechV](https://www.gesetze-im-internet.de/erechv/BJNR355500017.html) · [§ 4 ERechV](https://www.gesetze-im-internet.de/erechv/__4.html) · [§ 5 ERechV](https://www.gesetze-im-internet.de/erechv/__5.html) · [KoSIT Leitweg-ID v2.0.2](https://leitweg-id.de/wp-content/uploads/2021/08/Leitweg-ID-Formatspezifikation-v2-0-2.pdf) · [e-rechnung-bund.de — Buyer Reference](https://e-rechnung-bund.de/en/faq/how-is-a-buyer-reference-structured/) · [e-rechnung-bund.de — Plattform-Konsolidierung](https://e-rechnung-bund.de/en/successful-platform-consolidation/)
**Stand:** 2026-06-09

---

## 6. GoBD — Unveränderbarkeit, Verfahrensdokumentation, Nummernkreise

**Kurzregel:** Die GoBD (BMF, zuletzt 2. Änderung 14.07.2025) konkretisieren §§ 145–147 AO / §§ 238 ff. HGB für die elektronische Buchführung. Vier Software-Kerngrundsätze: Nachvollziehbarkeit, Vollständigkeit, **Unveränderbarkeit**, zeitgerechte Erfassung. **GoBD-Konformität braucht zusätzlich eine Verfahrensdokumentation des Anwenders.**

### Unveränderbarkeit (§ 146 Abs. 4 AO, § 239 Abs. 3 HGB)

- Eine Buchung/Aufzeichnung darf **nicht** so verändert werden, dass der **ursprüngliche Inhalt nicht mehr feststellbar** ist; ebenso unzulässig sind Änderungen, bei denen ungewiss bleibt, ob sie ursprünglich oder später erfolgten.
- **Software-Anforderungen (GoBD Rz 107 ff.):** Einmal erfasste Daten dürfen nicht ohne Kenntlichmachung überschrieben/gelöscht/geändert werden. Sicherstellung per Schreibschutz, **Festschreibung (Lock)**, Protokollierung, **Historisierung/Versionierung** (Rz 58–60).
- **Umsetzung in zwei Ebenen:** Das Programm lässt Änderungen an festgeschriebenen Daten nicht zu (`src/lib/db.ts`, auch bei verschachteltem Schreiben, `src/lib/db-nested-guard.ts`). Zusätzlich sperrt die Datenbank selbst das Ändern und Löschen (Trigger, `src/lib/db-guards`), für PostgreSQL und SQLite aus derselben Beschreibung. Das gilt für das Änderungsprotokoll, Journal, Zahlungen, Archivnachweise, Anlagen-, Bank- und Kassennachweise, für festgeschriebene Rechnungen mit ihren Positionen, erstellte Mahnungen, versendete Angebote und erstellte Lieferscheine sowie für die Dateiangaben der Eingangsbelege. Bearbeitungsstände (Status, Zuordnung zu Projekt oder Kostenstelle) bleiben änderbar.
- **Korrekturen** festgeschriebener Belege nur per nachvollziehbarer **Storno-/Korrekturbuchung mit Protokoll**.
- **Journal der Vorerfassung:** Journalbuchungen werden nie geändert oder gelöscht (Sperre im Programm und in der Datenbank, Schreiben nur über den Journal-Dienst); eine Korrektur ist eine Gegenbuchung mit eigener Nummer und Verweis auf die ursprüngliche Buchung. Nummern laufen je Geschäftsjahr lückenlos, jede Buchung steht mit dem SHA-256 ihres Inhalts im Änderungsprotokoll (siehe § 27).
- **Perioden (Monatssperre):** Ein geschlossener Monat nimmt keine Buchung mit Buchungsdatum in diesem Monat an; das gilt für jeden Schreibpfad (Lauf, Handbuchung, Zahlung, Storno, Belegbuchung, Klär-Aktionen). Die Prüfung läuft in der Transaktion des Schreibens, nicht nur in der Oberfläche. Monate werden der Reihe nach geschlossen; Wiederöffnen verlangt einen Grund und steht im Änderungsprotokoll (Schließen, Öffnen, Übergabe mit Akteur und Zeit).
- **Storno-Buchungsdatum:** Eine Gegenbuchung trägt das Buchungsdatum des Originals; liegt dieses in einem geschlossenen Monat, wird sie im nächsten offenen Monat gebucht und die Verschiebung ausgewiesen. Die Rückverweise (`reversesEntryId`) bleiben erhalten.
- **Übergabe und Nachtrag:** „An Kanzlei übergeben“ markiert einen geschlossenen Monat als gemeldet. Wird er danach wieder geöffnet, gilt er bis zur nächsten Übergabe als **Nachtrag** (Merker `supplementOpen`); die Kanzlei erfährt so von jeder Änderung nach der Übergabe. Die Übergabe ist keine Festschreibung im Sinn eines Schreibschutzes.
- Rz 109: Export in Office-Programm → unprotokolliertes Editieren → Reimport ist **unzulässig**. Ein schreibgeschütztes PDF erfüllt die Unveränderbarkeit **nicht**, wenn die Daten vorher unprotokolliert editierbar waren.
- **Eingangsrechnungen aus dem Postfach:** Eine Anlage in der Zwischenablage ist noch kein Beleg und nicht festgeschrieben; sie wird erst mit „Übernehmen“ als Eingangsrechnung angenommen und unveränderlich abgelegt (Rz 107 ff.). Verwerfen und Wiederherstellen werden mit Zeitpunkt und Benutzer im Aktivitätsprotokoll festgehalten; eine verworfene Anlage bleibt als Mail im Postfach des Unternehmens und die Datei 30 Tage umkehrbar in der Zwischenablage. Wer eine als Rechnung erkannte Datei verwirft, entscheidet selbst über die Aufbewahrung (§ 147 AO, Abschnitt 7).
- **Festschreibung** zeitnah: Kasse täglich; laufende unbare Buchungen mindestens monatlich/analog USt-Voranmeldung. *(„monatlich"/„analog USt-VA" = Verwaltungs-/Literaturauslegung, keine starre Gesetzes-Tagesfrist — **[ungesichert]** Festschreibungsfrist.)*
- **Festschreibung in dieser Software:** Jede Journalbuchung ist mit dem Speichern fest (Zeitpunkt, Person, laufende Nummer, Prüfsumme) und nur durch eine Gegenbuchung zu ändern. Der Monatsabschluss sperrt zusätzlich jede weitere Buchung in diesen Monat; Wiederöffnen verlangt einen Grund, beides steht mit Person und Zeitpunkt im Änderungsprotokoll. Auf Wunsch (`Einstellungen → Buchhaltung → Monate abschließen`, Standard aus) schließt das Programm vergangene Monate zum Ende des Folgemonats von selbst, mit mindestens sieben Tagen Vorwarnung und nur, wenn im Monat nichts mehr offen ist.

### Verfahrensdokumentation (GoBD Rz. 151 bis 155)

- **Pflicht je DV-System**, größen-/rechtsformunabhängig. Vier Teile: (1) allgemeine Beschreibung, (2) Anwenderdokumentation, (3) technische Systemdokumentation, (4) Betriebsdokumentation.
- Muss den Prozess vom **Belegeingang bis zur Verbuchung/Aufbewahrung** abbilden, inkl. **aktueller UND historischer** Verfahrensstände über die Aufbewahrungsfrist (Rz 34).
- Keine gesetzliche Form / kein Pflicht-Muster; für KMU genügt eine kompakte individuelle Doku. Fehlen ist nur dann ein **schwerer Mangel** (mögliche Verwerfung der Buchführung), wenn Nachvollziehbarkeit/Nachprüfbarkeit beeinträchtigt sind.
- **In der Software (`Einstellungen → Prüfung → Verfahrensdokumentation`):** Programm, Einstellungen, Nummernkreise, Benutzer und Rechte, Automatiken, Speicherorte und das Datenmodell trägt die Software aus dem echten Stand ein (`src/domain/procedure-doc/facts.ts`). Was sie nicht wissen kann (Zuständigkeiten, Posteingang, Scannen und Vernichten, Kasse, Serverstandort, Sicherung, Steuerbüro, Vorsystem, Kontrollen), fragt ein Fragebogen in zehn Schritten ab. „Weiß ich nicht“ ist erlaubt und steht im Dokument als „Offen, noch zu klären“. Nicht genutzte Programmteile stehen ausdrücklich als „wird nicht genutzt“ darin.
- **Gliederung:** allgemeine Beschreibung, Anwenderdokumentation, technische Systemdokumentation mit Tabellen und Feldern, Betriebsdokumentation (Rz. 153), dazu internes Kontrollsystem (Rz. 100 bis 102) und das Erfassen von Papier (Rz. 136 bis 141).
- **Fassungen:** Die Freigabe nennt Name, „gültig ab“ und Anlass. Das PDF (PDF/A-3b) wird einmalig ins Belegarchiv geschrieben, die SHA-256-Summe steht an der Fassung und in der Hash-Kette des Änderungsprotokolls (`PROCEDURE_DOC/APPROVE`) und wird vor jeder Ausgabe verglichen. Frühere Fassungen bleiben mit „gültig von/bis“ abrufbar. Ändert sich etwas Wesentliches (Einstellung, Benutzer, Bankkonto, Automatik, Haupt- oder Nebenversion), nennt die Seite die Änderungen und schlägt eine neue Fassung vor; reine Fehlerbehebungen lösen nichts aus.
- **Grenze:** Das Dokument beschreibt den Ablauf, es stellt ihn nicht her. Der Betrieb muss sich daran halten und die Angaben prüfen. Es ist keine steuerliche Beratung und keine Bescheinigung.

### GoBD-Belegfunktion (Rz 77) — zusätzlich zu § 14 UStG

Eindeutige **Belegnummer** · Aussteller/Empfänger · Betrag bzw. Mengen-/Wertangaben · Währung/Wechselkurs bei Fremdwährung · Erläuterung des Geschäftsvorfalls · Belegdatum · ggf. verantwortlicher Aussteller. Geschäftsvorfälle müssen sich **lückenlos verfolgen** lassen (Rz 32).

### Internes Kontrollsystem (GoBD Rz. 100 bis 102)

- **Kontrollen (`Einstellungen → Prüfung → Übersicht`, `src/domain/audit/controls/`):** Nummernkreise (Lücken, Doppelte), zeitgerechte Erfassung (Belege und Bankumsätze nach 10 Tagen, Kasse täglich, Buchungen bis Ende des Folgemonats), Abstimmung (Rechnungen gegen Journal, Zahlungen gegen Bank, Kontostand gegen Buch, Kasse gegen Zählung, Anschluss der Kontoauszüge), Belege (fehlend, doppelt, Pflichtangaben), Schutz der Daten (Änderungsprotokoll, Archiv, Sicherung, Probe der Rücksicherung), Zugang, Verfahrensdokumentation. Jede Kontrolle nennt ihr Ergebnis mit Zahl und die Fundstelle.
- **Ausübung:** Zu Beginn jedes Monats hält die Software das Ergebnis aller Kontrollen als Kontrollbericht fest. Die SHA-256-Summe des Inhalts steht am Bericht und in der Hash-Kette (`CONTROL_REPORT/CREATE`) und wird bei jeder Anzeige und Ausgabe verglichen. Der Inhaber bestätigt mit „Gesehen“ und Bemerkung; die Bestätigung ist ein eigener Eintrag.
- **Lücken in Nummernkreisen** sind nicht verboten, müssen aber erklärbar sein. Der Inhaber erklärt sie einmalig mit Begründung (`NUMBER_GAP/EXPLAIN`); die Erklärung bleibt unverändert stehen. Ein Kreis darf mitten drin beginnen; Nummern aus einem früheren Programm, die zu keinem eigenen Muster passen, werden nur auf Doppelte geprüft.
- **Grenze:** Die Kontrollen zeigen Auffälligkeiten. Sie ersetzen weder die Durchsicht durch den Betrieb noch die Steuerberatung und sind keine Bescheinigung.

### Zwei verschiedene „Lückenlosigkeits"-Begriffe (Stolperfalle)

| Begriff | Quelle | Anforderung |
|---------|--------|-------------|
| Rechnungsnummern-Folge | § 14 UStG / UStAE 14.5 Abs. 10 | **KEINE** lückenlose Folge nötig — nur Einmaligkeit |
| Geschäftsvorfälle | GoBD Rz 32 | **Lückenlose** Nachvollziehbarkeit nötig |

→ Software: **Einmaligkeit** + Storno-/Lücken-Dokumentation, **keine** erzwungene gap-free Sequenz, die Stornos verdeckt.

### Zeitgerechte Erfassung

- Unbare Geschäftsvorfälle grundsätzlich binnen **10 Tagen** (Rz 47); Kasse **täglich** (§ 146 Abs. 1 S. 2 AO); periodenweise zulässig, wenn unbare Vorfälle eines Monats bis Ablauf des Folgemonats gebucht und Belege gesichert sind (Rz 50).
- **Zeitnähe im Journal (GoBD Rz. 47, 50):** Die Anwendung weist auf Eingangsbelege hin, die länger als 10 Tage ungebucht sind, und auf Buchungsaufgaben, die länger als 10 Tage warten. Das ist ein Hinweis, keine Sperre; die Frist ist eine Auslegung der Zeitnähe (Verwaltungs-/Literaturmeinung). Bank und Kasse sind noch nicht erfasst.
- **Kontierung am elektronischen Beleg (GoBD Rz. 64):** Die Kontierung eines Eingangsbelegs (Kategorie, Konto, Steuerschlüssel je Zeile) wird in `IncomingAllocation` neben dem unveränderlichen Original gespeichert; das Original bleibt unberührt. Nach der Buchung ist sie gesperrt; Korrekturen sind Storno und Neubuchung.

### 2. GoBD-Änderung v. 14.07.2025 (E-Rechnungs-Archivierung)

Bei E-Rechnungen ist der **strukturierte XML-Teil** das **aufbewahrungspflichtige Original**, unverändert und maschinell auswertbar zu archivieren. Bei Hybridformaten (ZUGFeRD) muss der menschenlesbare PDF-Teil **nur dann** zusätzlich aufbewahrt werden, wenn er **zusätzliche/abweichende** steuerlich relevante Informationen enthält. Formatumwandlung des XML (nur PDF speichern) löscht das Original und ist **unzulässig**.

### Cloud/SaaS

Cloud-Nutzung ist der On-Premise-Speicherung gleichgestellt (GoBD Abschn. 1.11). Cloud außerhalb DE → Bewilligungs-/Mitteilungspflicht: EU-Mitgliedstaat ohne Bewilligung aber mit Mitteilung (§ 146 Abs. 2a AO), Drittstaat nur mit Bewilligung (§ 146 Abs. 2b AO).

### Nummernkreise über die Rechnung hinaus (§ 33)

- Die gesetzliche Pflicht zur **fortlaufenden, einmalig vergebenen Nummer** (§ 14 Abs. 4 Nr. 4 UStG, siehe Abschnitt 1) gilt ausdrücklich nur für **Rechnungen** (inkl. Gutschrift, Korrektur, Abschlags-/Schlussrechnung — alles, was `§ 14 Abs. 1 UStG` als Rechnung definiert). Für Angebote, Auftragsbestätigungen, Proforma-Rechnungen und Lieferscheine gibt es **keine** vergleichbare gesetzliche Nummernkreis-Pflicht.
- **Bewusste Projektentscheidung:** Angebots-, Auftragsbestätigungs- und Lieferschein-Nummern werden dennoch **bei Erstellung** (nicht erst beim Versand/Festschreiben) vergeben, analog zur bisherigen Rechnungsnummern-Logik der Software. Lücken in diesen Nummernkreisen (verworfene Entwürfe, gelöschte Datensätze) sind **unschädlich**, da für diese Belegarten keine Einmaligkeits-/Lückenlosigkeits-Pflicht besteht — anders als bei der Rechnungsnummer, wo Lücken zwar ebenfalls zulässig sind (siehe „Zwei verschiedene Lückenlosigkeits-Begriffe" oben), aber stets nachvollziehbar bleiben müssen (GoBD Rz 32).
- **Lieferschein-Entwurf.** Ein Lieferschein kann als Entwurf (`DRAFT`) angelegt und bearbeitet werden; er trägt weder Nummer noch Snapshot und reserviert keine Menge. Nummer, Snapshots, Druckoptionen und die Layout-Version entstehen erst beim Erstellen (DRAFT → CREATED), das die Restmenge hart prüft. Damit bleibt die Regel „Nummer bei Erstellung“ erhalten; verworfene Entwürfe verbrauchen keine Nummer. Die Parallel-Absicherung der Belegflüsse (Zeilensperre unter PostgreSQL) ist in `docs/LIMITATIONEN.md` mit ihren Grenzen beschrieben; für Teilrechnung und Zahlung folgt aus dem Lasttest keine Sperr-Garantie.
- Kunden- und Artikelnummern (`assignCustomerNumber`/`assignArticleNumber`) sind **rein organisatorische** Nummernkreise ohne eigene gesetzliche Grundlage — vergleichbar mit den in Abschnitt 6 oben beschriebenen mehreren zulässigen Nummernkreisen (zeitlich/geografisch/organisatorisch), hier nur auf Stammdaten statt Belege angewendet.
- Nummernkreis-**Änderungen** (Muster, Präfix, nächste Nummer) protokolliert die Software im `ChangeLog` (`entity: "SETTINGS"`, `entityId: "NUMBER_RANGE:<docType>"`) und lehnt ein **Zurückdrehen** der nächsten Nummer unterhalb bereits vergebener Nummern ab — Konsequenz aus der Einmaligkeits-Pflicht bei Rechnungen (§ 14 Abs. 4 Nr. 4 UStG) sowie aus der allgemeinen GoBD-Nachvollziehbarkeit (Rz 32) für alle übrigen Belegarten.

### Layoutänderungen vs. Beleginhalt (Briefpapier/Druckoptionen)

- Briefpapier (Logo, Farben, Ränder, Fußzeile) und Druckoptionen (welche Spalten/Marken/Seitenzahlen erscheinen) sind **reine Darstellung** eines Belegs, kein Bestandteil des rechtlich maßgeblichen **Beleginhalts** (Pflichtangaben nach § 14 Abs. 4 UStG, EN-16931-Kernfelder). Eine spätere Änderung des Briefpapiers/der globalen Druckoptionen wirkt sich deshalb auf **Nachdrucke bereits festgeschriebener Belege** aus (das PDF wird bei jedem Abruf/Nachdruck aus dem aktuellen Theme neu gerendert) — das ist mit der GoBD-Unveränderbarkeit (§ 146 Abs. 4 AO, Abschnitt 6 oben) vereinbar, **solange** die inhaltstragenden Daten (Positionen, Beträge, Steuersätze, Nummer, Datum) unverändert aus dem festgeschriebenen Datensatz bzw. Snapshot stammen und die maschinenlesbare E-Rechnung (XRechnung-XML/ZUGFeRD-Datenteil) vom Layout vollständig unberührt bleibt.
- Je-Beleg-Druckoptionen (`printOptionsJson` auf Invoice/Quote/DeliveryNote) sind deshalb — wie jeder andere Beleginhalt — nach Festschreibung **nicht mehr änderbar** (Domain-Guard, Status muss `DRAFT` sein); das betrifft ausschließlich die Anzeige-Auswahl (z.B. „Artikelnummer-Spalte anzeigen"), nicht die zugrunde liegenden Daten.
- **Angebote, Auftragsbestätigungen, Proforma-Rechnungen und Lieferscheine sind nach der Ausgabe unveränderlich.** Angebote, Auftragsbestätigungen und Proforma-Rechnungen sind, sobald sie abgesandt wurden, Handelsbriefe; die Wiedergabe der abgesandten Handelsbriefe ist aufzubewahren (§ 257 Abs. 1 Nr. 3 HGB, § 147 Abs. 1 Nr. 3 AO). Für Lieferscheine gilt das nur eingeschränkt: Bei Lieferscheinen, die keine Buchungsbelege sind, endet die Aufbewahrungsfrist mit dem Erhalt bzw. dem Versand der Rechnung (§ 147 Abs. 3 Satz 3 und 4 AO); die Ablaufhemmung nach § 147 Abs. 3 Satz 5 AO bleibt unberührt. Unabhängig davon sperrt das Programm ausgegebene Belege aus Gründen der Nachvollziehbarkeit und Unveränderbarkeit (GoBD Rz. 58 ff.): Sobald der Status den Entwurf verlassen hat, lehnt der geschützte Datenbankzugriff (`src/lib/db.ts`, `HandelsbriefImmutabilityError`) jede Anlage, Änderung und Löschung von Positionen sowie das Umhängen von Positionen zwischen Belegen ab. Am Beleg selbst bleiben nur Status (nur vorwärts, nie zurück in den Entwurf), Statuszeitpunkte, Entscheidungsnotiz, Verknüpfung zur Folgerechnung und Archivmarker änderbar; Löschen ist gesperrt. Korrekturen laufen über einen neuen Beleg (Duplizieren). Entwürfe bleiben frei bearbeitbar. Dies ist eine Beschreibung der Programmfunktion, keine Rechtsberatung.
- Der EPC-GiroCode (siehe unten) wird aus **denselben** bereits im Beleg vorhandenen Zahlungsdaten (IBAN, offener Betrag, Empfängername) gerendert — er fügt keine neue inhaltliche Information hinzu, sondern stellt vorhandene Pflichtangaben (§ 14 Abs. 4 Nr. 7/8 i.V.m. den Zahlungsbedingungen) zusätzlich maschinenlesbar für Banking-Apps dar.
- **PDF-Layouts.** Dieselbe Einordnung gilt für die sieben wählbaren PDF-Layouts (Kopf-/Tabellenstil, Summenlinie, Fußzeilenaufbau, `src/lib/pdf/layouts/`): **PDF-Layouts sind Darstellung** — der festgeschriebene Beleginhalt (Positionen, Beträge, Steuersätze, Nummer, Datum) bleibt davon unverändert, und die maschinenlesbare E-Rechnung (XRechnung-XML/ZUGFeRD-Datenteil) ist vom gewählten Layout vollständig unberührt (alle sieben Layouts rendern denselben `InvoicePdfData`/`einvoice`-Datensatz, nur unterschiedlich gesetzt). Anders als die übrigen Druckoptionen wird die **Layout-Kennung (`layoutId`) beim Festschreiben zusätzlich in den Druckoptionen eingefroren** (`freezePrintOptionsJson`, `src/domain/settings/print.ts`, aufgerufen aus `finalizeWithinTx`/`finalizeInvoice`, `src/domain/invoice/finalize.ts`) — eine spätere Änderung des Organisationsstandards oder der Typ-Zuordnung ändert dadurch NICHT mehr, mit welchem Layout ein bereits festgeschriebener Beleg nachgedruckt wird (Nachvollziehbarkeit des Reprints, GoBD Rz 32); ein Entwurf ohne eigene Layout-Wahl folgt dagegen weiterhin live der aktuellen Auflösung (Beleg-Override > Typ-Map > Organisationsstandard > „standard").

- **Layout-Designer.** Layout-Designs (`LayoutDesign`/`LayoutDesignVersion`) sind wie die festen Layouts **reine Darstellung**; XRechnung/ZUGFeRD-XML bleiben vom Design vollständig unberührt. Jede Speicherung mit geänderter Konfiguration erzeugt eine **unveränderliche Version** (Guard in `src/lib/db.ts`: kein Update/Delete einer Version, Designs werden nur archiviert, nie gelöscht). Der Beleg verweist über `layoutVersionId` auf die eingefrorene Version, sodass ein Nachdruck **Layout und Druckoptionen** der ersten Ausgabe wiedergibt (lesbare Wiedergabe, § 147 Abs. 2 AO; Unveränderbarkeit, § 146 Abs. 4 AO). Logo, Absenderzeile, Freitext-Fußzeile und Fußzeilen-Stammdaten werden bei Angebot, Auftragsbestätigung, Proforma und Lieferschein beim Nachdruck live gelesen; bei Rechnung und Mahnung ist die archivierte Datei (§ 20) die unveränderliche Wiedergabe. Das write-once-Belegarchiv (§ 20) bleibt für die archivierten Dateien führend. **Einfrierpunkte:** Rechnung beim Festschreiben; Mahnung bei der Erstellung (`Dunning.layoutVersionId`); Angebot, Auftragsbestätigung und Proforma beim ersten Verlassen des Entwurfs; Lieferschein, sobald er einen Nicht-Entwurfsstatus erhält (Anlage `CREATED`). Ein ausgegebener Beleg ohne eingefrorene Version — oder mit einer eingefrorenen, nicht mehr auffindbaren Version — rendert nie mit einem Design (nur mit dem festen Layout). Pflichtangaben sind nicht abschaltbar (Blöcke Absender, Empfänger, Meta, Positionen, Summen, Zahlung; Spalten Beschreibung, Menge, Gesamt); Betreff, Einleitung und Fußtext bestimmen nur die Reihenfolge — vorhandener Text wird immer gedruckt, sodass PDF und XML-Inhalt übereinstimmen. **Steuernummer und USt-IdNr des Leistenden** (§ 14 Abs. 4 Nr. 2 UStG) stehen in der automatischen Fußzeile; ist die Fußzeile ausgeblendet oder zeigt sie nur eigenen Text, werden beide automatisch in die Belegdaten des Kopfes aufgenommen (alle Belegarten); die Hinweise zu Steuerbefreiung, Aufbewahrung und Zahlungsbedingungen liegen im Zahlungsblock. Designs richten sich nach **DIN 5008 Form B** (Falzmarke 105 mm, Anschriftfeld 20 mm von links und 45 mm von oben, 85 x 45 mm; Informationsblock ab 125 mm); auch die sieben festen Layouts setzen Absenderzeile (Rücksendeangabe, 7 pt, bei Überlänge bis 6 pt, danach Umbruch an „ · “ in der Vermerkzone 45–62,7 mm) und Anschrift (ab 62,7 mm) nach Form B (Hotfix `din5008-absender`, 2026-11-12); bereits archivierte Rechnungs-/Mahnungs-PDFs bleiben unverändert. **Schriften:** fünf Familien (Liberation Sans, IBM Plex Sans, IBM Plex Serif, Source Serif 4, Inter) unter der SIL Open Font License 1.1, eingebettet als Subset (PDF/A-3b); Version, Quell-URL und SHA-256 je Datei in `assets/fonts/README.md`, Lizenztexte neben den Dateien.

### GiroCode / EPC-QR-Code (§ 37)

- Der GiroCode folgt dem **EPC069-12** „Quick Response Code Guidelines to Enable the Data Capture for the Initiation of a SEPA Credit Transfer", Version **002** (European Payments Council) — dem Industriestandard für QR-gestützte SEPA-Überweisungen, den u.a. die deutsche Kreditwirtschaft als „GiroCode" vermarktet.
- Kein eigenständiges Gesetz/keine UStG-Pflichtangabe — der GiroCode ist eine **freiwillige Zahlungserleichterung**, keine Rechnungsangabe. Software-seitig deshalb bewusst **fail-soft**: fehlt eine Voraussetzung (keine IBAN, kein SEPA-tauglicher Betrag, Name > 70 Zeichen, Zahlungsart ohne offenen Betrag), entfällt der Code **ersatzlos** — er darf den restlichen Beleg (insb. die Pflichtangaben) nie blockieren.
- Nur **EUR** wird unterstützt (EPC069-12 beschränkt den Standard-QR-Code faktisch auf SEPA/EUR-Überweisungen); Fremdwährungsrechnungen bleiben ohne GiroCode (siehe `docs/LIMITATIONEN.md`).

### Lastschrift-Snapshot beim Festschreiben

Beim Festschreiben einer Rechnung mit Zahlungsmethode `59` friert die Software Gläubiger-ID, Mandatsreferenz, Unterschriftsdatum, Kunden-IBAN und Kontoinhaber in `Invoice.directDebitSnapshotJson` ein (im selben Schreibvorgang wie die übrigen Snapshots, `finalizeWithinTx`). Spätere Änderungen an Firmen- oder Kundenstamm ändern XML und PDF des festgeschriebenen Belegs nicht. Die Kartenfelder liegen am Beleg und sind nach dem Festschreiben durch den GoBD-Guard gesperrt. Belege, die vor Einführung der Lastschrift (14.11.2026) festgeschrieben wurden, haben keinen Snapshot und bleiben bei Code `1`.

### Beleg-Snapshots — Kundenkomfort-Erweiterung

- **Grundregel:** Festgeschriebene Rechnungen und nummerierte Geschäftsdokumente (Angebot, AB, Lieferschein) speichern Käufer-/Verkäuferdaten als **Snapshot** (`sellerSnapshotJson`/`buyerSnapshotJson`) — GoBD-Unveränderbarkeit (§ 146 Abs. 4 AO, oben) verlangt, dass eine spätere Änderung der Kundenstammdaten den bereits erstellten/festgeschriebenen Beleg **nicht** rückwirkend verändert.
- **Ansprechpartner (`contactSnapshotJson`):** Wird bei Beleganlage oder Festschreibung ein Ansprechpartner gewählt (explizit oder per Kunden-Standard), friert die Software Name/Rolle/E-Mail/Telefon zum Zeitpunkt der Anlage ein — analog zur bestehenden Käufer-/Verkäufer-Snapshot-Logik. Eine spätere Änderung oder Löschung des Ansprechpartners im Kundenstamm wirkt sich nicht auf bereits erstellte Belege aus; der Beleg zeigt weiterhin den zum Erstellungszeitpunkt gültigen Stand.
- **Benutzerdefinierte Kundenfelder:** Die zum Erstellungszeitpunkt gültigen Werte werden als Teil des Käufer-Snapshots (`buyerSnapshotJson.customFields`) eingefroren, wenn die Beleg-/Mail-Vorlage einen `{{customField.<Schlüssel>}}`-Platzhalter nutzt. Eine spätere Änderung der Kundenfeldwerte oder das Löschen einer Feld-Definition wirkt sich nicht auf bereits erstellte Belege aus.
- **Gewählte Adresse:** Zusätzlich zur bisherigen (unstrukturierten) Käuferadresse im Snapshot speichert `buyerSnapshotJson.address` die konkret gewählte Adresse (Typ, Adresszeilen, PLZ/Ort, Ländercode) strukturiert — falls der Kunde mehrere Adressen führt und eine davon (statt der Stammadresse) für den Beleg gewählt wurde.
- **Bestellreferenz → BT-13:** Die kundenspezifische Vorgabe `Customer.orderReference` (Kundenvorgaben) kann beim Anlegen eines Belegs die Bestellnummer vorbelegen (sofern das Formular sie nicht selbst befüllt); sie mappt exakt wie eine manuell eingetragene Bestellnummer auf **BT-13** (Referenz der Bestellung, siehe Abschnitt 4 „Wichtigste EN-16931-Kern-/Pflichtfelder" oben) — keine neue XML-Struktur, nur eine zusätzliche Quelle für denselben Pflichtangaben-nahen Wert.
- **Abschlags-/Teil-/Schlussrechnungen erben den Snapshot 1:1 vom Quellbeleg** (Angebot/AB) bei Anlage (`snapshotSource: "INHERITED"`), damit eine daraus abgeleitete Rechnung stets denselben Empfänger/Ansprechpartner zeigt wie das zugrunde liegende Angebot — auch wenn sich der Kundenstamm zwischenzeitlich geändert hat. Eine spätere reguläre Festschreibung dieses Entwurfs (ohne besondere Vererbung) baut wie gehabt einen frischen Live-Snapshot aus dem dann aktuellen Kundenstamm.
- Alle Snapshot-Erweiterungen sind **additiv und optional** (`.optional()` in den Zod-Schemas) — bestehende Belege ohne diese Felder bleiben unverändert lesbar, es findet keine rückwirkende Migration alter Snapshots statt.

### Abo-Verbrauch: unveränderlich, Storno ohne Freigabe

- **Unveränderlich nach Erfassung.** Verbrauchssätze (`RecurringUsage`) sind nach dem Anlegen nicht mehr änderbar; der geschützte Datenbankzugriff lehnt `update`, `updateMany`, `upsert`, `delete` und `deleteMany` ab (`src/lib/db.ts:334`, `RecurringUsageImmutabilityError`). Nur die Domain-Funktionen verknüpfen einen Satz mit der Rechnung (`markUsageBilled`) oder stornieren ihn weich (`voidUsage`: `voidedAt`, `voidedBy`, `voidReason`, der Satz bleibt sichtbar). Ein Satz wird nie gelöscht.
- **Storno einer Verbrauchsrechnung gibt Verbrauch nicht frei.** Die Verknüpfung `invoiceId` bleibt bestehen; die Korrektur erfolgt über Storno/Gutschrift und einen neuen Verbrauch (GoBD: nichts stillschweigend rückabwickeln). `ON DELETE SET NULL` am Fremdschlüssel `invoiceId` greift nur beim Löschen eines Entwurfs.
- **ChangeLog-Bezug.** Der ChangeLog-Eintrag der aus Verbrauch erzeugten Rechnung (Anlegen) trägt `recurring`, `period`, `usageCount` und `usageQuantityMilli` (`src/domain/recurring/run.ts:225`–`:229`); die einzelnen Sätze werden in derselben Transaktion abgerechnet (`run.ts:234`). Erfassung und Storno stehen als `RECURRING_USAGE` im Änderungsprotokoll, der Storno zusätzlich als `USAGE_VOIDED` in der Zeitleiste. Leere Perioden protokolliert `USAGE_EMPTY_PERIOD` (`run.ts:282`).
- **Nebenläufigkeit.** Jeder Schreibpfad sperrt zuerst das Abo (`lockRow`); es gibt höchstens einen Schreiber je Abo.

### ActivityLog vs. ChangeLog — Abgrenzung

- **`ChangeLog` bleibt die einzige GoBD-relevante Hash-Kette.** Er hält jede steuerlich erhebliche Änderung fest, mit altem und neuem Wert, Person und Zeitpunkt, mit `prevHash`/`hash` und `@@unique([orgId, prevHash])`: Belege, Zahlungen, Buchungen, Kasse und Bankzuordnungen ebenso wie Firmendaten, Steuereinstellungen, Nummernkreise, Konten, Kategorien, DATEV-Zuordnung, Zahlungsarten, Bankregeln, Vorgaben je Lieferant, Artikel, Kunden, Wechselkurse, Basiszins, Mahnstufen, Textvorlagen, Abos, Fahrten, Zeiten, Benutzer und Rechte, API-Schlüssel, KI-Zugänge, Erweiterungen und die Einstellungen der Automatik. Jede Schreibfunktion, die den GoBD-Guard (`src/lib/db.ts`) betrifft, schreibt weiterhin **im selben Commit** einen `ChangeLog`-Eintrag; ein Fehlschlag dabei muss die Transaktion abbrechen.
- **`ActivityLog` ist ausdrücklich KEIN Audit-Log-Ersatz und KEIN zweiter Nachweis im GoBD-Sinn.** Es handelt sich um eine reine Komfort-/UX-Historie für die Beleg-Zeitleiste (`docs/ARCHITEKTUR.md` „Workflow & UX"): 21 Ereignistypen (u. a. Duplizierung, Statuswechsel bei Angeboten/Lieferscheinen, erfolgreicher E-Mail-Versand, Abo-Läufe, Share-Link-Erstellung), org-/entitätsgescoped, **ohne** Hash-Verkettung. Zwei Konsequenzen:
  1. `ActivityLog`-Zeilen dürfen **parallel** geschrieben werden (kein serieller Zwang wie bei `ChangeLog`-Batchjobs mit `@@unique([orgId, prevHash])`).
  2. Der Schreiber (`logActivity()`, `src/domain/activity/log.ts`) **wirft nie als JS-Exception** — ein Fehler beim Protokollieren wird nur geloggt. **Außerhalb** einer Transaktion (Aufruf mit `dbInternal`) blockiert das das eigentliche Geschäftsereignis tatsächlich nie. **Innerhalb** einer Transaktion (Aufruf mit `tx` — `finalize`, `payment`, `status`, `attachment/manage`, `dunning/*`, `recurring/run`) gilt das auf Postgres NICHT uneingeschränkt: ein fehlgeschlagenes SQL-Statement versetzt die Postgres-Transaktion in den Zustand "aborted", das Abfangen der JS-Exception hebt diesen DB-seitigen Abort nicht auf — jeder nachfolgende `tx.*`-Aufruf und der Commit schlagen dann ebenfalls fehl, das Geschäftsereignis wird also doch durch einen ActivityLog-Fehler blockiert (bewusste Projektentscheidung: die Dokumentation benennt die Einschränkung, statt die Schreibreihenfolge umzubauen; denkbare Verbesserung: ActivityLog-Einträge künftig nach dem Commit schreiben, außerhalb der Transaktion, dann gälte die Garantie ausnahmslos). Unabhängig davon bleibt `ActivityLog` bewusst **schwächer** garantiert als `ChangeLog` und darf für keine GoBD-Nachweispflicht (§ 146 Abs. 4 AO, Rz 107 ff. oben) herangezogen werden — die Verfahrensdokumentation des Anwenders muss sich weiterhin ausschließlich auf `ChangeLog` stützen.
- Fehlt ein `ActivityLog`-Eintrag (z. B. wegen eines stillen Schreibfehlers, oder weil der Beleg vor Einführung des ActivityLog liegt, siehe `docs/LIMITATIONEN.md`), bleibt der Beleg selbst und seine GoBD-Nachweiskette (`ChangeLog`) davon **vollständig unberührt**.
- **Welche Felder im Protokoll stehen**, legt `src/domain/audit/logged-fields.ts` je Tabelle fest: mit Wert, nur „geändert“ oder gar nicht (Kennungen, Zeitstempel, Stand eines Abrufs). Ein Feld ohne Einstufung zählt als „geändert“, nie als Inhalt. Passwörter, Schlüssel, Tokens und Zugangsdaten stehen nie im Protokoll, nur die Tatsache der Änderung.
- **Datenminimierung (Art. 5 Abs. 1 lit. c DSGVO):** Telefonnummer, E-Mail-Adressen, Ansprechpartner, SEPA-Mandat, eigene Felder und Notizen an Kunden und Abos erscheinen nur als „geändert“, ohne Inhalt. Interne Notizen an Belegen stehen nur als Prüfwert mit Länge darin. Name, Anschrift und USt-IdNr. eines Kunden stehen mit Wert darin, weil sie Angaben der Rechnung sind.
- **Gelöschtes bleibt nachlesbar.** Was gelöscht werden darf (Entwurf, Fahrt, Zeiteintrag, Regel, Vorlage), steht mit seinem letzten Inhalt im Protokoll.
- **Anhänge an ausgestellten Belegen** (Rechnung, Angebot, Auftragsbestätigung, Proforma, Lieferschein nach der Ausgabe, jede Mahnung) werden beim Entfernen nur ausgeblendet: Datei, Zeitpunkt und Person bleiben erhalten (`DocumentAttachment.removedAt`, `removedBy`), der Inhaber kann sie weiter öffnen. An Entwürfen, Abos und Kunden wird die Datei gelöscht; Name, Größe und SHA-256 stehen im Protokoll (`ATTACHMENT/REMOVE` bzw. `ATTACHMENT/DELETE`).
- **Programmversionen (GoBD Rz. 153 f.):** Beim Start und bei jedem Lauf der Automatik vergleicht die Software Version, Stand des Programms und Stand der Datenbank mit dem letzten Eintrag und schreibt bei einer Änderung `SYSTEM_VERSION/UPDATE` in die Kette jeder Firma (`src/domain/system/version-log.ts`). So ist belegt, seit wann mit welcher Version gearbeitet wurde.
- **Lesen:** `Einstellungen → Prüfung → Änderungsprotokoll` zeigt jeden Eintrag in verständlichen Worten, mit Filtern für Zeitraum, Person, Bereich und Art, Suche nach Belegnummer oder Name, CSV-Datei und der gespeicherten Fassung samt Prüfwerten. Auch per REST (`GET /api/v1/ChangeLog`, Recht `admin`) und MCP (`list_change_log`), jeweils nur lesend.
- **Lückenlosigkeit wird geprüft:** `test/unit/changelog-coverage.test.ts` stuft jede Tabelle ein und schlägt fehl, wenn eine neue Tabelle fehlt oder eine Funktion eine protokollpflichtige Tabelle ohne Eintrag schreibt.

> **[ungesichert]** Die zitierten Randziffern (Rz 32, 34, 47, 50, 58–60, 77, 107–112, 151–153) stammen überwiegend aus Sekundärquellen (Haufe/IHK/Steuerberater-Merkblätter Stand 2026); vor produktiver Nutzung gegen das BMF-GoBD-Volltext-PDF gegenprüfen. Die konkrete BStBl-Fundstelle „2025 I S. 1502" konnte nicht verifiziert werden; das 2025er Aktenzeichen lautet **IV D 2 - S 0316/00128/005/088**.

**Quellen:** [§ 146 AO](https://www.gesetze-im-internet.de/ao_1977/__146.html) · [§ 147 AO](https://www.gesetze-im-internet.de/ao_1977/__147.html) · [BMF GoBD 2. Änderung 14.07.2025](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Weitere_Steuerthemen/Abgabenordnung/2025-07-14-GoBD-2-aenderung.html) · [§ 14 UStG / UStAE 14.5](https://datenbank.nwb.de/Dokument/378652_14___5/) · [BStBK GoBD-Praxisleitfaden](https://www.bstbk.de/downloads/bstbk/steuerrecht-und-rechnungslegung/fachinfos/BStBK_GoBD_Ein-Praxisleitfaden-fuer-Unternehmen.pdf) · [EPC069-12 „Quick Response Code Guidelines" (European Payments Council)](https://www.europeanpaymentscouncil.eu/document-library/guidance-documents/quick-response-code-guidelines-enable-data-capture-initiation)
**Stand:** 2026-01-01 / GoBD 2025-07-14

---

## 7. Aufbewahrungsfristen (§ 147 AO / § 14b UStG / BEG IV)

**Kurzregel:** Durch das **Vierte Bürokratieentlastungsgesetz (BEG IV)** wurde die Aufbewahrungsfrist für **Buchungsbelege und Rechnungen ab 1.1.2025 von 10 auf 8 Jahre** verkürzt. **ACHTUNG:** Nicht uniform — andere Unterlagen 6/10 Jahre; Finanzunternehmen bleiben dauerhaft bei 10 Jahren.

### Fristen-Matrix

| Unterlagenart | Frist | Norm |
|---------------|-------|------|
| **Buchungsbelege** (inkl. **Rechnungen**) | **8 Jahre** | § 147 Abs. 3 S. 1 AO / § 14b Abs. 1 S. 1 UStG / § 257 Abs. 4 HGB |
| Bücher, Aufzeichnungen, Inventare, Jahresabschlüsse, Lageberichte, Eröffnungsbilanz, Zollunterlagen (Nr. 1 u. 4a) | **10 Jahre** | § 147 Abs. 3 S. 1 AO |
| Sonstige Unterlagen (Geschäftsbriefe, Nr. 2/3/5) | **6 Jahre** | § 147 Abs. 3 S. 1 AO |
| Private Leistungsempfänger bei grundstücksbezogenen Bauleistungen | **2 Jahre** (Hinweispflicht des Leistenden) | § 14b Abs. 1 S. 5 UStG; nicht durch BEG IV geändert |

### Rechtsgrundlage & Übergangsrecht

- **BEG IV**, BGBl. 2024 I Nr. 323, ausgegeben 29.10.2024 (Gesetz v. 23.10.2024); fristrelevanter Teil in Kraft **1.1.2025**.
- **Rückwirkung:** Die 8-Jahres-Frist gilt für alle Rechnungen/Belege, deren bisherige Frist am **31.12.2024 noch nicht abgelaufen** war (§ 27 Abs. 40 S. 1 UStG; Art. 97 § 19a EGAO).
- **Fristbeginn:** mit **Schluss des Kalenderjahres** der Ausstellung/letzten Eintragung. Beispiel: Rechnung 2025 → Beginn 31.12.2025, 8 Jahre → bis Ende 2033.
- **Ablaufhemmung (§ 147 Abs. 3 S. 5 AO i.V.m. § 169 AO):** Die Frist endet **nicht**, solange die Unterlagen für eine **nicht abgelaufene Festsetzungsfrist** bedeutsam sind (laufende Außenprüfung, Einspruch, Vorbehaltsfestsetzung). **Die 8 Jahre sind eine MINDESTfrist** — Software darf **nicht automatisch** nach 8 Jahren löschen.

### ⚠️ KORRIGIERT — Finanzunternehmen: dauerhaft 10 Jahre

> **Frühere Annahme (FALSCH/refuted, war BEG-IV-Originalstand):** Banken/Versicherer/Wertpapierinstitute kämen „ein Jahr später" (ab 1.1.2026) ebenfalls auf 8 Jahre.
>
> **Korrekt (Stand 2026-06-09):** Das **Gesetz zur Modernisierung und Digitalisierung der Schwarzarbeitsbekämpfung (SchwarzArbMoDiG)**, Art. 17, BGBl. 2025 I Nr. 369 (v. 22.12.2025), hat die Verkürzung für **Kreditinstitute (KWG), Versicherungsunternehmen und Wertpapierinstitute zurückgenommen** — diese bleiben **dauerhaft bei der 10-Jahres-Frist** (Rückausnahme, betrifft §§ 19a EGAO, 147 Abs. 3 AO, 257 Abs. 4 HGB).
> → Pauschale „nach 8 Jahren vernichten"-Logik ist für diese Branchen falsch.

### Elektronische Aufbewahrung

- Zulässig auf Bild-/Datenträgern, wenn GoBD-konform (verfügbar, lesbar, maschinell auswertbar, unveränderbar) — § 147 Abs. 2 AO / § 257 Abs. 3 HGB.
- **Ausnahme HGB:** Eröffnungsbilanzen und (Konzern-)Abschlüsse im **Original** aufbewahren.
- **E-Rechnung:** mindestens der **strukturierte XML-Teil** unversehrt in ursprünglicher Form (BMF-FAQ).
- **Kontoauszüge in dieser Software:** Bei eingeschalteter Buchhaltung liegt jede importierte Auszugsdatei unverändert und write-once im Belegarchiv (Name = SHA-256 des Inhalts, im Prüfer-Export im Ordner `kontoauszuege/`) und ist als Buchungsbeleg 8 Jahre aufzubewahren (§ 147 Abs. 1 Nr. 4, Abs. 3 AO, § 257 HGB). Ohne eingeschaltete Buchhaltung wird die Datei nicht aufbewahrt (siehe § 22). Die Anwendung löscht sie nie; die Aufbewahrungsfrist beginnt mit dem Schluss des Kalenderjahres, in dem der Kontoauszug entstanden ist (§ 147 Abs. 4 AO).
- **Eingangsrechnungen in dieser Software:** Die angenommene Originaldatei (bei Hybrid-Rechnungen das PDF samt eingebetteter XML und die herausgelöste XML) liegt write-once im Belegarchiv, wird beim Zugriff gegen ihre SHA-256-Summe geprüft und nie gelöscht oder überschrieben; eine Abweichung löst den Pflicht-Alarm `ARCHIVE_TAMPERED` aus. Die Aufbewahrungsfrist beträgt 8 Jahre (siehe Fristen-Matrix); Löschen ist nicht vorgesehen. Die Prüfergebnisse sind zusätzliche, unveränderliche Protokollzeilen und ersetzen die Originaldatei nicht. Der Bearbeitungsstatus (neu, geprüft, freigegeben, bezahlt vermerkt, abgelehnt), Zeitpunkte, Zuordnung zum Lieferanten und Begründungen werden im Änderungsprotokoll mit Hash-Kette festgehalten; der Status „bezahlt“ ist nur ein Merker ohne Buchung. Interne Notizen und Zahlungsvermerke stehen dort nur als Prüfsumme (HMAC mit installationseigenem Schlüssel) mit Länge, damit sie nie in Exporte gelangen. Eine abgelehnte Rechnung bleibt mit Datei aufbewahrt (Aufbewahrung nach Abschnitt zu den Fristen: § 147 AO, § 257 HGB).
- **Fristen in dieser Software (`Einstellungen → Prüfung → Aufbewahrung`):** je Unterlagenart Frist (10, 8 oder 6 Jahre), ältestes vorhandenes Jahr und frühestes Ende. Läuft eine Prüfung oder ein Einspruch, lässt sich je Jahr „Frist läuft weiter“ mit Begründung setzen (Ablaufhemmung, § 147 Abs. 3 AO), protokolliert als `RETENTION_HOLD`. Die Software löscht nach Ablauf nichts von selbst.
- **Zweites Archiv in dieser Software (`Einstellungen → Prüfung → Zweites Archiv`, freiwillig):** Kopien aller Archivdateien, der Anhänge ausgestellter Belege, des Änderungsprotokolls und des Journals in einem S3-Speicher mit Object Lock. Die GoBD schreiben keine bestimmte Technik vor; Unveränderbarkeit darf auch durch Hardware, Software oder Organisation erreicht werden (Rz. 110), und die Unterlagen sind gegen Verlust zu sichern (Rz. 103 bis 106). Die Sperre endet mit der Frist der Unterlagenart (8 Jahre für Rechnungen und Buchungsbelege, 6 für Mahnungen, 10 für Bücher, Protokoll und Verfahrensdokumentation) und wächst mit, wenn für ein Jahr „Frist läuft weiter“ gesetzt ist. Jede Kopie steht mit Prüfsumme, Ort und Frist in einem Verzeichnis, das die Datenbank gegen Umschreiben sperrt und das im Prüfpaket liegt (`zweites_archiv_kopien.csv`). Der Speicheranbieter ist Auftragsverarbeiter (Art. 28 DSGVO). Bei einem Speicher außerhalb Deutschlands sind die Vorgaben zur Verlagerung der elektronischen Buchführung zu beachten (§ 146 Abs. 2, 2a und 2b AO); ob das schon für eine Zweitkopie gilt, klärt die Steuerberatung.

### Hinweis auf die Aufbewahrungspflicht des Empfängers (§ 14 Abs. 4 Nr. 9)

Bei grundstücksbezogenen Werklieferungen/-leistungen an **Privatpersonen** (Nichtunternehmer bzw. Unternehmer ohne unternehmerischen Zweck) muss der Leistende auf die **zweijährige** Aufbewahrungspflicht des Empfängers **hinweisen** (§ 14b Abs. 1 S. 5 UStG, referenziert über § 14 Abs. 4 Nr. 9). Die Rechnungsangabe selbst besteht aus dem Hinweis — die zwei Jahre laufen beim Empfänger, unabhängig von der eigenen (8-Jahres-)Frist des Leistenden aus der Fristen-Matrix oben.

**Umsetzung dieser Software:** „Bauleistung" bzw. „Privatperson" ist aus den vorhandenen Rechnungsdaten **nicht zuverlässig erkennbar** (keine Leistungsart-Klassifizierung, kein Unternehmer-/Privatstatus beim Kunden) — es gibt daher **keinen Automatismus**. Stattdessen ist `consumerRetentionHint` ein Schalter je Rechnung (Editor: weitere Optionen im `DocumentEditor`; Datenfeld auf `Invoice`, gleichlautend als `z.boolean().optional()` in den gemeinsamen Kopffeldern von `createInvoiceSchema`/`updateInvoiceSchema`, API v1 `POST`/`PATCH /api/v1/Invoice`, sowie im MCP-Tool `update_invoice_draft`). Ist der Schalter gesetzt, wird **eine** Textkonstante (`CONSUMER_RETENTION_HINT`, `src/domain/invoice/mandatory.ts`) sowohl ins PDF (`src/lib/pdf/invoice-pdf.ts`) als auch in beide E-Rechnungsformate geschrieben (`cbc:Note` in UBL/`src/lib/einvoice/xrechnung.ts`, `ram:IncludedNote` in CII/`src/lib/einvoice/cii.ts`) — keine Heuristik, keine automatische Erkennung, der Aussteller entscheidet.

**Quellen:** [§ 147 AO](https://www.gesetze-im-internet.de/ao_1977/__147.html) · [§ 14b UStG](https://www.gesetze-im-internet.de/ustg_1980/__14b.html) · [§ 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html) · [§ 257 HGB](https://www.gesetze-im-internet.de/hgb/__257.html) · [§ 27 UStG](https://www.gesetze-im-internet.de/ustg_1980/__27.html) · [BGBl. 2024 I Nr. 323 (BEG IV)](https://www.recht.bund.de/bgbl/1/2024/323/regelungstext.pdf?__blob=publicationFile&v=3) · [EY — Aufbewahrungsfristen Banken/Versicherungen](https://www.ey.com/de_de/technical/steuernachrichten/laengere-aufbewahrungsfristen-bei-banken-versicherungen-und-wertpapierinstituten)
**Stand:** 2026-09-08 (§ 14b-Schalter ergänzt; übriger Abschnitt Stand 2026-06-09)

---

### Gutschriften, Storno und Verrechnung

- **Obergrenze (§ 14c Abs. 1 UStG):** Wer in einer Rechnung einen höheren Steuerbetrag ausweist als geschuldet, schuldet den Mehrbetrag. Eine Gutschrift über mehr als den Rechnungsbetrag würde die Steuer des Originals über das Geschuldete hinaus mindern bzw. einen nicht bestehenden Anspruch ausweisen; die Software begrenzt deshalb die Summe aller festgeschriebenen Gutschriften (Teilgutschriften und Storno) je Original auf den Bruttobetrag der Rechnung (bei Schlussrechnung: Bruttobetrag, nicht der um Abschläge geminderte Zahlbetrag; Erstattungen auf die darin verrechneten Abschläge zählen mit) und lehnt weitere ab. Auf stornierte Rechnungen ist keine Teilgutschrift möglich.
- **Sammel-Storno:** Die Oberfläche kann mehrere Rechnungen nacheinander stornieren. Das sind rechtlich und technisch **Einzelstornos**: je Rechnung eine eigene Stornorechnung mit Bezug auf das Original (§ 31 Abs. 5 UStDV), eigener Transaktion, eigenem ChangeLog-Eintrag (mit der Batch-Kennung im Diff) und Verknüpfung in der Hash-Kette; es gibt keinen Sammelbeleg. Die Regeln (Abschlag in Schlussrechnung, Teilgutschriften, Obergrenze) gelten unverändert, weil jeder Beleg über `cancelInvoice` läuft (`src/domain/invoice/bulk-cancel.ts`). Die GoBD-Anforderungen (Rz. 58 ff.: Nachvollziehbarkeit, Unveränderbarkeit) bleiben damit unverändert erfüllt; der Sammelsatz im ActivityLog ist ergänzende Protokollierung ohne Hash-Kette.
- **Atomares Anlegen, Festschreiben und Zahlen:** `POST /api/v1/Invoice` mit `finalize` (und optional `payment`) sowie MCP `create_invoice` mit `finalize: true` führen Anlegen, Festschreiben und Zahlung in **einer** Transaktion aus (`src/domain/invoice/create-complete.ts`). Es entstehen dieselben ChangeLog-Einträge in derselben Reihenfolge wie bei den drei Einzelaufrufen (CREATE, FINALIZE, PAYMENT), die Hash-Kette bleibt lückenlos; scheitert ein Schritt, bleiben weder Entwurf noch Belegnummer zurück (keine Nummernlücke). Die GoBD-Anforderungen (Rz. 58 ff.: Nachvollziehbarkeit, Unveränderbarkeit, Vollständigkeit) bleiben unverändert erfüllt; die festgeschriebene Rechnung ist wie sonst nur per Storno oder Gutschrift korrigierbar. Der Sammel-Storno per REST/MCP besteht weiter aus Einzelstornos (siehe oben).
- **Rest-Storno mit Bezug (§ 31 Abs. 5 UStDV, § 14 Abs. 4 Nr. 1–8 UStG):** Eine Berichtigung muss sich eindeutig auf die ursprüngliche Rechnung beziehen (Nummer und Datum; E-Rechnung: BG-3/BT-25). Nach Teilgutschriften neutralisiert das Storno nur den noch nicht gutgeschriebenen Rest, Summe aller Gutschriften = Rechnungsbetrag; der Bezug bleibt die Originalrechnung. Lässt sich der Rest wegen BR-CO-17 mit ganzzahligem Netto nicht treffen, gleicht ein Rundungsbetrag (BT-114) die Differenz aus (siehe `docs/LIMITATIONEN.md`).
- **Verrechnung ist keine Zahlung:** Eine Teilgutschrift mindert den offenen Rest als Zahlungsart „Verrechnung Gutschrift“ (`CREDIT_NOTE`), nicht als Geldeingang. In der E-Rechnung des Originals zählt sie nicht zu BT-113 (Gezahlter Betrag); Zahlungsverhalten, Skonto und Webhooks `payment.recorded` behandeln sie nicht als Zahlung. Ein Gutschriftsbetrag über dem offenen Rest ist zu erstatten (Hinweis, keine Buchung — Zahlungsverkehr liegt außerhalb der Software).
- **Gutschriften in Offenen Posten:** Festgeschriebene Gutschriften sind keine Forderung; sie erscheinen weder in „Offen“ noch in Fälligkeits-/Mahnauswertungen.
- **Quellen:** [§ 14c UStG](https://www.gesetze-im-internet.de/ustg_1980/__14c.html) · [§ 31 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__31.html) · EN 16931 (BR-CO-17, BR-CO-25, BT-113).

## 8. Reverse Charge (§ 13b), ig. Lieferung/Leistung, USt-IdNr/VIES, ZM

**Kurzregel:** Grenz-/EU-bezogene Umsätze verschieben die Steuerschuld (Reverse Charge) bzw. befreien steuerfrei — mit **zwingenden** Rechnungs- und Meldepflichten. Die inhaltlichen Pflichten sind stabil; geändert hat sich nur die **Form** (E-Rechnung).

### (1) Reverse Charge (§ 13b UStG)

- **Zwingend, kein Wahlrecht:** Bei § 13b geht die Steuerschuld auf den Leistungsempfänger über.
- Der Leistende rechnet **OHNE** gesonderten USt-Ausweis ab (§ 14a Abs. 5 S. 2 schließt § 14 Abs. 4 S. 1 Nr. 8 aus) und **MUSS** den Pflichthinweis **„Steuerschuldnerschaft des Leistungsempfängers"** aufnehmen (§ 14a Abs. 5 S. 1). Bei Auslandsbezug ggf. anderssprachige Formel nach Art. 226 Nr. 11a MwStSystRL (z.B. „Reverse charge").
- Falscher USt-Ausweis → Schuld nach **§ 14c Abs. 1 UStG** bis zur Berichtigung; Empfänger hat keinen Vorsteuerabzug aus dem zu Unrecht ausgewiesenen Betrag.

### (2) Innergemeinschaftliche Lieferung (§ 4 Nr. 1b i.V.m. § 6a UStG)

- Steuerfrei **nur**, wenn der Abnehmer eine **gültige, von einem anderen Mitgliedstaat erteilte USt-IdNr.** verwendet (§ 6a Abs. 1 Nr. 4 — **materielle** Voraussetzung seit Quick Fixes 1.1.2020).
- Befreiung entfällt **rückwirkend**, wenn die **Zusammenfassende Meldung (ZM)** nicht/unrichtig/unvollständig abgegeben wurde (§ 4 Nr. 1b — materielle Voraussetzung seit 2020).
- Buch- und Belegnachweis (§ 6a Abs. 3 i.V.m. §§ 17a–17c UStDV; EU-Gelangensvermutung Art. 45a MwSt-DVO 282/2011).
- Rechnung: USt-IdNr. **beider** Parteien + Hinweis auf Steuerbefreiung; Ausstellung bis **15. Tag des Folgemonats** (§ 14a Abs. 3). **Umsetzung:** Bei den Schemata `IG_LIEFERUNG` und `IG_LEISTUNG` berechnet das Programm den letzten Ausstellungstag aus dem Ende des Leistungszeitraums (sonst dem Leistungsdatum; Berliner Kalendertag), zeigt ihn an Entwürfen an, rötet ihn nach Fristablauf und meldet den Ablauf beim Festschreiben als Hinweis; blockiert wird nicht. Bei einem mit „Rechnungsdatum beim Festschreiben auffrischen“ nachgezogenen Belegdatum zählt das neue Datum.

### (3) ig. sonstige Leistung (§ 3a Abs. 2)

- Reverse Charge beim Empfänger im Bestimmungsland; Rechnung bis 15. Tag des Folgemonats, USt-IdNr. beider Parteien + „Steuerschuldnerschaft des Leistungsempfängers" (§ 14a Abs. 1).

### (3a) Drittland-Leistung (§ 3a UStG — Nicht-EU)

- **Ort der Leistung** im Drittland → **nicht im Inland steuerbar** (kein USt-Ausweis). Gilt für sonstige Leistungen an **Unternehmer** im Drittland (§ 3a Abs. 2 UStG) sowie für Katalogleistungen (§ 3a Abs. 4 UStG) und auf elektronischem Weg erbrachte Leistungen (§ 3a Abs. 5 S. 2 Nr. 3 UStG) an Privatkunden im Drittland. **Andere B2C-Leistungen** bleiben nach § 3a Abs. 1 UStG in Deutschland steuerbar (Regelsteuersatz).
- **Keine USt-IdNr.-Pflicht** für den Empfänger (Drittland), keine ZM-Meldung.
- **EN 16931 Steuerkategorie:** `O` (Out of scope) — nicht `G` (Export/Waren), nicht `AE` (Reverse Charge/EU), nicht `Z` (Nullsatz).
- **Umsetzung:** Steuerschema `NICHT_STEUERBAR` (Kategorie `O`, VATEX-EU-O), siehe Tabelle der Schemahinweise oben. Kein eigenes Drittland-Schema — ein zusätzliches Schema `DRITTLAND_LEISTUNG` wäre fachlich identisch und wird nicht doppelt geführt.
- **Hinweis:** „Nicht im Inland steuerbare Leistung (Leistungsort außerhalb Deutschlands, § 3a UStG)". Keine Steuerbefreiung, daher kein Fall des § 14 Abs. 4 S. 1 Nr. 8 UStG; der Hinweis ist nach EN 16931 BR-O-10/BT-120 empfohlen und wird immer gedruckt.
- **Abgrenzung zu `G` (Ausfuhrlieferung):** `G` = Warenexport § 4 Nr. 1 Buchst. a i. V. m. § 6 UStG (Gegenstand geht ins Drittland). `O` = sonstige Leistung mit Leistungsort im Ausland — kein Warenexport.
- **Währung und Umrechnung:** Fremdwährung ist umsatzsteuerlich zulässig (Umrechnung nach § 16 Abs. 6 UStG). Der Editor (Rechnung, Angebot/AB/Proforma, Abo) bietet eine Währungsauswahl mit Vorbelegung Kunde > Einstellung > EUR. Bei Rechnungen mit Umsatzsteuer in Fremdwährung verlangt Art. 230 MwStSystRL (Richtlinie 2006/112/EG) den Steuerbetrag in der Landeswährung des Mitgliedstaats; die Software weist ihn als „USt in EUR“ aus (PDF, XRechnung/ZUGFeRD). GiroCode nur bei EUR. Quellen: [Art. 230 MwStSystRL](https://eur-lex.europa.eu/legal-content/DE/TXT/?uri=CELEX:32006L0112) · [§ 16 Abs. 6 UStG](https://www.gesetze-im-internet.de/ustg_1980/__16.html)
- **Kursquelle (§ 16 Abs. 6 Satz 1/3/4 UStG):** Standard ist der **Monatsdurchschnitt** (Satz 1), berechnet als arithmetisches Mittel der EZB-Referenzkurse des Kalendermonats. Das Mittel wird nur bei mindestens 15 vorhandenen Tageskursen gebildet (sonst Warnung statt Wert, kein amtlich wirkender Teilmonatskurs) und ist nach dem Schreiben unveränderlich (Quelle COMPUTED). **Abweichung zum BMF-Schreiben:** das BMF veröffentlicht eigene Monatswerte; weicht ein Wert ab, wird er unter Einstellungen > Kurse als Monatskurs gepflegt (Quelle MANUAL) und hat dann Vorrang. Der **EZB-Tageskurs** gilt nur mit **Gestattung des Finanzamts** (Satz 3, Einstellung `fxRateSource = ECB_DAILY` unter Einstellungen > Belege) und höchstens 7 Tage alt. Ein Kurs-Override am Beleg hat Vorrang vor der Tabelle. Kurse über 2000 je EUR (z. B. IDR, VND) werden nicht unterstützt (Speicherung als 32-Bit-Ganzzahl in Mikro-Einheiten) und mit Meldung abgelehnt. Der Abruf der EZB-Kurse schlägt bei Fehlern als Pflicht-Benachrichtigung `FX_FETCH_FAILED` an (nicht abschaltbar), da der Kurs steuerrelevant ist.
  - *Offener Punkt (Steuerberater):* **Vormonat-Fallback.** Solange der Monatsdurchschnitt des laufenden Monats nicht vorliegt (Monat nicht abgeschlossen), gilt der Kurs des Vormonats; der Monat wird auf dem Beleg genannt („Monatsdurchschnittskurs <Monat> <Jahr>“ in PDF und BT-22). **Vorausrechnung:** Liegt der Leistungsmonat nach dem Monat des Festschreibens (Leistungsdatum in der Zukunft), gilt der jüngste vorhandene Monatskurs bis einschließlich des laufenden Monats (praktisch der Vormonat); der Monat wird ebenfalls auf dem Beleg genannt, beim EZB-Tageskurs gilt der jüngste Tageskurs bis heute. Ob dieses Vorgehen für den Voranmeldungszeitraum akzeptiert wird, ist zu bestätigen.
- **E-Rechnung:** Steuerwährung BT-6 `TaxCurrencyCode` = EUR bei Fremdwährungsbelegen, Steuerbetrag in EUR als BT-111 (BR-53), der Umrechnungskurs steht als Freitexthinweis (BT-22) im Belegtext. EUR-Belege bleiben unverändert (XML byte-identisch).
- **Belegsprache (Snapshot):** Rechnung/Angebot/AB tragen die Sprache (`de`/`en`) als Snapshot, vorbelegt aus der Kundensprache; spätere Kundenänderungen ändern den Beleg nicht. PDF, E-Rechnungs-Hinweise und Mail-Vorlagen folgen der Belegsprache. **Englische Pflichthinweise** (z. B. Reverse Charge, Kleinunternehmer, Aufbewahrungshinweis) tragen den **deutschen Wortlaut** der Rechtsnorm mit englischer Übersetzung; maßgeblich bleibt der deutsche Wortlaut. Freitexte und Vorlagen übersetzt der Nutzer selbst.
- **Kurs-Snapshot beim Festschreiben (`src/domain/fx/snapshot.ts`):** Kurs, Kursquelle, Kursdatum sowie Netto und Umsatzsteuer in EUR werden in derselben Transaktion wie das Festschreiben eingefroren (vor jeder Archivierung). Die EUR-Steuer wird je Steuersatz umgerechnet; die EUR-Steuersumme ist die Summe der Sätze (BT-111). Storno und Teilgutschrift übernehmen den Kurs des Originals (für Altbelege ohne Kurs: Kurs-Override beim Storno bzw. bei der Teilgutschrift). EUR-Belege tragen keinen Kurs. Quelle: [§ 16 Abs. 6 UStG](https://www.gesetze-im-internet.de/ustg_1980/__16.html) · [Art. 230 MwStSystRL](https://eur-lex.europa.eu/legal-content/DE/TXT/?uri=CELEX:32006L0112).
  - *Offener Punkt (Steuerberater):* Ein Rest-Storno nach Teilgutschrift rundet jede Gutschrift für sich; Original + Teilgutschrift(en) + Rest-Storno können in EUR je Steuersatz um bis zu 1 Cent je Gutschrift von 0 abweichen.
  - *Offener Punkt (Steuerberater):* Schlussrechnung in Fremdwährung: die volle Steuer wird zum Kurs der Schlussrechnung umgerechnet (BT-110/BT-111); die mit Abschlägen bereits abgerechnete Steuer wird zusätzlich je Abschlag zu dessen eigenem Kurs ausgewiesen („davon mit Abschlägen abgerechnet“). Ob die Kursdifferenz zwischen Abschlag und Schlussrechnung so korrekt abgebildet ist, ist zu bestätigen.
- **Quellen:** [§ 3a UStG](https://www.gesetze-im-internet.de/ustg_1980/__3a.html) · [§ 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html) · [§ 16 UStG](https://www.gesetze-im-internet.de/ustg_1980/__16.html)
**Stand:** 2026-11-09

### USt-IdNr.-Prüfung (§ 18e UStG / VIES)

| Anfrage-Art | Prüft | Nachweiswert |
|-------------|-------|--------------|
| Einfache Bestätigung | nur Gültigkeit der USt-IdNr. | gering |
| **Qualifizierte Bestätigung** | Gültigkeit **+** Name, Ort, PLZ, Straße | **guter Glaube** bei Betriebsprüfung |

- Kostenlos beim **BZSt** (Online-Einzelabfrage oder XML-RPC/REST); technisch via EU-**VIES**.
- **Vertrauensschutz (§ 6a Abs. 4):** greift nur, wenn der Unternehmer die unrichtigen Abnehmer-Angaben bei Sorgfalt eines ordentlichen Kaufmanns nicht erkennen konnte. **[ungesichert]** Konkrete Prüf-Intervalle sind nicht gesetzlich fixiert (BFH-Einzelfall) — Praxisempfehlung: qualifizierte Anfrage initial je Geschäftsbeziehung + periodisch.

### Zusammenfassende Meldung (§ 18a UStG)

| Anforderung | Wert |
|-------------|------|
| Meldegegenstand | ig. Warenlieferungen, ig. Dreiecksgeschäfte (§ 25b), ig. sonstige Leistungen (§ 3a Abs. 2) |
| Frist | bis **25. Tag** nach Ablauf des Meldezeitraums, elektronisch ans BZSt |
| Meldezeitraum | grundsätzlich Kalendermonat; **quartalsweise**, wenn Warenlieferungen/§25b-Geschäfte weder im laufenden noch in einem der 4 vorangegangenen Quartale **> 50.000 €** lagen; ig. sonstige Leistungen quartalsweise möglich |
| Angaben | je Abnehmer: USt-IdNr. + Summe der Bemessungsgrundlagen; Hinweis auf Dreiecksgeschäfte (§ 18a Abs. 7) |
| Berichtigung | bei nachträglich erkannter Unrichtigkeit **innerhalb eines Monats** (§ 18a Abs. 10) |

### Pflichtangaben pro Fall (Rechnung)

| Fall | Pflichthinweis / Besonderheit |
|------|-------------------------------|
| Reverse Charge (§ 13b) | „Steuerschuldnerschaft des Leistungsempfängers"; **kein** USt-Ausweis, **kein** Steuersatz |
| ig. Lieferung | USt-IdNr. Leistender **und** Abnehmer; Hinweis z.B. „steuerfreie innergemeinschaftliche Lieferung" |
| ig. sonstige Leistung (§ 3a Abs. 2) | USt-IdNr. beider + „Steuerschuldnerschaft des Leistungsempfängers" |
| ig. Dreiecksgeschäft (§ 25b) | Hinweis auf Dreiecksgeschäft + Steuerschuldnerschaft des letzten Abnehmers (§ 14a Abs. 7) |

### Materielle Zusatzprüfungen beim Festschreiben

Das Festschreiben (`finalize`) prüft nicht nur, ob der **Hinweistext** je Schema vorhanden ist (§ 1), sondern auch, ob die materiellen Tatbestandsvoraussetzungen der Steuerbefreiung/Steuerschuldverlagerung selbst erfüllt sind. `validateMandatoryFields` (`src/domain/invoice/mandatory.ts`) blockt dazu zusätzlich in folgenden Fällen:

| Schema | Blocker | Norm / EN-16931-Regel |
|--------|---------|------------------------|
| `IG_LIEFERUNG` | Leistungsdatum **oder** -zeitraum (BT-72 bzw. BG-14/BT-73+BT-74) muss gesetzt sein — ein reiner Freitext-Hinweis genügt der EN-16931-Kernregel nicht | § 14 Abs. 4 Nr. 6 UStG; **BR-IC-11** |
| `IG_LIEFERUNG` | Empfänger-USt-IdNr. muss aus einem **anderen** EU-Mitgliedstaat stammen (Präfix ≠ „DE" **und** Präfix in der EU-Präfixliste, s. § 4 unten) | § 6a Abs. 1 Nr. 4 UStG |
| `REVERSE_CHARGE` | Empfänger-USt-IdNr. ist Pflicht — **keine** UStG-Rechtsgrundlage (§ 13b UStG selbst verlangt beim inländischen Reverse Charge keine Empfänger-Kennung), sondern eine reine E-Rechnungs-Anforderung. Die Kernregel lässt BT-48 (USt-IdNr.) **oder** BT-47 (Handelsregisternummer) genügen; der Kunde trägt ein Feld **Handelsregister-/Unternehmensnummer (BT-47)**; es genügt anstelle der USt-IdNr. und wird im XML ausgegeben (UBL `PartyLegalEntity/CompanyID`, CII `SpecifiedLegalOrganization/ID`) | **EN 16931 BR-AE-02** |
| `AUSFUHR` | Das **Bestimmungsland der Lieferung** fehlt oder liegt innerhalb der EU (eine Ausfuhrlieferung setzt einen Bestimmungsort außerhalb der EU voraus). Maßgeblich ist die gewählte **Lieferanschrift** des Belegs, danach die Rechnungsanschrift am Beleg, zuletzt das Land des Kunden. **Nicht geprüft:** der Abholfall (§ 6 Abs. 1 Nr. 2 UStG, Abnehmer holt selbst ab) | § 6 Abs. 1 UStG |
| `NICHT_STEUERBAR` | Alle Positionen müssen Kategorie `O` tragen; andere Kategorien im selben Beleg sind unzulässig (nicht für Korrekturbelege) | **EN 16931 BR-O-11 bis BR-O-14** |
| `AUSFUHR` | Aussteller-USt-IdNr. ist Pflicht — ohne sie ist die Kategorie **G** (Ausfuhr) EN-16931-ungültig; der BT-29-Zusatz (Steuernummer als generische Verkäuferkennung, s. § 3) genügt hier **nicht**, weil die Regel ausdrücklich eine USt-IdNr. verlangt | **EN 16931 BR-G-02 / BR-G-03** |

Und für alle sechs Schemata mit Pflichthinweis gilt weiterhin: `ZERO_TAX_SCHEMES` (`src/lib/tax.ts`) verbietet jeden Positions-Steuersatz > 0 % (§ 14c-Risiko) — vorher eine implizite, ungenannte Bedingung, jetzt eine benannte, von `validateMandatoryFields` ausgewertete Liste.

**Korrekturbelege sind ausgenommen.** Ein Storno (`cancel.ts`) oder eine Teilgutschrift (`credit.ts`) berichtigt ein bereits **festgeschriebenes** Original — die Tabelle oben sowie die exakte Hinweis-Regexprüfung (§ 1) gelten dafür **nicht** (`validateMandatoryFields(inv, { isCorrection: true })`, von `finalize.ts` aus `Invoice.correctsInvoiceId` abgeleitet). Sonst wäre für Bestandsbelege — mit Alt-Hinweistext, ohne Leistungsdatum/-zeitraum oder ohne Empfänger-/Aussteller-USt-IdNr. bereits vor dieser Prüfung wirksam festgeschrieben — der Storno/die Gutschrift nicht mehr möglich, obwohl das der nach GoBD **einzige** zulässige Korrekturweg für eine festgeschriebene Rechnung ist. Beim Leistungszeitpunkt (Nr. 6) genügt bei Korrekturbelegen beliebiger Freitext. Die übrigen § 14-Pflichtangaben (u. a. die § 14c-Nullsatz-Prüfung und die USt-IdNr.-Pflicht beider Parteien bei ig. Lieferung/Leistung, § 14a Abs. 1/3) bleiben auch für Korrekturbelege scharf.

### VIES-Prüfung der USt-IdNr.

- **Rechtsgrundlage:** § 18e UStG (Bestätigung einer USt-IdNr.), § 6a Abs. 1 S. 1 Nr. 4 UStG (Nachweis der Abnehmer-USt-IdNr. bei ig. Lieferung). Technisch wird die **qualifizierte Anfrage** an die REST-Schnittstelle der EU-Kommission gestellt (`POST https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number`, Quelle: OpenAPI-Beschreibung des Dienstes).
- **Übermittelte Daten:** Länderkennzeichen und Nummer der **Kunden-USt-IdNr.** sowie Länderkennzeichen und Nummer der **eigenen USt-IdNr.** (Anfragender, nur wenn hinterlegt und formal gültig). Keine Namen, Anschriften oder Belegdaten. Die Antwort enthält Gültigkeit, Abfragedatum, **Konsultationsnummer** (`requestIdentifier`), ggf. Name und Anschrift des Unternehmens.
- **Prüfprotokoll:** Jede Abfrage wird append-only je Kunde gespeichert (`VatIdCheck`: geprüfte und eigene USt-IdNr., Status `VALID`/`INVALID`/`ERROR`, Konsultationsnummer, Abfragedatum, Name/Anschrift laut Dienst, Auslöser manuell oder Festschreiben, optional Rechnung). Bei `VALID` wird `Customer.vatIdValidatedAt` gesetzt. Dienstfehler und Timeouts erzeugen `ERROR`, nie einen Absturz. Beim lokalen Abfragelimit (20 je Minute und Organisation) wird nicht abgefragt und nichts protokolliert (REST 429, MCP-Fehler, beim Festschreiben der Hinweis `vies-limit`). Die Konsultationsnummer dient als Nachweis des guten Glaubens (§ 6a Abs. 4 UStG), ersetzt aber nicht die BZSt-Bestätigung (nach bewusster Projektentscheidung nicht angebunden, § 16 Nr. 10a).
- **Festschreiben (nur wenn „Beim Festschreiben … automatisch prüfen" eingeschaltet ist, Standard aus):** Bei ig. Lieferung/Leistung an einen EU-Kunden ohne gültige Prüfung der letzten 24 Stunden wird einmalig abgefragt (Timeout 8 s); das Ergebnis erscheint nur als **Hinweis**, das Festschreiben wird nie blockiert. Das Auto-Festschreiben (Versand, Abos) fragt VIES nicht ab.
- **Datenschutz und Abschalten:** s. § 13. Schalter unter „Einstellungen → Belege" („USt-IdNr.-Prüfung über VIES freischalten" und „Beim Festschreiben … automatisch prüfen").

**Ausdrücklich NICHT umgesetzt (Abgrenzung):**
- **Keine BZSt-Bestätigung.** Die Software fragt nur den EU-Dienst VIES ab (s. u.); die qualifizierte Bestätigung des BZSt ist nicht angebunden (bewusste Projektentscheidung, § 16 Nr. 10a).
- **ZM nur als Werte und Importdatei (§ 18a UStG).** Bei eingeschalteter Buchhaltung rechnet die Software die Werte der Zusammenfassenden Meldung und erzeugt eine CSV-Datei für den Import im Portal (§ 32); sie **übermittelt nichts** ans BZSt. Ohne Buchhaltung bleibt die ZM eine manuelle Aufgabe außerhalb dieser Software.

**Quellen:** [§ 13b UStG](https://www.gesetze-im-internet.de/ustg_1980/__13b.html) · [§ 14a UStG](https://www.gesetze-im-internet.de/ustg_1980/__14a.html) · [§ 4 UStG](https://www.gesetze-im-internet.de/ustg_1980/__4.html) · [§ 6 UStG](https://www.gesetze-im-internet.de/ustg_1980/__6.html) · [§ 6a UStG](https://www.gesetze-im-internet.de/ustg_1980/__6a.html) · [§ 18a UStG](https://www.gesetze-im-internet.de/ustg_1980/__18a.html) · [BZSt — Bestätigung ausländischer USt-IdNr.](https://www.bzst.de/DE/Unternehmen/Identifikationsnummern/Umsatzsteuer-Identifikationsnummer/AuslaendischeUSt-IdNr/auslaendische_ust_idnr_node.html)
**Stand:** 2026-11-13 (VIES, BT-47, Ausfuhr nach Bestimmungsort); zuvor 2026-09-08 (Korrekturbelege-Ausnahme, BR-AE-02-Korrektur, AUSFUHR-Aussteller-USt-IdNr.-Blocker, materielle Zusatzprüfungen ergänzt; übriger Abschnitt Stand 2026-06-09, primärquellen-verifiziert)

---

## 9. § 25a Differenzbesteuerung (Gebrauchtwaren/Refurb)

**Kurzregel:** Gewerbliche Wiederverkäufer (z.B. Refurb-Händler) versteuern **nur die Marge** (Verkaufspreis − Einkaufspreis, ohne darin enthaltene USt). **Kern-Pflichthinweis:** „Gebrauchtgegenstände/Sonderregelung"; **kein** gesonderter USt-Ausweis.

### Voraussetzungen & Mechanik

| Aspekt | Regel | Norm |
|--------|-------|------|
| Anwendung | Wiederverkäufer; Gegenstand im Gemeinschaftsgebiet **ohne** USt-Ausweis erworben (Privat, Kleinunternehmer, anderer Differenzbesteuerer). Edelsteine/Edelmetalle ausgenommen | § 25a Abs. 1 |
| Bemessungsgrundlage | **Marge** (VK − EK); enthaltene USt herausrechnen. Bsp.: 250 € Bruttomarge → 250 / 1,19 × 0,19 = **39,92 €** USt | § 25a Abs. 3 |
| Steuersatz | **stets 19 %** (allgemeiner Satz); **keine** 7 %-Ermäßigung | § 25a Abs. 5 S. 1 i.V.m. § 12 Abs. 1 |
| Vorsteuerabzug | **kein** Abzug aus dem differenzbesteuerten Einkauf | § 25a Abs. 5 S. 3 |
| Gesamtdifferenz-Vereinfachung | nur für Gegenstände mit Einkaufspreis **≤ 750 €** (**ab 1.1.2025** angehoben von 500 €) | § 25a Abs. 4 S. 2 (JStG 2024 / BEG IV) |
| Ausschluss | u.a. wenn der Gegenstand als steuerfreie ig. Lieferung geliefert wurde; neue Fahrzeuge | § 25a Abs. 7 |

### PFLICHT-Rechnungsangaben (§ 25a)

| Anforderung | Norm |
|-------------|------|
| § 14 Abs. 4 Nr. 1–6 (Name/Anschrift beider, Steuernr./USt-IdNr., Datum, fortlaufende Nr., Menge/Art, Lieferzeitpunkt) | § 14 Abs. 4 |
| Entgelt = **Verkaufspreis (brutto)** — **KEINE** Aufteilung in Netto + USt; Marge wird **nicht** ausgewiesen | — |
| **PFLICHTHINWEIS** „Gebrauchtgegenstände/Sonderregelung" (für Refurb-Elektronik) bzw. „Kunstgegenstände/Sonderregelung" / „Sammlungsstücke und Antiquitäten/Sonderregelung" | **§ 14a Abs. 6 S. 1** |
| **KEIN** gesonderter USt-Ausweis (kein Steuersatz, kein USt-Betrag) | § 14a Abs. 6 S. 2 i.V.m. § 14 Abs. 4 S. 1 Nr. 8 |
| Kleinbetragsrechnung ≤ 250 €: reduziert, **aber** § 25a-Hinweis bleibt | § 33 UStDV |

### Aufzeichnung (§ 25a Abs. 6 i.V.m. § 22)

Getrennt: Verkaufspreise, Einkaufspreise, Margen. Bei Gesamtdifferenz entfällt die Einzelzuordnung für Gegenstände ≤ 750 €. **Ankaufsbeleg/Gutschrift** beim Privatankauf: **darf keine USt ausweisen** (Privatverkäufer schuldet keine USt). **[ungesichert]** exakter Mindestinhalt des Ankaufsbelegs — mit Steuerberater abstimmen.

### Risiko § 14c Abs. 2

Wird trotz Differenzbesteuerung **USt offen ausgewiesen** (z.B. durch ein Shop-System, das automatisch 19 % aufschlüsselt), schuldet der Händler diese Steuer **zusätzlich** zur § 25a-Steuer. → Refurb-Shop niemals 19 % offen auf differenzbesteuerten Belegen ausweisen lassen.

### E-Rechnung

Die B2B-E-Rechnungspflicht gilt **auch** für § 25a-Umsätze; § 25a-Hinweis + Steuerausweis-Verbot müssen im strukturierten EN-16931-Datensatz korrekt abgebildet werden. B2C-Endkundenverkäufe (typischer Refurb-Fall) fallen **nicht** unter die Pflicht; Kleinbeträge ≤ 250 € ausgenommen.

### Zulässige Hinweistexte (§ 14a Abs. 6 S. 1 UStG)

§ 14a Abs. 6 S. 1 lässt genau **drei** Wortlaute zu — jeder abhängig davon, welche Warengruppe der § 25a-Umsatz betrifft:

| Wortlaut | Warengruppe |
|----------|-------------|
| „Gebrauchtgegenstände/Sonderregelung" | Gebrauchtwaren allgemein (Standardfall dieser Software, z. B. Refurb-Elektronik) |
| „Kunstgegenstände/Sonderregelung" | Kunstgegenstände (§ 25a Abs. 2 Nr. 2) |
| „Sammlungsstücke und Antiquitäten/Sonderregelung" | Sammlungsstücke und Antiquitäten (§ 25a Abs. 2 Nr. 3) |

**Umsetzung dieser Software:** `SCHEME_NOTICE.DIFFERENZ` (`src/domain/invoice/mandatory.ts`) druckt standardmäßig den ersten Wortlaut vor; alle drei sind über `SCHEME_NOTICE_ACCEPTED.DIFFERENZ` als gültig hinterlegt (Regex je Formulierung). Betrifft eine Rechnung Kunstgegenstände oder Sammlungsstücke/Antiquitäten, überschreibt man im Editor den vorbelegten Hinweistext mit dem passenden Wortlaut (siehe `docs/ANLEITUNG.md` § 4) — die Festschreibungsprüfung akzeptiert alle drei gleichwertig.

### Warum UNTDID-5305-Kategorie `E` statt `S` (BR-S-05)

Würde `DIFFERENZ` in `defaultCategoryForScheme` (`src/lib/tax.ts`) auf die Standardkategorie `S` (steuerpflichtiger Regelsatz) fallen, kombiniert mit einem Steuersatz von 0 %, verletzte das **EN-16931 BR-S-05** („bei Kategorie S muss der Steuersatz > 0 sein") und machte jede § 25a-Rechnung als XRechnung ungültig. `DIFFERENZ` mappt daher auf Kategorie **`E`** (VAT exempt), die auch bei Steuersatz 0 % zulässig ist. Das ist fachlich korrekt: die UNTDID-5305-Liste kennt **keine** eigene Kategorie für die Differenzbesteuerung, § 25a ist umsatzsteuerlich eine Steuerbefreiung mit Sonderregel zur Bemessungsgrundlage (Marge statt Entgelt) — `E` (allgemein steuerbefreit) bildet das ab.

### Kein VATEX-Code für BT-121

`E` hat für **Kleinunternehmer (§ 19)** und **Differenzbesteuerung (§ 25a)** zwar dieselbe UNTDID-Kategorie, aber unterschiedliche Befreiungsgründe — für keinen von beiden kennt die amtliche VATEX-Codeliste einen passenden Code. Die vier Codes, die formal zur Kategorie E passen würden (VATEX-EU-D/F/I/J), betreffen laut CEN-Definition ausschließlich **innergemeinschaftliche Erwerbe** bestimmter Warengruppen (u. a. Kunstgegenstände/Sammlungsstücke/Antiquitäten) durch den **Käufer** — nicht den hier vorliegenden **Verkauf** unter der Margenregelung des Verkäufers. Ein erfundener oder falsch angewendeter Code wäre ein größerer Fehler als gar keiner. Für `DIFFERENZ` (wie für `KLEINUNTERNEHMER`) erfüllt daher **BT-120** (`exemptionReasonText`, Klartext) allein BR-E-10 (`src/lib/einvoice/exemption.ts`); BT-121 bleibt leer. Siehe auch `docs/LIMITATIONEN.md`.

**Quellen:** [§ 25a UStG](https://www.gesetze-im-internet.de/ustg_1980/__25a.html) · [§ 14a UStG](https://www.gesetze-im-internet.de/ustg_1980/__14a.html) · [HK Hamburg — Differenzbesteuerung](https://www.handelskammer-hamburg.de/recht-steuern/steuerrecht/umsatzsteuer-mehrwertsteuer/umsatzsteuer-mehrwertsteuer-national/differenzbesteuerung-gebrauchtwarenhandel-6680498) · [BMF-FAQ E-Rechnung](https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html) · [EN 16931 / CEN — VATEX-Codeliste](https://ec.europa.eu/digital-building-blocks/sites/display/DIGITAL/Registry+of+supporting+artefacts+to+implement+EN16931)
**Stand:** 2026-09-08 (Kategorie-E-Begründung + VATEX-Begründung ergänzt; übriger Abschnitt Stand 2026-06-09, § 25a/§ 14a primärquellen-verifiziert)

---

## 10. OSS-Verfahren § 18j UStG (B2C EU)

**Kurzregel:** Das **OSS-Verfahren** (EU-Regelung, seit 1.7.2021) erlaubt, die im EU-Ausland anfallende USt für **B2C-Fernverkäufe** (§ 3c) und bestimmte **B2C-Leistungen** (§ 3a Abs. 5) **zentral beim BZSt** zu erklären — statt Einzelregistrierung je Land. **EINE** EU-weite Bagatellgrenze von **10.000 € netto** ersetzt die alten Lieferschwellen.

### Kernlogik

| Aspekt | Regel | Norm |
|--------|-------|------|
| Anwendung | ig. Fernverkäufe (§ 3c Abs. 1), über elektronische Schnittstelle unterstützte Lieferungen (§ 3 Abs. 3a), B2C-Leistungen (§ 3a Abs. 5 S. 2) | § 18j Abs. 1 |
| Bagatellgrenze | EU-weit **10.000 € netto** (Summe **aller** grenzüberschreitenden B2C-Fernverkäufe **+** TRFE-Leistungen, Vorjahr **und** lfd. Jahr); nur bei Ansässigkeit in **einem** Mitgliedstaat | § 3c Abs. 4 S. 1 |
| Unter Schwelle | Leistungsort = Ursprungsland (deutsche USt) | § 3c Abs. 4 |
| Über Schwelle / Verzicht | Leistungsort = **Bestimmungsland** (Steuersatz des Verbrauchsmitgliedstaats) — sofort ab dem grenzüberschreitenden Umsatz, mit dem die Grenze überschritten wird | § 3c Abs. 1 |
| Verzicht auf Bagatelle | freiwillig sofort im Bestimmungsland; bindet **mindestens 2 Kalenderjahre** | § 3c Abs. 4 S. 2/3 |

### Erklärung & Zahlung

| Anforderung | Wert |
|-------------|------|
| Besteuerungszeitraum | **Kalenderquartal** |
| Frist Erklärung **+** Zahlung | bis **Ende des Folgemonats**: Q1→30.04., Q2→31.07., Q3→31.10., Q4→31.01. (auch **Nullmeldungen**) |
| Pflichtangaben je Umsatz | Mitgliedstaat des Verbrauchs, Bemessungsgrundlage (netto, EUR), **Steuersatz des Verbrauchsmitgliedstaats**, Steuerbetrag; ggf. Korrekturbereich |
| Währung | EUR; bei Landeswährung EZB-Kurs des letzten Quartalstags (BMF 01.04.2021) |
| Vorsteuer | **KEIN** Abzug über OSS — ausländische Vorsteuer nur über separates Vorsteuervergütungsverfahren (§ 18 Abs. 9 / RL 2008/9/EG) |
| Aufzeichnungen | **10 Jahre** (Art. 369k MwStSystRL); auf Anforderung elektronisch ans BZSt/EU |

### Rechnung

Bei OSS-Teilnahme **entfällt** die Rechnungsausstellungspflicht für die betroffenen ig. Fernverkäufe (§ 3c Abs. 1) — **§ 14a Abs. 2 S. 2 UStG**. Stellt der Unternehmer dennoch (auf Kundenwunsch) eine Rechnung aus, richten sich die Anforderungen nach dem Recht des Registrierungsstaats (i.d.R. DE, § 14/§ 14a), wobei der Steuersatz des Bestimmungslandes auszuweisen ist.

> **[ungesichert]** Wirksamkeitszeitpunkt der OSS-Registrierung (Regelfall: erster Tag des folgenden Kalenderquartals; Sonderfall rückwirkend ab erstem Umsatz bei Anzeige bis 10. des Folgemonats, Art. 369b MwStSystRL) ist im § 18j Abs. 1-Wortlaut nicht direkt belegt — am BZSt/BMF-Primärtext verifizieren.
> **[ungesichert]** Zusammenspiel mit der EU-Kleinunternehmer-Sonderregelung (§ 19a) sowie produktspezifische ermäßigte Sätze je Zielland separat prüfen.

**Quellen:** [§ 18j UStG](https://www.gesetze-im-internet.de/ustg_1980/__18j.html) · [§ 3c UStG](https://www.gesetze-im-internet.de/ustg_1980/__3c.html) · [§ 3a UStG](https://www.gesetze-im-internet.de/ustg_1980/__3a.html) · [§ 14a UStG](https://www.gesetze-im-internet.de/ustg_1980/__14a.html) · [BZSt — One-Stop-Shop EU](https://www.bzst.de/DE/Unternehmen/Umsatzsteuer/One-Stop-Shop_EU/one_stop_shop_eu_node.html)
**Stand:** 2026-06-09

### Schwellenrechner

Die Software wertet die Bagatellgrenze des § 3c Abs. 4 UStG selbst aus (Dashboard-Karte, Benachrichtigung, `GET /api/v1/Report/oss`, MCP `get_oss_threshold`). Ist der One-Stop-Shop eingestellt, warnt sie nicht mehr und verweist auf die OSS-Meldung (nächster Unterabschnitt). Sie ersetzt keine Prüfung des Steuerberaters.

| Aspekt | Umsetzung |
|--------|-----------|
| Schwelle | 10.000,00 € netto; „überschritten“ ist strikt `> 10.000,00 €` (genau 10.000,00 € ist nicht überschritten, 10.000,01 € schon). Geprüft **getrennt für Vorjahr und laufendes Jahr** (§ 3c Abs. 4 UStG), jedes Jahr für sich gegen 10.000,00 € — keine Summe beider Jahre; überschritten, wenn eines der beiden Jahre > 10.000,00 € ist. Warnstufe ab einstellbarem Prozentsatz (Standard 80 %). |
| Erwerber | Käufer laut **Beleg-Snapshot**: Land in der EU, nicht DE, **ohne USt-IdNr.** Ohne Snapshot zählt der Beleg nicht; spätere Stammdatenänderungen ändern die Zählung nicht. |
| Jahreszuordnung | Leistungszeitpunkt (`deliveryDate`, sonst `deliveryEnd`, sonst Rechnungsdatum), Jahr in Berliner Zeit (`berlinYear`, `src/lib/berlin-time.ts`; bis 13.11.2026 UTC). Leistung im Dezember, Rechnung im Januar zählt im Vorjahr. |
| Beträge | Eingefrorene EUR-Werte (`netTotalEurCents`, § 16 Abs. 6 UStG); Fremdwährungs-Altbelege ohne EUR-Betrag werden nicht gezählt, die Karte nennt deren Anzahl. |
| Belegarten | Alle festgeschriebenen Rechnungsarten außer Entwurf. Schlussrechnungen zählen ohne bereits abgerechnete Abschläge, Gutschriften, Korrekturen und Stornos mindern (Teilgutschriften im Modus „Nach Produkt“ anteilig nach dem OSS-Anteil des Originals). |
| Zählmodus | Standard `ALL_EU_B2C`: alle EU-B2C-Umsätze. Das ist **vorsichtiger als das Gesetz**, das nur Fernverkäufe (§ 3c) und Leistungen nach § 3a Abs. 5 Satz 2 (v. a. Telekommunikations-, Rundfunk-, Fernseh- und elektronische Dienstleistungen) zählt. `BY_PRODUCT`: nur Positionen mit Produktkategorie `GOODS_DISTANCE` oder `ELECTRONIC_SERVICE`. **Offen für den Steuerberater**, welcher Modus zum Geschäftsmodell passt. |

Hinweistext in der Oberfläche (wörtlich): „Hinweis zur Orientierung, keine steuerliche Beratung; maßgeblich sind Ihre Aufzeichnungen.“ Die Benachrichtigung „OSS-Schwelle“ ist für Bestands-Organisationen per Migration aktiviert, aber abwählbar (kein Pflicht-Alarm).

**Quelle:** [§ 3c UStG](https://www.gesetze-im-internet.de/ustg_1980/__3c.html) · [§ 16 Abs. 6 UStG](https://www.gesetze-im-internet.de/ustg_1980/__16.html)

### Umsetzung: Buchung und OSS-Meldung

Grundlage ist das Datum „Ich nutze den One-Stop-Shop seit“ (`DocumentSettings.ossSince`, nur Inhaber). Gerechnet wird nur die **EU-Regelung** für Umsätze **aus Deutschland**. Die Software übermittelt nichts.

| Aspekt | Umsetzung | Beleg |
|--------|-----------|-------|
| Was zählt | Käufer laut Beleg-Snapshot in der EU, nicht DE, ohne USt-IdNr., Kategorie S, Satz > 0, Leistungstag ab dem Datum. Leistungstag = Leistungsdatum, sonst Ende des Zeitraums, sonst Rechnungsdatum (wie beim Schwellenrechner). | § 18j Abs. 1 |
| Lieferung oder sonstige Leistung | OSS-Kategorie der Position, sonst Voreinstellung der Organisation (Standard Dienstleistung) | getrennte Angabe je Art: Durchführungs-VO (EU) 2020/194 Anhang III |
| 19 % oder 7 % in einem Land mit anderem Regelsatz | Klärpunkt je Rechnung, keine stille Buchung. Beides kommt vor: richtig, wenn der Leistungsort Deutschland ist (Beratung nach § 3a Abs. 1, Abholung), falsch, wenn der Satz des Landes vergessen wurde. Die Antwort bleibt an der Rechnung, Gutschriften folgen ihr. 19 % nach Zypern ist der Regelsatz dort und zählt ohne Rückfrage. | § 3a Abs. 1, Abs. 5, § 3c UStG |
| Konten SKR03 / SKR04 | Erlöse Lieferungen 8320 / 4320, Erlöse sonstige Leistungen 8331 / 4331 (Bezeichnung bei DATEV: elektronische Dienstleistungen), Steuer Lieferungen 1767 / 3817, Steuer sonstige Leistungen 1728 / 3798, Zahlung ans BZSt 1729 / 3799, Anzahlungen 1710 / 3250. DATEV führt für „sonstige Leistungen/Werklieferungen“ zusätzlich das Steuerkonto 1768 / 3818; es wird nicht benutzt. | DATEV-Kontenrahmen 2026 |
| Steuersatz | wird nicht im Kontenplan geführt: Gebucht wird der Steuerbetrag der Rechnung, auch bei 25,5 % | |
| UStVA | Bemessungsgrundlage in Kennzahl 45 (übrige nicht steuerbare Umsätze). Die ausländische Steuer steht in keiner Kennzahl und nicht in der deutschen Zahllast. **[ungesichert]** Kennzahl 45 ist über DATEV und weitere Softwarehersteller belegt, die amtliche Ausfüllanleitung war nicht abrufbar. | DATEV-Dokument 0904313 |
| Soll und Ist | Die Steuer entsteht im One-Stop-Shop mit Ablauf des Quartals der Leistung; die Ist-Versteuerung nach § 20 gilt dafür nicht. Gebucht wird deshalb auch bei Ist-Versteuerung mit der Rechnung auf das Steuerkonto, nicht auf „noch nicht fällig“. **[ungesichert]** Anzahlungen: Das Jahressteuergesetz 2026 regelt den Zeitpunkt ab 2027 neu, geprüft nur über Sekundärquellen; die Meldung zählt sie erst mit der Schlussrechnung und weist darauf hin. | § 13 Abs. 1 Nr. 1 Buchst. g, § 16 Abs. 1d UStG |
| EÜR | Erlös als Betriebseinnahme, Steuer als vereinnahmte Umsatzsteuer, Zahlung an das BZSt als gezahlte Umsatzsteuer (Buchungskategorie „OSS-Zahlung an das Bundeszentralamt für Steuern“) | § 4 Abs. 3 EStG |
| Frist | letzter Tag des Monats nach dem Quartal, auch wenn er auf ein Wochenende oder einen Feiertag fällt | § 18j Abs. 4 UStG, OSS-Leitfaden der EU-Kommission |
| Nullmeldung | Hinweis, wenn im Quartal nichts zu melden ist | OSS-Leitfaden der EU-Kommission |
| Berichtigungen | Gutschrift oder Storno aus demselben Quartal mindert die Zeile. Betrifft sie ein früheres Quartal, steht sie getrennt je Zeitraum und Land (bisherige und neue Steuer) in der nächsten Meldung, die sie noch aufnehmen kann. Älter als drei Jahre: Hinweis auf das andere Land. | OSS-Leitfaden der EU-Kommission |
| Guthaben eines Landes | mindert die Zahlung nicht, das Land erstattet selbst | VO (EU) 2020/194 Anhang III, Feld 25.1 und 26 |
| Importdatei | nach der Importhilfe des Portals, Version 2.0: `#v2.0`, Satzarten 1, 2, 3 und 6, Griechenland als `EL`, Dezimalpunkt. Nicht beschrieben sind dort Zeilenende und Nullmeldung per Datei; die Software schreibt LF und bietet für die Nullmeldung keine Datei an. **[ungesichert]** Ein echter Import im Portal wurde nicht geprüft. Die Übersicht als CSV ist ein eigenes Format. | BOP-Importhilfe |
| Fremdwährung | Es gilt der EZB-Kurs des letzten Quartalstags. Die Software rechnet mit dem Kurs der Rechnung und weist darauf hin. | § 16 Abs. 6 UStG |
| Regelsätze der Länder | feste Liste (`src/domain/oss/standard-rates.ts`) nur für Rückfragen und die Angabe STANDARD oder REDUCED; gebucht wird immer der Satz der Rechnung | eurofiscalis.com, vatinfo.org |
| Festhalten | „Als abgegeben markieren“ speichert die Werte mit SHA-256; spätere Änderungen werden angezeigt. Nur die jüngste Markierung lässt sich zurücknehmen, das Datum ist danach fest. | |

**Quellen (abgerufen 2027-01-01):** [§ 18j UStG](https://www.gesetze-im-internet.de/ustg_1980/__18j.html) · [§ 13 UStG](https://www.gesetze-im-internet.de/ustg_1980/__13.html) · [§ 16 UStG](https://www.gesetze-im-internet.de/ustg_1980/__16.html) · [DATEV-Kontenrahmen SKR03 2026](https://www.schwarz-steuer.de/files/Downloads/Kontenrahmen/Kontenrahmen_DATEV_SKR_03_2026.pdf) · [DATEV-Kontenrahmen SKR04 2026](https://www.datev.de/content/dam/markenassets/themen-und-produktgruppen/zielgruppen/zielgruppenuebergreifend/shop-assets/rechnungswesen/kontenrahmen/19607_HGB_SKR_04_Bau_und_Handwerk_2026.pdf) · [DATEV-Dokument 0904313](https://www.datev.de/dnlexom/v2/content/documents/0904313/pdf) · [OSS-Leitfaden der EU-Kommission](https://vat-one-stop-shop.ec.europa.eu/system/files/2021-07/OSS_guidelines_de.pdf) · [VO (EU) 2020/194 Anhang III](https://gesetze.legal/eu/vo_eu_2020_194/anhang_iii) · [Importhilfe im Portal (BOP)](https://www.elster.de/bportal/helpGlobal?themaGlobal=osseust_import)
**Stand:** 2027-01-01

---

## 11. Storno/Korrektur/Gutschrift + § 14c + Skonto in E-Rechnung

**Kurzregel:** Maßgeblich ist das **BMF-Schreiben v. 15.10.2025** (GZ III C 2 - S 7287-a/00019/007/243), das das Erst-Schreiben v. 15.10.2024 (BStBl I S. 1320) ändert. Berichtigung einer E-Rechnung muss **selbst E-Rechnung** sein; § 17-Fälle (Skonto) erfordern **keine** Rechnungsberichtigung.

### Korrektur / Berichtigung (§ 31 Abs. 5 UStDV)

- Es genügt, die fehlenden/unzutreffenden Angaben in einem Dokument zu übermitteln, das **spezifisch und eindeutig** auf die Ursprungsrechnung bezogen ist (Datum + Rechnungsnummer); gleiche Anforderungen wie § 14.
- **WICHTIG E-Rechnung:** Die Berichtigung muss in der vorgeschriebenen Form (**entsprechender Rechnungstyp**) erfolgen. **PDF/Papier genügt NICHT**, solange E-Rechnungspflicht besteht (BMF Abschn. 14.11). Ausnahme: kein E-Rechnungszwang (Übergang § 27 Abs. 38) → Berichtigung auch ohne E-Rechnung.

### Gutschrift — zwei Bedeutungen

| Typ | Bedeutung | Folge |
|-----|-----------|-------|
| **Echte (umsatzsteuerliche) Gutschrift** | Abrechnung durch den **Leistungsempfänger** (§ 14 Abs. 2 S. 5) | **vorherige Vereinbarung** nötig; zwingend Angabe „Gutschrift" (§ 14 Abs. 4 Nr. 10); B2B-Inland **E-Rechnungspflicht**; Widerspruch (Satz 6) beseitigt Rechnungswirkung; bei E-Rechnung Kennzeichnung über Rechnungstyp |
| **Kaufmännische Gutschrift** | umgangssprachlich für Storno/Korrektur | **keine** § 14c-Schuld allein durch die Bezeichnung. **[ungesichert]** (BMF 25.10.2013, BStBl I 2013, 1305 nur sekundär belegt). Besser „Korrekturrechnung"/„Storno-Rechnung" |

### PDF-Titel "Stornorechnung"/"Rechnungskorrektur"

Diese Software erzeugt bei Storno (`cancelInvoice`) und Teil-/Vollgutschrift (`createPartialCreditNote`/`credit.ts`) intern immer ein Dokument vom Typ `CREDIT_NOTE`. Umsatzsteuerlich ist „Gutschrift" (Tabellenzeile oben) aber die **Selbstabrechnung durch den Leistungsempfänger** (§ 14 Abs. 2 S. 5) — ein Vorgang, den diese Software **nicht** abbildet (kein Empfänger-initiierter Abrechnungs-Workflow, keine Widerspruchslogik). Um diese Verwechslung zu vermeiden, druckt das PDF **nicht** „Gutschrift", sondern:

- **„Stornorechnung"** — Regelfall: vollständige Rückgängigmachung einer Rechnung.
- **„Rechnungskorrektur"** — wenn das Dokument eine Korrektur (nicht volle Stornierung) einer bereits festgeschriebenen Rechnung darstellt.

**Umsetzung dieser Software:** `documentTitle`/`documentNumberLabel` (`src/lib/pdf/invoice-pdf.ts`) leiten den Titel aus `creditNoteKind` ab, das **ausschließlich** aus `original.reversedByInvoiceId === invoice.id` bestimmt wird — dem einzigen zuverlässigen Unterschied zwischen `cancel.ts` (setzt `reversedByInvoiceId` auf dem Original) und `credit.ts` (setzt es **nicht**, nur `correctsInvoiceId`). Ohne auflösbares Original (z. B. Original gelöscht/nicht verknüpfbar) fällt der Titel auf „Stornorechnung" zurück, den weitaus häufigeren Fall. **`InvoiceTypeCode` bleibt 381** (Credit Note) in beiden Fällen — die UNTDID-1001-Codeliste kennt für „Rechnungskorrektur" keinen eigenen Code, 381 ist strukturell korrekt (negative/spiegelverkehrte Beträge). Der Nummernkreis `CREDIT_NOTE` und alle übrigen Datenfelder bleiben unverändert; nur der **gedruckte Titel** (PDF, nicht das XML) hat sich geändert. **Echte Selbstabrechnung (`InvoiceTypeCode` 389) ist NICHT umgesetzt** — dafür fehlt der komplette Empfänger-initiierte Workflow (Vereinbarung, Erstellung durch den Empfänger, Widerspruchsrecht); siehe `docs/LIMITATIONEN.md`.

### Pflichthinweis in der Teilgutschrift

Eine Teilgutschrift (`credit.ts`) übernimmt den **schemaspezifischen Pflichthinweis des Originals** (z. B. Reverse Charge, ig. Lieferung, Ausfuhr) sowie die **Kategorie-Hinweise der erstatteten Positionen** in ihrem Notiztext (Belegsprache, ohne Dopplung mit dem vom Nutzer eingegebenen Text). Damit trägt die Berichtigung dieselben Angaben wie die berichtigte Rechnung (§ 31 Abs. 5 UStDV). Korrekturbelege bleiben von der exakten Hinweisprüfung ausgenommen (§ 8, `isCorrection`).

### § 14c UStG (JStG 2024, ab 06.12.2024)

| Fall | Regel | Berichtigung |
|------|-------|--------------|
| **Abs. 1** — zu hoher Ausweis | Mehrbetrag geschuldet | über § 17 Abs. 1 ggü. Empfänger; **kein** Antrag/FA-Zustimmung nötig |
| **Abs. 2** — unberechtigter Ausweis | ausgewiesener Betrag geschuldet | **nur** nach Beseitigung der Gefährdung (kein/zurückgezahlter Vorsteuerabzug beim Empfänger) **+ schriftlicher Antrag + FA-Zustimmung**, dann analog § 17 Abs. 1 |

- Hybrid-E-Rechnung: **strukturierter Teil führend**. **[ungesichert]** Höherer Ausweis nur im Bildteil/Abweichung kann §-14c-Risiko begründen (Auslegung, nicht im BMF-Schreiben ausdrücklich als § 14c benannt).

### Skonto in E-Rechnung (Kernfrage)

- **Fristende:** Eine nach Tagen bemessene Frist endet mit Ablauf ihres letzten Tages (§ 187 Abs. 1, § 188 Abs. 1 BGB; [§ 187](https://www.gesetze-im-internet.de/bgb/__187.html), [§ 188](https://www.gesetze-im-internet.de/bgb/__188.html)). Die Software erkennt einen Skontoabzug bei Zahlungseingang daher bis 24:00 Uhr Berliner Zeit des Fristtags (`berlinDayEnd`, `src/lib/berlin-time.ts`, genutzt in `detectSkonto`, `src/lib/pricing/skonto.ts`); bis 13.11.2026 galt das UTC-Tagesende. **Geldwirkung:** Das Skonto-Fenster endet damit 1 Stunde (Winterzeit) bzw. 2 Stunden (Sommerzeit) früher; nur künftige Zahlungen sind betroffen — in diesem Nachtfenster gibt es keinen Skonto-Vorschlag und keine automatische Skontobuchung. Bestehende Buchungen, PDF, XML und Archive bleiben unverändert. **Fristdatum:** Fristdatum (Druckbild, BT-20) und alle XML-Daten (BT-2, BT-9, BT-72) rechnen vom Berliner Kalendertag des Rechnungsdatums (`berlinCalendarDay`), Fristdatum = Berliner Kalendertag + n. **Nachts festgeschriebene Altbelege:** Für bis einschließlich 13.11.2026 zwischen 00:00 und 01:00 (Winterzeit) bzw. 02:00 Uhr (Sommerzeit) Berliner Zeit festgeschriebene Rechnungen zeigt das archivierte PDF (write-once, unverändert) das Skonto-Datum einen Tag früher; die Software erkennt Skonto bei Zahlungseingang dagegen einen Tag länger als das archivierte PDF nennt — **zugunsten des Kunden**. Die XML-Daten folgen seit dem 13.11.2026 dem Berliner Kalendertag. **XML-Daten der Altbelege (alle, nicht nur mit Skonto):** Installationen ohne `TZ` (Container in UTC) schrieben vor dieser Umstellung die XML-Datumsfelder mit lokalen (UTC-)Komponenten. Das archivierte UBL/CII (auch im ZUGFeRD-PDF) jeder vor der Umstellung zwischen 22:00 und 23:59 UTC festgeschriebenen Rechnung trägt daher BT-2/BT-72 des UTC-Vortags, einen Tag vor dem PDF-Datum. Das Archiv bleibt unverändert (GoBD). Storno und Gutschrift zu solchen Belegen referenzieren seit dem 13.11.2026 mit BT-26 den Berliner Tag (= PDF-Datum) und damit abweichend vom archivierten BT-2 des Originals. Die Auslösung erfolgt nur durch Zahlungseingang; vorhandene Buchungen bleiben unverändert.

- § 14 Abs. 4 S. 1 Nr. 7 verlangt **jede im Voraus vereinbarte Entgeltminderung**. Bei Skonto genügt eine **Freitext-Angabe** wie „2 % Skonto bei Zahlung bis …". Das Skonto muss **NICHT betragsmäßig** ausgewiesen werden (BMF 15.10.2025, Abschn. 14.5 Abs. 19 S. 11–12).
- **Spätere Zahlung unter Skontoausnutzung** = Änderung der Bemessungsgrundlage nach § 17 UStG → **keine** Rechnungsberichtigung (§ 31 Abs. 5) nötig; Belegaustausch nur in § 17 Abs. 4-Fällen, Beleg muss keine USt-Rechnung sein.
- EN 16931: Skonto/Zahlungsbedingungen im Freitextfeld **BT-20**. Die strukturierte Konvention `#SKONTO#TAGE=n#PROZENT=n.nn#` ist umsatzsteuerlich keine Pflicht, in der XRechnung aber eine Schematron-Regel: **BR-DE-18** (KoSIT-Konfiguration 3.0.2, `flag="fatal"`) prüft Aufbau und Werte der Skontozeile; ein Verstoß macht die Datei ungültig. Ohne weiteres Segment rechnet der Empfänger auf **BT-115** (fälliger Betrag); liegt dem Skonto ein anderer Betrag zugrunde, ist er als viertes Segment `BASISBETRAG=n.nn` anzugeben.
- **Umsetzung dieser Software** (`src/lib/pricing/skonto.ts`, `src/lib/einvoice/mapper.ts`): Für bis zu zwei Skontoziele wird je Ziel eine Zeile `#SKONTO#TAGE=n#PROZENT=x.xx#` vor dem menschenlesbaren Zahlungsbedingungstext in BT-20 eingefügt (UBL **und** CII, `PaymentTerms`/`SpecifiedTradePaymentTerms`); der Betrag selbst wird **nicht** ausgewiesen, nur Frist und Prozentsatz — genügt der o.g. Freitext-Anforderung. Quelle für die Tag-Syntax: **XRechnung-Spezifikation 3.0.2 (KoSIT)**, Abschnitt „Zahlungsbedingungen"/BT-20 (`validator-configuration-xrechnung_3.0.2_2024-06-20`, s. `scripts/validate-erechnung.ts`); die Syntax wird in `npm run validate:erechnung` gegen die offiziellen EN-16931-/XRechnung-CIUS-Schematron-Regeln einschließlich BR-DE-18 geprüft (u. a. `skonto-two-terms`, `final-two-downpayments-skonto`).
- **Skonto-Basis bei Schlussrechnungen:** Das Skonto wird auf den **Zahlbetrag** (BT-115, bei einer Schlussrechnung Brutto abzüglich der Abschläge) gerechnet. Die Basis wird beim Festschreiben in `Invoice.skontoBaseCents` eingefroren und gilt einheitlich für PDF, E-Rechnung, Bankabgleich und Zahlungserfassung. Weicht die Basis vom Zahlbetrag BT-115 der erzeugten Datei ab (z. B. nach einer Teilzahlung), erhält die Skontozeile das Segment `BASISBETRAG` mit der Basis; sonst bleibt die Datei byte-identisch. Der Skonto-Zahlbetrag wird nie negativ. **Schlussrechnungen, die vor dieser Umstellung festgeschrieben wurden,** behalten ihr Skonto auf dem Gesamtbrutto: Die Migration friert dort `skontoBaseCents` = Gesamtbrutto ein, weil das gedruckte PDF diesen Betrag nennt; archivierte Dateien bleiben unverändert. Fremdwährungs-Skonto (BT-20 nur in Rechnungswährung) ist **nicht** abgebildet.

### § 17-Fälle ohne Berichtigungspflicht (BMF Rn. 51a)

Skonti · Nachlässe wegen Mängelrügen **ohne** Auswirkung auf die abgerechnete Leistung · Rückgängigmachung (§ 17 Abs. 2 Nr. 3). **Abgrenzung (Rn. 51b):** Leistungsänderung (z.B. relevante Aufmaßänderung) ist **keine** bloße Bemessungsgrundlagen-Änderung → Berichtigung der Leistungsbeschreibung (ggf. per Gutschrift mit eindeutigem Bezug).

**Quellen:** [§ 14c UStG](https://www.gesetze-im-internet.de/ustg_1980/__14c.html) · [§ 14 UStG](https://dejure.org/gesetze/UStG/14.html) · [§ 31 UStDV](https://dejure.org/gesetze/UStDV/31.html) · [BMF-Schreiben 15.10.2025 (PDF)](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/2025-10-15-einfuehrung-obligatorische-e-rechnung.pdf)
**Stand:** 2026-09-08 (PDF-Titel ergänzt; übriger Abschnitt Stand 2026-06-09, BMF-PDF seitenweise als Primärquelle ausgewertet)

---

## 12. Mahnwesen — § 286 Verzug, § 288 Verzugszinsen, Mahngebühren

**Kurzregel:** Verzug tritt durch **Mahnung** nach Fälligkeit ein; bei Entgeltforderungen spätestens **30 Tage** nach Fälligkeit + Rechnungszugang. Verzugszinsen **5 Pp** (mit Verbraucher) bzw. **9 Pp** (B2B) über Basiszins. **40-€-Pauschale** nur B2B. **B2C/B2B sauber trennen.**

### Verzugseintritt (§ 286 BGB)

| Fall | Regel |
|------|-------|
| Grundsatz | Mahnung nach Fälligkeit; Klageerhebung/Mahnbescheid gleichgestellt (Abs. 1) |
| Mahnung entbehrlich | kalendermäßige Bestimmung, Ereignisbezug, ernsthafte/endgültige Leistungsverweigerung, besondere Gründe (Abs. 2) |
| Entgeltforderung | spätestens **30 Tage** nach Fälligkeit **UND** Zugang einer Rechnung/gleichwertigen Zahlungsaufstellung (Abs. 3 S. 1) |
| **Verbraucher (B2C)** | 30-Tage-Automatik **nur** bei **ausdrücklichem Hinweis** in der Rechnung (Abs. 3 S. 1 Hs. 2) — **zentraler B2C/B2B-Unterschied** |
| Vertretenmüssen | kein Verzug ohne Vertretenmüssen (Abs. 4) |

### Verzugshinweis auf Rechnungen an Verbraucher (§ 286 Abs. 3 S. 1 BGB)

Gegenüber einem Verbraucher tritt die Verzugsfolge nach 30 Tagen nur ein, wenn in der Rechnung **besonders darauf hingewiesen** wurde. **Umsetzung:** Eine Einstellung (Standard aus) und ein Wert je Rechnung (automatisch, an oder aus) steuern einen festen Satz; automatisch gilt er für Kunden vom Typ Verbraucher. Beim Festschreiben wird der aufgelöste Wert eingefroren (auch beim Auto-Festschreiben); bereits festgeschriebene Altbelege drucken den Satz nie, Gutschriften und Stornos nie. Der Satz steht im PDF bei den Zahlungsbedingungen und als weitere Zeile in BT-20 von XRechnung und ZUGFeRD (nach den Skonto-Zeilen, ohne `#`-Präfix). Die Mahnlogik bleibt unverändert.

### Verzugszinsen (§ 288 BGB, Basiszins § 247 BGB)

| Konstellation | Satz über Basiszins | ab 01.01.2026 | ab 01.07.2026 | ab 01.01.2027 |
|---------------|--------------------|---------------|---------------|---------------|
| Mit Verbraucher (B2C) | **5 Pp** | 6,27 % p.a. | 6,52 % p.a. | **7,02 % p.a.** |
| B2B-Entgeltforderung (kein Verbraucher) | **9 Pp** | 10,27 % p.a. | 10,52 % p.a. | **11,02 % p.a.** |

- **Beginn der Zinsen (Umsetzung):** Zinsen laufen nur **während des Verzugs** (§ 288 Abs. 1 BGB). Zinsbeginn ist der früheste Verzugseintritt aus (a) dem Zugang der ersten **nachweislich versendeten** Mahnung, die nach der Fälligkeit erstellt wurde (§ 286 Abs. 1 BGB; auch eine Zahlungserinnerung zählt), und (b) der 30-Tage-Regel (§ 286 Abs. 3 BGB): 30 Tage nach Fälligkeit und Zugang der Rechnung. Ist der Rechnungszugang nicht belegt und der Kunde kein Verbraucher, rechnet die Software ab Fälligkeit und Empfang der Gegenleistung (Leistungsdatum, ersatzweise Rechnungsdatum; § 286 Abs. 3 S. 2 BGB, Grundlage `ENTGELT_30_LEISTUNG`). Gegenüber **Verbrauchern** greift die 30-Tage-Regel nur mit dem eingefrorenen Verzugshinweis (siehe oben) und belegtem Zugang; sonst bleibt nur der Mahnungsweg. Der Verzug tritt mit dem angenommenen Zugang der Mahnung beziehungsweise mit dem Ablauf der 30 Tage ein; die Zinsen laufen erst ab dem **Tag danach** (§ 187 Abs. 1 BGB analog: der Tag des Ereignisses zählt nicht mit). Beispiel 30-Tage-Weg: Fälligkeit und Zugang 15.03. → Fristende 14.04. → Zinsen ab 15.04. Beispiel Mahnung: Versand per E-Mail 10.03. → Zugang 11.03. → Zinsen ab 12.03. (Post: Einreichung 10.03. → Zugang 13.03. → Zinsen ab 14.03.). Zugangsannahmen, bewusst eher spät als zu früh: E-Mail = Berliner Versandtag + 1 (Status gesendet oder zugestellt), Post über den Versanddienst = Einreichungstag + 3 (nur eingereichte oder zugestellte Aufträge, nicht Trockenlauf, abgebrochen oder fehlgeschlagen); fällt der angenommene Zugangstag auf einen Samstag, Sonntag oder bundeseinheitlichen Feiertag, gilt der Zugang erst am nächsten Geschäftstag (Beispiel: E-Mail am Freitag 07.03. → Zugang Montag 10.03. → Zinsen ab Dienstag 11.03.), eine unzustellbare oder nie versendete Mail beziehungsweise Mahnung begründet keinen Verzug. Fällt die Fälligkeit auf einen Samstag, Sonntag oder bundeseinheitlichen Feiertag, gilt sie erst am nächsten Werktag (§ 193 BGB); davon laufen die 30 Tage, und eine Mahnung zählt erst, wenn sie nach diesem Werktag erstellt wurde. Fällt das Fristende der 30-Tage-Regel auf einen Samstag, Sonntag oder bundeseinheitlichen Feiertag, endet die Frist am nächsten Werktag (§ 193 BGB) und die Zinsen beginnen am Tag danach; Landesfeiertage berücksichtigt die Software nicht (dort können die Zinsen einen Tag zu früh beginnen). Tage rechnen nach dem Berliner Kalendertag: Die Zinsen laufen bis einschließlich zum Vortag des Berliner Mahntags, die neue Zahlungsfrist endet am Berliner Mahntag plus n Tage, und die Fälligkeit der Mahnstufen wird nach dem Berliner Tag geprüft (Beispiel: Erstellung 23:30 UTC ist 00:30 Berliner Zeit des Folgetags, die Zinsen laufen dadurch einen Tag länger als nach UTC-Tag). Ohne eingetretenen Verzug beträgt der Zins 0 Cent. Beginn und Grundlage (`interestFrom`, `interestBasis`: `MAHNUNG`, `ENTGELT_30`, `ENTGELT_30_LEISTUNG`, `NONE`) stehen im Snapshot der Mahnung und in der Mahn-PDF-Zeile. **Mahnungen vor dieser Umstellung** rechneten ab Fälligkeit und bleiben unverändert; die neuen Felder sind dort leer. Quellen: [§ 286](https://www.gesetze-im-internet.de/bgb/__286.html), [§ 288](https://www.gesetze-im-internet.de/bgb/__288.html), [§ 187](https://www.gesetze-im-internet.de/bgb/__187.html) BGB.
- **Basiszinssatz: 2,02 %** zum 01.01.2027 (Deutsche Bundesbank, Pressemitteilung vom 22.12.2026), zuvor 1,52 % ab 01.07.2026 und 1,27 % ab 01.01.2026. ⚠️ **Bewegliches Ziel:** halbjährliche Anpassung (1.1. / 1.7.). Die Halbjahressätze werden in der Basiszinssatz-Historie gepflegt; die Berechnung verwendet je Zeitabschnitt den geltenden Satz. Fehlt für das laufende Halbjahr (Berliner Kalender) ein Eintrag, meldet die Software ab dem 1.1. bzw. 1.7. einen Pflicht-Alarm (einmal je Halbjahr, nur bei Mahnstufen mit Verzugszinsen; Hinweis auch unter „Einstellungen → Mahnwesen“, REST und MCP) und rechnet bis zur Eingabe mit dem letzten gepflegten Satz weiter; der Hinweis nennt den bekannt gegebenen Satz, soweit er im Programm hinterlegt ist (01.07.2026 und 01.01.2027), übernimmt ihn aber nicht selbst. Maßgeblich ist ein Eintrag genau zum 1.1. bzw. 1.7.: Bleibt der Satz unverändert, ist trotzdem ein eigener Eintrag zum Stichtag anzulegen (die Bundesbank veröffentlicht je Halbjahr).

### 40-€-Verzugspauschale (§ 288 Abs. 5 BGB) — reines B2B-Instrument

- Anspruch **nur**, wenn Schuldner **kein Verbraucher** ist und **Verzug** eingetreten ist; verschuldensunabhängig, **ohne** gesonderte Mahnung. **Umsetzung:** Die Software bucht die Pauschale (wie die Mahnkosten) nur, wenn der Verzug zum Zeitpunkt der Mahnung nach den Regeln oben eingetreten ist; sonst 0 Cent.
- Fällt auch bei Abschlags-/Ratenzahlung an (S. 2); nach **EuGH 01.12.2022 (C-419/21)** je **verspäteter Zahlung/Rechnung** gesondert, auch bei Dauerverträgen.
- **Anrechnung** auf Schadensersatz wegen Rechtsverfolgungskosten (S. 3) — keine doppelte Geltendmachung.
- **Nicht abdingbar:** Verzugszins-Ausschluss kategorisch unwirksam (Abs. 6 S. 1); Pauschalen-/Rechtsverfolgungskosten-Ausschluss nur bei grober Unbilligkeit unwirksam, **im Zweifel als grob unbillig anzusehen** (S. 2/3); gilt nicht ggü. Verbrauchern (S. 4).
- **Arbeitsrecht-Sonderfall:** bei Lohn-/Gehaltsverzug **keine** Anwendung (BAG 25.09.2018, 8 AZR 26/18, wegen § 12a ArbGG).

### Mahngebühren — kein gesetzlicher Anspruch

- Nur als **konkreter Verzugsschaden** (§§ 280, 286 BGB) ersatzfähig: **tatsächlich** angefallene **Porto-/Material-/Druckkosten** (Praxisschätzung ca. 2,50–3 €; im BGH-Fall lagen ersatzfähige Kosten bei nur ~0,76 €). **NICHT** ersatzfähig: Personal-/Verwaltungs-/IT-Kosten.
- Pauschale Mahngebühren in AGB (z.B. 2,50 €) sind nach **BGH 26.06.2019 (VIII ZR 95/18)** und § 309 Nr. 5 BGB **unwirksam**, wenn sie den typischen Schaden übersteigen.
- **Erste, verzugsbegründende Mahnung NICHT ersatzfähig** (Verzug existiert noch nicht). Erst **Folgemahnungen** sind Verzugsschaden. Tritt Verzug **ohne** Mahnung ein (§ 286 Abs. 2/3), kann bereits die erste Mahnung ersatzfähig sein.
- Bei E-Mail-Mahnung entstehen i.d.R. keine ersatzfähigen Porto-/Materialkosten.

**Quellen:** [§ 286 BGB](https://www.gesetze-im-internet.de/bgb/__286.html) · [§ 288 BGB](https://www.gesetze-im-internet.de/bgb/__288.html) · [Bundesbank — Basiszinssatz 01.01.2026](https://www.bundesbank.de/de/presse/pressenotizen/bekanntgabe-des-basiszinssatzes-zum-1-januar-2026-basiszinssatz-bleibt-unveraendert-bei-1-27--973974) · [BGH VIII ZR 95/18](https://dejure.org/dienste/vernetzung/rechtsprechung?Gericht=BGH&Datum=26.06.2019&Aktenzeichen=VIII+ZR+95/18) · [EuGH C-419/21](https://dejure.org/dienste/vernetzung/rechtsprechung?Gericht=EuGH&Datum=01.12.2022&Aktenzeichen=C-419%2F21)
· [Bundesbank — Basiszinssatz 01.01.2027](https://www.bundesbank.de/de/presse/pressemitteilungen/bekanntgabe-des-basiszinssatzes-zum-1-januar-2027-anpassung-auf-2-02--1019710)
**Stand:** 2026-12-30 (Basiszins H1 2027)

### Umsetzung in der Software (Mahnwesen/Scheduler)

- **Stufen-getriebene Logik statt fester Level 1–4:** Mahnstufen (`DunningStage`, je Organisation
  frei konfigurierbar: Name, Tage nach Fälligkeit, neue Zahlungsfrist, Mahnkosten, Zinsberechnung
  an/aus, B2B-Pauschale an/aus, Auto-Versand an/aus, aktiviert/deaktiviert, Reihenfolge) ersetzen
  die vier vormals hartkodierten Stufen. Vier Standardstufen werden je Organisation als Startwerte
  angelegt (weiterhin editierbar/deaktivierbar/erweiterbar), spiegeln aber keine gesetzliche
  Stufenzahl wider — das BGB kennt keine "Mahnstufen 1–4", nur die in Abschnitt 12 dargestellten
  Verzugsvoraussetzungen; die Softwarestufen sind ein rein betriebswirtschaftliches
  Eskalationsschema.
- **Mahnkosten (`feeCents`) nur ab der 2. Mahnstufe (`order ≥ 2`) — technisch erzwungen, nicht
  nur dokumentiert:** Zod (`dunningStageInputSchema`, `src/schemas/index.ts`) lehnt `feeCents > 0`
  auf Stufe 0/1 beim Anlegen/Ändern einer Stufe ab; `createDunning`
  (`src/domain/dunning/create.ts`) prüft `stage.order >= 2` zusätzlich defensiv vor dem
  Verbuchen. Grund (Abschnitt 12, "Mahngebühren"): die erste, verzugsbegründende Mahnung ist
  nicht ersatzfähig, erst Folgemahnungen sind Verzugsschaden — die Software verhindert damit,
  dass eine erste Mahnung versehentlich mit einer rechtlich nicht durchsetzbaren Gebühr versehen
  wird. Ob eine konkrete `feeCents`-Höhe im Einzelfall als "tatsächlich angefallener" Schaden
  (Porto/Material, ca. 2,50–3 €) durchsetzbar ist, bleibt Sache des Betreibers/Steuerberaters —
  die Software erzwingt nur die Stufenschranke, nicht die Angemessenheit der Höhe.
- **40-€-Pauschale** (`includeB2BFlatFee` je Stufe) nur, wenn der Kunde `isConsumer === false`
  ist, der Verzug zum Mahnzeitpunkt eingetreten ist (dasselbe gilt für `feeCents` und konkrete Kosten), und höchstens einmal je Rechnung (`create.ts` prüft vor dem Verbuchen, ob bereits eine
  frühere Mahnung derselben Rechnung die Pauschale trägt) — unabhängig vom Zinsschalter, wie in
  Abschnitt 12 gefordert ("verschuldensunabhängig, ohne gesonderte Mahnung", "je verspäteter
  Zahlung/Rechnung gesondert", aber nicht mehrfach je Rechnung).
- **Verzugszinsen:** `DunningStage.calculateInterest` schaltet die Berechnung je Stufe frei;
  der Satz (5 Pp B2C / 9 Pp B2B über Basiszins) stammt unverändert aus `computeDunning`/
  `computeInterestSegments` (`src/lib/dunning.ts`). **Basiszins-Historie:**
  die Tabelle `BaseInterestRate` (`orgId`, `validFrom`, `rateBp`, `@@unique([orgId, validFrom])`,
  `src/domain/dunning/base-rate.ts`) hat die bisherigen Einzelfelder
  `DunningSettings.baseInterestRateBp`/`-baseRateValidFrom` als Quelle der Berechnung abgelöst —
  diese Spalten bleiben bestehen (nichts Destruktives), werden aber von keiner Berechnung mehr
  gelesen. Liegt eine Verzugsperiode über einer Satzwechsel-Grenze (1.1./1.7.), stückelt
  `computeInterestSegments` sie an jeder `validFrom`-Grenze und rechnet je Abschnitt mit dem dort
  gültigen Satz (gerundet wird einmal über die exakte Gesamtsumme, nicht je Abschnitt) — die vormals
  dokumentierte Lücke ("keine abschnittsweise Verzinsung über einen Satzwechsel hinweg") ist damit
  geschlossen. Die Abschnitte werden bei der Mahnungserstellung als Snapshot in
  `Dunning.interestSegmentsJson` festgehalten und im Mahn-PDF je Abschnitt ausgewiesen (GoBD: eine
  spätere Korrektur der Basiszins-Historie berechnet bereits gestellte Mahnungen NICHT neu);
  `baseInterestRatePermille` trägt weiterhin einen (tagegewichteten) Einzelwert für Alt-Anzeigen.
  Der Betreiber pflegt die Historie weiterhin manuell nach jeder halbjährlichen
  Bundesbank-Anpassung (siehe Quellen oben; fehlt der Satz des laufenden Halbjahres, warnt die Software und rechnet mit dem letzten Satz weiter) — ein automatischer Bezug des
  Satzes ist nicht Teil dieses Programms. **Pflege-Oberfläche:** eine Tabelle
  unter „Einstellungen → Mahnwesen" (anlegen/ändern/löschen je Stichtag, der letzte verbleibende
  Eintrag ist geschützt) hat das einzelne Formularfeld abgelöst; dieselbe Domain-Funktion
  (`upsertBaseRate`/`deleteBaseRate`) steht auch über REST (`GET`/`POST /api/v1/BaseInterestRate`,
  `DELETE /api/v1/BaseInterestRate/{id}`, Scope `admin`) und MCP (`list_base_interest_rates`,
  `set_base_interest_rate`, `delete_base_interest_rate`) zur Verfügung. Ein weiterhin unterstützter
  Altschreibweg auf `DunningSettings.baseInterestRateBp`/`-baseRateValidFrom` (REST
  `PATCH /api/v1/Settings` mit `dunning.baseInterestRateBp`, MCP `update_dunning_settings`, die
  interne Formularroute) wird als Upsert desselben `BaseInterestRate`-Eintrags interpretiert
  (`validFrom = baseRateValidFrom ?? heute`) — eine Quelle der Wahrheit, kein API-Bruch
  (siehe [API.md](docs/API.md)).

---

## 13. DSGVO für Rechnungsdaten + E-Rechnung-Tooling

**Kurzregel:** DSGVO-**Löschpflicht** (Art. 17) und steuer-/handelsrechtliche **Aufbewahrungspflicht** kollidieren. Auflösung: **Art. 17 Abs. 3 lit. b** macht die Aufbewahrungspflicht zur **Löschausnahme** → statt Löschen wird die Verarbeitung **eingeschränkt** („Sperren"/Archivieren) bis zum Fristablauf.

### DSGVO-Anforderungen

| Anforderung | Regel | Norm |
|-------------|-------|------|
| Löschausnahme | Gesetzliche Aufbewahrungspflicht (§ 147 AO, § 257 HGB) **verdrängt** das Recht auf Löschung, solange die Frist läuft | Art. 17 Abs. 3 lit. b DSGVO |
| Statt Löschen → Sperren | **[ungesichert]** Verarbeitung einschränken (Soft-Delete/Archiv-Flag, separate Archivsysteme, eingeschränkte Zugriffsrechte) statt Hard-Delete | Art. 18 Abs. 1 lit. b/c DSGVO (dogmatische Verortung in Literatur uneinheitlich) |
| AVV bei Hosting | Self-Hosting vermeidet **NICHT** automatisch einen AVV. Maßgeblich: ob ein **externer Dienstleister** personenbezogene Daten weisungsgebunden verarbeitet. Hetzner/Plesk/Cloud = AVV nach Art. 28 nötig. **Erst echtes On-Premise ohne Fremd-Dienstleister** entkoppelt | Art. 28 DSGVO; Art. 4 Nr. 8 |
| Drittland | bei US-/Drittland-Subdienstleistern zusätzlich Transfer-Mechanismus | Art. 44 ff. DSGVO |

→ **Datenmodell-Konsequenz:** Jedes `delete` auf rechnungsrelevante Tabellen (Invoice, Lead) muss **Sperren/Archivieren erzwingen**, nicht Hard-Delete — sonst Verstoß gegen Aufbewahrungspflicht.

### Briefpapier-Assets (Logo/Hintergrund)

Logo- und Hintergrunddatei (`BrandingSettings.logoPath`/`backgroundPath`) liegen im selben **Dateispeicher** wie die übrigen Beleg-Anhänge (`src/lib/attachments/storage.ts`) — kein separates, öffentlich erreichbares Verzeichnis. In der Regel enthalten diese Dateien **keine personenbezogenen Daten** (Firmenlogo, Hintergrundgrafik); enthält ein hochgeladenes Bild dennoch personenbezogene Inhalte (z.B. ein Foto als Hintergrund), gelten dieselben Zugriffs-/Löschregeln wie für andere im Dateispeicher abgelegte Anhänge — kein Sonderfall.

### Anfrageprotokoll

**Umsetzung dieser Software:** Das REST-API-Anfrageprotokoll (`ApiRequestLog`,
`src/domain/api-log/`) ist von Beginn an auf Datenminimierung ausgelegt —
standardmäßig **AUS** (`ApiSettings.logRequests`, kein Eintrag ohne bewusstes
Einschalten in `Einstellungen → API`), zwei getrennte Schalter: `logRequests`
protokolliert **Kopfdaten** — Methode, Pfad **inklusive Query-String**,
Status, Dauer, `apiKeyId`, Request-ID sowie **IP-Adresse und User-Agent** des
Aufrufers; `logBodies` schaltet zusätzlich Request-/Response-Bodies dazu —
Response-Bodies NUR bei Fehlerantworten, Status ≥ 400. Bodies werden auf
**2 KB** gekürzt (Bodies über 256 KB werden aus Performance-/DoS-Gründen gar
nicht erst geparst, sondern durch einen Platzhalter ersetzt) und vor dem
Speichern JSON-Schlüssel mit sicherheitsrelevanten Namen (`token`, `secret`,
`password`, `apiKey`, `iban`, `bic`, `authorization`, …) geschwärzt; Query-
Parameter mit demselben Muster **sowie** `email` werden ebenso vor dem
Speichern geschwärzt — auch im „nur Kopfdaten"-Modus, der Schalter `logBodies`
betrifft ausschließlich die Bodies (`src/domain/api-log/redact.ts`). Scheitert
die Schwärzung eines Bodies oder Query-Strings ausnahmsweise (kein valides
JSON, oder ein interner Fehler bei der Verarbeitung), wird NIE auf den
Rohtext zurückgefallen — stattdessen ein Platzhalter (Body) bzw. der Pfad ohne
Query (Query-String) gespeichert. Es entsteht **keine neue Datenkategorie**:
protokollierte Bodies gehören derselben Organisation, die sie selbst über ihren
eigenen API-Schlüssel gesendet bzw. empfangen hat (`orgId`-Scope wie jede
andere Ressource, kein Zugriff auf fremde Organisationen). Aufbewahrung ist
zeit- **und** mengenbegrenzt (Default **7 Tage** / **2000 Zeilen** je
Organisation, in `Einstellungen → API` anpassbar), zusätzlich existiert im UI
ein sofortiger Löschknopf („Protokoll leeren") für das gesamte Protokoll der
eigenen Organisation.

### KI-Assistent über `/api/mcp`

Der Zugang ist **ab Werk aus**, nur der Inhaber schaltet ihn ein und verbindet einen Assistenten. Ab dann gehen die Antworten der aufgerufenen Werkzeuge (Kundendaten, Belege, Umsätze) an den Anbieter des Assistenten, der sie im Auftrag des Betreibers verarbeitet (**Art. 28 DSGVO**, bei Anbietern außerhalb der EU zusätzlich Art. 44 ff.). Der Betreiber braucht dafür einen Vertrag zur Auftragsverarbeitung und einen Eintrag im Verarbeitungsverzeichnis. **[ungesichert]** Ob ein bestimmter Tarif diesen Vertrag enthält, prüft die Software nicht.

Technische Maßnahmen: Umfang je Verbindung (lesen, schreiben, Unwiderrufliches getrennt), kurzlebige Token, nur als Prüfsumme gespeichert, Trennen wirkt sofort. Jeder Aufruf steht mit Werkzeugname, Zeit, IP-Adresse und Ergebnis im Anfrageprotokoll, **auch wenn das Protokoll für die REST-API ausgeschaltet ist**; es gelten dieselben Aufbewahrungsgrenzen, Inhalte stehen nur mit `logBodies` darin.

### VIES-Abfrage der USt-IdNr.

Die USt-IdNr.-Prüfung (§ 8) ist **standardmäßig eingeschaltet** und übermittelt bei jeder Abfrage die USt-IdNr. des Kunden und die eigene USt-IdNr. an die **Europäische Kommission** (VIES-Dienst, ec.europa.eu). Betroffen sind Daten von Unternehmen (bei Einzelunternehmern ggf. personenbezogen). Rechtsgrundlage ist die Erfüllung der steuerlichen Nachweispflicht (Art. 6 Abs. 1 lit. c DSGVO i. V. m. § 6a UStG, § 18e UStG); der Verantwortliche sollte die Abfrage in seinem Verzeichnis der Verarbeitungstätigkeiten aufführen. Es werden keine Beleg-, Namens- oder Anschriftsdaten übermittelt. Das Prüfprotokoll (Antwort inkl. Name/Anschrift laut Dienst) bleibt lokal und unterliegt der Aufbewahrung nach § 147 AO. **Abschaltbar** unter „Einstellungen → Belege": Schalter „USt-IdNr.-Prüfung über VIES freischalten" (aus = keinerlei Verbindung zum Dienst, der Knopf am Kunden ist deaktiviert) und „Beim Festschreiben innergemeinschaftlicher Rechnungen automatisch prüfen". Es fließen keine Daten ohne Auslöser: Abfragen erfolgen nur per Knopf/REST/MCP oder, wenn eingeschaltet (Standard aus), beim Festschreiben einer ig. Lieferung/Leistung.

### Kundenportal — Übermittlungsweg und Datenschutz

**Übermittlungsweg:** Das Kundenportal stellt dem Kunden seine Rechnungen, Gutschriften und Mahnungen (PDF, bei Rechnungen auch die E-Rechnung als XML) zum Abruf bereit. Nach dem Umsatzsteuer-Anwendungserlass in der Fassung des BMF-Schreibens vom 15.10.2025 (Abschnitt 14.1 Abs. 4 Satz 6) können E-Rechnungen u. a. per E-Mail, **per Download über ein Internetportal** oder durch gemeinsamen Zugriff auf einen zentralen Speicherort übermittelt werden; auf welchen Übermittlungsweg sich die Vertragsparteien einigen, ist **zivilrechtlich zwischen ihnen zu klären** (Satz 7). Die Software prüft diese Einigung nicht; der Betreiber stimmt das Portal mit dem Kunden ab. Die abrufbaren Dateien sind die unveränderten Dateien des write-once-Belegarchivs (Stand der ersten Ausgabe, GoBD-Unveränderbarkeit bleibt unberührt). Der Portal-Abruf ersetzt nicht die Aufbewahrung beim Empfänger (§ 14b UStG).

**DSGVO:**

| Grundsatz | Umsetzung | Norm |
|-----------|-----------|------|
| Datenminimierung | Portal und Abrufprotokoll speichern **keine IP-Adresse und keinen User-Agent**; das Protokoll enthält nur Zeitpunkt, Art (Seite/Download) und den abgerufenen Beleg. Die Seite zeigt nur Belegdaten des verknüpften Kunden (keine internen Notizen, Tags, Abo-Titel oder Kennungen) | Art. 5 Abs. 1 lit. c |
| Speicherbegrenzung | Abrufprotokoll append-only, Löschung nach 24 Monaten durch den Aufräumjob; verschlüsseltes Token wird bei Widerruf, Rotation und Ablauf geleert | Art. 5 Abs. 1 lit. e |
| Rechtsgrundlage | Bereitstellung der Belege zur Vertragserfüllung gegenüber dem Kunden | Art. 6 Abs. 1 lit. b |
| Sicherheit der Verarbeitung | 256-Bit-Token, in der Datenbank nur als SHA-256-Hash bzw. verschlüsselt; ein einheitlicher 404 für alle ungültigen Fälle (kein Orakel); Rate-Limits; Sicherheits-Header; Portal-Links nie im Versandprotokoll der Anwendung (Zugriffsprotokolle von Reverse-Proxy und CDN enthalten den Pfad samt Token und IP; dort Protokollierung für `/portal/` und `/api/public/portal/` abschalten, siehe BETRIEB-VORLAGE); Widerruf jederzeit, Kunde archiviert → Link widerrufen | Art. 32 |

Wer den Link kennt, sieht alle Belege des Kunden; die Weitergabe des Links ist Sache des Kunden. Der Betreiber sollte das Portal in seinem Verzeichnis der Verarbeitungstätigkeiten aufführen. Ist das Portal ausgeschaltet (Standard), werden keine Links angelegt und bestehende zeigen nichts an.

**Quellen:** [BMF-Schreiben 15.10.2025 (PDF)](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/2025-10-15-einfuehrung-obligatorische-e-rechnung.pdf) · [Art. 5 / Art. 6 / Art. 32 DSGVO (EUR-Lex)](https://eur-lex.europa.eu/legal-content/DE/TXT/HTML/?uri=CELEX:32016R0679)

### Kunden-IBAN, Lastschriftmandat und Kartenendziffern

- **Rechtsgrundlage und Datensparsamkeit:** Die IBAN des belasteten Kontos, Mandatsreferenz, Unterschriftsdatum und Kontoinhaber werden zur Durchführung des Vertrags verarbeitet (Art. 6 Abs. 1 lit. b DSGVO) und nur für Lastschriftbelege verwendet. Auf Rechnungen mit anderer Zahlungsmethode steht die IBAN weder im Beleg noch im Snapshot. Der Kunde kann das Mandat jederzeit entfernen (Button „Mandat entfernen“ im Kundenformular leert alle vier Mandatsfelder; API: alle Mandatsfelder leeren); bereits festgeschriebene Belege behalten ihren Snapshot (Aufbewahrung nach § 147 AO).
- **Maskierung:** Kunden-IBAN erscheint in PDF, REST, MCP und Kundendetailseite nur maskiert (`DE02 **** 2051`); voll nur im Bearbeitungsformular und im XML (BT-91, Pflicht). Das Anfrageprotokoll redigiert IBAN-, Karten-, Kontoinhaber- und Mandatsfelder; Fehlerprotokolle (`describeError`) enthalten keine Ziffernfolgen oder IBAN-Muster.
- **Kartenendziffern:** Nur die letzten 4 Ziffern werden gespeichert, nie die volle Kartennummer (Begründung: BR-51, BT-87 höchstens 10 Zeichen, sowie die PCI-DSS-Maskierung); Fehlermeldungen geben die Eingabe nicht wieder.

### OSS-/E-Rechnung-Tooling (Node/JS/JVM)

| Tool | Sprache / Lizenz | Funktion | Reifegrad |
|------|------------------|----------|-----------|
| **Mustangproject** | Java / Apache-2.0 | Erzeugen + Einbetten + Validieren (Factur-X/ZUGFeRD, XRechnung CII; UBL lesen); veraPDF integriert | reifstes JVM-Tool; via Subprozess/REST aus Node |
| **horstoeko/zugferd** | PHP / MIT | Lesen/Schreiben ZUGFeRD/XRechnung/Factur-X (CII, nicht UBL); PDF/A-3-Merge | reif; **[ungesichert]** Bus-Faktor (Maintainer sucht Mitwirkende) |
| **node-zugferd** | Node / MIT | ZUGFeRD/Factur-X-XML (CII) erzeugen + PDF/A-3b einbetten | **WIP v0.1.0** — produktiv riskant; keine vollständige EN-16931-Schematron-Validierung |
| **KoSIT-Validator** | Java / Apache-2.0 | offizielle Referenz-Engine (XML-Schema + Schematron); CLI/Library/HTTP-Daemon; braucht `validator-configuration-xrechnung` | **De-facto-Standard** für rechtsverbindliche XRechnung-Validierung |
| **veraPDF** | Open Source | PDF/A-3-Conformance-Prüfung des Container-PDFs | Industrie-Standard |

**Validierungs-Architektur (Pflicht für Verlässlichkeit):** Keine reine Node/JS-Lib führt die vollständige offizielle EN-16931-Schematron-Validierung aus. → **KoSIT-Validator-Jar** (als HTTP-Daemon-Sidecar) als Validierungs-Backend einbinden; für ZUGFeRD **zwei Ebenen**: (1) PDF/A-3 via veraPDF, (2) EN-16931-XML via KoSIT.

> **[ungesichert]** Versions-/Datumsangaben einzelner Tools (z.B. Mustang 2.23.1, ZUGFeRD 2.4.0, XRechnung 3.0.2, node-zugferd v0.1.0) liegen außerhalb des primärquellen-verifizierten Scopes — vor Einsatz gegen das jeweilige Repository abgleichen. Versions-Drift der Validator-Szenarien in CI aktuell halten.

**Quellen:** [Art. 17 / Art. 18 / Art. 28 DSGVO (EUR-Lex)](https://eur-lex.europa.eu/legal-content/DE/TXT/HTML/?uri=CELEX:32016R0679) · [§ 147 AO](https://www.gesetze-im-internet.de/ao_1977/__147.html) · [e-recht24 — Webhoster & Datenschutz/AVV](https://www.e-recht24.de/datenschutz/13053-webhoster-und-datenschutz.html) · [Mustangproject](https://github.com/ZUGFeRD/mustangproject/) · [horstoeko/zugferd](https://github.com/horstoeko/zugferd) · [node-zugferd](https://github.com/jslno/node-zugferd) · [KoSIT-Validator](https://github.com/itplr-kosit/validator)
**Stand:** 2026-06-09

---

## 14. Abschlags- und Schlussrechnungen (§ 14 Abs. 5 UStG)

**Kurzregel:** Anzahlungen (Abschlagsrechnungen) lösen die Steuer bereits bei **Vereinnahmung** aus (nicht erst bei Leistungserbringung); die abschließende **Schlussrechnung über die Gesamtleistung** muss die bereits abgerechneten Anzahlungen **und die darauf entfallende Steuer offen absetzen**, sonst droht ein doppelter Steuerausweis.

### Rechtsgrundlagen

| Norm | Regel |
|------|-------|
| § 13 Abs. 1 Nr. 1 Buchst. a Satz 4 UStG | Wird ein Entgelt (oder Teilentgelt) **vor** Ausführung der Leistung vereinnahmt, entsteht die Steuer dafür bereits mit Ablauf des Voranmeldungszeitraums der Vereinnahmung — unabhängig vom späteren Leistungszeitpunkt der Schlussrechnung. |
| § 14 Abs. 5 Satz 1 UStG | Wird vor Ausführung der Leistung eine Rechnung über die (Teil-)Zahlung erteilt, gilt § 14 Abs. 4 UStG sinngemäß (Abschlagsrechnung ist selbst eine vollwertige Rechnung mit allen Pflichtangaben). |
| § 14 Abs. 5 Satz 2 UStG | In der **Endrechnung über die Gesamtleistung** sind die vor Ausführung der Leistung **vereinnahmten Teilentgelte und die hierauf entfallenden Steuerbeträge abzusetzen**, soweit über sie Rechnungen mit gesondertem Steuerausweis erteilt wurden. |
| Abschn. 14.8 UStAE | Verwaltungsauffassung zu § 14 Abs. 5 UStG: konkretisiert Form/Inhalt der Absetzung in der Endrechnung (Bezeichnung der Anzahlungsrechnungen nach Datum und Betrag) und die Folgen einer fehlerhaften/unterlassenen Absetzung (Gefährdung nach § 14c Abs. 1 UStG bei zu hohem Steuerausweis in der Endrechnung). |

### Umsetzung in dieser Software

- **Drei Rechnungstypen, alle GoBD-Rechnungen** (Entwurf → `finalizeWithinTx` → Storno/Gutschrift wie jede andere Rechnung): `PARTIAL` (Teilrechnung über eine Teilleistung — Leistung ist bereits erbracht, keine Anzahlungsbesteuerung), `DOWNPAYMENT` (Abschlagsrechnung vor Leistungserbringung — löst § 13 Abs. 1 Nr. 1 Buchst. a Satz 4 UStG aus), `FINAL` (Schlussrechnung über die Gesamtleistung mit Absetzung).
- **Abzugs-Snapshot (`FinalInvoiceDeduction`):** beim Festschreiben einer Schlussrechnung werden alle festgeschriebenen, nicht stornierten Abschlagsrechnungen der Quelle geladen, ihre Netto-/Steuerbeträge je Steuersatz in unveränderlichen `FinalInvoiceDeduction`-Zeilen gesichert (`number`/`issueDate` der jeweiligen Abschlagsrechnung — die von Abschn. 14.8 UStAE geforderte Bezeichnung nach Datum und Betrag) und `prepaidCents`/`payableCents` auf der Schlussrechnung gesetzt. Ein zu hoher Abzug (Summe der Abschläge > Gesamtleistung) wird beim Festschreiben mit Fehler abgelehnt statt einen negativen Restbetrag zuzulassen.
- **E-Rechnung (EN 16931 / KoSIT-Empfehlung „Schlussrechnung"):** `DOWNPAYMENT` → `InvoiceTypeCode`/`TypeCode` **386** (UNTDID 1001 „**Prepayment invoice**" — Anzahlungsrechnung; nicht „Partial invoice", das ist Code **326**); `PARTIAL`/`FINAL` bleiben **380**. `PARTIAL` nutzt bewusst 380 statt des an sich passenderen 326 („Partial invoice"): 326 ist im XRechnung-/KoSIT-Umfeld unüblich und wird von Pruef-/Buchhaltungssoftware selten unterstützt, während 380 mit einem erläuternden Freitext (Beschreibung „Teilleistung … zu <Quelle Nr.>") ausreicht, um die Teilrechnung eindeutig zu kennzeichnen. Auf der Schlussrechnung: **BT-113** (Paid amount) = Σ Abschläge **brutto** aus dem Snapshot (nicht die tatsächlich geleisteten Zahlungen — das ist die von der KoSIT-Empfehlung vorgegebene Lesart von „Prepaid amount" bei Abschlagsrechnungen; Zahlungen, die NACH der Festschreibung der Schlussrechnung eingehen, ändern BT-113 nicht mehr, weil die XML zum Festschreibungszeitpunkt erzeugt wird — praktisch unschädlich, aber siehe `src/lib/einvoice/mapper.ts`), **BT-115** (Amount due for payment) = Restbetrag, **BG-3** je Abschlagsrechnung mit BT-25 (Nummer) und BT-26 (Datum), zusätzlich ein **BT-22**-Freitext mit der Abzugsaufstellung (Netto/USt je Abschlag). In UBL (`cac:BillingReference`) ist BG-3 laut XSD mehrfach zulässig — bei zwei oder mehr Abschlägen erscheint dort je einer. In CII (`ram:InvoiceReferencedDocument` in `ApplicableHeaderTradeSettlement`) erlaubt die zugrunde liegende D16B-XSD dieses Element dagegen nur EINMAL (kein `maxOccurs`, Default 1) — ein zweites Vorkommen wäre ein echter Schemafehler (`cvc-complex-type.2.4.a`, seit dem CI-Job `xrechnung-kosit` mit dem echten KoSIT-Validator scharf; vorher nur mit dem lokalen Schematron-Check geprüft, der Schemafehler dieser Art nicht erkennt). Bei genau einem Abschlag ist das unerheblich; bei zwei oder mehr wird in CII nur der ZULETZT ausgestellte Abschlag strukturiert referenziert — die vollständige Aufstellung bleibt über den BT-22-Freitext (`ram:IncludedNote`) inhaltlich vollständig erhalten (siehe `src/lib/einvoice/cii.ts`). **EN 16931 BR-CO-16** (Payable amount = Tax inclusive amount − Paid amount + Rounding amount) ist dadurch automatisch erfüllt, weil `payableCents = grossTotalCents − paidCents + roundingCents` als einzige Formel für alle Rechnungstypen gilt (`src/lib/einvoice/mapper.ts`; Rundungsbetrag BT-114 siehe Punkt 15).
- **PDF-Abschlagsrechnung:** Pflichthinweis „Anzahlung, Steuer wird mit Vereinnahmung geschuldet (§ 13 Abs. 1 Nr. 1 Buchst. a Satz 4 UStG)."
- **PDF-Schlussrechnung:** Summenblock zeigt „Gesamtleistung netto/brutto", je Abzug eine Zeile „abzüglich Abschlagsrechnung … − x,xx € (enthaltene USt y,yy €)", danach fett den Restbetrag — spiegelt Abschn. 14.8 UStAE unmittelbar auf dem Beleg.

### Grenzen dieser Umsetzung

Siehe `docs/LIMITATIONEN.md` — insbesondere: kein Mischen von Teil- und Abschlagsrechnungen auf derselben Quelle, Storno einer Abschlagsrechnung nach bereits festgeschriebener Schlussrechnung erfordert manuelles Nacharbeiten (keine automatische Korrektur der Schlussrechnung), Skonto wirkt nur auf den Restbetrag der Schlussrechnung.

**Quellen:** [§ 13 Abs. 1 Nr. 1 Buchst. a UStG](https://www.gesetze-im-internet.de/ustg_1980/__13.html) · [§ 14 Abs. 5 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html) · [Abschn. 14.8 UStAE (NWB-Datenbank)](https://datenbank.nwb.de/Dokument/378652_14___5/) · [xeinkauf.de — XRechnung FAQ](https://xeinkauf.de/xrechnung/) · [ZUGFeRD-Spezifikation — Schlussrechnung/KoSIT-Empfehlung](https://www.ferd-net.de/zugferd/)
**Stand:** 2026-09-04

---

## 15. UMSETZUNGS-MATRIX — Software-Pflichten

| Anforderung | Konkrete Software-Pflicht (Feld / Validierung / Sperre / Default) | Stand |
|-------------|---------------------------------------------------------------------|--------------|
| § 14 Abs. 4: 10 Pflichtangaben | Felder erzwingen; **Validierung** vor Finalisieren (alle 10 vorhanden, außer reduzierte Sonderfälle) | **Umgesetzt** (`validateMandatoryFields` blockiert das Festschreiben) |
| Fortlaufende, einmalige Rechnungsnummer | **Unique-Constraint** in DB; Nummernkreis-Konfig (pro Jahr/Mandant/Filiale); **keine** erzwungene gap-free Sequenz; Lücken/Stornos protokollieren | **Umgesetzt** (globaler Unique-Index, Nummernkreise; keine erzwungene lückenlose Folge) |
| Rechnungsdatum / Leistungsdatum | Pflichtfelder; Default Leistungsdatum = Kalendermonat erlaubt | **Umgesetzt** (Leistungsdatum folgt im Editor dem Rechnungsdatum, Zeitraum möglich) |
| Leistungszeitraum bei Abos (§ 14 Abs. 4 Satz 1 Nr. 6 und Abs. 5 Satz 1 UStG, § 31 Abs. 4 UStDV, Abschn. 14.5 und 14.8 UStAE) | Abo-Rechnungen tragen den Leistungszeitraum (Beginn bis Ende einschließlich) im Kopf (BG-14, BT-73/BT-74) und je Position (BG-26, BT-134/BT-135, BR-29/BR-30), aber kein einzelnes Leistungsdatum (BT-72); das PDF zeigt „Leistungszeitraum“. Bei Abrechnung im Voraus entsteht die Steuer mit der Vereinnahmung (§ 13 Abs. 1 Nr. 1 Buchst. a Satz 4 UStG); Umrechnungskurs und OSS-Jahr richten sich dann nach dem Rechnungsdatum, nicht nach einem späteren Zeitraumende (§ 16 Abs. 6 UStG). Bestandsabos sind nachträglich abgerechnet, Beginn = voriger Stichtag + 1 Tag | **Umgesetzt** (keine anteilige Abrechnung) |
| Sammelrechnung für Abos (§ 14 Abs. 4 Satz 1 Nr. 6 UStG, § 31 Abs. 4 UStDV) | Leistungszeitraum je Position (BG-26), Gesamtzeitraum im Kopf (BG-14); eine Rechnung, ein ChangeLog-Eintrag; die Herkunft je Position ist kein Beleginhalt | **Umgesetzt** (Kalendermonat als Leistungszeitraum genügt) |
| Steuersatz/-betrag aufgeschlüsselt | nach Steuersätzen gruppieren; Brutto = Netto + Σ Steuer; Rundungs-Validierung | **Umgesetzt** (Gruppierung je Steuersatz/Kategorie, Rechenregeln BR-CO-10/13/14/15/16 geprüft) |
| Kleinbetragsrechnung ≤ 250 € brutto | **Schwellen-Check** (brutto!); reduziertes Template; § 33-Ausschlüsse (§ 3c/§ 6a/§ 13b) **sperren** | **Teilweise:** Erkennung nach Brutto-Schwelle mit Ausschluss von Fernverkauf, ig. Lieferung/Leistung und Reverse Charge; Kennzeichnung in Editor, Belegansicht, REST/MCP (Stand 2026-11); bewusst ohne reduziertes Template, die vollen Angaben bleiben |
| Kleinunternehmer-Modus (§ 19/§ 34a) | **HARTE SPERRE:** kein USt-Betrag/Steuersatz erzeugbar; Pflicht-Hinweis-Text automatisch einfügen; Netto=Brutto-Schwellen 25.000/100.000 € | **Umgesetzt:** Schema `KLEINUNTERNEHMER` sperrt USt-Sätze > 0 und verlangt den Pflichthinweis (im Editor vorbelegt); Umsatzgrenzen werden ausgewertet (siehe nächste Zeile) |
| Schwellen-Monitoring § 19 (100.000 €) | laufende Umsatzsumme tracken; **Warnung/Sofort-Umschaltung** bei Überschreiten (auch unterjährig) | **Teilweise** (Stand 2026-11): vereinnahmter und berechneter Netto-Umsatz, Warnschwelle, Handeintrag für Fremdumsatz, Karte, Benachrichtigung und Hinweis beim Festschreiben; keine automatische Umschaltung des Steuerschemas, Hilfsumsätze und Anlagevermögen nicht erkennbar |
| Reverse Charge (§ 13b) | bei Markierung: USt-Ausweis **sperren**, Pflichthinweis „Steuerschuldnerschaft des Leistungsempfängers" + USt-IdNr. beider erzwingen | **Umgesetzt** (Sperre USt-Satz > 0, Pflichthinweis, USt-IdNr./Kennung des Empfängers geprüft) |
| Differenzbesteuerung (§ 25a) | **HARTE SPERRE** gegen USt-Ausweis; Pflichthinweis „Gebrauchtgegenstände/Sonderregelung"; Brutto-VK als Entgelt; getrennte Margen-Aufzeichnung | **Teilweise:** Sperre gegen USt-Ausweis und Pflichthinweis (drei zulässige Wortlaute) umgesetzt; getrennte Margen-Aufzeichnung nicht |
| § 14a-Hinweise (ig. Lieferung/Leistung) | fallabhängig USt-IdNr. beider + Befreiungs-/RC-Hinweis; **Ausstellfrist (15. Tag des Folgemonats)** anzeigen | **Umgesetzt:** USt-IdNr. beider Parteien, Leistungsdatum und Hinweistext werden erzwungen; die Ausstellfrist (§ 14a Abs. 1 S. 2, Abs. 3 S. 1 UStG) wird im Editor und in der Belegansicht angezeigt und beim Festschreiben nach Fristablauf gemeldet (kein Blocker; Stand 2026-11) |
| USt-IdNr.-Prüfung (VIES/§ 18e) | **qualifizierte** Bestätigungsanfrage; Prüfprotokoll speichern; Re-Check-Intervall | **Teilweise:** VIES-Prüfung mit append-only-Protokoll; kein automatisches Re-Check-Intervall; qualifizierte BZSt-Bestätigung bewusst nicht umgesetzt (§ 16 Nr. 10a) |
| Zusammenfassende Meldung (§ 18a) | ZM-Datensatz erzeugen; Frist 25. d. Folgemonats; Quartals-/Monats-Logik (50.000-€-Schwelle); Berichtigung ≤ 1 Monat | **Teilweise:** Werte je Meldezeitraum und CSV-Datei für den Portal-Import bei eingeschalteter Buchhaltung (§ 32); keine Übermittlung, keine Anzeige nach § 18a Abs. 3 (monatliche Meldung sonstiger Leistungen), keine Dreiecksgeschäfte; Rundung der Beträge ungeprüft |
| E-Rechnung erzeugen (EN 16931) | XRechnung/ZUGFeRD ab Profil **BASIC**; **Profil-Sperre** gegen MINIMUM/BASIC-WL; Pflichtangaben **maschinenlesbar** im XML | **Umgesetzt** (XRechnung UBL und ZUGFeRD/Factur-X CII im Profil EN 16931) |
| E-Rechnung validieren | **KoSIT-Validator** (HTTP-Daemon) + **veraPDF** (PDF/A-3) nachschalten; reine JS-Validierung **nicht** ausreichend | **Umgesetzt** (`npm run validate:erechnung` mit offiziellen Schematron-Regeln, KoSIT-Validator und veraPDF als CI-Gate) |
| E-Rechnung empfangen | Empfangskanal (E-Mail-Postfach + XML-Parser); Pflicht seit 1.1.2025 | **Teilweise** (Stand 2026-11): Annahme per Oberfläche, REST, MCP und optional per Abruf eines eigenen Postfachs (nach Sichtung), unveränderliche Ablage, Lesefassung und Prüfung gegen EN 16931/XRechnung mit dem KoSIT-Validator; Arbeitsablauf (Prüfung, Freigabe, Zahlungsangaben) vorhanden, keine Buchung |
| Hybrid-E-Rechnung | strukturierter XML-Teil **führend**; bei Abweichung XML maßgebend; Bildteil nur bei steuerlich relevanter Abweichung archivieren | **Umgesetzt** (ZUGFeRD-PDF/A-3b mit eingebettetem, führendem CII-XML; PDF, CII und UBL werden im Belegarchiv abgelegt) |
| Leitweg-ID (B2G) | BT-10-Feld; **Mod-97-10-Prüfziffer-Validierung**; vom Auftraggeber übernommen (nicht generiert); im B2B leer | **Umgesetzt**: BT-10 und BT-49 mit Schema `0204`, Prüfziffer |
| Skonto in E-Rechnung | Freitext BT-20 „X % Skonto bei Zahlung bis …" + strukturierte `#SKONTO#TAGE=n#PROZENT=x.xx#`-Zeile je Ziel (bis zu zwei Ziele); **kein** betragsmäßiger Ausweis nötig; spätere Skonto-Zahlung = § 17, **keine** Korrekturrechnung | **Umgesetzt** (BT-20-Freitext plus `#SKONTO#`-Zeile je Ziel, bis zu zwei Ziele; BR-DE-18 fatal; Basis = Zahlbetrag BT-115, `BASISBETRAG` bei Abweichung) |
| Rabatt/Aufschlag in E-Rechnung | `AllowanceCharge` je Position (BG-27/28) und je Steuersatz auf Dokumentebene (BG-20/21, Largest-Remainder-Aufteilung); vorzeichen-invariant für Storno/Gutschrift; BT-107/108-Summenfelder | **Umgesetzt** (BG-27/28 und BG-20/21, BT-107/108) |
| Einzelpreis mit Nachkommastellen, Positionszeitraum | BT-146 mit bis zu 5 Stellen, BT-131 zweistellig (BR-DEC-23), BG-26 je Position; Abo-Verbrauch unveränderlich, Storno ohne Freigabe; Brutto-Abweichung (höchstens 1 Cent je Steuersatz) als Rundungsbetrag BT-114 ausgleichen, Zahlbetrag BT-115 = Bruttozielbetrag (BR-CO-16) | **Umgesetzt** |
| Storno/Korrektur | eindeutiger Bezug zur Ursprungsrechnung (Datum + Nr.); bei E-Rechnung **als E-Rechnung** im Storno-/Korrektur-Rechnungstyp (PDF/Papier **gesperrt**) | **Umgesetzt** (Typcode 381 mit Bezug zur Ursprungsrechnung; das PDF trägt ZUGFeRD-XML) |
| Gutschrift (echte, § 14 Abs. 2 S. 5) | „Gutschrift"-Kennzeichnung über Rechnungstyp; vorherige Vereinbarung; B2B-Inland E-Rechnung; Widerspruchs-Status | **Nicht umgesetzt** (keine Selbstabrechnung durch den Leistungsempfänger; Typcode 389 wird nicht erzeugt) |
| § 14c-Schutz | UI verhindert versehentlichen USt-Ausweis in RC-/§25a-/Kleinunternehmer-Belegen | **Umgesetzt** (Festschreiben blockiert USt-Sätze > 0 bei steuerbefreiten Schemata) |
| Unveränderbarkeit (GoBD) | **Festschreibung/Lock** nach Finalisieren; **Audit-Log/Versionierung** jeder Änderung; **kein** Hard-Edit festgeschriebener Belege | **Umgesetzt** (Festschreibung, Sperren im Programm und in der Datenbank, hash-verkettetes Änderungsprotokoll mit altem und neuem Wert für alle steuerlich erheblichen Daten, lesbar unter Einstellungen → Prüfung, Prüfstände im Belegarchiv) |
| Aufbewahrung 8 Jahre + Ablaufhemmung | strukturiertes XML revisionssicher 8 J.; **kein** Auto-Hard-Delete; offene Festsetzung/Bp verlängert → manueller Freigabe-Schritt vor Löschung | **Teilweise:** write-once-Belegarchiv (PDF/CII/UBL), keine automatische Löschung festgeschriebener Belege; Ablaufhemmung je Jahr mit Begründung vermerkt (Einstellungen → Prüfung → Aufbewahrung) |
| GoBD-Verfahrensdokumentation | Vier Teile nach Rz. 153, historisierte Fassungen über die Aufbewahrungsfrist (Rz. 154), Inhalt entspricht dem gelebten Ablauf | **Umgesetzt** (Fragebogen, Fakten aus dem Programm, unveränderliche Fassungen; siehe § 6). Richtigkeit der eigenen Angaben und Einhaltung liegen beim Betrieb |
| Internes Kontrollsystem | Kontrollen einrichten, ausüben, protokollieren (GoBD Rz. 100 bis 102) | **Umgesetzt** (Kontrollen mit Ergebnis, monatlicher Kontrollbericht in der Hash-Kette, Bestätigung durch den Inhaber; siehe § 6). Wer im Betrieb was prüft, legt die Verfahrensdokumentation fest |
| Datenzugriff der Finanzverwaltung (§ 147 Abs. 6 AO) | Z1 unmittelbarer, Z2 mittelbarer Zugriff, Z3 Datenüberlassung; maschinell auswertbar, mit Strukturbeschreibung | **Umgesetzt** (Rolle „Betriebsprüfung“, Auswertungen, Prüfpaket mit Abstimmung und Prüfsummen; siehe § 20). Ein Einlesetest mit IDEA hat nicht stattgefunden |
| DSGVO Löschung vs. Aufbewahrung | **Soft-Delete/Archiv-Flag** bei rechnungsrelevanten Daten; Hard-Delete blockieren bis Fristablauf; AVV-Hinweis bei Hosting | **Teilweise:** Archiv-Flag am Kunden, Löschschutz festgeschriebener Belege; kein AVV-Hinweis in der Software |
| Kontoauszug und Zahlungseingang (§ 146 Abs. 4, § 147 AO) | Kontoauszug bleibt Buchungsbeleg der Buchhaltung; Zahlungen append-only mit Gegenbuchung; Zahlungseingänge zu Kundenrechnungen nie automatisch gebucht; Gegenkonto-Daten nur soweit nötig | **Umgesetzt** (CAMT.053/.054 per Datei sowie optional per FinTS-Abruf, Zuordnung nur nach Bestätigung, Rücklastschrift per Gegenbuchung, Guard in `src/lib/db.ts`; siehe § 22) |
| Vorsteuerabzug aus Eingangsbelegen (§ 15 UStG) | Abzug nach § 15 Abs. 1 Satz 1 Nr. 1 UStG erst mit ausgeführter Leistung und Rechnung nach §§ 14, 14a (bei Einfuhrumsatzsteuer, ig. Erwerb und § 13b nach Nr. 2 bis 4 ohne Rechnung als Voraussetzung), bei Anzahlungen erst mit Zahlung (Satz 3); Bewirtung 70/30 betrifft nur die Betriebsausgabe (§ 4 Abs. 5 Satz 1 Nr. 2 EStG), die Vorsteuer bleibt voll abziehbar (§ 15 Abs. 1a Satz 2 UStG), nicht abziehbar nur nach § 15 Abs. 1a Satz 1 UStG | **Teilweise:** Vorsteuer wird mit der Belegbuchung gebucht (Rechnungsdatum bzw. Buchungsdatum), nicht erst bei Zahlung (Anzahlungsrechnungen erst nach Zahlung buchen); nicht abziehbare Vorsteuer nur für 19 und 7 %; Teilabzüge sonst per Handbuchung; vom Steuerberater zu bestätigen (siehe § 27) |
| Buchführung / Journal der Vorerfassung (§ 146 Abs. 4 AO, GoBD Rz. 58 ff., 61 ff., 82 ff., 107 ff.; § 13 Abs. 1 Nr. 1, § 20 UStG) | Buchungen nachvollziehbar und unveränderlich, Journalfunktion mit laufender Nummer ohne Lücke, Soll = Haben, Korrektur nur als Gegenbuchung, Ursprung (Beleg) je Buchung, Versteuerungsart je Jahr | **Teilweise:** Ausgangs- und Eingangsseite (Rechnungen, Gutschriften, Stornos, Belege mit Kontierung, Zahlungen mit Skonto, Handbuchungen) als Vorerfassung; Journal append-only mit Guard, Nummer je Geschäftsjahr, Inhalts-Hash im Änderungsprotokoll, Kettenprüfung rechnet nach; Monatssperre mit Übergabe an die Kanzlei, Journal im Prüferexport; Auswertungen und Journal-Exportdatei fehlen; USt-Kennzahlen am Vordruck USt 1 A 2026 geprüft (Kleinunternehmer ohne Kz 48); verbindlich bleibt die Buchführung der Kanzlei (siehe § 27) |
| Bank mit Ausgängen, Regeln und Kasse (§ 146 Abs. 1 und 4, § 147 AO, GoBD Rz. 58 ff., 61 ff.; § 15 UStG) | Kontoauszug als Buchungsbeleg im Archiv, Zuordnung append-only mit Gegenbuchung, Autobuchung ab Werk aus (Obergrenze, nur ohne Belegpflicht), Eigenbeleg ohne Vorsteuer, Kassenbuch täglich mit lückenloser Nummer und ohne negativen Bestand, Kassendifferenz ohne Steuer | **Umgesetzt** (Abschnitte 22 und 28); Eigenbeleg offene Frage (§ 16) |
| Anlagenverzeichnis und AfA (§ 4 Abs. 3 Sätze 3 bis 5, § 6 Abs. 2 und 2a, § 7 Abs. 1 Satz 4 EStG) | Verzeichnis mit Tag und Anschaffungskosten, lineare AfA monatsgenau, Sofortabzug bis 800 Euro, Sammelposten 250 bis 1.000 Euro mit einheitlichem Wahlrecht je Jahr, Abgang zeitanteilig | **Teilweise:** Vorerfassung, AfA genau einmal je Gut und Jahr (Abschnitt 29); keine degressive AfA, kein § 7g, keine Gebäude |
| Unentgeltliche Wertabgabe (§ 13 Abs. 1 Nr. 2 UStG) | Steuer mit Ablauf des Voranmeldungszeitraums der Ausführung, auch bei Ist-Versteuerung | **Umgesetzt** auf Angabe des Anwenders (Abschnitt 30); keine 1-%-Regel |
| EÜR (§ 11 EStG, Anlage EÜR 2026) | Zufluss/Abfluss, wiederkehrende Zahlungen um den Jahreswechsel (10-Tage-Regel), Werte je Zeile | **Teilweise:** Werte je Zeile mit Aufriss und Klärposten, 10-Tage-Regel nur mit Bestätigung, keine Übermittlung (Abschnitt 31) |
| Umsatzsteuer-Voranmeldung (§ 18 UStG, Muster USt 1 A 2026) | Kennzahlen je Zeitraum, Sondervorauszahlung, Fristen | **Teilweise:** Werte, Sondervorauszahlung und Fälligkeiten (Abschnitt 32); keine Übermittlung, Kennzahl 48 nicht ausgewiesen, Rundung und Kennzahlen 45/60 bei Ist-Versteuerung ungeklärt |
| Zahlungsbestätigung per Mail (§ 14 UStG, § 368 BGB, § 257 HGB, § 147 AO) | keine Rechnung und keine Quittung; Wiedergabe im E-Mail-Protokoll, Zahlung unverändert, Protokoll + ChangeLog EMAIL | **Umgesetzt** (Regeln nach Zahlungseingang, § 23) |
| Online-Zahlung (§ 146 Abs. 4, § 147 AO, GoBD Rz. 58 ff., Art. 5/6 DSGVO) | Buchung nur über Zahlungserfassung und Gegenbuchung, Status immer vom Anbieter nachgeladen, Ereignisprotokoll append-only, Link als Snapshot im Archiv, Datenminimierung gegenüber dem Anbieter | **Umgesetzt** (Mollie und Stripe; kein Skonto, Überzahlung nur gemeldet; Datenschutz: an Stripe gehen nur Betrag, Währung, Rechnungsnummer, die interne Vorgangskennung (nicht personenbezogen) und die Rückkehradresse (enthält das Bezahl-Token), Zahlerdaten erhebt Stripe beim Kunden selbst (Art. 5 Abs. 1 lit. c, Art. 6 Abs. 1 lit. b DSGVO); die Rolle von Mollie und Stripe (Auftragsverarbeitung oder eigene Verantwortlichkeit nach deren Bedingungen) zu klären ist **Betreiberpflicht vor dem Livebetrieb**) |
| Bildliche Erfassung (GoBD Rz. 130 ff.) | Foto als ein PDF-Original, write-once mit SHA-256, Metadaten entfernt, Seiten-Hashes im Änderungsprotokoll; Vernichtung des Papiers nur nach Verfahrensdokumentation des Unternehmens | **Umgesetzt** (Abschnitt 26); die Entscheidung über die Vernichtung der Papieroriginale trifft das Unternehmen |
| KI-Auslesen von Belegen (Art. 6, 28, 30, 32 DSGVO) | Standard aus, Datenschutzbestätigung, nur Belegtext/-bild an den freigegebenen Endpunkt, Protokoll ohne Inhalt, Vorschlag nie automatisch übernommen | **Umgesetzt** (Abschnitt 26); Auftragsverarbeitung und Eignung des Dienstes klärt der Betreiber |
| Übermittlung per Kundenportal | Download über ein Internetportal ist ein zulässiger Übermittlungsweg (UStAE 14.1 Abs. 4 S. 6, BMF 15.10.2025); Einigung mit dem Kunden zivilrechtlich; Abrufprotokoll datensparsam | **Umgesetzt** (Portal standardmäßig aus; Dateien aus dem Belegarchiv; Abrufprotokoll ohne IP, 24 Monate; Widerruf/Ablauf; siehe § 13) |
| Mahnwesen Verzug/Zinsen | **Verbraucher-Flag** pro Schuldner steuert: 5/9 Pp, 40-€-Pauschale (nur B2B), Pflicht-30-Tage-Hinweis (B2C); Basiszins halbjahresgenau (1,27 % H1 2026); Zinsen erst ab Verzugseintritt | **Umgesetzt:** Kundentyp Verbraucher steuert 5/9 Pp und 40-€-Pauschale (nur B2B, einmal je Rechnung), Basiszins halbjahresgenau; Zinsen ab frühestem Verzugseintritt (Mahnung nach Fälligkeit oder 30-Tage-Regel; Zugang angenommen: E-Mail +1, Post +3; Zinsen ab dem Tag danach); der Verzugshinweis nach § 286 Abs. 3 BGB ist optional (Standard aus) und wird beim Festschreiben eingefroren (Stand 2026-11) |
| Mahngebühren | erste Mahnung **kostenfrei** (Zahlungserinnerung), Mahnkosten erst ab 2. Mahnung; nur konkrete Porto-/Materialkosten | **Umgesetzt** (Gebühren erst ab Mahnstufe 2, erste Stufe kostenfrei) |
| OSS (B2C EU) | Bestimmungsland-Steuersatz; 10.000-€-EU-Schwelle; Quartals-Erklärung; Rechnungspflicht entfällt bei OSS-Teilnahme | **Umgesetzt** (§ 10): Schwellenrechner, Buchung auf OSS-Konten und Werte der Meldung je Quartal mit Importdatei; keine Übermittlung, keine Umsätze aus anderen EU-Ländern |

---

## 16. Offene rechtliche Fragen — vor Produktivnutzung mit Steuerberater klären

1. **Geschäftsmodell B2B vs. B2C?** Davon hängt ab, ob XRechnung/ZUGFeRD-Erzeugung überhaupt implementiert werden muss (E-Rechnungspflicht nur B2B).
2. **Vorjahresumsatz über/unter 800.000 €?** Bestimmt, ob die Ausstellungspflicht ab 1.1.2027 oder erst 1.1.2028 greift.
3. **Nummernkreis-Logik:** einzelner Kreis oder mehrere (Jahr/Mandant/Filiale)? Beides zulässig — Einmaligkeit muss systemseitig garantiert sein.
4. **EN-16931-Mapping der Sonderhinweise** (Reverse Charge, § 25a, Steuerbefreiung) auf VAT-Category-Codes/BT-120/BT-121 — gegen aktuelle KoSIT/XRechnung-Spezifikation verifizieren. **[ungesichert]**
5. **§ 14c-Endverbraucher-Ausnahme** (EuGH C-378/21, BMF 27.02.2024) im Kleinunternehmer-/§-25a-Kontext — Reichweite einzelfallbezogen absichern. **[ungesichert]**
6. **GoBD-Zertifizierbarkeit** (IDW PS 880 / WP-Testat) gewünscht, oder reicht GoBD-Konformität mit Muster-Verfahrensdokumentation?
7. **Kassen-/Bargeschäft** (§ 146a AO, KassenSichV, TSE-Pflicht, DSFinV-K): Das Kassenbuch (§ 28) ist eine tägliche Aufzeichnung von Hand und kein Kassensystem. Ob der Betrieb ein zertifiziertes System braucht (Barverkäufe an unbekannte Kunden, elektronische Registrierkasse), ist mit dem Steuerberater zu klären; hier nicht recherchiert.
8. **OSS-Registrierungswirksamkeit** und Zusammenspiel mit EU-Kleinunternehmerregelung (§ 19a) — am BZSt/BMF-Primärtext verifizieren. **[ungesichert]**
9. **Länder-B2G-Pflichten** (Stichtage/Schwellen/Leitweg-ID je Bundesland) — vor konkretem B2G-Mandat die Landes-VO prüfen. **[ungesichert]**
10. **KoSIT-Leitweg-ID-Formatspezifikation:** Ist v2.0.2 (28.07.2021) noch geltend, oder gibt es eine 2025/2026-Fassung? Mod-97-10-Eingabestring für eigene Prüffunktion final verifizieren.
10a. **BZSt-Bestätigung (erledigt):** Bewusste Projektentscheidung (mit Steuerberater, 2026-11-13): keine BZSt-Bestätigung zusätzlich zur VIES-Prüfung; eine Anbindung ist nicht vorgesehen. Der Abholfall der Ausfuhrlieferung (§ 6 Abs. 1 Nr. 2 UStG) wird nicht abgebildet — hierzu ist keine Frage mehr offen. Die Brutto-Abweichung bei Brutto-Eingabe gleicht ein Rundungsbetrag (BT-114) aus (Punkt 15).
10b. **Eigenbeleg bei fehlendem Original (offen):** Die Anwendung bucht einen Eigenbeleg für Ausgaben ohne Vorsteuer und als Aufwand brutto. Ob die Finanzverwaltung den Eigenbeleg im Einzelfall als Nachweis der Betriebsausgabe anerkennt (Beweisnotstand) und ob ein Vorsteuerabzug mit nachträglich beschafftem Original möglich bleibt, ist mit dem Steuerberater zu klären.
11. **Ablaufhemmung der 8-Jahres-Frist** im konkreten Fall (§ 147 Abs. 3 S. 5 AO) — pro Datensatz ggf. > 8 Jahre vorhalten.
12. **AVV/Transfer** (Art. 28, Art. 44 ff. DSGVO) für konkrete Hosting-/Backup-/Monitoring-Dienstleister, inkl. Drittlandbezug.
13. **Exakte Fundstellen** der maßgeblichen BMF-Schreiben (15.10.2025 E-Rechnung; 18.03.2025 Kleinunternehmer; 25.10.2013 Gutschrift/§ 14c; GoBD-2.-Änderung 14.07.2025) für rechtsverbindliche Mandanten-/Produkt-Aussagen direkt aus den BMF-PDFs zitieren.
14. **Skonto-Fristdatum im Nachtfall (erledigt):** Fristdatum und XML-Daten rechnen seit dem 13.11.2026 vom Berliner Kalendertag des Rechnungsdatums. Bewusste Projektentscheidung: kein Snapshot-Feld für das Fristdatum — die Ausgabe ist ohnehin durch das write-once-Belegarchiv (§ 20) eingefroren. Für vor der Umstellung nachts festgeschriebene Altbelege siehe § 11 „Fristende“ (Skonto-Erkennung einen Tag länger als im archivierten PDF, zugunsten des Kunden). Archivierte XML nachts (22:00–23:59 UTC) festgeschriebener Altbelege tragen BT-2/BT-72 des UTC-Vortags; Storno/Gutschrift seit dem 13.11.2026 referenzieren BT-26 mit dem Berliner Tag (§ 11 „Fristende“). Vor dem Update einer Bestandsinstallation alle festgeschriebenen Rechnungen mit `issueDate` zwischen 22:00 und 23:59 UTC zählen, nicht nur Belege mit Skonto. Weiterhin offen (Steuerberater): Bestätigung der kürzeren Skonto-Frist (§ 11 „Fristende“, Geldwirkung auf künftige Zahlungen, auch per API/Webshop mit Uhrzeit).
15. **Brutto-Abweichung bei Brutto-Eingabe (entschieden):** Bewusste Projektentscheidung (Betreiber, 2026-12-19): die Abweichung wird als Rundungsbetrag ausgeglichen (EN 16931 BT-114 „Rounding amount", BG-22), sodass der Zahlbetrag (BT-115) dem Bruttozielbetrag entspricht; BT-115 = BT-112 − BT-113 + BT-114 (BR-CO-16). Bei Brutto-Eingabe per REST/MCP (`unitGrossPriceCents`, `lineGrossCents`, `unitGrossPriceEuro`) rechnet die Software je Steuersatz in Netto zurück; Steuer und Gesamtbetrag (BT-112) folgen unverändert aus dem Netto (BR-CO-17), der Gesamtbetrag kann daher um höchstens 1 Cent je Steuersatz vom Zielbetrag abweichen. Beispiel: 1 × 9,99 EUR brutto bei 19 % ergibt netto 8,39 EUR, USt 1,59 EUR, Gesamtbetrag 9,98 EUR, Rundungsbetrag +0,01 EUR, Zahlbetrag 9,99 EUR. Der Rundungsbetrag steht am Beleg (`Invoice.roundingCents`, nur bei einer normalen Rechnung, nie bei Nettoeingabe; Storno und letzte Teilgutschrift tragen ihn auch, wenn sich der Rest einer Rechnung sonst nicht auf den Cent zurücknehmen ließe; freistehende Gutschriften sowie Abschlags-, Teil- und Schlussrechnungen weisen die Abweichung nur aus), im PDF als Zeile „Rundungsbetrag" zwischen Gesamtbetrag und Zahlbetrag, in der E-Rechnung als `cbc:PayableRoundingAmount` (UBL) bzw. `ram:RoundingAmount` (CII), jeweils nur wenn er nicht 0 ist. Zahlungen, offene Posten, Mahnungen, Skonto-Basis und Bezahllink rechnen mit dem Zahlbetrag; ein Storno übernimmt den Rundungsbetrag mit umgekehrtem Vorzeichen, ebenso die Teilgutschrift, die den Gesamtbetrag ausschöpft (sie schließt die Rechnung damit exakt; die Obergrenze der Gutschriften bleibt der Gesamtbetrag BT-112). Speichert die Oberfläche einen solchen Entwurf mit unveränderten Preisen, Mengen und Steuersätzen, bleibt der Rundungsbetrag erhalten; geänderte Positionen heben ihn auf. Der Rundungsbetrag ist kein Entgelt: Umsatzauswertungen und Kleinunternehmergrenze lassen ihn außen vor, die Buchhaltung bucht ihn ohne Umsatzsteuer und ohne Kennzahl auf ein eigenes Konto (Zeile „Rundung“ der DATEV-Kontenzuordnung, sonst 2700 im SKR03 und 4830 im SKR04), die Forderung entspricht dem Zahlbetrag. Angebote und Auftragsbestätigungen weisen die Abweichung nur aus. Die Antwort nennt `grossTargetCents`, `grossDeviationCents` (Gesamtbetrag − Ziel), `grossExact`, `grossByTaxRate`, `roundingCents`, `payableTotalCents` und einen Hinweis. Ist bei sehr großen Mengen (z. B. 1.500 × 0,01 EUR) keine Umrechnung mit höchstens 1 Cent Abweichung je Steuersatz möglich, wird der Aufruf mit `GROSS_DEVIATION_TOO_LARGE` abgelehnt (Netto- oder Milli-Preis verwenden). Im Brutto-Modus ist der Belegrabatt fest 0 (ein Standardrabatt des Kunden greift nicht; PATCH mit Bruttozeilen auf einen Entwurf mit Belegrabatt: `GROSS_DISCOUNT_CONFLICT`). Ein atomarer Aufruf mit `finalize` und einer Zahlung, die nicht dem Zahlbetrag (Bruttozielbetrag) entspricht, wird mit `GROSS_DEVIATION` abgelehnt (`src/domain/document/price-input.ts:326`).
16. **Auswertungen (offen):** (a) Meldezeitpunkt der Kennzahlen 45 und 60 bei Ist-Versteuerung (Anwendung: Rechnungsdatum, gekennzeichnet); (b) Rundung auf volle Euro bei Bemessungsgrundlagen der Voranmeldung und Beträgen der ZM (Anwendung: abschneiden, gekennzeichnet); (c) Zuordnung von Software und Bankgebühren (Zeilen 51 und 61) sowie von § 13b- und Erwerbsteuer (neutral) in der Anlage EÜR; (d) Verteilung von Teilzahlungen auf die Zeilen einer Rechnung (anteilig, kumuliert); (e) Altbestand der Anlagegüter (Restbuchwert, Restmonate), degressive AfA und § 7g; (f) 10-Tage-Regel (Vorschläge und Fälligkeit der Umsatzsteuerzahlung am 10.01.). Die Werte sind Vorerfassungen; verbindlich ist die Buchführung der Kanzlei.

---

## 17. Quellenverzeichnis

### Gesetze (gesetze-im-internet.de / dejure.org)

- § 3a UStG — https://www.gesetze-im-internet.de/ustg_1980/__3a.html
- § 3c UStG — https://www.gesetze-im-internet.de/ustg_1980/__3c.html
- § 4 UStG — https://www.gesetze-im-internet.de/ustg_1980/__4.html
- § 6a UStG — https://www.gesetze-im-internet.de/ustg_1980/__6a.html
- § 13 UStG — https://www.gesetze-im-internet.de/ustg_1980/__13.html
- § 13b UStG — https://www.gesetze-im-internet.de/ustg_1980/__13b.html
- § 14 UStG — https://www.gesetze-im-internet.de/ustg_1980/__14.html
- § 14 UStG (dejure, konsolidiert) — https://dejure.org/gesetze/UStG/14.html
- § 14a UStG — https://www.gesetze-im-internet.de/ustg_1980/__14a.html
- § 14b UStG — https://www.gesetze-im-internet.de/ustg_1980/__14b.html
- § 14c UStG — https://www.gesetze-im-internet.de/ustg_1980/__14c.html
- § 18a UStG — https://www.gesetze-im-internet.de/ustg_1980/__18a.html
- § 18j UStG — https://www.gesetze-im-internet.de/ustg_1980/__18j.html
- § 19 UStG — https://www.gesetze-im-internet.de/ustg_1980/__19.html
- § 19a UStG — https://www.gesetze-im-internet.de/ustg_1980/__19a.html
- § 25a UStG — https://www.gesetze-im-internet.de/ustg_1980/__25a.html
- § 27 UStG — https://www.gesetze-im-internet.de/ustg_1980/__27.html
- § 31 UStDV — https://www.gesetze-im-internet.de/ustdv_1980/__31.html
- § 33 UStDV — https://www.gesetze-im-internet.de/ustdv_1980/__33.html
- § 34 UStDV — https://www.gesetze-im-internet.de/ustdv_1980/__34.html
- § 34a UStDV — https://www.gesetze-im-internet.de/ustdv_1980/__34a.html
- § 146 AO — https://www.gesetze-im-internet.de/ao_1977/__146.html
- § 147 AO — https://www.gesetze-im-internet.de/ao_1977/__147.html
- § 257 HGB — https://www.gesetze-im-internet.de/hgb/__257.html
- § 286 BGB — https://www.gesetze-im-internet.de/bgb/__286.html
- § 288 BGB — https://www.gesetze-im-internet.de/bgb/__288.html
- § 288 BGB (dejure, Abs. 6 Volltext) — https://dejure.org/gesetze/BGB/288.html
- ERechV — https://www.gesetze-im-internet.de/erechv/BJNR355500017.html
- § 4 ERechV — https://www.gesetze-im-internet.de/erechv/__4.html
- § 5 ERechV — https://www.gesetze-im-internet.de/erechv/__5.html
- UStAE 14.5 (NWB-Datenbank) — https://datenbank.nwb.de/Dokument/378652_14___5/
- Art. 97 § 19a EGAO (buzer.de) — https://www.buzer.de/gesetz/1652/al233399-0.htm
- § 14c-Fassungshinweis (buzer.de) — https://www.buzer.de/gesetz/5509/al208617-0.htm

### BMF / Behörden

- BMF-FAQ E-Rechnung — https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html
- BMF-Schreiben 15.10.2025 obligatorische E-Rechnung (HTML) — https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/2025-10-15-einfuehrung-obligatorische-e-rechnung.html
- BMF-Schreiben 15.10.2025 (PDF) — https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/2025-10-15-einfuehrung-obligatorische-e-rechnung.pdf
- BMF-Schreiben 18.03.2025 Kleinunternehmer (PDF) — https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/2025-03-18-sonderregelung-kleinunternehmer.pdf
- BMF GoBD 2. Änderung 14.07.2025 (HTML) — https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Weitere_Steuerthemen/Abgabenordnung/2025-07-14-GoBD-2-aenderung.html
- BMF GoBD 2. Änderung 14.07.2025 (PDF) — https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Weitere_Steuerthemen/Abgabenordnung/2025-07-14-GoBD-2-aenderung.pdf
- AWV, GoBD-Praxisleitfaden 2.2 (Aufbau der Verfahrensdokumentation) — https://awv-net.de/fileadmin/user_upload/Publikationen/34231-w_GoBD_Praxisleitfaden/34231-w_GoBD-Praxisleitfaden_2.2.pdf
- AWV, Muster-Verfahrensdokumentation zur Belegablage — https://www.psp.eu/assets/pdfs/belegablage_v1_20151026.pdf
- BStBK/DStV, Gemeinsame Verfahrensbeschreibung zum ersetzenden Scannen — https://dstv.de/download/gemeinsame-verfahrensbeschreibung
- BZSt — Bestätigung ausländischer USt-IdNr. — https://www.bzst.de/DE/Unternehmen/Identifikationsnummern/Umsatzsteuer-Identifikationsnummer/AuslaendischeUSt-IdNr/auslaendische_ust_idnr_node.html
- BZSt — One-Stop-Shop EU — https://www.bzst.de/DE/Unternehmen/Umsatzsteuer/One-Stop-Shop_EU/one_stop_shop_eu_node.html
- Deutsche Bundesbank — Basiszinssatz 01.01.2026 — https://www.bundesbank.de/de/presse/pressenotizen/bekanntgabe-des-basiszinssatzes-zum-1-januar-2026-basiszinssatz-bleibt-unveraendert-bei-1-27--973974
- BGBl. 2024 I Nr. 323 (BEG IV) — https://www.recht.bund.de/bgbl/1/2024/323/regelungstext.pdf?__blob=publicationFile&v=3

### B2G / Leitweg-ID

- KoSIT Leitweg-ID Formatspezifikation v2.0.2 — https://leitweg-id.de/wp-content/uploads/2021/08/Leitweg-ID-Formatspezifikation-v2-0-2.pdf
- e-rechnung-bund.de — Buyer Reference Aufbau — https://e-rechnung-bund.de/en/faq/how-is-a-buyer-reference-structured/
- e-rechnung-bund.de — Plattform-Konsolidierung 19.09.2025 — https://e-rechnung-bund.de/en/successful-platform-consolidation/
- e-rechnung-bund.de — Peppol — https://e-rechnung-bund.de/en/transmission-methods/peppol/
- leitweg-id.de — BT-10 Buyer Reference — https://leitweg-id.de/en/buyer-reference-bt-10/

### EU-Recht / DSGVO

- DSGVO (EUR-Lex, CELEX:32016R0679) — https://eur-lex.europa.eu/legal-content/DE/TXT/HTML/?uri=CELEX:32016R0679

### Rechtsprechung

- BGH 26.06.2019, VIII ZR 95/18 (Mahngebühren) — https://dejure.org/dienste/vernetzung/rechtsprechung?Gericht=BGH&Datum=26.06.2019&Aktenzeichen=VIII+ZR+95/18
- BAG 25.09.2018, 8 AZR 26/18 (40-€-Pauschale Arbeitsrecht) — https://dejure.org/dienste/vernetzung/rechtsprechung?Gericht=BAG&Datum=25.09.2018&Aktenzeichen=8+AZR+26/18
- EuGH 01.12.2022, C-419/21 (40-€-Pauschale je Forderung) — https://dejure.org/dienste/vernetzung/rechtsprechung?Gericht=EuGH&Datum=01.12.2022&Aktenzeichen=C-419%2F21

### Fachquellen / Sekundärliteratur (zur Einordnung, nicht rechtsverbindlich)

- HK Hamburg — Pflichtangaben Rechnungen — https://www.handelskammer-hamburg.de/recht-steuern/steuerrecht/umsatzsteuer-mehrwertsteuer/umsatzsteuer-mehrwertsteuer-national/umsatzsteuer-pflichtangaben-rechnungen-6680494
- HK Hamburg — Differenzbesteuerung — https://www.handelskammer-hamburg.de/recht-steuern/steuerrecht/umsatzsteuer-mehrwertsteuer/umsatzsteuer-mehrwertsteuer-national/differenzbesteuerung-gebrauchtwarenhandel-6680498
- Haufe — BMF-Schreiben E-Rechnung — https://www.haufe.de/finance/buchfuehrung-kontierung/bmf-schreiben-e-rechnung_186_634646.html
- Haufe — GoBD zeitnahe Aufzeichnungen — https://www.haufe.de/steuern/finanzverwaltung/neufassung-der-gobd-kommentierung/gobd-vollstaendige-und-zeitnahe-aufzeichnungen_164_496516.html
- Haufe — Gutschrift/§ 14c — https://www.haufe.de/finance/buchfuehrung-kontierung/aus-der-praxis-begriff-gutschrift-bei-rechnungen_186_368350.html
- Haufe — fortlaufende Nummerierung Ausnahmen — https://www.haufe.de/finance/buchfuehrung-kontierung/fortlaufende-nummerierung-von-rechnungen-ausnahmen_186_387400.html
- BStBK — GoBD-Praxisleitfaden — https://www.bstbk.de/downloads/bstbk/steuerrecht-und-rechnungslegung/fachinfos/BStBK_GoBD_Ein-Praxisleitfaden-fuer-Unternehmen.pdf
- IHK München — GoBD — https://www.ihk-muenchen.de/ratgeber/steuern/finanzverwaltung/grundsaetze-elektronische-buchfuehrung-gobd/
- IHK Köln — Aufbewahrung Geschäftsunterlagen — https://www.ihk.de/koeln/hauptnavigation/recht-steuern/steuern/aufbewahrung-von-geschaeftsunterlagen-5905058
- Deloitte — BEG IV — https://www.deloitte-tax-news.de/steuern/verfahrensrecht/buerokratieentlastungsgesetz-iv-bundestag-verabschiedet-gesetz.html
- EY — längere Aufbewahrung Banken/Versicherungen — https://www.ey.com/de_de/technical/steuernachrichten/laengere-aufbewahrungsfristen-bei-banken-versicherungen-und-wertpapierinstituten
- e-recht24 — Webhoster & Datenschutz/AVV — https://www.e-recht24.de/datenschutz/13053-webhoster-und-datenschutz.html
- dr-datenschutz — Löschpflicht & Verjährungsfristen — https://www.dr-datenschutz.de/loeschpflicht-und-verjaehrungsfristen/
- LKC — EuGH 40-€-Verzugspauschale — https://lkc.de/eugh-schafft-klarheit-zur-40-euro-verzugspauschale/
- Finanztip — Mahngebühren — https://www.finanztip.de/mahngebuehren/
- xeinkauf.de — XRechnung FAQ (Abschlags-/Schlussrechnung, BT-113/BG-3) — https://xeinkauf.de/xrechnung/
- ZUGFeRD-Spezifikation / KoSIT-Empfehlung „Schlussrechnung" — https://www.ferd-net.de/zugferd/

### Tooling (außerhalb des primärquellen-verifizierten Rechts-Scopes)

- Mustangproject — https://github.com/ZUGFeRD/mustangproject/
- horstoeko/zugferd — https://github.com/horstoeko/zugferd
- node-zugferd — https://github.com/jslno/node-zugferd
- KoSIT-Validator — https://github.com/itplr-kosit/validator
- veraPDF / ZUV — https://github.com/ZUGFeRD/ZUV

---

## 18. REST-API & Webhooks — Audit-Actor, GoBD-Bindung, Datenschutz

### Kein Bypass der GoBD-Regeln
Die REST-API (`/api/v1`) ruft für jede schreibende Aktion exakt dieselbe
Domain-Funktion auf wie UI und MCP-Server (`finalize`, `cancel`, `recordPayment`
u. Ä.) — es gibt keinen zweiten, API-eigenen Schreibpfad. Der GoBD-Guard
(`src/lib/db.ts`, verhindert die direkte Änderung festgeschriebener Belege
außerhalb der zugelassenen Domain-Services) gilt für API-Aufrufe unverändert;
ein Versuch, einen festgeschriebenen Beleg per `PATCH` zu ändern, liefert
`409 CONFLICT` wie in UI/MCP.

### Audit-Actor `api:<Schlüsselname>`
Jede schreibende Aktion über die API läuft mit
`actor = "api:<slugifizierter Schluesselname>"` (`src/domain/api-key/create.ts`,
`slugifyKeyName()` — NFKD-Transliteration, Fallback `"key"`) statt eines
Nutzernamens. Dieser Actor-Wert landet in `ChangeLog` (Hash-Kette, GoBD-relevant)
und `ActivityLog` (Zeitleiste) genauso wie jeder andere Actor-Wert der
Anwendung — die Verfahrensdokumentation kann anhand des Präfixes `api:`
nachvollziehen, ob eine Aktion über die REST-API statt über UI oder MCP erfolgt
ist. Der Schlüsselname selbst (nicht der Klartext-Token, nicht der Hash) ist
Teil des Actor-Strings; wird ein Schlüssel widerrufen, bleiben bereits
geschriebene `ChangeLog`/`ActivityLog`-Einträge mit diesem Actor-Wert
unverändert stehen (Hash-Kette bleibt intakt).

### Webhook-Zustellungen: keine internen Notizen
Die an Webhook-Endpunkte gesendete Nutzlast (`data`-Feld) ist derselbe
Serializer-Schnappschuss wie die entsprechende REST-Ressource — sie enthält wie
jede andere Ausgabe (PDF, XRechnung/ZUGFeRD, E-Mail) **niemals**
`internalNotes` (interne Notizen erscheinen in keinem
Kunden-/externen Kanal). Verifiziert per Test
(`test/integration/webhooks.test.ts`, `finalizeInvoice` mit gesetztem
`internalNotes` → `dataJson` enthält weder den Text noch den Schlüssel).

### Anfrageprotokoll ist kein Audit-/GoBD-Ereignis
**Umsetzung dieser Software:** Das REST-API-Anfrageprotokoll (`ApiRequestLog`,
Datenschutz-Einzelheiten in §13) protokolliert — sofern eingeschaltet — JEDE
authentifizierte `/api/v1/*`-Anfrage zur technischen Fehlersuche, unabhängig
davon, ob sie einen GoBD-relevanten Beleg verändert. Es ist bewusst **keine**
`ChangeLog`-Hash-Kette (bewusste Projektentscheidung, `grep -rn "appendChangeLog"
src/domain/api-log/` bleibt leer): ein Protokolleintrag ersetzt nicht den
`ChangeLog`-Eintrag einer schreibenden Aktion (der weiterhin wie oben
beschrieben mit `actor = "api:<Schluesselname>"` entsteht) und wird beim
„Protokoll leeren" oder durch die Retention gelöscht, ohne die Hash-Kette zu
berühren. Anfragen, die die Authentifizierung nicht bestehen (unbekannter/
ungültiger Bearer-Token, Vor-Auth-Rate-Limit), werden nicht protokolliert — es
gibt keine Organisation, der sie zuzuordnen wären.

### Webhook-Secrets
Endpunkt-Secrets werden AES-GCM-verschlüsselt gespeichert
(`src/lib/crypto/secrets.ts`, dieselbe Verschlüsselung wie SMTP-Passwort und
Angebotslink-Token) und sind nach Anlage/Rotation nicht mehr im Klartext
abrufbar — ein Datenbankzugriff allein genügt nicht, um gültige Signaturen zu
fälschen. Ein Wechsel von `AUTH_SECRET` macht bestehende Webhook-Secrets
unlesbar (analog SMTP-Passwort, siehe `docs/LIMITATIONEN.md`) — betroffene
Endpunkte müssen ihr Secret neu rotieren.

### API-Schlüssel
Nur der SHA-256-Hash eines API-Schlüssels wird gespeichert (`ApiKey.keyHash`),
niemals der Klartext-Token — ein Datenbank-Dump allein erlaubt keine
Wiederherstellung gültiger Bearer-Token. Widerruf ist unveränderlich
(`revokedAt`, kein Zurücksetzen). Anlegen, Ändern der Rechte und Widerruf stehen im Änderungsprotokoll (`API_KEY`) mit Name, Rechten und Ablaufdatum, nie mit Schlüssel oder Hash.

---

## 19. AGPL-3.0 — Lizenzpflichten dieser Software (§13 AGPL-3.0)

### § 13 AGPL-3.0 — Remote Network Interaction
Diese Software ist unter der **GNU Affero General Public License v3.0**
lizenziert (`LICENSE`, siehe auch `docs/ARCHITEKTUR.md` Abschnitt 4). Deren
**§ 13 "Remote Network Interaction; Use with the GNU General Public
License"** verpflichtet jeden, der eine modifizierte Version dieser Software
per Netzwerk betreibt (z. B. als gehostete SaaS), jedem darüber
interagierenden Nutzer eine Möglichkeit zu bieten, den zugehörigen
(modifizierten) Quellcode kostenlos über einen Netzwerkserver zu beziehen —
üblicherweise ein sichtbarer Link im Produkt selbst. Genau das ist der Hebel,
mit dem AGPL-3.0 die „SaaS-Lücke" der GPL schließt (siehe Abschnitt 4).

### Umsetzung dieser Software
- **Produktname überschreibbar**: Der angezeigte Instanzname (`appName`) und
  das Kürzel (`appShortName`), sichtbar in Seitenleiste, Kopfzeile und
  Browser-Tab, sind unter `Einstellungen → Marke` je Organisation
  überschreibbar (White-Label — `src/domain/settings/brand.ts`,
  `BrandingSettings.appName`/`.appShortName`). Ohne eigenen Eintrag gilt die
  Produktvorgabe „OpenInvoice Germany" (Kürzel „OI",
  `src/lib/brand-defaults.ts`).
- **Herkunftsangabe + Quellcode-Link bleiben fest**: Unabhängig vom
  eingestellten `appName` zeigt die Fußzeile beider App-Hüllen
  (`AppShell`/`SlimShell`, `src/components/shell/`) zusätzlich **immer** die
  Zeile „*<Instanzname> · powered by OpenInvoice Germany · AGPL-3.0 ·
  Quellcode*" mit einem funktionierenden Link auf den Quellcode. Diese Zeile
  ist **nicht** Teil von `BrandingSettings`/`Brand` und daher über keine
  Einstellung, kein API-Feld und kein MCP-Tool abschaltbar — sie ist in
  beiden Hüllen fest verdrahtet (Testfall:
  `test/integration/brand-shell.test.tsx`, „die AGPL-Herkunftszeile bleibt
  auch bei gesetztem appName sichtbar"). Ein White-Label-Produktname macht
  die Software also **nicht** anonym — die Herkunft und der Lizenztext
  bleiben für jeden Nutzer sichtbar.
- **Quelle konfigurierbar über `SOURCE_URL`**: Der Quellcode-Link zeigt per
  Vorgabe auf das öffentliche Projekt-Repository
  (`https://github.com/c-sakel/open-invoice-germany`).
  Wer diese Software **modifiziert** und per Netzwerk betreibt, muss nach
  § 13 AGPL-3.0 den **eigenen, modifizierten** Quellcode anbieten — dafür ist
  die Umgebungsvariable `SOURCE_URL` (`.env`, siehe `.env.example`) gedacht:
  sie muss auf das öffentlich erreichbare Repository mit dem tatsächlich
  laufenden Stand zeigen, nicht auf ein unverändertes Original,
  sobald eigene Änderungen live sind.

---

## 20. GoBD-Betrieb: Gegenbuchung, Belegarchiv, Kettenprüfung, Prüfer-Export

### Gegenbuchung statt Löschen (GoBD Rz. 58, 64, 107 ff.)
- Zahlungen werden nie gelöscht oder überschrieben; der Datenbank-Guard (`src/lib/db.ts`) sperrt Ändern und Löschen von `Payment` technisch. Eine falsch erfasste Zahlung wird per **Gegenbuchung** korrigiert: eine neue, negative Zahlungszeile (`kind = REVERSAL`, `reversesPaymentId`) mit Pflichtbegründung (3–500 Zeichen). Die Originalzeile bleibt unverändert; in der Oberfläche erscheint sie durchgestrichen, die Gegenbuchung mit Grund und Zeitpunkt.
- Teil-Gegenbuchungen sind möglich; ohne Betragsangabe wird der noch nicht gegengebuchte Rest zurückgebucht. Rechnungsstatus und `paidAmountCents` ziehen atomar nach (PAID → PARTIALLY_PAID bzw. FINALIZED oder SENT). Jede Gegenbuchung steht in der Hash-Kette des Änderungsprotokolls, löst den Webhook `payment.reversed` aus und läuft über den Domain-Service `reversePayment` (UI, REST, MCP identisch).

### Belegarchiv, write-once (GoBD Rz. 58, 107 ff.; § 147 Abs. 2 AO)
- Beim ersten Ausgang einer festgeschriebenen Rechnung (PDF-Abruf, E-Mail, API, Export) wird der **Stand der ersten Ausgabe** eingefroren: PDF, CII- und UBL-XML mit SHA-256, Quelle und Zeitpunkt (`ArchivedDocument`). Spätere Abrufe liefern immer diese archivierten Bytes (identische Bytes bei jedem Download). Layout-, Briefpapier- und Betreffänderungen wirken auf archivierte Belege nicht mehr.
- Die Dateien liegen write-once (kein Überschreiben) unter `ARCHIVE_DIR`; der Hash steht zusätzlich in der Hash-Kette des Änderungsprotokolls. Vor jeder Auslieferung wird der Hash geprüft; ein fehlender oder veränderter Beleg bricht die Ausgabe ab (kein stilles Neu-Rendern). Das gilt auch, wenn die Archivzeilen an der Anwendung vorbei gelöscht wurden: trägt die Kette bereits ein `ARCHIVE` für den Beleg, wird nicht neu archiviert, sondern `ARCHIVE_TAMPERED` gemeldet; ein nur teilweise vorhandener Archivsatz ebenso.
- Mahn-PDFs werden ebenso write-once archiviert; der Hash steht an der Mahnung und als ChangeLog-Eintrag `DUNNING/ARCHIVE` (mit Quelle `BACKFILL` für Mahnungen von vor der Archiv-Einführung).
- Altbelege ohne Archiv werden vom Scheduler nachträglich archiviert (Quelle `BACKFILL`): sie zeigen den **Stand der Nacharchivierung**, nicht der ersten Ausgabe. Es wird keine EN-16931-Prüfung vor dem Einfrieren erzwungen: archiviert wird, was ausgegeben wurde (KoSIT in der CI sichert den Generator).
- **Pflicht-Alarme:** `ARCHIVE_TAMPERED`, `ARCHIVE_FAILED`, `CHAIN_BROKEN`, `DB_GUARDS_MISSING` (die Sperren der Datenbank ließen sich nicht vollständig einrichten), `FX_FETCH_FAILED`, `RECURRING_NOT_SENT` (Abo-Rechnung nicht versendet) und `SCHEDULER_FAILED` (Hintergrundaufgabe fehlgeschlagen) sind immer aktiv und lassen sich in den Benachrichtigungs-Einstellungen nicht abschalten. `ARCHIVE_FAILED` meldet der Archiv-Nachlauf erst, wenn ein Beleg mehr als 60 Minuten nach dem Festschreiben noch nicht archiviert ist; ein einzelner Fehler beim Ausgeben oder im ersten Nachlauf heilt sich in der Regel selbst und wird nur protokolliert. Alle Belegschreibvorgänge (Festschreiben, Stornieren, Zahlung und Gegenbuchung, Teilgutschrift, Umwandlung, Mahnung, Entwurf, Teil-, Abschlags- und Schlussrechnung, E-Mail-Protokoll) wiederholen sich bei einem Kettenkonflikt im Änderungsprotokoll bis zu achtmal mit kurzer, wachsender Wartezeit (vollständiger Rollback, keine Nummernlücke, keine Doppelwirkung); ist der Beleg zwischenzeitlich von einem parallelen Aufruf festgeschrieben bzw. storniert worden, wird dessen Ergebnis geliefert. Der Archiv-Nachlauf überspringt dauerhaft defekte Belege, damit neuere nicht blockiert werden.

### Kettenprüfung mit Anker
- Der Scheduler prüft wöchentlich je Organisation die Hash-Kette des Änderungsprotokolls lückenlos und legt das Ergebnis samt **Anker** (letzter geprüfter Hash und Anzahl) als `ChainVerification` ab. Beim nächsten Lauf muss der Anker unverändert in der Kette liegen; so fällt auch ein Abschneiden am Ende auf. Manuell: Einstellungen → Prüfung → „Jetzt prüfen“, `POST /api/v1/AuditChain/verify`, MCP `verify_audit_chain`. Bei Bruch: Alarm `CHAIN_BROKEN`.
- Die Prüfung umfasst das **Journal** (§ 27): Je Buchung muss genau ein Protokolleintrag mit gleichem Inhalts-Hash bestehen, der Inhalt wird neu berechnet, Soll muss Haben entsprechen, jede Buchung hat mindestens zwei Zeilen, die Nummern je Geschäftsjahr sind lückenlos, und Gegenbuchungen spiegeln ihr Original. Ein Protokolleintrag ohne Buchung gilt ebenfalls als Bruch (Ergebnis `JOURNAL_MISMATCH`).
- **Prüfstand außerhalb der Datenbank:** Jede gültige Prüfung legt Anzahl und Hash des letzten Eintrags mit Zeitpunkt und Programmversion einmalig im Belegarchiv ab (`kettenanker/<Firma>/<Jahr>/`). Die nächste Prüfung vergleicht gegen alle diese Dateien. Wird die Datenbank gegen einen anderen Stand getauscht, fällt das auf, auch wenn sie in sich stimmig ist: `DATABASE_OLDER` (weniger Einträge als im Prüfstand, vermutlich eine zurückgespielte Sicherung) oder `ANCHOR_MISMATCH` (anderer Inhalt). Liegen Prüfstände von Firmen im Archiv, die es in der Datenbank nicht gibt, kommt ebenfalls eine Meldung.
- **Rücksicherung:** Der Inhaber bestätigt eine gewollte Rücksicherung mit einer Begründung. Sie steht danach im Änderungsprotokoll (`RESTORE_CONFIRMED`) und als eigene Datei im Belegarchiv. Ein verändertes Protokoll lässt sich nicht bestätigen.
- **Feste Sortierung:** Die Hashes hängen nicht von der Spracheinstellung des Servers ab; früher gespeicherte Hashes bleiben gültig.
- Grenze: Wer Datenbank **und** Belegarchiv beschreiben kann, kann beides gemeinsam austauschen. Eine Kopie des Archivs an einem anderen Ort mit Löschschutz (siehe docs/BETRIEB-VORLAGE.md) schließt diese Lücke organisatorisch.

### Regelmäßige Archivprüfung
- Der Scheduler prüft jede Woche jede archivierte Datei gegen ihre gespeicherte Prüfsumme: Rechnungen, Mahnungen, Eingangsbelege, Einnahmen, Kontoauszüge und DATEV-Übergaben. Das läuft in kleinen Abschnitten. Das Ergebnis steht unveränderlich in `ArchiveCheckRun`; jede fehlende, veränderte oder nicht lesbare Datei löst `ARCHIVE_TAMPERED` aus. Ist das Archiv als Ganzes nicht erreichbar, kommt eine einzige Meldung und die Prüfung läuft später weiter.

### Datenzugriff der Finanzverwaltung: Z1, Z2, Z3 (§ 147 Abs. 6 AO, GoBD Rz. 158 ff.)
- **Datenüberlassung (Z3):** `Einstellungen → Prüfung → Daten für die Prüfung` erstellt das Prüfpaket als Hintergrundlauf mit Fortschritt; dasselbe Paket liefern `GET /api/v1/AuditExport?from=&to=` und MCP `create_audit_export` direkt in der Antwort. Zeitraum höchstens 3 Jahre, 20.000 Belege, 4 GiB. Die Datei liegt 14 Tage bereit; danach bleibt der Eintrag mit Zeitraum und SHA-256 als Nachweis.
- **Inhalt:** Rechnungen mit Positionen, Zahlungen und Mahnungen, Angebote und Aufträge, Lieferscheine, Eingangsbelege, andere Einnahmen, Onlineshop-Bestellungen und Erstattungen, Online-Zahlungen, Bank, Kasse, Überweisungen, Projekte und Zeiten, Fahrten und Reisen, Lager, Anlagen, Steuermeldungen, OSS-Entscheidungen und -Meldungen, Journal, Summen und Salden, Kontenblätter, DATEV-Übergaben, Versandprotokoll, USt-IdNr.-Prüfungen, Stammdaten, Nummernkreise, Steuerschlüssel mit Erklärung, Kostenstellen, Wechselkurse, Benutzer und Rechte, Änderungsprotokoll und Kettenprüfungen. Dazu die Originale: Belege (PDF/XML), Eingangsbelege, Kontoauszüge, Anhänge, Mahnungen, Zahlungsdateien und die freigegebenen Fassungen der Verfahrensdokumentation.
- **Vollständigkeit:** `src/domain/audit/export-coverage.ts` stuft jede Tabelle der Datenbank ein: im Paket (mit Datei) oder nicht steuerlich erheblich (mit Grund). Ein Test schlägt fehl, wenn eine neue Tabelle ohne Einstufung dazukommt.
- **Auswertbar:** `index.xml` nach dem Beschreibungsstandard beschreibt Typen, Dezimal- und Datumsformat, Primär- und Fremdschlüssel. Das Journal trägt Belegnummer des Ursprungsbelegs, Gegenkonto, Steuersatz und Steuerbetrag, Periode, Währung und Kurs, Erfassungs- und Festschreibungszeitpunkt (Rz. 94).
- **Nachweis:** `abstimmung.csv` stellt Rechnungen, Zahlungen und Steuer dem Journal gegenüber und nennt Abweichungen einzeln; `kontrollsummen.csv` und `pruefsummen.csv` enthalten Zeilenzahl, Summen und SHA-256 je Datei. Jede Überlassung steht mit Person, Zeitraum und SHA-256 im verketteten Änderungsprotokoll (`AUDIT_EXPORT/EXPORT`).
- **Nicht enthalten:** interne Notizen (auch im Änderungsprotokoll ersetzt und gekennzeichnet), Passwörter, Schlüssel und andere Zugangsdaten (Rz. 172). Die Bemerkung zu einem Kassensturz ist Teil des Zählprotokolls und steht in `kassenzaehlungen.csv`.
- **Unmittelbarer Zugriff (Z1):** Die Rolle „Betriebsprüfung“ sieht nur, was in `src/lib/auth/auditor.ts` steht, und ist auf die Jahre der Prüfung und ein Ablaufdatum begrenzt. Der Proxy sperrt jede schreibende Aktion und Route und jeden Beleg außerhalb der Jahre; Listen und Auswertungen werden auf die Jahre umgeleitet. Jede Anmeldung steht im verketteten Änderungsprotokoll, jede geöffnete Seite und Datei im Verlauf des Kontos. Der Zugang ist für den Arbeitsplatz im Betrieb gedacht, ein Fernzugriff der Behörde ist nicht vorgesehen (Rz. 165).
- **Mittelbarer Zugriff (Z2):** über die Auswertungen und CSV-Listen durch den Inhaber oder das Steuerbüro.
- `GET /api/v1/AuditExport` und MCP lehnen mit 409 ab, wenn im Zeitraum mehr als 200 Belege noch nicht archiviert sind; der Hintergrundlauf archiviert sie selbst. `belege/<nr>.xml` ist immer die UBL-Fassung; bei ZUGFeRD steckt das CII im PDF.
- Der Export läuft bei Kettenbruch weiter; `kettenpruefung.txt` weist dann UNTERBROCHEN aus (Prüfer erhält die Daten, der Bruch wird offengelegt).
- **CSV unverändert:** Zellen werden nicht gegen Formel-Injektion präfixiert, damit die Daten unverändert bleiben (GoBD). Der Export darf deshalb nicht in einer Tabellenkalkulation mit Formelauswertung geöffnet werden; `LIESMICH.txt` weist darauf hin. Prüfsoftware (IDEA) wertet keine Formeln aus.
- **Offen (vor Betriebsprüfung):** Die amtliche GDPdU-DTD (Version 01.09.2004) ist mitgeliefert; `index.xml` ist dagegen valide (xmllint-Test). Ein Einlesetest mit der Prüfsoftware der Finanzverwaltung (IDEA) hat nicht stattgefunden. Vor einer Betriebsprüfung `index.xml` vom Steuerberater abnehmen lassen.

### Betrieb (Sicherung, Health)
- Sicherung per Vorlage `scripts/ops/backup.sh` (verschlüsselt): Datenbank-Dump, Beleganhänge, Belegarchiv **und** `.env`; Restore-Test `scripts/ops/restore-test.sh`. Siehe [docs/BETRIEB-VORLAGE.md](docs/BETRIEB-VORLAGE.md). **Offsite-Ziel und Verwahrung der Passphrase legt der Betreiber noch fest.** Ohne Ziel liegt die Sicherung nur lokal.
- `GET /api/health` ist öffentlich, ohne Rate-Limit, und liefert nur `ok`/`error`; das Datenbank-Ergebnis wird serverseitig 5 s zwischengespeichert (Datenbank höchstens alle 5 s gefragt, der Docker-Healthcheck kann nicht ausgesperrt werden). Details nur über `GET /api/v1/System/health` (Scope `admin`).
- Fälligkeit/„überfällig“ gilt nur für offene Belege, nie für Entwürfe.

## 21. Postversand: Versandprotokoll, Datenweitergabe an Dienstleister

**Umsetzung dieser Software:**

- **Kein Belegeingriff.** Gesendet wird ausschließlich das Archiv-PDF des Belegs (§ 20). Die Archivdatei wird beim Lesen gegen den gespeicherten Hash geprüft (Abweichung: nichts wird übertragen, Alarm `ARCHIVE_TAMPERED`); `PostalJob.pdfSha256` ist der SHA-256 der gesendeten Bytes. Rechnungsstatus, Beträge und Archiv bleiben unverändert; der Versand ändert die Rechnung nicht. Ein echter Live-Postauftrag zählt bei der Zahlungsgegenbuchung als „ausgegeben“ (wie ein versendeter E-Mail-Beleg).
- **Versandprotokoll als Nachweis (GoBD).** `PostalJob` wird nie gelöscht; nach dem Anlegen sind nur Status-, Preis-, Tracking- und Zeitfelder änderbar. `PostalJobEvent` ist append-only (Guard in `src/lib/db.ts`). Zusätzlich schreibt jede Übertragung (auch im Testmodus), jeder Storno, jeder Fehlschlag (auch ein nie übertragener Abbruch), jeder unklare Ausgang und jeder manuelle Abschluss einen ChangeLog-Eintrag der Hash-Kette (`entity` `POSTAL`). Einen ActivityLog-Eintrag am Beleg (Komfort-Verlauf, kein Nachweis; die Zeitleiste zeigt „Per Post versendet“) gibt es nur bei einer Live-Übertragung sowie bei endgültigem Fehlschlag, Storno und manuellem Abschluss, nicht bei Testmodus-Übertragungen und nicht bei unklarem Ausgang oder nie übertragenen Abbrüchen; dort bleibt das Ereignis im Versandprotokoll (`PostalJobEvent`). Der protokollierte Request enthält weder die Zugangsdaten noch die Datei (nur Länge, MD5 und SHA-256).
- **Trockenlauf** protokolliert den Auftrag mit Archiv-Hash, ohne etwas zu übertragen (Modus `DRY_RUN`).
- **Zugangsdaten** liegen nur verschlüsselt in der Datenbank; sie erscheinen in keinem Protokoll, keiner Meldung, keinem Webhook und keiner Fehlermeldung (Anbietertexte werden geschwärzt und gekürzt).
- **Einschreiben-Arten** („Einschreiben Einwurf“ `r1`, „Einschreiben“ `r2`) stammen aus der API-Dokumentation des Briefdienstes (Stand Juli 2026, S. 7/8) und sind nur bei Anschrift in Deutschland zulässig. Ob ein Einschreiben die Zustellung im Streitfall nachweist, ist eine Frage des Einzelfalls und nicht Gegenstand der Software.
- **Datenweitergabe an einen Dienstleister (DSGVO).** Bei Testmodus und Live werden Anschrift und Inhalt des Belegs (Rechnungs- oder Mahnungs-PDF) an den Briefdienst übertragen, der sie als **Auftragsverarbeiter** druckt und zustellt. Dafür ist ein **Auftragsverarbeitungsvertrag nach Art. 28 DSGVO** mit dem Anbieter nötig; er ist nicht Teil der Software und vom Betreiber vor Aktivierung abzuschließen. Die Aktivierung verlangt eine ausdrückliche Bestätigung in den Einstellungen, jeder Versand zusätzlich eine Bestätigung je Beleg bzw. je Sammelversand (Ausnahme: Mahnautomatik mit zweitem Schalter). Ab Werk ist der Postversand aus und überträgt nichts. Ob der Anbieter in einem Drittland verarbeitet, ist vom Betreiber zu prüfen (Art. 44 ff. DSGVO).
- **Interne Notizen** gelangen nicht in das gesendete PDF (das Archiv-PDF enthält sie nie).
- **Offen:** Rechtliche Bewertung des Postwegs als Zustellnachweis (z. B. für Mahnungen mit Fristwirkung) gehört mit dem Steuerberater/Anwalt geklärt.

---

## 22. Bankabgleich: Zahlungseingänge zuordnen, Rückbuchungen, Datenschutz

**Umsetzung dieser Software:**

- **Kontoauszüge sind Buchungsbelege.** Ohne eingeschaltete Buchhaltung liest die App CAMT.053/.054 nur, um Zahlungseingänge Rechnungen zuzuordnen; sie bewahrt die Datei nicht auf, und der Betreiber archiviert den Kontoauszug weiter in seiner Buchhaltung bzw. bei der Bank (§ 147 Abs. 1 Nr. 4 AO, § 257 HGB). Bei **eingeschalteter Buchhaltung** legt die App jede importierte Datei unverändert und write-once im Belegarchiv ab (SHA-256 im Dateinamen, Ablage vor dem Schreiben der Umsätze, Fehler beim Ablegen bricht den Import ab); die Archivkopie dient als Buchungsbeleg der gebuchten Umsätze. Der Kontoauszug der Bank bleibt maßgeblich.
- **Belastungen, Salden und Zuordnung (nur bei eingeschalteter Buchhaltung).** Belastungen, Rückgaben eigener Überweisungen und die Salden des Auszugs werden übernommen. Ein Umsatz wird in Zeilen einer Eingangsrechnung (Zahlung, mit Skonto oder bereits bezahlt), einer Buchungskategorie, dem Privatkonto, der Steuer, einer Umbuchung zwischen eigenen Konten (beide Seiten gegen ein Geldtransit-Konto, gepaart) oder dem Kassenbuch zugeordnet. Die Zuordnung ist append-only (`BankAssignment`), die Rücknahme eine Gegenbuchung mit Begründung; die Journalbuchung läuft über den Journal-Dienst. Ein Beleg zur Buchung ist keine Voraussetzung, aber Pflichtangabe der Kategorien mit Belegpflicht (Hinweis „Belege fehlen“, keine Sperre; Belegfunktion GoBD Rz. 61 ff.).
- **Saldo-Abgleich.** Der Auszugssaldo wird je Geldkonto mit dem Journalsaldo verglichen (Nachprüfbarkeit durch einen sachverständigen Dritten, § 145 Abs. 1 AO; vollständig und richtig, § 146 Abs. 1 Satz 1 AO); eine Differenz ist ein Hinweis, die Anwendung gleicht nichts selbst aus.
- **Bankregeln und Autobuchung.** Regeln schlagen vor; die Autobuchung ist ab Werk aus, je Regel mit ausdrücklicher Bestätigung und Obergrenze (höchstens 500 EUR je Umsatz) einzuschalten, nur für Ausgaben in Kategorien ohne Belegpflicht und nur für Umsätze nach dem Einschalten. Jede Entscheidung steht im Trefferprotokoll (`BankRuleHit`, unveränderlich) und im Änderungsprotokoll. Die Entscheidung je Umsatz ist endgültig: ein einmal automatisch erfasster Umsatz wird nie wieder automatisch gebucht. Ein manueller Eingriff bleibt jederzeit möglich (Rücknahme per Gegenbuchung).
- **Eigenbeleg (Ersatzbeleg).** Für eine Ausgabe ohne Originalbeleg erzeugt die Anwendung ein PDF mit Datum, Betrag, Empfänger, Begründung und Kategorie und legt es write-once im Belegarchiv ab. Ein Eigenbeleg ist **keine Rechnung im Sinne der §§ 14, 14a UStG**; ein Vorsteuerabzug entsteht daraus nicht (§ 15 Abs. 1 Satz 1 Nr. 1 UStG), der Betrag wird brutto als Aufwand gebucht. Eigenbelege gibt es nur für Ausgaben. Ob ein Eigenbeleg für die Betriebsausgabe im Einzelfall genügt, ist mit dem Steuerberater zu klären (siehe § 16).
- **Nachlese.** Belastungen aus Dateien, die vor dem Einschalten importiert wurden, trägt eine Nachlese aus derselben Datei nach (nur fehlende Fingerabdrücke, Ergebnis je Datei protokolliert).
- **Zahlungen append-only mit Gegenbuchung** (§ 146 Abs. 4 AO, GoBD Rz. 58, 64): Gebucht wird nur über die Zahlungsdienste (`recordPaymentWithinTx`, `reversePaymentWithinTx`), nie direkt. Zuordnungen (`BankMatch`) und Importe (`BankStatementImport`) sind append-only, Bankumsätze (`BankTransaction`) werden nie gelöscht und ändern nur Status und Zuordnungsstand. Eine Zuordnung wird per Gegenbuchung zurückgenommen, nicht gelöscht.
- **Keine automatische Buchung von Zahlungseingängen.** Jede Zuordnung zu einer Kundenrechnung bestätigt der Betreiber; die Autobuchung der Bankregeln (§ 22) ist ab Werk aus, gilt nur je Regel mit Obergrenze und nie für Kategorien mit Belegpflicht. Ein Überschuss über den offenen Rechnungsbetrag wird nie als Zahlung gebucht.
- **Rückbuchungen und Rücklastschriften:** Der Zahlungseingang bleibt der Rechnung zugeordnet. Eine Rücklastschrift wird nach Bestätigung durch Gegenbuchung der gewählten Zahlung gebucht und hebt den Eingang auf; die Rechnung wird wieder offen. Rückgabegebühren der Bank werden nicht gebucht. Rückbuchungen zu eigenen Überweisungen werden nur als erledigt markiert. Storniert der Betreiber eine Bankzahlung manuell, führt die App den Zuordnungsbetrag des Bankumsatzes mit.
- **Skonto** (§ 17 UStG, siehe § 11) wird nur auf ausdrückliche Bestätigung je Umsatz berücksichtigt, nie in der Sammelbestätigung; die Buchung läuft über dieselbe Skonto-Logik wie die manuelle Zahlungserfassung.
- **Formate:** nur CAMT.053/.054 als UTF-8-XML, kein ZIP. XML mit DTD, Entities oder Verarbeitungsanweisungen wird abgelehnt (Schutz vor XXE und Entity-Expansion).

**DSGVO:**

| Grundsatz | Umsetzung | Norm |
|-----------|-----------|------|
| Gespeicherte Daten | Je Umsatz werden Name und IBAN des Gegenkontos, der Verwendungszweck (bis 500 Zeichen), Betrag, Datum und Bankreferenzen gespeichert. Der Verwendungszweck (gekürzt auf 140 Zeichen) steht zusätzlich als Zahlungsreferenz an der Zahlung. Gegenkonto-IBANs werden in Oberfläche, REST und MCP nur maskiert ausgegeben; der Lernspeicher „Gegenkonto → Kunde" enthält nur einen HMAC der IBAN | Art. 5 Abs. 1 lit. c, Art. 32 |
| Zweck | Zuordnung von Zahlungseingängen zu Rechnungen und Nachweis der Zahlung (Forderungsverwaltung, Buchführung) | Art. 5 Abs. 1 lit. b |
| Datenminimierung | Ohne eingeschaltete Buchhaltung werden Belastungen (Ausgänge), nicht gebuchte Einträge und die hochgeladene Datei verworfen und nicht gespeichert; nur Eingänge und Rückbuchungen gelangen in die Datenbank. Bei eingeschalteter Buchhaltung werden zusätzlich Belastungen, Rückgaben eigener Überweisungen und Salden gespeichert und die Auszugsdatei archiviert, weil sie Buchungsbeleg ist | Art. 5 Abs. 1 lit. c |
| Rechtsgrundlage | Vertragserfüllung bzw. Durchsetzung der Forderung und gesetzliche Buchführungspflichten | Art. 6 Abs. 1 lit. b und c |
| Aufbewahrung | Die Zahlung gehört zu den Rechnungs- und Buchungsdaten und wird wie diese aufbewahrt (§ 147 AO); archivierte Kontoauszüge, Zuordnungen, Regeltreffer und Kassenaufzeichnungen ebenso (8 Jahre für Buchungsbelege, 10 Jahre für Bücher und Aufzeichnungen, siehe § 7). Die App löscht Bankumsätze weder automatisch noch per Funktion; es gibt keinen Aufräumjob | Art. 5 Abs. 1 lit. e, Art. 17 Abs. 3 lit. b |
| Löschung | Während der Aufbewahrungsfrist verdrängt sie das Löschbegehren (siehe § 13). Nach Fristablauf kann nur der Betreiber Daten mit direktem Datenbankzugriff entfernen; der Guard der Anwendung verhindert das Löschen im laufenden Betrieb bewusst | Art. 17 Abs. 3 lit. b |

Auch ignorierte und als erledigt markierte Umsätze (ohne Rechnungsbezug) behalten Gegenkonto-Name, IBAN und Verwendungszweck. Sie sind Teil der Kontoauszugsdaten und damit aufbewahrungspflichtige Buchungsunterlagen (§ 147 AO, siehe oben); vor Fristablauf gibt es für festgeschriebene Bankdaten keine Löschfunktion, nach Fristablauf nur direkten Datenbankzugriff des Betreibers (Speicherbegrenzung, Art. 5 Abs. 1 lit. e).

Gegenkonto-Name und IBAN können Privatpersonen betreffen. Der Betreiber führt den Bankabgleich in seinem Verzeichnis der Verarbeitungstätigkeiten (Art. 30) und sichert die Datenbank wie die übrigen Belegdaten (siehe § 20, Betrieb).

**Kontoabruf per FinTS (optional):**

- **Zugriff des Kontoinhabers.** Der Abruf erfolgt mit den Zugangsdaten des Kontoinhabers (direkter Zugriff). Die Bank darf dabei auf die starke Kundenauthentifizierung verzichten, aber nur für Kontostand und Umsätze der letzten 90 Tage; sie ist beim ersten Zugriff und nach spätestens 180 Tagen seit der letzten Authentifizierung Pflicht (Art. 10 Delegierte VO (EU) 2018/389, geändert durch Delegierte VO (EU) 2022/2360, anwendbar seit 25.07.2023). Der Verzicht ist freiwillig; die Bank darf jederzeit früher fragen. Die Software ruft automatisch höchstens die letzten 89 Tage ab, führt die letzte Freigabe mit und weist „spätestens“ auf die nächste hin. Ein Hintergrundlauf wartet nie auf eine Freigabe.
- **GoBD.** Abgerufene Umsätze gehen wie ein Upload durch den Import (`BankStatementImport` append-only, Herkunft `FINTS`; Doppelimport-Schutz über die Fingerabdrücke). Der Abruf ist je Konto im Abrufprotokoll (`BankFetchRun`, unveränderlich) nachvollziehbar: Zeitpunkt, Zeitraum, Ergebnis, Import. Es gibt keinen neuen Buchungspfad. Die abgerufenen Dokumente werden nicht aufbewahrt und ersetzen den Kontoauszug der Bank nicht.
- **Nur lesend.** Der Transport sendet nur Abfrage-Segmente (Allowlist); die PIN erlaubt zwar mit einer TAN auch Zahlungen im Online-Banking, die Software sendet sie aber nie.
- **Konten Dritter.** Wer den Abruf als Dienst für Konten anderer betreibt, kann einen Kontoinformationsdienst im Sinne von § 1 Abs. 34 ZAG erbringen (Erlaubnis bzw. Registrierung nach § 34 ZAG). Das ist keine Rechtsberatung; für den Eigenbetrieb mit den eigenen Konten stellt sich die Frage nicht.
- **Daten.** PIN nur verschlüsselt und nur auf ausdrückliche Bestätigung; TAN und Meldetexte der Bank nie gespeichert; die von der Bank gemeldeten Bankdaten (einschließlich Kontoinhaber) werden beim Entfernen des Zugangs geleert; die abgerufenen Konten (IBAN, Produktbezeichnung) bleiben als Bezug des unveränderlichen Abrufprotokolls erhalten.
- **Quellen:** [Delegierte VO (EU) 2018/389, Art. 10](https://eur-lex.europa.eu/eli/reg_del/2018/389/oj) · [Delegierte VO (EU) 2022/2360](https://eur-lex.europa.eu/eli/reg_del/2022/2360/oj) · [§ 1 ZAG](https://www.gesetze-im-internet.de/zag_2018/__1.html) · [§ 34 ZAG](https://www.gesetze-im-internet.de/zag_2018/__34.html) · [FinTS-Produktregistrierung (Deutsche Kreditwirtschaft)](https://www.fints.org/de/hersteller/produktregistrierung)

---

## 23. Aktionen nach Zahlungseingang: Zahlungsbestätigung, Protokoll

**Umsetzung dieser Software:**

- **Zahlungsbestätigung = abgesandter Geschäftsbrief.** Die Mail ist eine Mitteilung über den Zahlungseingang, **keine Rechnung** im Sinne des § 14 UStG und kein Beleg mit Steuerausweis. Eine Quittung nach § 368 BGB schuldet der Betreiber nur auf Verlangen des Kunden; die Zahlungsbestätigung ersetzt sie nicht.
- **Aufbewahrung:** Die abgesandte Mail wird mit Wiedergabe (Betreff, Text, Empfänger, Zeitpunkt, Ergebnis) im E-Mail-Protokoll aufbewahrt (§ 257 Abs. 1 Nr. 3 und Abs. 4 HGB, § 147 Abs. 1 Nr. 3 AO, Handels- und Geschäftsbriefe).
- **GoBD:** Die Zahlung bleibt unverändert; die Regeln buchen nie Zahlungen und ändern keine festgeschriebene Rechnung. Der Mailversand steht im Protokoll der Zahlung und als EMAIL-Eintrag in der Hash-Kette (ChangeLog). Jeder Lauf ist in `PaymentRuleRun` und im Aktivitätsprotokoll nachvollziehbar. Eine spätere Gegenbuchung oder ein Storno nimmt Ausgeführtes nicht zurück.
- **Interne Notizen** gelangen nie in die Mail (der Mailkontext enthält sie nicht).

**DSGVO:**

| Grundsatz | Umsetzung | Norm |
|-----------|-----------|------|
| Zweck und Rechtsgrundlage | Information des Vertragspartners über den Zahlungseingang im Rahmen der Vertragsabwicklung | Art. 6 Abs. 1 lit. b |
| Datenminimierung | Der eingebaute Text nennt nur Rechnungsnummer, Betrag, Datum, Zahlungsart und offenen Rest (eigene Vorlagen legt der Betreiber fest); es gibt keine Standardregel, versendet wird nur, wenn der Betreiber eine Regel mit dieser Aktion anlegt | Art. 5 Abs. 1 lit. c |
| Begrenzung | höchstens 5 Bestätigungen je Kunde und 100 je Firma und Stunde | Art. 5 Abs. 1 lit. f |

---

## 24. Online-Zahlung: Buchung, Protokoll, Zahlungslink, Datenschutz

**Umsetzung dieser Software:**

- **Buchung nur über die regulären Zahlungsfunktionen.** Eine Online-Zahlung wird ausschließlich über dieselbe Zahlungserfassung gebucht wie jede andere Zahlung (Zahlungsart „Online", Referenz = Zahlungsnummer des Anbieters); eine Erstattung oder Rückbuchung des Anbieters ausschließlich über die Gegenbuchung. Es gibt keinen zweiten Schreibpfad und keinen Zugriff am GoBD-Guard vorbei. Die Zahlung ist append-only, ändert die festgeschriebene Rechnung nicht und steht in der Hash-Kette (ChangeLog).
- **Der Anbieter wird nicht als Beleg behandelt.** Der Inhalt eines Webhooks wird nie übernommen; die Anwendung lädt den Zustand selbst beim Anbieter nach und bucht erst bei Status „bezahlt". Im Testmodus wird nie gebucht.
- **Ereignisprotokoll:** Jede Statusmeldung steht unveränderlich (append-only, je Anbieter und Ereignis nur einmal) in `PaymentProviderEvent` mit Ergebnis (gebucht, Test, ignoriert, Fehler); Abweichungen (Betrag, Währung, Modus, Überzahlung, verringerte Erstattung) erzeugen Benachrichtigungen statt Buchungen. Aufbewahrung: Buchungsbelege nach § 147 Abs. 1 AO, § 257 HGB; Grundsätze der Nachvollziehbarkeit und Unveränderbarkeit GoBD Rz. 58 ff. Die Anwendung ersetzt weder den Kontoauszug noch die Buchhaltung (§ 146 Abs. 4 AO: Änderungen sind so vorzunehmen, dass der ursprüngliche Inhalt feststellbar bleibt).
- **Snapshot des Links, Archiv unverändert:** Der Bezahllink wird beim Festschreiben festgelegt und steht in Archiv-PDF und -XML genau so, wie er zum Zeitpunkt der ersten Ausgabe war. Ein späteres Deaktivieren verändert den archivierten Beleg nicht; die Bezahlseite zeigt dann „nicht verfügbar". Der Link ist kein Rechnungsbestandteil im Sinne des § 14 UStG.
- **E-Rechnung:** Der Link steht als Satz am Ende der Zahlungsbedingungen (EN 16931 BT-20 „Payment terms"). Die Systemzahlungsart „Online-Zahlung" trägt den UNTDID-4461-Code 68 (BT-81, „Online payment service"); bei diesem Code wird kein Zahlungsempfänger-Konto (BG-17) ausgegeben. Alle anderen Zahlungsarten, Codes und Bankdaten (BG-16/BG-17) bleiben unverändert. Der Validierer (KoSIT) bleibt Prüfstein.
- **Kein Skonto online, Überzahlung nicht gebucht:** Gebucht wird höchstens der offene Rest; ein Mehrbetrag bleibt außerhalb der Buchhaltung und wird zur Erstattung gemeldet.
- **Schlüssel und Tokens:** API-Schlüssel und Link-Token liegen nur verschlüsselt (Token zusätzlich als Hash) in der Datenbank und stehen nie in Versandprotokoll, Hash-Kette, Aktivitätsprotokoll oder API-Antworten.

**DSGVO:**

| Grundsatz | Umsetzung | Norm |
|-----------|-----------|------|
| Zweck und Rechtsgrundlage | Abwicklung der Zahlung im Rahmen des Vertrags, wenn der Kunde den Bezahllink nutzt | Art. 6 Abs. 1 lit. b |
| Datenminimierung | An den Anbieter gehen nur Betrag, Währung, Rechnungsnummer als Bezeichnung sowie Rücksprung- und Webhook-Adresse; keine Positionen, kein Kundenname, keine internen Notizen | Art. 5 Abs. 1 lit. c |
| Rolle des Anbieters | richtet sich nach dessen Bedingungen (Auftragsverarbeitung oder eigene Verantwortlichkeit); der Betreiber prüft das **vor dem Einschalten im Livemodus** und ergänzt seine Datenschutzhinweise | Art. 28, Art. 13 |
| Zugriffsschutz | Token mit 256 Bit, Ratenbegrenzung, keine Anmeldedaten des Kunden; Reverse-Proxy-Protokolle für `/zahlen/` ohne Pfad führen | Art. 32 |

Dies ist keine Rechts- oder Steuerberatung; die Einordnung (Anbieter-Vertrag, Datenschutzhinweise, Buchung von Überzahlungen und Gebühren) klärt der Betreiber mit seinem Steuerberater.

---

## 25. DATEV-Export: Datei für den Steuerberater

**Umsetzung dieser Software:**

- **Keine vollständige Finanzbuchhaltung.** (Die Vorerfassung der Ausgangsseite steht in § 27.) Der Export ist eine Datei (Buchungsstapel im DATEV-Format, Debitorenstamm, Protokoll als ZIP); es gibt keine Anbindung, keinen Login und keinen Netzaufruf. Buchen, Festschreiben und die Voranmeldung bleiben beim Steuerberater.
- **GoBD:** Der Export verändert keinen Beleg und keine Zahlung. Das Exportprotokoll ist unveränderlich (append-only) und trägt den SHA-256 der Datei; die ZIP liegt im write-once-Archiv, und der Download prüft sie gegen das Protokoll. Jeder Exportlauf steht im Änderungsprotokoll (Hash-Kette); Änderungen der Einstellungen, der Zuordnung und die Bestätigung stehen mit altem und neuem Wert ebenfalls dort. Das Festschreibekennzeichen ist einstellbar, Standard 0 (Stapel nicht festschreiben); es wird immer ausdrücklich gesetzt.
- **Bestätigung der Kontenzuordnung:** Die Zuordnung ist ein Vorschlag, bis der Betreiber sie nach Abstimmung mit dem Steuerberater in der Oberfläche bestätigt; die Bestätigung ist an einen Hash der Einstellungen gebunden und fällt bei jeder Änderung weg.
- **Zahlungen:** Der Export von Zahlungen ist standardmäßig aus (Gefahr doppelter Geldbuchungen, wenn die Kanzlei Kontoauszüge selbst bucht).
- **Handbuchungen und Nachträge:** Was nicht sicher abgebildet werden kann, wird als Handbuchung gemeldet; rückdatierte Buchungen in bereits exportierten Monaten werden als Nachtrag exportiert und gemeldet.

**DSGVO:**

| Grundsatz | Umsetzung | Norm |
|-----------|-----------|------|
| Rechtsgrundlage | Übermittlung der Buchungsdaten an den Steuerberater zur Erfüllung der Buchführungspflichten | Art. 6 Abs. 1 lit. c DSGVO i. V. m. § 140 AO, § 238 HGB |
| Datenminimierung | Im Export stehen Belegnummer, Beträge, Konten, Datum, Name (Debitor) und USt-IdNr.; keine Mail-Adresse, keine Telefonnummer, keine IBAN, keine internen Notizen | Art. 5 Abs. 1 lit. c DSGVO |
| Protokoll | Zeichenhinweise im Protokoll nennen nur die betroffenen Zeichen, nicht die Namen | Art. 5 Abs. 1 lit. c DSGVO |

Dies ist keine Rechts- oder Steuerberatung; Kontenrahmen, Steuerschlüssel, Zahlungsexport und Behandlung von Nachträgen klärt der Betreiber mit dem Steuerberater.

---

## 26. Belege und Auslesen: bildliche Erfassung, KI-Auslesen, Datenschutz

**Umsetzung dieser Software:**

- **Bildliche Erfassung (GoBD Rz. 130 ff.).** Ein fotografierter Beleg wird als ein PDF abgelegt; dieses PDF ist das Original der Annahme. Es liegt write-once im Belegarchiv, trägt eine SHA-256-Prüfsumme (beim Zugriff geprüft) und wird nie gelöscht oder verändert. Der Browser schneidet die Fotos nach Prüfung durch den Anwender auf den Beleg zu, entzerrt und verkleinert sie vor dem Senden (lange Kante höchstens 2.480 px, bei hohen Formaten wie Kassenbons mehr), hellt sie je nach gewählter Darstellung auf („Original“ lässt Farben und Helligkeit unverändert) und kodiert sie als JPEG neu; das ungeschnittene Foto wird nicht gespeichert. Der Anwender prüft auf dem Bildschirm, ob alles vollständig und lesbar ist; auf dem Server werden die Bilder ohne erneute Kodierung eingebettet, entfernt werden nur Metadaten (EXIF mit Standort und Kameradaten, XMP, Farbprofile, Kommentare) und Daten nach dem Bildende. Die Seitenzahl und die Prüfsummen der Seiten stehen im Änderungsprotokoll. Ob das Papieroriginal danach vernichtet werden darf, entscheidet das Unternehmen in seiner Verfahrensdokumentation (Abschnitt 6); die Software trifft diese Entscheidung nicht.
- **Aufbewahrung der Auslesedaten (GoBD Rz. 131).** Durch Auslesen gewonnene Informationen sind nach Verifikation und Korrektur ebenfalls aufzubewahren. Die Ausleseläufe (unveränderlich) und die vom Anwender bestätigten Kopfdaten bleiben deshalb gespeichert und nachvollziehbar.
- **Auslesen ist nur ein Vorschlag.** Werte aus PDF-Textebene, E-Rechnung oder KI ändern den Beleg nicht. Jeder Lauf ist eine unveränderliche Zeile (nur Vorschlag und Hinweise, keine Rohantwort); Werte werden erst mit dem Speichern durch den Anwender übernommen, und das Änderungsprotokoll nennt die übernommenen Felder und die Herkunft. Eine per KI gelesene IBAN gilt bis zur Bestätigung als unbestätigt; ohne Bestätigung entsteht kein GiroCode. Bei einer E-Rechnung gelten die Daten der Datei.
- **Belegtyp.** Rechnung, Quittung/Kassenbon, Gutschrift, Eigenbeleg oder Sonstiger Beleg; bei einer E-Rechnung folgt der Typ der Datei. Die Software bewertet nicht, ob ein Beleg zum Vorsteuerabzug berechtigt.

**KI-Auslesen (optional, DSGVO):**

| Grundsatz | Umsetzung | Norm |
|-----------|-----------|------|
| Rechtsgrundlage und Zweck | Auslesen der Kopfdaten zur Buchführungsvorbereitung des Verantwortlichen; ohne Einrichtung und Einschalten findet keine Übertragung statt | Art. 6 Abs. 1 lit. b, c oder f DSGVO (Bewertung beim Betreiber) |
| Standard aus, Bestätigung | Ab Werk aus; Einschalten erst nach erfolgreichem Verbindungstest (mit erfundenem Text) und ausdrücklicher Datenschutzbestätigung mit Zeitpunkt; jede Änderung von Endpunkt, Modell oder Schlüssel schaltet wieder aus | Art. 5 Abs. 2, Art. 25 DSGVO |
| Datenweitergabe, Auftragsverarbeitung | Übertragen werden nur Text oder Seitenbilder des gewählten Belegs (nie interne Notizen, Kontakte oder andere Belege) an den eingetragenen Endpunkt, den der Betreiber per `EXTRACTION_HOSTS` bzw. `EXTRACTION_LOCAL_HOSTS` freigeben muss; mit dem Betreiber des Dienstes ist ein Vertrag zur Auftragsverarbeitung zu schließen, bei Anbietern außerhalb des EWR sind Übermittlungsgarantien zu klären | Art. 28, Art. 44 ff. DSGVO |
| Verzeichnis | Der Dienst gehört in das Verzeichnis der Verarbeitungstätigkeiten des Betreibers; die Oberfläche nennt den Host | Art. 30 DSGVO |
| Datenminimierung, Protokoll | Seitenzahl und Tageslimit begrenzt; das Protokoll enthält Zeitpunkt, Quelle, Host, Modell, Status und Fehlercode, nie Beleginhalt, Anfrage oder Rohantwort; der Schlüssel liegt nur verschlüsselt in der Datenbank und erscheint in keiner Schnittstelle | Art. 5 Abs. 1 lit. c, Art. 32 DSGVO |
| Sicherheit | nur https zu öffentlichen Adressen (lokale Server nur über eigene Freigabe), Adresse einmal aufgelöst und gepinnt, keine Weiterleitung, Fristen und Größengrenzen; Belegtext wird dem Dienst als Daten, nicht als Anweisung übergeben; Antworten werden streng geprüft | Art. 32 DSGVO |
| Keine automatische Entscheidung | Der Vorschlag wird nie automatisch übernommen; der Anwender prüft und speichert | vgl. Art. 22 DSGVO; Art. 5 Abs. 1 lit. d DSGVO (Richtigkeit) |

Die Software bewertet nicht, ob der gewählte Dienst datenschutzrechtlich geeignet ist; das klärt der Betreiber. Dies ist keine Rechts- oder Steuerberatung.

---

## 27. Buchführung: Journal der Vorerfassung

**Kurzregel:** Die Anwendung führt für die **Ausgangs- und die Eingangsseite** ein doppeltes Journal als **Vorerfassung**. Verbindlich ist die Buchführung der Kanzlei (§§ 238, 239 HGB, §§ 140, 145 ff. AO); die Anwendung ersetzt weder sie noch die Aufbewahrung der Belege. Das Journal steht ab Werk aus.

**Rechtsgrundlagen:**
- § 146 Abs. 4 AO, § 239 Abs. 3 HGB: Eine Buchung darf nicht so verändert werden, dass der ursprüngliche Inhalt nicht mehr feststellbar ist.
- GoBD **Rz. 58 ff.** (Unveränderbarkeit), **Rz. 61 ff.** (Belegfunktion), **Rz. 82 ff.** (Grund(buch)aufzeichnungen, Journal- und Kontenfunktion) und **Rz. 107 ff.** (Protokollierung von Änderungen). An den Änderungsschreiben vom 11.03.2024 und 14.07.2025 abgeglichen; den Volltext von 2019 (BStBl I 2019 S. 1269) vor produktiver Nutzung prüfen.
- § 13 Abs. 1 Nr. 1 UStG: Bei **Soll-Versteuerung** (Buchst. a) entsteht die Steuer mit Ablauf des Voranmeldungszeitraums der Leistung, bei **Ist-Versteuerung** (Buchst. b) mit Ablauf des Zeitraums der Vereinnahmung. Ist-Versteuerung gibt es auf Antrag nach § 20 UStG, u. a. bei einem Gesamtumsatz im Vorjahr von höchstens 800.000 EUR (Satz 1 Nr. 1) oder für freie Berufe (Nr. 3). Die Wahl trifft der Betreiber je Geschäftsjahr mit dem Steuerberater; die Anwendung wählt nie von sich aus. **Abschlagsrechnungen:** Die Steuer auf eine Anzahlung vor der Leistung entsteht erst mit Ablauf des Zeitraums, in dem sie vereinnahmt wird (§ 13 Abs. 1 Nr. 1 Buchst. a Satz 4 UStG); das Journal meldet sie deshalb auch bei Soll zum Zahlungseingang. Der DATEV-Export bucht Abschlagsrechnungen weiterhin zum Rechnungsdatum.
- **Meldezeitpunkt bei Ist:** Steuerfreie und nicht steuerbare Umsätze (Kennzahlen 41, 43, 21, 45, 60) trägt die Rechnungsbuchung mit dem Rechnungsdatum. Nach der Anleitung zum Vordruck (USt 1 E 2026) gehören 43 und 21 in den Zeitraum der Leistungsausführung, 41 in den der Rechnungsausstellung (spätestens Folgemonat, § 18b UStG); das passt, solange beide im selben Zeitraum liegen. Für 45 und 60 mit dem Steuerberater klären.
- § 18 UStG (Voranmeldung): Die Kennzahlen an den Buchungszeilen sind am Vordruckmuster USt 1 A 2026 geprüft (BMF 29.12.2025, III C 3 - S 7344/00039/007/036); ein neues Formularjahr ist erneut zu prüfen. Bekannte Lücke: Für Kleinunternehmer (§ 19 UStG) setzt die Anwendung keine Kennzahl 48. Die Werte der Voranmeldung rechnet die Anwendung aus diesen Kennzahlen (§ 32), übermittelt sie aber nicht.

**Umsetzung dieser Software:**
- **Unveränderbar:** Journalbuchungen und -zeilen werden nur über den Journal-Dienst angelegt (`src/domain/accounting/journal/write.ts`); der geschützte Datenbank-Client sperrt jedes Ändern und Löschen. Betragsgrenze je Zeile int4 (21.474.836,47 EUR).
- **Storno:** Korrektur nur durch eine **Gegenbuchung** mit vertauschten Seiten, eigener Nummer und Verweis auf das Original; höchstens eine Gegenbuchung je Buchung, keine Gegenbuchung einer Gegenbuchung. Nicht auflösbare Fälle (Differenzbesteuerung, fehlende Zuordnung) werden nicht geraten, sondern als blockierte Aufgabe mit festem Grund gemeldet.
- **Kette:** Jede Buchung schreibt einen Eintrag `JOURNAL_ENTRY` in die Hash-Kette des Änderungsprotokolls mit dem SHA-256 des kanonischen Inhalts; die Kettenprüfung (§ 20) rechnet jede Buchung nach.
- **Nummer:** laufend je Firma und Geschäftsjahr ohne Lücke, vergeben in derselben Transaktion unter Firmensperre (ein Rollback verbraucht keine Nummer).
- **Ursprung:** Jede Buchung trägt Herkunft und Herkunftsverweis (Rechnung, Zahlung, Steuerumbuchung); je Herkunft höchstens eine aktive Buchung (Idempotenz). Die Rechnungsbuchung folgt dem festgeschriebenen Beleg, Stammdatenänderungen ändern alte Buchungen nicht (Kunde als Snapshot).
- **Zeitlich:** Gebucht wird aus einer Warteschlange (Outbox) nach dem Festschreiben bzw. der Zahlung; der Erfassungszeitpunkt ist die echte Systemzeit, Beleg- und Buchungsdatum bleiben historisch (Bestandsaufbau). Vor dem Buchführungsbeginn wird nichts gebucht.
- **Bestätigung:** Das Journal nutzt die bestätigte DATEV-Kontenzuordnung; ohne Bestätigung ist das Einschalten gesperrt. Eine Eröffnungsbuchung wird einmal gebucht und nur per Gegenbuchung korrigiert.
- **Vollständigkeit:** Ein Geschäftsjahr, in dem die Buchführung unterjährig beginnt, gilt als unvollständig, bis die Vollständigkeit mit Begründung bestätigt ist; das Journal weist darauf hin.

- **Eingangsseite:** Belegbuchung (Verbindlichkeit gegen Aufwand und Vorsteuer, zahlungswirksam in Höhe des Belegbruttos; § 13b und ig. Erwerb buchen Steuer und Vorsteuer in gleicher Höhe; Einfuhrumsatzsteuer nur als Vorsteuer (Kennzahl 62) mit dem Betrag aus dem Zollbescheid, ohne Steuerschuld, § 15 Abs. 1 Satz 1 Nr. 2 UStG), Zahlungen mit Skonto (Minderung von Aufwand und Vorsteuer, Cent genau), „privat bezahlt“ gegen das Einlagekonto, Handbuchung für Privatentnahme und -einlage. Je Beleg höchstens eine aktive Buchung, je Zahlung genau eine, keine Überzahlung (auch parallel, unter Zeilensperre).
- **Vorsteuer (§ 15 UStG):** Der Abzug setzt die ausgeführte Leistung und eine Rechnung nach §§ 14, 14a UStG voraus; gebucht wird mit der Belegbuchung, unabhängig von der Zahlung. Ausnahme Anzahlungsrechnungen: Vorsteuer erst mit Zahlung (§ 15 Abs. 1 Satz 1 Nr. 1 Satz 3 UStG); solche Belege bucht man erst nach der Zahlung. Bewirtung: 70/30 betrifft nur den Aufwand (§ 4 Abs. 5 Satz 1 Nr. 2 EStG), die Vorsteuer auf angemessene, nachgewiesene Bewirtung bleibt voll abziehbar (§ 15 Abs. 1a Satz 2 UStG); „nicht abziehbar“ ist für Fälle nach § 15 Abs. 1a Satz 1 UStG gedacht. Die Anwendung prüft nicht, ob die Rechnung alle Pflichtangaben trägt; das bleibt Sache der Kanzlei.
- **Ist-Versteuerung, Gutschrift nach Steuerumbuchung:** Die Klär-Aktion bucht die Steuer bis zum Rest „USt nicht fällig“ gegen dieses Konto und den Überhang sofort gegen die Umsatzsteuer (negative Bemessungsgrundlage im Monat der Gutschrift). **Offene Frage an den Steuerberater:** Zeitpunkt der Berichtigung nach § 17 Abs. 1 UStG bei Ist-Versteuerung; die Anwendung unterstellt eine Berichtigung im Monat der Gutschrift.
- **Prüferexport:** Der Export nach § 147 Abs. 6 AO enthält Journal, Journalzeilen, Konten, Kategorien, Kontierung, Eingangszahlungen und Perioden (in `index.xml` beschrieben; die Periodentabelle trägt den Grund einer Wiedereröffnung in der Spalte `grund_wiedereroeffnung`), ohne Notizen und Begründungen von Aufgaben.

**Übergabe:** Der Journal-Export (ZIP je Geschäftsjahr mit Buchungssätzen, Journalzeilen, Summen- und Saldenliste und Kontenplan) enthält alle Buchungen samt Gegenbuchungen und Prüfsummen; vor der Ausgabe prüft die Anwendung Soll = Haben und die Summe der Buchungssätze gegen die Saldenliste.

**Grenzen:** Der Journal-Export ist kein DATEV-Buchungsstapel (Auswertungen siehe § 29 bis § 32, Bank und Kasse siehe § 22 und § 28); Fremdwährungsbelege sind nur von Hand buchbar. Ab Werk ist die Buchhaltung aus; der Betreiber kann das Einschalten sperren (Umgebung `ACCOUNTING_ENABLE=0`). Kontonummern und Steuerschlüssel sind ein Vorschlag, den der Steuerberater abnimmt. Dies ist keine Rechts- oder Steuerberatung.

**Quellen:** [§ 146 AO](https://www.gesetze-im-internet.de/ao_1977/__146.html) · [§ 147 AO](https://www.gesetze-im-internet.de/ao_1977/__147.html) · [§ 239 HGB](https://www.gesetze-im-internet.de/hgb/__239.html) · [§ 13 UStG](https://www.gesetze-im-internet.de/ustg_1980/__13.html) · [§ 20 UStG](https://www.gesetze-im-internet.de/ustg_1980/__20.html) · [§ 18 UStG](https://www.gesetze-im-internet.de/ustg_1980/__18.html) · [§ 15 UStG](https://www.gesetze-im-internet.de/ustg_1980/__15.html) · [§ 17 UStG](https://www.gesetze-im-internet.de/ustg_1980/__17.html) · [§ 4 EStG](https://www.gesetze-im-internet.de/estg/__4.html) · GoBD (BMF, 2. Änderung vom 14.07.2025)
**Stand:** 2026-11-30


## 28. Kassenbuch: Aufzeichnung der Bargeldbewegungen

**Kurzregel:** Das Kassenbuch ist eine tägliche Einzelaufzeichnung der Bargeldbewegungen von Hand, **kein Kassensystem**. Es gibt keine offene Ladenkasse, keine Registrierkasse und keine technische Sicherheitseinrichtung. Bei eingeschalteter Buchhaltung ist es Teil der Vorerfassung; verbindlich ist die Buchführung der Kanzlei.

**Rechtsgrundlagen:**
- § 146 Abs. 1 AO: Buchungen und Aufzeichnungen sind einzeln, vollständig, richtig, zeitgerecht und geordnet vorzunehmen; **Kasseneinnahmen und Kassenausgaben sind täglich festzuhalten** (Wortlaut am 30.11.2026 an gesetze-im-internet.de geprüft). Die Einzelaufzeichnungspflicht entfällt aus Zumutbarkeitsgründen bei Barverkäufen an eine Vielzahl nicht bekannter Personen, nicht jedoch bei Verwendung eines elektronischen Aufzeichnungssystems im Sinne des § 146a AO.
- § 146a AO und KassenSichV: Wer ein elektronisches Aufzeichnungssystem verwendet, braucht eine zertifizierte technische Sicherheitseinrichtung. **Das Kassenbuch der Anwendung ist kein solches System** (keine Erfassung von Verkäufen, keine Belegausgabe an Kunden); für Registrierkassen, Kassensoftware oder Bargeschäfte mit vielen unbekannten Kunden braucht der Betreiber ein eigenes, zertifiziertes System.
- § 146 Abs. 4 AO, GoBD Rz. 58 ff.: Einträge dürfen nicht so verändert werden, dass der ursprüngliche Inhalt nicht mehr feststellbar ist.
- Kein negativer Kassenbestand: Ein rechnerisch negativer Bestand an einem Tag ist ein Indiz für fehlende oder falsch datierte Aufzeichnungen und ein typischer Beanstandungspunkt der Betriebsprüfung (Kassensturzfähigkeit, § 146 Abs. 1 Satz 2 AO; bei Mängeln droht der Verlust der Beweiskraft der Buchführung, § 158 AO, und die Schätzungsbefugnis, § 162 Abs. 2 Satz 2 AO).

**Umsetzung dieser Software:**
- **Einträge** je Kassenbuch mit laufender Nummer ohne Lücke, Datum (Berliner Tag, nicht in der Zukunft), Richtung, Brutto, Kategorie, optional Steuerschlüssel und Beleg. Jeder Eintrag erzeugt eine Journalbuchung, das Kassenbuch ist auf einem eigenen Kassenkonto geführt. Einträge und Zählungen sind unveränderlich (Guard); eine Korrektur ist ein Gegeneintrag mit Begründung.
- **Bestandsprüfung:** Der Bestand am Ende jedes Tages darf nicht negativ werden. Die Prüfung gilt für Einträge, Stornos, Abhebungen/Einzahlungen aus der Bank (auch die Rücknahme einer Abhebung, deren Betrag schon ausgegeben wurde) und Handbuchungen auf dem Kassenkonto. Der Bestand zählt auch Barzahlungen auf Rechnungen mit.
- **Kassensturz:** Zählung (Datum, gezählter Betrag, Bemerkung) gegen den Buchbestand am Tagesende. Eine Differenz wird nur mit gewählter Kategorie gebucht, **immer ohne Steuer** (Mehrbetrag als Einnahme, Fehlbetrag als Ausgabe): Eine Differenz ist kein steuerbarer Umsatz und kein Vorsteuerfall. Geht ein Mehrbetrag auf eine nicht erfasste Einnahme zurück, ist diese mit Steuer nachzubuchen; die Differenzbuchung ersetzt keine Ursachenklärung. Die Bemerkung ist Teil des Zählprotokolls und steht im Prüfer-Export (`kassenzaehlungen.csv`).
- **Zeitnähe:** Die Zeitnähe-Karte meldet Kassenbücher ohne aktuellen Eintrag und Tage mit negativem Bestand als Hinweis.
- **Prüferexport:** `kassen.csv`, `kassenbuch.csv` und `kassenzaehlungen.csv` (siehe `liesmich.txt`), zusammen mit den Bank-Tabellen.

**Grenzen:** Das Kassenbuch ersetzt weder ein zertifiziertes Kassensystem noch die Tageskassenberichte oder Verfahrensdokumentation des Betreibers. Dies ist keine Rechts- oder Steuerberatung.

**Quellen:** [§ 146 AO](https://www.gesetze-im-internet.de/ao_1977/__146.html) · [§ 146a AO](https://www.gesetze-im-internet.de/ao_1977/__146a.html) · [§ 147 AO](https://www.gesetze-im-internet.de/ao_1977/__147.html) · [§ 15 UStG](https://www.gesetze-im-internet.de/ustg_1980/__15.html)
**Stand:** 2026-11-30

## 29. Anlagen: Verzeichnis und Abschreibung

**Kurzregel:** Die Anwendung führt ein Verzeichnis der Anlagegüter und bucht die Abschreibung (AfA) einmal je Anlagegut und Jahr. Das ist eine **Vorerfassung** für die Einnahmenüberschussrechnung; verbindlich ist die Buchführung der Kanzlei. Sie rechnet nur **lineare** AfA, Sofortabzug geringwertiger Wirtschaftsgüter und den Sammelposten.

**Rechtsgrundlagen (Wortlaut am 30.11.2026 an gesetze-im-internet.de geprüft):**
- § 4 Abs. 3 Sätze 3 bis 5 EStG: Die Vorschriften über geringwertige Wirtschaftsgüter, den Sammelposten und die AfA sind zu befolgen; die Wirtschaftsgüter des Anlagevermögens sind mit Tag der Anschaffung und Anschaffungskosten in laufend zu führende Verzeichnisse aufzunehmen. Das Anlagenverzeichnis der Anwendung dient dieser Aufzeichnung; ob ein Verzeichnis darüber hinaus nötig ist, entscheidet die Kanzlei.
- § 6 Abs. 2 EStG: Sofortabzug abnutzbarer beweglicher Wirtschaftsgüter, wenn die Anschaffungskosten abzüglich Vorsteuer **800 Euro** nicht übersteigen (Sätze 1 und 4: Verzeichnis ab mehr als 250 Euro, Satz 5: entfällt, wenn die Angaben aus der Buchführung ersichtlich sind). Die Anwendung ordnet bis 800 Euro netto die Methode „geringwertig“ zu und führt Güter über 250 Euro im Verzeichnis der geringwertigen Wirtschaftsgüter.
- § 6 Abs. 2a EStG: Sammelposten für Wirtschaftsgüter über 250 bis 1.000 Euro netto, aufzulösen im Jahr der Bildung und in den vier folgenden Jahren mit je einem Fünftel; das Ausscheiden eines Wirtschaftsguts mindert den Sammelposten nicht; das Wahlrecht gilt **einheitlich für alle in einem Wirtschaftsjahr angeschafften Wirtschaftsgüter** (Satz 5). Die Anwendung lehnt den Sammelposten ab, wenn im selben Jahr ein geringwertiges Gut über 250 Euro erfasst ist, und umgekehrt.
- § 7 Abs. 1 Satz 4 EStG: Im Jahr der Anschaffung vermindert sich die AfA um ein Zwölftel für jeden vollen Monat, der dem Anschaffungsmonat vorangeht; der Anschaffungsmonat zählt voll.

**Umsetzung dieser Software:**
- **Anlegen:** aus einer Buchungszeile (Anlagenkauf über Bank, Kasse oder Beleg; je Zeile höchstens ein Anlagegut, Anschaffungskosten = Zeilenbetrag netto), von Hand (nach der Anschaffung) oder als Altbestand (Anschaffung vor dem Buchführungsbeginn mit echtem Datum und echten Anschaffungskosten, dazu Restbuchwert zum Übernahmetag und Restmonate; eine Eröffnungsbuchung gegen die Saldenvorträge). Kein nachträgliches Ändern von Betrag, Datum und Methode; eine Korrektur ist der Storno des Anlageguts (nur ohne gebuchte AfA) und das Neuanlegen. Bezeichnung, Inventarnummer und Notiz bleiben änderbar, jede Änderung steht im Änderungsprotokoll (ohne die Texte).
- **Rechnung:** linear monatsgenau (kumuliert auf den Cent gerundet, der Rest liegt im letzten Monat; Erinnerungswert null), Sofortabzug im Anschaffungsjahr, Sammelposten je Gut in Fünfteln (jedes Gut nach fünf Jahren exakt null). Obergrenzen je Gut: Sofortabzug bis 800 Euro, Sammelposten über 250 bis 1.000 Euro netto; jeder Betrag ist auf int4 begrenzt.
- **AfA-Lauf:** Eine Vorschau je Jahr zeigt Betrag, Soll- und Habenkonto und die Güter, die ausgelassen werden (mit Grund). Gebucht wird nur mit dem Hash der Vorschau (`PREVIEW_CHANGED`, wenn sich seitdem etwas geändert hat), zum 31.12. (Berliner Tag, frühestens am 30.12. und nie in die Zukunft); der Dezember muss offen sein. Je Anlagegut und Jahr entsteht höchstens eine aktive AfA-Buchung (eindeutiger Ereignisschlüssel, auch bei parallelen Läufen). Ein Storno je Anlagegut und Jahr ist nur bei offenem Dezember möglich; nach einem Storno erneut buchbar.
- **Abgang** (Verkauf oder Verschrottung): zeitanteilige AfA bis einschließlich des Abgangsmonats, der **Restbuchwert** geht als Betriebsausgabe in die EÜR (Zeile 39 der Anlage EÜR 2026), der Verkaufserlös wird als Einnahme gebucht (Kategorie „Anlagenverkauf“, Zeile 19). Beim Sammelposten bucht der Abgang nichts. Die AfA eines abgegangenen Guts ist nicht mehr stornierbar, weil der gebuchte Restbuchwert darauf beruht.
- **Anlage AVEÜR:** Das Anlagenverzeichnis liefert je Gruppe (immaterielle Wirtschaftsgüter, Kfz, Büroausstattung, übrige) Beginn, Zugänge, AfA, Abgänge und Ende für die Zeilen der Anlage AVEÜR 2026 und die Auflösung der Sammelposten nach Alter. Zeilen und Texte stammen aus der Nachweisdatei zum Vordruck.
- **Schutz:** Anlagegüter und Ereignisse sind unveränderlich (Guard auch bei verschachteltem Schreiben); die AfA-Buchung eines Anlageguts lässt sich nicht über den allgemeinen Journal-Storno zurücknehmen (`ASSET_VIA_ASSETS`); eine Buchung, auf der ein Anlagegut steht, lässt sich nicht stornieren (`ASSET_LINE_TAKEN`), bevor das Anlagegut storniert ist. Im Prüferexport stehen `anlagen.csv`, `anlagen_ereignisse.csv` sowie die Läufe im Änderungsprotokoll.

**Werte ab 01.01.2027 (geprüft am 30.12.2026):** § 6 Abs. 2 und 2a EStG nennen auf gesetze-im-internet.de weiter 800, 250 und 1.000 Euro. Das Jahressteuergesetz 2026 (BGBl. 2026 I Nr. 408) lag nicht im Wortlaut vor; nach der Fachpresse wurde der Vorschlag des Bundesrates, die Grenze für geringwertige Wirtschaftsgüter auf 1.200 Euro anzuheben, nicht übernommen. Vor den ersten Anschaffungen 2027 mit der Kanzlei bestätigen.

**Grenzen:** keine degressive AfA, keine Sonderabschreibung nach § 7g EStG, keine Gebäude, kein Grund und Boden, kein Arbeitszimmer, keine Entnahme von Anlagegütern. Der Abgang immaterieller Güter bucht den Restbuchwert auf dasselbe Konto wie den Abgang von Sachanlagen. Die Methode (linear, geringwertig, Sammelposten) wählt der Anwender mit der Kanzlei. Dies ist keine Rechts- oder Steuerberatung.

**Quellen:** [§ 4 EStG](https://www.gesetze-im-internet.de/estg/__4.html) · [§ 6 EStG](https://www.gesetze-im-internet.de/estg/__6.html) · [§ 7 EStG](https://www.gesetze-im-internet.de/estg/__7.html) · Anlage EÜR 2026 mit Anlage AVEÜR und Anleitung (BMF-Schreiben vom 01.09.2026, IV C 6 - S 2142/00024/010/001; Vordruck August 2026)
**Stand:** 2026-11-30


## 30. Unentgeltliche Wertabgabe

**Kurzregel:** Entnimmt der Unternehmer einen Gegenstand oder nutzt er Betriebsvermögen für Zwecke außerhalb des Unternehmens (zum Beispiel ein Betriebs-Kfz privat), bucht die Anwendung die Wertabgabe mit Umsatzsteuer; bei Kleinunternehmern (§ 19 UStG) immer ohne Umsatzsteuer und ohne Kennzahl. Die Bemessungsgrundlage gibt der Anwender an; die Anwendung kennt **keine 1-%-Regel, kein Fahrtenbuch und keine Schätzung**.

**Rechtsgrundlagen:**
- § 13 Abs. 1 Nr. 2 UStG: Die Steuer für unentgeltliche Wertabgaben (Leistungen nach § 3 Abs. 1b und 9a UStG) entsteht mit Ablauf des Voranmeldungszeitraums der Ausführung, **auch bei Ist-Versteuerung**.
- Voranmeldung USt 1 A 2026: Die Zeilen 13 und 14 (Kennzahlen 81 und 86, Umsätze zu 19 % und 7 %) umfassen nach dem Vordruck ausdrücklich unentgeltliche Wertabgaben.
- Anlage EÜR 2026: Entnahme eines Kfz oder sonstiger Wirtschaftsgüter als Betriebseinnahme in den Zeilen 20 und 21, die darauf entfallende Umsatzsteuer in Zeile 17, die Privatentnahme in Zeile 107.

**Umsetzung dieser Software:**
- Die Kategorien der Wertabgabe (Waren, Kfz, Telefon, sonstige Leistungen, je nach Steuersatz oder ohne Umsatzsteuer) gibt es nur für diese Buchung, nie für Bank, Kasse, Beleg oder Handbuchung. Die Buchung lautet: Privatentnahme brutto an Wertabgabe-Konto netto und Umsatzsteuer mit Kennzahl 81 bzw. 86 samt Bemessungsgrundlage; ohne Umsatzsteuer entsteht keine Kennzahl. Die Steuer ist sofort fällig (nie auf dem Konto „Umsatzsteuer nicht fällig“). Herkunft „Handbuchung“, Begründung Pflicht, Idempotenz über den Schlüssel.
- Die Vorschau zeigt Steuer und Brutto vor dem Buchen. Der Betrag und die Entscheidung, ob und mit welchem Satz zu besteuern ist, bleiben Sache des Anwenders und der Kanzlei.

**Grenzen:** Die Entnahme von Anlagegütern (Kfz-Verkauf an sich selbst, Überführung ins Privatvermögen) ist nicht abgebildet. Dies ist keine Rechts- oder Steuerberatung.

**Quellen:** [§ 13 UStG](https://www.gesetze-im-internet.de/ustg_1980/__13.html) · Muster USt 1 A 2026 (BMF-Schreiben vom 29.12.2025, III C 3 - S 7344/00039/007/036) · Anlage EÜR 2026 (BMF-Schreiben vom 01.09.2026)
**Stand:** 2026-11-30


## 31. Buchführung und EÜR: Werte je Zeile der Anlage EÜR

**Kurzregel:** Die Anwendung rechnet aus dem Journal die Werte der Einnahmenüberschussrechnung je Zeile der **Anlage EÜR 2026**, zahlungsbezogen (Zufluss und Abfluss). Sie übermittelt nichts an die Finanzverwaltung und erzeugt kein PDF des Vordrucks; die Werte sind eine **Vorerfassung, verbindlich ist die Buchführung der Kanzlei**. Jede Ansicht trägt diesen Hinweis; Jahre, in denen die Buchführung unterjährig begann, tragen zusätzlich „unvollständig, nicht zur Abgabe“.

**Rechtsgrundlagen:**
- § 11 EStG: Einnahmen sind in dem Kalenderjahr bezogen, in dem sie zugeflossen sind (Absatz 1 Satz 1), Ausgaben für das Kalenderjahr abzusetzen, in dem sie geleistet worden sind (Absatz 2 Satz 1). **Regelmäßig wiederkehrende** Einnahmen und Ausgaben, die kurze Zeit vor Beginn oder nach Ende des Kalenderjahres zu- oder abfließen, gehören zum Jahr, zu dem sie wirtschaftlich gehören (Absatz 1 Satz 2, Absatz 2 Satz 2).
- Anlage EÜR 2026 (BMF-Schreiben vom 01.09.2026, IV C 6 - S 2142/00024/010/001, Vordruck August 2026, Anleitung Version 2.5.1.1): Zeilen und Kennzahlen stammen aus der Nachweisdatei im Quelltext (`src/domain/accounting/report/forms/sources.ts` und `report/euer/lines-2026.ts`), jede Zeile am Text des Vordrucks geprüft; eine Zeile, deren Zuordnung die Anwendung nur als eigene Einordnung kennt (zum Beispiel Software und Bankgebühren), ist als „ungeprüft“ gekennzeichnet.

**Umsetzung dieser Software:**
- **Zahlungsverteilung:** Eine Geldbuchung (Buchung mit einer Zeile auf einem Geldkonto) verteilt ihre Wirkung auf die Zeilen der ausgeglichenen Rechnung oder des Belegs im Verhältnis des gezahlten zum offenen Betrag. Teilzahlungen werden kumuliert verteilt, auch über Jahreswechsel, auf den Cent genau (größter Rest, die letzte Zahlung ergibt exakt den Beleg). Die Summe aller Wirkungen einer Geldbuchung ist immer gleich dem Geldfluss. Geldlose Buchungen (Abschreibung, Restbuchwert, Wertabgabe) zählen am Buchungstag; Skonto, Gutschrift und Verrechnung mindern die Basis der ausgeglichenen Buchung. Ein Storno mindert die Zeile des Originals; wird eine bereits ausgeglichene Buchung storniert, verteilt die Anwendung auf die Ersatzbuchung um oder meldet bei einem Storno ohne Ersatz einen Klärposten im Jahr der Zahlung; die Anteile früherer Jahre bleiben unverändert (spätere Buchungen ändern ein abgeschlossenes Jahr nie).
- **Klärposten statt Raten:** Was die Anwendung nicht sicher einer Zeile zuordnen kann, steht als Klärposten mit festem Grund (Zeile nicht eindeutig, Schlüssel fehlt, Überzahlung, Storno einer ausgeglichenen Buchung ohne Ersatz, Geringwertiges im falschen Jahr u. a.) und macht den Bericht unvollständig. Nicht abziehbare Beträge erscheinen nur in den Zeilen, die dafür eine Spalte haben (Geschenke, Bewirtung, Gewerbesteuer); sonst Klärposten.
- **Neutral:** § 13b-Umsatzsteuer und Vorsteuer sowie die Steuer auf den innergemeinschaftlichen Erwerb zählen **neutral** (Anleitung zur Anlage EÜR: die Vorsteuer gehört nicht in Zeile 58, in Zeile 17 steht nur die vereinnahmte Umsatzsteuer). Kleinunternehmer-Einnahmen stehen in Zeile 12.
- **10-Tage-Regel (§ 11 Abs. 1 Satz 2, Abs. 2 Satz 2 EStG):** Für Geldbuchungen zwischen dem 22.12. und dem 10.01. mit einer regelmäßig wiederkehrenden Kategorie oder einer Umsatzsteuerzahlung schlägt die Anwendung ein Zieljahr vor, **nie automatisch**. Erst die Bestätigung je Buchung mit dem Fälligkeitstag wirkt; Entscheidungen sind unveränderlich, ein Widerruf ist ein eigener Eintrag. Für die Umsatzsteuerzahlung nimmt die Anwendung als gesetzliche Fälligkeit den 10.01. ohne Verschiebung auf den nächsten Werktag (BFH X R 2/21); mit Dauerfristverlängerung bleibt bei monatlicher Voranmeldung nur die November-Voranmeldung als Vorschlag, bei vierteljährlicher keiner. Ob die Vorschläge zutreffen, klärt die Kanzlei.
- **Formularjahr:** Die Werte werden nach der Tabelle des gewählten Formularjahres gerechnet (Standard: Berichtsjahr). Für **2027** ist die Anlage EÜR noch nicht veröffentlicht (geprüft am 30.12.2026; der Vordruck 2026 erschien am 01.09.2026): Ohne ausdrücklich gewähltes Formularjahr rechnet die Anwendung 2027 nach dem Vordruck 2026 und sagt das in Bericht, Kurzauswertung, Anlagenverzeichnis und CSV; die Zeilen sind vor der Abgabe am Vordruck 2027 zu prüfen. Gibt es für ein Jahr auch das nicht, zeigt die Anwendung die Werte je EÜR-Schlüssel statt je Zeile und weist darauf hin; nie wird eine Zeile geraten. Für ein neues Formularjahr ist die Tabelle neu am Vordruck zu prüfen.
- **Festhalten:** „Als übermittelt markieren“ gibt es nur in der Oberfläche, erst nach dem Ende des Zeitraums (Umsatzsteuer-Sondervorauszahlung ausgenommen), mit Bestätigung und Hinweis auf die Vorerfassung. Die Anwendung rechnet unter Sperre neu und hält nur Werte fest, die dem angezeigten Hash entsprechen; die Werte (kanonisch, SHA-256) und die Quellbuchungen sind unveränderlich. Weichen die Werte nach einer späteren Buchung ab, zeigt die Anwendung „berichtigte Meldung nötig“ mit der Differenz je Zeile; eine Berichtigung ist ein neuer Eintrag mit Verweis. Das ist ein Merker, keine Übermittlung.
- **Kurzauswertung:** Einnahmen und Ausgaben je Kategorie und Monat mit Vorjahr, Summe gleich dem Überschuss der EÜR (centgenau), nach Zahlung. Die BWA ist eine eigene Auswertung (§ 34).
- **Prüferexport:** `steuermeldungen.csv`, `euer_jahreszuordnung.csv`, `anlagen.csv` und `anlagen_ereignisse.csv` (siehe `liesmich.txt`).

**Grenzen:** Kleinunternehmer-Status und Zeiträume stammen aus den aktuellen Einstellungen; ein späterer Wechsel wirkt auf alle Jahre (festgehaltene Meldungen zeigen die Abweichung). Keine Übermittlung (ELSTER), kein PDF des amtlichen Vordrucks (nur ein eigenes PDF mit den Werten), keine Gewinnermittlung nach Bilanz. Offene Fragen an die Kanzlei: Zuordnung von Software und Bankgebühren (Zeilen 51 und 61), Behandlung der § 13b- und Erwerbsteuer in den Zeilen 17 und 58, Verteilung von Teilzahlungen auf mehrere Steuersätze (Anwendung: anteilig), Altbestand (Restbuchwert und Restmonate) und die 10-Tage-Vorschläge. Dies ist keine Rechts- oder Steuerberatung.

**Quellen:** [§ 11 EStG](https://www.gesetze-im-internet.de/estg/__11.html) · [§ 4 EStG](https://www.gesetze-im-internet.de/estg/__4.html) · Anlage EÜR 2026 mit Anleitung (BMF-Schreiben vom 01.09.2026, IV C 6 - S 2142/00024/010/001) · BFH X R 2/21 (Fälligkeit der Umsatzsteuer-Vorauszahlung im Januar)
**Stand:** 2026-11-30


## 32. Umsatzsteuer-Werte und Zusammenfassende Meldung

**Kurzregel:** Die Anwendung rechnet aus dem Journal die **Werte der Umsatzsteuer-Voranmeldung** je Zeitraum (Kennzahlen und Zeilen des Vordrucks USt 1 A 2026, für 2027 daraus übernommen und noch ungeprüft), die Sondervorauszahlung und die **Werte der Zusammenfassenden Meldung** mit einer CSV-Datei für den Import im Portal. Sie **übermittelt nichts**. Die Werte sind eine Vorerfassung; verbindlich ist die Buchführung der Kanzlei.

**Rechtsgrundlagen und Quellen:**
- Vordruckmuster USt 1 A, USt 1 H, USt 1 E 2026 (BMF-Schreiben vom 29.12.2025, III C 3 - S 7344/00039/007/036, Vordruck Dezember 2025): Kennzahlen und Zeilen am Vordruck bestätigt (Zeilen 13 und 14 Kennzahlen 81 und 86 einschließlich unentgeltlicher Wertabgaben, Zeile 49 Kennzahl 39 Sondervorauszahlung, Zeile 50 Kennzahl 83, USt 1 H Zeile 9 Kennzahl 38). Die Bemessungsgrundlagen stehen laut Anleitung „in vollen Euro“, die Steuer mit Cent.
- Vordruckmuster USt 1 A, USt 1 H, USt 1 E 2027 (BMF-Schreiben vom 18.12.2026, veröffentlicht am 22.12.2026; gelesen in der [Wiedergabe bei DATEV](https://www.datev.de/web/de/berufsgruppenuebergreifend/nachrichten/ndsr/steuern/Muster-Vordrucke-Umsatzsteuer-Voranmeldungs-und-Vorauszahlungsverfahren-2027) am 30.12.2026, Aktenzeichen dort uneinheitlich angegeben): Inhaltlich geändert ist nur der Durchschnittssatz für Land- und Forstwirte in Zeile 18, den die Anwendung nicht abbildet; die übrigen Änderungen dienen der zeitlichen Anpassung oder sind redaktionell. Die amtliche ELSTER-Anleitung zur UStVA 2027 beschreibt die verwendeten Zeilen wie 2026, nennt aber keine Kennzahlen. Das **PDF des Vordrucks lag bei der Prüfung nicht vor**; die Tabelle 2027 ist deshalb als „ungeprüft“ gekennzeichnet, und der Bericht weist darauf hin.
- § 18a UStG: Die ZM ist bis zum **25. Tag** nach Ablauf des Meldezeitraums abzugeben; vierteljährlich, wenn die Warenlieferungen weder im laufenden noch in einem der vier vorangegangenen Quartale 50.000 Euro überschritten haben; die Meldung nennt je Erwerber die USt-IdNr. und die Summe der Bemessungsgrundlagen (Absatz 7); ein Kleinunternehmer meldet nicht (Absatz 4). Minderungen zählen im Meldezeitraum ihrer Buchung (§ 18a Abs. 7 Satz 2 i. V. m. § 17 UStG sinngemäß; Berichtigung nach Absatz 10 innerhalb eines Monats).
- § 47 Abs. 1 UStDV: Die Sondervorauszahlung beträgt **ein Elftel** der Summe der Vorauszahlungen des Vorjahres.
- ELSTER-Hilfe „Import von Meldelisten zur Zusammenfassenden Meldung“ (CSV-Version 3.0, Excel-Version 3.2.1): Aufbau der Datei.

**Umsetzung dieser Software:**
- **Werte:** Je Zeitraum (Monat oder Quartal, je Geschäftsjahr gewählt; Dauerfristverlängerung je Jahr) summiert die Anwendung die Kennzahl-Zeilen des Journals nach Buchungsdatum (Soll- oder Ist-Versteuerung folgt der Buchung) und rechnet Zeilen 37, 45, 48, 49 und 50 nach der Tabelle des Vordrucks. Bemessungsgrundlagen werden auf **volle Euro abgeschnitten** (der Cent-Wert steht daneben), die Steuer bleibt in Cent. **Die Rundungsrichtung ist amtlich nicht belegt** (der Vordruck verlangt nur volle Euro); sie ist als „ungeprüft“ gekennzeichnet und mit der Kanzlei zu klären. Kennzahl 39 gibt es nur bei monatlicher Voranmeldung mit Dauerfristverlängerung im Dezember.
- **Fristen:** Fälligkeit der Voranmeldung am 10. Tag nach Zeitraumende (mit Dauerfristverlängerung einen Monat später), der Sondervorauszahlung am 10.02., der ZM am 25. Tag; fällt ein Termin auf ein Wochenende oder einen bundeseinheitlichen Feiertag, rückt er auf den nächsten Werktag (§ 108 Abs. 3 AO). **Landesfeiertage berücksichtigt die Anwendung nicht** und weist darauf hin. Die Fristhinweise gehören zu den Pflichtbenachrichtigungen bei eingeschalteter Buchhaltung (nie mit Beträgen).
- **Offene Punkte der Werte:** Bei Ist-Versteuerung meldet die Anwendung die Umsätze der Kennzahlen 45 und 60 vorläufig nach dem Rechnungsdatum und kennzeichnet das (`IST_TIMING_UNRESOLVED`); der richtige Zeitpunkt ist mit der Kanzlei zu klären. Umsätze von Kleinunternehmern nach § 19 UStG (Zeile 23, Kennzahl 48) weist die Anwendung **nicht aus** und sagt es im Bericht. Je Rechnung weist sie auf Kennzahl 21 und 41 hin, wenn der Leistungszeitraum in einem anderen Zeitraum liegt als die Rechnung (nach der Anleitung zum Vordruck gehört 21 in den Zeitraum der Ausführung, 41 in den der Rechnungsausstellung, spätestens in den Folgemonat). Forderungsausfälle (Kennzahlen 50 und 37) und Dreiecksgeschäfte (Kennzahl 42) bildet sie nicht ab.
- **ZM:** Kennzahl 41 wird „L“ (Lieferung), Kennzahl 21 „S“ (sonstige Leistung); die USt-IdNr. stammt aus dem Kundensnapshot der Rechnung; Griechenland meldet unter „EL“. Eine fehlende oder ungültige USt-IdNr. ist ein **Klärposten**, die Zeile bleibt aus den Werten heraus und die CSV-Datei wird nicht erzeugt. Beträge in ganzen Euro (abgeschnitten, ungeprüft), Zeilen mit null Euro entfallen, höchstens 1.500 Zeilen. Die Datei ist UTF-8 ohne Byte-Order-Mark mit den Kopfzeilen `#v3.0` und `#ve3.2.1` und Komma als Trennzeichen; das Zeilenende schreibt die Hilfe nicht vor (Beispiel: LF, ungeprüft). Der Meldezeitraum folgt § 18a Abs. 8 UStG (Lieferung: das frühere von Rechnungsdatum und Ende des Monats nach der Lieferung; sonstige Leistung: Zeitraum der Ausführung); Hinweise nennen Rechnungen, deren Leistungszeitpunkt fehlt oder abweicht. Überschreiten die Lieferungen im Quartal 50.000 Euro, warnt die Anwendung mit dem Monat, ab dem monatlich zu melden ist. Die **Anzeige nach § 18a Abs. 3 UStG** (monatliche Meldung sonstiger Leistungen) und Dreiecksgeschäfte sind nicht abgebildet.
- **Festhalten und Abweichung** wie in § 31. Eine als übermittelt markierte Meldung einer Voranmeldung trägt die Kennzahl 10 (Berichtigung), wenn sie eine frühere ersetzt. Die Sondervorauszahlung lässt sich nach dem Sperren des Jahres nur mit Pflichtbegründung ändern (abweichende Festsetzung des Finanzamts).
- **Rechner:** Alle Summen laufen in JavaScript/BigInt, nie als Datenbanksumme über int4; Beträge sind auf int4 begrenzt.

**Grenzen:** Kleinunternehmer-Status, Voranmeldungs- und ZM-Zeitraum stammen aus den aktuellen Einstellungen; ein späterer Wechsel wirkt auf alle Jahre (festgehaltene Meldungen zeigen die Abweichung). Die Sondervorauszahlung wird nur in vollen Euro erfasst (Vordruck: volle Euro). Keine Übermittlung an ELSTER oder das BZSt, kein PDF des amtlichen Vordrucks, kein Formularjahr außer 2026 und 2027 (2027 ist noch am Vordruck selbst zu vergleichen). Dies ist keine Rechts- oder Steuerberatung.

**Quellen:** [§ 18a UStG](https://www.gesetze-im-internet.de/ustg_1980/__18a.html) · [§ 13 UStG](https://www.gesetze-im-internet.de/ustg_1980/__13.html) · [§ 47 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__47.html) · Muster der Vordrucke im Umsatzsteuer-Voranmeldungs- und -Vorauszahlungsverfahren 2026 (BMF-Schreiben vom 29.12.2025) · [ELSTER-Hilfe: Import von Meldelisten zur Zusammenfassenden Meldung](https://www.elster.de/eportal/helpGlobal?themaGlobal=zmdo_import_eop)
**Stand:** 2026-11-30

## 33. Einnahmen ohne eigene Rechnung

**Kurzregel:** Auch Umsätze, deren Rechnung ein anderes Programm oder ein Marktplatz ausgestellt hat, und Erträge ohne Rechnung gehören vollständig in Umsatzsteuer und EÜR. Die Anwendung stellt dafür **keine Rechnung aus**, vergibt keine Nummer aus dem eigenen Kreis und ändert die fremde Datei nicht.

**Rechtsgrundlagen und Umsetzung:**
- **Aufbewahrung (§ 147 AO, § 14b UStG, GoBD):** Die Originaldatei liegt unverändert mit SHA-256 im Archiv, wird wöchentlich geprüft und steht im Prüferexport. Änderungen stehen im Änderungsprotokoll, gebuchte Einnahmen lassen sich nur per Storno im Journal öffnen.
- **Zeitpunkt der Umsatzsteuer (§ 13 Abs. 1 Nr. 1, § 20 UStG):** Bei Ist-Versteuerung entsteht die Steuer mit der Zahlung, bei Soll-Versteuerung mit der Leistung. **[ungesichert]** Die Anwendung bucht bei Soll-Versteuerung wie bei eigenen Rechnungen auf das **Rechnungsdatum**. Liegen Leistung und Rechnung in verschiedenen Zeiträumen, ist der Zeitraum mit der Kanzlei zu klären.
- **Zufluss (§ 11 EStG):** Die EÜR zählt die Einnahme im Jahr der Zahlung.
- **Steuerfälle:** § 13b UStG (Kunde schuldet die Steuer), innergemeinschaftliche Lieferung (§ 4 Nr. 1 Buchst. b, § 6a UStG) und Leistung (§ 3a Abs. 2 UStG), Ausfuhr (§ 4 Nr. 1 Buchst. a, § 6 UStG), Leistung an Unternehmen außerhalb der EU und § 19 UStG nutzen dieselben Steuerschlüssel wie eigene Rechnungen. Für die ZM (§ 18a UStG) braucht es die USt-IdNr. des Kunden. Ob die Voraussetzungen und Nachweise vorliegen (Beleg- und Buchnachweis), prüft die Anwendung nicht.
- **Verkauf über einen Marktplatz (§ 10 Abs. 1 UStG):** Entgelt ist der volle Verkaufspreis, nicht die um Gebühren gekürzte Auszahlung; die Gebühr ist eine eigene Eingangsleistung (bei ausländischen Anbietern oft § 13b UStG). **[ungesichert]** Verkauft der Marktplatz in eigenem Namen (Kommission, § 3 Abs. 3 UStG) oder gilt er als Lieferer (§ 3 Abs. 3a UStG), ist der Umsatz ein anderer. Die Anwendung erkennt das nicht. Einbehaltene Gebühren verrechnet sie nicht: Bei Ist-Versteuerung (§ 13 Abs. 1 Nr. 1 Buchst. b UStG) fehlt die Steuer auf den einbehaltenen Teil, bis er als Zahlung eingetragen ist.
- **Zinsen (§ 4 Nr. 8 Buchst. a UStG):** **[ungesichert]** werden ohne Umsatzsteuer und **ohne Kennzahl** gebucht. Ob steuerfreie Umsätze aus Kreditgewährung in der Voranmeldung anzugeben sind (Kennzahl 48), ist mit der Kanzlei zu klären.
- **Zuschuss und Erstattung (§ 1 Abs. 1 Nr. 1, § 10 Abs. 1 UStG):** Ein echter Zuschuss ohne Gegenleistung ist kein Umsatz. **[ungesichert]** Die Abgrenzung zum Entgelt (auch von dritter Seite) entscheidet der Einzelfall; der Anwender wählt den Steuerfall. Auch ob ein Zuschuss einkommensteuerfrei ist, prüft die Anwendung nicht: Sie bucht ihn als Betriebseinnahme.
- **Umsatzgrenze (§ 19 UStG):** Verkäufe zählen mit, Einnahmen ohne Leistungsaustausch nicht. **[ungesichert]** Welche steuerfreien Umsätze außer Betracht bleiben, bildet die Anwendung nicht im Einzelnen ab.
- **Korrektur (§ 17 UStG):** nur zu einer gebuchten, unbezahlten Einnahme, als eigener Beleg im Zeitraum der Korrektur.
- **Doppelter Umsatz:** Dieselbe eigene Rechnung (Nummer und Betrag) lässt sich nicht noch einmal buchen; Ähnliches verlangt eine ausdrückliche Bestätigung.

**Prüfstand:** Die Buchungen sind mit Beispielzahlen für Voranmeldung, ZM und EÜR getestet. Die Normtexte wurden beim Verfassen dieses Abschnitts **nicht erneut an der Quelle gelesen**; die Zuordnung ist vor verbindlicher Nutzung mit der Kanzlei abzustimmen. Dies ist keine Rechts- oder Steuerberatung.

**Quellen (zum Nachlesen):** [§ 3 UStG](https://www.gesetze-im-internet.de/ustg_1980/__3.html) · [§ 4 UStG](https://www.gesetze-im-internet.de/ustg_1980/__4.html) · [§ 10 UStG](https://www.gesetze-im-internet.de/ustg_1980/__10.html) · [§ 13 UStG](https://www.gesetze-im-internet.de/ustg_1980/__13.html) · [§ 13b UStG](https://www.gesetze-im-internet.de/ustg_1980/__13b.html) · [§ 17 UStG](https://www.gesetze-im-internet.de/ustg_1980/__17.html) · [§ 18a UStG](https://www.gesetze-im-internet.de/ustg_1980/__18a.html) · [§ 19 UStG](https://www.gesetze-im-internet.de/ustg_1980/__19.html) · [§ 11 EStG](https://www.gesetze-im-internet.de/estg/__11.html) · [§ 147 AO](https://www.gesetze-im-internet.de/ao_1977/__147.html)
**Stand:** 2026-12-31

## 34. BWA und Gewinn- und Verlustrechnung

**Kurzregel:** BWA und GuV sind **vorläufige Auswertungen aus dem Journal**, kein Jahresabschluss. Sie zählen nach dem Datum der Buchung, nicht nach der Zahlung. Jede Ansicht, jedes PDF und jede CSV trägt diesen Hinweis.

**Rechtsgrundlagen:**
- **BWA:** Es gibt keine gesetzliche Form. Der Aufbau folgt der verbreiteten Form Nr. 1 (kurzfristige Erfolgsrechnung).
- **GuV (§ 275 Abs. 2 HGB):** Gliederung nach dem Gesamtkostenverfahren mit den Posten 1 bis 17 in der vorgeschriebenen Reihenfolge. § 275 HGB gilt für Kapitalgesellschaften. Wer den Gewinn nach § 4 Abs. 3 EStG ermittelt, gibt eine EÜR ab und braucht keine GuV.
- **Vorjahr (§ 265 Abs. 2 HGB):** Zu jedem Posten steht der Betrag des vorhergehenden Geschäftsjahres.
- **Abgrenzung zur EÜR (§ 11 EStG):** siehe § 31. Die EÜR zählt Zahlungen einschließlich Umsatzsteuer, BWA und GuV zählen netto nach Buchungsdatum.

**Umsetzung dieser Software:**
- **Ein Datenbestand:** BWA, GuV und Summen und Salden lesen dieselben Journalzeilen. Alle Erfolgskonten zählen. Die Zeile folgt aus dem Nummernbereich des Kontos in SKR03 oder SKR04 (`src/domain/accounting/report/bwa/ranges.ts`). Konten ohne Bereich stehen sichtbar als „Noch nicht zugeordnet“ und zählen im Ergebnis mit. Tests sichern, dass alle drei Auswertungen dasselbe Ergebnis haben.
- **Abgleich mit der EÜR:** Die Jahresansicht führt vom Ergebnis der BWA zum Überschuss der EÜR, mit einer Zeile je Ursache. Ein nicht erklärbarer Betrag steht als eigener Rest und wird nicht verteilt.
- **Hinweise:** offene Buchungen, nicht gebuchte Abschreibung, laufender Zeitraum, fehlende Abgrenzungen.
- **Versand an die Steuerberatung:** nur an die vom Inhaber hinterlegte Adresse, von Hand nach Vorschau oder monatlich, wenn der Inhaber das einschaltet. Die Offenen Posten nennen Kunden und Lieferanten mit Namen. Ob der Versand per E-Mail dafür genügt (Transportverschlüsselung), ist mit der Kanzlei zu klären.

**[ungesichert]** Die Zuordnung stützt sich auf ältere Beschreibungen der Kontenrahmen (SKR03 Stand 02/2011, SKR04 Stand 2008) und einen Musterausdruck, nicht auf die aktuelle Fassung des Herausgebers. „Sonstige Erträge“ stehen im SKR03 (2700) im neutralen Ergebnis, im SKR04 (4830) bei den sonstigen betrieblichen Erlösen, so wie in den Quellen. Die Kanzlei kann einzelne Konten anders einordnen.

**Grenzen:** keine Abschlussbuchungen, keine Bilanz, kein Umsatzkostenverfahren, keine Erleichterungen nach Größenklassen. Dies ist keine Rechts- oder Steuerberatung.

**Quellen:** [§ 275 HGB](https://www.gesetze-im-internet.de/hgb/__275.html) · [§ 265 HGB](https://www.gesetze-im-internet.de/hgb/__265.html) · [§ 4 EStG](https://www.gesetze-im-internet.de/estg/__4.html) · [§ 11 EStG](https://www.gesetze-im-internet.de/estg/__11.html) · [Kontenrahmenbeschreibung SKR 03 (Stand 02/2011)](https://www.steuerschroeder.de/Kontenrahmenbeschreibung-SKR03.pdf) · [Kontenrahmenbeschreibung SKR 04 (2008)](https://silo.tips/download/kontenrahmenbeschreibung-2008-skr-04) · [Musterausdruck einer BWA](https://www.hans-stb.de/fileadmin/hans/downloads/hans_partner-musterauswertung_rechnungswesen.pdf) · [Lexware Office: BWA für Bilanzierer](https://help.lexware.de/de-form/articles/548002-die-bwa-fur-bilanzierer)
**Stand:** 2027-01-01

---

*Ende COMPLIANCE.md — Stand 2026-11-30. Ohne Gewähr. Keine Steuer-/Rechtsberatung.*
