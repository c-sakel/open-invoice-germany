import type { UserListItem } from "@/domain/auth/users";

export const dateTime = (iso: string): string => new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(new Date(iso));

/** "Jahr 2026" oder "Jahre 2024 bis 2026". */
export const yearsText = (from: number, to: number | null): string => `${to === null || to === from ? "Jahr" : "Jahre"} ${yearSpan(from, to)}`;

/** Jahre eines Zugangs für die Betriebsprüfung, z. B. "2024 bis 2026". */
export const yearSpan = (from: number, to: number | null): string => (to === null || to === from ? String(from) : `${from} bis ${to}`);

const CHIP = { plain: "bg-well text-ink-soft", good: "bg-ledger-tint/12 text-ledger", warn: "bg-seal-tint/12 text-seal", bad: "bg-stamp-tint/12 text-stamp" } as const;

export function Chip({ tone, children }: { tone: keyof typeof CHIP; children: string }) {
  return <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${CHIP[tone]}`}>{children}</span>;
}

/** Gesperrt, abgelaufen oder aktiv. */
export function StateChip({ user }: { user: Pick<UserListItem, "blocked" | "expired"> }) {
  return user.blocked ? <Chip tone="bad">Gesperrt</Chip> : user.expired ? <Chip tone="bad">Abgelaufen</Chip> : <Chip tone="good">Aktiv</Chip>;
}

export function TotpChip({ user }: { user: Pick<UserListItem, "totpEnabled" | "totpRequired"> }) {
  return user.totpEnabled ? <Chip tone="good">2FA an</Chip> : user.totpRequired ? <Chip tone="warn">2FA fehlt noch</Chip> : <Chip tone="plain">ohne 2FA</Chip>;
}
