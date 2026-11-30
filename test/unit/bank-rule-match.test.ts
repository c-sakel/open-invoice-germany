import { describe, expect, it } from "vitest";
import { autoBookDecision, matchRules, normalizeRuleText, type AutoBookInput, type RuleForMatch, type RuleTransaction } from "@/domain/bank/rule-match";

// Testjahr 2459 (rein).
const T0 = new Date("2459-01-01T00:00:00.000Z");

function rule(over: Partial<RuleForMatch> & { id: string }): RuleForMatch {
  return {
    priority: 100,
    createdAt: T0,
    active: true,
    archived: false,
    direction: null,
    accountIban: null,
    counterpartyIbanHash: null,
    textContains: null,
    amountMinCents: null,
    amountMaxCents: null,
    categoryKey: "BANKGEBUEHREN",
    taxCode: null,
    autoBook: false,
    autoBookMaxCents: null,
    autoBookEnabledAt: null,
    ...over,
  };
}

function tx(over: Partial<RuleTransaction> = {}): RuleTransaction {
  return {
    direction: "DBIT",
    amountCents: 990,
    currency: "EUR",
    accountIban: "DE89370400440532013000",
    counterpartyName: "Beispielbank AG",
    remittance: "Kontoführungsgebühr Mai",
    importedAt: new Date("2459-06-01T10:00:00.000Z"),
    ...over,
  };
}

describe("Regel-Abgleich", () => {
  it("Textnormalisierung: klein, Umlaute gefaltet, Leerraum", () => {
    expect(normalizeRuleText("  Kontoführungs GEBÜHR \n Mai ")).toBe("kontofuehrungs gebuehr mai");
    expect(normalizeRuleText("Straße")).toBe("strasse");
    expect(normalizeRuleText("Café")).toBe("cafe");
  });

  it("Umlaute: Regeltext mit ü trifft Verwendungszweck mit ue und umgekehrt", () => {
    expect(matchRules(tx({ remittance: "KONTOFUEHRUNGSGEBUEHR" }), [rule({ id: "a", textContains: "Kontoführungsgebühr" })], null)).toHaveLength(1);
    expect(matchRules(tx(), [rule({ id: "a", textContains: "kontofuehrungsgebuehr" })], null)).toHaveLength(1);
    expect(matchRules(tx({ remittance: "Kontofuehrungs  gebuehr" }), [rule({ id: "a", textContains: "kontofuehrungs gebuehr" })], null)).toHaveLength(1);
  });

  it("zerlegte Eingabe (NFD) und Großschreibung treffen die Regel", () => {
    const nfd = "Kontofu\u0308hrungsgebu\u0308hr".toUpperCase();
    expect(matchRules(tx({ remittance: nfd }), [rule({ id: "a", textContains: "kontofuehrungsgebuehr" })], null)).toHaveLength(1);
    expect(matchRules(tx({ remittance: "KONTOFUEHRUNGSGEBUEHR" }), [rule({ id: "a", textContains: "Kontofu\u0308hrungsgebu\u0308hr" })], null)).toHaveLength(1);
  });

  it("Text sucht auch im Namen des Gegenübers", () => {
    expect(matchRules(tx({ remittance: "x" }), [rule({ id: "a", textContains: "beispielbank" })], null)).toHaveLength(1);
  });

  it("alle Bedingungen gelten zugleich (UND)", () => {
    const r = rule({ id: "a", direction: "DBIT", textContains: "gebühr", amountMinCents: 500, amountMaxCents: 1500, counterpartyIbanHash: "h1", accountIban: "DE89 3704 0044 0532 0130 00" });
    expect(matchRules(tx(), [r], "h1")).toHaveLength(1);
    expect(matchRules(tx({ direction: "CRDT" }), [r], "h1")).toHaveLength(0);
    expect(matchRules(tx({ remittance: "andere", counterpartyName: null }), [r], "h1")).toHaveLength(0);
    expect(matchRules(tx({ amountCents: 1501 }), [r], "h1")).toHaveLength(0);
    expect(matchRules(tx({ amountCents: 499 }), [r], "h1")).toHaveLength(0);
    expect(matchRules(tx(), [r], "h2")).toHaveLength(0);
    expect(matchRules(tx(), [r], null)).toHaveLength(0);
    expect(matchRules(tx({ accountIban: "DE02120300000000202051" }), [r], "h1")).toHaveLength(0);
    expect(matchRules(tx({ accountIban: null }), [r], "h1")).toHaveLength(0);
  });

  it("Betragsspanne inklusive an beiden Grenzen, einseitig möglich", () => {
    const r = rule({ id: "a", amountMinCents: 990, amountMaxCents: 990 });
    expect(matchRules(tx({ amountCents: 990 }), [r], null)).toHaveLength(1);
    expect(matchRules(tx({ amountCents: 991 }), [r], null)).toHaveLength(0);
    expect(matchRules(tx({ amountCents: 989 }), [r], null)).toHaveLength(0);
    expect(matchRules(tx({ amountCents: 99_999_999 }), [rule({ id: "b", amountMinCents: 1 })], null)).toHaveLength(1);
  });

  it("inaktive und archivierte Regeln treffen nie; Regel ohne Bedingung trifft alles (Schema verhindert sie)", () => {
    expect(matchRules(tx(), [rule({ id: "a", active: false }), rule({ id: "b", archived: true })], null)).toHaveLength(0);
  });

  it("Reihenfolge: Priorität, dann Anlage, dann Id", () => {
    const rules = [
      rule({ id: "c", priority: 50, createdAt: new Date("2459-03-01T00:00:00Z") }),
      rule({ id: "b", priority: 50, createdAt: new Date("2459-02-01T00:00:00Z") }),
      rule({ id: "a", priority: 200, createdAt: new Date("2459-01-01T00:00:00Z") }),
      rule({ id: "d", priority: 50, createdAt: new Date("2459-02-01T00:00:00Z") }),
    ];
    expect(matchRules(tx(), rules, null).map((r) => r.id)).toEqual(["b", "d", "c", "a"]);
  });
});

describe("Autobuchung D10", () => {
  const auto = rule({ id: "auto", autoBook: true, autoBookMaxCents: 5000, autoBookEnabledAt: new Date("2459-05-01T00:00:00Z") });
  function input(over: Partial<AutoBookInput> = {}): AutoBookInput {
    return { tx: tx(), matches: [auto], category: { usable: true, receiptRequired: false }, suggestions: [], outgoingAmountMatch: false, periodOpen: true, ...over };
  }

  it("alle Voraussetzungen erfüllt -> Regel", () => {
    expect(autoBookDecision(input())).toEqual({ ok: true, rule: auto });
  });

  it("NO_AUTO_RULE: keine Treffer oder nur Vorschlagsregeln", () => {
    expect(autoBookDecision(input({ matches: [] }))).toEqual({ ok: false, reason: "NO_AUTO_RULE" });
    expect(autoBookDecision(input({ matches: [rule({ id: "v" })] }))).toEqual({ ok: false, reason: "NO_AUTO_RULE" });
  });

  it("MULTIPLE_AUTO_RULES: zwei passende Autoregeln, auch bei gleicher Kategorie", () => {
    expect(autoBookDecision(input({ matches: [auto, { ...auto, id: "auto2" }] }))).toEqual({ ok: false, reason: "MULTIPLE_AUTO_RULES" });
    // eine Vorschlagsregel daneben ändert nichts
    expect(autoBookDecision(input({ matches: [rule({ id: "v" }), auto] })).ok).toBe(true);
  });

  it("CURRENCY nur EUR", () => {
    expect(autoBookDecision(input({ tx: tx({ currency: "USD" }) }))).toEqual({ ok: false, reason: "CURRENCY" });
  });

  it("CATEGORY_UNUSABLE", () => {
    expect(autoBookDecision(input({ category: { usable: false, receiptRequired: false } }))).toEqual({ ok: false, reason: "CATEGORY_UNUSABLE" });
  });

  it("RECEIPT_REQUIRED", () => {
    expect(autoBookDecision(input({ category: { usable: true, receiptRequired: true } }))).toEqual({ ok: false, reason: "RECEIPT_REQUIRED" });
  });

  it("OVER_LIMIT: über Regelgrenze, ohne Grenze, über harte Obergrenze 500 EUR", () => {
    expect(autoBookDecision(input({ tx: tx({ amountCents: 5000 }) })).ok).toBe(true);
    expect(autoBookDecision(input({ tx: tx({ amountCents: 5001 }) }))).toEqual({ ok: false, reason: "OVER_LIMIT" });
    expect(autoBookDecision(input({ matches: [{ ...auto, autoBookMaxCents: null }] }))).toEqual({ ok: false, reason: "OVER_LIMIT" });
    const high = { ...auto, autoBookMaxCents: 90_000 };
    expect(autoBookDecision(input({ matches: [high], tx: tx({ amountCents: 50_000 }) })).ok).toBe(true);
    expect(autoBookDecision(input({ matches: [high], tx: tx({ amountCents: 50_001 }) }))).toEqual({ ok: false, reason: "OVER_LIMIT" });
  });

  it("BEFORE_ACTIVATION: importiert vor dem Einschalten oder nie eingeschaltet", () => {
    expect(autoBookDecision(input({ tx: tx({ importedAt: new Date("2459-04-30T23:59:59Z") }) }))).toEqual({ ok: false, reason: "BEFORE_ACTIVATION" });
    expect(autoBookDecision(input({ tx: tx({ importedAt: new Date("2459-05-01T00:00:00Z") }) })).ok).toBe(true);
    expect(autoBookDecision(input({ matches: [{ ...auto, autoBookEnabledAt: null }] }))).toEqual({ ok: false, reason: "BEFORE_ACTIVATION" });
  });

  it("SUGGESTION_EXISTS bei Beleg mit Betragsgleichheit (Betrag oder Skonto), nicht bei Nummer/Name allein", () => {
    expect(autoBookDecision(input({ suggestions: [{ reasons: ["AMOUNT"] }] }))).toEqual({ ok: false, reason: "SUGGESTION_EXISTS" });
    expect(autoBookDecision(input({ suggestions: [{ reasons: ["NUMBER", "SKONTO"] }] }))).toEqual({ ok: false, reason: "SUGGESTION_EXISTS" });
    expect(autoBookDecision(input({ suggestions: [{ reasons: ["NAME"] }] })).ok).toBe(true);
  });

  it("SUGGESTION_EXISTS auch bei konkurrierendem Ausgangsrechnungs-Vorschlag", () => {
    expect(autoBookDecision(input({ outgoingAmountMatch: true }))).toEqual({ ok: false, reason: "SUGGESTION_EXISTS" });
  });

  it("PERIOD_CLOSED", () => {
    expect(autoBookDecision(input({ periodOpen: false }))).toEqual({ ok: false, reason: "PERIOD_CLOSED" });
  });
});
