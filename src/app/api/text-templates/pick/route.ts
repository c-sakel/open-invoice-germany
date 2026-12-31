import { NextResponse } from "next/server";
import { z } from "zod";
import { textTemplatePickQuerySchema } from "@/schemas";
import { pickTextTemplate } from "@/domain/text-template/pick";
import { dbInternal } from "@/lib/db";
import { getActiveOrg } from "@/lib/org";
import { describeError } from "@/lib/safe-error";
import { validationResponse } from "@/lib/http/validation-response";

export const runtime = "nodejs";

export async function GET(req: Request) {
  try {
    const org = await getActiveOrg();
    const { searchParams } = new URL(req.url);
    const query = textTemplatePickQuerySchema.parse({
      docType: searchParams.get("docType") ?? "",
      position: searchParams.get("position") ?? "",
      language: searchParams.get("language") ?? undefined,
    });
    const body = await pickTextTemplate(dbInternal, org.id, query.docType, query.position, query.language);
    return NextResponse.json({ body });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return validationResponse(e);
    }
    console.error("GET /api/text-templates/pick:", describeError(e));
    return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
  }
}
