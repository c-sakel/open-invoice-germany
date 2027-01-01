import { sendInvoicesBulk } from "@/domain/email/bulk-send";
import { requireSessionActor } from "@/lib/auth/require-session";
import { getActiveOrg } from "@/lib/org";
import { rateLimit } from "@/lib/rate-limit";
import { bulkSendJson } from "./respond";

export const runtime = "nodejs";

/** Sammelversand. Der Dialog ruft je Rechnung einmal auf (Fortschritt, kein Zeitlimit), der Weg nimmt bis zu 50. */
export async function POST(req: Request) {
  return bulkSendJson(req, async (body) => {
    const org = await getActiveOrg();
    const actor = await requireSessionActor();
    rateLimit(`bulk-send:${org.id}`, { limit: 200, windowMs: 60_000 });
    return sendInvoicesBulk(org.id, body, { actor });
  });
}
