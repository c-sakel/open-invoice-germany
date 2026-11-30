import { describe, expect, it } from "vitest";
import { POSTING_REASON, POSTING_REASON_TEXT } from "@/domain/accounting/constants";
import {
  ADD_ACCOUNT_RELEASE_REASONS,
  CLARIFY_ACTIONS,
  CLARIFY_ACTION_LABEL,
  DISMISS_REASONS,
  MANUAL_RESOLVE_REASONS,
  clarifyActionsFor,
  clarifyGuide,
} from "@/domain/accounting/clarify-texts";

describe("Texte und Aktionen zum Klären", () => {
  it.each(POSTING_REASON.BLOCKED.map((r) => [r]))("%s: Grundtext fest aus POSTING_REASON_TEXT, Hinweis und mindestens eine Aktion", (code) => {
    const g = clarifyGuide(code);
    expect(g.text).toBe(POSTING_REASON_TEXT[code]);
    expect(g.hint.length).toBeGreaterThan(10);
    expect(g.actions.length).toBeGreaterThan(0);
    for (const a of g.actions) expect(CLARIFY_ACTIONS).toContain(a);
    expect(g.actions).toContain("RETRY");
  });

  it("alle Texte deutsch, ohne Belegdaten (keine Ziffern, keine Platzhalter)", () => {
    for (const code of POSTING_REASON.BLOCKED) {
      const g = clarifyGuide(code);
      for (const t of [g.text, g.hint]) {
        expect(t).not.toMatch(/\d/);
        expect(t).not.toMatch(/[{}<>$]/);
      }
    }
    for (const label of Object.values(CLARIFY_ACTION_LABEL)) expect(label).not.toMatch(/\d/);
    // Umlaute statt Umschreibung (ae/oe/ue/ss) in den Texten
    const all = POSTING_REASON.BLOCKED.map((c) => clarifyGuide(c).hint).join(" ") + Object.values(CLARIFY_ACTION_LABEL).join(" ");
    expect(all).toMatch(/[äöüß]/);
  });

  it("Aktionen passen zu den Gründen", () => {
    const withAction = (a: string) => POSTING_REASON.BLOCKED.filter((c) => (clarifyGuide(c).actions as readonly string[]).includes(a));
    expect(withAction("BOOK_NEXT_OPEN_MONTH")).toEqual(["PERIOD_CLOSED"]);
    expect([...withAction("RESOLVE_MANUALLY")].sort()).toEqual([...MANUAL_RESOLVE_REASONS].sort());
    expect([...withAction("DISMISS")].sort()).toEqual([...DISMISS_REASONS].sort());
    expect(DISMISS_REASONS).toContain("DEPENDENCY");
    expect(withAction("PREVIEW_IST_CREDIT")).toEqual(["IST_CREDIT_AFTER_PAYMENT"]);
    expect(withAction("CONFIRM_IST_CREDIT")).toEqual(["IST_CREDIT_AFTER_PAYMENT"]);
    for (const r of ["MISSING_MAPPING", "UNKNOWN_ACCOUNT", "MISSING_TAX_ACCOUNT"]) expect(withAction("ADD_ACCOUNT")).toContain(r);
    for (const r of ADD_ACCOUNT_RELEASE_REASONS) expect(POSTING_REASON.BLOCKED).toContain(r);
  });

  it("unbekannter Grund: Ersatztext und nur erneut versuchen; offene Aufgaben ohne Aktion", () => {
    expect(clarifyGuide("GIBT_ES_NICHT")).toMatchObject({ text: "Buchung nicht möglich", actions: ["RETRY"] });
    expect(clarifyActionsFor("PENDING", null)).toEqual([]);
    expect(clarifyActionsFor("POSTED", null)).toEqual([]);
    expect(clarifyActionsFor("BLOCKED", "PERIOD_CLOSED")).toEqual(["BOOK_NEXT_OPEN_MONTH", "RETRY"]);
  });
});
