"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { parseRole } from "@/lib/auth/roles";
import { resolveBaseUrl } from "@/lib/http/base-url";
import { inviteMember, updateMember } from "@/domain/user-access/rights";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { requireConfirmation } from "@/domain/auth/confirm";
import { invitationPath, openInvitationRole, renewInvitation, revokeInvitation, sendInvitationMail, type CreatedInvitation } from "@/domain/auth/invitations";
import { ownerState, removeUser, setUserBlocked } from "@/domain/auth/users";
import { InvalidOperationError } from "@/domain/errors";
import { describeError } from "@/lib/safe-error";
import { inviteUserSchema, memberRightsSchema, userIdSchema, type InviteMemberInput, type UpdateMemberInput } from "@/schemas/user";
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

/** Wer Inhaber wird, darf alles, auch andere Inhaber entfernen: dafür reicht die offene Sitzung nicht. */
async function confirmOwner(actor: string, proof: unknown): Promise<void> {
  await requireConfirmation(actor, proof, { ip: clientIpFromHeaders(await headers()) ?? undefined });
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

export async function inviteUserAction(input: InviteMemberInput, sendMail: boolean, proof?: unknown): Promise<InvitationResult> {
  try {
    const org = await requireActionOrg("owner");
    const actor = await requireSessionActor("owner");
    // Erst die Eingabe pruefen: Ein Code gilt nur einmal und soll nicht an einem Tippfehler verloren gehen.
    const { role } = memberRightsSchema.parse(input);
    inviteUserSchema.pick({ email: true }).parse(input);
    if (role === "INHABER") await confirmOwner(actor, proof);
    const inv = await inviteMember(org.id, input, actor);
    return await invitationResult(org.id, inv, input.role, sendMail === true);
  } catch (e) {
    return actionError(e, "inviteUserAction", "Einladen fehlgeschlagen.");
  }
}

export async function renewInvitationAction(id: string, proof?: unknown): Promise<InvitationResult> {
  try {
    const org = await requireActionOrg("owner");
    const actor = await requireSessionActor("owner");
    const invitationId = userIdSchema.parse(id);
    if ((await openInvitationRole(org.id, invitationId)) === "INHABER") await confirmOwner(actor, proof);
    const inv = await renewInvitation(org.id, invitationId, actor);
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

export async function updateUserAction(id: string, input: UpdateMemberInput, proof?: unknown): Promise<ActionResult> {
  try {
    const org = await requireActionOrg("owner");
    const actor = await requireSessionActor("owner");
    const userId = userIdSchema.parse(id);
    if (memberRightsSchema.parse(input).role === "INHABER" && !(await ownerState(org.id, userId)).owner) await confirmOwner(actor, proof);
    await updateMember(org.id, userId, input, actor);
    revalidatePath(PATH, "layout");
    return { ok: true, message: "Gespeichert." };
  } catch (e) {
    return actionError(e, "updateUserAction", "Speichern fehlgeschlagen.");
  }
}

export async function setUserBlockedAction(id: string, blocked: boolean, proof?: unknown): Promise<ActionResult> {
  try {
    const org = await requireActionOrg("owner");
    const actor = await requireSessionActor("owner");
    const userId = userIdSchema.parse(id);
    if (blocked !== true) {
      const target = await ownerState(org.id, userId);
      if (target.owner && target.blocked) await confirmOwner(actor, proof);
    }
    await setUserBlocked(org.id, userId, blocked === true, actor);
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
