/**
 * Reine Hilfen der Oberflaeche fuer Anlagen, AfA-Lauf, Wertabgabe und Meldeeinstellungen (Texte, Methodenvorschlag,
 * Eingabepruefung). Keine Server-Abhaengigkeit: Komponenten und Tests nutzen sie ohne Datenbank. Feste Texte, nie Eingabeinhalt.
 */
import { GWG_MAX_NET_CENTS, GWG_REGISTER_MIN_CENTS, POOL_MAX_NET_CENTS, POOL_MIN_EXCL_CENTS } from "@/domain/accounting/constants";
import { formatCents, mulDivRoundHalfUp } from "@/lib/money";
import type { AssetGroup, AssetMethod, AssetSource, DisposalKind } from "@/schemas/accounting-report";
import { ACCOUNTING_DISCLAIMER, parseEuroInput } from "../accounting-ui";

export { ACCOUNTING_DISCLAIMER };

export const GROUP_LABEL: Readonly<Record<AssetGroup, string>> = {
  INTANGIBLE: "Immateriell",
  VEHICLE: "Fahrzeug",
  OFFICE: "Büro",
  OTHER: "Sonstige",
};

export const METHOD_LABEL: Readonly<Record<AssetMethod, string>> = {
  LINEAR: "Linear",
  GWG: "Sofortabschreibung (GWG)",
  POOL: "Sammelposten",
};

export const SOURCE_LABEL: Readonly<Record<AssetSource, string>> = {
  LINE: "Aus Buchung",
  MANUAL: "Von Hand",
  OPENING: "Altbestand",
};

export const STATUS_LABEL = { ACTIVE: "Aktiv", DISPOSED: "Abgegangen", CANCELLED: "Storniert" } as const;

export const EVENT_KIND_LABEL = { DEPRECIATION: "AfA", DISPOSAL: "Abgang", CANCEL: "Storno", REVERSAL: "AfA-Storno" } as const;

export const DISPOSAL_KIND_LABEL: Readonly<Record<DisposalKind, string>> = { SALE: "Verkauf", SCRAP: "Verschrottung" };

export const METHOD_LIMITS_TEXT = `Grenzen (netto): Sofortabschreibung (GWG) bis ${formatCents(GWG_MAX_NET_CENTS)}, Sammelposten über ${formatCents(POOL_MIN_EXCL_CENTS)} bis ${formatCents(POOL_MAX_NET_CENTS)}, alles andere linear. GWG über ${formatCents(GWG_REGISTER_MIN_CENTS)} und Sammelposten schließen sich im selben Wirtschaftsjahr aus.`;

export const WITHDRAWAL_NOTICE =
  "Die Bemessungsgrundlage (netto) geben Sie selbst an, es gibt keine 1-%-Automatik und kein Fahrtenbuch. Die Umsatzsteuer ist sofort fällig, auch bei Ist-Versteuerung.";

export const NOT_REVERSIBLE_TEXT = "Die AfA eines abgegangenen oder stornierten Anlageguts kann nicht storniert werden.";

/** Gruende, aus denen ein Anlagegut im AfA-Lauf nicht gebucht wird (Klartext). */
export const SKIP_REASON_TEXT = {
  DISPOSED: "Abgegangen, keine weitere AfA.",
  CANCELLED: "Storniert, keine AfA.",
  ALREADY_BOOKED: "Für dieses Jahr schon gebucht.",
  PRIOR_YEAR_MISSING: "Die AfA eines früheren Jahres fehlt. Erst das frühere Jahr buchen.",
  ACCOUNT_MISSING: "Das AfA- oder Anlagekonto fehlt. Bitte im Kontenplan ergänzen.",
  OPENING_ENTRY_MISSING: "Eröffnungsbuchung des Altbestands fehlt, bitte klären",
} as const;

/** Gruende, die ein Eingreifen des Bedieners verlangen (der Rest ist erwarteter Normalzustand). */
export const SKIP_NEEDS_ACTION: ReadonlySet<string> = new Set(["PRIOR_YEAR_MISSING", "ACCOUNT_MISSING", "OPENING_ENTRY_MISSING"]);

export const BLOCKER_PRIOR_YEAR_TEXT = "Bei einzelnen Anlagegütern fehlt die AfA eines früheren Jahres; sie werden übersprungen.";

/** Text der Bestaetigung vor dem AfA-Lauf: Jahr, Anzahl, Summe und Buchungstag. */
export function runConfirmText(year: number, count: number, totalCents: number, bookingDay: string): string {
  const [y, m, d] = bookingDay.split("-");
  return `AfA ${year} für ${count} Anlagegüter, zusammen ${formatCents(totalCents)}, zum ${d}.${m}.${y} buchen? Die Buchungen lassen sich nur einzeln per Gegenbuchung zurücknehmen.`;
}

/* ---------- Methodenvorschlag ---------- */

export interface MethodSuggestion {
  method: AssetMethod;
  allowed: AssetMethod[];
  hint: string;
}

/** Vorschlag nach Nettobetrag (Anschaffungskosten): der Bediener entscheidet, die Poolwahl ist je Wirtschaftsjahr einheitlich. */
export function suggestMethod(costCents: number): MethodSuggestion {
  if (costCents <= GWG_REGISTER_MIN_CENTS) return { method: "GWG", allowed: ["GWG", "LINEAR"], hint: "Bis 250,00 EUR netto ist die Sofortabschreibung möglich." };
  if (costCents <= GWG_MAX_NET_CENTS) {
    return { method: "GWG", allowed: ["GWG", "POOL", "LINEAR"], hint: "Sofortabschreibung oder Sammelposten; die Wahl gilt einheitlich für das ganze Wirtschaftsjahr." };
  }
  if (costCents <= POOL_MAX_NET_CENTS) return { method: "POOL", allowed: ["POOL", "LINEAR"], hint: "Sammelposten (Auflösung über fünf Jahre) oder linear." };
  return { method: "LINEAR", allowed: ["LINEAR"], hint: "Über 1.000,00 EUR netto: lineare Abschreibung über die Nutzungsdauer." };
}

/* ---------- Altbestand ---------- */

function monthIndex(key: string): number | null {
  const m = /^(\d{4})-(\d{2})/.exec(key);
  return m ? Number(m[1]) * 12 + Number(m[2]) : null;
}

/** Hoechste Restmonate eines Altbestands: Nutzungsdauer minus verstrichene Monate (Anschaffungs- bis Uebernahmemonat, `JJJJ-MM`). */
export function maxRemainingMonths(acquisitionDay: string, takeoverMonth: string, usefulLifeMonths: number): number {
  const a = monthIndex(acquisitionDay);
  const t = monthIndex(takeoverMonth);
  if (a === null || t === null) return 0;
  return usefulLifeMonths - (t - a);
}

/* ---------- Formularzustand -> Eingabe ---------- */

export interface AssetFormState {
  source: AssetSource;
  name: string;
  group: AssetGroup;
  method: AssetMethod;
  /** Nutzungsdauer in Monaten (Text). */
  usefulLife: string;
  accountId: string;
  /** Anschaffungstag `JJJJ-MM-TT` (bei Kandidat optional). */
  acquisitionDate: string;
  cost: string;
  lineId: string;
  takeoverMonth: string;
  openingBookValue: string;
  openingRemainingMonths: string;
}

export type BuiltAssetInput = { ok: true; input: Record<string, unknown> } | { ok: false; error: string };

const AMOUNT_ERROR = "Betrag: größer 0, z. B. 1.200,00.";

function positiveCents(text: string): number | null {
  const c = parseEuroInput(text);
  return c !== null && c >= 1 ? c : null;
}

function wholeNumber(text: string, min: number, max: number): number | null {
  const t = text.trim();
  if (!/^\d{1,4}$/.test(t)) return null;
  const n = Number(t);
  return n >= min && n <= max ? n : null;
}

/** Baut die Eingabe fuer `createAssetAction`. Unklare Angaben ergeben einen festen deutschen Hinweis, nie einen geratenen Wert. */
export function buildAssetInput(state: AssetFormState, idempotencyKey: string, bookkeepingStart: string): BuiltAssetInput {
  const name = state.name.trim();
  if (name === "" || name.length > 120) return { ok: false, error: "Bezeichnung: 1 bis 120 Zeichen." };
  const method: AssetMethod = state.source === "OPENING" ? "LINEAR" : state.method;
  const common: Record<string, unknown> = { name, group: state.group, method };
  let life: number | null = null;
  if (method === "LINEAR") {
    life = wholeNumber(state.usefulLife, 1, 600);
    if (life === null) return { ok: false, error: "Nutzungsdauer: ganze Monate von 1 bis 600." };
    common.usefulLifeMonths = life;
  }

  if (state.source === "LINE") {
    if (state.lineId === "") return { ok: false, error: "Bitte eine Buchungszeile wählen." };
    return {
      ok: true,
      input: { source: "LINE", acquisitionLineId: state.lineId, ...(state.acquisitionDate !== "" ? { acquisitionDate: state.acquisitionDate } : {}), ...common, idempotencyKey },
    };
  }
  if (state.accountId === "") return { ok: false, error: "Bitte das Anlagekonto wählen." };
  if (state.acquisitionDate === "") return { ok: false, error: "Bitte den Anschaffungstag angeben." };
  const cost = positiveCents(state.cost);
  if (cost === null) return { ok: false, error: AMOUNT_ERROR };

  if (state.source === "MANUAL") {
    return { ok: true, input: { source: "MANUAL", acquisitionDate: state.acquisitionDate, costCents: cost, ledgerAccountId: state.accountId, ...common, idempotencyKey } };
  }

  const book = positiveCents(state.openingBookValue);
  if (book === null) return { ok: false, error: "Restbuchwert: größer 0, z. B. 400,00." };
  if (book > cost) return { ok: false, error: "Restbuchwert: höchstens die Anschaffungskosten." };
  const remaining = wholeNumber(state.openingRemainingMonths, 1, 600);
  if (remaining === null) return { ok: false, error: "Restmonate: ganze Monate von 1 bis 600." };
  const takeover = state.takeoverMonth !== "" ? state.takeoverMonth : bookkeepingStart.slice(0, 7);
  const max = life === null ? 0 : maxRemainingMonths(state.acquisitionDate, takeover, life);
  if (remaining > max) return { ok: false, error: `Restmonate: höchstens ${Math.max(0, max)} (Nutzungsdauer abzüglich der Monate seit der Anschaffung).` };
  return {
    ok: true,
    input: {
      source: "OPENING",
      ...common,
      acquisitionDate: state.acquisitionDate,
      costCents: cost,
      openingBookValueCents: book,
      ...(state.takeoverMonth !== "" ? { takeoverMonth: state.takeoverMonth } : {}),
      openingRemainingMonths: remaining,
      ledgerAccountId: state.accountId,
      idempotencyKey,
    },
  };
}

/* ---------- Wertabgabe ---------- */

/** Umsatzsteuer der Wertabgabe (Half-Up auf Cent); ohne Steuersatz 0. */
export function withdrawalTaxCents(netCents: number, rateBasisPoints: number | null): number {
  if (rateBasisPoints === null || rateBasisPoints <= 0 || !Number.isSafeInteger(netCents) || netCents < 1) return 0;
  return mulDivRoundHalfUp(netCents, rateBasisPoints, 10000);
}

export { parseEuroInput };
