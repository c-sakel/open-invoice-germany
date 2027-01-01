import { getActiveOrg } from "@/lib/org";
import { invoiceOutputPdf } from "@/domain/invoice/pdf-zip";

export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const org = await getActiveOrg();
  const pdf = await invoiceOutputPdf(org.id, id);
  if (!pdf) return new Response("Rechnung nicht gefunden", { status: 404 });
  return new Response(new Uint8Array(pdf.bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${pdf.stem}.pdf"`,
    },
  });
}
