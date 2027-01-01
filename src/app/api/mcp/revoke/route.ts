/** Ein KI-Assistent meldet sich selbst ab (RFC 7009). */
import { handleRevoke } from "@/mcp/http/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (req: Request): Promise<Response> => handleRevoke(req);
