/**
 * Legt einen Lieferschein an (Phase 1, erweitert in Phase 3a um Quelle/Texte/Restmengen-
 * Positionen). Kein GoBD-Beleg, aber Nachweis des Leistungszeitpunkts (§ 14 Abs. 4 Nr. 6)
 * — daher Nummernkreis, Parteien-Snapshot (Phase 0-Muster) und ChangeLog-Eintrag. Status
 * bei Anlage CREATED (Nummer wird sofort vergeben, Restmengen werden hart geprueft) oder,
 * mit `draft: true` (Phase 17b), DRAFT: ohne Nummer, ohne Snapshots, ohne Layout-Freeze
 * und ohne Webhook; Nummer/Snapshots entstehen erst bei DRAFT -> CREATED
 * (src/domain/document/status.ts#setDeliveryNoteStatus).
 *
 * `createDeliveryNoteWithinTx` laeuft in einer vom Aufrufer uebergebenen Transaktion
 * (Muster: finalizeWithinTx) — genutzt von der Konvertierung (src/domain/document/convert.ts),
 * damit Erstellung, Relation und ChangeLog atomar bleiben (Lastenheft 50).
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { assignDocumentNumber } from "@/domain/numbering/ranges";
import { appendChangeLog } from "@/domain/audit";
import { logActivity } from "@/domain/activity/log";
import { emitEvent } from "@/domain/webhook/emit";
import { serializeDeliveryNote } from "@/api/serializers/delivery-note";
import { assertDocExists } from "@/domain/relations";
import { pickTextTemplate } from "@/domain/text-template/pick";
import { resolveDocLanguage } from "@/lib/i18n/doc";
import { loadDocumentSettings } from "@/domain/document/settings";
import { assertAllowedTaxRates, ratesOfLines } from "@/domain/settings/tax-rates";
import { freezeDocumentLayout } from "@/domain/document/freeze-layout";
import { DeliveryNoteError, DeliveryNoteValidationError, DeliveryNoteNotDraftError } from "@/domain/delivery-note/errors";
import { resolveDeliveryParties, buildDeliveryNoteSnapshots, assertCustomerMatchesSource, assertLineSourcesMatchHead } from "@/domain/delivery-note/parties";
import { assertSourceQuantitiesWithinTx } from "@/domain/delivery-note/quantities";
import { createDeliveryNoteSchema, type SnapshotSource } from "@/schemas";

export { DeliveryNoteError, DeliveryNoteValidationError, DeliveryNoteNotDraftError };

export async function createDeliveryNoteWithinTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  rawInput: unknown,
  // inheritedTaxRates (Phase 12c): Saetze eines Quellbelegs (Konvertierung zu Lieferschein)
  // — gelten als zusaetzlich erlaubt (GoBD, kein Bypass, siehe src/domain/settings/tax-rates.ts).
  opts: { actor?: string; now?: Date; inheritedTaxRates?: readonly number[] } = {},
) {
  const input = createDeliveryNoteSchema.parse(rawInput);
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? "system";

  // Vor jeder DB-Abfrage: Kopf- und Zeilenquellen muessen zusammenpassen (sonst Umgehung der Kundenpruefung).
  assertLineSourcesMatchHead(input, input.lines);

  const asDraft = input.draft === true;
  const { customer, contactPersonId, shippingAddressId } = await resolveDeliveryParties(tx, orgId, input.customerId, input);

  if (input.sourceType && input.sourceId) {
    try {
      await assertDocExists(tx, orgId, input.sourceType, input.sourceId);
    } catch {
      throw new DeliveryNoteError(`Quelldokument ${input.sourceId} nicht gefunden.`);
    }
    await assertCustomerMatchesSource(tx, orgId, input.sourceType, input.sourceId, input.customerId);
  }

  const docType = "DELIVERY_NOTE";
  let number: string | null = null;
  if (!asDraft) {
    // Harte Restmengenpruefung unter Zeilensperre (17b); Entwuerfe reservieren keine Menge.
    await assertSourceQuantitiesWithinTx(tx, orgId, input.lines);
    // B3 (Final-Review): ueber assignDocumentNumber() — siehe invoice/finalize.ts.
    number = await assignDocumentNumber(tx, orgId, docType, now);
  }

  // Belegsprache (Phase 16b): Eingabe > Kundensprache (Snapshot am Beleg).
  const language = input.language ?? resolveDocLanguage(customer.language);
  const headerText = input.headerText ?? (await pickTextTemplate(tx, orgId, docType, "HEAD", language));
  const footerText = input.footerText ?? (await pickTextTemplate(tx, orgId, docType, "FOOT", language));

  // dnShow*-Defaults + showDeliveryAddress (Phase 7, §33): fehlt ein Anzeige-Flag am
  // Aufruf, greift die Org-Einstellung statt eines hart codierten Werts.
  const docSettings = await loadDocumentSettings(orgId, tx);
  const showPrices = input.showPrices ?? docSettings.dnShowPrices;
  // showTax/showDescription kennen keine eigene Org-Einstellung (Brief nennt nur
  // dnShowPrices/dnShowArticleNumber/dnShowDeliveryAddress) — Defaults bleiben wie zuvor
  // im Zod-Schema (false/true).
  const showTax = input.showTax ?? false;
  const showArticleNumber = input.showArticleNumber ?? docSettings.dnShowArticleNumber;
  const showDescription = input.showDescription ?? true;
  const showDeliveryAddress = input.showDeliveryAddress ?? docSettings.dnShowDeliveryAddress;

  const snapshots = asDraft ? null : await buildDeliveryNoteSnapshots(tx, orgId, customer, contactPersonId, shippingAddressId);

  await assertAllowedTaxRates(tx, orgId, ratesOfLines(input.lines), { existing: opts.inheritedTaxRates });

  const source: SnapshotSource = "CREATE";
  // Phase 16g (R7): Anlage direkt als CREATED (Nummer vergeben) -> Layout und Druckoptionen einfrieren.
  // Entwurf: nichts einfrieren (erst bei DRAFT -> CREATED).
  const printOptionsJson = asDraft ? null : await freezeDocumentLayout(tx, orgId, { docType: "DELIVERY_NOTE", printOptionsJson: null });
  // Erst als Entwurf mit Positionen anlegen, dann ausgeben: Positionen eines ausgegebenen Lieferscheins sind in der Datenbank
  // gesperrt, auch fuer das Anlegen (src/lib/db-guards).
  const drafted = await tx.deliveryNote.create({
    data: {
      orgId,
      customerId: input.customerId,
      language,
      number,
      status: "DRAFT",
      printOptionsJson,
      issueDate: now, // Entwurf: Platzhalter, wird bei DRAFT -> CREATED neu gesetzt
      deliveryDate: input.deliveryDate,
      shippingDate: input.shippingDate,
      showPrices,
      showTax,
      showArticleNumber,
      showDescription,
      showDeliveryAddress,
      notes: input.notes,
      internalNotes: input.internalNotes,
      headerText,
      footerText,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      contactPersonId,
      shippingAddressId,
      sellerSnapshotJson: snapshots?.sellerSnapshotJson ?? null,
      buyerSnapshotJson: snapshots?.buyerSnapshotJson ?? null,
      contactSnapshotJson: snapshots?.contactSnapshotJson ?? null,
      snapshotSource: asDraft ? null : source,
      snapshotAt: asDraft ? null : now,
      lines: {
        create: input.lines.map((l, i) => ({
          position: i + 1,
          description: l.description,
          articleNumber: l.articleNumber,
          productId: l.productId,
          quantityMilli: l.quantityMilli,
          unit: l.unit,
          sourceType: l.sourceType,
          sourceId: l.sourceId,
          sourceLineId: l.sourceLineId,
          unitNetPriceCents: l.unitNetPriceCents,
          taxRate: l.taxRate,
        })),
      },
    },
    include: { lines: { orderBy: { position: "asc" } } },
  });
  const note = asDraft
    ? drafted
    : await tx.deliveryNote.update({ where: { id: drafted.id }, data: { status: "CREATED" }, include: { lines: { orderBy: { position: "asc" } } } });

  await appendChangeLog(tx, {
    orgId,
    entity: "DELIVERY_NOTE",
    entityId: note.id,
    action: "CREATE",
    actor,
    at: now,
    diff: { number, status: asDraft ? "DRAFT" : "CREATED", lines: note.lines.length, sourceType: input.sourceType ?? null, sourceId: input.sourceId ?? null },
  });
  await logActivity(tx, { orgId, entityType: "DELIVERY_NOTE", entityId: note.id, type: "CREATED", actor, at: now, data: asDraft ? { number, draft: true } : { number } });

  // Webhook-Outbox (Phase 10, Task 5): "delivery_note.created" — IN DERSELBEN Tx.
  // Entwurf: erst beim Erstellen (DRAFT -> CREATED).
  if (!asDraft) {
    await emitEvent(tx, {
      orgId,
      type: "delivery_note.created",
      objectName: "DeliveryNote",
      objectId: note.id,
      data: serializeDeliveryNote(note, new Set()),
      now,
    });
  }

  return note;
}

export async function createDeliveryNote(
  orgId: string,
  rawInput: unknown,
  opts: { actor?: string; now?: Date; inheritedTaxRates?: readonly number[] } = {},
) {
  return dbInternal.$transaction((tx) => createDeliveryNoteWithinTx(tx, orgId, rawInput, opts));
}
