// @vitest-environment jsdom
/**
 * Bankabgleich zum Klicken: Vorschlag je Zeile, Menue, Sammeluebernahme mit Ergebnis je Zeile, Rueckweg, Zuordnungsdialog in zwei
 * Schritten, Eigenbeleg, Beleg-Upload zur Zahlung. Server-Actions gemockt, erfundene Werte.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BankProposal } from "@/domain/accounting/bank/proposal";
import type { BankRowView } from "@/components/bank/bank-view";

const calls = vi.hoisted(() => ({ accept: [] as unknown[], undo: [] as unknown[], assign: [] as unknown[][], push: [] as string[], link: [] as unknown[], refresh: 0 }));
const reply = vi.hoisted(() => ({ accept: null as unknown, undo: null as unknown, assign: null as unknown, context: null as unknown, link: null as unknown, hits: [] as unknown[] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => calls.refresh++, push: (h: string) => calls.push.push(h) }) }));
vi.mock("@/app/bankabgleich/accounting-actions", () => ({
  acceptProposalsAction: async (i: { items: Array<{ transactionId: string }> }) => {
    calls.accept.push(i);
    if (reply.accept instanceof Error) throw reply.accept;
    return reply.accept ?? { ok: true, data: i.items.map((x) => ({ transactionId: x.transactionId, ok: true, error: null, undo: { matchIds: [], assignmentIds: [`asg-${x.transactionId}`] } })) };
  },
  undoAcceptedAction: async (i: { items: Array<{ transactionId: string }> }) => (calls.undo.push(i), reply.undo ?? { ok: true, data: i.items.map((x) => ({ transactionId: x.transactionId, ok: true, error: null })) }),
  assignAction: async (...a: unknown[]) => (calls.assign.push(a), reply.assign ?? { ok: true, data: { assignments: 1, receiptMissing: false, ownReceipt: null, restCents: 0, status: "MATCHED", replayed: false } }),
  loadAssignContextAction: async () => reply.context,
  searchIncomingAction: async () => ({ ok: true, data: reply.hits }),
  linkReceiptAction: async (i: unknown) => (calls.link.push(i), reply.link ?? { ok: true, data: { mode: "BANK", replayed: false } }),
  ownReceiptAction: async () => ({ ok: false, error: "x" }),
  createRuleFromLearnedAction: async () => ({ ok: true, data: { ruleId: "r" } }),
  undoAssignmentAction: async () => ({ ok: true, data: {} }),
}));
vi.mock("@/app/bankabgleich/actions", () => ({
  confirmMatchAction: async () => ({ ok: true, data: { payments: 1 } }),
  ignoreAction: async () => ({ ok: true, data: {} }),
  reopenAction: async () => ({ ok: true, data: {} }),
  returnAction: async () => ({ ok: true, data: {} }),
  undoAction: async () => ({ ok: true, data: {} }),
  searchInvoicesAction: async () => ({ ok: true, data: [] }),
}));

const { BankTransactionTable } = await import("@/components/bank/BankTransactionTable");

const { MissingReceiptsList } = await import("@/components/bank/MissingReceiptsList");

const CONTEXT = {
  ok: true,
  data: {
    restCents: 10000,
    allocatedCents: 0,
    moneyAccountMissing: false,
    categories: [
      { key: "BUEROBEDARF", name: "Bürobedarf", direction: "EXPENSE", defaultTaxCode: "VST19", receiptRequired: true },
      { key: "BANKGEBUEHREN", name: "Bankgebühren", direction: "EXPENSE", defaultTaxCode: null, receiptRequired: false },
      { key: "PRIVATENTNAHME", name: "Privatentnahme", direction: "PRIVATE", defaultTaxCode: null, receiptRequired: false },
      { key: "UMBUCHUNG", name: "Umbuchung", direction: "TRANSFER", defaultTaxCode: null, receiptRequired: false },
    ],
    counterparts: [{ id: "tx-b", bookingDate: "2472-05-11T00:00:00.000Z", direction: "CRDT", amountCents: 10000, status: "OPEN", accountIbanMasked: "DE02 **** 2051" }],
  },
};
const catalog = { enabled: true, cashBooks: [{ id: "cb1", name: "Ladenkasse" }], taxCodes: [{ code: "VST19", side: "IN" as const, rateBasisPoints: 1900 }, { code: "VST7", side: "IN" as const, rateBasisPoints: 700 }] };

beforeAll(() => {
  // jsdom kennt showModal/close nicht.
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event("close")); };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  calls.accept.length = calls.undo.length = calls.assign.length = calls.push.length = calls.link.length = calls.refresh = 0;
  Object.assign(reply, { accept: null, undo: null, assign: null, link: null, context: CONTEXT, hits: [] });
});
reply.context = CONTEXT;

const row = (id: string, over: Partial<BankRowView> = {}): BankRowView => ({
  id, bookingDate: "2472-05-10T00:00:00.000Z", amountCents: 10000, currency: "EUR", direction: "DBIT", counterpartyName: `Partei ${id}`, counterpartyIban: null, remittance: "Zweck",
  endToEndId: null, returnReason: null, status: "OPEN", allocatedCents: 0, ignoredReason: null, matches: [], suggestions: [], returnSuggestions: [], payoutHint: null, kind: "REGULAR", debitSuggestions: [], ruleSuggestion: null, assignments: [], ...over,
});
const category = (over: object = {}) => ({ kind: "CATEGORY", level: "SURE", acceptable: true, fingerprint: "a".repeat(64), notes: [], source: "RULE", ruleName: "Büro", reason: null, categoryName: "Bürobedarf", taxCode: "VST19", ...over }) as BankProposal;
const receipt = (over: object = {}) =>
  ({ kind: "RECEIPT", level: "SURE", acceptable: true, fingerprint: "b".repeat(64), notes: [], incomingInvoiceId: "inc1", number: "R-123", supplierName: "Muster GmbH", amountCents: 10000, skontoCents: 0, booked: true, categories: [], reasons: ["NUMBER", "AMOUNT"], ...over }) as BankProposal;
const table = (rows: BankRowView[]) =>
  render(<BankTransactionTable rows={rows} tab="REVIEW" counts={{ REVIEW: rows.length, OPEN: rows.length, DONE: 0, ALL: rows.length }} page={1} pageCount={1} accounting={{ catalog, direction: "ALL" }} />);
const box = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name: new RegExp(name) });

const menu = (name: string) => {
  fireEvent.click(screen.getByRole("button", { name: `Mehr zu Partei ${name}` }));
  return within(screen.getByRole("menu"));
};

describe("Vorschlag je Zeile", () => {
  it("steht im Klartext mit Grund und Hinweisen; Annehmen bucht genau den angezeigten und lässt sich zurücknehmen", async () => {
    table([row("t1", { proposal: category({ notes: ["RECEIPT_MISSING"] }) }), row("t2", { proposal: receipt() })]);
    const items = screen.getAllByRole("listitem").map((l) => l.textContent);
    expect(items[0]).toContain("Kategorie Bürobedarf, 19 % Umsatzsteuer");
    expect(items[0]).toContain("Regel „Büro“");
    expect(items[0]).toContain("Beleg fehlt noch");
    expect(items[1]).toContain("Beleg R-123 von Muster GmbH");
    fireEvent.click(screen.getAllByRole("button", { name: "Annehmen" })[0]!);
    const undo = await screen.findByRole("button", { name: "Rückgängig" });
    expect(screen.getByRole("status").textContent).toContain("Gebucht: Partei t1, Kategorie Bürobedarf, 19 % Umsatzsteuer. Der Beleg fehlt noch.");
    expect(calls.accept).toEqual([{ items: [{ transactionId: "t1", fingerprint: "a".repeat(64) }] }]);
    expect(calls.refresh).toBe(1);
    fireEvent.click(undo);
    await screen.findByText("Zurückgenommen. Die Zahlung ist wieder offen.");
    expect(calls.undo).toEqual([{ items: [{ transactionId: "t1", matchIds: [], assignmentIds: ["asg-t1"] }] }]);
    expect(screen.queryByRole("button", { name: "Rückgängig" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Meldung schließen" }));
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("Rückgängig scheitert: sagt es und verweist auf die Buchung", async () => {
    reply.undo = { ok: true, data: [{ transactionId: "t1", ok: false, error: "Der Monat ist geschlossen." }] };
    table([row("t1", { proposal: category() })]);
    fireEvent.click(screen.getByRole("button", { name: "Annehmen" }));
    fireEvent.click(await screen.findByRole("button", { name: "Rückgängig" }));
    await screen.findByText("Nicht zurückgenommen. Der Monat ist geschlossen.");
    expect(screen.getByRole("link", { name: "Ansehen" }).getAttribute("href")).toBe("/bankabgleich?tab=DONE");
  });

  it("Ablehnung des Servers steht an der Zeile, nichts gilt als gebucht", async () => {
    reply.accept = { ok: true, data: [{ transactionId: "t1", ok: false, error: "Der Vorschlag gilt so nicht mehr." }] };
    table([row("t1", { proposal: category() })]);
    fireEvent.click(screen.getByRole("button", { name: "Annehmen" }));
    expect((await screen.findByRole("alert")).textContent).toContain("gilt so nicht mehr");
    expect(screen.queryByText(/Gebucht/)).toBeNull();
  });

  it("Unsicheres trägt „Bitte prüfen“; ohne Vorschlag heißt der Knopf „Zuordnen“", () => {
    table([row("t1", { proposal: receipt({ level: "CHECK" }) }), row("t2")]);
    const [first, second] = screen.getAllByRole("listitem");
    expect(within(first!).getByText("Bitte prüfen")).toBeTruthy();
    expect(within(first!).getByRole("button", { name: "Ändern" })).toBeTruthy();
    expect(second!.textContent).toContain("Kein Vorschlag");
    expect(within(second!).getByRole("button", { name: "Zuordnen" })).toBeTruthy();
    expect(within(second!).queryByRole("button", { name: "Annehmen" })).toBeNull();
  });

  it("ungebuchter Beleg ohne Kategorie: führt mit der Zahlung zum Beleg statt zu buchen", () => {
    table([row("t1", { proposal: receipt({ acceptable: false, booked: false, level: "CHECK" }) })]);
    expect(screen.queryByRole("button", { name: "Annehmen" })).toBeNull();
    expect(screen.getByRole("link", { name: "Beleg prüfen" }).getAttribute("href")).toBe("/eingang/inc1?zahlung=t1");
  });
});

describe("Menü der Zeile", () => {
  it("enthält Ignorieren, Kommt regelmäßig und bei Gelerntem die Regel", async () => {
    table([row("t1", { proposal: category({ source: "LEARNED", ruleName: null, reason: "wie beim letzten Mal" }) })]);
    const items = menu("t1");
    expect(items.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Ignorieren", "Kommt regelmäßig", "Regel daraus anlegen"]);
    expect(items.getByRole("menuitem", { name: "Kommt regelmäßig" }).getAttribute("href")).toBe("/buchhaltung/regelmaessig/neu?zahlung=t1");
    fireEvent.click(items.getByRole("menuitem", { name: "Regel daraus anlegen" }));
    await screen.findByText(/Regel angelegt/);
  });

  it("Ignorieren öffnet den Dialog mit Pflichtgrund", async () => {
    table([row("t1")]);
    fireEvent.click(menu("t1").getByRole("menuitem", { name: "Ignorieren" }));
    const d = within(screen.getByRole("dialog", { name: "Umsatz ignorieren" }));
    const confirm = d.getByRole<HTMLButtonElement>("button", { name: "Ignorieren" });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(d.getByLabelText("Grund"), { target: { value: "DUPLICATE" } });
    fireEvent.change(d.getByLabelText("Begründung"), { target: { value: "steht doppelt" } });
    fireEvent.click(confirm);
    await screen.findByText("Umsatz ignoriert.");
  });

  it("Esc schließt das Menü; Eingänge ohne offene Punkte haben keines", () => {
    table([row("t1"), row("t2", { direction: "CRDT", status: "MATCHED", allocatedCents: 10000 })]);
    menu("t1");
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("button", { name: "Mehr zu Partei t2" })).toBeNull();
  });
});

describe("Alle sicheren annehmen", () => {
  const rows = () => [
    row("sicher", { proposal: receipt({ fingerprint: "1".repeat(64) }) }),
    row("auch", { proposal: receipt({ fingerprint: "4".repeat(64) }) }),
    row("ohnebeleg", { proposal: category({ fingerprint: "2".repeat(64), notes: ["RECEIPT_MISSING"] }) }),
    row("unsicher", { proposal: receipt({ level: "CHECK", fingerprint: "3".repeat(64) }) }),
    row("leer"),
  ];
  const openBulk = () => fireEvent.click(screen.getByRole("button", { name: "Alle 2 sicheren annehmen" }));

  it("Dialog: vorausgewählt sind nur sichere ohne offene Punkte; Unsicheres steht gar nicht zur Wahl", () => {
    table(rows());
    openBulk();
    expect(calls.accept).toEqual([]);
    expect([box("Partei sicher").checked, box("Partei auch").checked, box("ohnebeleg").checked]).toEqual([true, true, false]);
    expect(screen.queryByRole("checkbox", { name: /Partei unsicher/ })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /Partei leer/ })).toBeNull();
    fireEvent.click(box("Partei sicher"));
    fireEvent.click(box("Partei auch"));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Jetzt buchen" }).disabled).toBe(true);
    // Erneutes Oeffnen beginnt mit der Vorauswahl.
    openBulk();
    expect(box("Partei sicher").checked).toBe(true);
  });

  it("bucht nach Bestätigung alle auf einmal und bietet einen gemeinsamen Rückweg", async () => {
    table(rows());
    openBulk();
    fireEvent.click(screen.getByRole("button", { name: "Jetzt buchen" }));
    await screen.findByText("2 Zahlungen gebucht.");
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    await screen.findByText("2 Zahlungen zurückgenommen. Sie sind wieder offen.");
    expect(calls.undo).toMatchObject([{ items: [{ transactionId: "sicher" }, { transactionId: "auch" }] }]);
  });

  it("nennt je Zeile das Ergebnis, wenn etwas scheitert", async () => {
    reply.accept = { ok: true, data: [{ transactionId: "sicher", ok: false, error: "Der Monat ist geschlossen." }, { transactionId: "ohnebeleg", ok: true, error: null }] };
    table(rows());
    openBulk();
    fireEvent.click(box("Partei auch"));
    fireEvent.click(box("ohnebeleg"));
    const dialog = screen.getByRole("dialog", { name: "2 Zahlungen buchen?" });
    expect(dialog.textContent).toContain("Bei 1 fehlt noch ein Beleg");
    fireEvent.click(within(dialog).getByRole("button", { name: "Jetzt buchen" }));
    const summary = await screen.findByText(/1 von 2 Zahlungen gebucht\. 1 nicht gebucht:/);
    const items = within(summary.parentElement!).getAllByRole("listitem").map((l) => l.textContent);
    expect(items).toEqual(["✗ Partei sicher, 100,00 €, Beleg R-123 von Muster GmbH: Der Monat ist geschlossen.", "✓ Partei ohnebeleg, 100,00 €, Kategorie Bürobedarf, 19 % Umsatzsteuer: gebucht"].map((t) => expect.stringMatching(t.replace(/\s/g, "\\s"))));
    expect(calls.accept).toEqual([{ items: [{ transactionId: "sicher", fingerprint: "1".repeat(64) }, { transactionId: "ohnebeleg", fingerprint: "2".repeat(64) }], onlySure: true }]);
  });

  it("keine Antwort: sagt offen, dass ein Teil gebucht sein kann", async () => {
    reply.accept = new Error("Netz weg");
    table(rows());
    openBulk();
    fireEvent.click(screen.getByRole("button", { name: "Jetzt buchen" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Ein Teil der Zahlungen kann gebucht sein");
  });
});

describe("Zuordnungsdialog", () => {
  async function open(r: BankRowView, button = "Zuordnen") {
    table([r]);
    fireEvent.click(screen.getByRole("button", { name: button }));
    return within(await screen.findByRole("dialog", { name: /Wofür war|Zahlung zuordnen/ }));
  }
  const line = () => (calls.assign[0]![1] as { assignments: unknown[] }).assignments;

  it("erst die Frage, dann nur die nötigen Felder: Kategorie ohne Beleg über den ganzen Betrag", async () => {
    const d = await open(row("t1", { ruleSuggestion: { ruleId: "r", ruleName: "Gebühren", categoryKey: "BANKGEBUEHREN", categoryName: "Bankgebühren", taxCode: null, autoBook: false } }));
    for (const card of ["Beleg vorhanden", "Kategorie ohne Beleg", "Privat", "Steuer", "Zwischen eigenen Konten", "Barkasse"]) expect(d.getByRole("button", { name: new RegExp(`^${card}`) })).toBeTruthy();
    expect(d.queryByRole("button", { name: "Jetzt buchen" })).toBeNull();
    fireEvent.click(d.getByRole("button", { name: /^Kategorie ohne Beleg/ }));
    expect(d.queryByLabelText(/^Betrag/)).toBeNull();
    await d.findByText("Vorschlag der Regel „Gebühren“");
    fireEvent.click(d.getByRole("button", { name: "Jetzt buchen" }));
    await screen.findByText("Gebucht.");
    expect(line()).toEqual([{ target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 10000 }]);
    expect(calls.assign[0]![2]).toBeUndefined();
  });

  it("Privat und eigene Konten: die einzige Kategorie ist gesetzt, die Gegenbuchung wählbar; „Andere Auswahl“ führt zurück", async () => {
    const d = await open(row("t1"));
    fireEvent.click(d.getByRole("button", { name: /^Privat/ }));
    expect(await d.findByText("Privatentnahme")).toBeTruthy();
    fireEvent.click(d.getByRole("button", { name: "Andere Auswahl" }));
    fireEvent.click(d.getByRole("button", { name: /^Zwischen eigenen Konten/ }));
    fireEvent.change(d.getByLabelText("Gegenbuchung"), { target: { value: "tx-b" } });
    fireEvent.click(d.getByRole("button", { name: "Jetzt buchen" }));
    await waitFor(() => expect(calls.assign).toHaveLength(1));
    expect(line()).toEqual([{ target: "CATEGORY", categoryKey: "UMBUCHUNG", amountCents: 10000, counterpartTransactionId: "tx-b" }]);
  });

  const LEARNED = { categoryKey: "BUEROBEDARF", categoryName: "Bürobedarf", categoryDirection: "EXPENSE", taxCode: "VST19", reason: "wie beim letzten Umsatz mit dieser IBAN" };

  it("Beleg erforderlich: nachreichen oder Eigenbeleg mit Grund, dann ohne Vorsteuer", async () => {
    reply.assign = { ok: true, data: { assignments: 1, receiptMissing: false, ownReceipt: { reference: "EB-1", problem: null }, restCents: 0, status: "MATCHED", replayed: false } };
    const d = await open(row("t1", { learnedSuggestion: LEARNED }));
    fireEvent.click(d.getByRole("button", { name: /^Kategorie ohne Beleg/ }));
    fireEvent.click(await d.findByRole("radio", { name: /Nein, es gibt keinen/ }));
    const book = d.getByRole<HTMLButtonElement>("button", { name: "Jetzt buchen" });
    expect(book.disabled).toBe(true);
    expect(d.queryByLabelText("Umsatzsteuer")).toBeNull();
    fireEvent.change(d.getByLabelText(/Warum gibt es keinen Beleg/), { target: { value: "Automat ohne Quittung" } });
    fireEvent.click(book);
    await screen.findByText("Gebucht, Eigenbeleg EB-1 ist angelegt.");
    expect(line()).toEqual([{ target: "CATEGORY", categoryKey: "BUEROBEDARF", amountCents: 10000, taxCode: "NO_VST" }]);
    expect(calls.assign[0]![2]).toEqual({ payee: "Partei t1", reason: "Automat ohne Quittung" });
  });

  it("Eigenbeleg gescheitert: sagt, dass die Buchung trotzdem steht", async () => {
    reply.assign = { ok: true, data: { assignments: 1, receiptMissing: true, ownReceipt: { reference: null, problem: "Fehler X." }, restCents: 0, status: "MATCHED", replayed: false } };
    const d = await open(row("t1", { learnedSuggestion: LEARNED }));
    fireEvent.click(d.getByRole("button", { name: /^Kategorie ohne Beleg/ }));
    fireEvent.click(await d.findByRole("button", { name: "Jetzt buchen" }));
    await screen.findByText(/Gebucht, aber der Eigenbeleg fehlt: Fehler X\./);
  });

  it("Beleg vorhanden: Vorschlag mit Skonto vorbelegt, Suche findet weitere, Aufteilen zeigt Beträge", async () => {
    reply.hits = [{ incomingInvoiceId: "i2", target: "INCOMING_PAYMENT", number: "ER-9", supplierName: "Anders AG", openCents: 4000 }];
    const d = await open(row("t1", { debitSuggestions: [{ incomingInvoiceId: "i1", target: "INCOMING_PAYMENT", number: "ER-7", supplierName: "Muster GmbH", paymentCents: 10000, skontoCents: 200, openCents: 10200, reasons: ["NUMBER", "SKONTO"] }] }));
    fireEvent.click(d.getByRole("button", { name: /^Beleg vorhanden/ }));
    expect(d.getByRole<HTMLInputElement>("radio", { name: /Muster GmbH.*ER-7 · Belegnummer im Verwendungszweck/ }).checked).toBe(true);
    expect(d.getByLabelText<HTMLInputElement>("Skonto").value).toBe("2,00");
    fireEvent.change(d.getByLabelText("Beleg suchen"), { target: { value: "Anders" } });
    fireEvent.click(d.getByRole("button", { name: "Suchen" }));
    fireEvent.click(await d.findByRole("radio", { name: /Anders AG/ }));
    expect(d.getByText(/60,00.*der Zahlung bleiben offen/)).toBeTruthy();
    fireEvent.click(d.getByRole("button", { name: "Aufteilen oder Betrag ändern" }));
    fireEvent.click(d.getByRole("button", { name: "Teil hinzufügen" }));
    expect(d.getByLabelText<HTMLInputElement>("Betrag 2").value).toBe("60,00");
    fireEvent.change(d.getByLabelText("Art der Zuordnung 2"), { target: { value: "PRIVATE" } });
    fireEvent.click(d.getByRole("button", { name: "Jetzt buchen" }));
    await waitFor(() => expect(calls.assign).toHaveLength(1));
    expect(line()).toEqual([
      { target: "INCOMING_PAYMENT", incomingInvoiceId: "i2", amountCents: 4000, skontoCents: 0 },
      { target: "CATEGORY", categoryKey: "PRIVATENTNAHME", amountCents: 6000 },
    ]);
  });

  it("Beleg in Fremdwährung: ganzer Betrag und Kursdifferenz vorbelegt, abwählbar", async () => {
    reply.hits = [{ incomingInvoiceId: "inc3", target: "INCOMING_PAID", number: "INV-9", supplierName: "Muster Inc.", docType: "INVOICE", openCents: 9700, original: { currency: "USD", grossCents: 10515 } }];
    const d = await open(row("t1"));
    fireEvent.click(d.getByRole("button", { name: /^Beleg vorhanden/ }));
    fireEvent.click(d.getByRole("button", { name: "Suchen" }));
    fireEvent.click(await d.findByRole("radio", { name: /Muster Inc\..*105,15 USD/ }));
    const settled = d.getByRole<HTMLInputElement>("checkbox", { name: /vollständig bezahlt \(3,00.€ Kursdifferenz\)/ });
    expect(settled.checked).toBe(true);
    fireEvent.click(d.getByRole("button", { name: "Jetzt buchen" }));
    await waitFor(() => expect(calls.assign).toHaveLength(1));
    expect(line()).toEqual([{ target: "INCOMING_PAID", incomingInvoiceId: "inc3", amountCents: 10000, fxSettled: true }]);
  });

  it("Vorschlag mit Kursdifferenz: steht im Satz", () => {
    table([row("t1", { proposal: receipt({ fxDifferenceCents: -54, reasons: ["NUMBER", "FX"] }) })]);
    expect(screen.getByRole("listitem").textContent).toMatch(/Beleg R-123 von Muster GmbH mit 0,54.€ Kursdifferenz/);
    expect(screen.getByText(/Betrag passt bis auf die Kursdifferenz/)).toBeTruthy();
  });

  it("Geldeingang: „Kunde hat bezahlt“ öffnet die Rechnungszuordnung", async () => {
    const d = await open(row("t1", { direction: "CRDT" }));
    fireEvent.click(d.getByRole("button", { name: /^Kunde hat bezahlt/ }));
    expect(screen.getByRole("dialog", { name: "Rechnung zuordnen" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Wofür war die Zahlung?" })).toBeNull();
  });

  describe("Beleg hochladen", () => {
    const file = new File(["x"], "bon.jpg", { type: "image/jpeg" });
    async function upload(status: number, body: unknown) {
      const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status }));
      vi.stubGlobal("fetch", fetchMock);
      const d = await open(row("t1"));
      fireEvent.click(d.getByRole("button", { name: /^Beleg vorhanden/ }));
      fireEvent.change(d.getByLabelText("Belegdatei"), { target: { files: [file] } });
      return { d, fetchMock };
    }

    it("führt mit der Zahlung zum neuen oder schon vorhandenen Beleg", async () => {
      const { fetchMock } = await upload(201, { result: { id: "neu1", validationStatus: "PENDING" } });
      await waitFor(() => expect(calls.push).toEqual(["/eingang/neu1?zahlung=t1"]));
      expect(fetchMock.mock.calls[0]![0]).toBe("/api/incoming-invoices");
      expect((fetchMock.mock.calls[0]![1].body as FormData).get("docType")).toBe("RECEIPT");
      cleanup();
      await upload(409, { code: "ALREADY_RECEIVED", incomingInvoiceId: "alt1" });
      await waitFor(() => expect(calls.push).toEqual(["/eingang/neu1?zahlung=t1", "/eingang/alt1?zahlung=t1"]));
    });

    it("abgelehnte Datei: Meldung, kein Sprung", async () => {
      const { d } = await upload(422, { error: "Dieses Format wird nicht angenommen." });
      expect((await d.findByRole("alert")).textContent).toBe("Dieses Format wird nicht angenommen.");
      expect(calls.push).toEqual([]);
    });
  });
});

describe("Belege fehlen: Beleg nachreichen", () => {
  const missing = { source: "BANK" as const, id: "asg1", transactionId: "t1", cashBookId: null, day: "2472-05-20", direction: "OUT" as const, amountCents: 5950, counterparty: "Papierhandel Muster", categoryKey: "BUEROBEDARF", categoryName: "Bürobedarf", ageDays: 12, suggestions: [] };

  it("hochgeladen: passt der Betrag noch nicht, bleibt der Beleg offen stehen und lässt sich danach verknüpfen", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ result: { id: "neu1" } }), { status: 201 }));
    reply.link = { ok: false, error: "Der Betrag weicht ab." };
    render(<MissingReceiptsList rows={[missing]} nextCursor={null} />);
    fireEvent.change(screen.getByLabelText("Belegdatei"), { target: { files: [new File(["x"], "r.pdf", { type: "application/pdf" })] } });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("gespeichert, aber noch nicht verknüpft. Der Betrag weicht ab.");
    expect(within(alert).getByRole("link").getAttribute("href")).toBe("/eingang/neu1");
    reply.link = null;
    fireEvent.click(within(alert).getByRole("button", { name: "Jetzt verknüpfen" }));
    await screen.findByText("Beleg verknüpft.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(calls.link).toMatchObject([{ assignmentId: "asg1", incomingInvoiceId: "neu1" }, { assignmentId: "asg1", incomingInvoiceId: "neu1" }]);
  });
});
