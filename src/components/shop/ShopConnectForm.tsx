"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { connectShopAction } from "@/app/actions/shop";
import { inputCls } from "@/components/forms/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";
import type { ShopProviderId } from "@/lib/shop/types";
import { SHOP_SETUP } from "./shop-ui";

/** Adresse und Schluessel eintragen; gespeichert wird erst, wenn der Shop geantwortet hat. `existing` = nur die Schluessel erneuern. */
export function ShopConnectForm({ provider, existing }: { provider: ShopProviderId; existing?: { id: string; name: string; host: string | null } }) {
  const setup = SHOP_SETUP[provider];
  const router = useRouter();
  const { run, pending, note } = useAction();
  const [name, setName] = useState(existing?.name ?? setup.name);
  const [address, setAddress] = useState(existing?.host ?? "");
  const [keys, setKeys] = useState<Record<string, string>>({});

  return (
    <form
      className="space-y-4 text-sm"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        const input = { provider, name, ...(setup.address ? { address } : {}), ...Object.fromEntries(setup.keys.map((k) => [k.name, (keys[k.name] ?? "").trim()])) };
        run(
          () => connectShopAction(input, existing?.id),
          (res) => {
            if (!res.ok || !res.id) return undefined;
            setKeys({});
            if (existing) return { ok: true, text: "Der Shop hat geantwortet. Die neuen Schlüssel sind gespeichert." };
            router.push(`/shops/${res.id}/einstellungen`);
            return null;
          },
        );
      }}
    >
      {existing ? null : (
        <label className="flex flex-col gap-1">
          <span className="font-medium text-ink-soft">Name, unter dem du den Shop hier wiederfindest</span>
          <input className={inputCls} value={name} maxLength={80} required onChange={(e) => setName(e.target.value)} />
        </label>
      )}
      {setup.address && !existing ? (
        <label className="flex flex-col gap-1">
          <span className="font-medium text-ink-soft">{setup.address.label}</span>
          <input className={inputCls} value={address} maxLength={300} required placeholder={setup.address.placeholder} autoCapitalize="none" spellCheck={false} onChange={(e) => setAddress(e.target.value)} />
          <span className="text-xs text-ink-muted">{setup.address.hint}</span>
        </label>
      ) : null}
      {setup.keys.map((k) => (
        <label key={k.name} className="flex flex-col gap-1">
          <span className="font-medium text-ink-soft">{k.label}</span>
          <input
            className={`${inputCls} font-mono`}
            type={k.secret ? "password" : "text"}
            value={keys[k.name] ?? ""}
            maxLength={300}
            required
            placeholder={k.placeholder}
            autoComplete={k.secret ? "new-password" : "off"}
            autoCapitalize="none"
            spellCheck={false}
            onChange={(e) => setKeys((cur) => ({ ...cur, [k.name]: e.target.value }))}
          />
        </label>
      ))}
      <ActionNote note={note} />
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" type="submit" disabled={pending}>
          {pending ? "Der Shop wird gefragt…" : setup.address ? (existing ? "Testen und speichern" : "Verbinden und testen") : "Weiter"}
        </Button>
      </div>
      {setup.keys.length > 0 ? <p className="text-xs text-ink-muted">Die Schlüssel werden verschlüsselt gespeichert und nie wieder angezeigt. Dieses Programm liest nur, es ändert in deinem Shop nichts.</p> : null}
    </form>
  );
}
