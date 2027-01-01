import { NextResponse } from "next/server";
import { getActiveOrg } from "@/lib/org";
import { attachmentScope } from "@/lib/auth/entity-areas";
import { FORBIDDEN_MESSAGE } from "@/lib/auth/messages";
import { AccessDeniedError, AuthRequiredError, authRequiredResponse, requireEditScope, requireSessionActor } from "@/lib/auth/require-session";
import { getAccessViewer, pageRights } from "@/lib/auth/viewer-access";
import { dbInternal } from "@/lib/db";
import { maySeeRemovedAttachments, removeAttachment, type AttachmentDocType } from "@/domain/attachment/manage";
import { readFile } from "@/lib/attachments/storage";
import { NotFoundError } from "@/domain/errors";
import { contentDispositionAttachment } from "@/lib/http/content-disposition";
import { describeError } from "@/lib/safe-error";

export const runtime = "nodejs";

/** Beleganhang herunterladen — org-geprueft, Content-Disposition: attachment, no-store. Entfernte nur fuer den Inhaber. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const org = await getActiveOrg();
    const row = await dbInternal.documentAttachment.findFirst({ where: { id, orgId: org.id } });
    if (!row) return NextResponse.json({ error: "Anhang nicht gefunden." }, { status: 404 });
    if (row.removedAt !== null && !maySeeRemovedAttachments((await getAccessViewer())?.role)) return NextResponse.json({ error: "Anhang nicht gefunden." }, { status: 404 });
    if (!(await pageRights()).read(...attachmentScope(row.docType as AttachmentDocType))) return NextResponse.json({ error: FORBIDDEN_MESSAGE }, { status: 403 });

    const buffer = await readFile(row.storagePath);
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "content-type": row.mime,
        "content-disposition": contentDispositionAttachment(row.filename),
        "content-length": String(row.sizeBytes),
        "cache-control": "no-store",
        // W1: verhindert, dass der Browser den vom Client gemeldeten MIME-Typ ignoriert
        // und den Anhang anhand des Inhalts als etwas anderes (z. B. HTML) interpretiert.
        "x-content-type-options": "nosniff",
      },
    });
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    console.error("GET /api/attachments/[id]:", describeError(e));
    return NextResponse.json({ error: "Anhang konnte nicht gelesen werden." }, { status: 500 });
  }
}

/** Beleganhang entfernen: an einem Entwurf geloescht, an einem festgeschriebenen Beleg ausgeblendet und aufbewahrt. */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const org = await getActiveOrg();
    const actor = await requireSessionActor();
    const row = await dbInternal.documentAttachment.findFirst({ where: { id, orgId: org.id } });
    if (!row) return NextResponse.json({ error: "Anhang nicht gefunden." }, { status: 404 });
    await requireEditScope(...attachmentScope(row.docType as AttachmentDocType));

    const { kept } = await removeAttachment(org.id, row.docType as AttachmentDocType, row.docId, id, actor);
    return NextResponse.json({ ok: true, kept });
  } catch (e) {
    if (e instanceof AccessDeniedError) return NextResponse.json({ error: e.message }, { status: 403 });
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    if (e instanceof NotFoundError) {
      return NextResponse.json({ error: e.message }, { status: 404 });
    }
    console.error("DELETE /api/attachments/[id]:", describeError(e));
    return NextResponse.json({ error: "Anhang konnte nicht gelöscht werden." }, { status: 500 });
  }
}
