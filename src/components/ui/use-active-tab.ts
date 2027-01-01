import { useEffect, useRef } from "react";

/** Waagerecht wischbare Reiter: den aktiven ins Bild holen. Nur die Leiste wandert, nie die Seite. */
export function useActiveTab(active: string) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = ref.current;
    const tab = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !tab) return;
    const offset = tab.getBoundingClientRect().left - nav.getBoundingClientRect().left;
    nav.scrollLeft += offset - (nav.clientWidth - tab.clientWidth) / 2;
  }, [active]);
  return ref;
}
