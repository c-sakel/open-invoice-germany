/** Wo sich ein KI-Assistent fuer /api/mcp anmeldet (RFC 9728). Ohne eingeschalteten Zugang 404. */
import { resourceMetadata } from "@/mcp/http/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (): Promise<Response> => resourceMetadata();
