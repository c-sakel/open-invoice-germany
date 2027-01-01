/** Zugang fuer KI-Assistenten (Model Context Protocol, Streamable HTTP). Anmeldung und Rechte: src/mcp/http/endpoint.ts. */
import { handleMcpPost } from "@/mcp/http/endpoint";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (req: Request): Promise<Response> => handleMcpPost(req);
