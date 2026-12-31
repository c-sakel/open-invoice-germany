import Link from "next/link";
import { InvitationForm } from "@/components/auth/InvitationForm";
import { inspectInvitation } from "@/domain/auth/invitations";
import { ROLE_LABELS } from "@/lib/auth/roles";

export const dynamic = "force-dynamic";

/** Hinter dem Einladungslink: eigenes Passwort festlegen. */
export default async function InvitationPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invitation = await inspectInvitation(token);
  if (!invitation) {
    return (
      <div className="mx-auto max-w-sm space-y-4 rounded-[var(--radius-card)] bg-sheet p-6 text-sm shadow-[var(--shadow-card)]">
        <p>Dieser Link ist ungültig, abgelaufen oder schon benutzt. Bitte lass dir einen neuen schicken.</p>
        <p>
          <Link href="/login" className="text-pen hover:underline">
            Zur Anmeldung
          </Link>
        </p>
      </div>
    );
  }
  return <InvitationForm token={token} email={invitation.email} roleLabel={ROLE_LABELS[invitation.role]} totpRequired={invitation.totpRequired} />;
}
