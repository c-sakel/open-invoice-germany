import type { ReactNode } from "react";

export type KpiTone = "default" | "stamp" | "seal" | "ledger";

const TONE: Record<KpiTone, string> = {
  default: "text-ink",
  stamp: "text-stamp",
  seal: "text-seal",
  ledger: "text-ledger",
};

interface KpiProps {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: KpiTone;
  size?: "default" | "hero";
  children?: ReactNode;
}

/** Kennzahl: Beschriftung klein, Wert gross (22 px, Hero 40 px) mit tabellarischen Ziffern. */
export function Kpi({ label, value, hint, tone = "default", size = "default", children }: KpiProps) {
  const valueSize = size === "hero" ? "text-[2.75rem] leading-[1.1] tracking-tight" : "text-2xl leading-tight tracking-tight";
  return (
    <div>
      <div className="text-sm text-ink-muted">{label}</div>
      <div className={`tabular font-bold ${valueSize} ${TONE[tone]}`}>{value}</div>
      {hint && <div className="mt-0.5 text-sm text-ink-muted">{hint}</div>}
      {children}
    </div>
  );
}
