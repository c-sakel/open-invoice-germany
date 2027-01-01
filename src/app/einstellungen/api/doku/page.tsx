import { headers } from "next/headers";
import Link from "next/link";
import { docDetail, docGroups, type DocField } from "@/api/doc-view";
import { ApiHead } from "@/components/api-keys/ApiHead";
import { CopyBlock } from "@/components/api-keys/CopyBlock";
import { DocList } from "@/components/api-keys/DocList";
import { MethodTag } from "@/components/api-keys/MethodTag";
import { StatusChip } from "@/components/api-keys/StatusChip";
import { TryIt } from "@/components/api-keys/TryIt";
import { SettingsTabs } from "@/components/SettingsTabs";
import { Card } from "@/components/ui/Card";
import { curlCommand } from "@/lib/api-curl";
import { resolveBaseUrl } from "@/lib/http/base-url";

export const dynamic = "force-dynamic";

const SCOPES: Record<string, string> = { read: "Nur lesen", write: "Lesen und schreiben", send: "Auch versenden", admin: "Alles verwalten" };

function Fields({ fields }: { fields: DocField[] }) {
  return (
    <ul className="divide-y divide-rule text-sm">
      {fields.map((f) => (
        <li key={f.name} className="gap-x-4 py-2.5 sm:flex">
          <div className="min-w-0 sm:w-64 sm:shrink-0">
            <span className="font-mono text-[0.8125rem] font-semibold text-ink [overflow-wrap:anywhere]">{f.name}</span>
            {f.required && <span className="ml-2 text-xs font-medium text-stamp">Pflicht</span>}
          </div>
          <div className="min-w-0 flex-1 text-ink-soft [overflow-wrap:anywhere]">
            {f.description && <p>{f.description}</p>}
            <p className="text-[0.8125rem] text-ink-muted">{f.type}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Dokumentation der Schnittstelle aus openapi/openapi.json, ohne fremdes Skript. `?op=` zeigt eine Adresse. */
export default async function ApiDocsPage({ searchParams }: { searchParams: Promise<{ op?: string }> }) {
  const { op: id } = await searchParams;
  const baseUrl = resolveBaseUrl(await headers());
  const op = typeof id === "string" ? docDetail(id) : null;

  if (!op) {
    return (
      <div className="space-y-5">
        <ApiHead active="doku" />
        <Card title="So fängst du an">
          <ol className="list-decimal space-y-3 pl-5 text-sm text-ink-soft">
            <li>
              Leg unter{" "}
              <Link href="/einstellungen/api" className="font-medium text-pen hover:underline">
                Schlüssel
              </Link>{" "}
              einen Schlüssel an. Zum Ausprobieren reicht „Nur lesen“.
            </li>
            <li>
              Schick ihn bei jeder Anfrage im Kopf <code className="rounded bg-well px-1">Authorization</code> mit.
            </li>
            <li>Prüf die Verbindung mit diesem Befehl. Statt $OIG_KEY steht dein Schlüssel.</li>
          </ol>
          <div className="mt-3">
            <CopyBlock label="Verbindung prüfen" text={curlCommand({ method: "GET", url: `${baseUrl}/api/v1/ping` })} />
          </div>
          <p className="mt-3 text-sm text-ink-muted">
            Beträge sind ganze Zahlen in Cent, Zeitpunkte stehen in ISO 8601. Listen kommen in Seiten (limit, offset).{" "}
            <a href="/api/v1/openapi.json" download="openapi.json" className="font-medium text-pen hover:underline">
              OpenAPI-Datei herunterladen
            </a>
          </p>
        </Card>
        {id && <p className="text-sm text-stamp">Diese Adresse gibt es nicht. Such sie hier:</p>}
        <Card title="Alle Adressen">
          <DocList groups={docGroups()} />
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <SettingsTabs active="api" />
      <div className="space-y-2">
        <Link href="/einstellungen/api/doku" className="text-sm text-ink-muted hover:text-ink">
          ← Dokumentation
        </Link>
        <h1 className="text-xl font-bold leading-snug tracking-tight text-ink">{op.summary || op.path}</h1>
        <p className="flex items-baseline gap-2">
          <MethodTag method={op.method} />
          <span className="min-w-0 font-mono text-sm text-ink [overflow-wrap:anywhere]">{op.path}</span>
        </p>
        {op.more && <p className="text-sm text-ink-soft [overflow-wrap:anywhere]">{op.more}</p>}
        <p className="text-sm text-ink-muted">
          Der Schlüssel braucht „{SCOPES[op.scope] ?? op.scope}“{op.areas ? ` im Bereich ${op.areas}` : ""}.
        </p>
      </div>
      <Card title="Ausprobieren">
        <TryIt key={op.id} op={op} baseUrl={baseUrl} />
      </Card>
      {op.queryParams.length > 0 && (
        <Card title="Filter in der Adresse">
          <Fields fields={op.queryParams} />
        </Card>
      )}
      {op.body.length > 0 && (
        <Card title="Felder in den Daten">
          <Fields fields={op.body} />
        </Card>
      )}
      {op.responseExample && (
        <Card title="Beispiel einer Antwort">
          <CopyBlock label="Antwort" text={op.responseExample} />
        </Card>
      )}
      {op.errors.length > 0 && (
        <Card title="Mögliche Fehler">
          <ul className="divide-y divide-rule text-sm">
            {op.errors.map((e) => (
              <li key={e.status} className="flex flex-col gap-1 py-2.5 sm:flex-row sm:gap-4">
                <span className="sm:w-52 sm:shrink-0">
                  <StatusChip status={Number(e.status)} />
                </span>
                <span className="min-w-0 text-ink-soft [overflow-wrap:anywhere]">{e.description}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
