"use client";

import Link from "next/link";
import { decideOssInvoicesAction } from "@/app/actions/oss";
import { useRole } from "@/components/auth/RoleProvider";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";

/** Deutsche Steuer oder ermäßigter Satz des Kundenlands: Antwort für eine Rechnung oder alle gezeigten. */
export function OssDecideButtons({ invoiceIds }: { invoiceIds: readonly string[] }) {
  const { run, pending, note } = useAction();
  const owner = useRole() === "INHABER";
  if (!owner) return <p className="text-sm text-ink-muted">Das kann nur der Inhaber bestätigen.</p>;
  const answer = (decision: "DOMESTIC" | "OSS") => run(() => decideOssInvoicesAction({ invoiceIds: [...invoiceIds], decision }));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" disabled={pending} onClick={() => answer("DOMESTIC")}>
          Deutsche Steuer
        </Button>
        <Button variant="secondary" size="sm" disabled={pending} onClick={() => answer("OSS")}>
          Ermäßigter Satz des Landes
        </Button>
      </div>
      <ActionNote note={note} />
    </div>
  );
}

interface Row {
  id: string;
  title: string;
}

/** Höchstzahl je Klick (Grenze der Aktion). */
const MAX = 500;

/** Rechnungen, zu denen noch eine Antwort fehlt. */
export function OssDecideList({ rows }: { rows: readonly Row[] }) {
  return (
    <div className="space-y-4 text-sm">
      <p className="text-ink-soft">
        Auf diesen Rechnungen stehen 19 % oder 7 %, in diesem Land gilt normalerweise ein anderer Satz. Deutsche Steuer ist richtig, wenn deine Leistung in Deutschland besteuert wird, zum Beispiel bei einer Beratung oder einer Abholung. Ist der Satz falsch, storniere die Rechnung und schreibe sie neu. Wähle für die alte dann „Deutsche Steuer“.
      </p>
      {rows.length > 1 && (
        <div className="rounded-md bg-well p-3">
          <p className="mb-2 font-medium">{rows.length > MAX ? `Für die ersten ${MAX} antworten` : `Für alle ${rows.length} antworten`}</p>
          <OssDecideButtons invoiceIds={rows.slice(0, MAX).map((r) => r.id)} />
        </div>
      )}
      <ul className="divide-y divide-rule">
        {rows.slice(0, 50).map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
            <Link href={`/rechnungen/${r.id}`} className="font-medium text-pen hover:underline">
              {r.title}
            </Link>
            <OssDecideButtons invoiceIds={[r.id]} />
          </li>
        ))}
      </ul>
      {rows.length > 50 && <p className="text-xs text-ink-muted">Hier stehen die ersten 50.</p>}
    </div>
  );
}
