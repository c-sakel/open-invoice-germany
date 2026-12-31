/** Alle eingebauten Plugins. Ein neues Plugin braucht nur ein Modul und einen Eintrag hier. */
import { amazonBrowserPlugin } from "./amazon-browser";
import { cloudflarePlugin } from "./cloudflare";
import { datevMailPlugin } from "./datev-mail";
import { teslaPlugin } from "./tesla";
import type { Plugin } from "./types";

/** Quellen vor Zielen: neue Belege koennen im selben Lauf weitergegeben werden. */
export const PLUGINS: readonly Plugin[] = [teslaPlugin, cloudflarePlugin, amazonBrowserPlugin, datevMailPlugin];

export function findPlugin(id: string): Plugin | null {
  return PLUGINS.find((p) => p.id === id) ?? null;
}
