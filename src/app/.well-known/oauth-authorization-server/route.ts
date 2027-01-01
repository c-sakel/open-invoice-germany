/** Anmeldung fuer KI-Assistenten, maschinenlesbar (RFC 8414). Ohne eingeschalteten Zugang 404. */
import { serverMetadata } from "@/mcp/http/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (): Promise<Response> => serverMetadata();
