import { SettingsTabs } from "@/components/SettingsTabs";
import { PasskeySettings } from "@/components/settings/PasskeySettings";
import { PasswordChangeForm } from "@/components/settings/PasswordChangeForm";
import { SessionList } from "@/components/settings/SessionList";
import { TwoFactorSettings } from "@/components/settings/TwoFactorSettings";
import { listPasskeys, passkeySite } from "@/domain/auth/passkeys";
import { listSessions } from "@/domain/auth/sessions";
import { accountSecurityStatus } from "@/domain/auth/two-factor";
import { passwordResetAvailability } from "@/domain/auth/password-reset";
import { ROLE_LABELS, describeGrant } from "@/lib/auth/roles";
import { getAccessViewer } from "@/lib/auth/viewer-access";

/**
 * Konto (Phase 14a, Task 9, R12) — im Unterschied zu den anderen Einstellungsseiten KEINE
 * Organisationseinstellung, sondern das eigene Anmeldekonto; jede Rolle darf
 * sie öffnen — deshalb ohne `getActiveOrg()`.
 */
export const dynamic = "force-dynamic";

export default async function AccountSettingsPage() {
  const viewer = await getAccessViewer();
  const security = viewer ? await accountSecurityStatus(viewer.id) : { totpEnabledAt: null, recoveryCodesRemaining: 0 };
  const passkeys = viewer ? await listPasskeys(viewer.id) : [];
  const sessions = viewer ? await listSessions(viewer.id, viewer.sessionId) : [];
  const reset = await passwordResetAvailability();
  const resetText = reset.available
    ? "eingerichtet"
    : `nicht eingerichtet (${reset.reason === "smtp" ? "SMTP fehlt" : reset.reason === "base-url" ? "APP_BASE_URL fehlt" : "Organisation fehlt"})`;
  return (
    <div className="space-y-6">
      <SettingsTabs active="konto" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Konto</h1>
      {viewer?.mustSetupTotp && (
        <p role="alert" className="rounded-md bg-seal-tint/12 p-3 text-sm text-ink">
          Für dein Konto ist die Zwei-Faktor-Anmeldung Pflicht. Richte sie hier unten ein, danach geht es weiter.
        </p>
      )}
      {viewer && (
        <p className="text-sm text-ink-soft">
          Deine Rolle: <span className="font-medium text-ink">{ROLE_LABELS[viewer.role]}</span>. {describeGrant(viewer)}
        </p>
      )}

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-ink">Passwort ändern</h2>
        <PasswordChangeForm />
        <p className="text-sm text-ink-muted">Passwort-Reset per E-Mail: {resetText}</p>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-ink">Zwei-Faktor-Anmeldung</h2>
        <TwoFactorSettings enabledAt={security.totpEnabledAt?.toISOString() ?? null} recoveryCodesRemaining={security.recoveryCodesRemaining} />
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-ink">Passkeys</h2>
        <PasskeySettings passkeys={passkeys} available={passkeySite() !== null} totpEnabled={security.totpEnabledAt !== null} />
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-ink">Angemeldete Geräte</h2>
        <SessionList sessions={sessions} />
      </section>
    </div>
  );
}
