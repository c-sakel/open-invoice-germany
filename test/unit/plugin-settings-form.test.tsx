// @vitest-environment jsdom
/** Einstellungsmaske der Plugins: API-Token testen statt Anmeldung beim Anbieter. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PluginClientView } from "@/components/plugins/plugin-actions-core";

const calls = vi.hoisted(() => ({ test: [] as unknown[] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/einstellungen/plugins/[id]/actions", () => ({
  testPluginAction: async (id: unknown) => (calls.test.push(id), { ok: false, error: "Token abgelehnt." }),
}));
const { PluginSettingsForm } = await import("@/components/plugins/PluginSettingsForm");

afterEach(cleanup);

const view = (over: Partial<PluginClientView> = {}): PluginClientView => ({
  id: "cloudflare", kind: "SOURCE", name: "Cloudflare", summary: "", enabled: false, configured: true, connected: false, registered: true, registerLabel: null, usesApiToken: true,
  values: { accountId: "" }, storedSecrets: ["apiToken"], fetchSince: null, lastRunAt: null, lastRunOk: null, lastRunError: null, lastRunFetched: 0, ...over,
});
const fields = [{ key: "apiToken", label: "API-Token", type: "secret" as const, required: true, maxLength: 500, options: [], help: null }];
const show = (v: PluginClientView) => render(<PluginSettingsForm initial={v} fields={fields} sinceLabel="Belege ab" sinceHelp="" />);
const button = (name: string) => screen.queryByRole("button", { name }) as HTMLButtonElement | null;

describe("Plugin mit API-Token", () => {
  it("bietet den Test statt der Anmeldung an, zeigt Fehler und laesst sich erst danach einschalten", async () => {
    show(view());
    expect(button("Mit Konto verbinden")).toBeNull();
    expect(button("Einschalten")!.disabled).toBe(true);
    expect((screen.getByLabelText(/API-Token/) as HTMLInputElement).value).toBe("");
    fireEvent.click(button("Verbindung testen")!);
    expect(await screen.findByText("Token abgelehnt.")).toBeTruthy();
    expect(calls.test).toEqual(["cloudflare"]);
  });
  it("getestet: einschalten und trennen moeglich; Quellen mit Anmeldung bleiben unveraendert", () => {
    show(view({ connected: true }));
    expect(screen.getByText("getestet")).toBeTruthy();
    expect(button("Einschalten")!.disabled).toBe(false);
    expect(button("Trennen")).not.toBeNull();
    cleanup();
    show(view({ usesApiToken: false }));
    expect(button("Verbindung testen")).toBeNull();
    expect(button("Mit Konto verbinden")).not.toBeNull();
  });
});
