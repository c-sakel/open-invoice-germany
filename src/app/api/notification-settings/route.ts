import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveOrg } from "@/lib/org";
import { loadNotificationSettings, saveNotificationSettings, ALL_NOTIFICATION_TYPES } from "@/domain/notifications/settings";
import { describeError } from "@/lib/safe-error";
import { validationResponse } from "@/lib/http/validation-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const org = await getActiveOrg();
  const settings = await loadNotificationSettings(org.id);
  return NextResponse.json({ settings });
}

const putSchema = z.object({
  enabledTypes: z.array(z.enum(ALL_NOTIFICATION_TYPES as [string, ...string[]])),
  emailDigest: z.boolean(),
  alarmEmail: z.boolean().optional(),
});

export async function PUT(req: Request) {
  try {
    const org = await getActiveOrg();
    const body = putSchema.parse(await req.json());
    const settings = await saveNotificationSettings(org.id, body as { enabledTypes: typeof ALL_NOTIFICATION_TYPES; emailDigest: boolean; alarmEmail?: boolean });
    return NextResponse.json({ settings });
  } catch (e) {
    if (e instanceof z.ZodError) return validationResponse(e);
    console.error("PUT /api/notification-settings:", describeError(e));
    return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
  }
}
