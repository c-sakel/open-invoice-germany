import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveOrg } from "@/lib/org";
import { prefillEmail } from "@/domain/email/compose";
import { PortalError } from "@/domain/portal/errors";
import { DunningError } from "@/domain/dunning/create";
import { assertDunningSendable } from "@/domain/dunning/sendable";
import { DocumentNotFoundError } from "@/domain/email/context";
import { MailNotConfiguredError } from "@/domain/email/settings";
import { EmailDocType } from "@/schemas/email";
import { describeError } from "@/lib/safe-error";

export const runtime = "nodejs";

const byDoc = z.object({
  docType: EmailDocType,
  docId: z.string().min(1),
  templateId: z.string().optional(),
});
const byLog = z.object({
  logId: z.string().min(1),
});

export async function GET(req: Request) {
  const url = new URL(req.url);
  const query = Object.fromEntries(url.searchParams.entries());

  const parsedByLog = byLog.safeParse(query);
  const parsedByDoc = byDoc.safeParse(query);
  if (!parsedByLog.success && !parsedByDoc.success) {
    return NextResponse.json({ error: "Ungueltige Parameter: docType/docId oder logId erforderlich" }, { status: 400 });
  }

  try {
    const org = await getActiveOrg();
    const source = parsedByLog.success ? { logId: parsedByLog.data.logId } : parsedByDoc.data!;
    const result = await prefillEmail(org.id, source);
    // Schon beim Oeffnen melden, dass die Mahnung nicht mehr raus darf (der Versand sperrt es ebenfalls).
    if (result.docType === "DUNNING") await assertDunningSendable(org.id, result.docId);
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof DocumentNotFoundError) {
      return NextResponse.json({ error: e.message }, { status: 404 });
    }
    if (e instanceof DunningError) {
      return NextResponse.json({ error: e.message }, { status: 409 });
    }
    if (e instanceof PortalError) {
      return NextResponse.json({ error: e.message, code: e.code }, { status: 409 });
    }
    if (e instanceof MailNotConfiguredError) {
      return NextResponse.json({ error: "MAIL_NOT_CONFIGURED" }, { status: 409 });
    }
    console.error("GET /api/emails/prefill:", describeError(e));
    return NextResponse.json({ error: "Vorbelegung fehlgeschlagen." }, { status: 500 });
  }
}
