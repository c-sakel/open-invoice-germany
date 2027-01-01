# Bankverzeichnis `banks.json`

Herkunft: `blz.properties` aus dem Projekt hbci4java (https://github.com/hbci4j/hbci4java), Lizenz LGPL-2.1-or-later (`LGPL-2.1.txt`).
Stand des Abrufs: 1. Januar 2027.

Geändert: nur Bankleitzahl, Name, Ort, BIC und die FinTS-Adresse (PIN/TAN) sind übernommen, mehrfach genutzte Adressen stehen einmal im Feld `urls`, Adressen mit anderem Anschluss als 443 oder mit Anhängseln entfallen. Die Spalten je Bank: Bankleitzahl, Name, Ort, BIC, Platz der Adresse in `urls` (-1 = keine bekannt).

Die Datei ist eine Eingabehilfe. Sie ist nicht amtlich und kann veraltet sein, deshalb bleiben Bankleitzahl und Adresse im Formular änderbar.
