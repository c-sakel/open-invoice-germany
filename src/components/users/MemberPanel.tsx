"use client";

/** Eine Person: Rechte aendern, sperren, entfernen. */
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { removeUserAction, setUserBlockedAction, updateUserAction } from "@/app/actions/users";
import { useConfirmed } from "@/components/auth/use-confirmed";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useAction } from "@/components/ui/use-action";
import { RightsFields, type Rights } from "./RightsFields";

export function MemberPanel({ id, email, own, blocked, initial, today }: { id: string; email: string; own: boolean; blocked: boolean; initial: Rights; today: string }) {
  const router = useRouter();
  const { run, pending, note } = useAction();
  const { confirmed, confirmDialog } = useConfirmed();
  const [rights, setRights] = useState(initial);
  const dialog = useRef<ConfirmDialogHandle>(null);
  return (
    <div className="space-y-5">
      <ActionNote note={note} />
      <Card title="Rechte">
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => confirmed((proof) => updateUserAction(id, rights, proof)));
          }}
        >
          {own && <p className="text-sm text-ink-muted">Das ist dein eigenes Konto. Du bist Inhaber und darfst alles. Das kann nur ein anderer Inhaber ändern.</p>}
          <RightsFields name={id} value={rights} onChange={setRights} today={today} own={own} />
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? "Speichern…" : "Speichern"}
            </Button>
            {!own && <p className="text-sm text-ink-muted">Gilt sofort. Nach einem Wechsel der Vorlage meldet sich die Person neu an.</p>}
          </div>
        </form>
      </Card>

      {!own && (
        <Card title="Zugang">
          <p className="text-sm text-ink-soft">
            {blocked ? "Das Konto ist gesperrt. Die Person kann sich nicht anmelden." : "Sperren beendet sofort alle Sitzungen. Du kannst das jederzeit zurücknehmen."}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="secondary" disabled={pending} onClick={() => run(() => confirmed((proof) => setUserBlockedAction(id, !blocked, proof)))}>
              {blocked ? "Wieder freigeben" : "Sperren"}
            </Button>
            <Button variant="danger-quiet" disabled={pending} onClick={() => dialog.current?.open()}>
              Entfernen
            </Button>
          </div>
        </Card>
      )}

      {confirmDialog}
      <ConfirmDialog
        ref={dialog}
        title="Benutzer entfernen?"
        message={`${email} kann sich danach nicht mehr anmelden. Rechnungen, Belege und Buchungen dieser Person bleiben erhalten.`}
        confirmLabel="Entfernen"
        tone="danger"
        onConfirm={() =>
          run(
            () => removeUserAction(id),
            (res) => {
              if (res.ok) router.push("/einstellungen/benutzer");
            },
          )
        }
      />
    </div>
  );
}
