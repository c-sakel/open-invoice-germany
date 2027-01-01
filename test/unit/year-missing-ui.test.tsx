import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }), usePathname: () => "/buchhaltung/kasse" }));
vi.mock("@/app/actions/accounting", () => ({ createYearLikeLastAction: async () => ({ ok: true }) }));
vi.mock("@/app/actions/year-end", () => ({ setYearEndCheckAction: async () => ({ ok: true }) }));

const { RoleProvider } = await import("@/components/auth/RoleProvider");
const { YearMissing } = await import("@/components/accounting/cash/YearMissing");
const { ReportError } = await import("@/components/accounting/report/GateNotice");
const { yearEndText } = await import("@/components/year-end/year-end-text");
const { ACCOUNTING_ERROR_MESSAGES } = await import("@/domain/accounting/errors");
const { berlinYear } = await import("@/lib/berlin-time");

describe("Geschäftsjahr fehlt: ein Knopf statt eines Verweises", () => {
  it("Kassenbuch: Knopf für den Inhaber, für andere ein Satz", () => {
    const html = renderToStaticMarkup(<YearMissing year={2027} />);
    expect(html).toContain("2027 anlegen, alles wie 2026");
    expect(html).not.toContain("href=");
    const staff = renderToStaticMarkup(<RoleProvider role="MITARBEIT"><YearMissing year={2027} /></RoleProvider>);
    expect(staff).not.toContain("<button");
    expect(staff).toContain("Inhaber-Zugang");
  });

  it("Auswertung: Knopf nur beim laufenden oder nächsten Jahr, sonst die Meldung", () => {
    const year = berlinYear(new Date());
    const text = ACCOUNTING_ERROR_MESSAGES.FISCAL_YEAR_MISSING;
    expect(renderToStaticMarkup(<ReportError text={text} year={year} />)).toContain(`${year} anlegen, alles wie ${year - 1}`);
    expect(renderToStaticMarkup(<ReportError text={text} year={year - 3} />)).toContain(text);
    expect(renderToStaticMarkup(<ReportError text="Anderer Fehler" year={year} />)).not.toContain("<button");
  });

  it("Jahreswechsel: Punkt „Geschäftsjahr anlegen“ trägt den Knopf, bis das Jahr da ist", () => {
    expect(yearEndText({ key: "NEW_YEAR", count: 1, state: "OPEN", checkedOn: null, manual: false }, 2026, true).createYear).toBe(2027);
    expect(yearEndText({ key: "NEW_YEAR", count: 0, state: "DONE", checkedOn: null, manual: false }, 2026, true).createYear).toBeUndefined();
  });
});
