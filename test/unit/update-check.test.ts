import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { appCommit, checkForUpdate, getUpdateNotice, isNewerVersion, isUpdateCheckEnabled, parseVersion } from "@/domain/system/update-check";

const SHA = "a".repeat(40);
const T0 = new Date("2026-03-01T08:00:00Z");
const later = (h: number) => new Date(T0.getTime() + h * 3_600_000);

interface Reply {
  status?: number;
  body?: unknown;
  etag?: string;
}
/** Attrappe fuer GitHub: eine Antwort je Endpunkt, Aufrufe werden mitgeschrieben. */
function github(replies: { release?: Reply; compare?: Reply }) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), headers: init?.headers as Record<string, string> });
    const r = (String(url).includes("/compare/") ? replies.compare : replies.release) ?? { status: 404 };
    const status = r.status ?? 200;
    return new Response(status === 304 ? null : typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {}), { status, headers: r.etag ? { etag: r.etag } : {} });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}
const release = (tag: unknown, extra: Record<string, unknown> = {}): Reply => ({ body: { tag_name: tag, draft: false, prerelease: false, html_url: "https://boese.example/x", ...extra } });

beforeEach(() => {
  globalThis.__oigUpdateCheck = undefined;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("Versionsvergleich", () => {
  it("vergleicht Zahlen, nicht Text", () => {
    expect(isNewerVersion("1.10.0", "1.9.0")).toBe(true);
    expect(isNewerVersion("1.9.0", "1.10.0")).toBe(false);
    expect(isNewerVersion("v2.0.0", "1.99.99")).toBe(true);
    expect(isNewerVersion("1.3.1", "1.3.0")).toBe(true);
    expect(isNewerVersion("1.3.0", "1.3.0")).toBe(false);
  });
  it.each(["1.4", "1.4.0-rc.1", "1.4.0+x", "01.4.0", "v1.4.0/../../boese", "1.4.0\n", "", "latest", "1.4.9999999"])("lehnt %j ab", (tag) => {
    expect(parseVersion(tag)).toBeNull();
    expect(isNewerVersion(tag, "1.0.0")).toBe(false);
  });
});

describe("Schalter und Commit", () => {
  it("ist an, ausser UPDATE_CHECK steht auf aus", () => {
    expect(isUpdateCheckEnabled({})).toBe(true);
    expect(isUpdateCheckEnabled({ UPDATE_CHECK: "" })).toBe(true);
    for (const v of ["off", "OFF", " false ", "0", "no"]) expect(isUpdateCheckEnabled({ UPDATE_CHECK: v })).toBe(false);
  });
  it("nimmt nur 40 Hex-Zeichen als Commit", () => {
    expect(appCommit({ APP_COMMIT: SHA })).toBe(SHA);
    for (const v of ["", "abc", "g".repeat(40), `${SHA}0`, `${SHA}/x`, undefined]) expect(appCommit({ APP_COMMIT: v })).toBeNull();
  });
});

describe("Release-Pruefung", () => {
  it("meldet ein neueres Release und baut den Link selbst", async () => {
    const g = github({ release: release("v1.10.0") });
    await checkForUpdate({ now: T0, env: {}, fetchImpl: g.fetchImpl });
    expect(getUpdateNotice("1.9.0", {})).toEqual({ kind: "release", version: "1.10.0", url: "https://github.com/c-sakel/open-invoice-germany/releases/tag/v1.10.0" });
    expect(getUpdateNotice("1.10.0", {})).toBeNull();
    expect(getUpdateNotice("1.11.0", {})).toBeNull();
    // Nichts ueber die Installation: nur feste Adresse und feste Kopfzeilen.
    expect(g.calls).toEqual([
      { url: "https://api.github.com/repos/c-sakel/open-invoice-germany/releases/latest", headers: { accept: "application/vnd.github+json", "user-agent": "OpenInvoice-Update-Check" } },
    ]);
  });
  it.each([
    ["Entwurf", release("v9.0.0", { draft: true })],
    ["Vorabversion", release("v9.0.0", { prerelease: true })],
    ["ungueltiges Tag", release("v9.0.0-beta")],
    ["Tag mit Pfad", release("v9.0.0/../../../boese")],
    ["Tag fehlt", release(undefined)],
    ["kein JSON", { body: "<html>" }],
    ["HTTP 403", { status: 403, body: {} }],
    ["Weiterleitung", { status: 302 }],
    ["zu grosse Antwort", { body: "x".repeat(600 * 1024) }],
  ] satisfies [string, Reply][])("%s: kein Hinweis und kein Fehler nach aussen", async (_name, reply) => {
    await expect(checkForUpdate({ now: T0, env: {}, fetchImpl: github({ release: reply }).fetchImpl })).resolves.toBeUndefined();
    expect(getUpdateNotice("1.0.0", {})).toBeNull();
  });
  it("Netzfehler steht nur im Log", async () => {
    const fetchImpl = vi.fn(async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    await expect(checkForUpdate({ now: T0, env: {}, fetchImpl })).resolves.toBeUndefined();
    expect(getUpdateNotice("1.0.0", {})).toBeNull();
    expect(console.warn).toHaveBeenCalledTimes(1);
  });
  it("fragt hoechstens alle 24 Stunden, auch nach einem Fehler", async () => {
    const bad = github({ release: { status: 500 } });
    await checkForUpdate({ now: T0, env: {}, fetchImpl: bad.fetchImpl });
    await checkForUpdate({ now: later(23), env: {}, fetchImpl: bad.fetchImpl });
    expect(bad.calls).toHaveLength(1);
    const good = github({ release: release("v1.4.0") });
    await checkForUpdate({ now: later(24), env: {}, fetchImpl: good.fetchImpl });
    expect(getUpdateNotice("1.3.0", {})).toMatchObject({ version: "1.4.0" });
  });
  it("schickt das ETag mit und behaelt den Stand bei 304", async () => {
    await checkForUpdate({ now: T0, env: {}, fetchImpl: github({ release: { ...release("v1.4.0"), etag: '"abc"' } }).fetchImpl });
    const g = github({ release: { status: 304 } });
    await checkForUpdate({ now: later(25), env: {}, fetchImpl: g.fetchImpl });
    expect(g.calls[0].headers["if-none-match"]).toBe('"abc"');
    expect(console.warn).not.toHaveBeenCalled();
    expect(getUpdateNotice("1.3.0", {})).toMatchObject({ version: "1.4.0" });
  });
  it("UPDATE_CHECK=off: keine Abfrage und kein Hinweis", async () => {
    const g = github({ release: release("v9.0.0") });
    await checkForUpdate({ now: T0, env: { UPDATE_CHECK: "off" }, fetchImpl: g.fetchImpl });
    expect(g.calls).toHaveLength(0);
    await checkForUpdate({ now: T0, env: {}, fetchImpl: g.fetchImpl });
    expect(getUpdateNotice("1.0.0", { UPDATE_CHECK: "off" })).toBeNull();
  });
});

describe("Images vom main-Branch", () => {
  const env = { APP_COMMIT: SHA };
  it("meldet einen neueren Stand mit Link auf den Vergleich", async () => {
    const g = github({ release: release("v1.3.0"), compare: { body: { ahead_by: 3 } } });
    await checkForUpdate({ now: T0, env, fetchImpl: g.fetchImpl });
    expect(g.calls[1].url).toBe(`https://api.github.com/repos/c-sakel/open-invoice-germany/compare/${SHA}...main?per_page=1&page=2`);
    expect(getUpdateNotice("1.3.0", env)).toEqual({ kind: "main", url: `https://github.com/c-sakel/open-invoice-germany/compare/${SHA}...main` });
  });
  it("ein neues Release geht vor", async () => {
    await checkForUpdate({ now: T0, env, fetchImpl: github({ release: release("v1.4.0"), compare: { body: { ahead_by: 3 } } }).fetchImpl });
    expect(getUpdateNotice("1.3.0", env)).toMatchObject({ kind: "release", version: "1.4.0" });
  });
  it.each([[{ body: { ahead_by: 0 } }], [{ body: { ahead_by: -1 } }], [{ body: { ahead_by: "3" } }], [{ status: 404 }]] satisfies [Reply][])("kein Hinweis bei %j", async (compare) => {
    await checkForUpdate({ now: T0, env, fetchImpl: github({ release: release("v1.3.0"), compare }).fetchImpl });
    expect(getUpdateNotice("1.3.0", env)).toBeNull();
  });
  it("Release-Images (ohne Commit) fragen main nicht ab", async () => {
    const g = github({ release: release("v1.3.0"), compare: { body: { ahead_by: 3 } } });
    await checkForUpdate({ now: T0, env: { APP_COMMIT: "" }, fetchImpl: g.fetchImpl });
    expect(g.calls).toHaveLength(1);
    expect(getUpdateNotice("1.3.0", { APP_COMMIT: "" })).toBeNull();
  });
  it("Workflow und Dockerfile reichen den Commit nur fuer main durch", () => {
    const read = (f: string) => readFileSync(path.join(process.cwd(), f), "utf8");
    expect(read(".github/workflows/docker.yml")).toContain("APP_COMMIT=${{ github.ref == 'refs/heads/main' && github.sha || '' }}");
    const dockerfile = read("Dockerfile");
    expect(dockerfile).toMatch(/^ARG APP_COMMIT=$/m);
    expect(dockerfile).toMatch(/^ENV APP_COMMIT=\$\{APP_COMMIT\}$/m);
  });
});
