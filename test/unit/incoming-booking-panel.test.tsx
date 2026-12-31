// @vitest-environment jsdom
/** Eingangsseite: Kontierungsformular (Summe, Differenz, Vorschlag, Bewirtung 70/30), Buchen, gebuchte Ansicht, Zahlungen. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { IncomingPanelDto } from "@/components/incoming/incoming-accounting-core";

const reply = vi.hoisted(() => ({ book: null as unknown, withPayment: null as unknown, preview: null as unknown, rate: null as unknown }));
const calls = vi.hoisted(() => ({ rate: [] as unknown[][], withPayment: [] as unknown[][], save: [] as unknown[][], book: [] as unknown[][], pay: [] as unknown[][], reversePay: [] as unknown[][], reverseBooking: [] as unknown[][], preview: [] as unknown[][], header: [] as unknown[][], undo: [] as unknown[][], nav: [] as unknown[][] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: (h: string) => calls.nav.push(["push", h]), replace: (h: string) => calls.nav.push(["replace", h]) }) }));
vi.mock("@/app/actions/accounting-incoming", () => ({
  saveReceiptAction: async (...a: unknown[]) => (calls.save.push(a), { ok: true, data: { allocated: (a[1] as { allocation?: unknown }).allocation !== undefined } }),
  bookReceiptAction: async (...a: unknown[]) => {
    calls.book.push(a);
    const next = Array.isArray(reply.book) ? reply.book.shift() : reply.book;
    if (next instanceof Error) throw next;
    return next ?? { ok: true, data: { seq: 3, fiscalYear: 2451 } };
  },
  previewReceiptAction: async (...a: unknown[]) => (calls.preview.push(a), reply.preview ?? { ok: true, data: null }),
  undoReceiptBookingAction: async (...a: unknown[]) => (calls.undo.push(a), { ok: true, data: null }),
  saveIncomingFxRateAction: async (...a: unknown[]) => (calls.rate.push(a), reply.rate ?? { ok: true, data: null }),
  bookWithPaymentAction: async (...a: unknown[]) => {
    calls.withPayment.push(a);
    if (reply.withPayment instanceof Error) throw reply.withPayment;
    return reply.withPayment ?? { ok: true, data: { seq: 7, fiscalYear: 2451 } };
  },
  reverseIncomingBookingAction: async (...a: unknown[]) => (calls.reverseBooking.push(a), { ok: true, data: { seq: 4, fiscalYear: 2451, shifted: false } }),
  recordIncomingPaymentAction: async (...a: unknown[]) => (calls.pay.push(a), { ok: true, data: { openCents: 0, replayed: false } }),
  reverseIncomingPaymentAction: async (...a: unknown[]) => (calls.reversePay.push(a), { ok: true, data: { seq: 5, fiscalYear: 2451, shifted: false } }),
}));

vi.mock("@/app/eingang/actions", () => ({ updateIncomingAction: async (...a: unknown[]) => (calls.header.push(a), { ok: true }) }));

const { BookedNotice } = await import("@/components/incoming/BookedNotice");
const { IncomingBookingPanel } = await import("@/components/incoming/IncomingBookingPanel");
const { IncomingAccountingPayments } = await import("@/components/incoming/IncomingAccountingPayments");
const ui = await import("@/components/incoming/incoming-accounting-ui");
const booking = await import("@/components/incoming/incoming-booking-ui");
const { TAX_CODE_LIST } = await import("@/domain/accounting/tax-code/codes");

afterEach(() => {
  cleanup();
  reply.book = null;
  reply.withPayment = null;
  reply.preview = null;
  reply.rate = null;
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
      suggestionCheck: { sure: true, supplierKnown: true, highestGrossCents: 11900 },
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
const value = (label: string | RegExp) => (screen.getByLabelText(label) as HTMLInputElement).value;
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

  it("ohne Auffälligkeit: ein Klick bucht direkt und führt zum nächsten Beleg", async () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} nextOpen={{ id: "inc2?reihe=2", count: 4 }} />);
    const go = button("Buchen und nächster");
    // Doppelklick: nur ein Aufruf.
    fireEvent.click(go);
    fireEvent.click(go);
    await waitFor(() => expect(calls.nav).toEqual([["push", "/eingang/inc2?reihe=2&gebucht=inc1"]]));
    expect(calls.book).toEqual([["inc1", { allocation, booking: { mode: "OPEN" }, confirmed: [], knownPayments: [] }]]);
    expect(screen.queryByRole("button", { name: "Buchen und nächster" })).toBeNull();
  });

  it("letzter Beleg: „Buchen“, danach die gebuchte Ansicht mit Fokus auf dem Ergebnis", async () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} nextOpen={null} />);
    fireEvent.click(button("Buchen"));
    const status = await screen.findByText(/Gebucht als/);
    await waitFor(() => expect(document.activeElement).toBe(status));
    expect(calls.nav).toEqual([["replace", "/eingang/inc1?gebucht=inc1"]]);
    expect(screen.getByText("Alle anderen Belege sind gebucht.")).toBeTruthy();
  });

  it("Auffälligkeiten: erst nennen, dann mit ihrer Bestätigung buchen", async () => {
    reply.book = [{ ok: false, concerns: [{ code: "DUPLICATE", otherId: "inc9" }, { code: "NEW_SUPPLIER" }, { code: "SUGGESTION_UNSURE" }, { code: "UNUSUAL_AMOUNT", amountCents: 5000 }], payments: null }];
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} />);
    fireEvent.click(button("Buchen"));
    const go = (await screen.findByRole("button", { name: "Jetzt buchen" })) as HTMLButtonElement;
    await waitFor(() => expect(document.activeElement).toBe(go));
    const box = screen.getByRole("group", { name: /Buchen/ });
    expect(box.textContent).toMatch(/119,00\s€ als „Bürobedarf“, 19 % Umsatzsteuer \(19,00\s€\)\. Noch nicht bezahlt, Datum 10\.03\.2451\./);
    // „Vorschlag unsicher“ sagt beim neuen Lieferanten nichts Neues.
    expect(within(box).getAllByRole("listitem")).toHaveLength(3);
    expect(within(box).getByRole("link", { name: "Ansehen" }).getAttribute("href")).toBe("/eingang/inc9");
    fireEvent.click(go);
    await screen.findByText(/Gebucht als/);
    expect(calls.book).toHaveLength(2);
    expect(calls.book[1][1]).toMatchObject({ confirmed: ["DUPLICATE", "NEW_SUPPLIER", "SUGGESTION_UNSURE", "UNUSUAL_AMOUNT"] });
  });

  it("Escape bricht die Bestätigung ab und gibt den Fokus zurück", async () => {
    reply.book = { ok: false, concerns: [{ code: "NEW_SUPPLIER" }], payments: null };
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} />);
    fireEvent.click(button("Buchen"));
    fireEvent.keyDown(await screen.findByRole("button", { name: "Jetzt buchen" }), { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Jetzt buchen" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button("Buchen")));
    expect(calls.book).toHaveLength(1);
  });

  it("Buchen scheitert: Meldung bleibt stehen, erneuter Versuch möglich", async () => {
    reply.book = { ok: false, saved: true, error: "Die Periode ist geschlossen. Die Kontierung ist gespeichert, gebucht wurde nichts." };
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} />);
    fireEvent.click(button("Buchen"));
    expect((await screen.findByRole("alert")).textContent).toContain("gebucht wurde nichts");
    expect(button("Buchen").disabled).toBe(false);
  });

  it("privat bezahlt sendet das Einlagekonto; Konten mit IBAN und Kasse mit Kassenbuch sind nicht wählbar", async () => {
    const d = dto({ allocation: { lines: [savedLine] }, blockers: [] });
    d.moneyAccounts = [{ ...d.moneyAccounts[0], blockedVia: "BANK" }, { ...d.moneyAccounts[1], blockedVia: "CASHBOOK" }, d.moneyAccounts[2]];
    render(<IncomingBookingPanel id="inc1" dto={d} />);
    expect((screen.getByRole("option", { name: /Bank \(1200\).*Bankabgleich/ }) as HTMLOptionElement).disabled).toBe(true);
    expect((screen.getByRole("option", { name: /Kasse \(1000\).*Kassenbuch/ }) as HTMLOptionElement).disabled).toBe(true);
    expect((screen.getByRole("option", { name: "Privat bezahlt (Einlage)" }) as HTMLOptionElement).disabled).toBe(false);
    fireEvent.change(screen.getByLabelText("Zahlweg"), { target: { value: "1890" } });
    fireEvent.click(button("Buchen"));
    await waitFor(() => expect(calls.book).toHaveLength(1));
    expect(calls.book[0][1]).toMatchObject({ booking: { mode: "PAID", moneyAccountNumber: 1890 } });
  });

  it("Kassenbon ohne Vorschlag zum Zahlweg: Der Zahlweg wird nicht geraten", () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion, docType: "RECEIPT" })} />);
    expect(value("Zahlweg")).toBe("");
    fireEvent.click(button("Buchen"));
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
    fireEvent.click(button("Buchen"));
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
    expect(button("Buchen").disabled).toBe(false);
  });

  it("Summenabweichung: sichtbar, Buchen gesperrt, Details offen, ein Klick gleicht an", () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ allocation: { lines: [{ ...savedLine, netCents: 9000, taxCents: 1710 }] }, blockers: ["ALLOCATION_SUM_MISMATCH"] })} />);
    expect(screen.getByText(/Differenz 11,90\s€ \(Buchen gesperrt\)/)).toBeTruthy();
    expect(button("Buchen").disabled).toBe(true);
    expect(screen.getByLabelText("Netto").closest("details")?.open).toBe(true);
    fireEvent.click(button("An den Beleg anpassen"));
    expect(value("Netto")).toBe("100,00");
    expect(button("Buchen").disabled).toBe(false);
  });

  it("Nur speichern sendet Cent und bucht nicht", async () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ allocation: { lines: [savedLine] }, blockers: [] })} />);
    expect(screen.getByText("Gespeichert, noch nicht gebucht.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Nur speichern" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Netto"), { target: { value: "50,00" } });
    expect(button("Buchen").disabled).toBe(true);
    fireEvent.click(button("Nur speichern"));
    await waitFor(() => expect(calls.save).toHaveLength(1));
    expect(calls.save[0]).toEqual(["inc1", { allocation: { lines: [{ categoryKey: "BUEROBEDARF", netCents: 5000, taxCode: "VST19", text: "Papier" }] } }]);
    expect(calls.book).toHaveLength(0);
  });

  it("aufteilen: zweiter Teil, Rest auf Knopfdruck, Bestätigung nennt beide Teile", async () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} />);
    fireEvent.click(button("Auf mehrere Kategorien aufteilen"));
    fireEvent.change(screen.getByLabelText("Netto Teil 1"), { target: { value: "60,00" } });
    fireEvent.click(button(/^Rest 47,60\s€ in Teil 2$/));
    expect(value("Netto Teil 2")).toBe("40,00");
    fireEvent.click(button("Buchen"));
    expect(screen.getByRole("alert").textContent).toBe("Teil 2: Bitte eine Kategorie wählen.");
    pickCategory("Kategorie Teil 2", "Bewirtung nicht abzugsfähig");
    expect(value("Umsatzsteuer Teil 2")).toBe("VST_NICHT_ABZ");
    expect(value("Netto Teil 2")).toBe("40,00");
    reply.book = { ok: false, concerns: [{ code: "NEW_SUPPLIER" }], payments: null };
    fireEvent.click(button("Buchen"));
    await screen.findByRole("button", { name: "Jetzt buchen" });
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
    expect(screen.queryByRole("button", { name: "Buchen" })).toBeNull();
  });

  it("Fremdwährung: Grund sichtbar, Buchen gesperrt", () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion, blockers: ["CURRENCY_UNSUPPORTED", "ALLOCATION_MISSING"] })} />);
    expect(button("Buchen").disabled).toBe(true);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  describe("Kurs bei Fremdwährung", () => {
    const usd = { currency: "USD", grossCents: 2000, proposal: { rateMicros: 1_084_000, source: "BMF_MONTHLY", day: "2451-03-01" }, current: null };
    const own = { rateMicros: 1_100_000, source: "MANUAL", day: "2451-03-10" };
    const withRate = (foreign: IncomingPanelDto["foreign"], over: Partial<IncomingPanelDto["view"]> = {}): IncomingPanelDto => ({ ...dto({ suggestion, ...over }), foreign });
    const noRate = { header: { issueDay: "2451-03-10", grossCents: 2000, currency: "USD" }, blockers: ["CURRENCY_UNSUPPORTED"] } as Partial<IncomingPanelDto["view"]>;
    const rateField = () => screen.getByLabelText(/So viele USD/) as HTMLInputElement;
    const text = () => screen.getByRole("region").textContent!.replace(/\u00a0/g, " ");

    it("ohne Kurs: nur die Kursfrage mit Vorschlag, live umgerechnet, ein Knopf", async () => {
      render(<IncomingBookingPanel id="inc1" dto={withRate(usd, noRate)} />);
      expect(screen.queryByRole("button", { name: "Buchen" })).toBeNull();
      expect(rateField().value).toBe("1,0840");
      expect(text()).toContain("Rechnung über 20,00 USD, das sind 18,45 €");
      expect(text()).toContain("Vorschlag: Durchschnittskurs 03/2451");
      fireEvent.change(rateField(), { target: { value: "1,1" } });
      expect(text()).toContain("das sind 18,18 €");
      expect(text()).toContain("Vorschlag war 1,0840");
      fireEvent.click(button("Kurs übernehmen"));
      await waitFor(() => expect(calls.rate).toEqual([["inc1", { rateMicros: 1_100_000 }]]));
    });

    it("ungültiger Kurs: nichts absendbar; Ablehnung des Servers bleibt sichtbar", async () => {
      reply.rate = { ok: false, error: "Der Zeitraum ist geschlossen." };
      render(<IncomingBookingPanel id="inc1" dto={withRate(usd, noRate)} />);
      fireEvent.change(rateField(), { target: { value: "1.0.8" } });
      expect(button("Kurs übernehmen").disabled).toBe(true);
      fireEvent.change(rateField(), { target: { value: "0" } });
      expect(button("Kurs übernehmen").disabled).toBe(true);
      fireEvent.change(rateField(), { target: { value: "1,0840" } });
      fireEvent.click(button("Kurs übernehmen"));
      expect((await screen.findByRole("alert")).textContent).toBe("Der Zeitraum ist geschlossen.");
    });

    it("kein Vorschlag: leeres Feld und Weg zu den Wechselkursen", () => {
      render(<IncomingBookingPanel id="inc1" dto={withRate({ ...usd, proposal: null }, noRate)} />);
      expect(rateField().value).toBe("");
      expect(button("Kurs übernehmen").disabled).toBe(true);
      expect(screen.getByRole("link", { name: "Wechselkurse abrufen" }).getAttribute("href")).toBe("/einstellungen/kurse");
    });

    it("mit Kurs: eine Zeile und das Buchungsformular; gebucht nicht mehr änderbar", () => {
      const { unmount } = render(<IncomingBookingPanel id="inc1" dto={withRate({ ...usd, current: own })} />);
      expect(text()).toContain("Rechnung über 20,00 USD, das sind 18,18 € (Kurs 1,1000, selbst eingetragen)");
      expect(screen.queryByRole("button", { name: "Kurs übernehmen" })).toBeNull();
      expect(button("Buchen")).toBeTruthy();
      fireEvent.click(button("Kurs ändern"));
      expect(rateField().value).toBe("1,1000");
      fireEvent.click(button("Abbrechen"));
      expect(screen.queryByLabelText(/So viele USD/)).toBeNull();
      unmount();
      const booking = { entryId: "e1", seq: 7, fiscalYear: 2451, mode: "OPEN" as const, bookingDay: "2451-03-10", bookedAt: null, bookedBy: null };
      render(<IncomingBookingPanel id="inc1" dto={withRate({ ...usd, current: own }, { allocation: { lines: [savedLine] }, booking, blockers: ["INCOMING_BOOKED"] })} />);
      expect(text()).toContain("das sind 18,18 €");
      expect(screen.queryByRole("button", { name: "Kurs ändern" })).toBeNull();
    });

    it("Bankzahlung mit Kursdifferenz: sichtbar und beim Buchen bestätigt", async () => {
      const match = { transactionId: "tx1", day: "2451-03-14", amountCents: 1899, skontoCents: 0, fxDifferenceCents: -81, counterpartyName: "Muster Inc.", remittance: "", allocatedCents: 0, reasons: ["NUMBER" as const, "FX" as const], strong: true };
      render(<IncomingBookingPanel id="inc1" dto={withRate({ ...usd, current: own }, { allocation: { lines: [{ ...savedLine, netCents: 1818, taxCents: 0, taxCode: "VST0" }] }, header: { issueDay: "2451-03-10", grossCents: 1818, currency: "EUR" }, blockers: [] })} payments={{ matches: [match], preselected: "tx1", wanted: null }} />);
      expect(text()).toContain("Muster Inc., 0,81 € Kursdifferenz");
      fireEvent.click(button("Buchen"));
      await waitFor(() => expect(calls.book).toHaveLength(1));
      expect(calls.book[0]![1]).toMatchObject({ payment: { transactionId: "tx1", amountCents: 1899, fxSettled: true } });
    });

    describe("Angaben im selben Formular", () => {
      const manual = { supplierName: "Muster Inc.", number: "A-1", issueDate: "2451-03-10", grossCents: 2000, currency: "USD", taxes: [{ rateBasisPoints: 1900, netCents: 1681, taxCents: 319 }] };
      const header = { manual, merged: null, prefill: false };
      const eur = { header: { issueDay: "2451-03-10", grossCents: 1818, currency: "EUR" }, suggestion: [{ categoryKey: "BUEROBEDARF", netCents: 1818, taxCode: "VST0" as const, taxCents: 0, source: "SUGGESTION" as const }] };

      it("mit Kurs: Angaben bleiben in USD, kontiert wird in Euro", async () => {
        render(<IncomingBookingPanel id="inc1" dto={withRate({ ...usd, current: own }, eur)} header={header} />);
        expect(value(/^Bruttobetrag/)).toBe("20,00");
        fireEvent.change(screen.getByLabelText(/^Bruttobetrag/), { target: { value: "22,00" } });
        fireEvent.click(button("Buchen"));
        await waitFor(() => expect(calls.book).toHaveLength(1));
        const sent = calls.book[0]![1] as { manual: object; allocation: object };
        expect(sent.manual).toMatchObject({ grossCents: 2200, currency: "USD" });
        expect(sent.allocation).toEqual({ lines: [{ categoryKey: "BUEROBEDARF", netCents: 2000, taxCode: "VST0" }] });
      });

      it("ohne gültigen Kurs (neue Währung, anderes Datum): erst speichern, nichts buchbar", async () => {
        render(<IncomingBookingPanel id="inc1" dto={withRate({ ...usd, current: own }, eur)} header={header} />);
        fireEvent.change(screen.getByLabelText(/^Belegdatum/), { target: { value: "2451-04-10" } });
        expect(screen.queryByRole("button", { name: "Buchen" })).toBeNull();
        fireEvent.click(button("Speichern und weiter zum Kurs"));
        await waitFor(() => expect(calls.save).toHaveLength(1));
        expect(calls.save[0]![1]).toMatchObject({ manual: { currency: "USD", issueDate: "2451-04-10" } });
        expect(calls.save[0]![1]).not.toHaveProperty("allocation");
        await screen.findByText(/Es fehlt der Kurs/);
      });
    });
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
    expect(screen.queryByRole("button", { name: "Buchen" })).toBeNull();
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

  it("Fremdwährung: abweichender Betrag nur mit Häkchen als Kursdifferenz", async () => {
    render(<IncomingAccountingPayments id="inc1" dto={booked({ openCents: 1845, fx: { currency: "USD", grossCents: 2000, rateMicros: 1_084_000 } })} />);
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.change(screen.getByLabelText("Zahlbetrag"), { target: { value: "5,00" } });
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.change(screen.getByLabelText("Zahlbetrag"), { target: { value: "18,99" } });
    const box = screen.getByRole("checkbox", { name: /vollständig bezahlt \(0,54.€ Kursdifferenz\)/ }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Zahlung erfassen" }));
    await waitFor(() => expect(calls.pay).toHaveLength(1));
    expect(calls.pay[0]![1]).toMatchObject({ amountCents: 1899, skontoCents: 0, fxSettled: true });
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
  const radio = (name: RegExp) => screen.getByRole<HTMLInputElement>("radio", { name });

  it("einziger sicherer Treffer: vorausgewählt, ein Knopf, eine Bestätigung, ein Aufruf; kein Zahlweg, kein Datum", async () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} payments={{ matches: [match()], preselected: "tx1", wanted: null }} nextOpen={null} fromBank="tx1" />);
    expect(screen.getByText("Passende Bankzahlung gefunden")).toBeTruthy();
    expect(radio(/12\.0?3\.2451, 119,00.*Muster GmbH/).checked).toBe(true);
    expect(screen.queryByLabelText("Zahlweg")).toBeNull();
    expect(screen.queryByLabelText("Buchungsdatum")).toBeNull();
    reply.book = [{ ok: false, concerns: [{ code: "PAYMENT_LINK" }], payments: null }];
    fireEvent.click(button("Buchen"));
    await screen.findByRole("button", { name: "Jetzt buchen" });
    expect(screen.queryByText("Bitte kurz prüfen:")).toBeNull();
    expect(screen.getByText(/Verknüpft mit der Bankzahlung vom 12\.0?3\.2451, 119,00.*Muster GmbH\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Jetzt buchen" }));
    await screen.findByText(/Gebucht als/);
    const payment = { transactionId: "tx1", amountCents: 11900, skontoCents: 0, expectedAllocatedCents: 0, idempotencyKey: expect.any(String) };
    expect(calls.book[1]).toEqual(["inc1", { allocation, booking: { mode: "OPEN" }, payment, confirmed: ["PAYMENT_LINK", "PAYMENT_LINK"], knownPayments: ["tx1"] }]);
    expect(screen.getByRole("link", { name: "Zurück zum Bankabgleich" }).getAttribute("href")).toBe("/bankabgleich");
  });

  it("mehrere Treffer: keiner vorausgewählt, Auswahl nötig; ohne Auswahl bleibt es beim gewohnten Weg", () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} payments={{ matches: [match(), match({ transactionId: "tx2", day: "2451-03-14" })], preselected: null, wanted: null }} />);
    expect(screen.getByText(/Mehrere Bankzahlungen passen/)).toBeTruthy();
    expect(radio(/Keine davon/).checked).toBe(true);
    expect(screen.getByLabelText("Zahlweg")).toBeTruthy();
    fireEvent.click(radio(/14\.0?3\.2451/));
    expect(screen.queryByLabelText("Zahlweg")).toBeNull();
    fireEvent.click(radio(/Keine davon/));
    expect(screen.getByLabelText("Zahlweg")).toBeTruthy();
  });

  it("Ablehnung: Meldung, neue Id beim nächsten Versuch; ohne Antwort dieselbe Id", async () => {
    reply.book = { ok: false, saved: false, error: "Es wurde nichts gebucht und nichts verknüpft." };
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} payments={{ matches: [match()], preselected: "tx1", wanted: null }} />);
    const attempt = async (text: string) => {
      const before = calls.book.length;
      fireEvent.click(button("Buchen"));
      await waitFor(() => expect(calls.book).toHaveLength(before + 1));
      await screen.findByText(text);
      await waitFor(() => expect(button("Buchen").disabled).toBe(false));
    };
    await attempt("Es wurde nichts gebucht und nichts verknüpft.");
    reply.book = new Error("Netz weg");
    const lost = "Keine Antwort vom Server. Bitte die Seite neu laden und nachsehen, ob der Beleg gebucht wurde.";
    await attempt(lost);
    await attempt(lost);
    const keys = calls.book.map((c) => (c[1] as { payment: { idempotencyKey: string } }).payment.idempotencyKey);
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
    render(<IncomingBookingPanel id="inc1" dto={dto({ header: { issueDay: null, grossCents: null, currency: null }, blockers: ["HEADER_MISSING"] })} payments={{ matches: [], preselected: null, wanted }} fromBank="tx1" />);
    expect(screen.getByText(/Zahlung aus dem Bankabgleich: 12\.0?3\.2451, 60,00/)).toBeTruthy();
    expect(screen.getByText(wanted.problem)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Zurück zum Bankabgleich" })).toBeTruthy();
  });
});

describe("Angaben und Buchung in einem Formular", () => {
  const field = <V,>(value: V) => ({ value, origin: "PDF_TEXT" as const, extractionId: "ex1" });
  const merged = {
    fields: { supplierName: field("Bürohaus Muster"), number: field("R-77"), issueDate: field("2451-03-10"), currency: field("EUR"), grossCents: field(11900), netCents: field(10000), taxCents: field(1900), taxes: field([{ rateBasisPoints: 1900, netCents: 10000, taxCents: 1900 }]) },
    hints: [],
    plausible: true,
    ibanUnconfirmed: false,
  };
  const header = { manual: null, merged, prefill: true };
  const manual = { supplierName: "Bürohaus Muster", number: "R-77", issueDate: "2451-03-10", currency: "EUR", grossCents: 11900, netCents: 10000, taxCents: 1900, taxes: [{ rateBasisPoints: 1900, netCents: 10000, taxCents: 1900 }] };

  it("Erkanntes ist vorbelegt; ein Klick speichert Angaben und Kontierung und bucht", async () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} header={header} />);
    expect(value(/^Lieferant/)).toBe("Bürohaus Muster");
    expect([value(/^Belegnummer \(optional\)/), value(/^Belegdatum/), value(/^Bruttobetrag/)]).toEqual(["R-77", "2451-03-10", "119,00"]);
    // Eingeklapptes ist in Kurzform zu sehen.
    expect(screen.getByText(/Netto 100,00 · 19 % Steuer 19,00/).closest("summary")).toBeTruthy();
    fireEvent.click(button("Buchen"));
    await screen.findByText(/Gebucht als/);
    expect(calls.book).toEqual([["inc1", { manual, extractionId: "ex1", allocation, booking: { mode: "OPEN" }, confirmed: [], knownPayments: [] }]]);
  });

  it("anderer Betrag: Kontierung folgt, die erkannte Aufteilung fällt weg", async () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} header={header} />);
    fireEvent.change(screen.getByLabelText(/^Bruttobetrag/), { target: { value: "238,00" } });
    fireEvent.click(button("Buchen"));
    await screen.findByText(/Gebucht als/);
    const sent = calls.book[0][1] as { manual: object; allocation: object };
    expect(sent.manual).toEqual({ supplierName: "Bürohaus Muster", number: "R-77", issueDate: "2451-03-10", currency: "EUR", grossCents: 23800 });
    expect(sent.allocation).toEqual({ lines: [{ categoryKey: "BUEROBEDARF", netCents: 20000, taxCode: "VST19" }] });
  });

  it("Pflichtangabe fehlt: kein Aufruf; über 250 € ist auch die Belegnummer Pflicht", () => {
    render(<IncomingBookingPanel id="inc1" dto={dto({ suggestion })} header={header} />);
    const input = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;
    fireEvent.change(input(/^Belegnummer \(optional\)/), { target: { value: "" } });
    expect(input(/^Belegnummer \(optional\)/).required).toBe(false);
    fireEvent.change(input(/^Bruttobetrag/), { target: { value: "250,01" } });
    expect(input(/^Belegnummer(?! \(opt)/).required).toBe(true);
    fireEvent.click(button("Buchen"));
    expect(calls.book).toHaveLength(0);
  });

  it("nach der Eingabe kommen Vorschlag und Bankzahlung dazu, eigene Eingaben bleiben", async () => {
    const match = { transactionId: "tx1", day: "2451-03-12", amountCents: 11900, skontoCents: 0, counterpartyName: "Muster GmbH", remittance: "", allocatedCents: 0, reasons: ["AMOUNT" as const], strong: true };
    reply.preview = { ok: true, data: { dto: { ...dto({ suggestion }), suggestionReason: "wie zuletzt" }, payments: { matches: [match], preselected: "tx1", wanted: null } } };
    render(<IncomingBookingPanel id="inc1" dto={dto({ header: { issueDay: null, grossCents: null, currency: null }, blockers: ["HEADER_MISSING"] })} header={{ manual: null, merged: null, prefill: true }} />);
    for (const [label, v] of [["Lieferant", "Bürohaus Muster"], ["Belegdatum", "2451-03-10"], ["Bruttobetrag", "119,00"]]) {
      const el = screen.getByLabelText(label);
      fireEvent.change(el, { target: { value: v } });
      fireEvent.blur(el);
    }
    await screen.findByText("Passende Bankzahlung gefunden");
    expect(calls.preview).toEqual([["inc1", { supplierName: "Bürohaus Muster", issueDate: "2451-03-10", grossCents: 11900, currency: "EUR" }, null]]);
    expect(value("Kategorie")).toBe("Bürobedarf");
    expect(value(/^Lieferant/)).toBe("Bürohaus Muster");
    expect(screen.getByText(/wie zuletzt/)).toBeTruthy();
  });

  it("nur speichern geht auch ohne Kategorie", async () => {
    render(<IncomingBookingPanel id="inc1" dto={dto()} header={header} />);
    fireEvent.click(button("Nur speichern"));
    await screen.findByText(/Es fehlt die Kategorie/);
    expect(calls.save).toEqual([["inc1", { manual, extractionId: "ex1" }]]);
  });
});

describe("Meldung nach dem Buchen", () => {
  const booked = { id: "inc1", label: "Bürohaus Muster, 119,00 €", seq: 3, fiscalYear: 2451, linked: false };

  it("nennt den Beleg und nimmt die Buchung auf Wunsch zurück; die Rückmeldung bleibt stehen", async () => {
    const { rerender } = render(<BookedNotice id="inc1" booked={booked} />);
    expect(screen.getByRole("status").textContent).toMatch(/Gebucht: Bürohaus Muster, 119,00.*3\/2451/);
    fireEvent.click(button("Rückgängig"));
    await screen.findByText(/Buchung zurückgenommen/);
    expect(calls.undo).toEqual([["inc1"]]);
    rerender(<BookedNotice id="inc1" booked={null} />);
    expect(screen.getByText(/Buchung zurückgenommen/)).toBeTruthy();
  });

  it("nicht mehr gebucht: keine Meldung", () => {
    expect(render(<BookedNotice id="inc1" booked={null} />).container.innerHTML).toBe("");
  });
});
