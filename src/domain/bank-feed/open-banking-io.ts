/**
 * Kontoinformationsdienst open-banking.io: Der Nutzer verbindet seine Bank dort im eigenen Konto und laedt die
 * Zugangsdatei (`credentials.json`) hier hoch. Der Dienst liefert Umsaetze und Salden verschluesselt; der private
 * Schluessel steckt in der Zugangsdatei und bleibt auf diesem Server (verschluesselt in `secretEnc`).
 *
 * Protokoll nach der MIT-Bibliothek `@open-banking-io/client` 2.1.0. Die Adresse steht fest im Code; was die Zugangsdatei
 * als Adresse nennt, muss derselbe Rechner sein, sonst wird sie abgelehnt.
 */
import { createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, hkdfSync, type KeyObject } from "node:crypto";
import { z } from "zod";
import { cleanBankText, type ParsedTransaction } from "@/domain/bank/camt-parse";
import { isValidIban, normalizeIban } from "@/lib/iban";
import { dayToDate, decimalToCents } from "./amount";
import { FeedError, type OnlineFeed, type RemoteAccount } from "./provider";
import { createFeedTransport, type FeedReply, type FeedTransport } from "./transport";

export const OPEN_BANKING_HOST = "open-banking.io";
const BASE = `https://${OPEN_BANKING_HOST}`;
const PAGE = 500;
const MAX_TRANSACTIONS = 20_000;
const SCHEME = "ecdh-p256-hkdf-aes-256-gcm";
const HKDF_INFO = "bank.core.ci/zk/v1";

const keyFileSchema = z.object({
  apiBaseUrl: z.string().max(200),
  apiKey: z.string().min(8).max(500).regex(/^[\x21-\x7e]+$/),
  encryptionKey: z.object({ scheme: z.literal(SCHEME), privateKey: z.string().min(40).max(4000) }),
});

export interface OpenBankingSecret {
  apiKey: string;
  privateKey: string;
}

function importKey(privateKey: string): KeyObject {
  try {
    const key = createPrivateKey({ key: Buffer.from(privateKey, "base64"), format: "der", type: "pkcs8" });
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error("curve");
    return key;
  } catch {
    throw new FeedError("KEY_FILE_INVALID");
  }
}

/** Zugangsdatei pruefen und auf das Noetige kuerzen; alles Unerwartete ist `KEY_FILE_INVALID`. */
export function readKeyFile(text: string): OpenBankingSecret {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\ufeff/, ""));
  } catch {
    throw new FeedError("KEY_FILE_INVALID");
  }
  const parsed = keyFileSchema.safeParse(raw);
  if (!parsed.success) throw new FeedError("KEY_FILE_INVALID");
  let url: URL;
  try {
    url = new URL(parsed.data.apiBaseUrl);
  } catch {
    throw new FeedError("KEY_FILE_INVALID");
  }
  if (url.protocol !== "https:" || url.hostname !== OPEN_BANKING_HOST || url.port !== "" || url.username !== "" || url.password !== "") throw new FeedError("KEY_FILE_INVALID");
  importKey(parsed.data.encryptionKey.privateKey);
  return { apiKey: parsed.data.apiKey, privateKey: parsed.data.encryptionKey.privateKey };
}

/** Umschlag: Version 1, fluechtiger Punkt (65 Byte), Nonce (12), Pruefwert (16), Inhalt; alles Base64. */
export function openEnvelope(key: KeyObject, envelope: string): unknown {
  try {
    const data = Buffer.from(envelope, "base64");
    if (data.length < 95 || data[0] !== 1) throw new Error("envelope");
    const point = data.subarray(1, 66);
    const nonce = data.subarray(66, 78);
    const tag = data.subarray(78, 94);
    const publicKey = createPublicKey({
      key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33, 65).toString("base64url") },
      format: "jwk",
    });
    const shared = diffieHellman({ privateKey: key, publicKey });
    const aes = Buffer.from(hkdfSync("sha256", shared, Buffer.alloc(32), HKDF_INFO, 32));
    const decipher = createDecipheriv("aes-256-gcm", aes, nonce);
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(94)), decipher.final()]).toString("utf8"));
  } catch {
    throw new FeedError("KEY_FILE_INVALID");
  }
}

const text = z.string().nullish();
const accountWire = z.object({
  id: z.string().min(1).max(200),
  aspspName: text,
  currency: z.string().max(10),
  needsReconnect: z.boolean().nullish(),
  enc: text,
  displayNameEnc: text,
  uidEnc: text,
  balances: z.array(z.object({ type: text, currency: text, referenceDate: text, enc: text })).nullish(),
});
type AccountWire = z.infer<typeof accountWire>;
const connectionWire = z.object({ aspspName: text, validUntil: text, status: text, isLive: z.boolean().nullish(), accountIds: z.array(z.string()).nullish() });
const transactionWire = z.object({
  id: z.string().min(1).max(200),
  currency: z.string().max(10),
  creditDebitIndicator: z.enum(["CRDT", "DBIT"]),
  status: text,
  bookingDate: text,
  valueDate: text,
  bankTransactionCode: text,
  enc: z.string(),
});
const pageWire = z.object({ items: z.array(transactionWire), total: z.number().int().nonnegative().nullish() });
const syncWire = z.object({ failures: z.array(z.object({ accountId: z.string(), reason: text })).nullish() });

const secretAccount = z.object({ iban: text, accountName: text, product: text });
const secretDetails = z.object({
  amount: z.string(),
  creditorName: text,
  creditorIban: text,
  debtorName: text,
  debtorIban: text,
  remittanceInformation: z.union([z.string(), z.array(z.string())]).nullish(),
  referenceNumber: text,
});

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new FeedError("SERVICE_ANSWER");
  return r.data;
}

function checked(reply: FeedReply): unknown {
  if (reply.status >= 200 && reply.status < 300) return reply.json;
  if (reply.status === 401 || reply.status === 403) throw new FeedError("CREDENTIALS_REJECTED");
  if (reply.status === 429) throw new FeedError("RATE_LIMITED_REMOTE");
  throw new FeedError(reply.status >= 500 ? "SERVICE_UNREACHABLE" : "SERVICE_ANSWER");
}

/** Rueckgabe einer Lastschrift oder Ueberweisung nach dem ISO-Code der Bank. */
const RETURN_CODE = /\b(?:UPDD|RRTN)\b/;

const BOOKED_BALANCE = ["CLBD", "ITBD", "CLOSINGBOOKED", "INTERIMBOOKED"];

export function openBankingFeed(transport: FeedTransport = createFeedTransport(OPEN_BANKING_HOST)): OnlineFeed {
  const open = (secret: string) => {
    const { apiKey, privateKey } = JSON.parse(secret) as OpenBankingSecret;
    const key = importKey(privateKey);
    const headers = { "X-Api-Key": apiKey, accept: "application/json" };
    return {
      get: async (path: string) => checked(await transport({ method: "GET", url: `${BASE}${path}`, headers })),
      post: async (path: string, body: unknown) => checked(await transport({ method: "POST", url: `${BASE}${path}`, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) })),
      read: (envelope: string) => openEnvelope(key, envelope),
    };
  };
  const accountsOf = async (io: ReturnType<typeof open>): Promise<AccountWire[]> => parse(z.array(accountWire), await io.get("/api/accounts"));

  return {
    kind: "ONLINE",

    async listAccounts(secret) {
      const io = open(secret);
      const wires = await accountsOf(io);
      const connections = parse(z.array(connectionWire), await io.get("/api/connections"));
      const out: RemoteAccount[] = [];
      for (const a of wires) {
        const details = a.enc ? parse(secretAccount, io.read(a.enc)) : null;
        const iban = normalizeIban(details?.iban ?? "");
        // Ohne IBAN (Karten, Depots) gibt es kein Konto, dem die Umsaetze zugeordnet werden koennten.
        if (!isValidIban(iban) || a.currency !== "EUR") continue;
        const connection = connections.find((c) => c.accountIds?.includes(a.id) === true);
        const until = connection?.validUntil ? new Date(connection.validUntil) : null;
        const shown = a.displayNameEnc ? z.object({ displayName: text }).safeParse(io.read(a.displayNameEnc)) : null;
        const booked = (a.balances ?? []).find((b) => b.enc && BOOKED_BALANCE.includes((b.type ?? "").toUpperCase()) && (b.currency ?? "EUR") === "EUR");
        const amount = booked?.enc ? parse(z.object({ amount: z.string() }), io.read(booked.enc)).amount : null;
        const at = booked?.referenceDate ? new Date(booked.referenceDate) : null;
        out.push({
          externalId: a.id,
          iban,
          bankName: cleanBankText(a.aspspName ?? "").slice(0, 80) || "Bank",
          name: cleanBankText(shown?.data?.displayName ?? details?.accountName ?? details?.product ?? "").slice(0, 80) || null,
          currency: "EUR",
          consentUntil: until !== null && !Number.isNaN(until.getTime()) ? until : null,
          needsRenewal: a.needsReconnect === true || connection?.isLive === false,
          balanceCents: amount === null ? null : decimalToCents(amount),
          balanceAt: at !== null && !Number.isNaN(at.getTime()) ? at : null,
        });
      }
      return out;
    },

    async refresh(secret, externalIds) {
      const io = open(secret);
      const items = (await accountsOf(io)).flatMap((a) => {
        if (!externalIds.includes(a.id) || a.needsReconnect === true || !a.uidEnc) return [];
        const uid = z.object({ uid: text }).safeParse(io.read(a.uidEnc)).data?.uid;
        return uid ? [{ accountId: a.id, uid }] : [];
      });
      if (items.length === 0) return;
      // Ablehnungen einzelner Konten (Tagesgrenze der Bank, Wartung) sind kein Fehler: dann gilt der letzte Stand des Dienstes.
      // Abgelaufene Freigaben zeigt `needsRenewal`.
      parse(syncWire, await io.post("/api/sync", { items }));
    },

    async fetch(secret, externalId, from, to, { includeDebits }) {
      const io = open(secret);
      const transactions: ParsedTransaction[] = [];
      const skippedReasons: Record<string, number> = {};
      const raw: unknown[] = [];
      const skip = (reason: string): void => {
        skippedReasons[reason] = (skippedReasons[reason] ?? 0) + 1;
      };
      for (let offset = 0; ; offset += PAGE) {
        if (offset >= MAX_TRANSACTIONS) throw new FeedError("TOO_LARGE");
        const qs = new URLSearchParams({ from, to, limit: String(PAGE), offset: String(offset) });
        const page = parse(pageWire, await io.get(`/api/accounts/${encodeURIComponent(externalId)}/transactions?${qs.toString()}`));
        for (const { enc, ...t } of page.items) {
          const d = parse(secretDetails, io.read(enc));
          raw.push({ ...t, ...d });
          // Nur gebuchte Umsaetze: Vormerkungen aendern sich noch.
          if (!t.bookingDate || (t.status && !/^(?:BOOK|BOOKED)$/i.test(t.status))) {
            skip("NOT_BOOKED");
            continue;
          }
          if (t.currency !== "EUR") {
            skip("NON_EUR");
            continue;
          }
          const returned = RETURN_CODE.test((t.bankTransactionCode ?? "").toUpperCase());
          if (!includeDebits && (t.creditDebitIndicator === "DBIT") !== returned) {
            skip(returned ? "RETURN_OF_OUTGOING" : "OUTGOING");
            continue;
          }
          const cents = Math.abs(decimalToCents(d.amount));
          if (cents === 0) {
            skip("ZERO_AMOUNT");
            continue;
          }
          const credit = t.creditDebitIndicator === "CRDT";
          const iban = normalizeIban((credit ? d.debtorIban : d.creditorIban) ?? "");
          const remittance = Array.isArray(d.remittanceInformation) ? d.remittanceInformation.join(" ") : (d.remittanceInformation ?? "");
          const reference = cleanBankText(d.referenceNumber ?? "").slice(0, 100);
          transactions.push({
            bookingDate: dayToDate(t.bookingDate.slice(0, 10)),
            valueDate: t.valueDate ? dayToDate(t.valueDate.slice(0, 10)) : null,
            amountCents: cents,
            currency: "EUR",
            direction: t.creditDebitIndicator,
            kind: credit && returned ? "OWN_RETURN" : "REGULAR",
            isReturn: !credit && returned,
            isReversal: false,
            counterpartyName: cleanBankText((credit ? d.debtorName : d.creditorName) ?? "").slice(0, 140) || null,
            counterpartyIban: isValidIban(iban) ? iban : null,
            remittance: cleanBankText(remittance).slice(0, 500),
            endToEndId: reference === "" || /^not ?provided$/i.test(reference) ? null : reference,
            acctSvcrRef: t.id.slice(0, 100),
            bankTxCode: cleanBankText(t.bankTransactionCode ?? "").slice(0, 60) || null,
            returnReason: null,
          });
        }
        if (page.items.length < PAGE) break;
      }
      // Der Dienst liefert die neuesten zuerst; im Auszug stehen sie der Reihe nach.
      transactions.reverse();
      return { transactions, entryCount: raw.length, skippedReasons, raw: { account: externalId, from, to, transactions: raw } };
    },
  };
}
