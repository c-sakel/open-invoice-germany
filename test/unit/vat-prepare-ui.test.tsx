// @vitest-environment jsdom
/** Umsatzsteuer vorbereiten: Zustand der Schritte, Schrittleiste und Abschluss der Monate der Reihe nach. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ close: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/app/actions/accounting", () => ({ closePeriodAction: mocks.close }));

import { ClosePeriodsPanel } from "@/components/accounting/report/ClosePeriodsPanel";
import { VatStepNav } from "@/components/accounting/report/VatStepNav";
import { monthsLabel, parseVatStep, vatEntryLines, vatStepStates, vatSummary } from "@/components/accounting/report/vat-prepare-ui";
import type { VatPreparation } from "@/domain/accounting/report/vat/prepare";
import type { VatReturnLine } from "@/domain/accounting/report/vat/report";

const PREP: VatPreparation = { months: [], unbookedDocuments: 2, waitingTasks: 0, blockedTasks: 1, openBankTransactions: 0, ignoredBankTransactions: 4, missingReceipts: 0, ended: true, earlierOpen: null };
const MONTHS = [1, 2, 3].map((month) => ({ year: 2026, month, closed: month === 1 }));

const line = (over: Partial<VatReturnLine>): VatReturnLine => ({ line: 1, kz: null, taxKz: null, text: "", kind: "BASE_TAX", baseEuro: null, taxCents: null, notReported: false, ...over }) as VatReturnLine;

beforeEach(() => {
  mocks.close.mockReset().mockResolvedValue({ ok: true });
  mocks.refresh.mockReset();
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});
afterEach(cleanup);

describe("Schritte", () => {
  it("Zustand aus den Zahlen; Ignoriertes zählt nicht als offen", () => {
    expect(vatStepStates(PREP, false)).toMatchObject({ belege: { state: "open", count: 3 }, zahlungen: { state: "done" }, vollstaendig: { state: "done" }, abgeben: { state: "none" }, abschliessen: { state: "none" } });
    expect(vatStepStates(PREP, true).abgeben).toEqual({ state: "done" });
  });
  it("Schritt aus der Adresse", () => {
    expect([undefined, "3", "6", "0", "7", "x", "-1", "33"].map(parseVatStep)).toEqual([1, 3, 6, 1, 1, 1, 1, 1]);
  });
  it("Schrittleiste: sechs Links, aktueller Schritt, offene Zahl im Namen", () => {
    render(<VatStepNav current={2} states={vatStepStates(PREP, false)} hrefFor={(s) => `/x?schritt=${s}`} />);
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(6);
    expect(links[0]?.getAttribute("aria-label")).toBe("Schritt 1: Belege buchen, 3 offen");
    expect(links[1]?.getAttribute("aria-current")).toBe("step");
    expect(links[5]?.getAttribute("href")).toBe("/x?schritt=6");
  });
  it("Monatsnamen", () => {
    expect(monthsLabel(MONTHS)).toBe("Januar bis März 2026");
    expect(monthsLabel(MONTHS.slice(1, 2))).toBe("Februar 2026");
  });
});

describe("Zahlen", () => {
  it("Zeilen ergeben immer Kz 83, auch mit Sondervorauszahlung und Unbekanntem", () => {
    const s = vatSummary({ lines: [line({ taxCents: 1_900 }), line({ kind: "INPUT", taxCents: 700 })], kz39Cents: 200, kz83Cents: 1_050 });
    expect(s?.rows.map((r) => [r.key, r.cents])).toEqual([["output", 1_900], ["input", -700], ["prepayment", -200], ["other", 50]]);
    expect(s?.rows.reduce((a, r) => a + r.cents, 0)).toBe(1_050);
    expect(vatSummary({ lines: [], kz39Cents: null, kz83Cents: null })).toBeNull();
  });
  it("zu übertragen: nur Kennzahlen mit Wert, Kz 83 immer", () => {
    const lines = [line({ kz: 81, baseEuro: 100, taxCents: 1_900 }), line({ kz: 86, baseEuro: 0, taxCents: 0 }), line({ kind: "COMPUTED", kz: null, taxCents: 1_900 }), line({ kind: "COMPUTED", kz: 83, taxCents: 0 }), line({ kz: 48, baseEuro: 5, notReported: true })];
    expect(vatEntryLines({ lines }).map((l) => l.kz)).toEqual([81, 83]);
  });
});

describe("ClosePeriodsPanel", () => {
  const confirm = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Februar bis März 2026 abschließen" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Abschließen", hidden: true }));
    });
  };

  it("schließt erst nach Bestätigung, nur offene Monate, der Reihe nach", async () => {
    render(<ClosePeriodsPanel months={MONTHS} blockText={null} openHints={["1 Beleg fehlt"]} />);
    expect(screen.getByText("1 Beleg fehlt")).toBeTruthy();
    expect(mocks.close).not.toHaveBeenCalled();
    await confirm();
    expect(mocks.close.mock.calls.map(([a]) => a)).toEqual([
      { year: 2026, month: 2 },
      { year: 2026, month: 3 },
    ]);
    expect(screen.getByText(/Dieser Zeitraum ist abgeschlossen/)).toBeTruthy();
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("hält beim ersten Fehler an und nennt den Monat", async () => {
    mocks.close.mockResolvedValueOnce({ ok: false, error: "Es gibt offene Buchungen." });
    render(<ClosePeriodsPanel months={MONTHS} blockText={null} openHints={[]} />);
    await confirm();
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Februar 2026: Es gibt offene Buchungen.")).toBeTruthy();
  });

  it("gesperrt mit Begründung", () => {
    render(<ClosePeriodsPanel months={MONTHS} blockText="Der Zeitraum läuft noch." openHints={[]} />);
    expect((screen.getByRole("button", { name: "Februar bis März 2026 abschließen" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Der Zeitraum läuft noch.")).toBeTruthy();
  });
});
