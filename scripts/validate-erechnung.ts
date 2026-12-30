/**
 * Validiert eine E-Rechnung gegen die OFFIZIELLEN Schematron-Regeln — in purem
 * Node via SaxonJS (xslt3), ohne Java. Erkennt automatisch UBL (XRechnung) oder
 * CII (ZUGFeRD/Factur-X) und wählt die passenden Schematrons:
 *   - UBL: EN-16931-UBL (ConnectingEurope) + XRechnung-CIUS (KoSIT-Konfig)
 *   - CII: EN-16931-CII (KoSIT-Konfig)
 *
 * Aufruf:
 *   npm run validate:erechnung                # alle 46 Fixtures (91 XML: base nur UBL) erzeugen + prüfen
 *   npm run validate:erechnung -- pfad/zur.xml
 *
 * Exit 0 = bestanden, 1 = Verletzung(en). Schematrons landen in validation/.cache
 * (gitignored). Für KoSIT-Schematrons (XRechnung-CIUS, CII) wird `unzip` benötigt.
 */
import { execSync } from "node:child_process";
import { mkdirSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = path.join(ROOT, "validation", ".cache");

const EN16931_UBL_XSLT = path.join(CACHE, "EN16931-UBL-validation.xslt");
const EN16931_UBL_URL =
  "https://raw.githubusercontent.com/ConnectingEurope/eInvoicing-EN16931/validation-1.3.13/ubl/xslt/EN16931-UBL-validation.xslt";

const KOSIT_DIR = path.join(CACHE, "kosit");
const KOSIT_ZIP = path.join(CACHE, "kosit-config.zip");
const KOSIT_URL =
  "https://github.com/itplr-kosit/validator-configuration-xrechnung/releases/download/release-2024-06-20/validator-configuration-xrechnung_3.0.2_2024-06-20.zip";
const XRECHNUNG_UBL_XSLT = path.join(KOSIT_DIR, "resources", "xrechnung", "3.0.2", "xsl", "XRechnung-UBL-validation.xsl");
const EN16931_CII_XSLT = path.join(KOSIT_DIR, "resources", "cii", "16b", "xsl", "EN16931-CII-validation.xsl");

async function download(url: string, dest: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download fehlgeschlagen (HTTP ${res.status}): ${url}`);
  writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

async function ensureKosit(): Promise<boolean> {
  if (existsSync(EN16931_CII_XSLT)) return true;
  try {
    if (!existsSync(KOSIT_ZIP)) await download(KOSIT_URL, KOSIT_ZIP);
    mkdirSync(KOSIT_DIR, { recursive: true });
    execSync(`unzip -oq "${KOSIT_ZIP}" -d "${KOSIT_DIR}"`, { stdio: "pipe" });
    return existsSync(EN16931_CII_XSLT);
  } catch {
    return false;
  }
}

function runSchematron(xsltPath: string, xmlPath: string, label: string): string[] {
  const svrl = path.join(CACHE, "report.svrl.xml");
  execSync(`node_modules/.bin/xslt3 -xsl:"${xsltPath}" -s:"${xmlPath}" -o:"${svrl}"`, { cwd: ROOT, stdio: "pipe" });
  const report = readFileSync(svrl, "utf8");
  const errors: string[] = [];
  for (const block of report.split("<svrl:failed-assert").slice(1)) {
    const flag = block.match(/flag="([^"]*)"/)?.[1] ?? "fatal";
    if (flag === "warning") continue;
    const text = (block.match(/<svrl:text>([\s\S]*?)<\/svrl:text>/)?.[1] ?? "").replace(/\s+/g, " ").trim();
    errors.push(`[${label}/${flag}] ${text.slice(0, 160)}`);
  }
  return errors;
}

/** Validiert eine einzelne Datei, gibt true bei Bestehen zurück (Ergebnis wird geloggt). */
async function validateFile(target: string): Promise<boolean> {
  const xml = readFileSync(target, "utf8");
  const isCII = xml.includes("CrossIndustryInvoice");
  const errors: string[] = [];
  const layers: string[] = [];

  if (isCII) {
    if (await ensureKosit()) {
      errors.push(...runSchematron(EN16931_CII_XSLT, target, "EN16931-CII"));
      layers.push("EN-16931-CII");
    } else {
      console.error("[validate] EN-16931-CII übersprungen — 'unzip' für die KoSIT-Konfiguration nötig.");
    }
  } else {
    if (!existsSync(EN16931_UBL_XSLT)) await download(EN16931_UBL_URL, EN16931_UBL_XSLT);
    errors.push(...runSchematron(EN16931_UBL_XSLT, target, "EN16931-UBL"));
    layers.push("EN-16931-UBL");
    if (await ensureKosit()) {
      errors.push(...runSchematron(XRECHNUNG_UBL_XSLT, target, "XRechnung"));
      layers.push("XRechnung-CIUS");
    } else {
      console.error("[validate] XRechnung-CIUS übersprungen — 'unzip' nötig.");
    }
  }

  if (errors.length === 0) {
    console.log(`✅ Schematron BESTANDEN (${layers.join(" + ") || "—"}) — ${path.basename(target)}`);
    return true;
  }
  console.error(`❌ Schematron: ${errors.length} Verletzung(en) in ${path.basename(target)}:`);
  for (const e of errors) console.error(`   - ${e}`);
  return false;
}

// Fixture-Set: alle 46 Fixtures (91 XML: base nur UBL), siehe scripts/generate-sample-xrechnung.ts.
const SAMPLE_NAMES = [
  "base",
  "line-discount",
  "doc-discount-two-rates",
  "charge",
  "skonto-two-terms",
  "cash",
  "credit-note-doc-discount", // Fix-Runde 1, Befund A
  "no-iban", // Fix-Runde 1, Befund B
  "card-48", // K2: Kartenzahlung faellt auf PaymentMeans-Code 1 zurueck
  "sepa-59", // K2: SEPA-Lastschrift faellt trotz IBAN auf PaymentMeans-Code 1 zurueck
  "sections", // Phase 4b (Task 4): Positionsbloecke (HEADING/TEXT/SUBTOTAL) + Artikelnummer/Langtext/Bestellnummer
  "credit-note-sections", // Fix-Welle (K1): Storno einer Rechnung mit Positionsbloecken
  "downpayment-386", // Phase 5 (Task 3): Abschlagsrechnung, InvoiceTypeCode 386
  "partial-percent", // Phase 5 (Task 3): Teilrechnung (PERCENT), InvoiceTypeCode 380
  "final-two-downpayments", // Phase 5 (Task 3): Schlussrechnung mit zwei abgesetzten Abschlaegen (BT-113/BT-115/BG-3 x2/BT-22)
  "final-two-downpayments-skonto", // Schlussrechnung mit Skonto auf dem Zahlbetrag (BT-20 ohne BASISBETRAG)
  "reverse-charge-ae", // Phase 12b (Task 6): Reverse Charge (§ 13b), Kategorie AE
  "ig-lieferung-k", // Phase 12b (Task 6): ig. Lieferung (§ 6a), Kategorie K, BG-14 (Leistungszeitraum)
  "ausfuhr-g", // Phase 12b (Task 6): Ausfuhrlieferung (§ 6), Kategorie G, Drittlandkunde
  "nicht-steuerbar-o", // Drittland-Dienstleistung (§ 3a UStG), Kategorie O, VATEX-EU-O (BR-O-*)
  "kleinunternehmer-e", // Phase 12b (Task 6): § 19 UStG, Kategorie E, Aussteller ohne USt-IdNr. (BT-32 statt BT-31)
  "differenz-e", // Phase 12b (Task 6): § 25a Differenzbesteuerung, Kategorie E (BR-S-05-Fix)
  "betreff-note", // Phase 13b (Task 5): Betreff als BT-22-Note mit Subjektcode BT-21 "AAI" (UNTDID 4451)
  "lieferanschrift-bg15", // Phase 14a (Task 5): eigene Lieferanschrift (BG-13/BG-15), Label (BT-70), LineTwo (BT-76)
  "credit-note-rest-storno", // Storno nach Teilgutschrift: Summenzeile je Steuersatz, ohne Zahlungsbedingungen
  "foreign-currency-usd", // Phase 16b: USD-Rechnung, BT-6 TaxCurrencyCode EUR + BT-111 (zweites TaxTotal)
  "foreign-currency-credit-note", // Phase 16b: Storno der USD-Rechnung (CreditNote, positives BT-111)
  "language-en-reverse-charge", // Phase 16b: Belegsprache en, BT-120 "Reverse charge", BT-20 englisch
  "endpoint-leitweg-0204", // Phase 17a: Kaeufer-Endpoint Leitweg-ID (0204), Verkaeufer 9930, BT-10 = Leitweg-ID
  "reverse-charge-bt47", // Phase 17a: AE ohne Kaeufer-USt-IdNr., BT-47 (BR-AE-02)
  "karte-54", // Phase 18e: Karte mit Kartendaten (BG-18, BR-DE-24)
  "lastschrift-59", // Phase 18e: Lastschrift mit Mandat (BG-19, BR-DE-25/30/31)
  "abo-verbrauch-subcent", // Phase 18f: BT-146 mit 5 Nachkommastellen, BG-26 Leistungszeitraum je Position
  "abo-verbrauch-subcent-storno", // Phase 18f: Storno dazu (CreditNote, positive Preise)
  "sammelrechnung-abo", // Sammelrechnung aus Abos: Bloecke, BG-26 je Position, BG-14 am Beleg
  "abo-im-voraus", // Abo im Voraus: BG-14 + BG-26 ohne BT-72
  "online-zahlung-bt20", // Online-Bezahllink: Satz am Ende von BT-20 nach den Skonto-Zeilen, BT-81 58 mit BG-17
  "online-68", // Zahlungsart ONLINE: BT-81 68 ohne BG-17
  "verbraucher-verzugshinweis", // Verzugshinweis (§ 286 Abs. 3 BGB) als letzte Zeile von BT-20 nach den Skonto-Zeilen
  "brutto-rundung-bt114", // Rundungsbetrag BT-114 aus Brutto-Eingabe: 1 x 9,99 brutto, BT-112 9,98, BT-115 9,99
  "brutto-rundung-bt114-bezahlt", // dieselbe Rechnung bezahlt: BT-113 9,99, BT-115 0 (BR-CO-16)
  "brutto-rundung-bt114-storno", // Storno dazu: CreditNote mit gespiegeltem Rundungsbetrag
  "brutto-gutschrift-ohne-bt114", // freistehende Gutschrift aus Brutto-Eingabe: kein Rundungsbetrag
  "brutto-rundung-bt114-teilgutschrift", // volle Teilgutschrift uebernimmt einen negativen Rundungsbetrag
  "satz-mit-komma", // Steuersatz 25,5 % (Finnland) neben 19 %, BT-119/BT-152 "25.5"
  "eigenes-konto-ansprechpartner", // Konto der Zahlungsmethode (BT-84/BT-86), BT-56, BT-9 ohne BT-20
];

async function main(): Promise<void> {
  mkdirSync(CACHE, { recursive: true });

  const explicitTarget = process.argv[2];
  if (explicitTarget) {
    const ok = await validateFile(explicitTarget);
    process.exit(ok ? 0 : 1);
  }

  // Optional: ERECHNUNG_SHARD="i/n" prueft nur jede n-te Datei (CI-Matrix); ohne Variable alle.
  const shardMatch = /^(\d+)\/(\d+)$/.exec(process.env.ERECHNUNG_SHARD ?? "");
  const shard = shardMatch ? { index: Number(shardMatch[1]), total: Number(shardMatch[2]) } : null;
  if (process.env.ERECHNUNG_SHARD && (!shard || shard.index < 1 || shard.index > shard.total)) {
    throw new Error(`ERECHNUNG_SHARD ungueltig: ${process.env.ERECHNUNG_SHARD} (erwartet i/n)`);
  }
  let allOk = true;
  let position = 0;
  for (const sample of SAMPLE_NAMES) {
    const formats = sample === "base" ? ["ubl"] : ["ubl", "cii"];
    for (const format of formats) {
      position += 1;
      if (shard && (position - 1) % shard.total !== shard.index - 1) continue;
      const target = path.join(CACHE, `sample-${sample}-${format}.xml`);
      execSync(`node_modules/.bin/tsx scripts/generate-sample-xrechnung.ts "${target}" "${sample}" "${format}"`, {
        cwd: ROOT,
        stdio: "inherit",
      });
      const ok = await validateFile(target);
      allOk = allOk && ok;
    }
  }
  process.exit(allOk ? 0 : 1);
}

main().catch((e) => {
  console.error((e as Error).message ?? e);
  process.exit(1);
});
