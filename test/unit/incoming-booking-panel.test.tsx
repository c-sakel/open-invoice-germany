// @vitest-environment jsdom
/** Eingangsseite: Kontierungsformular (Summe, Differenz, Vorschlag, Bewirtung 70/30), Buchen, gebuchte Ansicht, Zahlungen. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { IncomingPanelDto } from "@/components/incoming/incoming-accounting-core";

const calls = vi.hoisted(() => ({ save: [] as unknown[][], book: [] as unknown[][], pay: [] as unknown[][], reversePay: [] as unknown[][], reverseBooking: [] as unknown[][] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/actions/accounting-incoming", () => ({
  saveIncomingAllocationAction: async (...a: unknown[]) => (calls.save.push(a), { ok: true, data: { lineCount: 1 } }),
  bookIncomingAction: async (...a: unknown[]) => (calls.book.push(a), { ok: true, data: { seq: 3, fiscalYear: 2451 } }),
  reverseIncomingBookingAction: async (...a: unknown[]) => (calls.reverseBooking.push(a), { ok: true, data: { seq: 4, fiscalYear: 2451, shifted: false } }),
  recordIncomingPaymentAction: async (...a: unknown[]) => (calls.pay.push(a), { ok: true, data: { openCents: 0, replayed: false } }),
  reverseIncomingPaymentAction: async (...a: unknown[]) => (calls.reversePay.push(a), { ok: true, data: { seq: 5, fiscalYear: 2451, shifted: false } }),
}));

const { IncomingBookingPanel } = await import("@/components/incoming/IncomingBookingPanel");
const { IncomingAccountingPayments } = await import("@/components/incoming/IncomingAccountingPayments");
const ui = await import("@/components/incoming/incoming-accounting-ui");

afterEach(() => {
  cleanup();
  for (const k of Object.keys(calls) as (keyof typeof calls)[]) calls[k].length = 0;
});

function dto(over: Partial<IncomingPanelDto["view"]> = {}): IncomingPanelDto {
  return {
    view: {
      id: "inc1",
      enabled: true,
      docType: "INVOICE",
      status: "NEW",
      header: { issueDay: "2451-03-10", grossCents: 11900, currency: "EUR" },
      allocation: { lines: [] },
      suggestion: [],
      booking: null,
      openCents: null,
      openDirection: null,
      payments: [],
      blockers: ["ALLOCATION_MISSING"],
      reverseBlockers: ["INCOMING_NOT_BOOKED"],
      hints: [],
      skontoSuggestion: null,
      ...over,
    },
    categories: [
      { key: "BUEROBEDARF", name: "Bürobedarf", defaultTaxCode: "VST19" },
      { key: "BEWIRTUNG_ABZ", name: "Bewirtung abzugsfähig", defaultTaxCode: "VST19" },
      { key: "BEWIRTUNG_NICHT_ABZ", name: "Bewirtung nicht abzugsfähig", defaultTaxCode: "VST_NICHT_ABZ" },
    ],
    taxCodes: [
      { code: "VST19", directAmount: false, rateBasisPoints: 1900, selfAssessed: false },
      { code: "VST7", directAmount: false, rateBasisPoints: 700, selfAssessed: false },
      { code: "VST_NICHT_ABZ", directAmount: false, rateBasisPoints: 1900, selfAssessed: false },
      { code: "VST0", directAmount: false, rateBasisPoints: 0, selfAssessed: false },
    ],
    moneyAccounts: [
      { number: 1200, name: "Bank", systemKey: "BANK" },
      { number: 1000, name: "Kasse", systemKey: "CASH" },
      { number: 1890, name: "Privateinlagen", systemKey: "PRIVATE_DEPOSIT" },
    ],
    today: "2451-03-12",
  };
}

const savedLine = { lineNo: 1, categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19", taxCents: 1900, text: "Papier", source: "MANUAL" };

describe("Hilfen", () => {
  it("Summe, Differenz und Eingabe für den Dienst", () => {
    const l = ui.lineFromSource({ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19", taxCents: 1900 });
    expect(l.taxTouched).toBe(false);
    expect(ui.totalsOf([l], 11900)).toEqual({ sumCents: 11900, differenceCents: 0, allValid: true });
    expect(ui.totalsOf([l], 12000).differenceCents).toBe(100);
    const built = ui.buildAllocationInput([l]);
    expect(built).toEqual({ ok: true, input: { lines: [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }] } });
  });

  it("angegebene Steuer wird gesendet, Abweichung über der Toleranz ist ein Fehler", () => {
    const l = { ...ui.emptyLine("BUEROBEDARF"), net: "100,00", tax: "19,01", taxTouched: true };
    expect(ui.buildAllocationInput([l])).toEqual({ ok: true, input: { lines: [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19", taxCents: 1901 }] } });
    expect(ui.calcLine({ ...l, tax: "25,00" }).error).toBe("Die Steuer weicht vom Nettobetrag ab.");
    expect(ui.buildAllocationInput([{ ...l, tax: "25,00" }]).ok).toBe(false);
    expect(ui.buildAllocationInput([ui.emptyLine()])).toEqual({ ok: false, error: "Zeile 1: Bitte eine Kategorie wählen." });
    expect(ui.buildAllocationInput([{ ...ui.emptyLine("BUEROBEDARF"), net: "1.234" }]).ok).toBe(false);
  });

  it("Bewirtung 70/30 teilt exakt, Hinweis verschwindet", () => {
    const l = { ...ui.emptyLine("BEWIRTUNG_ABZ"), net: "100,01" };
    expect(ui.formEntertainmentHint([l])).toBe(true);
    const parts = ui.splitEntertainmentLine(l);
    expect(parts.map((p) => p.categoryKey)).toEqual(["BEWIRTUNG_ABZ", "BEWIRTUNG_NICHT_ABZ"]);
    const t = ui.totalsOf(parts, 11901);
    expect(t.sumCents).toBe(11901);
    expect(ui.formEntertainmentHint(parts)).toBe(false);
  });

  it("Zahlungseingabe", () => {
    const f = { amount: "100,00", skonto: "2,00", paidAt: "2451-03-12", moneyAccountNumber: "1200", note: " Rate " };
    expect(ui.buildPaymentInput(f)).toEqual({ ok: true, input: { amountCents: 10000, skontoCents: 200, paidAt: "2451-03-12", moneyAccountNumber: 1200, note: "Rate" } });
    expect(ui.buildPaymentInput({ ...f, amount: "", skonto: "" }).ok).toBe(false);
    expect(ui.buildPaymentInput({ ...f, amount: "1.234" }).ok).toBe(false);
  });
});

describe("Kontierungsformular", () => {
  it("Summenabweichung sichtbar, Buchen gesperrt", () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ allocation: { lines: [{ ...savedLine, netCents: 9000, taxCents: 1710 }] }, blockers: ["ALLOCATION_SUM_MISMATCH"] })} />);
    expect(screen.getByText(/Differenz 11,90\s€ \(Buchen gesperrt\)/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Buchen" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Die Kontierung stimmt nicht mit dem Rechnungsbetrag überein.")).toBeTruthy();
  });

  it("passende gespeicherte Kontierung: Buchen frei, Bestätigung, Aufruf mit Modus", async () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ allocation: { lines: [savedLine] }, blockers: [] })} />);
    const buchen = screen.getByRole("button", { name: "Buchen" }) as HTMLButtonElement;
    expect(buchen.disabled).toBe(false);
    fireEvent.click(buchen);
    expect(calls.book).toHaveLength(0);
    expect(screen.getByText(/Beleg verbindlich buchen/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Jetzt buchen" }));
    await waitFor(() => expect(calls.book).toHaveLength(1));
    expect(calls.book[0]).toEqual(["inc1", { mode: "OPEN" }]);
  });

  it("sofort bezahlt sendet das Geldkonto, privat bezahlt ist wählbar", async () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ allocation: { lines: [savedLine] }, blockers: [] })} />);
    fireEvent.click(screen.getByLabelText(/sofort bezahlt/));
    fireEvent.change(screen.getByLabelText("Geldkonto"), { target: { value: "1890" } });
    expect(screen.getByRole("option", { name: /Privat bezahlt \(Einlage\)/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Buchen" }));
    fireEvent.click(screen.getByRole("button", { name: "Jetzt buchen" }));
    await waitFor(() => expect(calls.book).toHaveLength(1));
    expect(calls.book[0]).toEqual(["inc1", { mode: "PAID", moneyAccountNumber: 1890 }]);
  });

  it("Änderung sperrt Buchen bis zum Speichern; Speichern sendet Cent", async () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ allocation: { lines: [savedLine] }, blockers: [] })} />);
    fireEvent.change(screen.getByLabelText("Netto Zeile 1"), { target: { value: "100,00 " } });
    // gleiche Werte: nicht dirty
    expect((screen.getByRole("button", { name: "Buchen" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(screen.getByLabelText("Netto Zeile 1"), { target: { value: "50,00" } });
    expect((screen.getByRole("button", { name: "Buchen" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/erst speichern, dann buchen/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Kontierung speichern" }));
    await waitFor(() => expect(calls.save).toHaveLength(1));
    expect(calls.save[0]).toEqual(["inc1", { lines: [{ categoryKey: "BUEROBEDARF", netCents: 5000, taxCode: "VST19", text: "Papier" }] }]);
  });

  it("Vorschlag übernehmen markiert und speichert nichts", () => {
    const suggestion = [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" as const, source: "SUGGESTION" as const }];
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} />);
    fireEvent.click(screen.getByRole("button", { name: "Vorschlag übernehmen" }));
    expect(screen.getByText(/Vorschlag \(noch nicht gespeichert\)/)).toBeTruthy();
    expect(calls.save).toHaveLength(0);
    expect((screen.getByLabelText("Netto Zeile 1") as HTMLInputElement).value).toBe("100,00");
  });

  it("Bewirtung: Hinweis und Teilen 70/30 im Formular", () => {
    const line = { ...savedLine, categoryKey: "BEWIRTUNG_ABZ", netCents: 10000, taxCents: 1900 };
    render(<IncomingBookingPanel id="inc1" dto={dto({ allocation: { lines: [line] }, blockers: [] })} />);
    expect(screen.getByText(/Bewirtung nicht geteilt/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Bewirtung 70/30" }));
    expect(screen.queryByText(/Bewirtung nicht geteilt/)).toBeNull();
    expect((screen.getByLabelText("Netto Zeile 1") as HTMLInputElement).value).toBe("70,00");
    expect((screen.getByLabelText("Netto Zeile 2") as HTMLInputElement).value).toBe("30,00");
  });

  it("Hinweis Satzaufteilung aus dem Lesemodell", () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ allocation: { lines: [savedLine] }, blockers: [], hints: ["RATE_SPLIT_DIFFERS"] })} />);
    expect(screen.getByText(/Aufteilung nach Steuersätzen weicht/)).toBeTruthy();
  });

  it("gebuchter Beleg: keine Bearbeitungsfelder, Link ins Journal, Storno mit Begründung", async () => {
    const view = dto({
      allocation: { lines: [savedLine] },
      booking: { entryId: "e1", seq: 7, fiscalYear: 2451, mode: "OPEN", bookingDay: "2451-03-10", bookedAt: null, bookedBy: "u1" },
      openCents: 11900,
      openDirection: "PAYABLE",
      blockers: ["INCOMING_BOOKED"],
      reverseBlockers: [],
    });
    const { container } = render(<IncomingBookingPanel id="inc1" dto={view} />);
    expect(screen.queryByRole("button", { name: "Kontierung speichern" })).toBeNull();
    expect(screen.queryByLabelText("Netto Zeile 1")).toBeNull();
    expect(container.querySelectorAll("select, input[type=radio]").length).toBe(0);
    const link = screen.getByRole("link", { name: "7/2451" });
    expect(link.getAttribute("href")).toBe("/buchhaltung/journal?year=2451");
    fireEvent.click(screen.getByRole("button", { name: "Buchung stornieren" }));
    const go = screen.getByRole("button", { name: "Buchung jetzt stornieren" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.change(container.querySelector("textarea") as HTMLTextAreaElement, { target: { value: "Falsche Rechnung gebucht" } });
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() => expect(calls.reverseBooking).toHaveLength(1));
    expect(calls.reverseBooking[0]).toEqual(["inc1", { reason: "Falsche Rechnung gebucht" }]);
  });

  it("Storno gesperrt, wenn Zahlungen existieren", () => {
    const view = dto({ allocation: { lines: [savedLine] }, booking: { entryId: "e1", seq: 7, fiscalYear: 2451, mode: "OPEN", bookingDay: "2451-03-10", bookedAt: null, bookedBy: null }, blockers: ["INCOMING_BOOKED"], reverseBlockers: ["PAYMENTS_EXIST"] });
    render(<IncomingBookingPanel id="inc1" dto={view} />);
    expect(screen.queryByRole("button", { name: "Buchung stornieren" })).toBeNull();
    expect(screen.getByText(/Es gibt bereits Zahlungen/)).toBeTruthy();
  });
});

describe("Zahlungen", () => {
  const booked = (over: Partial<IncomingPanelDto["view"]> = {}) =>
    dto({
      allocation: { lines: [savedLine] },
      booking: { entryId: "e1", seq: 7, fiscalYear: 2451, mode: "OPEN", bookingDay: "2451-03-10", bookedAt: null, bookedBy: null },
      openCents: 11900,
      openDirection: "PAYABLE",
      blockers: ["INCOMING_BOOKED"],
      reverseBlockers: [],
      ...over,
    });

  it("nicht vor dem Buchen sichtbar", () => {
    const { container } = render(<IncomingAccountingPayments id="inc1" dto={dto()} />);
    expect(container.innerHTML).toBe("");
  });

  it("Zahlung mit Idempotenz-Id (UUID) je Formularaufruf", async () => {
    render(<IncomingAccountingPayments id="inc1" dto={booked()} />);
    expect((screen.getByLabelText("Zahlbetrag") as HTMLInputElement).value).toBe("119,00");
    fireEvent.click(screen.getByRole("button", { name: "Zahlung erfassen" }));
    await waitFor(() => expect(calls.pay).toHaveLength(1));
    const [id, input] = calls.pay[0] as [string, Record<string, unknown>];
    expect(id).toBe("inc1");
    expect(input).toMatchObject({ amountCents: 11900, skontoCents: 0, paidAt: "2451-03-12", moneyAccountNumber: 1200 });
    expect(String(input.idempotencyKey)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("Erstattung (Gutschrift): kein Einlagekonto wählbar", () => {
    render(<IncomingAccountingPayments id="inc1" dto={booked({ openDirection: "RECEIVABLE" })} />);
    expect(screen.queryByRole("option", { name: /Einlage/ })).toBeNull();
    expect(screen.getByRole("option", { name: /1200 Bank/ })).toBeTruthy();
  });

  it("geänderte Eingaben nach einem Fehler erhalten eine neue Idempotenz-Id", async () => {
    render(<IncomingAccountingPayments id="inc1" dto={booked()} />);
    fireEvent.click(screen.getByRole("button", { name: "Zahlung erfassen" }));
    await waitFor(() => expect(calls.pay).toHaveLength(1));
    fireEvent.change(screen.getByLabelText("Zahlbetrag"), { target: { value: "50,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Zahlung erfassen" }));
    await waitFor(() => expect(calls.pay).toHaveLength(2));
    const k = (i: number) => (calls.pay[i][1] as { idempotencyKey: string }).idempotencyKey;
    expect(k(0)).not.toBe(k(1));
  });

  it("Skonto-Hinweis füllt Betrag und Skonto", () => {
    render(<IncomingAccountingPayments id="inc1" dto={booked({ skontoSuggestion: { until: "2451-03-23", percentBp: 200, discountCents: 238, payCents: 11662 } })} />);
    expect(screen.getByText(/Skonto bis 23\.03\.2451: 2,00 % = 2,38\s€/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skonto übernehmen" }));
    expect((screen.getByLabelText("Zahlbetrag") as HTMLInputElement).value).toBe("116,62");
    expect((screen.getByLabelText("Skonto") as HTMLInputElement).value).toBe("2,38");
  });

  it("Liste mit Storno der aktiven Zahlung", async () => {
    const payments = [
      { id: "p1", amountCents: 5000, skontoCents: 0, paidDay: "2451-03-12", moneyAccountNumber: 1200, reversesPaymentId: null, active: true, note: null },
      { id: "p0", amountCents: 1000, skontoCents: 0, paidDay: "2451-03-11", moneyAccountNumber: 1200, reversesPaymentId: null, active: false, note: null },
    ];
    const { container } = render(<IncomingAccountingPayments id="inc1" dto={booked({ payments, openCents: 6900 })} />);
    expect(screen.getAllByRole("button", { name: "Zahlung stornieren" })).toHaveLength(1);
    expect(screen.getByText("storniert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Zahlung stornieren" }));
    fireEvent.change(container.querySelector("textarea") as HTMLTextAreaElement, { target: { value: "Zahlung irrtümlich erfasst" } });
    fireEvent.click(screen.getByRole("button", { name: "Zahlung jetzt stornieren" }));
    await waitFor(() => expect(calls.reversePay).toHaveLength(1));
    expect(calls.reversePay[0]).toEqual(["inc1", "p1", { reason: "Zahlung irrtümlich erfasst" }]);
  });

  it("sofort bezahlt: kein Zahlungsformular", () => {
    render(<IncomingAccountingPayments id="inc1" dto={booked({ booking: { entryId: "e1", seq: 7, fiscalYear: 2451, mode: "PAID", bookingDay: "2451-03-10", bookedAt: null, bookedBy: null }, openCents: 0 })} />);
    expect(screen.queryByLabelText("Zahlbetrag")).toBeNull();
    expect(screen.getByText(/Sofort bezahlt gebucht/)).toBeTruthy();
  });
});
