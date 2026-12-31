import type { MetadataRoute } from "next";
import { dbInternal } from "@/lib/db";
import { readFile, sniffMime } from "@/lib/attachments/storage";
import { getOrgAndBrand, DEFAULT_BRAND } from "@/domain/settings/brand";
import { pngSize } from "@/lib/images/png-size";
import { isWithinAttachmentsRoot } from "@/app/api/branding/asset";

export const dynamic = "force-dynamic";

/** Kleinste Kante, ab der ein eigenes Favicon als App-Symbol taugt (Vorgabe der Browser: 192 px). */
const MIN_APP_ICON = 192;

/** Eigenes Favicon der Instanz als App-Symbol, wenn es ein quadratisches PNG ab 192 px ist. */
async function brandIcon(orgId: string): Promise<{ src: string; sizes: string; type: string } | null> {
  try {
    const row = await dbInternal.brandingSettings.findUnique({ where: { orgId }, select: { faviconPath: true, updatedAt: true } });
    if (!row?.faviconPath || !isWithinAttachmentsRoot(row.faviconPath)) return null;
    const png = await readFile(row.faviconPath);
    const size = sniffMime(png) === "image/png" ? pngSize(png) : null;
    if (!size || size.width !== size.height || size.width < MIN_APP_ICON) return null;
    return { src: `/api/branding/icon?v=${row.updatedAt.getTime()}`, sizes: `${size.width}x${size.height}`, type: "image/png" };
  } catch {
    return null;
  }
}

/**
 * Web-App-Manifest (`/manifest.webmanifest`, oeffentlich: der Browser holt es ohne Anmeldung): Damit laesst sich die
 * Anwendung am Handy auf den Startbildschirm legen; der Kurzbefehl fuehrt direkt zum Beleg-Scanner. Enthaelt nur den
 * Namen, den auch die Anmeldeseite zeigt.
 */
export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const found = await getOrgAndBrand();
  const brand = found?.brand ?? DEFAULT_BRAND;
  const own = found ? await brandIcon(found.org.id) : null;
  const scanIcon = own ?? { src: "/icons/app-192.png", sizes: "192x192", type: "image/png" };
  return {
    name: brand.appName,
    short_name: brand.appShortName.length > 2 ? brand.appShortName : brand.appName,
    lang: "de",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#fbfaf7",
    theme_color: "#fbfaf7",
    icons: own
      ? [own]
      : [
          { src: "/icons/app-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icons/app-512.png", sizes: "512x512", type: "image/png" },
          { src: "/icons/app-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
    shortcuts: [{ name: "Beleg scannen", short_name: "Scannen", url: "/eingang?scan=1", icons: [scanIcon] }],
  };
}
