import type { Metadata } from "next";
import { ConsentForm } from "@/components/mcp/ConsentForm";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { checkAuthorizeRequest, readAuthorizeParams } from "@/domain/mcp/authorize";
import { isMcpEnabled } from "@/domain/mcp/settings";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "KI-Assistent verbinden", referrer: "no-referrer" };

/**
 * Hierher schickt ein KI-Assistent den Inhaber, damit er zustimmt (Autorisierungsadresse nach OAuth 2.1). Nur fuer Inhaber
 * (src/lib/auth/access-routes.ts). Die Seite leitet nie von selbst weiter.
 */
export default async function ConnectPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const org = await getActiveOrg();
  const params = readAuthorizeParams(await searchParams);
  const check = (await isMcpEnabled(org.id))
    ? await checkAuthorizeRequest(params)
    : ({ kind: "error", message: "Der Zugang für KI-Assistenten ist ausgeschaltet. Schalte ihn zuerst ein und starte das Verbinden danach noch einmal." } as const);

  return (
    <div className="mx-auto max-w-xl space-y-5">
      {check.kind === "ok" ? (
        <ConsentForm
          request={params!}
          client={{ name: check.client.name, host: check.client.host }}
          redirectHost={check.redirectHost}
          loopback={check.loopback}
          orgName={org.legalName}
        />
      ) : (
        <Card title="Verbinden hat nicht geklappt">
          <p role="alert" className="text-sm text-ink">
            {check.message}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <a href="/einstellungen/api/assistent" className={buttonClass("primary")}>
              Zur Anleitung
            </a>
            {check.kind === "return" && (
              <a href={check.backUrl} rel="noreferrer" className={buttonClass("secondary")}>
                {`Zurück zu ${check.redirectHost}`}
              </a>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
