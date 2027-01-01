/** Einstellungsseite „Belege auslesen“: Kern der Actions (feste Texte, nie der Schlüssel), Sitzungspflicht, Statusanzeige. */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import {
  disableExtractionCore,
  enableExtractionCore,
  loadExtractionViewCore,
  saveExtractionCore,
  testExtractionCore,
} from "@/components/extraction/extraction-actions-core";
import { HOST_NOT_ALLOWED_NOTICE, extractionErrorText, privacyText } from "@/components/extraction/extraction-ui";
import type { ExtractionTransport } from "@/lib/extraction/types";

const YEAR = 2417;
const KEY = "sk-test-ui-geheimer-wert-987654321";
let orgId: string;
const prev = { s: process.env.AUTH_SECRET, h: process.env.EXTRACTION_HOSTS, l: process.env.EXTRACTION_LOCAL_HOSTS };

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
const okTransport: ExtractionTransport = async () => ({ status: 200, body: GOOD });
const authTransport: ExtractionTransport = async () => ({ status: 401, body: "{}" });
const input = (over: Record<string, unknown> = {}) => ({
  endpointUrl: "https://api.dienst.example/v1",
  model: "modell-x",
  apiKey: KEY,
  dailyLimit: 20,
  maxPages: 2,
  autoExtract: false,
  ...over,
});

beforeAll(async () => {
  process.env.AUTH_SECRET = "test-auth-secret-mindestens-16-zeichen";
  process.env.EXTRACTION_HOSTS = "api.dienst.example";
  delete process.env.EXTRACTION_LOCAL_HOSTS;
  orgId = (await dbInternal.organization.create({ data: { legalName: `Auslese UI ${YEAR} GmbH`, addressLine1: "Weg 1", postalCode: "21339", city: "Lüneburg" } })).id;
});
afterAll(() => {
  for (const [k, v] of [["AUTH_SECRET", prev.s], ["EXTRACTION_HOSTS", prev.h], ["EXTRACTION_LOCAL_HOSTS", prev.l]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});
beforeEach(async () => {
  await dbInternal.extractionSettings.deleteMany({ where: { orgId } });
  await dbInternal.incomingExtraction.deleteMany({ where: { orgId } });
});

describe("Einstellungsseite Belege auslesen", () => {
  it("Actions verlangen eine Sitzung (requireActionOrg + requireSessionActor, Same-Origin)", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/app/einstellungen/auslesen/actions.ts"), "utf8");
    expect(src.startsWith('"use server"')).toBe(true);
    expect(src).toMatch(/requireActionOrg\("owner"\)/);
    expect(src).toMatch(/requireSessionActor\("owner"\)/);
    expect(src).toMatch(/isSameOriginHeaders/);
    expect(src).not.toMatch(/getActiveOrg\b|\?\?\s*"system"/);
  });

  it("Speichern mit Schlüssel: Sicht zeigt nur „gesetzt“, nie den Wert", async () => {
    const r = await saveExtractionCore(orgId, "tester", input());
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).not.toContain(KEY);
    if (r.ok) expect(r.data).toMatchObject({ keySet: true, enabled: false, endpointHost: "api.dienst.example", canEnable: false });
    expect(JSON.stringify(await loadExtractionViewCore(orgId))).not.toContain(KEY);
  });

  it("Schlüssel entfernen mit leerem Wert", async () => {
    await saveExtractionCore(orgId, "tester", input());
    const r = await saveExtractionCore(orgId, "tester", input({ apiKey: "" }));
    expect(r.ok && r.data.keySet).toBe(false);
  });

  it("Einschalten ohne Checkbox oder ohne Test -> Fehler", async () => {
    await saveExtractionCore(orgId, "tester", input());
    const noTest = await enableExtractionCore(orgId, "tester", { privacyAccepted: true });
    expect(noTest).toEqual({ ok: false, error: extractionErrorText("NOT_ENABLED") });
    const t = await testExtractionCore(orgId, "tester", okTransport);
    expect(t.ok && t.data.ok).toBe(true);
    const noBox = await enableExtractionCore(orgId, "tester", { privacyAccepted: false });
    expect(noBox.ok).toBe(false);
    expect((await loadExtractionViewCore(orgId)).enabled).toBe(false);
    const ok = await enableExtractionCore(orgId, "tester", { privacyAccepted: true });
    expect(ok.ok && ok.data.enabled).toBe(true);
    const off = await disableExtractionCore(orgId, "tester");
    expect(off.ok && off.data.enabled).toBe(false);
  });

  it("fehlgeschlagener Test: feste Meldung, kein Servertext, Einschalten bleibt gesperrt", async () => {
    await saveExtractionCore(orgId, "tester", input());
    const t = await testExtractionCore(orgId, "tester", authTransport);
    expect(t.ok && t.data.ok).toBe(false);
    if (t.ok) {
      expect(t.data.message).toBe(extractionErrorText("AUTH"));
      expect(t.data.view.canEnable).toBe(false);
    }
  });

  it("nicht freigegebener Host beim Speichern -> Hinweistext mit EXTRACTION_HOSTS, nichts gespeichert", async () => {
    const r = await saveExtractionCore(orgId, "tester", input({ endpointUrl: "https://fremd.example/v1" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("EXTRACTION_HOSTS");
    expect(await dbInternal.extractionSettings.count({ where: { orgId } })).toBe(0);
  });

  it("eingeschaltet, aber Host nicht mehr freigegeben -> hostNotAllowed, Erklärung nennt EXTRACTION_HOSTS", async () => {
    await saveExtractionCore(orgId, "tester", input());
    await testExtractionCore(orgId, "tester", okTransport);
    await enableExtractionCore(orgId, "tester", { privacyAccepted: true });
    process.env.EXTRACTION_HOSTS = "anderer.example";
    try {
      const v = await loadExtractionViewCore(orgId);
      expect(v).toMatchObject({ enabled: false, hostNotAllowed: true, canEnable: false });
      expect(HOST_NOT_ALLOWED_NOTICE).toContain("EXTRACTION_HOSTS");
      expect(HOST_NOT_ALLOWED_NOTICE).toContain("EXTRACTION_LOCAL_HOSTS");
    } finally {
      process.env.EXTRACTION_HOSTS = "api.dienst.example";
    }
  });

  it("ungültige Eingabe (Zod) -> feste Meldung", async () => {
    const r = await saveExtractionCore(orgId, "tester", input({ dailyLimit: 0 }));
    expect(r.ok).toBe(false);
  });

  it("Status zeigt usedToday/dailyLimit", async () => {
    await saveExtractionCore(orgId, "tester", input({ dailyLimit: 7 }));
    const v = await loadExtractionViewCore(orgId);
    expect(v).toMatchObject({ usedToday: 0, dailyLimit: 7 });
  });

  it("Datenschutztext nennt den Host", () => {
    expect(privacyText("api.dienst.example")).toBe(
      "Belege werden an api.dienst.example übertragen; Auftragsverarbeitung mit dem Betreiber des Endpunkts ist geklärt.",
    );
  });
});
