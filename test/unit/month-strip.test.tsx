import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MonthStrip } from "@/components/dashboard/MonthStrip";
import { monthStrip } from "@/components/dashboard/month-strip";

const period = (month: number, over: Partial<{ status: "OPEN" | "CLOSED"; openTasks: number; blockedTasks: number; unbookedDocuments: number; openBankTransactions: number; missingReceipts: number }> = {}) => ({
  month, status: "OPEN" as const, openTasks: 0, blockedTasks: 0, unbookedDocuments: 0, openBankTransactions: 0, missingReceipts: 0, ...over,
});
const year = (over: Record<number, Parameters<typeof period>[1]> = {}) => Array.from({ length: 12 }, (_, i) => period(i + 1, over[i + 1]));
const states = (d: ReturnType<typeof monthStrip>) => d.cells.map((c) => c.state[0]).join("");

describe("monthStrip", () => {
  it("nennt nur, was ab dem Beginn lückenlos fertig ist", () => {
    const d = monthStrip(year({ 11: { openBankTransactions: 2, missingReceipts: 1 } }), 2026, { year: 2026, month: 12 }, { year: 2026, month: 9 });
    expect(states(d)).toBe("BBBBBBBBDDOC");
    expect(d.headline).toBe("Dein Buch ist bis Oktober fertig");
    expect(d.cells[10]?.open).toBe(3);
  });
  it("Beleg mit wartender Buchungsaufgabe zählt einmal; geschlossener Monat ist fertig", () => {
    const d = monthStrip(year({ 1: { status: "CLOSED", openBankTransactions: 5 }, 2: { unbookedDocuments: 2, openTasks: 1, blockedTasks: 1 } }), 2026, { year: 2026, month: 3 }, null);
    expect(states(d)).toBe("DOCFFFFFFFFF");
    expect(d.cells[1]?.open).toBe(2);
    expect(d.headline).toBe("Dein Buch ist bis Januar fertig");
  });
  it("noch nichts fertig, gerade begonnen, ganzes Vorjahr fertig", () => {
    expect(monthStrip(year({ 1: { unbookedDocuments: 1 } }), 2026, { year: 2026, month: 2 }, null).headline).toBe("Im Januar ist noch 1 Punkt offen");
    expect(monthStrip(year(), 2026, { year: 2026, month: 9 }, { year: 2026, month: 9 }).headline).toBe("Dein Buch 2026");
    expect(monthStrip(year(), 2025, { year: 2026, month: 1 }, null).headline).toBe("Dein Buch 2025 ist fertig");
  });
  it("Belege ohne Datum: nichts heisst fertig, der Hinweis nennt die Anzahl", () => {
    const d = monthStrip(year(), 2025, { year: 2026, month: 1 }, null, 5);
    expect(d.headline).toBe("Dein Buch 2025");
    expect(renderToStaticMarkup(<MonthStrip data={d} />)).toContain("5 Belege haben noch kein Datum und fehlen hier.");
  });
  it("jeder Monat trägt seinen Stand auch als Text", () => {
    const html = renderToStaticMarkup(<MonthStrip data={monthStrip(year({ 1: { unbookedDocuments: 4 } }), 2026, { year: 2026, month: 2 }, null)} />);
    expect(html).toContain("Januar: 4 offen");
    expect(html).toContain("Februar: läuft");
  });
});
