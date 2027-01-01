// @vitest-environment jsdom
/** React 19 leert `<form action={fn}>` nach jedem Lauf; ActionForm behaelt die Eingaben nach einem Fehler. */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { ActionResult } from "@/app/actions/result";

const save = vi.hoisted(() => vi.fn());
vi.mock("@/app/actions/masterdata", () => ({ saveCustomer: save, saveOrganization: save, saveProduct: save }));
vi.mock("@/app/actions/email", () => ({ saveMailSettingsAction: save }));
vi.mock("@/app/actions/document-settings", () => ({ saveDocumentSettingsAction: save }));
vi.mock("@/app/actions/payment-methods", () => ({ savePaymentMethodAction: save }));
vi.mock("@/app/actions/templates", () => ({ saveEmailTemplateAction: save }));
vi.mock("@/app/actions/text-templates", () => ({ saveTextTemplateAction: save }));
vi.mock("@/app/actions/exchange-rate", () => ({ upsertExchangeRateAction: save, refreshExchangeRatesAction: vi.fn() }));
vi.mock("@/app/actions/base-interest-rate", () => ({ upsertBaseRateAction: save, deleteBaseRateAction: vi.fn() }));
vi.mock("@/app/angebot/[token]/actions", () => ({ decideOfferAction: (_token: string, prev: ActionResult, fd: FormData) => save(prev, fd) }));

import { CustomerForm } from "@/components/forms/CustomerForm";
import { OrganizationForm } from "@/components/forms/OrganizationForm";
import { ProductForm } from "@/components/forms/ProductForm";
import { MailSettingsForm, type MailSettingsFormData } from "@/components/forms/MailSettingsForm";
import { DocumentSettingsForm } from "@/components/forms/DocumentSettingsForm";
import { PaymentMethodForm } from "@/components/forms/PaymentMethodForm";
import { EmailTemplateForm } from "@/components/forms/EmailTemplateForm";
import { TextTemplateForm } from "@/components/forms/TextTemplateForm";
import { ManualRateForm } from "@/components/fx/ExchangeRateForm";
import { BaseRateTable } from "@/components/dunning/BaseRateTable";
import { DecisionForm } from "@/app/angebot/[token]/DecisionForm";
import { docStrings } from "@/lib/i18n/doc";
import { documentSettingsInputSchema } from "@/schemas";

const ERROR = "Bitte die Eingabe prüfen.";
beforeEach(() => void save.mockReset());
afterEach(() => cleanup());

const mail: MailSettingsFormData = {
  host: "smtp.example.org", port: 587, security: "STARTTLS", username: null, hasPassword: true, fromName: "Muster", fromEmail: "a@example.org",
  replyTo: null, defaultCc: "", defaultBcc: "", copyToSelf: false, htmlEnabled: false,
};

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const controls = (form: HTMLFormElement): Control[] =>
  [...form.elements].filter((e): e is Control => /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && (e as HTMLInputElement).type !== "hidden" && !(e as Control).disabled);

/** Aendert jedes sichtbare Feld: Text, Zahl, Datum, Haken und Auswahl. */
function fill(form: HTMLFormElement): void {
  for (const el of controls(form)) {
    if (el.getAttribute("role") === "combobox") continue;
    if (el instanceof HTMLSelectElement) fireEvent.change(el, { target: { value: el.options[el.options.length - 1]?.value } });
    else if (el.type === "checkbox") fireEvent.click(el);
    else fireEvent.change(el, { target: { value: el.type === "number" ? "7" : el.type === "date" ? "2026-07-01" : el.type === "email" ? "neu@example.org" : "Neuer Wert" } });
  }
}
const snapshot = (form: HTMLFormElement) => controls(form).map((el) => [el.name, (el as HTMLInputElement).type === "checkbox" ? (el as HTMLInputElement).checked : el.value]);

const FORMS: [string, () => React.ReactElement][] = [
  ["Kunde", () => <CustomerForm paymentMethods={[{ id: "m1", name: "Überweisung" }]} />],
  ["Stammdaten", () => <OrganizationForm />],
  ["Produkt", () => <ProductForm taxRates={[19, 7, 0]} />],
  ["E-Mail", () => <MailSettingsForm settings={mail} />],
  ["Belege", () => <DocumentSettingsForm settings={documentSettingsInputSchema.parse({})} />],
  ["Zahlungsmethode", () => <PaymentMethodForm />],
  ["E-Mail-Vorlage", () => <EmailTemplateForm />],
  ["Textvorlage", () => <TextTemplateForm />],
  ["Kurs", () => <ManualRateForm />],
  ["Basiszinssatz", () => <BaseRateTable initial={[]} />],
  ["Online-Annahme", () => <DecisionForm token="t" seen="x" lang="de" strings={docStrings("de").publicOffer.form} />],
];

describe("Formulare behalten Eingaben nach einem Fehler", () => {
  it.each(FORMS)("%s", async (_name, element) => {
    save.mockResolvedValue({ ok: false, error: ERROR });
    const { container, findByText } = render(element());
    const form = container.querySelector("form") as HTMLFormElement;
    fill(form);
    const before = snapshot(form);
    expect(before.length).toBeGreaterThan(2);
    fireEvent.submit(form);
    await findByText(ERROR);
    await act(async () => {});
    expect(snapshot(form)).toEqual(before);
    // Ein zweiter Versuch sendet dieselben Werte.
    fireEvent.submit(form);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    const [first, second] = save.mock.calls.map((c) => [...(c[1] as FormData).entries()]);
    expect(second).toEqual(first);
  });
});

describe("ActionForm", () => {
  it("leert nach Erfolg das Passwort und uebernimmt den gespeicherten Stand, auch in der Auswahl", async () => {
    save.mockResolvedValue({ ok: true });
    const { container, rerender, findByText } = render(<MailSettingsForm settings={mail} />);
    const form = container.querySelector("form") as HTMLFormElement;
    const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
    fireEvent.change(field("password"), { target: { value: "geheim" } });
    fireEvent.change(field("security"), { target: { value: "TLS" } });
    fireEvent.change(field("host"), { target: { value: "mail.example.org " } });
    fireEvent.submit(form);
    await findByText("Einstellungen gespeichert.");
    rerender(<MailSettingsForm settings={{ ...mail, security: "TLS", host: "mail.example.org" }} />);
    expect(field("password").value).toBe("");
    expect(field("security").value).toBe("TLS");
    expect(field("host").value).toBe("mail.example.org");
  });

  it("sendet den gedrueckten Knopf mit und sperrt ihn waehrend des Laufs", async () => {
    let finish: (r: ActionResult) => void = () => {};
    save.mockImplementation(() => new Promise<ActionResult>((r) => (finish = r)));
    const { container, getByRole, findByText } = render(<DecisionForm token="t" seen="x" lang="de" strings={docStrings("de").publicOffer.form} />);
    const reject = container.querySelector('button[value="REJECTED"]') as HTMLButtonElement;
    fireEvent.change(container.querySelector('input[name="name"]') as HTMLInputElement, { target: { value: "Erika Muster" } });
    fireEvent.click(reject);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect((save.mock.calls[0]?.[1] as FormData).get("decision")).toBe("REJECTED");
    expect(reject.disabled).toBe(true);
    await act(async () => finish({ ok: false, error: ERROR }));
    await findByText(ERROR);
    expect(getByRole("textbox", { name: /Name/ })).toHaveProperty("value", "Erika Muster");
  });

  it("SubmitButton (useFormStatus) zeigt den laufenden Vorgang", async () => {
    let finish: (r: ActionResult) => void = () => {};
    save.mockImplementation(() => new Promise<ActionResult>((r) => (finish = r)));
    const { container, findByText } = render(<MailSettingsForm settings={mail} />);
    fireEvent.submit(container.querySelector("form") as HTMLFormElement);
    expect(await findByText("Speichern…")).toHaveProperty("disabled", true);
    await act(async () => finish({ ok: false, error: ERROR }));
    await findByText("Einstellungen speichern");
  });
});

describe("Muster im Quelltext", () => {
  /** In einem `<form action={fn}>` erlaubt: nichts, dessen Inhalt beim Zuruecksetzen verloren ginge. */
  const HARMLESS = /^(button|div|p|span|h2|h3|Button|SubmitButton|RowSubmitButton|CompactSubmitButton|ErrorBanner)$/;

  it("Formulare mit Eingabefeldern und Server-Aktion nutzen ActionForm", () => {
    const root = path.resolve(import.meta.dirname, "../../src");
    const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx") && !f.endsWith("ActionForm.tsx"));
    const found: string[] = [];
    let checked = 0;
    for (const f of files) {
      // Pfeile in Attributen (`=>`) sind kein Tag-Ende.
      const src = readFileSync(path.join(root, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replaceAll("=>", "");
      for (const m of src.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)) {
        const [, attrs = "", body = ""] = m;
        if (!/\baction=\{/.test(attrs) || /\bmethod="(get|post)"/.test(attrs)) continue;
        checked += 1;
        const tags = [...body.replace(/<input type="hidden"[^>]*>/g, "").matchAll(/<([A-Za-z][\w.]*)/g)].map((t) => t[1] ?? "");
        const bad = tags.filter((t) => !HARMLESS.test(t));
        if (bad.length > 0) found.push(`${f}: ${bad.join(", ")}`);
      }
    }
    expect(checked).toBeGreaterThan(3);
    expect(found).toEqual([]);
  });
});
