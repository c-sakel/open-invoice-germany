/** KI-Auslesung: Einstellungen, Schluessel, Einschalten, Verbindungstest (nur Attrappe, nie Netz). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { decryptSecret, EXTRACTION_KEY_PURPOSE } from "@/lib/crypto/secrets";
import {
  disableExtraction,
  enableExtraction,
  loadExtractionConfig,
  saveExtractionSettings,
  testExtractionConnection,
} from "@/domain/extraction/settings";
import { getExtractionStatus } from "@/domain/extraction/status";
import { ExtractionError } from "@/domain/incoming/errors";
import type { ExtractionTransport, ExtractionTransportRequest } from "@/lib/extraction/types";

const YEAR = 2415;
const KEY = "sk-test-geheimer-wert-1234567890";
let orgId: string;
const prevSecret = process.env.AUTH_SECRET;
const prevHosts = process.env.EXTRACTION_HOSTS;
const prevLocal = process.env.EXTRACTION_LOCAL_HOSTS;

const GOOD = JSON.stringify({
  model: "modell-x",
  choices: [
    {
      message: {
        content: JSON.stringify({
          supplierName: "Musterbeleg GmbH",
          supplierVatId: null,
          number: "TEST-0001",
          issueDate: "2026-01-15",
          dueDate: null,
          currency: "EUR",
          grossCents: 11900,
          netCents: 10000,
          taxCents: 1900,
          taxes: [{ rateBasisPoints: 1900, netCents: 10000, taxCents: 1900 }],
          iban: null,
          docType: "INVOICE",
        }),
      },
    },
  ],
});
const okTransport = (calls: ExtractionTransportRequest[] = []): ExtractionTransport => async (req) => {
  calls.push(req);
  return { status: 200, body: GOOD };
};
const input = (over: Record<string, unknown> = {}) => ({
  endpointUrl: "https://api.dienst.example/v1",
  model: "modell-x",
  apiKey: KEY,
  dailyLimit: 20,
  maxPages: 2,
  autoExtract: false,
  ...over,
});
const codeOf = async (fn: () => Promise<unknown>): Promise<string | null> => {
  try {
    await fn();
    return null;
  } catch (e) {
    return e instanceof ExtractionError ? e.code : `OTHER:${e instanceof Error ? e.name : typeof e}`;
  }
};

beforeAll(async () => {
  process.env.AUTH_SECRET = "test-auth-secret-mindestens-16-zeichen";
  process.env.EXTRACTION_HOSTS = "api.dienst.example,anderer.example";
  delete process.env.EXTRACTION_LOCAL_HOSTS;
  orgId = (await dbInternal.organization.create({ data: { legalName: `Auslese Settings ${YEAR} GmbH`, addressLine1: "Weg 1", postalCode: "21339", city: "Lüneburg" } })).id;
});
afterAll(() => {
  for (const [k, v] of [["AUTH_SECRET", prevSecret], ["EXTRACTION_HOSTS", prevHosts], ["EXTRACTION_LOCAL_HOSTS", prevLocal]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});
beforeEach(async () => {
  await dbInternal.extractionSettings.deleteMany({ where: { orgId } });
  await dbInternal.incomingExtraction.deleteMany({ where: { orgId } });
});

describe("KI-Auslesung: Einstellungen", () => {
  it("Standard ist aus und leer", async () => {
    const s = await getExtractionStatus(orgId);
    expect(s).toMatchObject({ enabled: false, keySet: false, endpointHost: null, usedToday: 0, lastTestOk: null });
  });

  it("Schluessel verschluesselt gespeichert, nie im Status", async () => {
    const s = await saveExtractionSettings(orgId, input(), "tester");
    expect(JSON.stringify(s)).not.toContain(KEY);
    expect(s).toMatchObject({ keySet: true, endpointHost: "api.dienst.example", model: "modell-x", enabled: false, dailyLimit: 20 });
    const row = await dbInternal.extractionSettings.findUniqueOrThrow({ where: { orgId }, select: { apiKeyEnc: true } });
    expect(row.apiKeyEnc).not.toBeNull();
    expect(row.apiKeyEnc).not.toContain(KEY);
    expect(decryptSecret(row.apiKeyEnc ?? "", EXTRACTION_KEY_PURPOSE)).toBe(KEY);
    expect((await loadExtractionConfig(orgId))?.apiKey).toBe(KEY);
  });

  it("Host nicht in der Allowlist -> HOST_NOT_ALLOWED, nichts gespeichert", async () => {
    expect(await codeOf(() => saveExtractionSettings(orgId, input({ endpointUrl: "https://fremd.example/v1" }), "tester"))).toBe("HOST_NOT_ALLOWED");
    expect(await codeOf(() => saveExtractionSettings(orgId, input({ endpointUrl: "http://api.dienst.example/v1" }), "tester"))).toBe("HOST_NOT_ALLOWED");
    expect(await dbInternal.extractionSettings.count({ where: { orgId } })).toBe(0);
  });

  it("ungueltige Eingabe (Zod) wird abgelehnt", async () => {
    await expect(saveExtractionSettings(orgId, input({ dailyLimit: 0 }), "tester")).rejects.toThrow();
    await expect(saveExtractionSettings(orgId, { ...input(), extra: 1 }, "tester")).rejects.toThrow();
  });

  it("Einschalten ohne Test oder ohne Datenschutzbestaetigung -> Fehler", async () => {
    await saveExtractionSettings(orgId, input(), "tester");
    expect(await codeOf(() => enableExtraction(orgId, { privacyAccepted: true }, "tester"))).toBe("NOT_ENABLED");
    await testExtractionConnection(orgId, "tester", { transport: okTransport() });
    await expect(enableExtraction(orgId, {}, "tester")).rejects.toThrow();
    await expect(enableExtraction(orgId, { privacyAccepted: false }, "tester")).rejects.toThrow();
    expect((await getExtractionStatus(orgId)).enabled).toBe(false);
  });

  it("nach erfolgreichem Test einschaltbar; Test sendet nur erfundenen Text", async () => {
    await saveExtractionSettings(orgId, input(), "tester");
    const calls: ExtractionTransportRequest[] = [];
    const t = await testExtractionConnection(orgId, "tester", { transport: okTransport(calls) });
    expect(t).toEqual({ ok: true, error: null });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toContain("Musterbeleg");
    expect(calls[0]?.body).not.toContain("Auslese Settings");
    const s = await enableExtraction(orgId, { privacyAccepted: true }, "tester");
    expect(s).toMatchObject({ enabled: true, lastTestOk: true });
    expect(s.privacyAcceptedAt).toBeInstanceOf(Date);
    expect((await disableExtraction(orgId, "tester")).enabled).toBe(false);
  });

  it("fehlgeschlagener Test merkt nur den Code und erlaubt kein Einschalten", async () => {
    await saveExtractionSettings(orgId, input(), "tester");
    const t = await testExtractionConnection(orgId, "tester", { transport: async () => ({ status: 401, body: "interner Antworttext" }) });
    expect(t).toEqual({ ok: false, error: "AUTH" });
    const s = await getExtractionStatus(orgId);
    expect(s).toMatchObject({ lastTestOk: false, lastTestError: "AUTH" });
    expect(await codeOf(() => enableExtraction(orgId, { privacyAccepted: true }, "tester"))).toBe("NOT_ENABLED");
  });

  it("Host nachtraeglich nicht mehr freigegeben: Status nicht 'an', hostNotAllowed", async () => {
    await saveExtractionSettings(orgId, input(), "tester");
    await testExtractionConnection(orgId, "tester", { transport: okTransport() });
    expect((await enableExtraction(orgId, { privacyAccepted: true }, "tester")).enabled).toBe(true);
    process.env.EXTRACTION_HOSTS = "anderer.example";
    try {
      const s = await getExtractionStatus(orgId);
      expect(s).toMatchObject({ enabled: false, hostNotAllowed: true, endpointHost: null });
    } finally {
      process.env.EXTRACTION_HOSTS = "api.dienst.example,anderer.example";
    }
    expect(await getExtractionStatus(orgId)).toMatchObject({ enabled: true, hostNotAllowed: false });
  });

  it("nicht entschluesselbarer Schluessel wird als Testergebnis gespeichert", async () => {
    await saveExtractionSettings(orgId, input(), "tester");
    await dbInternal.extractionSettings.update({ where: { orgId }, data: { apiKeyEnc: "kaputt" } });
    expect(await testExtractionConnection(orgId, "tester", { transport: okTransport() })).toEqual({ ok: false, error: "AUTH" });
    expect(await getExtractionStatus(orgId)).toMatchObject({ lastTestOk: false, lastTestError: "AUTH" });
  });

  it("Test ohne Einrichtung -> NOT_ENABLED; Netzsperre ohne Transport wird als Testfehler gemerkt", async () => {
    expect(await codeOf(() => testExtractionConnection(orgId, "tester", { transport: okTransport() }))).toBe("NOT_ENABLED");
    await saveExtractionSettings(orgId, input(), "tester");
    expect(await testExtractionConnection(orgId, "tester")).toEqual({ ok: false, error: "NETWORK_BLOCKED" });
  });

  it("Endpunkt-, Modell- und Schluesselwechsel schalten aus und verlangen neuen Test", async () => {
    await saveExtractionSettings(orgId, input(), "tester");
    await testExtractionConnection(orgId, "tester", { transport: okTransport() });
    await enableExtraction(orgId, { privacyAccepted: true }, "tester");

    // Unveraenderte Anmeldedaten (nur Limit) lassen eingeschaltet.
    expect((await saveExtractionSettings(orgId, input({ apiKey: undefined, dailyLimit: 30 }), "tester")).enabled).toBe(true);

    for (const change of [
      { endpointUrl: "https://anderer.example/v1" },
      { model: "modell-y" },
      { apiKey: "anderer-schluessel-9999" },
      { apiKey: "" },
    ]) {
      await testExtractionConnection(orgId, "tester", { transport: okTransport() });
      await enableExtraction(orgId, { privacyAccepted: true }, "tester");
      const s = await saveExtractionSettings(orgId, input({ apiKey: undefined, ...change }), "tester");
      expect(s.enabled, JSON.stringify(Object.keys(change))).toBe(false);
      expect(s.lastTestOk).toBeNull();
      expect(await codeOf(() => enableExtraction(orgId, { privacyAccepted: true }, "tester"))).toBe("NOT_ENABLED");
      // wieder auf Ausgangswerte
      await saveExtractionSettings(orgId, input(), "tester");
    }
    expect((await getExtractionStatus(orgId)).keySet).toBe(true);
  });

  it("Test, der vor einer Aenderung begann, gilt nicht fuer den neuen Zugang", async () => {
    await saveExtractionSettings(orgId, input(), "tester");
    const racing: ExtractionTransport = async () => {
      await saveExtractionSettings(orgId, input({ model: "modell-z" }), "tester");
      return { status: 200, body: GOOD };
    };
    await testExtractionConnection(orgId, "tester", { transport: racing });
    expect((await getExtractionStatus(orgId)).lastTestOk).toBeNull();
  });

  it("ChangeLog enthaelt nie den Schluesselwert, nur keyChanged", async () => {
    // Eigene Firma: das ChangeLog ist append-only und waere sonst mit den anderen Tests vermischt.
    const orgId = (await dbInternal.organization.create({ data: { legalName: `Auslese Log ${YEAR} GmbH`, addressLine1: "Weg 1", postalCode: "21339", city: "Lüneburg" } })).id;
    await saveExtractionSettings(orgId, input(), "tester");
    await saveExtractionSettings(orgId, input({ apiKey: undefined, dailyLimit: 25 }), "tester");
    await testExtractionConnection(orgId, "tester", { transport: okTransport() });
    await enableExtraction(orgId, { privacyAccepted: true }, "tester");
    await disableExtraction(orgId, "tester");
    const rows = await dbInternal.changeLog.findMany({ where: { orgId, entity: "EXTRACTION_SETTINGS" }, orderBy: { id: "asc" }, select: { action: true, diffJson: true, actor: true } });
    expect(rows.map((r) => r.action)).toEqual(["UPDATED", "UPDATED", "TESTED", "ENABLED", "DISABLED"]);
    const all = rows.map((r) => r.diffJson).join("\n");
    expect(all).not.toContain(KEY);
    expect(all).not.toMatch(/apiKey"|apiKeyEnc|Bearer/);
    const first = JSON.parse(rows[0]?.diffJson ?? "{}") as Record<string, unknown>;
    const second = JSON.parse(rows[1]?.diffJson ?? "{}") as Record<string, unknown>;
    expect(first.keyChanged).toBe(true);
    expect(second.keyChanged).toBe(false);
    expect(rows.every((r) => r.actor === "tester")).toBe(true);
  });

  it("usedToday zaehlt KI-Zeilen seit Berliner Tagesbeginn", async () => {
    const inv = await dbInternal.incomingInvoice.create({
      data: {
        orgId,
        receivedAt: new Date(`${YEAR}-02-03T10:00:00.000Z`),
        channel: "UPLOAD",
        originalFileName: "x.pdf",
        originalMime: "application/pdf",
        originalSize: 10,
        originalSha256: "d".repeat(64),
        originalPath: `incoming/x/${YEAR}/d.pdf`,
        kind: "OTHER",
        createdBy: "tester",
      },
      select: { id: true },
    });
    const now = new Date();
    const row = (source: string, createdAt: Date) => ({ orgId, incomingInvoiceId: inv.id, source, status: "OK", trigger: "MANUAL", createdBy: "tester", createdAt });
    await dbInternal.incomingExtraction.createMany({
      data: [row("AI", now), row("AI", new Date(now.getTime() - 48 * 3_600_000)), row("PDF_TEXT", now)],
    });
    expect((await getExtractionStatus(orgId, now)).usedToday).toBe(1);
  });
});
