"use client";

/**
 * Anhaenge-Block (Phase 11c, Task 4; Phase 13b, Task 6; Fix-Welle 1, M1): `AttachmentPanel`
 * (bestehend) rendert bei Neuanlage IMMER, ausser fuer DELIVERY_NOTE. Waehlt der Nutzer bei
 * INVOICE/DOCUMENT dort die erste Datei, speichert `AttachmentPanel` (ueber `ensureDocId`)
 * den Entwurf zuerst ueber den bestehenden Entwurfs-Erzeugungspfad (`DocumentEditor.save`,
 * `status: "DRAFT"`) und laedt danach ueber die bestehende Route `POST /api/attachments`
 * hoch — kein neuer Schreibpfad, kein schwebender Datensatz. Der bisherige Hinweistext
 * ("...nach dem Speichern...") lebt nur noch als Fehlermeldung weiter, wenn das Speichern
 * (Validierung) scheitert.
 *
 * Phase 17b: Lieferscheine haben einen Entwurfspfad (`POST /api/delivery-notes` mit
 * `draft: true`, keine Nummer, keine Mengenreservierung). `ensureDocId` speichert daher
 * auch hier nur einen Entwurf, ein Upload vor dem Erstellen legt keinen nummerierten
 * Beleg an.
 *
 * `AttachmentPanel.docType` kennt keine eigene DOCUMENT-Unterscheidung nach Art
 * (Angebot/Auftragsbestaetigung/Proforma) — alle drei haengen wie heute
 * (`src/app/dokumente/[id]/page.tsx`) unter `"QUOTE"`.
 */
import type { EditorMode } from "@/lib/editor/constants";
import type { DraftState } from "@/lib/editor/draft";
import { AttachmentPanel, type AttachmentItem } from "@/components/AttachmentPanel";
import { EditorSection } from "./EditorSection";

const DOC_TYPE: Record<EditorMode, "QUOTE" | "INVOICE" | "DELIVERY_NOTE"> = {
  INVOICE: "INVOICE",
  DOCUMENT: "QUOTE",
  DELIVERY_NOTE: "DELIVERY_NOTE",
};

export function AttachmentsBlock({
  mode,
  draft,
  docId,
  attachments = [],
  onEnsureDocId,
  onCountChange,
}: {
  mode: EditorMode;
  draft: DraftState;
  docId?: string;
  attachments?: AttachmentItem[];
  /** Neuanlage: speichert den Entwurf ueber den bestehenden Weg und liefert die neue
   *  Id (oder `null` bei fehlgeschlagener Validierung) — siehe `DocumentEditor.save`. */
  onEnsureDocId?: () => Promise<string | null>;
  onCountChange?: (count: number) => void;
}) {
  return (
    <EditorSection id="attachments" draft={draft}>
      <AttachmentPanel docType={DOC_TYPE[mode]} title="Dateien" docId={docId ?? ""} initial={attachments} ensureDocId={onEnsureDocId} onCountChange={onCountChange} />
    </EditorSection>
  );
}
