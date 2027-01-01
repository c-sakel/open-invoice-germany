import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));
vi.mock("@/app/actions/cost-centers", () => ({}));

import { CostCenterPicker } from "@/components/cost-center/CostCenterPicker";
import { costCenterField } from "@/components/cost-center/cost-center-ui";
import { readCostCenterReportParams } from "@/components/cost-center/report-ui";
import { kost1Value } from "@/domain/cost-center/label";

const options = [{ id: "a", label: "100 Werkstatt", archived: false }, { id: "b", label: "Alt", archived: true }];

describe("KOST1", () => {
  it("Nummer vor Name, nur sichere Zeichen, höchstens 36", () => {
    expect(kost1Value(null)).toBeNull();
    expect(kost1Value({ number: "0100", name: "Werkstatt" })).toBe("0100");
    expect(kost1Value({ number: null, name: "Bäckerei Größe/Süd" })).toBe("Baeckerei Groesse_Sued");
    expect(kost1Value({ number: null, name: "=SUMME(A1)" })).toBe("_SUMME_A1_");
    expect(kost1Value({ number: null, name: "x".repeat(60) })).toHaveLength(36);
  });
});

describe("Oberfläche", () => {
  it("ohne Kostenstellen erscheint kein Feld", () => {
    expect(renderToStaticMarkup(<CostCenterPicker kind="INVOICE" docId="r" current={null} options={[]} />)).toBe("");
    expect(costCenterField("costCenterId", [])).toEqual([]);
  });
  it("Auswahl mit Vorschlag nur, solange nichts gewählt ist; nie ein archivierter Vorschlag", () => {
    const html = (current: string | null, suggestion: string) => renderToStaticMarkup(<CostCenterPicker kind="RECEIPT" docId="r" current={current} options={options} suggestion={suggestion} />);
    expect(html(null, "a")).toContain("Vorschlag: 100 Werkstatt");
    expect(html("b", "a")).not.toContain("Vorschlag");
    expect(html(null, "b")).not.toContain("Vorschlag");
    expect(html("b", "a")).toContain("Alt (archiviert)");
  });
  it("Adresszeile der Auswertung: Unbekanntes fällt auf das Jahr zurück", () => {
    expect(readCostCenterReportParams({ zeitraum: "quatsch", von: "gestern" }).query).toEqual({ period: "year", from: undefined, to: undefined });
    expect(readCostCenterReportParams({ zeitraum: "monat", von: "2092-03-01", bis: "2092-03-05" })).toEqual({ params: { zeitraum: "monat", von: "2092-03-01", bis: undefined }, query: { period: "month", from: "2092-03-01", to: undefined } });
  });
});
