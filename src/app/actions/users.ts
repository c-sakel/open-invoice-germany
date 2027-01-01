"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { parseRole } from "@/lib/auth/roles";
import { resolveBaseUrl } from "@/lib/http/base-url";
import { inviteMember, updateMember } from "@/domain/user-access/rights";
import { invitationPath, renewInvitation, revokeInvitation, sendInvitationMail, type CreatedInvitation } from "@/domain/auth/invitations";
import { removeUser, setUserBlocked } from "@/domain/auth/users";
import { InvalidOperationError } from "@/domain/errors";
import { describeError } from "@/lib/safe-error";
import { userIdSchema, type InviteMemberInput, type UpdateMemberInput } from "@/schemas/user";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";

const PATH = "/einstellungen/benutzer";

export interface InvitationResult extends ActionResult {
  /** Nur direkt nach dem Erstellen: gespeichert ist allein die Pruefsumme. */
  link?: string;
  email?: string;
  /** Mail gewuenscht, aber nicht verschickt: Grund in Alltagssprache. */
  mailError?: string;
}

async function invitationResult(orgId: string, inv: CreatedInvitation, role: string, sendMail: boolean): Promise<InvitationResult> {
  const link = `${resolveBaseUrl(await headers())}${invitationPath(inv.token)}`;
  revalidatePath(PATH);
  if (!sendMail) return { ok: true, link, email: inv.email };
  try {
    await sendInvitationMail(orgId, { email: inv.email, role: parseRole(role) ?? "STEUERBUERO", link });
    return { ok: true, link, email: inv.email, message: `E-Mail an ${inv.email} ist verschickt.` };
  } catch (e) {
    if (!(e instanceof InvalidOperationError)) console.error("Einladung: Versand fehlgeschlagen:", describeError(e));
    return { ok: true, link, email: inv.email, mailError: e instanceof InvalidOperationError ? e.message : "Die E-Mail ließ sich nicht verschicken. Schick den Link bitte selbst." };
  }
}

export async function inviteUserAction(input: InviteMemberInput, sendMail: boolean): Promise<InvitationResult> {
  try {
    const org = await requireActionOrg("owner");
    const inv = await inviteMember(org.id, input, await requireSessionActor("owner"));
    return await invitationResult(org.id, inv, input.role, sendMail === true);
  } catch (e) {
    return actionError(e, "inviteUserAction", "Einladen fehlgeschlagen.");
  }
}

export async function renewInvitationAction(id: string): Promise<InvitationResult> {
  try {
    const org = await requireActionOrg("owner");
    const inv = await renewInvitation(org.id, userIdSchema.parse(id), await requireSessionActor("owner"));
    return await invitationResult(org.id, inv, "", false);
  } catch (e) {
    return actionError(e, "renewInvitationAction", "Der neue Link ließ sich nicht erstellen.");
  }
}

export async function revokeInvitationAction(id: string): Promise<ActionResult> {
  try {
    const org = await requireActionOrg("owner");
    await revokeInvitation(org.id, userIdSchema.parse(id), await requireSessionActor("owner"));
    revalidatePath(PATH);
    return { ok: true, message: "Einladung zurückgezogen." };
  } catch (e) {
    return actionError(e, "revokeInvitationAction", "Zurückziehen fehlgeschlagen.");
  }
}

export async function updateUserAction(id: string, input: UpdateMemberInput): Promise<ActionResult> {
  try {
    const org = await requireActionOrg("owner");
    await updateMember(org.id, userIdSchema.parse(id), input, await requireSessionActor("owner"));
    revalidatePath(PATH, "layout");
    return { ok: true, message: "Gespeichert." };
  } catch (e) {
    return actionError(e, "updateUserAction", "Speichern fehlgeschlagen.");
  }
}

export async function setUserBlockedAction(id: string, blocked: boolean): Promise<ActionResult> {
  try {
    const org = await requireActionOrg("owner");
    await setUserBlocked(org.id, userIdSchema.parse(id), blocked === true, await requireSessionActor("owner"));
    revalidatePath(PATH);
    return { ok: true, message: blocked ? "Gesperrt. Alle Sitzungen sind beendet." : "Wieder freigegeben." };
  } catch (e) {
    return actionError(e, "setUserBlockedAction", "Das hat nicht geklappt.");
  }
}

export async function removeUserAction(id: string): Promise<ActionResult> {
  try {
    const org = await requireActionOrg("owner");
    await removeUser(org.id, userIdSchema.parse(id), await requireSessionActor("owner"));
    revalidatePath(PATH);
    return { ok: true, message: "Entfernt." };
  } catch (e) {
    return actionError(e, "removeUserAction", "Entfernen fehlgeschlagen.");
  }
}
