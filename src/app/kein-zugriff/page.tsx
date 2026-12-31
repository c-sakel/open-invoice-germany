import Link from "next/link";
import { ROLE_LABELS } from "@/lib/auth/roles";
import { getViewer } from "@/lib/auth/server";

export const dynamic = "force-dynamic";

/** Ziel des Proxys, wenn die Rolle eine Seite nicht oeffnen darf. */
export default async function NoAccessPage() {
  const viewer = await getViewer();
  return (
    <div className="space-y-3 py-10">
      <h1 className="text-lg font-semibold text-ink">Diese Seite ist für dich nicht freigegeben</h1>
      <p className="text-sm text-ink-soft">
        {viewer ? `Deine Rolle ist „${ROLE_LABELS[viewer.role]}“. ` : ""}Wenn du mehr Zugriff brauchst, frag den Inhaber.
      </p>
      <Link href="/" className="text-sm text-pen underline-offset-2 hover:underline">
        Zur Übersicht
      </Link>
    </div>
  );
}
