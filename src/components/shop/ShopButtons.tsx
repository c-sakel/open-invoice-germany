"use client";

import { useRouter } from "next/navigation";
import { useRef } from "react";
import { fetchShopAction, pauseShopAction, removeShopAction, retryShopAction } from "@/app/actions/shop";
import { useMayEdit, useRole } from "@/components/auth/RoleProvider";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useAction } from "@/components/ui/use-action";

/** „Jetzt abrufen“ und, wenn etwas wartet, „Alle noch einmal versuchen“. */
export function ShopFetch({ id, fetchable, review }: { id: string; fetchable: boolean; review: number }) {
  const mayEdit = useMayEdit();
  const { run, pending, note } = useAction();
  if (!mayEdit || (!fetchable && review < 2)) return null;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {fetchable ? (
          <Button variant="secondary" disabled={pending} onClick={() => run(() => fetchShopAction(id))}>
            {pending ? "Einen Moment…" : "Jetzt abrufen"}
          </Button>
        ) : null}
        {review > 1 ? (
          <Button variant="quiet" disabled={pending} onClick={() => run(() => retryShopAction(id))}>
            Alle noch einmal versuchen
          </Button>
        ) : null}
      </div>
      <ActionNote note={note} />
    </div>
  );
}

/** Pausieren und trennen (nur Inhaber). */
export function ShopPower({ id, name, paused, fresh = false }: { id: string; name: string; paused: boolean; fresh?: boolean }) {
  const owner = useRole() === "INHABER";
  const router = useRouter();
  const { run, pending, note } = useAction();
  const dialog = useRef<ConfirmDialogHandle>(null);
  if (!owner) return null;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {fresh ? null : (
          <Button variant="secondary" disabled={pending} onClick={() => run(() => pauseShopAction(id, !paused))}>
            {paused ? "Wieder einschalten" : "Pausieren"}
          </Button>
        )}
        <Button variant="danger-quiet" disabled={pending} onClick={() => dialog.current?.open()}>
          {fresh ? "Doch nicht verbinden" : "Shop trennen"}
        </Button>
      </div>
      <ActionNote note={note} />
      <ConfirmDialog
        ref={dialog}
        tone="danger"
        title={`${name} trennen?`}
        message="Die Schlüssel werden gelöscht, und es kommen keine Bestellungen mehr. Alle Rechnungen und Einnahmen bleiben. Verbindest du den Shop später neu, nimm einen ersten Tag nach der letzten übernommenen Bestellung."
        confirmLabel="Trennen"
        onConfirm={() =>
          run(
            () => removeShopAction(id),
            (res) => {
              if (res.ok) router.push("/shops");
            },
          )
        }
      />
    </div>
  );
}
