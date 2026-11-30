import type { BankFeedProvider } from "./provider";

/** FinTS: reicht an die Sitzung durch, ohne Schritt oder Fehler zu veraendern. */
export const fintsProvider: BankFeedProvider = {
  kind: "FINTS",
  async listAccounts(session) {
    const step = await session.synchronize();
    if (step.kind === "sca") return step;
    return { ...step, value: step.value.accounts };
  },
  fetch(session, iban, from, to) {
    return session.fetchCamt(iban, from, to);
  },
};
