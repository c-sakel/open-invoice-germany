// @vitest-environment jsdom
/** Kasten "Das steht an": Anzahl, Text und Ziel je Punkt, ein Hauptknopf, leerer Zustand. */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TodoList, todoText } from "@/components/dashboard/TodoList";

afterEach(cleanup);

describe("TodoList", () => {
  it("leer: Alles erledigt, kein Knopf", () => {
    render(<TodoList items={[]} />);
    expect(screen.getByText("Alles erledigt")).toBeTruthy();
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });

  it("je Punkt Anzahl und Knopf; nur der erste Knopf ist der Hauptknopf", () => {
    render(
      <TodoList
        items={[
          { key: "RECEIPTS_BOOK", count: 2 },
          { key: "PAYMENTS", count: 1 },
        ]}
      />,
    );
    const links = screen.getAllByRole("link");
    expect(links.map((l) => [l.getAttribute("aria-label"), l.getAttribute("href")])).toEqual([
      ["Belege buchen: Buchen", "/eingang"],
      ["Zahlung zuordnen: Zuordnen", "/bankabgleich"],
    ]);
    expect(links[0]?.className).not.toBe(links[1]?.className);
    expect(document.querySelector('[data-todo="RECEIPTS_BOOK"]')?.textContent).toContain("2");
  });

  it("Umsatzsteuer: Zeitraum, Frist, weitere offene; Sondervorauszahlung führt zur ausführlichen Seite", () => {
    const vat = { kind: "USTVA", year: 2026, period: "Q1", due: "2026-04-10", overdue: true } as const;
    expect(todoText({ key: "VAT_RETURN", count: 2, vat })).toEqual({ title: "Umsatzsteuer 1. Quartal 2026", hint: "Frist war am 10.04.2026, dazu 1 weitere", action: "Vorbereiten", href: "/buchhaltung/umsatzsteuer?year=2026&period=Q1", alert: true });
    expect(todoText({ key: "VAT_RETURN", count: 1, vat: { ...vat, overdue: false } }).hint).toBe("Abgabe bis 10.04.2026");
    expect(todoText({ key: "VAT_RETURN", count: 1, vat: { ...vat, kind: "SVZ", period: "SVZ" } })).toMatchObject({ title: "Sondervorauszahlung 2026", href: "/buchhaltung/auswertungen/umsatzsteuer?year=2026" });
  });

  it("Kasse: zählen, bei Minus prüfen", () => {
    const cash = { id: "k1", name: "Ladenkasse", balanceCents: 10_000, lastEntryDay: "2026-05-02" };
    expect(todoText({ key: "CASH", count: 1, cash })).toMatchObject({ action: "Zählen", href: "/buchhaltung/kasse/k1", alert: false });
    expect(todoText({ key: "CASH", count: 1, cash: { ...cash, balanceCents: -5 } })).toMatchObject({ action: "Prüfen", alert: true });
  });
});
