"use server";

/**
 * Server Actions fuer Tags (Phase 13d, Task 4) — direkt aus Client-Komponenten aufgerufen
 * (Muster src/app/actions/masterdata.ts#createCustomerInline), nicht ueber `<form action>`:
 * TagManager/TagPicker rufen sie als normale async Funktionen auf und werten das
 * Rueckgabeobjekt aus. Zod-Validierung laeuft bereits INNERHALB der Domain-Funktionen
 * (tagInputSchema/tagAssignSchema, src/domain/tag/{manage,assign}.ts) — hier nur die
 * Org-Aufloesung (Session) und die Uebersetzung der Domain-Fehlerklassen in
 * anwenderverstaendliche Meldungen, kein Bypass-Pfad.
 */
import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { saveTag, deleteTag, TagNotFoundError, TagNameConflictError } from "@/domain/tag/manage";
import { tagDocument, untagDocument } from "@/domain/tag/assign";
import { NotFoundError } from "@/domain/errors";
import { RelationError } from "@/domain/relations";
import type { TagColor, TagDocType } from "@/schemas/tag";
import { actionError } from "./action-error";

export interface TagActionResult {
  ok: boolean;
  error?: string;
}

export interface DeleteTagActionResult extends TagActionResult {
  removedAssignments?: number;
}

/** Legt einen Tag an (`id: null`) oder aendert Name/Farbe. */
export async function saveTagAction(input: { id: string | null; name: string; color?: TagColor }): Promise<TagActionResult> {
  try {
    const org = await requireActionOrg();
    await saveTag(org.id, input.id, { name: input.name, color: input.color });
  } catch (e) {
    if (e instanceof TagNotFoundError) return { ok: false, error: "Tag nicht gefunden." };
    if (e instanceof TagNameConflictError) return { ok: false, error: e.message };
    return actionError(e, "saveTagAction", "Speichern fehlgeschlagen.");
  }
  revalidatePath("/einstellungen/tags");
  return { ok: true };
}

/** Loescht einen Tag; die Rueckgabe nennt die Anzahl der dabei entfernten Zuordnungen
 *  (Bestaetigungshinweis in TagManager). */
export async function deleteTagAction(input: { id: string }): Promise<DeleteTagActionResult> {
  try {
    const org = await requireActionOrg();
    const { removedAssignments } = await deleteTag(org.id, input.id, await requireSessionActor());
    revalidatePath("/einstellungen/tags");
    return { ok: true, removedAssignments };
  } catch (e) {
    if (e instanceof TagNotFoundError) return { ok: false, error: "Tag nicht gefunden." };
    return actionError(e, "deleteTagAction", "Löschen fehlgeschlagen.");
  }
}

/** Ordnet einen Tag einem Beleg zu (auch an festgeschriebenen Belegen erlaubt, siehe
 *  src/domain/tag/assign.ts). Revalidiert die jeweilige Belegdetailseite, damit die
 *  Tag-Chips ohne manuellen Reload aktuell sind. */
export async function tagDocumentAction(input: { docType: TagDocType; docId: string; tagId: string }): Promise<TagActionResult> {
  try {
    const actor = await requireSessionActor();
    const org = await requireActionOrg();
    await tagDocument(org.id, input.tagId, { docType: input.docType, docId: input.docId }, actor);
  } catch (e) {
    if (e instanceof NotFoundError) return { ok: false, error: "Tag nicht gefunden." };
    if (e instanceof RelationError) return { ok: false, error: "Beleg nicht gefunden." };
    return actionError(e, "tagDocumentAction", "Tag konnte nicht gesetzt werden.");
  }
  revalidatePath(docPath(input.docType, input.docId));
  return { ok: true };
}

/** Entfernt die Zuordnung eines Tags von einem Beleg. */
export async function untagDocumentAction(input: { docType: TagDocType; docId: string; tagId: string }): Promise<TagActionResult> {
  try {
    const actor = await requireSessionActor();
    const org = await requireActionOrg();
    await untagDocument(org.id, input.tagId, { docType: input.docType, docId: input.docId }, actor);
  } catch (e) {
    if (e instanceof NotFoundError) return { ok: false, error: "Tag nicht gefunden." };
    return actionError(e, "untagDocumentAction", "Tag konnte nicht entfernt werden.");
  }
  revalidatePath(docPath(input.docType, input.docId));
  return { ok: true };
}

function docPath(docType: TagDocType, docId: string): string {
  if (docType === "INVOICE") return `/rechnungen/${docId}`;
  if (docType === "QUOTE") return `/dokumente/${docId}`;
  return `/lieferscheine/${docId}`;
}
