/**
 * Bereiche des laufenden Werkzeugaufrufs. Was ein Werkzeug ueberhaupt darf, entscheidet `callTool`; hiermit laesst ein Werkzeug
 * einzelne Angaben weg, die zu einem anderen Bereich gehoeren. Im lokalen Server (ohne Schluessel) gilt `null` = alle Bereiche.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { AreaRights } from "@/lib/auth/areas";

const current = new AsyncLocalStorage<AreaRights | null>();

export const withToolRights = <T>(rights: AreaRights | null, run: () => Promise<T>): Promise<T> => current.run(rights, run);
export const toolRights = (): AreaRights | null => current.getStore() ?? null;
