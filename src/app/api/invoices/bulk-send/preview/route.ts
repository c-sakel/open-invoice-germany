import { previewBulkSend } from "@/domain/email/bulk-send";
import { getActiveOrg } from "@/lib/org";
import { rateLimit } from "@/lib/rate-limit";
import { bulkSendJson } from "../respond";

export const runtime = "nodejs";

/** Vorschau des Sammelversands: Empfaenger und Hinderungsgruende je Rechnung, nur lesend. */
export async function POST(req: Request) {
  return bulkSendJson(req, async (body) => {
    const org = await getActiveOrg();
    rateLimit(`bulk-send-preview:${org.id}`, { limit: 30, windowMs: 60_000 });
    return previewBulkSend(org.id, body);
  });
}
