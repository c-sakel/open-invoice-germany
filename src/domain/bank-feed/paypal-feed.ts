/**
 * PayPal als Geldkonto: Transaktionssuche der eigenen PayPal-App (Client-ID und Secret, nur lesend). Bruttobetrag und
 * Gebuehr werden zwei Umsaetze, genau wie in der CSV-Datei (`csv/parse.ts`), damit dieselbe Zahlung aus beiden Quellen
 * erkannt wird. Es zaehlt nur, was das Guthaben aendert; Vormerkungen und Einbehalte entfallen, Fremdwaehrungen ebenso.
 *
 * Grenzen von PayPal: hoechstens 31 Tage und 10.000 Vorgaenge je Abfrage, 500 je Seite, neue Vorgaenge erscheinen nach bis zu drei Stunden.
 */
import { z } from "zod";
import { cleanBankText, type ParsedTransaction } from "@/domain/bank/camt-parse";
import { PAYPAL_ACCOUNT_ID } from "@/domain/bank/csv/paypal";
import { addDays } from "@/domain/bank-fetch/window";
import { berlinDateKey, berlinWallTime } from "@/lib/berlin-time";
import { dayToDate, decimalToCents } from "./amount";
import { FeedError, type OnlineFeed } from "./provider";
import { createFeedTransport, type FeedReply, type FeedTransport } from "./transport";

const HOST = "api-m.paypal.com";
const BASE = `https://${HOST}`;
const SEARCH_SCOPE = "https://uri.paypal.com/services/reporting/search/read";
const PAGE = 500;
const MAX_DAYS = 31;
const MAX_TRANSACTIONS = 10_000;
export const PAYPAL_EXTERNAL_ID = "EUR";

export interface PayPalSecret {
  clientId: string;
  clientSecret: string;
}

const money = z.object({ currency_code: z.string().max(10), value: z.string().max(30) });
const tokenWire = z.object({ access_token: z.string().min(1).max(5000), scope: z.string().nullish() });
const balancesWire = z.object({ balances: z.array(z.object({ currency: z.string(), total_balance: money.nullish() })).nullish(), as_of_time: z.string().nullish() });
const text = z.string().nullish();
const infoWire = z.object({
  transaction_id: z.string().min(1).max(60),
  paypal_reference_id: text,
  transaction_event_code: text,
  transaction_initiation_date: z.string().min(10).max(40),
  transaction_amount: money,
  fee_amount: money.nullish(),
  transaction_status: text,
  transaction_subject: text,
  transaction_note: text,
  invoice_id: text,
});
type Info = z.infer<typeof infoWire>;
const payerWire = z.object({
  email_address: text,
  payer_name: z.object({ given_name: text, surname: text, alternate_full_name: text }).nullish(),
});
const searchWire = z.object({
  transaction_details: z.array(z.object({ transaction_info: infoWire, payer_info: payerWire.nullish() })).nullish(),
  total_pages: z.number().int().nonnegative().nullish(),
  total_items: z.number().int().nonnegative().nullish(),
});

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new FeedError("SERVICE_ANSWER");
  return r.data;
}

function checked(reply: FeedReply, denied: "CREDENTIALS_REJECTED" | "SEARCH_NOT_ENABLED"): unknown {
  if (reply.status >= 200 && reply.status < 300) return reply.json;
  if (reply.status === 400 && denied === "CREDENTIALS_REJECTED") throw new FeedError("CREDENTIALS_REJECTED");
  if (reply.status === 401 || reply.status === 403) throw new FeedError(denied);
  if (reply.status === 429) throw new FeedError("RATE_LIMITED_REMOTE");
  throw new FeedError(reply.status >= 500 ? "SERVICE_UNREACHABLE" : "SERVICE_ANSWER");
}

/** Art des Vorgangs nach PayPals Kennung (T-Code); null = aendert nur, worueber man verfuegen kann, nicht das Guthaben. */
export function paypalEvent(code: string): { label: string; refund?: true; fee?: true } | null {
  const c = code.toUpperCase();
  // Einbehalte und deren Freigabe (T15, T21, T1105) und reine Vermerke (T97, T98).
  if (/^T(?:15|21|97|98)/.test(c) || c === "T1105") return null;
  if (c.startsWith("T01")) return { label: "PayPal-Gebühr", fee: true };
  if (c.startsWith("T02")) return { label: "Währungsumrechnung" };
  if (c.startsWith("T03")) return { label: "Einzahlung vom Bankkonto" };
  if (c.startsWith("T04")) return { label: "Umbuchung auf das Bankkonto" };
  if (c === "T1107") return { label: "Rückerstattung", refund: true };
  if (c === "T1106" || c === "T1201" || c === "T1202") return { label: "Rückbuchung", refund: true };
  if (c.startsWith("T11") || c.startsWith("T12")) return { label: "Korrektur" };
  return { label: "Zahlung" };
}

const MAX_REMITTANCE = 500;

export function paypalFeed(transport: FeedTransport = createFeedTransport(HOST)): OnlineFeed {
  const login = async (secret: string): Promise<(path: string) => Promise<unknown>> => {
    const { clientId, clientSecret } = JSON.parse(secret) as PayPalSecret;
    const token = parse(
      tokenWire,
      checked(
        await transport({
          method: "POST",
          url: `${BASE}/v1/oauth2/token`,
          headers: { authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
          body: "grant_type=client_credentials",
        }),
        "CREDENTIALS_REJECTED",
      ),
    );
    if (token.scope != null && !token.scope.split(" ").includes(SEARCH_SCOPE)) throw new FeedError("SEARCH_NOT_ENABLED");
    const headers = { authorization: `Bearer ${token.access_token}`, accept: "application/json" };
    return async (path) => checked(await transport({ method: "GET", url: `${BASE}${path}`, headers }), "SEARCH_NOT_ENABLED");
  };

  return {
    kind: "PAYPAL",

    async listAccounts(secret) {
      const get = await login(secret);
      const wire = parse(balancesWire, await get("/v1/reporting/balances?currency_code=EUR"));
      const total = wire.balances?.find((b) => b.currency === "EUR")?.total_balance;
      const at = wire.as_of_time ? new Date(wire.as_of_time) : null;
      return [
        {
          externalId: PAYPAL_EXTERNAL_ID,
          iban: PAYPAL_ACCOUNT_ID,
          bankName: "PayPal",
          name: "PayPal",
          currency: "EUR",
          consentUntil: null,
          needsRenewal: false,
          balanceCents: total ? decimalToCents(total.value) : null,
          balanceAt: at !== null && !Number.isNaN(at.getTime()) ? at : null,
        },
      ];
    },

    // PayPal fuehrt das Konto selbst, es gibt nichts anzustossen.
    async refresh() {},

    async fetch(secret, _externalId, from, to, { includeDebits }) {
      const get = await login(secret);
      const details: Array<{ info: Info; name: string }> = [];
      for (let start = from; start <= to; start = addDays(start, MAX_DAYS)) {
        const last = addDays(start, MAX_DAYS - 1);
        const end = last < to ? last : to;
        const [y, m, d] = start.split("-").map(Number) as [number, number, number];
        const [ey, em, ed] = addDays(end, 1).split("-").map(Number) as [number, number, number];
        const range = { start_date: stamp(berlinWallTime(y, m, d, 0)), end_date: stamp(new Date(berlinWallTime(ey, em, ed, 0).getTime() - 1000)) };
        for (let page = 1, pages = 1; page <= pages; page++) {
          const qs = new URLSearchParams({ ...range, fields: "transaction_info,payer_info", page_size: String(PAGE), page: String(page) });
          const wire = parse(searchWire, await get(`/v1/reporting/transactions?${qs.toString()}`));
          if ((wire.total_items ?? 0) > MAX_TRANSACTIONS) throw new FeedError("TOO_LARGE");
          pages = Math.min(wire.total_pages ?? 1, MAX_TRANSACTIONS / PAGE);
          for (const t of wire.transaction_details ?? []) details.push({ info: t.transaction_info, name: payerName(t.payer_info) });
        }
      }
      return { ...toTransactions(details, includeDebits), raw: { account: "PayPal", from, to, transactions: details } };
    },
  };
}

const stamp = (d: Date): string => d.toISOString().replace(/\.\d{3}Z$/, "Z");

function payerName(p: z.infer<typeof payerWire> | null | undefined): string {
  const n = p?.payer_name;
  return cleanBankText(n?.alternate_full_name || [n?.given_name, n?.surname].filter(Boolean).join(" ") || p?.email_address || "");
}

function toTransactions(details: ReadonlyArray<{ info: Info; name: string }>, includeDebits: boolean) {
  const transactions: ParsedTransaction[] = [];
  const skippedReasons: Record<string, number> = {};
  const skip = (reason: string): void => {
    skippedReasons[reason] = (skippedReasons[reason] ?? 0) + 1;
  };
  // Umrechnungen nennen keinen Namen, verweisen aber auf die Zahlung.
  const nameById = new Map(details.flatMap((d) => (d.name === "" ? [] : [[d.info.transaction_id, d.name] as const])));
  const seen = new Set<string>();
  let entryCount = 0;
  for (const { info, name } of [...details].sort((a, b) => a.info.transaction_initiation_date.localeCompare(b.info.transaction_initiation_date))) {
    const id = info.transaction_id;
    // Auf der Grenze zweier Abfragen kann derselbe Vorgang zweimal geliefert werden.
    const unique = `${id}|${info.transaction_event_code ?? ""}|${info.transaction_amount.currency_code}|${info.transaction_amount.value}`;
    if (seen.has(unique)) continue;
    seen.add(unique);
    entryCount++;
    const event = paypalEvent(info.transaction_event_code ?? "");
    if (event === null) {
      skip("NO_BALANCE_EFFECT");
      continue;
    }
    // S = abgeschlossen, V = spaeter erstattet (die Erstattung ist ein eigener Vorgang). P und D aendern das Guthaben nicht.
    if (info.transaction_status === "P" || info.transaction_status === "D") {
      skip("NOT_BOOKED");
      continue;
    }
    if (info.transaction_amount.currency_code !== "EUR") {
      skip("NON_EUR");
      continue;
    }
    const at = new Date(info.transaction_initiation_date.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
    if (Number.isNaN(at.getTime())) throw new FeedError("SERVICE_ANSWER");
    const bookingDate = dayToDate(berlinDateKey(at));
    const invoice = cleanBankText(info.invoice_id ?? "");
    const subject = cleanBankText(info.transaction_subject ?? "") || cleanBankText(info.transaction_note ?? "");
    const add = (cents: number, over: Partial<ParsedTransaction>): void => {
      const direction = cents < 0 ? "DBIT" : "CRDT";
      const isReturn = over.remittance === undefined && direction === "DBIT" && event.refund === true;
      if (cents === 0) return skip("ZERO_AMOUNT");
      if (direction === "DBIT" && !isReturn && !includeDebits) return skip("OUTGOING");
      transactions.push({
        bookingDate,
        valueDate: null,
        amountCents: Math.abs(cents),
        currency: "EUR",
        direction,
        kind: "REGULAR",
        isReturn,
        isReversal: false,
        counterpartyName: (event.fee ? "PayPal" : name || nameById.get(info.paypal_reference_id ?? "") || "").slice(0, 140) || null,
        counterpartyIban: null,
        remittance: [subject, invoice === "" ? "" : `Rechnung ${invoice}`, event.label].filter((s, i, a) => s !== "" && a.indexOf(s) === i).join(" ").slice(0, MAX_REMITTANCE),
        endToEndId: id,
        acctSvcrRef: id,
        bankTxCode: info.transaction_event_code ?? null,
        returnReason: null,
        ...over,
      });
    };
    add(decimalToCents(info.transaction_amount.value), {});
    const fee = info.fee_amount && info.fee_amount.currency_code === "EUR" ? decimalToCents(info.fee_amount.value) : 0;
    if (fee !== 0) {
      entryCount++;
      add(fee, { counterpartyName: "PayPal", remittance: `PayPal-Gebühr zu ${id}`, endToEndId: `${id}-FEE` });
    }
  }
  return { transactions, entryCount, skippedReasons };
}
