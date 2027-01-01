import Link from "next/link";
import { notFound } from "next/navigation";
import { StatusChip } from "@/components/api-keys/StatusChip";
import { SettingsTabs } from "@/components/SettingsTabs";
import { Card } from "@/components/ui/Card";
import { dateTime } from "@/components/users/user-ui";
import { apiCallerNames } from "@/domain/api-log/callers";
import { findApiRequestLog } from "@/domain/api-log/list";
import { getActiveOrg } from "@/lib/org";
import { toolTitle } from "@/mcp/http/tools";

export const dynamic = "force-dynamic";

/** Gespeichert ist geschwaerzter, auf 2 KB gekuerzter Text; gueltiges JSON wird eingerueckt. */
function pretty(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

export default async function ApiLogEntryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const org = await getActiveOrg();
  const [row, names] = await Promise.all([findApiRequestLog(org.id, id), apiCallerNames(org.id)]);
  if (!row) notFound();
  const facts: [string, string | null][] = [
    ["Zeit", dateTime(row.createdAt.toISOString())],
    [row.connectionId ? "Assistent" : "Schlüssel", names.get(row.connectionId ?? row.apiKeyId ?? "") ?? "Gelöscht"],
    ["Werkzeug", row.tool],
    ["Dauer", `${row.durationMs.toLocaleString("de-DE")} ms`],
    ["Filter in der Adresse", row.query],
    ["Fehler", row.errorCode],
    ["IP-Adresse", row.ip],
    ["Programm", row.userAgent],
    ["Kennung", row.requestId],
  ];
  const bodies: [string, string | null][] = [
    ["Gesendet", row.requestBody],
    ["Antwort", row.responseBody],
  ];
  return (
    <div className="space-y-5">
      <SettingsTabs active="api" />
      <div className="space-y-2">
        <Link href="/einstellungen/api/protokoll" className="text-sm text-ink-muted hover:text-ink">
          ← Protokoll
        </Link>
        <h1 className={`text-xl font-bold leading-tight ${row.tool ? "" : "break-all font-mono"}`}>{row.tool ? `KI: ${toolTitle(row.tool)}` : `${row.method} ${row.path}`}</h1>
        <StatusChip status={row.status} />
      </div>
      <Card>
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[auto_1fr]">
          {facts.map(([label, value]) =>
            value ? (
              <div key={label} className="contents">
                <dt className="text-ink-muted max-sm:-mb-2">{label}</dt>
                <dd className="min-w-0 text-ink [overflow-wrap:anywhere]">{value}</dd>
              </div>
            ) : null,
          )}
        </dl>
      </Card>
      {bodies.map(([label, body]) =>
        body ? (
          <Card key={label} title={label}>
            <pre tabIndex={0} aria-label={label} className="max-h-96 overflow-auto whitespace-pre-wrap rounded-md bg-well p-3 text-xs [overflow-wrap:anywhere]">
              {pretty(body)}
            </pre>
          </Card>
        ) : null,
      )}
      <p className="text-sm text-ink-muted">
        {row.requestBody || row.responseBody
          ? `Passwörter, Schlüssel, Bankdaten und E-Mail-Adressen sind geschwärzt.${row.bodyTruncated ? " Der Text ist gekürzt." : ""}`
          : "Inhalte wurden nicht mitgeschrieben. Das kannst du auf der Protokollseite einschalten."}
      </p>
    </div>
  );
}
