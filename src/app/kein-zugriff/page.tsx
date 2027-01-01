import Link from "next/link";
import { ROLE_LABELS, describeGrant } from "@/lib/auth/roles";
import { AUDITOR_HOME } from "@/lib/auth/auditor";
import { getAccessViewer } from "@/lib/auth/viewer-access";

export const dynamic = "force-dynamic";

/** Ziel des Proxys, wenn das Konto eine Seite nicht oeffnen darf. */
export default async function NoAccessPage() {
  const viewer = await getAccessViewer();
  if (viewer?.auditYears) {
    const { from, to } = viewer.auditYears;
    return (
      <div className="space-y-3 py-10">
        <h1 className="text-lg font-semibold text-ink">Das gehört nicht zur Prüfung</h1>
        <p className="text-sm text-ink-soft">Dieser Zugang zeigt Belege und Auswertungen für {from === to ? `das Jahr ${from}` : `die Jahre ${from} bis ${to}`}. Der Beleg oder die Seite liegt außerhalb. Wenn du sie brauchst, frag den Inhaber.</p>
        <Link href={AUDITOR_HOME} className="text-sm text-pen underline-offset-2 hover:underline">
          Zur Übersicht
        </Link>
      </div>
    );
  }
  return (
    <div className="space-y-3 py-10">
      <h1 className="text-lg font-semibold text-ink">Diese Seite ist für dich nicht freigegeben</h1>
      <p className="text-sm text-ink-soft">
        {viewer ? `Deine Rolle ist „${ROLE_LABELS[viewer.role]}“. ${describeGrant(viewer)} ` : ""}Wenn du mehr Zugriff brauchst, frag den Inhaber.
      </p>
      <Link href="/" className="text-sm text-pen underline-offset-2 hover:underline">
        Zur Übersicht
      </Link>
    </div>
  );
}
