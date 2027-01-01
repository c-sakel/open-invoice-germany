import { NextResponse } from "next/server";
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { setSession } from "@/lib/auth/server";
import { instanceOrgId } from "@/domain/auth/instance";
import { describeError } from "@/lib/safe-error";
import { recordCreated } from "@/domain/audit/record";

export const runtime = "nodejs";

const schema = z.object({ email: z.email(), password: z.string().min(10) });

const alreadySetUp = () => NextResponse.json({ error: "Es existiert bereits ein Konto." }, { status: 409 });

/** Nacheinander im selben Prozess: gleichzeitige Transaktionen blockieren sich auf SQLite sonst bis zum Zeitlimit. */
let last: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const next = last.then(work);
  last = next.catch(() => undefined);
  return next;
}

export async function POST(req: Request) {
  try {
    if ((await dbInternal.user.count()) > 0) return alreadySetUp();
    const { email, password } = schema.parse(await req.json());
    const data = { email, passwordHash: hashPassword(password), role: "INHABER", orgId: await instanceOrgId() };
    // Serializable: von zwei gleichzeitigen Einrichtungen legt genau eine das Inhaberkonto an.
    const user = await oneAtATime(() =>
      dbInternal.$transaction(
        async (tx) => {
          if ((await tx.user.count()) > 0) return null;
          const created = await tx.user.create({ data, select: { id: true } });
          // Ohne Firma gibt es noch kein Protokoll; dann steht das Konto im ersten Eintrag der Firma.
          if (data.orgId !== null) await recordCreated(tx, { orgId: data.orgId, actor: created.id }, "USER", created.id);
          return created;
        },
        { isolationLevel: "Serializable" },
      ),
    ).catch(async (e: unknown) => {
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
