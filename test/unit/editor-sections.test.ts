import { describe, expect, it } from "vitest";
import { draftProblems, draftReducer, emptyDraft, validateDraft, type DraftState } from "@/lib/editor/draft";
import { sectionInfo, sectionOfIssue, type EditorSectionId, type SectionContext } from "@/lib/editor/sections";

const ctx: SectionContext = { today: "2026-12-31", currency: "EUR", defaultCurrency: "EUR", symbol: "€", defaultTaxScheme: "REGULAR" };
const invoice = (over: Partial<DraftState> = {}): DraftState => ({ ...emptyDraft("INVOICE"), ...over });
const info = (id: EditorSectionId, over: Partial<DraftState> = {}, c: Partial<SectionContext> = {}) => sectionInfo(id, invoice(over), { ...ctx, ...c });

describe("Abschnitte des Beleg-Editors", () => {
  it("ein neuer Entwurf hat keinen abweichenden Abschnitt und zeigt überall einen Wert", () => {
    const ids: EditorSectionId[] = ["issueDate", "delivery", "adjustments", "skonto", "payment", "texts", "contact", "tax", "reference", "legal", "internal", "print", "attachments"];
    for (const id of ids) {
      const i = info(id);
      expect({ id, changed: i.changed }).toEqual({ id, changed: false });
      expect(i.value).not.toBe("");
    }
  });

  it("Leistungsdatum: folgt dem Rechnungsdatum, eigenes Datum, Zeitraum, fehlend", () => {
    expect(info("delivery", { deliveryDateFollowsIssue: true }).value).toBe("31.12.2026 (wie Rechnungsdatum)");
    expect(info("delivery", { deliveryDateFollowsIssue: false, deliveryDate: "2026-12-01" })).toMatchObject({ value: "01.12.2026", changed: true });
    expect(info("delivery", { deliveryStart: "2026-12-01", deliveryEnd: "2026-12-15" })).toMatchObject({ title: "Leistungszeitraum", value: "01.12.2026 bis 15.12.2026", changed: true });
    expect(info("delivery", { deliveryDateFollowsIssue: false, deliveryDate: "" })).toMatchObject({ value: "fehlt noch", changed: true });
  });

  it("Rabatt, Skonto und Bestellnummer stehen im Titel und öffnen den Abschnitt", () => {
    expect(info("adjustments", { documentDiscountPercent: "10", documentDiscountAmount: "5,00" })).toMatchObject({ changed: true, value: expect.stringMatching(/^Rabatt 10.* % und 5,00 €$/) });
    expect(info("adjustments", { documentDiscountPercent: "0,0", documentDiscountAmount: "0,00" }).changed).toBe(false);
    expect(info("skonto", { skonto1Percent: "2", skonto1Days: "7" })).toMatchObject({ value: "2 % in 7 Tagen", changed: true });
    expect(info("reference", { orderNumber: "B-77" })).toMatchObject({ value: "Bestellung B-77", changed: true });
  });

  it("Steuer: Kleinunternehmer ist nur abweichend, wenn der Betrieb es nicht ist; Fremdwährung öffnet immer", () => {
    expect(info("tax", { taxScheme: "KLEINUNTERNEHMER" }).changed).toBe(true);
    expect(info("tax", { taxScheme: "KLEINUNTERNEHMER" }, { defaultTaxScheme: "KLEINUNTERNEHMER" }).changed).toBe(false);
    expect(info("tax", {}, { currency: "CHF", defaultCurrency: "CHF" }).changed).toBe(true);
  });

  it("Texte aus der Vorlage gelten nicht als abweichend, eigene schon", () => {
    expect(info("texts", { headerText: "Hallo" }, { templateTexts: { headerText: "Hallo" } })).toMatchObject({ value: "Kopftext", changed: false });
    expect(info("texts", { headerText: "Hallo Muster" }, { templateTexts: { headerText: "Hallo" } }).changed).toBe(true);
  });

  it("Meldungen kennen ihre Stelle, die Texte bleiben dieselben", () => {
    const d = invoice({ skonto1Percent: "abc" });
    const problems = draftProblems(d);
    expect(problems.map((p) => p.text)).toEqual(validateDraft(d));
    expect(problems.map((p) => p.where)).toEqual(["customer", "skonto", "lines"]);
  });

  it("Befunde des Servers führen zum Abschnitt", () => {
    expect(sectionOfIssue(["lines", 0, "description"], "INVOICE")).toBe("lines");
    expect(sectionOfIssue(["paymentTerms"], "INVOICE")).toBe("payment");
    expect(sectionOfIssue(["paymentTerms"], "DOCUMENT")).toBe("texts");
    expect(sectionOfIssue(["unbekannt"], "INVOICE")).toBeNull();
  });

  it("Vorschläge überschreiben keine Eingabe und machen den Entwurf nicht ungespeichert", () => {
    let d = draftReducer(invoice(), { type: "suggestDueDate", value: "2027-01-14" });
    d = draftReducer(d, { type: "prefillText", field: "headerText", value: "Vorlage" });
    expect(d).toMatchObject({ dueDate: "2027-01-14", dueDateTouched: false, headerText: "Vorlage", dirty: false });
    d = draftReducer(d, { type: "set", field: "dueDate", value: "2027-02-01" });
    d = draftReducer(d, { type: "suggestDueDate", value: "2027-01-20" });
    d = draftReducer(d, { type: "prefillText", field: "headerText", value: "Andere" });
    expect(d).toMatchObject({ dueDate: "2027-02-01", headerText: "Vorlage" });
  });
});
