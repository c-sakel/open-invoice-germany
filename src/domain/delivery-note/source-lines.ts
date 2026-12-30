/**
 * Bezug der Lieferscheinpositionen auf Positionen eines Angebots oder einer Rechnung (`DeliveryNoteLine.sourceLineId`,
 * kein Fremdschluessel). Beim Speichern eines Entwurfs werden dessen Positionen neu angelegt; in aelteren Bestaenden
 * zeigt der Bezug deshalb manchmal auf eine Position, die es nicht mehr gibt. Ein solcher verwaister Bezug wird hier
 * ueber Bezeichnung oder Artikelnummer wieder zugeordnet, sonst gaelte die Leistung als nicht geliefert und liesse
 * sich ueber beide Wege berechnen. Passt keine Position, wurde sie aus dem Beleg entfernt.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { chunkIds } from "@/lib/id-filter";

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

export type NoteSourceType = "QUOTE" | "INVOICE";

/** Position des Quellbelegs; `docId` ist das Angebot bzw. die Rechnung. */
export interface NoteSourceLine {
  id: string;
  docId: string;
  lineType?: string;
  description: string;
  articleNumber: string | null;
  unit: string;
  unitNetPriceCents: number;
}

const noteLineSelect = {
  id: true,
  deliveryNoteId: true,
  sourceType: true,
  sourceId: true,
  sourceLineId: true,
  description: true,
  articleNumber: true,
  unit: true,
  quantityMilli: true,
  unitNetPriceCents: true,
  taxRate: true,
  deliveryNote: { select: { status: true, sourceType: true, sourceId: true } },
} satisfies Prisma.DeliveryNoteLineSelect;
type NoteLineRow = Prisma.DeliveryNoteLineGetPayload<{ select: typeof noteLineSelect }>;

/** Lieferscheinposition mit gueltigem Bezug: `sourceLineId` ist eine der uebergebenen Positionen. */
export type SourcedNoteLine = NoteLineRow & { sourceLineId: string; wasOrphaned: boolean };

/** Beleg, zu dem eine Lieferscheinposition gehoert: eigene Angabe, sonst die des Kopfes. */
export function noteLineSource(l: { sourceType: string | null; sourceId: string | null }, head: { sourceType: string | null; sourceId: string | null }) {
  return l.sourceId ? { type: l.sourceType, id: l.sourceId } : { type: head.sourceType, id: head.sourceId };
}

const same = (a: string | null, b: string | null): boolean => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/** Von genau zu grob. Preis oder Menge allein genuegen nie: das waere bei zwei Stundenpositionen geraten. */
const RULES: ((note: NoteLineRow, line: NoteSourceLine) => boolean)[] = [
  (n, l) => same(n.description, l.description) && same(n.articleNumber, l.articleNumber) && n.unit === l.unit && n.unitNetPriceCents === l.unitNetPriceCents,
  (n, l) => same(n.description, l.description) && same(n.articleNumber, l.articleNumber),
  (n, l) => same(n.description, l.description),
  (n, l) => !!n.articleNumber?.trim() && same(n.articleNumber, l.articleNumber),
];

/** Lieferscheinpositionen (jeden Status) zu diesen Positionen; verwaiste Bezuege sind schon wieder zugeordnet. */
export async function noteLinesOfSource(db: Db, orgId: string, type: NoteSourceType, sourceLines: readonly NoteSourceLine[]): Promise<SourcedNoteLine[]> {
  const lines = sourceLines.filter((l) => (l.lineType ?? "ITEM") === "ITEM");
  const lineIds = new Set(lines.map((l) => l.id));
  const byDoc = new Map<string, NoteSourceLine[]>();
  for (const l of lines) byDoc.set(l.docId, [...(byDoc.get(l.docId) ?? []), l]);

  const rows = new Map<string, NoteLineRow>();
  const collect = async (ids: Iterable<string>, where: (chunk: string[]) => Prisma.DeliveryNoteLineWhereInput): Promise<void> => {
    for (const chunk of chunkIds([...ids])) {
      const found = await db.deliveryNoteLine.findMany({ where: { AND: [{ sourceLineId: { not: null }, deliveryNote: { orgId } }, where(chunk)] }, select: noteLineSelect });
      for (const l of found) rows.set(l.id, l);
    }
  };
  await collect(lineIds, (c) => ({ sourceLineId: { in: c } }));
  await collect(byDoc.keys(), (c) => ({ sourceType: type, sourceId: { in: c } }));
  await collect(byDoc.keys(), (c) => ({ sourceId: null, deliveryNote: { sourceType: type, sourceId: { in: c } } }));

  const result = [...rows.values()].flatMap((l) => (lineIds.has(l.sourceLineId as string) ? [{ ...l, sourceLineId: l.sourceLineId as string, wasOrphaned: false }] : []));
  const loose = [...rows.values()].filter((l) => !lineIds.has(l.sourceLineId as string));
  if (loose.length === 0) return result;

  // Zeigt der Bezug auf eine vorhandene Position eines anderen Belegs, ist er nicht verwaist.
  const existing = new Set<string>();
  for (const chunk of chunkIds(loose.map((l) => l.sourceLineId as string))) {
    const where = { id: { in: chunk } };
    const found = type === "QUOTE" ? await db.quoteLine.findMany({ where, select: { id: true } }) : await db.invoiceLine.findMany({ where, select: { id: true } });
    for (const l of found) existing.add(l.id);
  }
  // Je Lieferschein wird eine Quellposition zuerst nur einmal vergeben, erst danach mehrfach.
  const taken = new Set(result.map((l) => `${l.deliveryNoteId}:${l.sourceLineId}`));
  const open = new Set(loose.filter((l) => !existing.has(l.sourceLineId as string)));
  for (const onlyFree of [true, false]) {
    for (const matches of RULES) {
      for (const note of open) {
        const candidates = byDoc.get(noteLineSource(note, note.deliveryNote).id ?? "") ?? [];
        const hit = candidates.find((l) => matches(note, l) && !(onlyFree && taken.has(`${note.deliveryNoteId}:${l.id}`)));
        if (!hit) continue;
        open.delete(note);
        taken.add(`${note.deliveryNoteId}:${hit.id}`);
        result.push({ ...note, sourceLineId: hit.id, wasOrphaned: true });
      }
    }
  }
  return result;
}

/**
 * Setzt verwaiste Bezuege beim Speichern des Quellbelegs auf die zugeordnete Position (nur der technische Verweis, kein
 * Inhalt des Lieferscheins). `keptIds` sind die Positionen, die nach dem Speichern noch bestehen; vor dem Speichern laden.
 */
export async function reattachNoteLines(tx: Tx, noteLines: readonly SourcedNoteLine[], keptIds: ReadonlySet<string>): Promise<void> {
  for (const l of noteLines) {
    if (l.wasOrphaned && keptIds.has(l.sourceLineId)) await tx.deliveryNoteLine.update({ where: { id: l.id }, data: { sourceLineId: l.sourceLineId } });
  }
}
