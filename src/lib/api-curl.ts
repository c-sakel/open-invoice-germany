/** curl-Befehl zum Kopieren. Alles steht in einfachen Anfuehrungszeichen, damit die Shell nichts davon auswertet. */
const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

export function curlCommand({ method, url, body }: { method: string; url: string; body?: string | null }): string {
  const parts = [method === "GET" ? "curl" : `curl -X ${method}`, quote(url), `-H "Authorization: Bearer $OIG_KEY"`];
  if (body) parts.push(`-H 'Content-Type: application/json'`, `-d ${quote(body)}`);
  return parts.join(" \\\n  ");
}

/** `{id}` durch Werte ersetzen; leere Werte bleiben als Platzhalter stehen. Werte werden kodiert, koennen den Pfad also nicht verlassen. */
export function fillPath(path: string, values: Readonly<Record<string, string>>): string {
  return path.replace(/\{([^}]+)\}/g, (all, name: string) => (values[name]?.trim() ? encodeURIComponent(values[name].trim()) : all));
}
