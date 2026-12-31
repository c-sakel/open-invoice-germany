// @vitest-environment jsdom
/** Kontoauszug einlesen zum Klicken: Vorschau nach der Auswahl, Rueckfragen zu CSV (Spalten, Konto), Import. Server gemockt. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const nav = vi.hoisted(() => ({ refresh: 0 }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => nav.refresh++ }) }));

const { BankUploadForm } = await import("@/components/bank/BankUploadForm");

const RESULT = {
  status: "preview", importId: null, format: "CSV", schemaVersion: "sparkasse-camt", accountIban: "DE02 **** 2051", entryCount: 2, importedCount: 2, duplicateCount: 0, doubtfulCount: 0, doubtful: [],
  skippedCount: 0, skippedReasons: {}, returnCount: 0, warnings: [], duplicateOf: null, supplement: null,
};
const TABLE = {
  delimiter: ";", headerRow: 0, columns: ["Tag", "Wer", "Wieviel"], rows: [["05.05.2031", "Muster GmbH", "1,50"]], guess: {}, signature: "sig1", accountMissing: true,
  accounts: [{ key: "k1", label: "Firmenkonto, DE02 **** 2051" }, { key: "k2", label: "DE89 **** 3000" }],
};
let replies: Array<{ status: number; body: unknown }>;
let sent: FormData[];
const files = [new File(["x"], "umsaetze.csv", { type: "text/csv" })];

beforeEach(() => {
  replies = [];
  sent = [];
  nav.refresh = 0;
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    sent.push(init.body as FormData);
    const r = replies.shift()!;
    return new Response(JSON.stringify(r.body), { status: r.status });
  });
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const fields = (i: number): Record<string, unknown> => Object.fromEntries([...sent[i]!.entries()].filter(([k]) => k !== "file"));
const choose = () => fireEvent.change(screen.getByLabelText("Kontoauszug (CAMT oder CSV)"), { target: { files } });

describe("Kontoauszug einlesen", () => {
  it("zeigt nach der Auswahl gleich die Vorschau und importiert erst nach dem Klick", async () => {
    replies = [{ status: 200, body: { result: RESULT } }, { status: 201, body: { result: { ...RESULT, status: "imported", importId: "i1" } } }];
    render(<BankUploadForm accountingEnabled />);
    choose();
    fireEvent.click(await screen.findByRole("button", { name: "2 Umsätze importieren" }));
    await screen.findByText(/^Importiert/);
    expect([fields(0), fields(1)]).toEqual([{ mode: "preview" }, { mode: "commit" }]);
    expect(nav.refresh).toBe(1);
    expect(screen.queryByRole("button", { name: /importieren/ })).toBeNull();
  });

  it("erster Import: „Nachlese“ erscheint erst, wenn die Datei schon bekannt ist", async () => {
    replies = [{ status: 200, body: { result: { ...RESULT, importedCount: 0, duplicateOf: { importId: "i0", importedAt: null, supplementPossible: true } } } }];
    render(<BankUploadForm first accountingEnabled />);
    expect(screen.queryByLabelText(/Nachlese/)).toBeNull();
    choose();
    expect(await screen.findByLabelText(/Nachlese/)).toBeTruthy();
  });

  it("nimmt eine abgelegte Datei an und zeigt Fehler der Datei", async () => {
    replies = [{ status: 422, body: { error: "Zeile 3: Das Datum ist nicht lesbar.", code: "BAD_DATE" } }];
    render(<BankUploadForm />);
    fireEvent.drop(screen.getByText(/oder hier ablegen/), { dataTransfer: { files } });
    await screen.findByText("Zeile 3: Das Datum ist nicht lesbar.");
    expect(screen.queryByLabelText(/Nachlese/)).toBeNull();
  });

  it("fragt nach Spalten und Konto, sendet die Antwort und belegt sie beim nächsten Mal vor", async () => {
    replies = [
      { status: 422, body: { error: "x", code: "CSV_COLUMNS_UNKNOWN", csv: TABLE } },
      { status: 200, body: { result: RESULT } },
      { status: 201, body: { result: { ...RESULT, status: "imported" } } },
      { status: 422, body: { error: "x", code: "CSV_COLUMNS_UNKNOWN", csv: TABLE } },
    ];
    render(<BankUploadForm />);
    choose();
    const next = await screen.findByRole<HTMLButtonElement>("button", { name: "Weiter zur Vorschau" });
    expect(screen.getByText("z. B. Muster GmbH")).toBeTruthy();
    expect(next.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Tag"), { target: { value: "bookingDate" } });
    expect(screen.getByText(/Wähle noch die Spalte mit dem Betrag/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Wieviel"), { target: { value: "amount" } });
    fireEvent.change(screen.getByLabelText("Wer"), { target: { value: "name" } });
    expect(next.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Zu welchem Konto gehört die Datei?"), { target: { value: "k2" } });
    fireEvent.click(next);
    fireEvent.click(await screen.findByRole("button", { name: "2 Umsätze importieren" }));
    await screen.findByText(/^Importiert/);
    const mapping = JSON.stringify({ delimiter: ";", headerRow: 0, columns: { bookingDate: 0, name: 1, amount: 2 } });
    expect([fields(1), fields(2)]).toEqual([{ mode: "preview", account: "k2", mapping }, { mode: "commit", account: "k2", mapping }]);

    choose();
    await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>("Tag").value).toBe("bookingDate"));
    expect(screen.getByLabelText<HTMLSelectElement>("Zu welchem Konto gehört die Datei?").value).toBe("k2");
    // Vorbelegt, aber nicht von selbst gesendet.
    expect(sent).toHaveLength(4);
  });

  it("nur das Konto fehlt: Auswahl oder IBAN; „Spalten selbst zuordnen“ fragt nach", async () => {
    replies = [
      { status: 422, body: { error: "x", code: "CSV_ACCOUNT_REQUIRED", csv: TABLE } },
      { status: 200, body: { result: RESULT } },
      { status: 422, body: { error: "x", code: "CSV_COLUMNS_UNKNOWN", csv: { ...TABLE, guess: { bookingDate: 0, amount: 2 } } } },
    ];
    render(<BankUploadForm />);
    choose();
    const select = await screen.findByLabelText("Zu welchem Konto gehört die Datei?");
    expect(screen.queryByText("Was steht in welcher Spalte?")).toBeNull();
    fireEvent.change(select, { target: { value: "other" } });
    fireEvent.change(screen.getByLabelText("IBAN deines Kontos"), { target: { value: "DE89 3704 0044 0532 0130 00" } });
    fireEvent.click(screen.getByRole("button", { name: "Weiter zur Vorschau" }));
    fireEvent.click(await screen.findByRole("button", { name: /Spalten selbst zuordnen/ }));
    await screen.findByText("Was steht in welcher Spalte?");
    expect(fields(1)).toEqual({ mode: "preview", account: "DE89 3704 0044 0532 0130 00" });
    expect(fields(2)).toMatchObject({ mapping: "ask" });
    expect(within(screen.getByRole("group")).getByLabelText<HTMLSelectElement>("Wieviel").value).toBe("amount");
  });
});
