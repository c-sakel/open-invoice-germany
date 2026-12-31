// @vitest-environment jsdom
/** Eingangsseite: Kontierungsformular (Summe, Differenz, Vorschlag, Bewirtung 70/30), Buchen, gebuchte Ansicht, Zahlungen. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { IncomingPanelDto } from "@/components/incoming/incoming-accounting-core";

const reply = vi.hoisted(() => ({ book: null as unknown, withPayment: null as unknown }));
const calls = vi.hoisted(() => ({ withPayment: [] as unknown[][], save: [] as unknown[][], book: [] as unknown[][], pay: [] as unknown[][], reversePay: [] as unknown[][], reverseBooking: [] as unknown[][] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/actions/accounting-incoming", () => ({
  saveIncomingAllocationAction: async (...a: unknown[]) => (calls.save.push(a), { ok: true, data: { lineCount: 1 } }),
  saveAndBookIncomingAction: async (...a: unknown[]) => (calls.book.push(a), reply.book ?? { ok: true, data: { seq: 3, fiscalYear: 2451 } }),
  bookWithPaymentAction: async (...a: unknown[]) => {
    calls.withPayment.push(a);
    if (reply.withPayment instanceof Error) throw reply.withPayment;
    return reply.withPayment ?? { ok: true, data: { seq: 7, fiscalYear: 2451 } };
  },
  reverseIncomingBookingAction: async (...a: unknown[]) => (calls.reverseBooking.push(a), { ok: true, data: { seq: 4, fiscalYear: 2451, shifted: false } }),
  recordIncomingPaymentAction: async (...a: unknown[]) => (calls.pay.push(a), { ok: true, data: { openCents: 0, replayed: false } }),
  reverseIncomingPaymentAction: async (...a: unknown[]) => (calls.reversePay.push(a), { ok: true, data: { seq: 5, fiscalYear: 2451, shifted: false } }),
}));

const { IncomingBookingPanel } = await import("@/components/incoming/IncomingBookingPanel");
const { IncomingAccountingPayments } = await import("@/components/incoming/IncomingAccountingPayments");
const ui = await import("@/components/incoming/incoming-accounting-ui");
const booking = await import("@/components/incoming/incoming-booking-ui");
const { TAX_CODE_LIST } = await import("@/domain/accounting/tax-code/codes");

afterEach(() => {
  cleanup();
  reply.book = null;
  reply.withPayment = null;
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

describe("Hilfen der Buchung", () => {
  it("eine Zeile über das Belegbrutto: Summe stimmt für jeden Eingangsschlüssel exakt", () => {
    const codes = TAX_CODE_LIST.filter((t) => t.side === "IN").map((t) => t.code);
    for (const gross of [1, 99, 11900, 11901, 4760, 123457]) {
      for (const code of codes) {
        const line = booking.lineForGross(ui.emptyLine("BUEROBEDARF", ""), code, gross);
        expect([code, gross, ui.totalsOf([line], gross).differenceCents]).toEqual([code, gross, 0]);
      }
    }
  });

  it("jeder Eingangsschlüssel hat einen verständlichen Namen und eine Erklärung", () => {
    const labels = TAX_CODE_LIST.filter((t) => t.side === "IN").map((t) => booking.taxPlainLabel(t.code));
    expect(new Set(labels).size).toBe(labels.length);
    for (const t of TAX_CODE_LIST.filter((x) => x.side === "IN")) expect(booking.taxPlainHelp(t.code)).toBeTruthy();
  });

  it("Kategorie gibt den Schlüssel nur vor, soweit der Beleg es zulässt", () => {
    const f = booking.taxCodeForCategory;
    expect(f("", "VST19", [])).toBe("VST19");
    expect(f("VST19", null, [1900])).toBe("VST19");
    expect(f("VST19", "VST0", [])).toBe("VST0");
    // Ausgewiesene 7 % schlagen die Vorgabe 19 %, die Art (nicht erstattet) bleibt.
    expect(f("VST7", "VST19", [700])).toBe("VST7");
    expect(f("VST7", "VST_NICHT_ABZ", [700])).toBe("VST_NICHT_ABZ7");
    expect(f("VST_NICHT_ABZ7", "VST19", [700])).toBe("VST7");
    // § 13b, ig. Erwerb und ohne Vorsteuer haengen am Lieferanten.
    for (const c of ["RC13B_EU", "RC13B_OTHER", "IGE19", "EUST", "NO_VST"]) expect(f(c, "VST19", [])).toBe(c);
  });

  it("Zahlweg-Vorschlag: direkt nicht wählbares Konto wird zu offen, Unbekanntes zu keinem", () => {
    const accounts = [{ number: 1200, name: "Bank", systemKey: "BANK", blockedVia: "BANK" as const }, { number: 1890, name: "Einlage", systemKey: "PRIVATE_DEPOSIT" }];
    const way = (v: unknown) => booking.suggestionExtras({ ...dto(), suggestedPaymentMethod: v } as IncomingPanelDto, accounts).way;
    expect([way("OPEN"), way("BANK"), way("PRIVATE_DEPOSIT"), way("CASH"), way(null), way({ mode: "PAID", moneyAccountNumber: 1890 })]).toEqual(["OPEN", "OPEN", "1890", null, null, "1890"]);
  });
});

const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;
/** Kategorie wie von Hand: Feld anklicken, Text tippen, Treffer waehlen. */
function pickCategory(label: string, name: string) {
  const field = screen.getByRole("combobox", { name: label });
  fireEvent.click(field);
  fireEvent.change(field, { target: { value: name } });
  fireEvent.click(within(screen.getByRole("listbox", { name: label })).getByText(name));
}
const suggestion = [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" as const, taxCents: 1900, source: "SUGGESTION" as const }];
const allocation = { lines: [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }] };

describe("Buchungsformular", () => {
  it("Vorschlag ist vorausgefüllt und markiert, ohne Klick wird nichts gespeichert oder gebucht", () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} />);
    expect(screen.getByText("Vorschlag")).toBeTruthy();
    expect(screen.getByText(/gebucht ist noch nichts/)).toBeTruthy();
    expect(value("Kategorie")).toBe("Bürobedarf");
    expect(value("Umsatzsteuer")).toBe("VST19");
    expect(value("Zahlweg")).toBe("OPEN");
    expect(value("Netto")).toBe("100,00");
    // Betraege, Text und Datum stehen eingeklappt unter „Details“.
    expect(screen.getByLabelText("Netto").closest("details")?.open).toBe(false);
    expect(calls.save).toHaveLength(0);
    expect(calls.book).toHaveLength(0);
  });

  it("Begründung und Zahlweg des Vorschlags werden gezeigt, sobald das Lesemodell sie liefert", () => {
    const extra = { suggestionReason: "wie bei den letzten 3 Belegen dieses Lieferanten", suggestedPaymentMethod: { method: "PRIVATE" as const, mode: "PAID" as const, moneyAccountNumber: 1890 } };
    render(<IncomingBookingPanel id="inc1" dto={{ ...dto({ suggestion }), ...extra }} />);
    expect(screen.getByText(/wie bei den letzten 3 Belegen dieses Lieferanten/)).toBeTruthy();
    expect(value("Zahlweg")).toBe("1890");
  });

  it("ein Knopf, eine Bestätigung mit Kategorie, Betrag, Steuer und Zahlweg, dann ein Aufruf", async () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} nextOpen={{ id: "inc2", count: 4 }} />);
    fireEvent.click(button("Speichern und buchen"));
    expect(calls.book).toHaveLength(0);
    const sentence = screen.getByRole("group", { name: /Buchen/ }).textContent ?? "";
    expect(sentence).toMatch(/119,00\s€ als „Bürobedarf“, 19 % Umsatzsteuer \(19,00\s€\)\. Noch nicht bezahlt, Datum 10\.03\.2451\./);
    const go = button("Jetzt buchen");
    expect(document.activeElement).toBe(go);
    // Doppelklick: nur ein Aufruf.
    fireEvent.click(go);
    fireEvent.click(go);
    const status = await screen.findByText(/Gebucht als/);
    expect(calls.book).toEqual([["inc1", allocation, { mode: "OPEN" }]]);
    await waitFor(() => expect(document.activeElement).toBe(status));
    expect(screen.getByRole("link", { name: "Nächster offener Beleg (4 offen)" }).getAttribute("href")).toBe("/eingang/inc2");
    expect(screen.queryByRole("button", { name: "Speichern und buchen" })).toBeNull();
  });

  it("Escape bricht die Bestätigung ab und gibt den Fokus zurück", async () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} />);
    fireEvent.click(button("Speichern und buchen"));
    fireEvent.keyDown(button("Jetzt buchen"), { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Jetzt buchen" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button("Speichern und buchen")));
    expect(calls.book).toHaveLength(0);
  });

  it("Buchen scheitert: Meldung bleibt stehen, erneuter Versuch möglich", async () => {
    reply.book = { ok: false, saved: true, error: "Die Periode ist geschlossen. Die Kontierung ist gespeichert, gebucht wurde nichts." };
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} />);
    fireEvent.click(button("Speichern und buchen"));
    fireEvent.click(button("Jetzt buchen"));
    expect((await screen.findByRole("alert")).textContent).toContain("gebucht wurde nichts");
    expect(button("Speichern und buchen").disabled).toBe(false);
  });

  it("privat bezahlt sendet das Einlagekonto; Konten mit IBAN und Kasse mit Kassenbuch sind nicht wählbar", async () => {
    const d = dto({ allocation: { lines: [savedLine] }, blockers: [] });
    d.moneyAccounts = [{ ...d.moneyAccounts[0], blockedVia: "BANK" }, { ...d.moneyAccounts[1], blockedVia: "CASHBOOK" }, d.moneyAccounts[2]];
    render(<IncomingBookingPanel id="inc1" dto={d} />);
    expect((screen.getByRole("option", { name: /Bank \(1200\).*Bankabgleich/ }) as HTMLOptionElement).disabled).toBe(true);
    expect((screen.getByRole("option", { name: /Kasse \(1000\).*Kassenbuch/ }) as HTMLOptionElement).disabled).toBe(true);
    expect((screen.getByRole("option", { name: "Privat bezahlt (Einlage)" }) as HTMLOptionElement).disabled).toBe(false);
    fireEvent.change(screen.getByLabelText("Zahlweg"), { target: { value: "1890" } });
    fireEvent.click(button("Speichern und buchen"));
    fireEvent.click(button("Jetzt buchen"));
    await waitFor(() => expect(calls.book).toHaveLength(1));
    expect(calls.book[0][2]).toEqual({ mode: "PAID", moneyAccountNumber: 1890 });
  });

  it("Kassenbon ohne Vorschlag zum Zahlweg: Der Zahlweg wird nicht geraten", () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion, docType: "RECEIPT" })} />);
    expect(value("Zahlweg")).toBe("");
    fireEvent.click(button("Speichern und buchen"));
    expect(screen.getByRole("alert").textContent).toBe("Bitte den Zahlweg wählen.");
    expect(screen.queryByRole("button", { name: "Jetzt buchen" })).toBeNull();
  });

  it("Gutschrift: kein Einlagekonto, Erstattung statt Zahlung", () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion, docType: "CREDIT_NOTE" })} />);
    expect(screen.queryByRole("option", { name: /Einlage/ })).toBeNull();
    expect(screen.getByRole("option", { name: "Noch nicht erstattet" })).toBeTruthy();
  });

  it("ohne Vorschlag werden Kategorie und Umsatzsteuer verlangt, nicht geraten", () => {
    render(<IncomingBookingPanel id="inc1" dto={dto()} />);
    expect(value("Umsatzsteuer")).toBe("");
    fireEvent.click(button("Speichern und buchen"));
    expect(screen.getByRole("alert").textContent).toBe("Bitte eine Kategorie wählen.");
    pickCategory("Kategorie", "Bürobedarf");
    // Die Kategorie bringt ihre Vorgabe mit; Netto und Steuer folgen dem Belegbrutto.
    expect(value("Umsatzsteuer")).toBe("VST19");
    expect(value("Netto")).toBe("100,00");
    expect(value("Steuerbetrag")).toBe("19,00");
  });

  it("anderer Steuerschlüssel: Netto und Steuer folgen dem Belegbrutto", () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} />);
    fireEvent.change(screen.getByLabelText("Umsatzsteuer"), { target: { value: "VST7" } });
    expect([value("Netto"), value("Steuerbetrag")]).toEqual(["111,21", "7,79"]);
    expect(button("Speichern und buchen").disabled).toBe(false);
  });

  it("Summenabweichung: sichtbar, Buchen gesperrt, Details offen, ein Klick gleicht an", () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ allocation: { lines: [{ ...savedLine, netCents: 9000, taxCents: 1710 }] }, blockers: ["ALLOCATION_SUM_MISMATCH"] })} />);
    expect(screen.getByText(/Differenz 11,90\s€ \(Buchen gesperrt\)/)).toBeTruthy();
    expect(button("Speichern und buchen").disabled).toBe(true);
    expect(screen.getByLabelText("Netto").closest("details")?.open).toBe(true);
    fireEvent.click(button("An den Beleg anpassen"));
    expect(value("Netto")).toBe("100,00");
    expect(button("Speichern und buchen").disabled).toBe(false);
  });

  it("Nur speichern sendet Cent und bucht nicht", async () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ allocation: { lines: [savedLine] }, blockers: [] })} />);
    expect(screen.getByText("Gespeichert, noch nicht gebucht.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Nur speichern" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Netto"), { target: { value: "50,00" } });
    expect(button("Speichern und buchen").disabled).toBe(true);
    fireEvent.click(button("Nur speichern"));
    await waitFor(() => expect(calls.save).toHaveLength(1));
    expect(calls.save[0]).toEqual(["inc1", { lines: [{ categoryKey: "BUEROBEDARF", netCents: 5000, taxCode: "VST19", text: "Papier" }] }]);
    expect(calls.book).toHaveLength(0);
  });

  it("aufteilen: zweiter Teil, Rest auf Knopfdruck, Bestätigung nennt beide Teile", () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} />);
    fireEvent.click(button("Auf mehrere Kategorien aufteilen"));
    fireEvent.change(screen.getByLabelText("Netto Teil 1"), { target: { value: "60,00" } });
    fireEvent.click(button(/^Rest 47,60\s€ in Teil 2$/));
    expect(value("Netto Teil 2")).toBe("40,00");
    fireEvent.click(button("Speichern und buchen"));
    expect(screen.getByRole("alert").textContent).toBe("Teil 2: Bitte eine Kategorie wählen.");
    pickCategory("Kategorie Teil 2", "Bewirtung nicht abzugsfähig");
    expect(value("Umsatzsteuer Teil 2")).toBe("VST_NICHT_ABZ");
    expect(value("Netto Teil 2")).toBe("40,00");
    fireEvent.click(button("Speichern und buchen"));
    expect(screen.getByText(/71,40\s€ als „Bürobedarf“.*; 47,60\s€ als „Bewirtung nicht abzugsfähig“/)).toBeTruthy();
  });

  it("Bewirtung: Hinweis immer sichtbar, Teilen 70/30 im Formular", () => {
    const line = { ...savedLine, categoryKey: "BEWIRTUNG_ABZ", netCents: 10000, taxCents: 1900 };
    render(<IncomingBookingPanel id="inc1" dto={dto({ allocation: { lines: [line] }, blockers: [] })} />);
    expect(screen.getByText(/Bewirtung nicht geteilt/).closest("details")).toBeNull();
    fireEvent.click(button("Bewirtung 70/30 aufteilen"));
    expect(screen.queryByText(/Bewirtung nicht geteilt/)).toBeNull();
    expect(value("Netto Teil 1")).toBe("70,00");
    expect(value("Netto Teil 2")).toBe("30,00");
  });

  it("Hinweise zu Satz und § 13b nur mit E-Rechnung und zum aktuellen Stand", () => {
    const taxes = [{ rateBasisPoints: 0, netCents: 11900, taxCents: 0, category: "AE" }];
    const d = dto({ suggestion });
    d.taxCodes = [...d.taxCodes, { code: "RC13B_OTHER", directAmount: false, rateBasisPoints: 1900, selfAssessed: true }];
    const { rerender } = render(<IncomingBookingPanel id="inc1" dto={d} taxes={taxes} />);
    expect(screen.queryByText(/weist die Steuerschuldnerschaft/)).toBeNull();
    rerender(<IncomingBookingPanel id="inc1" dto={d} taxes={taxes} eInvoice />);
    expect(screen.getByText(/weist die Steuerschuldnerschaft/)).toBeTruthy();
    expect(screen.getByText(/Aufteilung nach Steuersätzen weicht/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Umsatzsteuer"), { target: { value: "RC13B_OTHER" } });
    expect(screen.queryByText(/weist die Steuerschuldnerschaft/)).toBeNull();
    expect(value("Netto")).toBe("119,00");
  });

  it("neue Daten vom Server: übernommen ohne eigene Eingaben, sonst nur auf Wunsch", () => {
    const next = dto({ suggestion: [{ ...suggestion[0], categoryKey: "BEWIRTUNG_NICHT_ABZ" }] });
    const { rerender } = render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} />);
    rerender(<IncomingBookingPanel id="inc1" dto={next} />);
    expect(value("Kategorie")).toBe("Bewirtung nicht abzugsfähig");
    fireEvent.change(screen.getByLabelText("Buchungstext"), { target: { value: "Eigener Text" } });
    rerender(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} />);
    expect(value("Buchungstext")).toBe("Eigener Text");
    fireEvent.click(button("Neuen Stand laden"));
    expect(value("Kategorie")).toBe("Bürobedarf");
    expect(value("Buchungstext")).toBe("");
  });

  it("nicht buchbar oder ohne Betrag: Grund statt Formular", () => {
    const { rerender } = render(<IncomingBookingPanel id="inc1" dto={dto({ docType: "OTHER", blockers: ["INCOMING_NOT_BOOKABLE"] })} />);
    expect(screen.getByText(/„Sonstiger Beleg“ wird nicht gebucht/)).toBeTruthy();
    rerender(<IncomingBookingPanel id="inc1" dto={dto({ header: { issueDay: null, grossCents: null, currency: null }, blockers: ["HEADER_MISSING"] })} />);
    expect(screen.getByText(/Zuerst die Angaben zum Beleg speichern/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Speichern und buchen" })).toBeNull();
  });

  it("Fremdwährung: Grund sichtbar, Buchen gesperrt", () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion, blockers: ["CURRENCY_UNSUPPORTED", "ALLOCATION_MISSING"] })} />);
    expect(button("Speichern und buchen").disabled).toBe(true);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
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
    expect(screen.queryByRole("button", { name: "Speichern und buchen" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Nur speichern" })).toBeNull();
    expect(screen.queryByLabelText("Netto")).toBeNull();
    expect(container.querySelectorAll("select, input").length).toBe(0);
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

describe("Passende Bankzahlung", () => {
  const match = (over: object = {}) => ({ transactionId: "tx1", day: "2451-03-12", amountCents: 11900, skontoCents: 0, counterpartyName: "Muster GmbH", remittance: "R-123", allocatedCents: 0, reasons: ["NUMBER" as const, "AMOUNT" as const], strong: true, ...over });
  const BOOK = "Buchen und mit dieser Zahlung verknüpfen";
  const radio = (name: RegExp) => screen.getByRole<HTMLInputElement>("radio", { name });

  it("einziger sicherer Treffer: vorausgewählt, ein Knopf, eine Bestätigung, ein Aufruf; kein Zahlweg, kein Datum", async () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} payments={{ matches: [match()], preselected: "tx1", wanted: null }} nextOpen={null} fromBank />);
    expect(screen.getByText("Passende Bankzahlung gefunden")).toBeTruthy();
    expect(radio(/12\.0?3\.2451, 119,00.*Muster GmbH/).checked).toBe(true);
    expect(screen.queryByLabelText("Zahlweg")).toBeNull();
    expect(screen.queryByLabelText("Buchungsdatum")).toBeNull();
    expect(screen.queryByRole("button", { name: "Speichern und buchen" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: BOOK }));
    expect(calls.withPayment).toEqual([]);
    expect(screen.getByText(/Verknüpft mit der Bankzahlung vom 12\.0?3\.2451, 119,00.*Muster GmbH\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Jetzt buchen" }));
    await screen.findByText(/Gebucht als/);
    expect(calls.withPayment).toEqual([["inc1", { transactionId: "tx1", amountCents: 11900, skontoCents: 0, expectedAllocatedCents: 0, idempotencyKey: expect.any(String), allocation: { lines: [expect.objectContaining({ categoryKey: "BUEROBEDARF", netCents: 10000 })] } }]]);
    expect(calls.book).toEqual([]);
    expect(screen.getByRole("link", { name: "Zurück zum Bankabgleich" }).getAttribute("href")).toBe("/bankabgleich");
  });

  it("mehrere Treffer: keiner vorausgewählt, Auswahl nötig; ohne Auswahl bleibt es beim gewohnten Weg", () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} payments={{ matches: [match(), match({ transactionId: "tx2", day: "2451-03-14" })], preselected: null, wanted: null }} />);
    expect(screen.getByText(/Mehrere Bankzahlungen passen/)).toBeTruthy();
    expect(radio(/Keine davon/).checked).toBe(true);
    expect(screen.getByLabelText("Zahlweg")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Speichern und buchen" })).toBeTruthy();
    fireEvent.click(radio(/14\.0?3\.2451/));
    expect(screen.getByRole("button", { name: BOOK })).toBeTruthy();
    fireEvent.click(radio(/Keine davon/));
    expect(screen.getByLabelText("Zahlweg")).toBeTruthy();
  });

  it("Ablehnung: Meldung, neue Id beim nächsten Versuch; ohne Antwort dieselbe Id", async () => {
    reply.withPayment = { ok: false, error: "Es wurde nichts gebucht und nichts verknüpft." };
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} payments={{ matches: [match()], preselected: "tx1", wanted: null }} />);
    const attempt = async (text: string) => {
      fireEvent.click(screen.getByRole("button", { name: BOOK }));
      fireEvent.click(screen.getByRole("button", { name: "Jetzt buchen" }));
      await screen.findByText(text);
      await screen.findByRole("button", { name: BOOK });
    };
    await attempt("Es wurde nichts gebucht und nichts verknüpft.");
    reply.withPayment = new Error("Netz weg");
    const lost = "Keine Antwort vom Server. Bitte die Seite neu laden und nachsehen, ob Beleg und Zahlung gebucht wurden.";
    await attempt(lost);
    await attempt(lost);
    const keys = calls.withPayment.map((c) => (c[1] as { idempotencyKey: string }).idempotencyKey);
    expect(keys).toHaveLength(3);
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[2]).toBe(keys[1]);
  });

  it("offen gebuchter Beleg: Zahlung mit Skonto verknüpfen, ohne neue Kontierung", async () => {
    const booking = { entryId: "e", seq: 1, fiscalYear: 2451, mode: "OPEN" as const, bookingDay: "2451-03-10", bookedAt: null, bookedBy: null };
    render(<IncomingBookingPanel id="inc1" dto={dto({ booking, openCents: 11900, reverseBlockers: [] })} payments={{ matches: [match({ amountCents: 11662, skontoCents: 238, reasons: ["SKONTO"], strong: false })], preselected: null, wanted: null }} />);
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "Mit dieser Zahlung verknüpfen" });
    expect(button.disabled).toBe(true);
    fireEvent.click(radio(/mit 2,38.*Skonto/));
    fireEvent.click(button);
    await screen.findByText("Zahlung verknüpft.");
    expect(calls.withPayment).toEqual([["inc1", { transactionId: "tx1", amountCents: 11662, skontoCents: 238, expectedAllocatedCents: 0, idempotencyKey: expect.any(String) }]]);
  });

  it("mitgebrachte Zahlung passt nicht: Grund und Rückweg, auch wenn der Betrag noch fehlt", () => {
    const wanted = { day: "2451-03-12", amountCents: 6000, counterpartyName: "Muster GmbH", problem: "Bitte zuerst Betrag und Datum des Belegs speichern." };
    render(<IncomingBookingPanel id="inc1" dto={dto({ header: { issueDay: null, grossCents: null, currency: null }, blockers: ["HEADER_MISSING"] })} payments={{ matches: [], preselected: null, wanted }} fromBank />);
    expect(screen.getByText(/Zahlung aus dem Bankabgleich: 12\.0?3\.2451, 60,00/)).toBeTruthy();
    expect(screen.getByText(wanted.problem)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Zurück zum Bankabgleich" })).toBeTruthy();
  });
});
