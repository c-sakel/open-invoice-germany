const TONE: Record<string, string> = { GET: "bg-ledger-tint/12 text-ledger", DELETE: "bg-stamp-tint/12 text-stamp" };

/** GET, POST ... als kleines Schild; lesende gruen, loeschende rot, der Rest neutral. */
export function MethodTag({ method }: { method: string }) {
  return <span className={`inline-block w-14 shrink-0 rounded px-1 py-0.5 text-center font-mono text-[0.6875rem] font-semibold ${TONE[method] ?? "bg-pen-wash text-pen"}`}>{method}</span>;
}
