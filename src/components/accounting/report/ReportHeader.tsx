import { AllowedLink } from "@/components/auth/AllowedLink";
import { buttonClass } from "@/components/ui/Button";
import { ReportActions, type ReportFileTarget } from "./ReportActions";

export interface HeaderNotice {
  code: string;
  text: string;
}

interface Props {
  title: string;
  /** Fester Kopftext der Vorerfassung (aus `report/common.ts`). */
  disclaimer: string;
  /** Warnkopf bei unvollständigem Geschäftsjahr, sonst null. */
  partialWarning: string | null;
  /** Zeile unter dem Titel (Berichtsjahr, Formularjahr, Zeitraum). */
  meta: string;
  /** Kein Klärposten offen. */
  complete: boolean;
  notices: readonly HeaderNotice[];
  /** Fälligkeit u. ä. */
  children?: React.ReactNode;
  /** Eigener Link zum CSV-Export (nur Bildschirm); ohne Angabe der von `file`. */
  csvHref?: string;
  /** Auswertung als Datei: PDF, CSV und Versand an die Steuerberatung. */
  file?: ReportFileTarget;
}

/** Kopf jeder Auswertung: Vorerfassungshinweis, PARTIAL-Warnkopf, Zeitraum, Hinweise und Druck. */
export function ReportHeader({ title, disclaimer, partialWarning, meta, complete, notices, children, csvHref, file }: Props) {
  return (
    <header className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">{title}</h1>
        <ReportActions file={file} csvHref={csvHref} />
      </div>
      <p className="max-w-3xl text-sm font-medium text-ink-soft">{disclaimer}</p>
      {partialWarning !== null && (
        <p role="alert" className="max-w-3xl rounded-[var(--radius-card)] border border-stamp px-4 py-3 text-sm font-semibold text-stamp">
          {partialWarning}
        </p>
      )}
      <p className="text-sm text-ink-muted">{meta}</p>
      {!complete && (
        <p role="status" className="max-w-3xl rounded-[var(--radius-card)] bg-well px-4 py-2 text-sm text-stamp">
          Unvollständig: Es gibt offene Klärposten. Die Werte sind nicht zur Abgabe geeignet.
        </p>
      )}
      {children}
      <ReportNotices notices={notices} />
    </header>
  );
}

export function ReportNotices({ notices }: { notices: readonly HeaderNotice[] }) {
  if (notices.length === 0) return null;
  return (
    <ul className="max-w-3xl space-y-1 text-sm text-ink-soft">
      {notices.map((n, i) => (
        <li key={`${n.code}-${i}`} className="rounded bg-well px-3 py-1.5" data-notice={n.code}>
          {n.text}
        </li>
      ))}
    </ul>
  );
}

/** Auswahl des Berichtsjahrs und Formularjahrs (Links, keine Formularsendung). */
export function YearNav({ base, years, year, extra }: { base: string; years: readonly number[]; year: number; extra?: Record<string, string> }) {
  const qs = (y: number): string => new URLSearchParams({ ...(extra ?? {}), year: String(y) }).toString();
  return (
    <nav aria-label="Jahr" className="flex flex-wrap gap-2 print:hidden">
      {years.map((y) => (
        <AllowedLink hide key={y} href={`${base}?${qs(y)}`} aria-current={y === year ? "page" : undefined} className={buttonClass(y === year ? "primary" : "secondary", "sm")}>
          {y}
        </AllowedLink>
      ))}
    </nav>
  );
}

export function FormYearNav({ base, years, year, formYear, extra }: { base: string; years: readonly number[]; year: number; formYear: number; extra?: Record<string, string> }) {
  const qs = (fy: number): string => new URLSearchParams({ ...(extra ?? {}), year: String(year), formYear: String(fy) }).toString();
  return (
    <nav aria-label="Formularjahr" className="flex flex-wrap items-center gap-2 text-sm print:hidden">
      <span className="text-ink-muted">Formularjahr</span>
      {years.map((fy) => (
        <AllowedLink hide key={fy} href={`${base}?${qs(fy)}`} aria-current={fy === formYear ? "page" : undefined} className={buttonClass(fy === formYear ? "primary" : "secondary", "sm")}>
          {fy}
        </AllowedLink>
      ))}
    </nav>
  );
}
