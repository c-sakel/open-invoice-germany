/** Wer Zeiten erfasst: die Benutzer der Firma. Eine eigene Mitarbeiterliste gibt es nicht. */
import { dbInternal } from "@/lib/db";
import { ValidationError } from "@/domain/errors";

export interface Person {
  id: string;
  /** Kurzname für Listen und den Nachweis: der Teil vor dem @, bei Gleichstand die ganze Adresse. */
  name: string;
  email: string | null;
}

const local = (email: string): string => email.split("@")[0] || email;

/** Namen zu Kennungen aus `createdBy`; Zeiten aus einer Schnittstelle ohne Benutzer heißen „API“ oder „KI-Assistent“. */
export async function personNames(ids: readonly string[]): Promise<Map<string, Person>> {
  const unique = [...new Set(ids)];
  const users = unique.length === 0 ? [] : await dbInternal.user.findMany({ where: { id: { in: unique } }, select: { id: true, email: true } });
  const emails = new Map(users.map((u) => [u.id, u.email]));
  return new Map(unique.map((id) => {
    const email = emails.get(id) ?? null;
    const twin = email !== null && users.some((u) => u.id !== id && local(u.email) === local(email));
    const name = email === null ? (id.startsWith("api:") ? "API" : id === "mcp" ? "KI-Assistent" : "Früherer Zugang") : twin ? email : local(email);
    return [id, { id, name, email }];
  }));
}

const activeUsers = (orgId: string, now: Date) =>
  dbInternal.user.findMany({
    where: { AND: [{ OR: [{ orgId }, { orgId: null }] }, { OR: [{ accessExpiresAt: null }, { accessExpiresAt: { gt: now } }] }], blockedAt: null, role: { notIn: ["STEUERBUERO", "PRUEFUNG"] } },
    orderBy: { createdAt: "asc" },
    select: { id: true, email: true },
  });

/** Auswahl für Filter und Formular: aktive Benutzer und alle, die schon Zeiten haben. */
export async function timePeople(orgId: string, now: Date = new Date()): Promise<Person[]> {
  const [users, used] = await Promise.all([activeUsers(orgId, now), dbInternal.timeEntry.findMany({ where: { orgId }, distinct: ["createdBy"], select: { createdBy: true } })]);
  return [...(await personNames([...users.map((u) => u.id), ...used.map((u) => u.createdBy)])).values()];
}

/** Prüft die gewählte Person: Benutzer dieser Firma (Kennung oder E-Mail-Adresse). */
export async function assertPerson(orgId: string, person: string): Promise<string> {
  const user = await dbInternal.user.findFirst({ where: { AND: [{ OR: [{ orgId }, { orgId: null }] }, { OR: [{ id: person }, { email: person.trim().toLowerCase() }] }] }, select: { id: true } });
  if (!user) throw new ValidationError("Diese Person gibt es nicht. Nimm die E-Mail-Adresse eines Benutzers deiner Firma.");
  return user.id;
}

/**
 * Person für Aufrufe ohne Anmeldung (REST, MCP): die genannte, sonst der einzige Benutzer, der Zeiten erfassen kann. Nur so
 * erscheint eine per Schnittstelle gestartete Uhr oben in der Kopfleiste.
 */
export async function personForApi(orgId: string, person: string | undefined, now: Date = new Date()): Promise<string> {
  if (person !== undefined) return assertPerson(orgId, person);
  const users = await activeUsers(orgId, now);
  if (users.length === 1) return users[0]!.id;
  throw new ValidationError(users.length === 0 ? "Es gibt noch keinen Benutzer, der Zeiten erfassen kann." : `Mehrere Benutzer möglich. Bitte person angeben: ${users.map((u) => u.email).join(", ")}`);
}
