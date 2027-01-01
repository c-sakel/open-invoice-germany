"use client";

import { AllowedLink } from "@/components/auth/AllowedLink";
import { useRef, useState, type KeyboardEvent } from "react";
import { buttonClass } from "@/components/ui/Button";
import { FloatingPanel } from "@/components/ui/FloatingPanel";

export type RowMenuItem = { label: string } & ({ onSelect: () => void } | { href: string });

const ITEM = "flex min-h-11 w-full items-center rounded-md px-3 text-left text-sm text-ink hover:bg-well focus-visible:bg-well sm:min-h-10";

/** „⋯“ am Ende der Zeile: seltenere Aktionen. Ohne Eintraege kein Knopf. */
export function BankRowMenu({ label, items }: { label: string; items: readonly RowMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  if (items.length === 0) return null;

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.stopPropagation();
      setOpen(false);
      ref.current?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]")];
    const at = all.indexOf(document.activeElement as HTMLElement);
    all[(at + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
  }

  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`${buttonClass("quiet", "sm")} shrink-0 text-lg leading-none max-lg:min-h-10 max-lg:min-w-10`}
      >
        <span aria-hidden="true">⋯</span>
      </button>
      <FloatingPanel
        anchorRef={ref}
        open={open}
        onClose={() => setOpen(false)}
        align="end"
        width={230}
        sheetOnMobile
        role="menu"
        aria-label={label}
        onKeyDown={onKeyDown}
        className="rounded-[var(--radius-card)] bg-sheet-raised p-1.5 shadow-float max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      >
        {items.map((item, i) =>
          "href" in item ? (
            <AllowedLink key={item.label} role="menuitem" autoFocus={i === 0} prefetch={false} href={item.href} className={ITEM}>
              {item.label}
            </AllowedLink>
          ) : (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              autoFocus={i === 0}
              className={ITEM}
              onClick={() => {
                setOpen(false);
                ref.current?.focus();
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          ),
        )}
      </FloatingPanel>
    </>
  );
}
