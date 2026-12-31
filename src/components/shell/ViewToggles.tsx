// src/components/shell/ViewToggles.tsx
"use client";

import { useEffect, useState } from "react";
import { nextTheme, PRIVATE_COOKIE, THEME_COOKIE, THEME_LABEL, type Theme } from "@/lib/view-prefs";
import { NavIcon } from "./NavIcons";

const YEAR = 365 * 24 * 60 * 60;
/** Mehrere Instanzen (Seitenleiste, Menue am Handy, Startseite) zeigen denselben Stand. */
const EVENT = "oig:view-prefs";

const root = () => document.documentElement;
const readTheme = (): Theme => (root().dataset.theme === "light" ? "light" : root().dataset.theme === "dark" ? "dark" : "system");
const readHidden = () => root().dataset.private !== undefined;

function store(name: string, value: string) {
  document.cookie = `${name}=${value}; path=/; max-age=${YEAR}; samesite=lax`;
  window.dispatchEvent(new Event(EVENT));
}

function useViewPref<T>(read: () => T, initial: T): T {
  const [value, setValue] = useState(initial);
  useEffect(() => {
    const sync = () => setValue(read());
    const t = setTimeout(sync, 0);
    window.addEventListener(EVENT, sync);
    return () => {
      clearTimeout(t);
      window.removeEventListener(EVENT, sync);
    };
  }, [read]);
  return value;
}

const ICON = "grid h-9 w-9 place-items-center rounded-md text-ink-muted hover:bg-well hover:text-ink";

export function ThemeToggle() {
  const theme = useViewPref<Theme>(readTheme, "system");
  const label = `Darstellung: ${THEME_LABEL[theme]}. Wechseln zu: ${THEME_LABEL[nextTheme(theme)]}`;
  function toggle() {
    const next = nextTheme(readTheme());
    if (next === "system") delete root().dataset.theme;
    else root().dataset.theme = next;
    store(THEME_COOKIE, next);
  }
  return (
    <button type="button" onClick={toggle} aria-label={label} title={label} className={ICON}>
      <NavIcon name={theme === "dark" ? "moon" : theme === "light" ? "sun" : "contrast"} className="h-[18px] w-[18px]" />
    </button>
  );
}

/** Verbirgt alle Betraege (unscharf), z. B. wenn jemand mit auf den Bildschirm schaut. */
export function PrivacyToggle({ withText = false, className }: { withText?: boolean; className?: string }) {
  const hidden = useViewPref(readHidden, false);
  const label = hidden ? "Beträge zeigen" : "Beträge verbergen";
  function toggle() {
    const next = !readHidden();
    if (next) root().dataset.private = "";
    else delete root().dataset.private;
    store(PRIVATE_COOKIE, next ? "1" : "0");
  }
  return (
    <button type="button" onClick={toggle} aria-pressed={hidden} aria-label={label} title={label} className={className ?? ICON}>
      <NavIcon name={hidden ? "eye-off" : "eye"} className="h-[18px] w-[18px]" />
      {withText && <span>{label}</span>}
    </button>
  );
}
