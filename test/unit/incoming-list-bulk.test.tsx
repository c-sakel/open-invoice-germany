// @vitest-environment jsdom
/** Belegliste: Vorschläge je Zeile, Mehrfachauswahl mit Ergebnis je Beleg, „Als bezahlt“ an der Zeile. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { BulkOptions } from "@/components/incoming/IncomingBulkBar";
import type { IncomingRowView } from "@/components/incoming/IncomingList";

const calls = vi.hoisted(() => ({ book: [] as unknown[], category: [] as unknown[], paid: [] as unknown[] }));
const reply = vi.hoisted(() => ({ paid: null as unknown }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/eingang/bulk-actions", () => ({
  bookSureAction: async (ids: string[]) => (calls.book.push(ids), { ok: true, data: ids.map((id) => ({ id, label: `Beleg ${id}`, ok: id === "a", text: id === "a" ? "Gebucht (Nr. 1/2449)." : "Der Betrag ist ungewöhnlich hoch." })) }),
  setCategoryAction: async (ids: string[], key: string) => (calls.category.push([ids, key]), { ok: true, data: ids.map((id) => ({ id, label: id, ok: true, text: "gesetzt" })) }),
  markPaidAction: async (input: unknown) => {
    calls.paid.push(input);
    if (reply.paid instanceof Error) throw reply.paid;
    return reply.paid ?? { ok: true, data: (input as { items: { id: string }[] }).items.map((i) => ({ id: i.id, label: i.id, ok: true, text: "erfasst" })) };
  },
}));
const { IncomingList } = await import("@/components/incoming/IncomingList");

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
});
afterEach(() => {
  cleanup();
  reply.paid = null;
  for (const l of Object.values(calls)) l.length = 0;
});

const row = (id: string, over: Partial<IncomingRowView> = {}): IncomingRowView =>
  ({ id, status: "NEW", docType: "INVOICE", validationStatus: "NOT_APPLICABLE", receivedAt: "2449-03-01T10:00:00.000Z", originalFileName: `${id}.pdf`, number: null, grossCents: null, payableCents: null, supplierName: null, supplierContactId: null, currency: null, dueAt: null, duplicateOfId: null, manual: null, hints: [], kind: "OTHER", accounting: "ON", booked: false, ...over }) as unknown as IncomingRowView;
const suggested = { suggested: { supplierName: "Bürohaus Muster", number: "V-1", grossCents: 4_760, currency: "EUR" }, category: null, openCents: null };
const BULK: BulkOptions = {
  today: "2449-03-05",
  lastAccount: 1210,
  categories: [{ key: "BUEROBEDARF", name: "Bürobedarf", kind: "EXPENSE", defaultTaxCode: "VST19" }] as unknown as BulkOptions["categories"],
  moneyAccounts: [
    { number: 1200, name: "Bank", systemKey: "BANK", blockedVia: "BANK" },
    { number: 1210, name: "Geschäftskarte", systemKey: null, blockedVia: null },
  ],
};
async function show(rows: IncomingRowView[], bulk: BulkOptions = BULK) {
  await act(async () => {
    render(<IncomingList rows={rows} tab="ALL" counts={{}} validationCounts={{}} pruefung={null} page={1} pageCount={1} today={BULK.today} bulk={bulk} suggestions={Promise.resolve({ a: { name: "Bürobedarf", sure: true } })} />);
  });
}

/** Tabelle und Kartenliste stehen beide im Dokument (CSS blendet eine aus); geprueft wird an den Karten. */
const cards = () => within(screen.getByRole("list", { name: "Belege" }));

describe("Belegliste", () => {
  it("zeigt Erkanntes als Vorschlag statt „Betrag fehlt“ und führt zu „Prüfen und buchen“", async () => {
    await show([row("a", { extras: suggested }), row("b")]);
    const [a, b] = cards().getAllByRole("listitem");
    expect(a!.textContent).toMatch(/Bürohaus Muster.*Vorschlag.*Nummer: V-1.*47,60.*Bürobedarf.*Vorschlag/);
    expect(a!.textContent).not.toContain("Betrag fehlt");
    expect(within(a!).getByRole("link", { name: "Prüfen und buchen: Bürohaus Muster" })).toBeTruthy();
    expect(b!.textContent).toMatch(/Lieferant unbekannt.*Betrag fehlt/);
  });

  it("Sichere buchen nennt je Beleg das Ergebnis, Übersprungenes zuerst mit Grund und Link", async () => {
    await show([row("a", { extras: suggested }), row("b", { extras: suggested })]);
    expect(screen.queryByRole("button", { name: "Sichere buchen" })).toBeNull();
    for (const box of cards().getAllByRole("checkbox", { name: /auswählen/ })) fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Sichere buchen" }));
    const result = await screen.findByRole("region", { name: "Ergebnis" });
    expect(calls.book).toEqual([["a", "b"]]);
    expect(within(result).getByRole("status").textContent).toBe("1 von 2 erledigt, 1 übersprungen");
    expect(within(result).getAllByRole("listitem").map((l) => l.textContent)).toEqual(["– Beleg b: Der Betrag ist ungewöhnlich hoch.", "✓ Beleg a: Gebucht (Nr. 1/2449)."]);
    expect(within(result).getByRole("link", { name: "Beleg b" }).getAttribute("href")).toBe("/eingang/b");
  });

  it("erledigte und abgelehnte Belege sind nicht wählbar; ohne Buchhaltung bleibt nur „Als bezahlt markieren“", async () => {
    await show([row("fertig", { booked: true, extras: { suggested: null, category: "Bürobedarf", openCents: null } }), row("weg", { status: "REJECTED" }), row("c", { accounting: "OFF", grossCents: 100 })], { ...BULK, categories: [], moneyAccounts: [] });
    const boxes = cards().getAllByRole("checkbox", { name: /auswählen/ });
    expect(boxes).toHaveLength(1);
    fireEvent.click(boxes[0]!);
    expect(screen.queryByRole("button", { name: "Sichere buchen" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Kategorie setzen" })).toBeNull();
    expect(screen.getByRole("button", { name: "Als bezahlt markieren" })).toBeTruthy();
  });

  it("Bezahlt an der Zeile: Datum und Konto vorbelegt, Bankkonto gesperrt; nach „keine Antwort“ dieselbe Id", async () => {
    await show([row("a", { booked: true, supplierName: "Bürohaus Muster", grossCents: 11_900, extras: { suggested: null, category: "Bürobedarf", openCents: 5_000 } })]);
    expect(cards().getByRole("listitem").textContent).toContain("offen 50,00");
    fireEvent.click(cards().getByRole("button", { name: "Als bezahlt markieren: Bürohaus Muster" }));
    const konto = screen.getByLabelText("Konto") as HTMLSelectElement;
    expect([(screen.getByLabelText("Bezahlt am") as HTMLInputElement).value, konto.value]).toEqual(["2449-03-05", "1210"]);
    expect(konto.querySelector<HTMLOptionElement>('option[value="1200"]')!.disabled).toBe(true);
    reply.paid = new Error("offline");
    fireEvent.click(screen.getByRole("button", { name: "Als bezahlt markieren" }));
    await screen.findByText(/Keine Antwort vom Server/);
    reply.paid = null;
    fireEvent.click(screen.getByRole("button", { name: "Als bezahlt markieren" }));
    await waitFor(() => expect(calls.paid).toHaveLength(2));
    expect(calls.paid[0]).toMatchObject({ paidOn: "2449-03-05", moneyAccountNumber: 1210, items: [{ id: "a" }] });
    expect(calls.paid[1]).toEqual(calls.paid[0]);
  });

  it("ohne frühere Zahlung und mit mehreren Konten ist keines vorbelegt; bezahlt steht am Ende der Zeile", async () => {
    const extras = { suggested: null, category: "Bürobedarf", openCents: 5_000 };
    await show([row("a", { booked: true, supplierName: "Muster", extras }), row("b", { booked: true, extras: { ...extras, openCents: null } })], { ...BULK, lastAccount: null, moneyAccounts: [...BULK.moneyAccounts, { number: 1890, name: "Privat", systemKey: "PRIVATE_DEPOSIT", blockedVia: null }] });
    fireEvent.click(cards().getByRole("button", { name: "Als bezahlt markieren: Muster" }));
    expect((screen.getByLabelText("Konto") as HTMLSelectElement).value).toBe("");
    expect(cards().getAllByRole("listitem")[1]!.textContent).toContain("Gebucht und bezahlt");
  });
});
