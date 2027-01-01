/** Abgegebene OSS-Meldung wieder öffnen: der Knopf steht nur beim Inhaber. */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/actions/oss", () => ({ markOssReturnAction: vi.fn(), reopenOssReturnAction: vi.fn() }));

import { RoleProvider } from "@/components/auth/RoleProvider";
import { OssSubmit } from "@/components/oss/OssSubmit";
import type { Role } from "@/lib/auth/roles";

const html = (role: Role, submitted: boolean) =>
  renderToStaticMarkup(
    <RoleProvider role={role}>
      <OssSubmit year={2026} quarter={1} valuesSha256="0" submitted={submitted} blockText={null} />
    </RoleProvider>,
  );

describe("OssSubmit", () => {
  it("Inhaber öffnet wieder, Mitarbeit liest, wer das kann", () => {
    expect(html("INHABER", true)).toContain("Doch nicht abgegeben");
    expect(html("MITARBEIT", true)).not.toContain("Doch nicht abgegeben");
    expect(html("MITARBEIT", true)).toContain("nur der Inhaber");
  });

  it("als abgegeben markieren bleibt alltägliche Arbeit", () => {
    expect(html("MITARBEIT", false)).toContain("Als abgegeben markieren");
  });
});
