/**
 * Eigene Bankkonten zur Auswahl, wenn eine CSV-Datei ihr Konto nicht nennt. Nach aussen gehen nur Bezeichnung, maskierte
 * IBAN und ein Kennzeichen; die IBAN selbst loest der Server auf.
 */
import { createHash } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { isValidIban, maskIban, normalizeIban } from "@/lib/iban";
import { CamtFormatError } from "./errors";

export interface BankAccountChoice {
  key: string;
  label: string;
}

const MAX_CHOICES = 50;

const keyOf = (orgId: string, iban: string): string => createHash("sha256").update(`bank-account\n${orgId}\n${iban}`).digest("hex").slice(0, 24);

async function ownIbans(orgId: string): Promise<Map<string, string | null>> {
  const [org, methods, ledger, imports] = await Promise.all([
    dbInternal.organization.findUnique({ where: { id: orgId }, select: { iban: true } }),
    dbInternal.paymentMethod.findMany({ where: { orgId, isActive: true, bankIban: { not: null } }, select: { bankIban: true } }),
    dbInternal.ledgerAccount.findMany({ where: { orgId, archived: false, iban: { not: null } }, select: { iban: true, name: true }, orderBy: { number: "asc" } }),
    dbInternal.bankStatementImport.findMany({ where: { orgId, accountIban: { not: null } }, select: { accountIban: true }, distinct: ["accountIban"], take: MAX_CHOICES }),
  ]);
  const out = new Map<string, string | null>();
  const add = (raw: string | null | undefined, name: string | null): void => {
    const iban = normalizeIban(raw ?? "");
    if (isValidIban(iban) && !out.has(iban)) out.set(iban, name);
  };
  for (const l of ledger) add(l.iban, l.name);
  add(org?.iban, "Firmenkonto");
  for (const m of methods) add(m.bankIban, null);
  for (const i of imports) add(i.accountIban, null);
  return out;
}

export async function bankAccountChoices(orgId: string): Promise<BankAccountChoice[]> {
  return [...(await ownIbans(orgId))].slice(0, MAX_CHOICES).map(([iban, name]) => ({ key: keyOf(orgId, iban), label: `${name ? `${name}, ` : ""}${maskIban(iban)}` }));
}

/** Auswahl (Kennzeichen) oder eingetippte IBAN -> IBAN; Unbekanntes ist ein Eingabefehler. */
export async function resolveBankAccount(orgId: string, value: string): Promise<string> {
  const typed = normalizeIban(value);
  if (isValidIban(typed)) return typed;
  for (const iban of (await ownIbans(orgId)).keys()) if (keyOf(orgId, iban) === value) return iban;
  throw new CamtFormatError("Diese IBAN ist nicht gültig. Bitte prüfe die Eingabe.", "CSV_ACCOUNT_UNKNOWN");
}
