/** Dieselben Angaben unter dem Pfad der Adresse, wie es die meisten Programme zuerst versuchen. */
import { resourceMetadata } from "@/mcp/http/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (): Promise<Response> => resourceMetadata();
