import Link from "next/link";
import { PageContainer } from "@/components/PageContainer";
import { CsvImportForm } from "@/components/import/CsvImportForm";

export const dynamic = "force-dynamic";

export default function ProdukteImportPage() {
  return (
    <PageContainer width="form">
      <div className="space-y-6">
        <div className="flex flex-col items-start gap-0.5">
          <Link href="/produkte" className="text-sm text-ink-muted hover:text-ink">
            ← Produkte
          </Link>
          <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Produkte importieren</h1>
        </div>
        <div className="space-y-2 text-sm text-ink-soft">
          <p>Pflichtspalten: Bezeichnung, Nettopreis (z. B. 95,00). Optional: Artikelnummer, Beschreibung, Einheit, Steuersatz, Steuerkategorie, Differenzbesteuerung, Preis ist Endpreis (ja/nein).</p>
          <p>Kleinunternehmer (§ 19 UStG): In der Preisspalte stehen deine Endpreise. Sie erscheinen unverändert auf den Belegen.</p>
          <p>Bestehende Datensätze werden nicht geändert; die Datei wird erst nach der Vorschau und ohne Fehler importiert (alle Zeilen oder keine). Die Datei selbst wird nicht gespeichert. Höchstens 2 MB und 2.000 Zeilen, UTF-8 oder Windows-1252, Trennzeichen Semikolon oder Komma.</p>
          <p>
            <a href="/api/imports/products" download className="underline underline-offset-2">
              Vorlage herunterladen
            </a>
          </p>
        </div>
        <CsvImportForm resource="products" noun="Produkte" listHref="/produkte" />
      </div>
    </PageContainer>
  );
}
