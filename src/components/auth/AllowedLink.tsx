"use client";

import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { canAccess } from "@/lib/auth/access-routes";
import { useGrant } from "./RoleProvider";

/** Aufbau und Breite bleiben, was nach Link aussieht faellt weg. */
const plain = (cls: string | undefined) => cls?.split(/\s+/).filter((c) => !c.startsWith("hover:") && c !== "underline" && c !== "text-pen").join(" ");

/**
 * Link auf eine Seite, die nicht jedes Konto oeffnen darf. Ohne Zugriff bleibt nur der Text stehen (Kundenname, "Einstellungen"),
 * mit `hide` verschwindet er ganz (Knoepfe). Nie ein Link, der auf "nicht freigegeben" endet.
 */
export function AllowedLink({ hide = false, href, children, ...rest }: Omit<ComponentProps<typeof Link>, "href"> & { href: string; hide?: boolean; children: ReactNode }) {
  if (canAccess(useGrant(), href)) return <Link href={href} {...rest}>{children}</Link>;
  return hide ? null : <span className={plain(rest.className)}>{children}</span>;
}
