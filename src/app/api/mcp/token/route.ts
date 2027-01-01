/** Token fuer einen verbundenen KI-Assistenten (OAuth 2.1): Code einloesen, Token erneuern. */
import { handleToken } from "@/mcp/http/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (req: Request): Promise<Response> => handleToken(req);
