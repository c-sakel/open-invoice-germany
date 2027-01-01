import { NextResponse } from "next/server";
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { setSession } from "@/lib/auth/server";
import { instanceOrgId } from "@/domain/auth/instance";
import { describeError } from "@/lib/safe-error";

export const runtime = "nodejs";

const schema = z.object({ email: z.email(), password: z.string().min(10) });

const alreadySetUp = () => NextResponse.json({ error: "Es existiert bereits ein Konto." }, { status: 409 });

export async function POST(req: Request) {
  try {
    if ((await dbInternal.user.count()) > 0) return alreadySetUp();
    const { email, password } = schema.parse(await req.json());
    const data = { email, passwordHash: hashPassword(password), role: "INHABER", orgId: await instanceOrgId() };
    // Serializable: von zwei gleichzeitigen Einrichtungen legt genau eine das Inhaberkonto an.
    const user = await dbInternal
      .$transaction(async (tx) => ((await tx.user.count()) > 0 ? null : tx.user.create({ data, select: { id: true } })), { isolationLevel: "Serializable" })
      .catch(async (e: unknown) => {
        if ((await dbInternal.user.count()) > 0) return null;
        throw e;
      });
    if (!user) return alreadySetUp();
    await setSession(user.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: "E-Mail ungültig oder Passwort zu kurz (min. 10 Zeichen)." }, { status: 400 });
    }
    console.error("auth/setup:", describeError(e));
    return NextResponse.json({ error: "Einrichtung fehlgeschlagen." }, { status: 400 });
  }
}
