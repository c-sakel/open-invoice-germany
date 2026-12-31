// @vitest-environment jsdom
/** Vorschau neben der Liste: Ein Entwurf wird erst nach der Rueckfrage festgeschrieben. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DocumentPreviewItem } from "@/components/list/DocumentSplit";

const calls = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/app/actions/invoices", () => ({ finalizeAction: async (fd: FormData) => void calls.ids.push(String(fd.get("id"))) }));
vi.mock("@/components/SendEmailDialog", () => ({ SendEmailDialog: () => null }));
vi.mock("@/components/list/PreviewDocument", () => ({ PreviewDocument: () => null }));
vi.mock("@/components/list/RowPaymentButton", () => ({ RowPaymentButton: () => null }));
import { DocumentSplit } from "@/components/list/DocumentSplit";

beforeEach(() => {
  window.matchMedia = (() => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(cleanup);

it("fragt nach und schreibt genau die gezeigte Rechnung fest", async () => {
  const item: DocumentPreviewItem = {
    menu: { kind: "INVOICE", id: "r1", actions: ["EDIT", "OPEN"], openHref: "/rechnungen/r1" } as unknown as DocumentPreviewItem["menu"],
    href: "/rechnungen/r1", title: "Entwurf", customerName: "Muster GmbH", status: "DRAFT", amount: "10,00 €", date: "31.12.2026",
  };
  render(<DocumentSplit items={[item]} initialOpen>{null}</DocumentSplit>);
  const buttons = () => screen.getAllByRole("button", { name: "Festschreiben", hidden: true });
  fireEvent.click(buttons()[0]!);
  expect(calls.ids).toEqual([]);
  expect(document.querySelector("dialog[open]")?.textContent).toContain("Muster GmbH");
  fireEvent.click(buttons().at(-1)!);
  await waitFor(() => expect(calls.ids).toEqual(["r1"]));
});
