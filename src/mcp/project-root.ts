/**
 * Projektverzeichnis des lokalen MCP-Servers (stdio), nur fuer Werkzeuge, die Dateien nach `exports/` schreiben. Gesetzt wird es
 * in bootstrap.ts. In der Web-Anwendung bleibt es leer: dort gibt es diese Werkzeuge nicht (src/mcp/http/catalog.ts).
 */
let root: string | null = null;

export function setProjectRoot(dir: string): void {
  root = dir;
}

export function projectRoot(): string {
  if (root === null) throw new Error("Das Projektverzeichnis ist nur im lokalen MCP-Server bekannt.");
  return root;
}
