/**
 * Änderungsprotokoll: Stammdaten und Einstellungen mit altem und neuem Wert, Löschungen mit Inhalt, Geheimnisse nie,
 * Programmversionen, Lesen mit Filtern über Seite, Tabelle, Schnittstelle und KI-Assistent.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: orgStore.id! }) }));

import { GET as CsvRoute } from "@/app/api/settings/audit/log/route";
import { GET as ListV1 } from "@/app/api/v1/ChangeLog/route";
import { createApiKey } from "@/domain/api-key/create";
import { addAttachment } from "@/domain/attachment/manage";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { changePassword } from "@/domain/auth/login";
import { recordedTx } from "@/domain/audit/record";
import { changeLogActors, changeLogCsv, listChangeLog } from "@/domain/changelog-view/list";
import { createCustomer, updateCustomerWithinTx } from "@/domain/customer/save";
import { deleteCustomerNote, saveCustomerNote } from "@/domain/customer/notes";
import { saveDocumentSettings } from "@/domain/document/settings";
import { createDraftInvoice } from "@/domain/invoice/create";
import { saveMailboxSettings } from "@/domain/mailbox/settings";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { updateOrganization } from "@/domain/masterdata/organization";
import { setProviderApiKey } from "@/domain/online-payment/settings";
import { createProduct, updateProduct } from "@/domain/product/save";
import { listProgramVersions, recordProgramVersion, type ProgramState } from "@/domain/system/version-log";
import { deleteTextTemplate, saveTextTemplate } from "@/domain/text-template/manage";
import { deleteTimeEntry, patchTimeEntry, saveTimeEntry } from "@/domain/time/entries";
import { deleteTravelEntry, saveTravelEntry } from "@/domain/travel/entries";
import { hashPassword } from "@/lib/auth/password";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { server } from "@/mcp/server";
import { createInvoiceSchema } from "@/schemas";

let orgId: string;
let otherOrg: string;
let userId: string;
let customerId: string;

const customer = (over: Record<string, unknown> = {}) => ({ name: "Muster Bau", type: "BUSINESS", addressLine1: "Weg 1", postalCode: "12345", city: "Musterstadt", countryCode: "DE", ...over });
const updateCustomer = (org: string, id: string, raw: unknown, actor: string) => recordedTx(org, (tx) => updateCustomerWithinTx(tx, org, id, raw, actor));
const mkOrg = async (legalName: string) => {
  const org = await dbInternal.organization.create({ data: { legalName, addressLine1: "Hauptstr. 1", postalCode: "12345", city: "Musterstadt", taxNumber: "33/123/45678" } });
  await ensureOrgMasterdata(dbInternal, org.id);
  return org.id;
};
const last = async (entity: string, entityId?: string) => {
  const row = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId, entity, ...(entityId ? { entityId } : {}) }, orderBy: { id: "desc" } });
  return { ...row, diff: JSON.parse(row.diffJson) as { name: string; changes: Record<string, unknown> } };
};

beforeAll(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  resetRateLimits();
  orgId = await mkOrg("Protokoll Test");
  otherOrg = await mkOrg("Protokoll Fremd");
  orgStore.id = orgId;
  userId = (await dbInternal.user.create({ data: { orgId, email: "protokoll@example.com", role: "INHABER", passwordHash: await hashPassword("Altes-Passwort-2027") } })).id;
  customerId = (await createCustomer(orgId, customer(), userId)).id;
});

describe("Alter und neuer Wert", () => {
  it("Kunde: Anschrift und USt-IdNr. mit Werten, Telefon nur als geändert; ohne Änderung kein Eintrag", async () => {
    await updateCustomer(orgId, customerId, customer({ addressLine1: "Gasse 2", vatId: "DE123456788", phone: "0151 000" }), userId);
    const row = await last("CUSTOMER", customerId);
    expect(row).toMatchObject({ action: "UPDATE", actor: userId });
    expect(row.diff.changes).toMatchObject({ addressLine1: { from: "Weg 1", to: "Gasse 2" }, vatId: { from: null, to: "DE123456788" }, phone: { changed: true } });
    expect(row.diffJson).not.toContain("0151");
    await updateCustomer(orgId, customerId, customer({ addressLine1: "Gasse 2", vatId: "DE123456788", phone: "0151 000" }), userId);
    expect((await last("CUSTOMER", customerId)).id).toBe(row.id);
  });

  it("Firma und Steuereinstellungen", async () => {
    await updateOrganization(orgId, { smallBusiness: true }, userId);
    expect((await last("ORGANIZATION", orgId)).diff.changes).toEqual({ smallBusiness: { from: false, to: true } });
    await updateOrganization(orgId, { smallBusiness: false }, userId);
    await saveDocumentSettings(orgId, { kuWarnPercent: 70 }, userId);
    expect((await last("DOCUMENT_SETTINGS")).actor).toBe(userId);
  });

  it("Artikel mit altem und neuem Preis; Löschen einer Textvorlage hält den Inhalt fest", async () => {
    const product = { name: "Brett", unit: "C62", netPriceCents: 1000, taxRate: 19 };
    const p = await createProduct(orgId, product, userId);
    await updateProduct(orgId, p.id, { ...product, netPriceCents: 1200, taxRate: 7 }, userId);
    expect((await last("PRODUCT", p.id)).diff.changes).toMatchObject({ netPriceCents: { from: 1000, to: 1200 }, taxRate: { from: 19, to: 7 } });
    const t = await saveTextTemplate(orgId, { name: "Steuerhinweis", docType: "INVOICE", position: "FOOT", language: "de", body: "Steuerfrei nach § 4 UStG." }, userId);
    await deleteTextTemplate(orgId, t.id, userId);
    expect((await last("TEXT_TEMPLATE", t.id)).diff.changes).toMatchObject({ body: { from: "Steuerfrei nach § 4 UStG.", to: null } });
  });

  it("Zeit und Fahrt: Änderung und Löschung sind erkennbar", async () => {
    const time = await saveTimeEntry(orgId, { customerId, day: "2026-12-14", minutes: 90, activity: "Beratung", rateCents: 8000 }, userId);
    await patchTimeEntry(orgId, time, { minutes: 120 }, userId);
    expect((await last("TIME_ENTRY", time)).diff.changes).toEqual({ minutes: { from: 90, to: 120 } });
    await deleteTimeEntry(orgId, time, userId);
    expect(await last("TIME_ENTRY", time)).toMatchObject({ action: "DELETE", actor: userId, diff: { changes: { minutes: { from: 120, to: null }, activity: { from: "Beratung", to: null } } } });

    const drive = { kind: "DRIVE", day: "2026-12-14", fromPlace: "Musterstadt", toPlace: "Beispielort", purpose: "Termin", km: 45, roundTrip: false };
    const [id] = (await saveTravelEntry(orgId, drive, userId)).ids;
    await saveTravelEntry(orgId, { ...drive, km: 50 }, userId, id);
    expect((await last("TRAVEL_ENTRY", id)).diff.changes).toMatchObject({ km: { from: 45, to: 50 }, amountCents: { from: 1350, to: 1500 } });
    await deleteTravelEntry(orgId, id!, userId);
    expect(await last("TRAVEL_ENTRY", id)).toMatchObject({ action: "DELETE", diff: { changes: { km: { from: 50, to: null }, purpose: { from: "Termin", to: null } } } });
  });
});

describe("Geheimnisse und persönliche Texte", () => {
  it("stehen nie im Protokoll, nur die Tatsache der Änderung", async () => {
    const secrets = ["Postfach-Geheim-77", "Neues-Passwort-2027", "test_geheimerschluessel0123456789abcd", "Vertrauliche Notiz"];
    await saveMailboxSettings(orgId, { host: "imap.example.com", port: 993, security: "TLS", username: "belege@example.com", password: secrets[0], folder: "INBOX", allowedSenderDomains: [] }, userId);
    expect((await last("INBOUND_MAIL_SETTINGS")).diff.changes).toMatchObject({ host: { from: null, to: "imap.example.com" }, passwordEnc: { changed: true } });
    expect(await changePassword(userId, { currentPassword: "Altes-Passwort-2027", newPassword: secrets[1], newPasswordRepeat: secrets[1] })).toMatchObject({ status: "ok" });
    expect(await last("USER", userId)).toMatchObject({ action: "PASSWORD", diff: { changes: { passwordHash: { changed: true } } } });
    await setProviderApiKey(orgId, "MOLLIE", secrets[2]!, userId);
    const key = await createApiKey(orgId, { name: "Lager", scopes: ["read"] }, userId);
    const note = await saveCustomerNote(orgId, customerId, { day: "2026-12-14", text: secrets[3] }, userId);
    await deleteCustomerNote(orgId, customerId, note.id, userId);
    expect(await last("CUSTOMER_NOTE", note.id)).toMatchObject({ action: "DELETE" });

    const all = (await dbInternal.changeLog.findMany({ where: { orgId }, select: { diffJson: true } })).map((r) => r.diffJson).join("\n");
    for (const s of [...secrets, key.token, key.token.slice(-20), (await dbInternal.user.findUniqueOrThrow({ where: { id: userId } })).passwordHash]) expect(all).not.toContain(s);
  });
});

describe("Programmversionen", () => {
  const state = (version: string, migrations: string[]): ProgramState => ({ version, commit: null, migrations });

  it("nur bei einem neuen Stand ein Eintrag, auch bei zwei Instanzen gleichzeitig", async () => {
    const org = await mkOrg("Version Test");
    const run = (s: ProgramState, day: number) => recordProgramVersion({ state: s, orgIds: [org], now: new Date(Date.UTC(2027, 0, day)) });
    expect(await run(state("1.4.0", ["a", "b"]), 1)).toBe(1);
    expect(await run(state("1.4.0", ["a", "b"]), 2)).toBe(0);
    const both = await Promise.all([run(state("1.5.0", ["a", "b", "c", "d"]), 3), run(state("1.5.0", ["a", "b", "c", "d"]), 3)]);
    expect(both.reduce((a, b) => a + b, 0)).toBe(1);
    const rows = await dbInternal.changeLog.findMany({ where: { orgId: org, entity: "SYSTEM_VERSION" }, orderBy: { id: "asc" } });
    expect(rows.map((r) => r.action)).toEqual(["CREATE", "UPDATE"]);
    expect(JSON.parse(rows[1]!.diffJson)).toMatchObject({ version: { from: "1.4.0", to: "1.5.0" }, migrations: ["c", "d"] });
    // Neuer Datenbankstand bei gleicher Version: Eintrag ja, eigene Zeile in der Übersicht nein.
    expect(await run(state("1.5.0", ["a", "b", "c", "d", "e"]), 4)).toBe(1);
    expect(await listProgramVersions(org)).toEqual([{ version: "1.4.0", since: new Date(Date.UTC(2027, 0, 1)) }, { version: "1.5.0", since: new Date(Date.UTC(2027, 0, 3)) }]);
    expect(await listProgramVersions(otherOrg)).toEqual([]);
  });
});

describe("Lesen", () => {
  it("nennt Person, Ziel, Vorher und Nachher; Gelöschtes ohne Link, aber mit Namen", async () => {
    const { rows } = await listChangeLog(orgId, { area: "stamm", entity: "CUSTOMER", kind: "geaendert" });
    expect(rows[0]).toMatchObject({ who: "protokoll@example.com", what: "Kunde", target: "Muster Bau", href: `/kunden/${customerId}`, did: "geändert" });
    expect(rows[0]!.changes).toContainEqual({ field: "addressLine1", label: "Straße & Nr.", from: "Weg 1", to: "Gasse 2", hidden: false });
    const gone = await listChangeLog(orgId, { q: "Steuerhinweis" });
    expect(gone.rows.map((r) => [r.did, r.target, r.href])).toEqual([["gelöscht", "Steuerhinweis", null]]);
  });

  it("filtert nach Zeitraum, Person, Aktion und Seite; fremde Firmen bleiben draußen", async () => {
    const all = await listChangeLog(orgId, {});
    expect(all.rows.map((r) => r.id)).toEqual([...all.rows.map((r) => r.id)].sort((a, b) => b - a));
    expect((await listChangeLog(orgId, { limit: 1, offset: 1 })).rows[0]!.id).toBe(all.rows[1]!.id);
    expect((await listChangeLog(orgId, { to: "2020-01-01" })).total).toBe(0);
    expect((await listChangeLog(orgId, { actor: "niemand" })).total).toBe(0);
    expect((await listChangeLog(orgId, { kind: "entfernt" })).rows.every((r) => r.action === "DELETE")).toBe(true);
    const kinds = await Promise.all((["neu", "geaendert", "entfernt", "fest", "storno", "zahlung", "versand", "sonst"] as const).map(async (kind) => (await listChangeLog(orgId, { kind })).total));
    expect(kinds.reduce((a, b) => a + b, 0)).toBe(all.total);
    expect((await listChangeLog(otherOrg, { q: "Muster Bau" })).total).toBe(0);
    expect((await listChangeLog(otherOrg, { entityId: customerId })).total).toBe(0);
    expect((await changeLogActors(orgId)).map((a) => a.who)).toContain("protokoll@example.com");
  });

  it("eine Belegnummer findet auch die Anhänge des Belegs", async () => {
    const inv = await createDraftInvoice(orgId, createInvoiceSchema.parse({ customerId, lines: [{ description: "Arbeit", quantityMilli: 1000, unitNetPriceCents: 5000, taxRate: 19 }] }), { actor: userId });
    await dbInternal.invoice.update({ where: { id: inv.id }, data: { number: "PROT-2027-0001" } });
    await addAttachment(orgId, "INVOICE", inv.id, { filename: "=plan.pdf", mime: "application/pdf", buffer: Buffer.from("%PDF-1.7\nProtokoll\n") }, userId);
    const { rows } = await listChangeLog(orgId, { q: "prot-2027-0001" });
    expect(rows.map((r) => r.entity).sort()).toEqual(["ATTACHMENT", "INVOICE"]);
    const csv = await changeLogCsv(orgId, { q: "PROT-2027-0001" });
    expect(csv.split("\r\n")[0]).toBe("Nummer;Zeit;Wer;Bereich;Was;Nummer oder Name;Aktion;Vorher;Nachher;Weitere Angaben;Kennung;Prüfwert");
    expect(csv).toContain("'=plan.pdf");
  });

  it("Tabelle über die Route, Schnittstelle nur mit admin, KI-Assistent mit denselben Angaben", async () => {
    const res = await CsvRoute(new Request("http://x/api/settings/audit/log?bereich=stamm"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/aenderungsprotokoll-.*\.csv/);

    const call = async (scopes: ("read" | "admin")[], query: string) => {
      const { token } = await createApiKey(orgId, { name: `K${scopes.join("")}${query.length}`, scopes });
      return ListV1(new Request(`http://x/api/v1/ChangeLog${query}`, { headers: { authorization: `Bearer ${token}` } }), { params: Promise.resolve({}) });
    };
    expect((await call(["read"], "")).status).toBe(403);
    expect((await call(["read", "admin"], "?area=quatsch")).status).toBe(400);
    const ok = await call(["read", "admin"], "?entity=CUSTOMER&kind=geaendert&limit=1");
    expect(ok.status).toBe(200);
    expect((await ok.json()).data[0]).toMatchObject({ objectName: "ChangeLog", entity: "CUSTOMER", actorName: "protokoll@example.com" });

    const tools = (server as unknown as { _registeredTools: Record<string, { handler: (a: Record<string, unknown>) => Promise<{ content: { text: string }[] }> }> })._registeredTools;
    const text = (await tools["list_change_log"]!.handler({ entity: "CUSTOMER", kind: "geaendert" })).content.map((c) => c.text).join("\n");
    expect(text).toContain("Gasse 2");
  });

  it("die Kette bleibt dabei gültig", async () => {
    expect((await verifyOrgChain(orgId, "UI")).valid).toBe(true);
  });
});
