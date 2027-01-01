/** Wege im Assistenten „Konto verbinden“: je Bank der einfachste zuerst, die Datei geht immer. */
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/bankabgleich/verbinden/actions", () => ({}));
vi.mock("@/app/actions/bank-fetch", () => ({}));
vi.mock("@/app/actions/bank", () => ({}));

const { waysFor } = await import("@/components/bank-fetch/ConnectBankWizard");
const { counterpartyLabel } = await import("@/components/bank/bank-view");

describe("waysFor", () => {
  const bank = { group: "SPARKASSE", fintsUrl: "https://bank.example/fints" } as const;
  it("PayPal nur direkt oder als Datei", () => {
    expect(waysFor({ group: "PAYPAL", fintsUrl: null }, { fintsReady: true })).toEqual(["paypal", "file"]);
  });
  it("FinTS nur, wenn die Bank eine Adresse hat; empfohlen erst mit Produkt-ID", () => {
    expect(waysFor({ ...bank, fintsUrl: null }, { fintsReady: true })).toEqual(["online", "file"]);
    expect(waysFor(bank, { fintsReady: false })[0]).toBe("online");
    expect(waysFor(bank, { fintsReady: true })[0]).toBe("fints");
  });
  it("Datei ist immer dabei", () => {
    for (const fintsReady of [true, false]) for (const b of [bank, { ...bank, fintsUrl: null }]) expect(waysFor(b, { fintsReady })).toContain("file");
  });
});

it("PayPal ohne Gegenpartei heißt PayPal, sonst Unbekannt", () => {
  expect(counterpartyLabel({ counterpartyName: null, origin: "PAYPAL" })).toBe("PayPal");
  expect(counterpartyLabel({ counterpartyName: null, origin: "UPLOAD" })).toBe("Unbekannt");
  expect(counterpartyLabel({ counterpartyName: "Muster", origin: "PAYPAL" })).toBe("Muster");
});
