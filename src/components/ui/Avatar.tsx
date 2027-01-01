const HUES = ["bg-pen/12 text-pen-strong", "bg-seal-tint/12 text-seal", "bg-teal/12 text-teal", "bg-vio/12 text-vio", "bg-ledger-tint/12 text-ledger"] as const;
const LEGAL_FORM = /^(gmbh|ug|ag|kg|ohg|gbr|e\.?\s?k\.?|e\.?\s?v\.?|co\.?|und|mbh|&|\+|se|eg|inc\.?|ltd\.?)$/i;

/** Zwei Buchstaben eines Namens, ohne Rechtsform und Zusaetze. */
export function initials(name: string): string {
  const words = name.split(/[\s,/()-]+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const own = words.filter((w) => !LEGAL_FORM.test(w));
  return (own.length > 0 ? own : words)
    .slice(0, 2)
    .map((w) => [...w.replace(/^[^\p{L}\p{N}]+/u, "")][0] ?? "")
    .join("")
    .toUpperCase();
}

function hue(name: string): string {
  let sum = 0;
  for (const c of name) sum += c.codePointAt(0) ?? 0;
  return HUES[sum % HUES.length]!;
}

/** Runder Platzhalter mit Anfangsbuchstaben; der Name selbst steht immer daneben. */
export function Avatar({ name, className = "size-9" }: { name: string; className?: string }) {
  return (
    <span aria-hidden="true" className={`inline-grid shrink-0 place-items-center rounded-full text-[0.8125rem] font-bold ${hue(name)} ${className}`}>
      {initials(name) || "?"}
    </span>
  );
}
