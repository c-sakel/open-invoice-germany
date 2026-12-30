/**
 * Vorlagenverwaltung (Lastenheft 17): Anlegen/Aktualisieren einer E-Mail-Vorlage.
 * `docType` ist nach dem Anlegen unveraendlich — bei einer Aktualisierung wird der
 * Wert serverseitig aus dem bestehenden Datensatz uebernommen, unabhaengig davon, was
 * der Aufrufer (Formular/API) mitschickt. Der clientseitige Schreibschutz im Formular
 * ist nur UX; diese Funktion ist die eigentliche Durchsetzung.
 */
import { dbInternal } from "@/lib/db";
import { emailTemplateInputSchema } from "@/schemas/email";
import { parsePatch } from "@/schemas/partial-input";
import { Prisma, type EmailTemplate } from "@/generated/prisma/client";

export class TemplateNotFoundError extends Error {}
/** Systemvorlage ist die einzige Standardvorlage ihres Dokumenttyps — Loeschen wuerde
 *  den Dokumenttyp ohne jede Vorlage zurueckwerfen (ensureOrgEmailTemplates legt sie
 *  beim naechsten Aufruf zwar neu an, aber erst nach einem Zwischenzustand ohne Vorlage). */
export class SystemTemplateProtectedError extends Error {}
/** orgId/docType/language/name ist eindeutig (G6) — derselbe Name in einer anderen Sprache
 *  ist kein Konflikt; statt des rohen Prisma-P2002-Fehlertexts eine
 *  fuer Anwender verstaendliche Meldung. */
export class TemplateNameConflictError extends Error {}

/** Legt eine Vorlage an oder aktualisiert sie (mit `id`: Teil-Update, weggelassen = unveraendert,
 *  null leert). Wird `isDefault` gesetzt, werden alle anderen Vorlagen desselben Dokumenttyps
 *  in derselben Transaktion auf `false` gesetzt. */
export async function saveEmailTemplate(orgId: string, rawInput: unknown): Promise<EmailTemplate> {
  const id = (rawInput as { id?: string } | null)?.id;
  try {
    return await dbInternal.$transaction(async (tx) => {
      const existing = id ? await tx.emailTemplate.findFirst({ where: { id, orgId } }) : null;
      if (id && !existing) throw new TemplateNotFoundError("Vorlage nicht gefunden.");
      const input = parsePatch(emailTemplateInputSchema, existing, rawInput);
      // docType/language sind unveraenderlich: der bestehende Wert gewinnt.
      const docType = existing?.docType ?? input.docType;
      const language = existing?.language ?? input.language ?? "de";

      if (input.isDefault) {
        await tx.emailTemplate.updateMany({ where: { orgId, docType, language }, data: { isDefault: false } });
      }
      const data = { name: input.name, subject: input.subject, body: input.body, signature: input.signature, isDefault: input.isDefault };
      return existing
        ? tx.emailTemplate.update({ where: { id: existing.id }, data })
        : tx.emailTemplate.create({ data: { orgId, docType, language, ...data } });
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      throw new TemplateNameConflictError("Es gibt bereits eine Vorlage dieses Namens für diesen Dokumenttyp.");
    }
    throw e;
  }
}

/** Setzt eine Vorlage als Standard ihres Dokumenttyps in ihrer Sprache; der Standard anderer Sprachen bleibt. */
export async function setDefaultEmailTemplate(orgId: string, id: string): Promise<void> {
  await dbInternal.$transaction(async (tx) => {
    const tpl = await tx.emailTemplate.findFirst({ where: { id, orgId } });
    if (!tpl) throw new TemplateNotFoundError("Vorlage nicht gefunden.");
    await tx.emailTemplate.updateMany({ where: { orgId, docType: tpl.docType, language: tpl.language }, data: { isDefault: false } });
    await tx.emailTemplate.update({ where: { id: tpl.id }, data: { isDefault: true } });
  });
}

/**
 * Loescht eine Vorlage (Lastenheft 17). Eine Systemvorlage darf nur geloescht werden,
 * wenn fuer denselben Dokumenttyp bereits eine ANDERE Vorlage als Standard markiert ist.
 * War die geloeschte Vorlage selbst Standard, wird in DERSELBEN Transaktion eine
 * verbleibende Vorlage desselben Dokumenttyps zum neuen Standard gemacht — bevorzugt die
 * Systemvorlage, sonst die aelteste (W1). Ohne verbleibende Vorlage bleibt der Dokumenttyp
 * ohne Default; `ensureOrgEmailTemplates` heilt das beim naechsten Aufruf.
 */
export async function deleteEmailTemplate(orgId: string, id: string): Promise<void> {
  await dbInternal.$transaction(async (tx) => {
    const tpl = await tx.emailTemplate.findFirst({ where: { id, orgId } });
    if (!tpl) throw new TemplateNotFoundError("Vorlage nicht gefunden.");

    if (tpl.isSystem) {
      const otherDefault = await tx.emailTemplate.count({
        where: { orgId, docType: tpl.docType, language: tpl.language, isDefault: true, id: { not: tpl.id } },
      });
      if (otherDefault === 0) {
        throw new SystemTemplateProtectedError(
          "Systemvorlage kann nicht gelöscht werden: keine andere Standardvorlage für diesen Dokumenttyp vorhanden.",
        );
      }
    }

    await tx.emailTemplate.delete({ where: { id: tpl.id } });

    if (tpl.isDefault) {
      const successor = await tx.emailTemplate.findFirst({
        where: { orgId, docType: tpl.docType, language: tpl.language },
        orderBy: [{ isSystem: "desc" }, { createdAt: "asc" }],
      });
      if (successor) {
        await tx.emailTemplate.update({ where: { id: successor.id }, data: { isDefault: true } });
      }
    }
  });
}
