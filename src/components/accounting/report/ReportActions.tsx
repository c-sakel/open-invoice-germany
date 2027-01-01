import { AllowedLink } from "@/components/auth/AllowedLink";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { buttonClass } from "@/components/ui/Button";
import type { ReportFileKind } from "@/domain/accounting/report/files/kinds";
import { PrintButton } from "./PrintButton";
import { REPORTS_BASE, reportFileHref, sendHref } from "./result-ui";

export interface ReportFileTarget {
  kind: ReportFileKind;
  year: number;
  period?: string;
  formYear?: number;
  account?: number;
  asOf?: string;
}

/** Knöpfe einer Auswertung, überall gleich: PDF, CSV, Drucken, An die Steuerberatung senden. */
export function ReportActions({ file, csvHref }: { file?: ReportFileTarget; csvHref?: string }) {
  const { kind, ...query } = file ?? { kind: undefined };
  const csv = csvHref ?? (kind === undefined ? undefined : reportFileHref(kind, "csv", query));
  return (
    <div className="flex flex-wrap gap-2 print:hidden">
      {kind === undefined ? null : <a href={reportFileHref(kind, "pdf", query)} target="_blank" rel="noopener" className={buttonClass("secondary", "sm")}>PDF öffnen</a>}
      {csv === undefined ? null : <a href={csv} className={buttonClass("secondary", "sm")}>CSV herunterladen</a>}
      <PrintButton />
      {file === undefined || kind === undefined || kind === "kontenblatt" ? null : (
        <IfAllowed href={`${REPORTS_BASE}/senden`}>
          <AllowedLink hide href={sendHref(kind, file.year, file.period)} className={buttonClass("tonal", "sm")}>An Steuerberatung senden</AllowedLink>
        </IfAllowed>
      )}
    </div>
  );
}
