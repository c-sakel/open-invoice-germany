/**
 * Anzeige-Einstellungen je Geraet: Hell/Dunkel und "Betraege verbergen". Sie stehen in Cookies statt im localStorage, damit schon
 * die erste Antwort des Servers stimmt (sonst waeren Betraege beim Laden kurz lesbar). Keine Zugangsdaten, nur Darstellung.
 */
export const THEME_COOKIE = "oig-theme";
export const PRIVATE_COOKIE = "oig-private";

export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export const THEME_LABEL: Record<Theme, string> = { system: "wie das Gerät", light: "hell", dark: "dunkel" };

export function parseTheme(value: string | undefined): Theme {
  return THEMES.find((t) => t === value) ?? "system";
}

export function nextTheme(theme: Theme): Theme {
  return THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length]!;
}

/** Attribute am <html>-Element; `undefined` laesst sie weg (System bzw. Betraege sichtbar). */
export function viewAttributes(theme: Theme, hidden: boolean): { "data-theme"?: "light" | "dark"; "data-private"?: "" } {
  return { ...(theme === "system" ? {} : { "data-theme": theme }), ...(hidden ? { "data-private": "" as const } : {}) };
}

/** Vorschau neben Listen: "0" = ausgeblendet, sonst sichtbar (ab 1280 px). */
export const PREVIEW_COOKIE = "oig-list-preview";

export const previewOpen = (value: string | undefined): boolean => value !== "0";
