/** Einstellung zum One-Stop-Shop lesen (liegt bei den Belegeinstellungen, damit sie auch ohne Buchhaltung gilt). */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import type { OssConfig } from "./classify";

export async function loadOssConfig(orgId: string, db: Prisma.TransactionClient | typeof dbInternal = dbInternal): Promise<OssConfig> {
  const row = await db.documentSettings.findUnique({ where: { orgId }, select: { ossSince: true, ossDefaultKind: true } });
  return { since: row?.ossSince ?? null, defaultKind: row?.ossDefaultKind === "GOODS" ? "GOODS" : "SERVICE" };
}
